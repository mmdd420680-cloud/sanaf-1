import mongoose from 'mongoose';
import { CouponModel, CouponRedemptionModel } from '../marketing/marketing.model.ts';

function isCouponRedemptionAvailable(): boolean {
  return (
    Boolean(mongoose.connection.db) ||
    CouponRedemptionModel.findOneAndUpdate !== mongoose.Model.findOneAndUpdate
  );
}

export async function releaseOrderCouponRedemption(
  orderId: mongoose.Types.ObjectId | string,
  session?: mongoose.ClientSession | null
): Promise<boolean> {
  if (!isCouponRedemptionAvailable()) {
    return false;
  }

  const released = await CouponRedemptionModel.findOneAndUpdate(
    { orderId, status: { $ne: 'released' } },
    { $set: { status: 'released' } },
    { new: true, ...(session ? { session } : {}) }
  );

  if (!released) {
    return false;
  }

  await CouponModel.findOneAndUpdate(
    { _id: released.couponId, usedCount: { $gt: 0 } },
    { $inc: { usedCount: -1 } },
    session ? { session } : undefined
  );

  return true;
}

export async function reclaimOrderCouponRedemptionIfNeeded(
  orderId: mongoose.Types.ObjectId | string,
  session?: mongoose.ClientSession | null
): Promise<boolean> {
  if (!isCouponRedemptionAvailable()) {
    return false;
  }

  const reclaimed = await CouponRedemptionModel.findOneAndUpdate(
    { orderId, status: 'released' },
    { $set: { status: 'active' } },
    { new: true, ...(session ? { session } : {}) }
  );

  if (!reclaimed) {
    return false;
  }

  await CouponModel.findOneAndUpdate(
    { _id: reclaimed.couponId },
    { $inc: { usedCount: 1 } },
    session ? { session } : undefined
  );

  return true;
}

