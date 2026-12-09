import crypto from 'node:crypto';
import { Router, type Request } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { escapeHtml, escapeRegex } from '../../../../shared/security.ts';
import { env } from '../../config/env.ts';
import { getDatabaseStatus, requireDatabase } from '../../database/connection.ts';
import {
  requireAuth,
  requirePermission,
  type AuthenticatedRequest,
} from '../../middleware/auth.middleware.ts';
import { asyncHandler } from '../../middleware/error.middleware.ts';
import { recordAuditLog } from '../../services/audit.service.ts';
import { emitAdminNotification } from '../../services/adminNotification.service.ts';
import { sendTransactionalEmail } from '../../services/email.service.ts';
import {
  getPaymentGatewayStatus,
  initiateSslCommerzRefund,
  querySslCommerzRefundStatus,
  querySslCommerzTransactionByTranId,
  verifySslCommerzCallback,
  verifySslCommerzIpnSignature,
} from '../../services/payment.service.ts';
import { StoreSettingsModel } from '../cms/cms.model.ts';
import {
  releaseReservedInventory,
  reserveInventoryAtomically,
} from '../inventory/inventory.routes.ts';
import {
  AdminNotificationModel,
  OrderModel,
  PaymentTransactionModel,
  RefundRecordModel,
} from '../orders/order.model.ts';
import {
  reclaimOrderCouponRedemptionIfNeeded,
  releaseOrderCouponRedemption,
} from '../orders/orderCoupon.service.ts';
import {
  ensureCancellationRefundWorkflow,
  getOrderMaxRefundableAmount,
  syncOrderAndTxAfterRefundMutation,
} from '../orders/orderRefund.service.ts';

export { syncOrderAndTxAfterRefundMutation };

function roundCurrency(amount: number): number {
  return Math.round(Number(amount || 0) * 100) / 100;
}

function isModelMethodOverriddenOrConnected(
  model: { findOne?: unknown; find?: unknown; create?: unknown }
): boolean {
  return (
    Boolean(mongoose.connection.db) ||
    model.findOne !== mongoose.Model.findOne ||
    model.find !== mongoose.Model.find ||
    model.create !== mongoose.Model.create
  );
}

const router = Router();
router.use(requireDatabase);

async function runWithOptionalTransaction<T>(
  fn: (session: mongoose.ClientSession | null) => Promise<T>
): Promise<T> {
  if (!getDatabaseStatus().supportsTransactions || typeof mongoose.startSession !== 'function') {
    return fn(null);
  }
  const session = await mongoose.startSession();
  try {
    let result!: T;
    await session.withTransaction(async () => {
      result = await fn(session);
    });
    return result;
  } finally {
    await session.endSession();
  }
}

export function isAuthorizedSslCommerzIpn(
  body: Record<string, unknown>,
  headers: Record<string, unknown>,
  paymentConfig: {
    webhookSecret: string;
    isGatewayConfigured: boolean;
    storeId: string;
    storePassword: string;
  } = env.payment
): boolean {
  const rawWebhookHeader = headers['x-webhook-secret'];
  const webhookHeader = typeof rawWebhookHeader === 'string' ? rawWebhookHeader : '';
  const secretConfigured = Boolean(paymentConfig.webhookSecret);
  const headerBuf = Buffer.from(webhookHeader, 'utf8');
  const secretBuf = Buffer.from(paymentConfig.webhookSecret, 'utf8');
  const webhookSecretMatches =
    secretConfigured &&
    headerBuf.length === secretBuf.length &&
    crypto.timingSafeEqual(headerBuf, secretBuf);

  const storeId = typeof body.store_id === 'string' ? body.store_id.trim() : '';
  const signatureValid =
    paymentConfig.isGatewayConfigured &&
    storeId === paymentConfig.storeId &&
    verifySslCommerzIpnSignature(body, paymentConfig.storePassword);

  return webhookSecretMatches || signatureValid;
}

async function resolveCodEnabledFromSettings(): Promise<boolean> {
  const settings = await StoreSettingsModel.findOne({ key: 'primary' })
    .select('paymentMethods')
    .lean();
  const codRow = settings?.paymentMethods?.find(
    (m: { key: string; enabled: boolean }) => m.key === 'cod'
  );
  return codRow ? Boolean(codRow.enabled) : true;
}

router.get(
  '/status',
  asyncHandler(async (_req, res) => {
    const codEnabled = await resolveCodEnabledFromSettings();
    res.json(getPaymentGatewayStatus(codEnabled));
  })
);

async function completeOrderConfirmationForVerifiedTx(params: {
  txId?: mongoose.Types.ObjectId;
  txOrderId: mongoose.Types.ObjectId;
  tranId: string;
  channel?: string;
  bankTranId?: string;
  capturedAmount?: number;
  isFreshVerify?: boolean;
  sourceLabel: string;
  session: mongoose.ClientSession | null;
}): Promise<{
  repairedOrConfirmed: boolean;
  conflictCancelledOrder: boolean;
  duplicatePaymentDetected?: boolean;
  repairedFromFailed?: boolean;
}> {
  const existingOrder = await OrderModel.findById(
    params.txOrderId,
    'orderStatus paymentStatus fulfillmentStatus totalAmount customerEmail userId orderNumber items cancelledAt duplicatePaymentDetected duplicateCapturedAmount',
    params.session ? { session: params.session } : undefined
  ).lean();

  if (!existingOrder) {
    return { repairedOrConfirmed: false, conflictCancelledOrder: false };
  }

  // Problem B: Duplicate verified capture detection when a fresh transaction completes for an already-settled order
  if (
    ['paid', 'partially_refunded', 'refund_pending', 'refunded'].includes(
      existingOrder.paymentStatus
    )
  ) {
    if (!params.isFreshVerify) {
      return { repairedOrConfirmed: false, conflictCancelledOrder: false };
    }

    const otherVerifiedTx = isModelMethodOverriddenOrConnected(PaymentTransactionModel)
      ? await PaymentTransactionModel.findOne({
          orderId: existingOrder._id,
          transactionRef: { $ne: params.tranId },
          status: { $in: ['verified', 'partially_refunded', 'refunded'] },
        })
      : null;

    if (otherVerifiedTx || existingOrder.transactionRef !== params.tranId) {
      const duplicateAmount = Math.max(
        1,
        Number(params.capturedAmount || existingOrder.totalAmount || 0)
      );

      if (params.txId) {
        await PaymentTransactionModel.updateOne(
          { _id: params.txId },
          { $set: { isDuplicateCapture: true } },
          params.session ? { session: params.session } : undefined
        );
      }

      await OrderModel.findOneAndUpdate(
        { _id: existingOrder._id },
        {
          $set: { duplicatePaymentDetected: true },
          $inc: { duplicateCapturedAmount: duplicateAmount },
          $push: {
            statusHistory: {
              status: existingOrder.orderStatus,
              paymentStatus: existingOrder.paymentStatus,
              note: `Duplicate verified payment captured (${params.tranId}, ৳${duplicateAmount.toLocaleString()}) [${params.sourceLabel}]. Queued for duplicate refund.`,
              createdAt: new Date(),
            },
          },
        },
        params.session ? { session: params.session } : undefined
      );

      if (isModelMethodOverriddenOrConnected(RefundRecordModel)) {
        const existingDupRefund = params.txId
          ? await RefundRecordModel.findOne({
              orderId: existingOrder._id,
              transactionId: params.txId,
              refundType: 'duplicate_payment_refund',
            })
          : null;

        if (!existingDupRefund) {
          const dupReference = `RF-DUP-${existingOrder.orderNumber}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
          const useGatewayApi = Boolean(params.bankTranId);
          await RefundRecordModel.create(
            [
              {
                orderId: existingOrder._id,
                orderNumber: existingOrder.orderNumber,
                transactionId: params.txId,
                amount: duplicateAmount,
                method: useGatewayApi ? 'SSLCommerz' : 'Manual Bank/MFS',
                refundMode: useGatewayApi ? 'gateway_api' : 'manual_offline',
                refundType: 'duplicate_payment_refund',
                reference: dupReference,
                bankTranId: params.bankTranId,
                providerStatus: useGatewayApi
                  ? 'AWAITING_GATEWAY_SUBMISSION'
                  : 'PENDING_MANUAL_SETTLEMENT',
                status: 'pending',
                reason: `Duplicate payment capture (${params.tranId}) detected for already-paid order ${existingOrder.orderNumber}`,
                retryCount: 0,
                processedBy: existingOrder.userId,
                processedAt: null,
              },
            ],
            params.session ? { session: params.session } : undefined
          );
        }
      }

      await AdminNotificationModel.create(
        [
          {
            type: 'refund_update',
            title: `Duplicate Payment Captured · ${existingOrder.orderNumber}`,
            message: `Second verified payment (${params.tranId}, ৳${duplicateAmount.toLocaleString()}) captured on already-paid order. Refund queued in Finance.`,
            orderNumber: existingOrder.orderNumber,
            orderId: existingOrder._id,
            targetPath: '/admin/payments',
            entityType: 'order',
            entityId: String(existingOrder._id),
            dedupKey: `duplicate_payment:${params.tranId}`,
          },
        ],
        params.session ? { session: params.session } : undefined
      );

      await recordAuditLog({
        actorEmail: 'sslcommerz-gateway',
        actorRole: 'system',
        action: 'DUPLICATE_PAYMENT_DETECTED',
        resourceType: 'Order',
        resourceId: String(existingOrder._id),
        details: {
          orderNumber: existingOrder.orderNumber,
          transactionRef: params.tranId,
          bankTranId: params.bankTranId,
          duplicateAmount,
          sourceLabel: params.sourceLabel,
        },
      });

      return {
        repairedOrConfirmed: false,
        conflictCancelledOrder: false,
        duplicatePaymentDetected: true,
      };
    }

    return { repairedOrConfirmed: false, conflictCancelledOrder: false };
  }

  // Problem A1: Late verified payment arriving after order was already cancelled/expired:
  // preserve cancelled orderStatus, record payment settlement / refund_pending truthfully, and queue refund.
  if (existingOrder.orderStatus === 'cancelled') {
    const cancelledOrderDoc = await OrderModel.findOneAndUpdate(
      { _id: existingOrder._id, orderStatus: 'cancelled' },
      {
        $set: {
          paymentStatus: 'refund_pending',
        },
        $push: {
          statusHistory: {
            status: 'cancelled',
            paymentStatus: 'refund_pending',
            note: `Late verified payment received (${params.tranId}) [${params.sourceLabel}]. Queued for refund.`,
            createdAt: new Date(),
          },
        },
      },
      { new: true, ...(params.session ? { session: params.session } : {}) }
    );

    if (cancelledOrderDoc) {
      await ensureCancellationRefundWorkflow({
        order: cancelledOrderDoc,
        previousPaymentStatus: 'paid',
        reason: `Late payment ${params.tranId}`,
        isLatePaymentConflict: true,
        session: params.session,
      });
    } else if (isModelMethodOverriddenOrConnected(RefundRecordModel)) {
      const existingRefund = await RefundRecordModel.findOne({
        orderId: existingOrder._id,
        refundType: { $ne: 'duplicate_payment_refund' },
        status: { $in: ['submitting', 'pending', 'processed'] },
      });
      if (!existingRefund) {
        await RefundRecordModel.create(
          [
            {
              orderId: existingOrder._id,
              orderNumber: existingOrder.orderNumber,
              transactionId: params.txId,
              amount: Number(params.capturedAmount || existingOrder.totalAmount || 0),
              method: params.bankTranId ? 'SSLCommerz' : 'Manual Bank/MFS',
              refundMode: params.bankTranId ? 'gateway_api' : 'manual_offline',
              refundType: 'order_refund',
              reference: `RF-LATE-${existingOrder.orderNumber}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
              bankTranId: params.bankTranId,
              providerStatus: params.bankTranId
                ? 'AWAITING_GATEWAY_SUBMISSION'
                : 'PENDING_MANUAL_SETTLEMENT',
              status: 'pending',
              reason: `Late verified payment captured after order cancellation (${params.tranId})`,
              retryCount: 0,
              processedBy: existingOrder.userId,
              processedAt: null,
            },
          ],
          params.session ? { session: params.session } : undefined
        );
      }
    }

    await AdminNotificationModel.create(
      [
        {
          type: 'payment_verified',
          title: `Late Payment Conflict · ${existingOrder.orderNumber}`,
          message: `Gateway verified payment (${params.tranId}) after order was already cancelled/expired. Refund queued for finance review.`,
          orderNumber: existingOrder.orderNumber,
          orderId: existingOrder._id,
          targetPath: '/admin/payments',
          entityType: 'order',
          entityId: String(existingOrder._id),
          dedupKey: `late_payment_conflict:${params.tranId}`,
        },
      ],
      params.session ? { session: params.session } : undefined
    );
    return { repairedOrConfirmed: false, conflictCancelledOrder: true };
  }

  // Problem A2: Late verified payment arriving after order moved to payment_failed (stock was released!):
  // Must re-reserve inventory BEFORE confirming. If stock is unavailable, move to refund_pending + queue refund.
  if (existingOrder.orderStatus === 'payment_failed') {
    const orderItems = Array.isArray(existingOrder.items) ? existingOrder.items : [];
    if (orderItems.length > 0) {
      try {
        await reserveInventoryAtomically({
          items: orderItems.map(
            (i: { productId: unknown; variantId?: unknown; quantity: number }) => ({
              productId: String(i.productId),
              variantId: i.variantId ? String(i.variantId) : null,
              quantity: i.quantity,
            })
          ),
          orderId: existingOrder._id,
          actorId: existingOrder.userId,
          session: params.session,
        });
      } catch (reserveErr) {
        const errCode = (reserveErr as { code?: string })?.code;
        if (errCode === 'OUT_OF_STOCK' || errCode === 'CONCURRENT_STOCK_CONFLICT') {
          const conflictOrder = await OrderModel.findOneAndUpdate(
            { _id: existingOrder._id, orderStatus: 'payment_failed' },
            {
              $set: {
                orderStatus: 'refund_pending',
                paymentStatus: 'refund_pending',
                fulfillmentStatus: 'cancelled',
                paymentExpiresAt: null,
              },
              $push: {
                statusHistory: {
                  status: 'refund_pending',
                  paymentStatus: 'refund_pending',
                  fulfillmentStatus: 'cancelled',
                  note: `Late payment (${params.tranId}) verified after failure, but stock is no longer available. Queued for refund.`,
                  createdAt: new Date(),
                },
              },
            },
            { new: true, ...(params.session ? { session: params.session } : {}) }
          );

          if (conflictOrder) {
            await ensureCancellationRefundWorkflow({
              order: conflictOrder,
              previousPaymentStatus: 'paid',
              reason: `Late payment ${params.tranId} out of stock`,
              isLatePaymentConflict: true,
              session: params.session,
            });
          }

          await AdminNotificationModel.create(
            [
              {
                type: 'refund_update',
                title: `Late Payment Conflict · ${existingOrder.orderNumber}`,
                message: `Payment (${params.tranId}) verified after payment_failed, but inventory is out of stock. Order placed in refund_pending.`,
                orderNumber: existingOrder.orderNumber,
                orderId: existingOrder._id,
                targetPath: '/admin/payments',
                entityType: 'order',
                entityId: String(existingOrder._id),
                dedupKey: `late_payment_oos:${params.tranId}`,
              },
            ],
            params.session ? { session: params.session } : undefined
          );

          await recordAuditLog({
            actorEmail: 'sslcommerz-gateway',
            actorRole: 'system',
            action: 'LATE_PAYMENT_OUT_OF_STOCK',
            resourceType: 'Order',
            resourceId: String(existingOrder._id),
            details: {
              orderNumber: existingOrder.orderNumber,
              transactionRef: params.tranId,
              sourceLabel: params.sourceLabel,
            },
          });

          return { repairedOrConfirmed: false, conflictCancelledOrder: true };
        }
        throw reserveErr;
      }
    }
    await reclaimOrderCouponRedemptionIfNeeded(existingOrder._id, params.session);
  }

  const wasPaymentFailed = existingOrder.orderStatus === 'payment_failed';
  const nextOrderStatus =
    existingOrder.orderStatus === 'pending' || wasPaymentFailed
      ? 'confirmed'
      : existingOrder.orderStatus;

  const updatedOrder = await OrderModel.findOneAndUpdate(
    { _id: params.txOrderId, paymentStatus: { $nin: ['paid', 'partially_refunded', 'refund_pending', 'refunded'] } },
    {
      $set: {
        paymentStatus: 'paid',
        orderStatus: nextOrderStatus,
        fulfillmentStatus:
          existingOrder.orderStatus === 'payment_failed'
            ? 'unfulfilled'
            : existingOrder.fulfillmentStatus,
        paymentExpiresAt: null,
      },
      $push: {
        statusHistory: {
          status: nextOrderStatus,
          paymentStatus: 'paid',
          note: `Payment verified via ${params.channel || 'SSLCommerz'} (${params.tranId}) [${params.sourceLabel}]`,
          createdAt: new Date(),
        },
      },
    },
    { new: true, ...(params.session ? { session: params.session } : {}) }
  );

  if (!updatedOrder) {
    return { repairedOrConfirmed: false, conflictCancelledOrder: false, repairedFromFailed: false };
  }

  await AdminNotificationModel.create(
    [
      {
        type: 'payment_verified',
        title: `Payment Verified · ${updatedOrder.orderNumber}`,
        message: `৳${updatedOrder.totalAmount.toLocaleString()} verified via ${params.channel || 'SSLCommerz'}.`,
        orderNumber: updatedOrder.orderNumber,
        orderId: updatedOrder._id,
        targetPath: '/admin/payments',
        entityType: 'order',
        entityId: String(updatedOrder._id),
        dedupKey: `payment_verified:${params.tranId}`,
      },
    ],
    params.session ? { session: params.session } : undefined
  );

  void sendTransactionalEmail({
    userId: String(updatedOrder.userId),
    email: updatedOrder.customerEmail,
    type: 'payment_status',
    subject: `Payment confirmed for NOVARA Order ${updatedOrder.orderNumber}`,
    html: `<p>Your payment of <strong>৳${updatedOrder.totalAmount.toLocaleString()}</strong> for order <strong>${updatedOrder.orderNumber}</strong> is verified.</p>`,
  });

  return {
    repairedOrConfirmed: true,
    conflictCancelledOrder: false,
    repairedFromFailed: wasPaymentFailed,
  };
}

// Idempotent, crash-safe SSLCommerz server-verified IPN & callback handlers
export async function handleGatewaySuccess(
  tranId: string,
  valId: string,
  options: { source?: string; ipnEventKey?: string } = {}
): Promise<{
  found: boolean;
  alreadyProcessed?: boolean;
  repaired?: boolean;
  conflictCancelledOrder?: boolean;
  duplicatePaymentDetected?: boolean;
  verified: boolean;
  transientError?: boolean;
  reason?: string;
  orderNumber?: string;
}> {
  if (!tranId) {
    return { found: false, alreadyProcessed: false, verified: false, reason: 'Missing transaction reference.' };
  }

  const tx = await PaymentTransactionModel.findOne({ transactionRef: tranId });
  if (!tx) return { found: false, alreadyProcessed: false, verified: false };

  // Idempotency + split-brain crash recovery:
  // If tx is already verified/refunded, ensure Order was not left unpaid by a crash between writes.
  if (tx.status === 'verified' || tx.status === 'partially_refunded' || tx.status === 'refunded') {
    const alreadySeenIpnKey =
      Boolean(options.ipnEventKey) &&
      Array.isArray(tx.processedIpnKeys) &&
      tx.processedIpnKeys.includes(options.ipnEventKey!);

    const repairOutcome = await runWithOptionalTransaction(async (session) => {
      if (options.ipnEventKey && !alreadySeenIpnKey) {
        await PaymentTransactionModel.updateOne(
          { _id: tx._id },
          { $addToSet: { processedIpnKeys: options.ipnEventKey } },
          session ? { session } : undefined
        );
      }
      return completeOrderConfirmationForVerifiedTx({
        txId: tx._id,
        txOrderId: tx.orderId,
        tranId,
        channel: tx.channel,
        bankTranId: tx.bankTranId,
        capturedAmount: tx.amount,
        isFreshVerify: false,
        sourceLabel: `${options.source || 'callback'}:crash-recovery`,
        session,
      });
    });

    return {
      found: true,
      alreadyProcessed: !repairOutcome.repairedOrConfirmed,
      repaired: repairOutcome.repairedOrConfirmed,
      conflictCancelledOrder: repairOutcome.conflictCancelledOrder,
      verified: true,
      orderNumber: tx.orderNumber,
    };
  }

  const verification = await verifySslCommerzCallback({
    valId,
    tranId,
    expectedAmount: tx.amount,
  });

  if (!verification.verified) {
    // Non-destructive telemetry note only — NEVER poison tx.status to 'failed' here
    // because unverified redirect or tampered query must not block real IPN verification.
    await PaymentTransactionModel.updateOne(
      { _id: tx._id, status: { $in: ['initiating', 'initiated', 'pending'] } },
      {
        $set: {
          rawPayloadSummary: {
            ...(tx.rawPayloadSummary || {}),
            lastUnverifiedReason: verification.reason,
            lastCheckedAt: new Date().toISOString(),
          },
        },
      }
    );
    return {
      found: true,
      verified: false,
      transientError: verification.transientError,
      reason: verification.reason,
      orderNumber: tx.orderNumber,
    };
  }

  const outcome = await runWithOptionalTransaction(async (session) => {
    const claimedTx = await PaymentTransactionModel.findOneAndUpdate(
      { _id: tx._id, status: { $nin: ['verified', 'partially_refunded', 'refunded', 'verifying'] } },
      {
        $set: {
          status: 'verified',
          providerValId: verification.providerValId,
          bankTranId: verification.bankTranId,
          storeAmount: verification.storeAmount,
          riskLevel: verification.riskLevel,
          channel: verification.channel,
          verifiedBy: options.source || 'callback',
          rawPayloadSummary: verification.rawSummary,
          verifiedAt: new Date(),
        },
        ...(options.ipnEventKey ? { $addToSet: { processedIpnKeys: options.ipnEventKey } } : {}),
      },
      { new: true, ...(session ? { session } : {}) }
    );

    if (!claimedTx) {
      const repair = await completeOrderConfirmationForVerifiedTx({
        txId: tx._id,
        txOrderId: tx.orderId,
        tranId,
        channel: tx.channel,
        bankTranId: tx.bankTranId,
        capturedAmount: tx.amount,
        isFreshVerify: false,
        sourceLabel: `${options.source || 'callback'}:concurrent-repair`,
        session,
      });
      return {
        alreadyProcessed: !repair.repairedOrConfirmed,
        repaired: repair.repairedOrConfirmed,
        conflictCancelledOrder: repair.conflictCancelledOrder,
        duplicatePaymentDetected: false,
      };
    }

    const confirm = await completeOrderConfirmationForVerifiedTx({
      txId: claimedTx._id,
      txOrderId: claimedTx.orderId,
      tranId,
      channel: verification.channel,
      bankTranId: verification.bankTranId || claimedTx.bankTranId,
      capturedAmount: verification.amount || claimedTx.amount,
      isFreshVerify: true,
      sourceLabel: options.source || 'callback',
      session,
    });

    if (confirm.conflictCancelledOrder) {
      await PaymentTransactionModel.updateOne(
        { _id: claimedTx._id },
        {
          $set: {
            rawPayloadSummary: {
              ...(verification.rawSummary || {}),
              lateVerificationConflict: true,
            },
          },
        },
        session ? { session } : undefined
      );
    }

    return {
      alreadyProcessed: false,
      repaired: Boolean(confirm.repairedFromFailed),
      conflictCancelledOrder: confirm.conflictCancelledOrder,
      duplicatePaymentDetected: confirm.duplicatePaymentDetected,
    };
  });

  if (!outcome.alreadyProcessed) {
    await recordAuditLog({
      actorEmail: 'sslcommerz-gateway',
      actorRole: 'system',
      action: 'PAYMENT_VERIFIED',
      resourceType: 'PaymentTransaction',
      resourceId: String(tx._id),
      details: {
        orderNumber: tx.orderNumber,
        transactionRef: tranId,
        providerValId: verification.providerValId,
        bankTranId: verification.bankTranId,
        amount: verification.amount,
        source: options.source || 'callback',
        conflictCancelledOrder: outcome.conflictCancelledOrder,
        duplicatePaymentDetected: outcome.duplicatePaymentDetected,
      },
    });
  }

  return {
    found: true,
    alreadyProcessed: outcome.alreadyProcessed,
    repaired: outcome.repaired,
    conflictCancelledOrder: outcome.conflictCancelledOrder,
    duplicatePaymentDetected: outcome.duplicatePaymentDetected,
    verified: true,
    orderNumber: tx.orderNumber,
  };
}

export async function handleGatewayFailureOrCancel(
  tranId: string,
  outcome: 'failed' | 'cancelled',
  sourceLabel: string
) {
  const result = await runWithOptionalTransaction(async (session) => {
    const claimedTx = await PaymentTransactionModel.findOneAndUpdate(
      { transactionRef: tranId, status: { $in: ['initiating', 'initiated', 'pending'] } },
      {
        $set: {
          status: outcome,
          failedReason: `Gateway reported ${outcome} via ${sourceLabel}`,
        },
      },
      { new: true, ...(session ? { session } : {}) }
    );

    if (!claimedTx) {
      const existingTx = await PaymentTransactionModel.findOne(
        { transactionRef: tranId },
        'orderNumber',
        session ? { session } : undefined
      ).lean();
      return {
        found: Boolean(existingTx),
        orderNumber: existingTx?.orderNumber || '',
        claimedOrder: null,
      };
    }

    const claimedOrder = await OrderModel.findOneAndUpdate(
      {
        _id: claimedTx.orderId,
        orderStatus: 'pending',
        paymentStatus: { $nin: ['paid', 'partially_paid', 'partially_refunded', 'refund_pending', 'refunded'] },
      },
      {
        $set: {
          paymentStatus: 'failed',
          orderStatus: 'payment_failed',
          fulfillmentStatus: 'cancelled',
          paymentExpiresAt: null,
        },
        $push: {
          statusHistory: {
            status: 'payment_failed',
            paymentStatus: 'failed',
            fulfillmentStatus: 'cancelled',
            note: `Payment ${outcome} via ${sourceLabel} (${tranId})`,
            createdAt: new Date(),
          },
        },
      },
      { new: true, ...(session ? { session } : {}) }
    );

    if (claimedOrder) {
      await releaseReservedInventory({
        items: claimedOrder.items.map(
          (i: { productId: unknown; variantId?: unknown; sku: string; quantity: number }) => ({
            productId: String(i.productId),
            variantId: i.variantId ? String(i.variantId) : null,
            sku: i.sku,
            quantity: i.quantity,
          })
        ),
        reason: `Payment ${outcome} for ${claimedOrder.orderNumber}`,
        orderId: claimedOrder._id,
        session,
      });
      await releaseOrderCouponRedemption(claimedOrder._id, session);
    }

    return { found: true, orderNumber: claimedTx.orderNumber, claimedOrder };
  });

  if (result.claimedOrder) {
    await recordAuditLog({
      actorEmail: 'sslcommerz-gateway',
      actorRole: 'system',
      action: outcome === 'cancelled' ? 'PAYMENT_CANCELLED' : 'PAYMENT_FAILED',
      resourceType: 'Order',
      resourceId: String(result.claimedOrder._id),
      details: { orderNumber: result.claimedOrder.orderNumber, transactionRef: tranId, sourceLabel },
    });

    void emitAdminNotification({
      type: 'payment_failed',
      title: `Payment ${outcome === 'cancelled' ? 'Cancelled' : 'Failed'} · ${result.claimedOrder.orderNumber}`,
      message: `Online payment (${tranId}) ${outcome} via ${sourceLabel}.`,
      orderNumber: result.claimedOrder.orderNumber,
      orderId: result.claimedOrder._id,
      targetPath: '/admin/payments',
      entityType: 'order',
      entityId: String(result.claimedOrder._id),
      dedupKey: `payment_failed:${tranId}`,
    });
  }

  return { found: result.found, orderNumber: result.orderNumber };
}

function readCallbackPayload(req: Request): Record<string, unknown> {
  const query = (req.query || {}) as Record<string, unknown>;
  const body = (req.body || {}) as Record<string, unknown>;
  return { ...query, ...body };
}

router.post(
  '/sslcommerz/ipn',
  asyncHandler(async (req, res) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const tranId = String(body.tran_id || '').trim();
    const valId = String(body.val_id || '').trim();
    const status = String(body.status || '').trim().toUpperCase();

    if (!tranId) {
      res.status(400).json({ error: 'Missing tran_id' });
      return;
    }

    // Always verify IPN authenticity BEFORE processing any status (including VALID / VALIDATED)
    if (!isAuthorizedSslCommerzIpn(body, req.headers as Record<string, unknown>)) {
      await recordAuditLog({
        actorEmail: 'untrusted-webhook',
        actorRole: 'anonymous',
        action: 'IPN_VERIFICATION_REJECTED',
        resourceType: 'PaymentTransaction',
        details: { tranId, status, ip: req.ip },
        ipAddress: req.ip,
      });
      res.status(403).json({
        error: 'Invalid payment IPN signature',
        code: 'IPN_VERIFICATION_FAILED',
      });
      return;
    }

    const ipnEventKey = `${status}:${tranId}:${valId}:${String(body.amount || '')}`;

    if (status === 'VALID' || status === 'VALIDATED') {
      const result = await handleGatewaySuccess(tranId, valId, {
        source: 'sslcommerz_ipn',
        ipnEventKey,
      });
      if (!result.verified && result.transientError) {
        res.status(503).json({
          ok: false,
          error: result.reason || 'Gateway validation temporarily unavailable; retry IPN.',
          code: 'GATEWAY_VALIDATOR_TRANSIENT_ERROR',
        });
        return;
      }
      res.json({ ok: true, ...result });
      return;
    }

    if (status === 'FAILED' || status === 'CANCELLED') {
      const outcome = status === 'CANCELLED' ? 'cancelled' : 'failed';
      await handleGatewayFailureOrCancel(tranId, outcome, 'gateway IPN');
    }

    res.json({ ok: true });
  })
);

const handleSuccessRedirect = asyncHandler(async (req, res) => {
  const payload = readCallbackPayload(req);
  const tranId = String(payload.tran_id || '').trim();
  const valId = String(payload.val_id || '').trim();
  const result = await handleGatewaySuccess(tranId, valId, { source: 'sslcommerz_success_redirect' });
  const encodedOrder = encodeURIComponent(result.orderNumber || '');
  const dest = result.verified
    ? `${env.appUrl}/order-success/${encodedOrder}?payment=verified`
    : `${env.appUrl}/order-success/${encodedOrder}?payment=unverified`;
  res.redirect(302, dest);
});

router.post('/sslcommerz/success', handleSuccessRedirect);
router.get('/sslcommerz/success', handleSuccessRedirect);

const handleFailRedirect = asyncHandler(async (req, res) => {
  const body = readCallbackPayload(req);
  const tranId = String(body.tran_id || '').trim();
  let orderNumber = '';
  if (tranId && isAuthorizedSslCommerzIpn(body, req.headers as Record<string, unknown>)) {
    const outcome = await handleGatewayFailureOrCancel(tranId, 'failed', 'gateway fail callback');
    orderNumber = outcome.orderNumber;
  } else if (tranId) {
    const tx = await PaymentTransactionModel.findOne({ transactionRef: tranId })
      .select('orderNumber')
      .lean();
    orderNumber = tx?.orderNumber || '';
  }
  res.redirect(302, `${env.appUrl}/order-success/${encodeURIComponent(orderNumber)}?payment=failed`);
});

router.post('/sslcommerz/fail', handleFailRedirect);
router.get('/sslcommerz/fail', handleFailRedirect);

const handleCancelRedirect = asyncHandler(async (req, res) => {
  const body = readCallbackPayload(req);
  const tranId = String(body.tran_id || '').trim();
  let orderNumber = '';
  if (tranId && isAuthorizedSslCommerzIpn(body, req.headers as Record<string, unknown>)) {
    const outcome = await handleGatewayFailureOrCancel(
      tranId,
      'cancelled',
      'gateway cancel callback'
    );
    orderNumber = outcome.orderNumber;
  } else if (tranId) {
    const tx = await PaymentTransactionModel.findOne({ transactionRef: tranId })
      .select('orderNumber')
      .lean();
    orderNumber = tx?.orderNumber || '';
  }
  res.redirect(302, `${env.appUrl}/order-success/${encodeURIComponent(orderNumber)}?payment=cancelled`);
});

router.post('/sslcommerz/cancel', handleCancelRedirect);
router.get('/sslcommerz/cancel', handleCancelRedirect);

// ADMIN: Transactions, Reconciliation & Refunds
router.get(
  '/admin/transactions',
  requireAuth,
  requirePermission('payments:read'),
  asyncHandler(async (req, res) => {
    const status = typeof req.query.status === 'string' ? req.query.status.trim() : '';
    const provider = typeof req.query.provider === 'string' ? req.query.provider.trim() : '';
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const page = Math.max(1, Number(req.query.page || 1));
    const limit = Math.min(100, Math.max(1, Number(req.query.limit || 50)));

    const txFilter: Record<string, unknown> = {};
    if (status) txFilter.status = status;
    if (provider) txFilter.provider = provider;
    if (q) {
      const escaped = escapeRegex(q);
      txFilter.$or = [
        { orderNumber: { $regex: escaped, $options: 'i' } },
        { transactionRef: { $regex: escaped, $options: 'i' } },
        { bankTranId: { $regex: escaped, $options: 'i' } },
        { providerValId: { $regex: escaped, $options: 'i' } },
      ];
    }

    const [transactions, total, refunds, codEnabled] = await Promise.all([
      PaymentTransactionModel.find(txFilter)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit),
      PaymentTransactionModel.countDocuments(txFilter),
      RefundRecordModel.find().sort({ createdAt: -1 }).limit(100).populate('processedBy', 'name email'),
      resolveCodEnabledFromSettings(),
    ]);
    res.json({
      transactions,
      total,
      page,
      totalPages: Math.max(1, Math.ceil(total / limit)),
      refunds,
      gatewayStatus: getPaymentGatewayStatus(codEnabled),
    });
  })
);

router.post(
  '/admin/transactions/:id/reconcile',
  requireAuth,
  requirePermission('payments:reconcile'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    if (!mongoose.Types.ObjectId.isValid(String(req.params.id))) {
      res.status(400).json({ error: 'Invalid transaction ID.' });
      return;
    }

    const tx = await PaymentTransactionModel.findById(req.params.id);
    if (!tx) {
      res.status(404).json({ error: 'Payment transaction not found.' });
      return;
    }
    if (tx.provider !== 'sslcommerz') {
      res.status(400).json({ error: 'Gateway reconciliation applies only to SSLCommerz transactions.' });
      return;
    }

    const queryResult = await querySslCommerzTransactionByTranId(tx.transactionRef);
    if (queryResult.transientError) {
      res.status(503).json({
        error: queryResult.reason || 'Gateway status check failed temporarily.',
        code: 'GATEWAY_UNREACHABLE',
      });
      return;
    }

    if (queryResult.verified && queryResult.valId) {
      const outcome = await handleGatewaySuccess(tx.transactionRef, queryResult.valId, {
        source: `admin_reconcile:${req.user!.email}`,
      });
      const [updatedTx, updatedOrder] = await Promise.all([
        PaymentTransactionModel.findById(tx._id),
        OrderModel.findById(tx.orderId),
      ]);
      res.json({
        reconciled: true,
        outcome,
        queryResult,
        transaction: updatedTx,
        order: updatedOrder,
      });
      return;
    }

    res.json({
      reconciled: false,
      queryResult,
      transaction: tx,
    });
  })
);

router.post(
  '/admin/refunds',
  requireAuth,
  requirePermission('payments:refund'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const schema = z.object({
      orderId: z.string().min(1),
      amount: z.number().min(1),
      method: z.string().trim().min(2).max(60),
      reason: z.string().trim().min(3).max(300),
      manualOverride: z.boolean().optional(),
      offlineChannel: z.string().trim().max(80).optional(),
      offlineReference: z.string().trim().max(120).optional(),
    });
    const parsed = schema.parse(req.body);
    if (!mongoose.Types.ObjectId.isValid(parsed.orderId)) {
      res.status(400).json({ error: 'Invalid order ID.' });
      return;
    }

    const order = await OrderModel.findById(parsed.orderId);
    if (!order) {
      res.status(404).json({ error: 'Order not found' });
      return;
    }

    if (!['paid', 'partially_paid', 'partially_refunded', 'refund_pending'].includes(order.paymentStatus)) {
      res.status(400).json({ error: 'Only paid or partially paid/refunded orders can be refunded.' });
      return;
    }

    const requestedAmount = roundCurrency(parsed.amount);
    if (!Number.isFinite(requestedAmount) || requestedAmount <= 0) {
      res.status(400).json({ error: 'Refund amount must be greater than ৳0.' });
      return;
    }

    const maxRefundable = getOrderMaxRefundableAmount(order);
    if (maxRefundable <= 0 || requestedAmount > maxRefundable) {
      res.status(400).json({
        error: `Refund amount cannot exceed eligible paid balance (৳${maxRefundable.toLocaleString()}).`,
      });
      return;
    }

    // Recompute existing committed refunds to validate cumulative ceiling
    const existingRefunds = await RefundRecordModel.find({
      orderId: order._id,
      refundType: { $ne: 'duplicate_payment_refund' },
      status: { $in: ['submitting', 'pending', 'processed'] },
    });
    const alreadyCommitted = roundCurrency(
      existingRefunds.reduce((sum, r) => sum + Number(r.amount || 0), 0)
    );
    if (roundCurrency(alreadyCommitted + requestedAmount) > maxRefundable) {
      res.status(409).json({
        error: `Cumulative refund (৳${roundCurrency(alreadyCommitted + requestedAmount)}) exceeds eligible paid balance (৳${maxRefundable}).`,
        code: 'REFUND_EXCEEDS_TOTAL',
      });
      return;
    }

    const tx = await PaymentTransactionModel.findOne({
      orderId: order._id,
      isDuplicateCapture: { $ne: true },
    }).sort({ createdAt: -1 });
    const useGatewayApi = order.paymentMethod === 'sslcommerz' && !parsed.manualOverride;

    let resolvedBankTranId: string | undefined;
    if (useGatewayApi) {
      resolvedBankTranId =
        tx?.bankTranId ||
        (typeof tx?.rawPayloadSummary?.bank_tran_id === 'string'
          ? tx.rawPayloadSummary.bank_tran_id
          : undefined);

      if (!resolvedBankTranId) {
        res.status(400).json({
          error:
            'SSLCommerz gateway refund requires bank_tran_id from a verified payment transaction. Enable manualOverride for an offline bank/MFS disbursement.',
          code: 'MISSING_BANK_TRAN_ID',
        });
        return;
      }
    }

    const reference = `RF-${order.orderNumber}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
    const refundMode: 'gateway_api' | 'manual_offline' = useGatewayApi ? 'gateway_api' : 'manual_offline';

    // Atomically reserve pendingRefundAmount + create RefundRecord (transactional when supported, with explicit compensation fallback)
    const createdReservation = await runWithOptionalTransaction(async (session) => {
      const reservedOrder = await OrderModel.findOneAndUpdate(
        {
          _id: order._id,
          paymentStatus: { $in: ['paid', 'partially_paid', 'partially_refunded', 'refund_pending'] },
          $expr: {
            $lte: [
              {
                $add: [
                  { $ifNull: ['$refundedAmount', 0] },
                  { $ifNull: ['$pendingRefundAmount', 0] },
                  requestedAmount,
                ],
              },
              maxRefundable,
            ],
          },
        },
        { $inc: { pendingRefundAmount: requestedAmount } },
        { new: true, ...(session ? { session } : {}) }
      );

      if (!reservedOrder) {
        return { reservedOrder: null, refundDoc: null };
      }

      try {
        const created = await RefundRecordModel.create(
          [
            {
              orderId: order._id,
              orderNumber: order.orderNumber,
              transactionId: tx?._id,
              amount: requestedAmount,
              method: parsed.method,
              refundMode,
              refundType: 'order_refund',
              reference,
              bankTranId: resolvedBankTranId,
              status: useGatewayApi ? 'submitting' : 'pending',
              reason: parsed.reason,
              retryCount: 0,
              offlineSettlement:
                !useGatewayApi && (parsed.offlineChannel || parsed.offlineReference)
                  ? {
                      channel: parsed.offlineChannel || parsed.method,
                      reference: parsed.offlineReference,
                    }
                  : undefined,
              processedBy: req.user!._id,
              processedAt: null,
            },
          ],
          session ? { session } : undefined
        );
        const refundDoc = Array.isArray(created) ? created[0] : created;
        return { reservedOrder, refundDoc };
      } catch (createErr) {
        if (!session) {
          await OrderModel.findOneAndUpdate(
            { _id: order._id, pendingRefundAmount: { $gte: requestedAmount } },
            { $inc: { pendingRefundAmount: -requestedAmount } }
          ).catch(() => {});
        }
        throw createErr;
      }
    });

    if (!createdReservation.reservedOrder || !createdReservation.refundDoc) {
      res.status(409).json({
        error: 'Concurrent refund reservation exceeded remaining refundable balance.',
        code: 'REFUND_CONCURRENT_CONFLICT',
      });
      return;
    }

    const reservedOrder = createdReservation.reservedOrder;
    const refund = createdReservation.refundDoc;

    if (useGatewayApi && resolvedBankTranId) {
      try {
        const gatewayResult = await initiateSslCommerzRefund({
          bankTranId: resolvedBankTranId,
          refundAmount: requestedAmount,
          refundRemarks: parsed.reason,
          refId: reference,
        });

        const resolvedStatus = gatewayResult.transientError ? 'pending' : gatewayResult.status;
        refund.status = resolvedStatus;
        refund.refundRefId = gatewayResult.refundRefId;
        refund.providerStatus = gatewayResult.transientError
          ? gatewayResult.providerStatus || 'TIMEOUT_RECONCILIATION_REQUIRED'
          : gatewayResult.providerStatus;
        refund.needsReconciliation = Boolean(gatewayResult.transientError);
        refund.failureReason = gatewayResult.errorReason;
        refund.processedAt = resolvedStatus === 'processed' ? new Date() : null;
        refund.attempts = [
          {
            attemptNumber: 1,
            refId: reference,
            refundRefId: gatewayResult.refundRefId,
            status: resolvedStatus,
            providerStatus: refund.providerStatus,
            errorReason: gatewayResult.errorReason,
            attemptedAt: new Date(),
          },
        ];
        await refund.save();
      } catch (gwErr) {
        refund.status = 'pending';
        refund.providerStatus = 'GATEWAY_ERROR_RECONCILIATION_REQUIRED';
        refund.needsReconciliation = true;
        refund.failureReason =
          gwErr instanceof Error ? gwErr.message : 'Unexpected gateway error during refund initiation';
        await refund.save().catch(() => {});
      }
    }

    const syncedOrder = (await syncOrderAndTxAfterRefundMutation(order._id)) || reservedOrder;
    syncedOrder.statusHistory.push({
      status: syncedOrder.orderStatus,
      paymentStatus: syncedOrder.paymentStatus,
      note:
        refundMode === 'gateway_api'
          ? `SSLCommerz refund ${refund.status} (৳${requestedAmount}): ${parsed.reason}`
          : `Manual offline refund queued as pending (৳${requestedAmount}): ${parsed.reason}`,
      actorId: req.user!._id,
      actorRole: req.user!.role,
      createdAt: new Date(),
    });
    await syncedOrder.save();

    await recordAuditLog({
      actorId: req.user!._id,
      actorEmail: req.user!.email,
      actorRole: req.user!.role,
      action: 'PROCESS_REFUND',
      resourceType: 'Order',
      resourceId: String(order._id),
      details: {
        orderNumber: order.orderNumber,
        amount: requestedAmount,
        reason: parsed.reason,
        refundMode,
        status: refund.status,
        refundRefId: refund.refundRefId,
        needsReconciliation: Boolean(refund.needsReconciliation),
      },
      ipAddress: req.ip,
    });

    if (refund.status === 'processed' || refund.status === 'pending') {
      void sendTransactionalEmail({
        userId: String(order.userId),
        email: order.customerEmail,
        type: 'refund_update',
        subject:
          refund.status === 'processed'
            ? `Refund Processed for Order ${order.orderNumber}`
            : `Refund Initiated for Order ${order.orderNumber}`,
        html:
          refund.status === 'processed'
            ? `<p>A refund of <strong>৳${requestedAmount.toLocaleString()}</strong> has been processed for order <strong>${order.orderNumber}</strong>.</p>`
            : `<p>A refund of <strong>৳${requestedAmount.toLocaleString()}</strong> has been initiated (${refundMode === 'gateway_api' ? 'gateway processing' : 'manual settlement pending'}) for order <strong>${order.orderNumber}</strong>.</p>`,
      });
    }

    void emitAdminNotification({
      type: 'refund_update',
      title: `Refund ${refund.status === 'processed' ? 'Processed' : refund.status === 'failed' ? 'Failed' : 'Initiated'} · ${order.orderNumber}`,
      message: `৳${requestedAmount.toLocaleString()} refund (${refund.reference}) is ${refund.status}.`,
      orderNumber: order.orderNumber,
      orderId: order._id,
      targetPath: '/admin/payments',
      entityType: 'refund',
      entityId: String(refund._id),
      dedupKey: `refund:${refund._id}:${refund.status}`,
    });

    res.status(201).json({ refund, order: syncedOrder });
  })
);

router.patch(
  '/admin/refunds/:id',
  requireAuth,
  requirePermission('payments:refund'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const schema = z.object({
      action: z.enum(['complete', 'reject', 'retry']),
      note: z.string().trim().max(300).optional(),
      offlineChannel: z.string().trim().max(80).optional(),
      offlineReference: z.string().trim().max(120).optional(),
    });
    const parsed = schema.parse(req.body);
    if (!mongoose.Types.ObjectId.isValid(String(req.params.id))) {
      res.status(400).json({ error: 'Invalid refund ID.' });
      return;
    }

    const refund = await RefundRecordModel.findById(req.params.id);
    if (!refund) {
      res.status(404).json({ error: 'Refund record not found' });
      return;
    }

    if (parsed.action === 'retry') {
      const isQueuedInitialSubmission =
        refund.status === 'pending' &&
        refund.providerStatus === 'AWAITING_GATEWAY_SUBMISSION' &&
        !refund.refundRefId &&
        !refund.needsReconciliation;

      if (
        refund.refundMode !== 'gateway_api' ||
        !refund.bankTranId ||
        (!isQueuedInitialSubmission && refund.status !== 'failed')
      ) {
        if (
          refund.needsReconciliation ||
          ['TIMEOUT_RECONCILIATION_REQUIRED', 'GATEWAY_ERROR_RECONCILIATION_REQUIRED', 'CRASH_RECOVERY_RECONCILE'].includes(
            refund.providerStatus || ''
          )
        ) {
          res.status(409).json({
            error:
              'Refund timed out or failed ambiguously without confirmed gateway status. Sync or reconcile with SSLCommerz Merchant Panel before retrying.',
            code: 'REFUND_RECONCILIATION_REQUIRED',
          });
          return;
        }
        res.status(400).json({
          error:
            'Only failed gateway refunds or queued refunds awaiting initial SSLCommerz submission can be retried.',
        });
        return;
      }

      if (
        refund.needsReconciliation ||
        (!refund.refundRefId &&
          ['TIMEOUT_RECONCILIATION_REQUIRED', 'GATEWAY_ERROR_RECONCILIATION_REQUIRED', 'CRASH_RECOVERY_RECONCILE'].includes(
            refund.providerStatus || ''
          ))
      ) {
        res.status(409).json({
          error:
            'Refund timed out or failed ambiguously without a gateway refundRefId. Reconcile in SSLCommerz Merchant Panel before retrying.',
          code: 'REFUND_RECONCILIATION_REQUIRED',
        });
        return;
      }

      const previousRefundStatus = refund.status;
      // Atomic state claim so two admins cannot retry/submit the same refund simultaneously
      const claimedRefund = await RefundRecordModel.findOneAndUpdate(
        { _id: refund._id, refundMode: 'gateway_api', status: previousRefundStatus },
        { $set: { status: 'submitting' } },
        { new: true }
      );
      if (!claimedRefund) {
        res.status(409).json({ error: 'Refund retry is already in progress or state changed.' });
        return;
      }

      const isDuplicateRefund = claimedRefund.refundType === 'duplicate_payment_refund';
      const shouldReservePendingBalance = previousRefundStatus === 'failed' && !isDuplicateRefund;
      let reservedForRetry = false;
      let initiationStarted = false;

      try {
        if (shouldReservePendingBalance) {
          const targetOrder = await OrderModel.findById(refund.orderId);
          const retryMaxRefundable = targetOrder
            ? getOrderMaxRefundableAmount(targetOrder)
            : roundCurrency(refund.amount);
          const reservedOrder = await OrderModel.findOneAndUpdate(
            {
              _id: refund.orderId,
              $expr: {
                $lte: [
                  {
                    $add: [
                      { $ifNull: ['$refundedAmount', 0] },
                      { $ifNull: ['$pendingRefundAmount', 0] },
                      refund.amount,
                    ],
                  },
                  retryMaxRefundable,
                ],
              },
            },
            { $inc: { pendingRefundAmount: refund.amount } },
            { new: true }
          );
          if (!reservedOrder) {
            await RefundRecordModel.updateOne(
              { _id: refund._id },
              { $set: { status: previousRefundStatus } }
            );
            res.status(409).json({ error: 'Order refundable balance is insufficient for retry.' });
            return;
          }
          reservedForRetry = true;
        }

        // Check existing refundRefId on gateway first to avoid duplicate disbursement after prior timeout
        let gatewayResult = claimedRefund.refundRefId
          ? await querySslCommerzRefundStatus(claimedRefund.refundRefId)
          : null;

        if (gatewayResult?.transientError) {
          claimedRefund.status = previousRefundStatus;
          await claimedRefund.save();
          if (reservedForRetry) {
            await OrderModel.findOneAndUpdate(
              { _id: refund.orderId, pendingRefundAmount: { $gte: refund.amount } },
              { $inc: { pendingRefundAmount: -refund.amount } }
            );
          }
          res.status(503).json({
            error:
              gatewayResult.errorReason ||
              'Unable to verify existing gateway refund status right now. Retry aborted safely.',
            code: 'GATEWAY_UNREACHABLE',
          });
          return;
        }

        const nextAttemptNumber = isQueuedInitialSubmission
          ? claimedRefund.retryCount || 0
          : (claimedRefund.retryCount || 0) + 1;
        const retryRefId = isQueuedInitialSubmission
          ? claimedRefund.reference
          : `${claimedRefund.reference}-A${nextAttemptNumber}`;

        if (!gatewayResult || gatewayResult.status === 'failed') {
          initiationStarted = true;
          gatewayResult = await initiateSslCommerzRefund({
            bankTranId: claimedRefund.bankTranId!,
            refundAmount: claimedRefund.amount,
            refundRemarks: parsed.note || claimedRefund.reason || 'Customer order refund',
            refId: retryRefId,
          });
        }

        const resolvedStatus = gatewayResult.transientError ? 'pending' : gatewayResult.status;
        claimedRefund.retryCount = nextAttemptNumber;
        claimedRefund.status = resolvedStatus;
        claimedRefund.refundRefId = gatewayResult.refundRefId || claimedRefund.refundRefId;
        claimedRefund.providerStatus = gatewayResult.transientError
          ? gatewayResult.providerStatus || 'TIMEOUT_RECONCILIATION_REQUIRED'
          : gatewayResult.providerStatus;
        claimedRefund.needsReconciliation = Boolean(gatewayResult.transientError);
        claimedRefund.failureReason = gatewayResult.errorReason;
        claimedRefund.processedAt = resolvedStatus === 'processed' ? new Date() : null;
        claimedRefund.attempts = [
          ...(claimedRefund.attempts || []),
          {
            attemptNumber: isQueuedInitialSubmission ? 1 : nextAttemptNumber + 1,
            refId: retryRefId,
            refundRefId: gatewayResult.refundRefId,
            status: resolvedStatus,
            providerStatus: claimedRefund.providerStatus,
            errorReason: gatewayResult.errorReason,
            attemptedAt: new Date(),
          },
        ];
        await claimedRefund.save();
        refund.set(claimedRefund.toObject());
      } catch (retryErr) {
        if (!initiationStarted) {
          await RefundRecordModel.updateOne(
            { _id: refund._id },
            { $set: { status: previousRefundStatus } }
          ).catch(() => {});
          if (reservedForRetry) {
            await OrderModel.findOneAndUpdate(
              { _id: refund.orderId, pendingRefundAmount: { $gte: refund.amount } },
              { $inc: { pendingRefundAmount: -refund.amount } }
            ).catch(() => {});
          }
        } else {
          await RefundRecordModel.updateOne(
            { _id: refund._id },
            {
              $set: {
                status: 'pending',
                needsReconciliation: true,
                providerStatus: 'GATEWAY_ERROR_RECONCILIATION_REQUIRED',
                failureReason:
                  retryErr instanceof Error ? retryErr.message : 'Unexpected retry failure',
              },
            }
          ).catch(() => {});
        }
        throw retryErr;
      }
    } else if (parsed.action === 'complete') {
      if (refund.refundMode === 'gateway_api') {
        res.status(400).json({
          error:
            'Gateway API refunds cannot be marked settled manually. Use Sync Status to confirm settlement with SSLCommerz.',
          code: 'GATEWAY_MANUAL_COMPLETE_FORBIDDEN',
        });
        return;
      }
      if (refund.status !== 'pending') {
        res.status(400).json({ error: 'Only pending manual offline refunds can be marked settled.' });
        return;
      }
      refund.status = 'processed';
      refund.providerStatus = refund.providerStatus || 'MANUAL_SETTLED';
      refund.needsReconciliation = false;
      refund.processedAt = new Date();
      refund.offlineSettlement = {
        channel: parsed.offlineChannel || refund.offlineSettlement?.channel || refund.method,
        reference: parsed.offlineReference || refund.offlineSettlement?.reference,
        note: parsed.note || refund.offlineSettlement?.note,
        settledBy: req.user!._id,
        settledAt: new Date(),
      };
      await refund.save();
    } else if (parsed.action === 'reject') {
      if (refund.status !== 'pending' && refund.status !== 'failed') {
        res.status(400).json({ error: 'Only pending or failed refunds can be rejected.' });
        return;
      }
      refund.status = 'rejected';
      refund.needsReconciliation = false;
      refund.failureReason = parsed.note || 'Rejected by finance administrator';
      await refund.save();
    }

    const syncedOrder = await syncOrderAndTxAfterRefundMutation(refund.orderId);
    if (syncedOrder) {
      syncedOrder.statusHistory.push({
        status: syncedOrder.orderStatus,
        paymentStatus: syncedOrder.paymentStatus,
        note: `Refund ${refund.reference} updated (${parsed.action}) -> ${refund.status}${parsed.note ? `: ${parsed.note}` : ''}`,
        actorId: req.user!._id,
        actorRole: req.user!.role,
        createdAt: new Date(),
      });
      await syncedOrder.save();
    }

    await recordAuditLog({
      actorId: req.user!._id,
      actorEmail: req.user!.email,
      actorRole: req.user!.role,
      action: `REFUND_${parsed.action.toUpperCase()}`,
      resourceType: 'RefundRecord',
      resourceId: String(refund._id),
      details: {
        orderNumber: refund.orderNumber,
        status: refund.status,
        note: parsed.note,
        offlineReference: parsed.offlineReference,
        needsReconciliation: Boolean(refund.needsReconciliation),
      },
      ipAddress: req.ip,
    });

    void emitAdminNotification({
      type: 'refund_update',
      title: `Refund ${refund.status} · ${refund.orderNumber}`,
      message: `Refund ${refund.reference} updated (${parsed.action}) to ${refund.status}.`,
      orderNumber: refund.orderNumber,
      orderId: refund.orderId,
      targetPath: '/admin/payments',
      entityType: 'refund',
      entityId: String(refund._id),
      dedupKey: `refund:${refund._id}:${refund.status}`,
    });

    if (syncedOrder?.customerEmail && (refund.status === 'processed' || refund.status === 'rejected')) {
      const amountLabel = `৳${Number(refund.amount || 0).toLocaleString()}`;
      void sendTransactionalEmail({
        userId: String(syncedOrder.userId),
        email: syncedOrder.customerEmail,
        type: 'refund_update',
        subject:
          refund.status === 'processed'
            ? `Refund Settled for Order ${syncedOrder.orderNumber}`
            : `Refund Request Update for Order ${syncedOrder.orderNumber}`,
        html:
          refund.status === 'processed'
            ? `<p>Hello ${escapeHtml(syncedOrder.customerName || 'Customer')},</p><p>Your refund of <strong>${amountLabel}</strong> for order <strong>${escapeHtml(syncedOrder.orderNumber)}</strong> (Reference: <code>${escapeHtml(refund.reference)}</code>) has been marked settled.</p>`
            : `<p>Your refund request of <strong>${amountLabel}</strong> for order <strong>${escapeHtml(syncedOrder.orderNumber)}</strong> (Reference: <code>${escapeHtml(refund.reference)}</code>) could not be approved${refund.failureReason ? `: ${escapeHtml(refund.failureReason)}` : '.'}</p>`,
      });
    }

    res.json({ refund, order: syncedOrder });
  })
);

router.post(
  '/admin/refunds/:id/sync',
  requireAuth,
  requirePermission('payments:refund'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    if (!mongoose.Types.ObjectId.isValid(String(req.params.id))) {
      res.status(400).json({ error: 'Invalid refund ID.' });
      return;
    }

    const refund = await RefundRecordModel.findById(req.params.id);
    if (!refund) {
      res.status(404).json({ error: 'Refund record not found' });
      return;
    }
    if (refund.refundMode !== 'gateway_api' || !refund.refundRefId) {
      res.status(400).json({ error: 'Only gateway refunds with a refundRefId can be synced.' });
      return;
    }

    const statusResult = await querySslCommerzRefundStatus(refund.refundRefId);
    if (statusResult.transientError) {
      res.status(503).json({
        error:
          statusResult.errorReason ||
          'SSLCommerz refund status API is temporarily unreachable. Existing refund state preserved.',
        code: 'GATEWAY_UNREACHABLE',
        refund,
      });
      return;
    }

    refund.providerStatus = statusResult.providerStatus;
    refund.status = statusResult.status;
    refund.failureReason = statusResult.errorReason;
    refund.needsReconciliation = false;
    if (statusResult.status === 'processed' && !refund.processedAt) {
      refund.processedAt = new Date();
    }
    await refund.save();

    const syncedOrder = await syncOrderAndTxAfterRefundMutation(refund.orderId);
    await recordAuditLog({
      actorId: req.user!._id,
      actorEmail: req.user!.email,
      actorRole: req.user!.role,
      action: 'SYNC_GATEWAY_REFUND',
      resourceType: 'RefundRecord',
      resourceId: String(refund._id),
      details: { orderNumber: refund.orderNumber, status: refund.status, providerStatus: refund.providerStatus },
      ipAddress: req.ip,
    });

    void emitAdminNotification({
      type: 'refund_update',
      title: `Refund Synced (${refund.status}) · ${refund.orderNumber}`,
      message: `Gateway sync updated refund ${refund.reference} to ${refund.status}.`,
      orderNumber: refund.orderNumber,
      orderId: refund.orderId,
      targetPath: '/admin/payments',
      entityType: 'refund',
      entityId: String(refund._id),
      dedupKey: `refund:${refund._id}:${refund.status}`,
    });

    if (syncedOrder?.customerEmail && (refund.status === 'processed' || refund.status === 'rejected')) {
      const amountLabel = `৳${Number(refund.amount || 0).toLocaleString()}`;
      void sendTransactionalEmail({
        userId: String(syncedOrder.userId),
        email: syncedOrder.customerEmail,
        type: 'refund_update',
        subject:
          refund.status === 'processed'
            ? `Refund Completed for Order ${syncedOrder.orderNumber}`
            : `Refund Update for Order ${syncedOrder.orderNumber}`,
        html:
          refund.status === 'processed'
            ? `<p>Your gateway refund of <strong>${amountLabel}</strong> for order <strong>${escapeHtml(syncedOrder.orderNumber)}</strong> (Reference: <code>${escapeHtml(refund.reference)}</code>) is now completed.</p>`
            : `<p>Your gateway refund of <strong>${amountLabel}</strong> for order <strong>${escapeHtml(syncedOrder.orderNumber)}</strong> (Reference: <code>${escapeHtml(refund.reference)}</code>) was marked rejected.</p>`,
      });
    }

    res.json({ refund, order: syncedOrder });
  })
);

export default router;
