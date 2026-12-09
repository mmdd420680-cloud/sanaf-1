export type OrderLifecycleStatus =
  | 'pending'
  | 'confirmed'
  | 'processing'
  | 'packed'
  | 'shipped'
  | 'delivered'
  | 'cancelled'
  | 'payment_failed'
  | 'return_requested'
  | 'returned'
  | 'partially_refunded'
  | 'refund_pending'
  | 'refunded';

export const ORDER_LIFECYCLE_STATUSES: OrderLifecycleStatus[] = [
  'pending',
  'confirmed',
  'processing',
  'packed',
  'shipped',
  'delivered',
  'cancelled',
  'payment_failed',
  'return_requested',
  'returned',
  'partially_refunded',
  'refund_pending',
  'refunded',
];

export type PaymentState =
  | 'unpaid'
  | 'partially_paid'
  | 'pending'
  | 'paid'
  | 'failed'
  | 'partially_refunded'
  | 'refund_pending'
  | 'refunded';

export type FulfillmentState =
  | 'unfulfilled'
  | 'processing'
  | 'packed'
  | 'shipped'
  | 'delivered'
  | 'cancelled'
  | 'returned';

export type TransactionLifecycleStatus =
  | 'initiating'
  | 'initiated'
  | 'pending'
  | 'verifying'
  | 'verified'
  | 'failed'
  | 'cancelled'
  | 'expired'
  | 'partially_refunded'
  | 'refunded';

const ALLOWED_ORDER_TRANSITIONS: Record<OrderLifecycleStatus, OrderLifecycleStatus[]> = {
  pending: ['confirmed', 'cancelled', 'payment_failed'],
  confirmed: ['processing', 'cancelled', 'partially_refunded', 'refund_pending', 'refunded'],
  processing: ['packed', 'cancelled'],
  packed: ['shipped', 'cancelled'],
  shipped: ['delivered'],
  delivered: ['return_requested', 'partially_refunded', 'refund_pending', 'refunded'],
  return_requested: ['returned', 'delivered', 'partially_refunded', 'refund_pending', 'refunded'],
  returned: ['partially_refunded', 'refund_pending', 'refunded'],
  partially_refunded: ['return_requested', 'refund_pending', 'refunded'],
  refund_pending: ['partially_refunded', 'refunded', 'delivered', 'confirmed'],
  refunded: [],
  cancelled: [],
  payment_failed: ['pending', 'cancelled'],
};

export function canTransitionOrderStatus(
  from: OrderLifecycleStatus,
  to: OrderLifecycleStatus
): boolean {
  if (from === to) return false;
  return ALLOWED_ORDER_TRANSITIONS[from]?.includes(to) ?? false;
}

export const CUSTOMER_CANCELLABLE_ORDER_STATUSES: readonly OrderLifecycleStatus[] = [
  'pending',
  'confirmed',
  'payment_failed',
];

export function canCustomerCancelOrder(status: OrderLifecycleStatus): boolean {
  return CUSTOMER_CANCELLABLE_ORDER_STATUSES.includes(status);
}

export function canCustomerRequestReturn(
  status: OrderLifecycleStatus,
  deliveredAt?: Date | string | null,
  now: Date = new Date()
): boolean {
  if (status !== 'delivered' && status !== 'partially_refunded') return false;
  if (!deliveredAt) return true;
  const diffDays = (now.getTime() - new Date(deliveredAt).getTime()) / (1000 * 60 * 60 * 24);
  return diffDays <= 7;
}

export function deriveFulfillmentState(status: OrderLifecycleStatus): FulfillmentState {
  switch (status) {
    case 'processing':
      return 'processing';
    case 'packed':
      return 'packed';
    case 'shipped':
      return 'shipped';
    case 'delivered':
    case 'return_requested':
    case 'partially_refunded':
      return 'delivered';
    case 'returned':
    case 'refund_pending':
    case 'refunded':
      return 'returned';
    case 'cancelled':
      return 'cancelled';
    default:
      return 'unfulfilled';
  }
}
