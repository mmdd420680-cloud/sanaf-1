import { Router } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { requireDatabase } from '../../database/connection.ts';
import {
  requireAuth,
  requirePermission,
  type AuthenticatedRequest,
} from '../../middleware/auth.middleware.ts';
import { asyncHandler } from '../../middleware/error.middleware.ts';
import { recordAuditLog } from '../../services/audit.service.ts';
import { emitAdminNotification } from '../../services/adminNotification.service.ts';
import { escapeHtml } from '../../../../shared/security.ts';
import { sendTransactionalEmail } from '../../services/email.service.ts';
import { computeMaterializedProductFields, ProductModel } from '../catalog/catalog.model.ts';
import { StoreSettingsModel } from '../cms/cms.model.ts';
import { invalidateSearchResultCache } from '../search/search.cache.ts';
import { InventoryMovementModel, InventoryReservationModel } from './inventory.model.ts';

async function syncHasAvailableStockAfterAtomicUpdate(
  productId: string,
  session?: mongoose.ClientSession | null
): Promise<void> {
  if (!mongoose.connection?.db) return;
  try {
    const doc = await ProductModel.findById(productId, null, { session: session || undefined })
      .select('stockOnHand reservedStock allowBackorders variants.isActive variants.stockOnHand variants.reservedStock')
      .lean();
    if (!doc) return;
    const mat = computeMaterializedProductFields({
      stockOnHand: Number(doc.stockOnHand || 0),
      reservedStock: Number(doc.reservedStock || 0),
      allowBackorders: Boolean(doc.allowBackorders),
      variants: Array.isArray(doc.variants) ? doc.variants : [],
    });
    await ProductModel.updateOne(
      { _id: productId },
      { $set: { hasAvailableStock: mat.hasAvailableStock } },
      { session: session || undefined }
    );
  } catch {
    // Non-blocking sync for materialized stock filter
  }
}

function isReservationTrackingAvailable(): boolean {
  return (
    Boolean(mongoose.connection.db) ||
    InventoryReservationModel.findOne !== mongoose.Model.findOne ||
    InventoryReservationModel.findOneAndUpdate !== mongoose.Model.findOneAndUpdate ||
    InventoryReservationModel.create !== mongoose.Model.create
  );
}

function isMovementHistoryAvailable(): boolean {
  return (
    Boolean(mongoose.connection.db) ||
    InventoryMovementModel.countDocuments !== mongoose.Model.countDocuments
  );
}

export function buildInventoryReservationKey(
  orderId: mongoose.Types.ObjectId | string,
  productId: string,
  variantId?: string | null
): string {
  return `${String(orderId)}:${String(productId)}:${variantId ? String(variantId) : 'base'}`;
}

async function notifyLowStockIfThresholdCrossed(params: {
  productId: string;
  productName: string;
  sku: string;
  available: number;
  threshold: number;
}): Promise<void> {
  try {
    if (params.available > params.threshold) return;
    let adminLowStockEnabled = true;
    if (typeof StoreSettingsModel.findOne === 'function') {
      const settingsQuery = StoreSettingsModel.findOne({ key: 'primary' });
      const settings =
        settingsQuery && typeof (settingsQuery as { select?: (s: string) => { lean: () => Promise<unknown> } }).select === 'function'
          ? await (settingsQuery as { select: (s: string) => { lean: () => Promise<{ notificationSettings?: { adminLowStock?: boolean } } | null> } })
              .select('notificationSettings')
              .lean()
          : null;
      if (settings?.notificationSettings?.adminLowStock === false) {
        adminLowStockEnabled = false;
      }
    }
    if (!adminLowStockEnabled) return;

    await emitAdminNotification({
      type: 'low_stock',
      title:
        params.available === 0
          ? `Out of Stock · ${params.sku}`
          : `Low Stock · ${params.sku}`,
      message: `${params.productName} (${params.sku}) has ${params.available} available unit(s) (threshold: ${params.threshold}).`,
      targetPath: '/admin/inventory',
      entityType: 'product',
      entityId: params.productId,
      dedupKey: `low_stock:${params.sku}`,
    });
  } catch {
    // Non-blocking
  }
}

export async function reserveInventoryAtomically(params: {
  items: Array<{ productId: string; variantId?: string | null; quantity: number }>;
  orderId?: mongoose.Types.ObjectId;
  actorId?: mongoose.Types.ObjectId;
  session?: mongoose.ClientSession | null;
}): Promise<Array<{ productId: string; variantId?: string | null; sku: string; quantity: number }>> {
  const reserved: Array<{ productId: string; variantId?: string | null; sku: string; quantity: number }> = [];
  const trackReservation = Boolean(params.orderId) && isReservationTrackingAvailable();

  try {
    for (const item of params.items) {
      const reservationKey = params.orderId
        ? buildInventoryReservationKey(params.orderId, item.productId, item.variantId)
        : null;

      if (trackReservation && reservationKey) {
        const existingReservation = await InventoryReservationModel.findOne(
          { reservationKey },
          null,
          { session: params.session || undefined }
        );
        if (existingReservation) {
          if (existingReservation.status === 'reserved') {
            reserved.push({
              productId: item.productId,
              variantId: item.variantId || null,
              sku: existingReservation.sku,
              quantity: existingReservation.quantity,
            });
            continue;
          }
          if (existingReservation.status === 'fulfilled') {
            throw Object.assign(
              new Error(`Inventory for SKU ${existingReservation.sku} is already fulfilled for this order.`),
              { statusCode: 409, code: 'INVENTORY_ALREADY_FULFILLED' }
            );
          }
        }
      }

      if (item.variantId) {
        const candidate = await ProductModel.findOne(
          { _id: item.productId, status: 'published' },
          null,
          { session: params.session || undefined }
        );
        const variant = candidate?.variants.find(
          (v: { _id?: unknown; isActive?: boolean }) =>
            String(v._id) === item.variantId && v.isActive
        );
        const allowBackorder = Boolean(candidate?.allowBackorders);
        if (!candidate || !variant || (!allowBackorder && variant.stockOnHand - variant.reservedStock < item.quantity)) {
          throw Object.assign(
            new Error(
              `Insufficient available stock for ${candidate?.name || 'product'} (${variant?.title || 'variant'}).`
            ),
            { statusCode: 409, code: 'OUT_OF_STOCK' }
          );
        }

        const variantElemMatch: Record<string, unknown> = {
          _id: item.variantId,
          isActive: true,
          reservedStock: variant.reservedStock,
        };
        if (!allowBackorder) {
          variantElemMatch.stockOnHand = { $gte: variant.reservedStock + item.quantity };
        }

        const targetProduct = await ProductModel.findOneAndUpdate(
          {
            _id: item.productId,
            status: 'published',
            variants: { $elemMatch: variantElemMatch },
          },
          { $inc: { 'variants.$.reservedStock': item.quantity } },
          { new: true, session: params.session || undefined }
        );
        if (!targetProduct) {
          throw Object.assign(
            new Error(`Stock changed concurrently for ${candidate.name}. Please retry checkout.`),
            { statusCode: 409, code: 'CONCURRENT_STOCK_CONFLICT' }
          );
        }

        const variantObj = targetProduct.variants.find(
          (v: { _id?: unknown }) => String(v._id) === item.variantId
        )!;

        if (trackReservation && reservationKey && params.orderId) {
          await InventoryReservationModel.findOneAndUpdate(
            { reservationKey },
            {
              $set: {
                orderId: params.orderId,
                productId: targetProduct._id,
                variantId: variantObj._id,
                sku: variantObj.sku,
                quantity: item.quantity,
                status: 'reserved',
                releasedAt: null,
              },
            },
            { upsert: true, new: true, session: params.session || undefined }
          );
        }

        reserved.push({
          productId: item.productId,
          variantId: item.variantId,
          sku: variantObj.sku,
          quantity: item.quantity,
        });

        await InventoryMovementModel.create(
          [
            {
              productId: targetProduct._id,
              variantId: variantObj._id,
              sku: variantObj.sku,
              type: 'reserve',
              quantityDelta: 0,
              reservedDelta: item.quantity,
              reason: 'Order stock reservation',
              orderId: params.orderId || null,
              actorId: params.actorId || null,
            },
          ],
          { session: params.session || undefined }
        );

        const variantAvailable = Math.max(0, variantObj.stockOnHand - variantObj.reservedStock);
        const variantThreshold = Number(variantObj.lowStockThreshold ?? targetProduct.lowStockThreshold ?? 5);
        if (!allowBackorder && variantAvailable <= variantThreshold) {
          void notifyLowStockIfThresholdCrossed({
            productId: String(targetProduct._id),
            productName: `${targetProduct.name} (${variantObj.title})`,
            sku: variantObj.sku,
            available: variantAvailable,
            threshold: variantThreshold,
          });
        }
      } else {
        const updated = await ProductModel.findOneAndUpdate(
          {
            _id: item.productId,
            status: 'published',
            $or: [
              { $expr: { $gte: [{ $subtract: ['$stockOnHand', '$reservedStock'] }, item.quantity] } },
              { allowBackorders: true },
            ],
          },
          { $inc: { reservedStock: item.quantity } },
          { new: true, session: params.session || undefined }
        );

        if (!updated) {
          throw Object.assign(new Error('Insufficient stock for one or more items in your cart.'), {
            statusCode: 409,
            code: 'OUT_OF_STOCK',
          });
        }

        if (trackReservation && reservationKey && params.orderId) {
          await InventoryReservationModel.findOneAndUpdate(
            { reservationKey },
            {
              $set: {
                orderId: params.orderId,
                productId: updated._id,
                variantId: null,
                sku: updated.sku,
                quantity: item.quantity,
                status: 'reserved',
                releasedAt: null,
              },
            },
            { upsert: true, new: true, session: params.session || undefined }
          );
        }

        reserved.push({
          productId: item.productId,
          variantId: null,
          sku: updated.sku,
          quantity: item.quantity,
        });

        await InventoryMovementModel.create(
          [
            {
              productId: updated._id,
              variantId: null,
              sku: updated.sku,
              type: 'reserve',
              quantityDelta: 0,
              reservedDelta: item.quantity,
              reason: 'Order stock reservation',
              orderId: params.orderId || null,
              actorId: params.actorId || null,
            },
          ],
          { session: params.session || undefined }
        );

        const simpleAvailable = Math.max(0, updated.stockOnHand - updated.reservedStock);
        const simpleThreshold = Number(updated.lowStockThreshold ?? 5);
        if (!updated.allowBackorders && simpleAvailable <= simpleThreshold) {
          void notifyLowStockIfThresholdCrossed({
            productId: String(updated._id),
            productName: updated.name,
            sku: updated.sku,
            available: simpleAvailable,
            threshold: simpleThreshold,
          });
        }
      }
      await syncHasAvailableStockAfterAtomicUpdate(item.productId, params.session);
    }
    invalidateSearchResultCache();
    return reserved;
  } catch (err) {
    // Compensate any partial reservations if not running inside a MongoDB multi-doc transaction
    if (!params.session && reserved.length > 0) {
      await releaseReservedInventory({
        items: reserved,
        reason: 'Rollback after concurrent stock check failure',
        orderId: params.orderId,
        actorId: params.actorId,
      });
    }
    throw err;
  }
}

export async function releaseReservedInventory(params: {
  items: Array<{ productId: string; variantId?: string | null; sku?: string; quantity: number }>;
  reason: string;
  orderId?: mongoose.Types.ObjectId;
  actorId?: mongoose.Types.ObjectId;
  session?: mongoose.ClientSession | null;
}): Promise<void> {
  const trackReservation = Boolean(params.orderId) && isReservationTrackingAvailable();

  for (const item of params.items) {
    let releaseQuantity = item.quantity;

    if (trackReservation && params.orderId) {
      const reservationKey = buildInventoryReservationKey(
        params.orderId,
        item.productId,
        item.variantId
      );
      const existingReservation = await InventoryReservationModel.findOne(
        { reservationKey },
        null,
        { session: params.session || undefined }
      );

      if (existingReservation) {
        if (existingReservation.status !== 'reserved') {
          continue;
        }
        const claimed = await InventoryReservationModel.findOneAndUpdate(
          { _id: existingReservation._id, status: 'reserved' },
          { $set: { status: 'released', releasedAt: new Date() } },
          { new: true, session: params.session || undefined }
        );
        if (!claimed) {
          continue;
        }
        releaseQuantity = claimed.quantity;
      } else if (isMovementHistoryAvailable()) {
        // Legacy pre-migration fallback: prevent double-release when reserve movements have already been released/fulfilled
        const movementFilter: Record<string, unknown> = {
          orderId: params.orderId,
          productId: item.productId,
          variantId: item.variantId || null,
        };
        const [reserveCount, closedCount] = await Promise.all([
          InventoryMovementModel.countDocuments({ ...movementFilter, type: 'reserve' }),
          InventoryMovementModel.countDocuments({
            ...movementFilter,
            type: { $in: ['release', 'fulfill'] },
          }),
        ]);
        if (reserveCount > 0 && closedCount >= reserveCount) {
          continue;
        }
      }
    }

    if (item.variantId) {
      const prod = await ProductModel.findOneAndUpdate(
        {
          _id: item.productId,
          variants: { $elemMatch: { _id: item.variantId, reservedStock: { $gte: releaseQuantity } } },
        },
        { $inc: { 'variants.$.reservedStock': -releaseQuantity } },
        { new: true, session: params.session || undefined }
      );
      if (prod) {
        await InventoryMovementModel.create(
          [
            {
              productId: prod._id,
              variantId: item.variantId,
              sku: item.sku || prod.sku,
              type: 'release',
              quantityDelta: 0,
              reservedDelta: -releaseQuantity,
              reason: params.reason,
              orderId: params.orderId || null,
              actorId: params.actorId || null,
            },
          ],
          { session: params.session || undefined }
        );
      }
    } else {
      const prod = await ProductModel.findOneAndUpdate(
        { _id: item.productId, reservedStock: { $gte: releaseQuantity } },
        { $inc: { reservedStock: -releaseQuantity } },
        { new: true, session: params.session || undefined }
      );
      if (prod) {
        await InventoryMovementModel.create(
          [
            {
              productId: prod._id,
              variantId: null,
              sku: item.sku || prod.sku,
              type: 'release',
              quantityDelta: 0,
              reservedDelta: -releaseQuantity,
              reason: params.reason,
              orderId: params.orderId || null,
              actorId: params.actorId || null,
            },
          ],
          { session: params.session || undefined }
        );
      }
    }
    await syncHasAvailableStockAfterAtomicUpdate(item.productId, params.session);
  }
  invalidateSearchResultCache();
}

export async function rollbackFulfilledInventory(params: {
  fulfilledItems: Array<{
    productId: string;
    variantId?: string | null;
    sku: string;
    quantity: number;
    stockDeducted: number;
  }>;
  orderId: mongoose.Types.ObjectId;
  actorId?: mongoose.Types.ObjectId;
  reason?: string;
}): Promise<void> {
  const trackReservation = isReservationTrackingAvailable();

  for (const item of params.fulfilledItems) {
    if (item.variantId) {
      await ProductModel.findOneAndUpdate(
        {
          _id: item.productId,
          variants: { $elemMatch: { _id: item.variantId } },
        },
        {
          $inc: {
            'variants.$.stockOnHand': item.stockDeducted,
            'variants.$.reservedStock': item.quantity,
            salesCount: -item.quantity,
          },
        }
      );
    } else {
      await ProductModel.findOneAndUpdate(
        { _id: item.productId },
        {
          $inc: {
            stockOnHand: item.stockDeducted,
            reservedStock: item.quantity,
            salesCount: -item.quantity,
          },
        }
      );
    }

    if (trackReservation) {
      const reservationKey = buildInventoryReservationKey(
        params.orderId,
        item.productId,
        item.variantId
      );
      await InventoryReservationModel.findOneAndUpdate(
        { reservationKey, status: 'fulfilled' },
        {
          $set: {
            status: 'reserved',
            fulfilledQuantityDelta: 0,
            fulfilledAt: null,
          },
        }
      );
    }

    await InventoryMovementModel.create({
      productId: item.productId,
      variantId: item.variantId || null,
      sku: item.sku,
      type: 'adjustment',
      quantityDelta: item.stockDeducted,
      reservedDelta: item.quantity,
      reason: params.reason || 'Rollback after shipment transition failure',
      orderId: params.orderId,
      actorId: params.actorId || null,
    });
    await syncHasAvailableStockAfterAtomicUpdate(item.productId, null);
  }
  invalidateSearchResultCache();
}

export async function fulfillReservedInventory(params: {
  items: Array<{ productId: string; variantId?: string | null; sku?: string; quantity: number }>;
  orderId: mongoose.Types.ObjectId;
  actorId?: mongoose.Types.ObjectId;
  session?: mongoose.ClientSession | null;
}): Promise<
  Array<{
    productId: string;
    variantId?: string | null;
    sku: string;
    quantity: number;
    stockDeducted: number;
  }>
> {
  const trackReservation = isReservationTrackingAvailable();
  const fulfilledItems: Array<{
    productId: string;
    variantId?: string | null;
    sku: string;
    quantity: number;
    stockDeducted: number;
  }> = [];

  try {
    for (const item of params.items) {
      const reservationKey = buildInventoryReservationKey(
        params.orderId,
        item.productId,
        item.variantId
      );

      if (trackReservation) {
        const existingReservation = await InventoryReservationModel.findOne(
          { reservationKey },
          null,
          { session: params.session || undefined }
        );
        if (existingReservation) {
          if (existingReservation.status === 'fulfilled') {
            continue;
          }
          if (existingReservation.status === 'released') {
            throw Object.assign(
              new Error(
                `Cannot ship order: inventory reservation for SKU ${existingReservation.sku} was already released.`
              ),
              { statusCode: 409, code: 'INVENTORY_RESERVATION_RELEASED' }
            );
          }
        }
      }

      if (item.variantId) {
        let prod = await ProductModel.findOneAndUpdate(
          {
            _id: item.productId,
            variants: {
              $elemMatch: {
                _id: item.variantId,
                stockOnHand: { $gte: item.quantity },
                reservedStock: { $gte: item.quantity },
              },
            },
          },
          {
            $inc: {
              'variants.$.stockOnHand': -item.quantity,
              'variants.$.reservedStock': -item.quantity,
              salesCount: item.quantity,
            },
          },
          { new: true, session: params.session || undefined }
        );
        let stockDeducted = item.quantity;

        if (!prod) {
          const backorderCandidate = await ProductModel.findOne(
            {
              _id: item.productId,
              allowBackorders: true,
              variants: { $elemMatch: { _id: item.variantId, reservedStock: { $gte: item.quantity } } },
            },
            null,
            { session: params.session || undefined }
          );
          const vObj = backorderCandidate?.variants.find(
            (v: { _id?: unknown }) => String(v._id) === item.variantId
          );
          if (backorderCandidate && vObj) {
            const decStock = Math.min(Math.max(0, vObj.stockOnHand), item.quantity);
            stockDeducted = decStock;
            prod = await ProductModel.findOneAndUpdate(
              {
                _id: item.productId,
                variants: { $elemMatch: { _id: item.variantId, reservedStock: { $gte: item.quantity } } },
              },
              {
                $inc: {
                  'variants.$.stockOnHand': -decStock,
                  'variants.$.reservedStock': -item.quantity,
                  salesCount: item.quantity,
                },
              },
              { new: true, session: params.session || undefined }
            );
          }
        }

        if (!prod) {
          throw Object.assign(
            new Error(
              `Cannot fulfill SKU ${item.sku || item.variantId}: insufficient on-hand or reserved inventory.`
            ),
            { statusCode: 409, code: 'INVENTORY_FULFILLMENT_FAILED' }
          );
        }

        const resolvedSku = item.sku || prod.sku;
        if (trackReservation) {
          await InventoryReservationModel.findOneAndUpdate(
            { reservationKey },
            {
              $set: {
                orderId: params.orderId,
                productId: prod._id,
                variantId: item.variantId,
                sku: resolvedSku,
                quantity: item.quantity,
                status: 'fulfilled',
                fulfilledQuantityDelta: -stockDeducted,
                fulfilledAt: new Date(),
              },
            },
            { upsert: true, new: true, session: params.session || undefined }
          );
        }

        fulfilledItems.push({
          productId: item.productId,
          variantId: item.variantId,
          sku: resolvedSku,
          quantity: item.quantity,
          stockDeducted,
        });

        await InventoryMovementModel.create(
          [
            {
              productId: prod._id,
              variantId: item.variantId,
              sku: resolvedSku,
              type: 'fulfill',
              quantityDelta: -stockDeducted,
              reservedDelta: -item.quantity,
              reason: 'Order shipped/fulfilled',
              orderId: params.orderId,
              actorId: params.actorId || null,
            },
          ],
          { session: params.session || undefined }
        );
      } else {
        let prod = await ProductModel.findOneAndUpdate(
          {
            _id: item.productId,
            stockOnHand: { $gte: item.quantity },
            reservedStock: { $gte: item.quantity },
          },
          {
            $inc: {
              stockOnHand: -item.quantity,
              reservedStock: -item.quantity,
              salesCount: item.quantity,
            },
          },
          { new: true, session: params.session || undefined }
        );
        let stockDeducted = item.quantity;

        if (!prod) {
          const backorderCandidate = await ProductModel.findOne(
            {
              _id: item.productId,
              allowBackorders: true,
              reservedStock: { $gte: item.quantity },
            },
            null,
            { session: params.session || undefined }
          );
          if (backorderCandidate) {
            const decStock = Math.min(Math.max(0, backorderCandidate.stockOnHand), item.quantity);
            stockDeducted = decStock;
            prod = await ProductModel.findOneAndUpdate(
              { _id: item.productId, reservedStock: { $gte: item.quantity } },
              {
                $inc: {
                  stockOnHand: -decStock,
                  reservedStock: -item.quantity,
                  salesCount: item.quantity,
                },
              },
              { new: true, session: params.session || undefined }
            );
          }
        }

        if (!prod) {
          throw Object.assign(
            new Error(
              `Cannot fulfill SKU ${item.sku || item.productId}: insufficient on-hand or reserved inventory.`
            ),
            { statusCode: 409, code: 'INVENTORY_FULFILLMENT_FAILED' }
          );
        }

        const resolvedSku = item.sku || prod.sku;
        if (trackReservation) {
          await InventoryReservationModel.findOneAndUpdate(
            { reservationKey },
            {
              $set: {
                orderId: params.orderId,
                productId: prod._id,
                variantId: null,
                sku: resolvedSku,
                quantity: item.quantity,
                status: 'fulfilled',
                fulfilledQuantityDelta: -stockDeducted,
                fulfilledAt: new Date(),
              },
            },
            { upsert: true, new: true, session: params.session || undefined }
          );
        }

        fulfilledItems.push({
          productId: item.productId,
          variantId: null,
          sku: resolvedSku,
          quantity: item.quantity,
          stockDeducted,
        });

        await InventoryMovementModel.create(
          [
            {
              productId: prod._id,
              variantId: null,
              sku: resolvedSku,
              type: 'fulfill',
              quantityDelta: -stockDeducted,
              reservedDelta: -item.quantity,
              reason: 'Order shipped/fulfilled',
              orderId: params.orderId,
              actorId: params.actorId || null,
            },
          ],
          { session: params.session || undefined }
        );
      }
      await syncHasAvailableStockAfterAtomicUpdate(item.productId, params.session);
    }

    invalidateSearchResultCache();
    return fulfilledItems;
  } catch (err) {
    if (!params.session && fulfilledItems.length > 0) {
      await rollbackFulfilledInventory({
        fulfilledItems,
        orderId: params.orderId,
        actorId: params.actorId,
        reason: 'Rollback after partial order fulfillment failure',
      });
    }
    throw err;
  }
}

const router = Router();
router.use(requireDatabase, requireAuth);

router.get(
  '/',
  requirePermission('inventory:read'),
  asyncHandler(async (_req, res) => {
    const products = await ProductModel.find({ status: { $ne: 'archived' } })
      .select('name sku stockOnHand reservedStock lowStockThreshold variants images status basePrice')
      .sort({ updatedAt: -1 });

    const rows = products.flatMap((p) => {
      if (p.variants && p.variants.length > 0) {
        return p.variants.map(
          (v: {
            _id?: unknown;
            title: string;
            sku: string;
            stockOnHand: number;
            reservedStock: number;
            lowStockThreshold: number;
            price?: number | null;
            image?: { url?: string };
          }) => {
          const available = Math.max(0, v.stockOnHand - v.reservedStock);
          return {
            productId: String(p._id),
            variantId: String(v._id),
            name: `${p.name} — ${v.title}`,
            sku: v.sku,
            stockOnHand: v.stockOnHand,
            reservedStock: v.reservedStock,
            availableStock: available,
            lowStockThreshold: v.lowStockThreshold,
            isLowStock: available > 0 && available <= v.lowStockThreshold,
            isOutOfStock: available === 0,
            unitCostEstimate: v.price ?? p.basePrice,
            imageUrl: v.image?.url || p.images[0]?.url || '',
          };
        });
      }
      const available = Math.max(0, p.stockOnHand - p.reservedStock);
      return [
        {
          productId: String(p._id),
          variantId: null,
          name: p.name,
          sku: p.sku,
          stockOnHand: p.stockOnHand,
          reservedStock: p.reservedStock,
          availableStock: available,
          lowStockThreshold: p.lowStockThreshold,
          isLowStock: available > 0 && available <= p.lowStockThreshold,
          isOutOfStock: available === 0,
          unitCostEstimate: p.basePrice,
          imageUrl: p.images[0]?.url || '',
        },
      ];
    });

    const movements = await InventoryMovementModel.find()
      .sort({ createdAt: -1 })
      .limit(100)
      .populate('actorId', 'name email');

    res.json({ rows, movements });
  })
);

router.post(
  '/adjust',
  requirePermission('inventory:write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const schema = z.object({
      productId: z.string().min(1),
      variantId: z.string().nullable().optional(),
      quantityDelta: z.number().int().refine((n) => n !== 0, 'Delta cannot be zero'),
      type: z.enum(['restock', 'adjustment']),
      reason: z.string().trim().min(3).max(240),
    });

    const parsed = schema.parse(req.body);
    if (!mongoose.Types.ObjectId.isValid(parsed.productId)) {
      res.status(400).json({ error: 'Invalid product ID.' });
      return;
    }
    const product = await ProductModel.findById(parsed.productId);
    if (!product) {
      res.status(404).json({ error: 'Product not found' });
      return;
    }

    let sku = product.sku;
    let wasOutOfStock: boolean;
    let nowInStock: boolean;
    let resultingAvailable: number;
    let threshold = Number(product.lowStockThreshold ?? 5);

    if (parsed.variantId) {
      const variant = product.variants.find(
        (v: { _id?: unknown }) => String(v._id) === parsed.variantId
      );
      if (!variant) {
        res.status(404).json({ error: 'Variant not found' });
        return;
      }
      wasOutOfStock = variant.stockOnHand - variant.reservedStock <= 0;
      const nextStock = variant.stockOnHand + parsed.quantityDelta;
      if (nextStock < variant.reservedStock) {
        res.status(400).json({
          error: `Cannot reduce stock below currently reserved units (${variant.reservedStock}).`,
        });
        return;
      }
      variant.stockOnHand = nextStock;
      sku = variant.sku;
      resultingAvailable = Math.max(0, variant.stockOnHand - variant.reservedStock);
      threshold = Number(variant.lowStockThreshold ?? product.lowStockThreshold ?? 5);
      nowInStock = resultingAvailable > 0;
    } else {
      wasOutOfStock = product.stockOnHand - product.reservedStock <= 0;
      const nextStock = product.stockOnHand + parsed.quantityDelta;
      if (nextStock < product.reservedStock) {
        res.status(400).json({
          error: `Cannot reduce stock below currently reserved units (${product.reservedStock}).`,
        });
        return;
      }
      product.stockOnHand = nextStock;
      resultingAvailable = Math.max(0, product.stockOnHand - product.reservedStock);
      nowInStock = resultingAvailable > 0;
    }

    await product.save();

    await InventoryMovementModel.create({
      productId: product._id,
      variantId: parsed.variantId || null,
      sku,
      type: parsed.type,
      quantityDelta: parsed.quantityDelta,
      reservedDelta: 0,
      reason: parsed.reason,
      actorId: req.user!._id,
    });

    await recordAuditLog({
      actorId: req.user!._id,
      actorEmail: req.user!.email,
      actorRole: req.user!.role,
      action: 'INVENTORY_ADJUSTMENT',
      resourceType: 'Product',
      resourceId: String(product._id),
      details: { sku, delta: parsed.quantityDelta, reason: parsed.reason },
      ipAddress: req.ip,
    });

    if (parsed.quantityDelta < 0 && resultingAvailable <= threshold) {
      void notifyLowStockIfThresholdCrossed({
        productId: String(product._id),
        productName: product.name,
        sku,
        available: resultingAvailable,
        threshold,
      });
      const settings = await StoreSettingsModel.findOne({ key: 'primary' })
        .select('emailSettings notificationSettings')
        .lean();
      const alertEmail = settings?.notificationSettings?.lowStockAlertEmail?.trim();
      if (
        alertEmail &&
        settings?.emailSettings?.lowStockAlertEnabled !== false &&
        settings?.notificationSettings?.adminLowStock !== false
      ) {
        void sendTransactionalEmail({
          email: alertEmail,
          type: 'marketing',
          subject: `Low Stock Alert · ${product.name} (${sku})`,
          html: `<p><strong>${escapeHtml(product.name)}</strong> (SKU: <code>${escapeHtml(
            sku
          )}</code>) now has <strong>${resultingAvailable}</strong> available units (threshold: ${threshold}).</p>`,
        });
      }
    }

    // Trigger back-in-stock notifications when restocked from 0
    if (wasOutOfStock && nowInStock && product.backInStockSubscribers.length > 0) {
      const subscribers = [...product.backInStockSubscribers];
      product.backInStockSubscribers = [];
      await product.save();
      for (const email of subscribers) {
        void sendTransactionalEmail({
          email,
          type: 'back_in_stock',
          subject: `${product.name} is back in stock at NOVARA COMMERCE`,
          html: `<p>Good news! <strong>${escapeHtml(product.name)}</strong> is available again.</p><p>View it now at NOVARA COMMERCE.</p>`,
        });
      }
    }

    invalidateSearchResultCache();
    res.json({ ok: true });
  })
);

export default router;
