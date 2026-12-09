import mongoose from 'mongoose';
import { env } from '../../config/env.ts';
import { getDatabaseStatus } from '../../database/connection.ts';
import { emitAdminNotification } from '../../services/adminNotification.service.ts';
import { recordAuditLog } from '../../services/audit.service.ts';
import {
  querySslCommerzRefundStatus,
  querySslCommerzTransactionByTranId,
} from '../../services/payment.service.ts';
import { InventoryReservationModel } from '../inventory/inventory.model.ts';
import { releaseReservedInventory } from '../inventory/inventory.routes.ts';
import { handleGatewaySuccess } from '../payments/payments.routes.ts';
import { OrderModel, PaymentTransactionModel, RefundRecordModel } from './order.model.ts';
import { releaseOrderCouponRedemption } from './orderCoupon.service.ts';
import {
  ensureCancellationRefundWorkflow,
  syncOrderAndTxAfterRefundMutation,
} from './orderRefund.service.ts';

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

export interface AbandonedOrderSweepResult {
  scanned: number;
  expired: number;
  reconciled: number;
  orderNumbers: string[];
}

export interface OrphanReconciliationResult {
  reservationsChecked: number;
  releasedReservations: number;
  queuedRefunds: number;
}

export async function expireAbandonedOnlineOrders(
  now: Date = new Date()
): Promise<AbandonedOrderSweepResult> {
  if (!getDatabaseStatus().connected) {
    return { scanned: 0, expired: 0, reconciled: 0, orderNumbers: [] };
  }

  const candidates = await OrderModel.find({
    orderStatus: 'pending',
    paymentMethod: 'sslcommerz',
    paymentStatus: { $in: ['unpaid', 'pending'] },
    paymentExpiresAt: { $lte: now },
  })
    .sort({ paymentExpiresAt: 1 })
    .limit(100)
    .lean();

  const expiredOrderNumbers: string[] = [];
  let reconciledCount = 0;

  for (const candidate of candidates) {
    // Before cancelling an expired online order, reconcile local verified tx or SSLCommerz status
    // so a customer whose IPN was delayed or missed is never unfairly cancelled after paying.
    const latestTx = await PaymentTransactionModel.findOne({ orderId: candidate._id })
      .sort({ createdAt: -1 })
      .lean();

    if (
      latestTx &&
      (latestTx.status === 'verified' ||
        latestTx.status === 'partially_refunded' ||
        latestTx.status === 'refunded') &&
      latestTx.providerValId
    ) {
      const repair = await handleGatewaySuccess(latestTx.transactionRef, latestTx.providerValId, {
        source: 'expiration_sweep_repair',
      });
      if (repair.verified) {
        reconciledCount += 1;
        continue;
      }
    }

    if (latestTx?.transactionRef && env.payment.isGatewayConfigured) {
      const gatewayLookup = await querySslCommerzTransactionByTranId(latestTx.transactionRef);
      if (gatewayLookup.transientError) {
        // Gateway unreachable right now — defer expiration rather than falsely cancelling a potentially paid order
        continue;
      }
      if (gatewayLookup.verified && gatewayLookup.valId) {
        const reconciled = await handleGatewaySuccess(
          latestTx.transactionRef,
          gatewayLookup.valId,
          { source: 'expiration_sweep_gateway_reconcile' }
        );
        if (reconciled.verified) {
          reconciledCount += 1;
          continue;
        }
      }
    }

    const claimed = await runWithOptionalTransaction(async (session) => {
      const orderDoc = await OrderModel.findOneAndUpdate(
        {
          _id: candidate._id,
          orderStatus: 'pending',
          paymentMethod: 'sslcommerz',
          paymentStatus: { $in: ['unpaid', 'pending'] },
        },
        {
          $set: {
            orderStatus: 'cancelled',
            fulfillmentStatus: 'cancelled',
            paymentStatus: 'failed',
            cancelledAt: now,
            cancellationReason: 'Online payment session expired before completion',
            paymentExpiresAt: null,
          },
          $push: {
            statusHistory: {
              status: 'cancelled',
              paymentStatus: 'failed',
              fulfillmentStatus: 'cancelled',
              note: 'Auto-cancelled after online payment reservation window expired.',
              actorRole: 'system',
              createdAt: now,
            },
          },
        },
        { new: true, ...(session ? { session } : {}) }
      );

      if (!orderDoc) return null;

      await PaymentTransactionModel.updateMany(
        { orderId: orderDoc._id, status: { $in: ['initiating', 'initiated', 'pending'] } },
        { $set: { status: 'expired', failedReason: 'Payment reservation window expired.' } },
        session ? { session } : undefined
      );

      await releaseReservedInventory({
        items: orderDoc.items.map(
          (i: { productId: unknown; variantId?: unknown; sku: string; quantity: number }) => ({
            productId: String(i.productId),
            variantId: i.variantId ? String(i.variantId) : null,
            sku: i.sku,
            quantity: i.quantity,
          })
        ),
        reason: `Payment reservation expired for ${orderDoc.orderNumber}`,
        orderId: orderDoc._id,
        session,
      });

      await releaseOrderCouponRedemption(orderDoc._id, session);
      return orderDoc;
    });

    if (!claimed) continue;
    expiredOrderNumbers.push(claimed.orderNumber);
  }

  return {
    scanned: candidates.length,
    expired: expiredOrderNumbers.length,
    reconciled: reconciledCount,
    orderNumbers: expiredOrderNumbers,
  };
}

export async function reconcileOrphanedOrdersAndInventory(
  now: Date = new Date()
): Promise<OrphanReconciliationResult> {
  if (!getDatabaseStatus().connected) {
    return { reservationsChecked: 0, releasedReservations: 0, queuedRefunds: 0 };
  }

  let releasedReservations = 0;
  let queuedRefunds = 0;

  const activeReservations = await InventoryReservationModel.find({ status: 'reserved' })
    .sort({ createdAt: 1 })
    .limit(100)
    .lean();

  if (activeReservations.length > 0) {
    const groupedByOrder = new Map<string, typeof activeReservations>();
    for (const resv of activeReservations) {
      const key = String(resv.orderId);
      const list = groupedByOrder.get(key) || [];
      list.push(resv);
      groupedByOrder.set(key, list);
    }

    const orderIds = [...groupedByOrder.keys()];
    const matchedOrders = await OrderModel.find({ _id: { $in: orderIds } })
      .select('_id orderNumber orderStatus')
      .lean();
    const orderById = new Map<string, { _id: mongoose.Types.ObjectId; orderNumber?: string; orderStatus?: string }>();
    for (const o of matchedOrders) {
      orderById.set(String(o._id), o);
    }

    const orphanCutoff = new Date(now.getTime() - 15 * 60_000);
    for (const [orderIdStr, resvList] of groupedByOrder.entries()) {
      const order = orderById.get(orderIdStr);
      const isCancelledOrFailedOrder = Boolean(
        order?.orderStatus && ['cancelled', 'payment_failed', 'refunded', 'returned'].includes(order.orderStatus)
      );
      const isMissingStaleOrder =
        !order &&
        resvList.every((r) => !r.createdAt || new Date(r.createdAt).getTime() <= orphanCutoff.getTime());

      if (!isCancelledOrFailedOrder && !isMissingStaleOrder) {
        continue;
      }

      const targetOrderId = resvList[0].orderId;
      await runWithOptionalTransaction(async (session) => {
        await releaseReservedInventory({
          items: resvList.map((r) => ({
            productId: String(r.productId),
            variantId: r.variantId ? String(r.variantId) : null,
            sku: r.sku,
            quantity: r.quantity,
          })),
          reason: order
            ? `Crash recovery released orphaned reservation for ${order.orderStatus} order ${order.orderNumber || orderIdStr}`
            : `Crash recovery released orphaned reservation for missing order ${orderIdStr}`,
          orderId: targetOrderId,
          session,
        });
        await releaseOrderCouponRedemption(targetOrderId, session);
      });

      releasedReservations += resvList.length;
      await recordAuditLog({
        actorEmail: 'system-reconciler',
        actorRole: 'system',
        action: 'ORDER_ORPHAN_INVENTORY_RECOVERED',
        resourceType: 'Order',
        resourceId: orderIdStr,
        details: {
          orderNumber: order?.orderNumber || null,
          orderStatus: order?.orderStatus || 'missing',
          releasedCount: resvList.length,
        },
      });
    }
  }

  // Repair cancelled orders whose paid/partially_paid state never queued a RefundRecord due to a process crash
  const cancelledPaidOrders = await OrderModel.find({
    orderStatus: 'cancelled',
    paymentStatus: { $in: ['paid', 'partially_paid', 'partially_refunded', 'refund_pending'] },
  })
    .sort({ updatedAt: 1 })
    .limit(50);

  for (const order of cancelledPaidOrders) {
    const existingRefund = await RefundRecordModel.findOne({
      orderId: order._id,
      refundType: { $ne: 'duplicate_payment_refund' },
      status: { $in: ['submitting', 'pending', 'processed'] },
    }).lean();

    if (!existingRefund) {
      const outcome = await runWithOptionalTransaction(async (session) =>
        ensureCancellationRefundWorkflow({
          order,
          previousPaymentStatus: order.paymentStatus,
          reason: order.cancellationReason || 'Crash recovery queued missing cancellation refund',
          session,
        })
      );
      if (outcome.refund) {
        queuedRefunds += 1;
      }
    } else if ((order.pendingRefundAmount ?? 0) === 0 && (order.refundedAmount ?? 0) === 0) {
      await syncOrderAndTxAfterRefundMutation(order._id);
    }
  }

  return {
    reservationsChecked: activeReservations.length,
    releasedReservations,
    queuedRefunds,
  };
}

export async function reconcilePendingGatewayRefunds(
  now: Date = new Date()
): Promise<{ checked: number; updated: number; recoveredStaleSubmitting: number }> {
  if (!getDatabaseStatus().connected) {
    return { checked: 0, updated: 0, recoveredStaleSubmitting: 0 };
  }

  let updated = 0;
  let recoveredStaleSubmitting = 0;

  // Recover refunds left stuck in 'submitting' after a process crash/restart
  const staleCutoff = new Date(now.getTime() - 2 * 60_000);
  const staleSubmittingRefunds = await RefundRecordModel.find({
    refundMode: 'gateway_api',
    status: 'submitting',
    updatedAt: { $lte: staleCutoff },
  })
    .sort({ updatedAt: 1 })
    .limit(25);

  for (const refund of staleSubmittingRefunds) {
    if (refund.refundRefId && env.payment.isGatewayConfigured) {
      const statusResult = await querySslCommerzRefundStatus(refund.refundRefId);
      if (!statusResult.transientError) {
        refund.status = statusResult.status;
        refund.providerStatus = statusResult.providerStatus;
        refund.failureReason = statusResult.errorReason;
        refund.needsReconciliation = false;
        if (statusResult.status === 'processed' && !refund.processedAt) {
          refund.processedAt = new Date();
        }
        await refund.save();
        await syncOrderAndTxAfterRefundMutation(refund.orderId);
        recoveredStaleSubmitting += 1;
        updated += 1;
        continue;
      }
    }

    refund.status = 'pending';
    if (!refund.refundRefId) {
      refund.providerStatus = 'CRASH_RECOVERY_RECONCILE';
      refund.needsReconciliation = true;
      refund.failureReason =
        'Process interrupted during gateway submission; verify with SSLCommerz before retrying.';
    }
    await refund.save();
    await syncOrderAndTxAfterRefundMutation(refund.orderId);
    recoveredStaleSubmitting += 1;

    void emitAdminNotification({
      type: 'refund_update',
      title: `Refund Needs Reconciliation · ${refund.orderNumber}`,
      message: `Refund ${refund.reference} recovered from interrupted submission. Verify status in Finance.`,
      orderNumber: refund.orderNumber,
      orderId: refund.orderId,
      targetPath: '/admin/payments',
      entityType: 'refund',
      entityId: String(refund._id),
      dedupKey: `refund_crash_recovery:${refund._id}`,
    });
  }

  // Heal any orders holding stale pendingRefundAmount with zero active pending/submitting refunds
  const pendingBalanceOrders = await OrderModel.find({
    pendingRefundAmount: { $gt: 0 },
  })
    .sort({ updatedAt: 1 })
    .limit(50)
    .select('_id')
    .lean();

  for (const pendingOrder of pendingBalanceOrders) {
    const activeRefund = await RefundRecordModel.findOne({
      orderId: pendingOrder._id,
      refundType: { $ne: 'duplicate_payment_refund' },
      status: { $in: ['submitting', 'pending'] },
    })
      .select('_id')
      .lean();
    if (!activeRefund) {
      await syncOrderAndTxAfterRefundMutation(pendingOrder._id);
      updated += 1;
    }
  }

  if (!env.payment.isGatewayConfigured) {
    return { checked: staleSubmittingRefunds.length, updated, recoveredStaleSubmitting };
  }

  const pendingRefunds = await RefundRecordModel.find({
    refundMode: 'gateway_api',
    status: 'pending',
    refundRefId: { $exists: true, $ne: '' },
  })
    .sort({ updatedAt: 1 })
    .limit(25);

  for (const refund of pendingRefunds) {
    if (!refund.refundRefId) continue;
    const statusResult = await querySslCommerzRefundStatus(refund.refundRefId);
    if (statusResult.transientError) continue;

    if (
      statusResult.status !== refund.status ||
      statusResult.providerStatus !== refund.providerStatus ||
      refund.needsReconciliation
    ) {
      refund.status = statusResult.status;
      refund.providerStatus = statusResult.providerStatus;
      refund.failureReason = statusResult.errorReason;
      refund.needsReconciliation = false;
      if (statusResult.status === 'processed' && !refund.processedAt) {
        refund.processedAt = new Date();
      }
      await refund.save();
      await syncOrderAndTxAfterRefundMutation(refund.orderId);
      if (refund.status === 'processed' || refund.status === 'failed') {
        void emitAdminNotification({
          type: 'refund_update',
          title: `Refund ${refund.status} · ${refund.orderNumber}`,
          message: `Gateway reconciliation updated refund ${refund.reference} to ${refund.status}.`,
          orderNumber: refund.orderNumber,
          orderId: refund.orderId,
          targetPath: '/admin/payments',
          entityType: 'refund',
          entityId: String(refund._id),
          dedupKey: `refund:${refund._id}:${refund.status}`,
        });
      }
      updated += 1;
    }
  }

  return {
    checked: staleSubmittingRefunds.length + pendingRefunds.length,
    updated,
    recoveredStaleSubmitting,
  };
}
