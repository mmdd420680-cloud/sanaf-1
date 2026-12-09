import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { recordAuditLog } from '../../services/audit.service.ts';
import { sendTransactionalEmail } from '../../services/email.service.ts';
import {
  AdminNotificationModel,
  OrderModel,
  PaymentTransactionModel,
  RefundRecordModel,
  type IOrder,
  type IRefundRecord,
} from './order.model.ts';
import { releaseOrderCouponRedemption } from './orderCoupon.service.ts';

function roundCurrency(amount: number): number {
  return Math.round(Number(amount || 0) * 100) / 100;
}

export function getOrderMaxRefundableAmount(order: {
  totalAmount?: number;
  paymentMethod?: string;
  paymentStatus?: string;
  codCollection?: { collectedAmount?: number } | null;
}): number {
  const total = roundCurrency(Number(order.totalAmount || 0));
  if (
    order.paymentMethod === 'cod' &&
    order.paymentStatus === 'partially_paid' &&
    order.codCollection?.collectedAmount !== undefined
  ) {
    return Math.min(total, Math.max(0, roundCurrency(Number(order.codCollection.collectedAmount || 0))));
  }
  return Math.max(0, total);
}

function isModelOpAvailable(model: { findOne?: unknown; find?: unknown; create?: unknown }): boolean {
  return (
    Boolean(mongoose.connection.db) ||
    model.findOne !== mongoose.Model.findOne ||
    model.find !== mongoose.Model.find ||
    model.create !== mongoose.Model.create
  );
}

export async function syncOrderAndTxAfterRefundMutation(
  orderId: mongoose.Types.ObjectId,
  session?: mongoose.ClientSession | null
): Promise<IOrder | null> {
  const order = session
    ? await OrderModel.findById(orderId, null, { session })
    : await OrderModel.findById(orderId);
  if (!order) return null;

  const allRefunds = session
    ? await RefundRecordModel.find({ orderId: order._id }, null, { session })
    : await RefundRecordModel.find({ orderId: order._id });

  const orderRefunds = allRefunds.filter(
    (r) => (r.refundType || 'order_refund') !== 'duplicate_payment_refund'
  );
  const duplicateRefunds = allRefunds.filter(
    (r) => r.refundType === 'duplicate_payment_refund'
  );

  const processedAmount = roundCurrency(
    orderRefunds
      .filter((r) => r.status === 'processed')
      .reduce((sum, r) => sum + Number(r.amount || 0), 0)
  );
  const pendingAmount = roundCurrency(
    orderRefunds
      .filter((r) => r.status === 'pending' || r.status === 'submitting')
      .reduce((sum, r) => sum + Number(r.amount || 0), 0)
  );

  order.refundedAmount = processedAmount;
  order.pendingRefundAmount = pendingAmount;

  const isCancelledOrder = order.orderStatus === 'cancelled' || Boolean(order.cancelledAt);
  const maxRefundable = getOrderMaxRefundableAmount(order);

  if (maxRefundable > 0 && processedAmount >= maxRefundable) {
    order.paymentStatus = 'refunded';
    if (!isCancelledOrder) {
      order.orderStatus = 'refunded';
      order.fulfillmentStatus = 'returned';
    }
    await PaymentTransactionModel.updateMany(
      {
        orderId: order._id,
        isDuplicateCapture: { $ne: true },
        status: { $in: ['verified', 'partially_refunded'] },
      },
      { $set: { status: 'refunded', refundedAmount: processedAmount } },
      session ? { session } : undefined
    );
  } else if (pendingAmount > 0) {
    order.paymentStatus = 'refund_pending';
    if (!isCancelledOrder) {
      order.orderStatus = 'refund_pending';
    }
    await PaymentTransactionModel.updateMany(
      {
        orderId: order._id,
        isDuplicateCapture: { $ne: true },
        status: { $in: ['verified', 'partially_refunded'] },
      },
      { $set: { refundedAmount: processedAmount } },
      session ? { session } : undefined
    );
  } else if (processedAmount > 0) {
    order.paymentStatus = 'partially_refunded';
    if (!isCancelledOrder) {
      order.orderStatus = 'partially_refunded';
    }
    await PaymentTransactionModel.updateMany(
      {
        orderId: order._id,
        isDuplicateCapture: { $ne: true },
        status: { $in: ['verified', 'partially_refunded'] },
      },
      { $set: { status: 'partially_refunded', refundedAmount: processedAmount } },
      session ? { session } : undefined
    );
  } else if (
    order.paymentStatus === 'refund_pending' ||
    order.paymentStatus === 'partially_refunded' ||
    order.orderStatus === 'refund_pending' ||
    order.orderStatus === 'partially_refunded'
  ) {
    const restoredPaymentStatus =
      order.paymentMethod === 'cod' &&
      order.codCollection?.collectedAmount !== undefined &&
      roundCurrency(order.codCollection.collectedAmount) < roundCurrency(order.totalAmount)
        ? Number(order.codCollection.collectedAmount) > 0
          ? 'partially_paid'
          : 'unpaid'
        : 'paid';
    order.paymentStatus = restoredPaymentStatus;
    if (!isCancelledOrder) {
      order.orderStatus = order.deliveredAt ? 'delivered' : 'confirmed';
    }
    await PaymentTransactionModel.updateMany(
      {
        orderId: order._id,
        isDuplicateCapture: { $ne: true },
        status: { $in: ['partially_refunded', 'refunded'] },
      },
      { $set: { status: 'verified', refundedAmount: 0 } },
      session ? { session } : undefined
    );
  }

  for (const dup of duplicateRefunds) {
    if (dup.transactionId && dup.status === 'processed') {
      await PaymentTransactionModel.updateMany(
        {
          _id: dup.transactionId,
          status: { $in: ['verified', 'partially_refunded'] },
        },
        { $set: { status: 'refunded', refundedAmount: dup.amount } },
        session ? { session } : undefined
      );
    }
  }

  await order.save(session ? { session } : undefined);
  return order;
}

export async function ensureCancellationRefundWorkflow(params: {
  order: IOrder;
  previousPaymentStatus?: string;
  actorId?: mongoose.Types.ObjectId;
  actorEmail?: string;
  actorRole?: string;
  reason: string;
  isLatePaymentConflict?: boolean;
  session?: mongoose.ClientSession | null;
}): Promise<{ refundRequired: boolean; refund: IRefundRecord | null; order: IOrder }> {
  const { order } = params;

  const txAvailable = isModelOpAvailable(PaymentTransactionModel);
  const refundAvailable = isModelOpAvailable(RefundRecordModel);

  const verifiedTx = txAvailable
    ? await PaymentTransactionModel.findOne(
        {
          orderId: order._id,
          isDuplicateCapture: { $ne: true },
          status: { $in: ['verified', 'partially_refunded', 'refunded'] },
        },
        null,
        params.session ? { session: params.session } : undefined
      )
    : null;

  const hadPaidCapture =
    ['paid', 'partially_paid', 'partially_refunded', 'refund_pending'].includes(
      params.previousPaymentStatus || order.paymentStatus
    ) || Boolean(verifiedTx);

  if (!hadPaidCapture) {
    if (txAvailable) {
      await PaymentTransactionModel.updateMany(
        { orderId: order._id, status: { $in: ['initiating', 'initiated', 'pending'] } },
        { $set: { status: 'cancelled' } },
        params.session ? { session: params.session } : undefined
      );
    }
    await releaseOrderCouponRedemption(order._id, params.session);
    return { refundRequired: false, refund: null, order };
  }

  await releaseOrderCouponRedemption(order._id, params.session);

  if (!refundAvailable) {
    return { refundRequired: true, refund: null, order };
  }

  const existingOrderRefunds = await RefundRecordModel.find(
    {
      orderId: order._id,
      refundType: { $ne: 'duplicate_payment_refund' },
      status: { $in: ['submitting', 'pending', 'processed'] },
    },
    null,
    params.session ? { session: params.session } : undefined
  );

  const alreadyCommitted = roundCurrency(
    existingOrderRefunds.reduce((sum, r) => sum + Number(r.amount || 0), 0)
  );
  const maxRefundable = getOrderMaxRefundableAmount({
    totalAmount: order.totalAmount,
    paymentMethod: order.paymentMethod,
    paymentStatus: params.previousPaymentStatus || order.paymentStatus,
    codCollection: order.codCollection,
  });
  const remainingAmount = roundCurrency(Math.max(0, maxRefundable - alreadyCommitted));

  if (remainingAmount <= 0) {
    const synced = (await syncOrderAndTxAfterRefundMutation(order._id, params.session)) || order;
    return {
      refundRequired: true,
      refund: existingOrderRefunds[0] || null,
      order: synced,
    };
  }

  const resolvedBankTranId =
    verifiedTx?.bankTranId ||
    (typeof verifiedTx?.rawPayloadSummary?.bank_tran_id === 'string'
      ? verifiedTx.rawPayloadSummary.bank_tran_id
      : undefined);

  const useGatewayApi =
    order.paymentMethod === 'sslcommerz' && Boolean(resolvedBankTranId);
  const refundMode: 'gateway_api' | 'manual_offline' = useGatewayApi
    ? 'gateway_api'
    : 'manual_offline';
  const reference = `RF-${order.orderNumber}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;

  const [createdRefund] = await RefundRecordModel.create(
    [
      {
        orderId: order._id,
        orderNumber: order.orderNumber,
        transactionId: verifiedTx?._id,
        amount: remainingAmount,
        method: useGatewayApi
          ? 'SSLCommerz'
          : order.paymentMethod === 'cod'
          ? 'COD Offline Refund'
          : 'Manual Bank/MFS',
        refundMode,
        refundType: 'order_refund',
        reference,
        bankTranId: resolvedBankTranId,
        providerStatus: useGatewayApi
          ? 'AWAITING_GATEWAY_SUBMISSION'
          : 'PENDING_MANUAL_SETTLEMENT',
        status: 'pending',
        reason: params.isLatePaymentConflict
          ? `Late verified payment captured after order cancellation: ${params.reason}`
          : `Order cancelled: ${params.reason}`,
        retryCount: 0,
        processedBy: params.actorId || order.userId,
        processedAt: null,
      },
    ],
    params.session ? { session: params.session } : undefined
  );

  const syncedOrder =
    (await syncOrderAndTxAfterRefundMutation(order._id, params.session)) || order;

  await AdminNotificationModel.create(
    [
      {
        type: 'refund_update',
        title: `Refund Required · ${order.orderNumber}`,
        message: `Cancelled order ${order.orderNumber} has ৳${remainingAmount.toLocaleString()} queued for refund (${refundMode === 'gateway_api' ? 'SSLCommerz' : 'manual settlement'}).`,
        orderNumber: order.orderNumber,
        orderId: order._id,
        targetPath: '/admin/payments',
        entityType: 'refund',
        entityId: String(createdRefund._id),
        dedupKey: `cancel_refund:${order._id}`,
      },
    ],
    params.session ? { session: params.session } : undefined
  );

  await recordAuditLog({
    actorId: params.actorId,
    actorEmail: params.actorEmail || 'system',
    actorRole: params.actorRole || 'system',
    action: 'REFUND_WORKFLOW_QUEUED',
    resourceType: 'RefundRecord',
    resourceId: String(createdRefund._id),
    details: {
      orderNumber: order.orderNumber,
      amount: remainingAmount,
      refundMode,
      reason: params.reason,
      isLatePaymentConflict: Boolean(params.isLatePaymentConflict),
    },
  });

  void sendTransactionalEmail({
    userId: String(order.userId),
    email: order.customerEmail,
    type: 'refund_update',
    subject: `Refund Queued for Cancelled Order ${order.orderNumber}`,
    html: `<p>Your cancelled order <strong>${order.orderNumber}</strong> is queued for a refund of <strong>৳${remainingAmount.toLocaleString()}</strong>. Our finance team will process it shortly.</p>`,
  });

  return {
    refundRequired: true,
    refund: createdRefund,
    order: syncedOrder,
  };
}
