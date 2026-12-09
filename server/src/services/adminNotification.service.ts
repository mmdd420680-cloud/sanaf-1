import type mongoose from 'mongoose';
import type { AdminNotificationType } from '../../../shared/adminNotifications.ts';
import { AdminNotificationModel } from '../modules/orders/order.model.ts';

export interface EmitAdminNotificationParams {
  type: AdminNotificationType;
  title: string;
  message: string;
  orderNumber?: string;
  orderId?: mongoose.Types.ObjectId | string;
  targetPath?: string;
  entityType?: string;
  entityId?: string;
  dedupKey?: string;
  session?: mongoose.ClientSession | null;
}

export async function emitAdminNotification(params: EmitAdminNotificationParams): Promise<void> {
  try {
    if (params.dedupKey && typeof AdminNotificationModel.findOne === 'function') {
      const query = AdminNotificationModel.findOne({
        dedupKey: params.dedupKey,
        isRead: false,
      });
      const existing =
        query && typeof (query as { lean?: () => Promise<unknown> }).lean === 'function'
          ? await (query as { select?: (fields: string) => { lean: () => Promise<unknown> }; lean: () => Promise<unknown> }).lean()
          : await query;
      if (existing) {
        return;
      }
    }

    if (typeof AdminNotificationModel.create !== 'function') {
      return;
    }

    const doc: Record<string, unknown> = {
      type: params.type,
      title: String(params.title || '').slice(0, 140),
      message: String(params.message || '').slice(0, 300),
    };
    if (params.orderNumber) doc.orderNumber = params.orderNumber;
    if (params.orderId) doc.orderId = params.orderId;
    if (params.targetPath) doc.targetPath = params.targetPath;
    if (params.entityType) doc.entityType = params.entityType;
    if (params.entityId) doc.entityId = params.entityId;
    if (params.dedupKey) doc.dedupKey = params.dedupKey;

    if (params.session) {
      await AdminNotificationModel.create([doc], { session: params.session });
    } else {
      await AdminNotificationModel.create(doc);
    }
  } catch (err) {
    // Non-blocking: admin alerts must never break checkout, signup, payment, or review flows.
    if (process.env.NODE_ENV !== 'test') {
      console.error('[AdminNotification] Failed to emit notification:', err);
    }
  }
}
