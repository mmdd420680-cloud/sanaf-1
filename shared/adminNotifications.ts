export type AdminNotificationType =
  | 'new_order'
  | 'payment_verified'
  | 'payment_failed'
  | 'refund_update'
  | 'return_requested'
  | 'customer_registered'
  | 'review_submitted'
  | 'low_stock';

export interface AdminNotificationTargetLike {
  type: string;
  title?: string;
  targetPath?: string | null;
  orderNumber?: string | null;
  orderId?: string | null;
  entityType?: string | null;
  entityId?: string | null;
}

export function resolveAdminNotificationRoute(item: AdminNotificationTargetLike): string {
  if (item.targetPath && typeof item.targetPath === 'string' && item.targetPath.startsWith('/admin')) {
    return item.targetPath;
  }

  switch (item.type) {
    case 'customer_registered':
      return '/admin/customers';
    case 'review_submitted':
      return '/admin/reviews';
    case 'low_stock':
      return '/admin/inventory';
    case 'payment_failed':
    case 'refund_update':
      return '/admin/payments';
    case 'payment_verified':
      if (item.title && item.title.toLowerCase().includes('conflict')) {
        return '/admin/orders';
      }
      return '/admin/payments';
    case 'return_requested':
      if (item.title && item.title.toLowerCase().includes('cancellation')) {
        return '/admin/orders/cancellations';
      }
      return '/admin/orders/returns';
    case 'new_order':
    default:
      return '/admin/orders';
  }
}
