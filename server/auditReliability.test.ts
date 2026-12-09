import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import test, { after, before, beforeEach } from 'node:test';
import cookieParser from 'cookie-parser';
import express from 'express';
import mongoose from 'mongoose';
import { canCustomerCancelOrder } from '../shared/orderStateMachine.ts';
import { env } from '../server/src/config/env.ts';
import { signAuthToken } from '../server/src/middleware/auth.middleware.ts';
import { errorHandler } from '../server/src/middleware/error.middleware.ts';
import authRoutes from '../server/src/modules/auth/auth.routes.ts';
import { CartModel } from '../server/src/modules/cart/cart.model.ts';
import { CategoryModel, ProductModel } from '../server/src/modules/catalog/catalog.model.ts';
import { StoreSettingsModel } from '../server/src/modules/cms/cms.model.ts';
import { InventoryMovementModel, InventoryReservationModel } from '../server/src/modules/inventory/inventory.model.ts';
import {
  fulfillReservedInventory,
  releaseReservedInventory,
  reserveInventoryAtomically,
} from '../server/src/modules/inventory/inventory.routes.ts';
import { CouponModel, CouponRedemptionModel, DiscountRuleModel } from '../server/src/modules/marketing/marketing.model.ts';
import {
  AdminNotificationModel,
  OrderModel,
  PaymentTransactionModel,
  RefundRecordModel,
  ReturnRequestModel,
} from '../server/src/modules/orders/order.model.ts';
import { reconcilePendingGatewayRefunds } from '../server/src/modules/orders/orderExpiration.service.ts';
import ordersRoutes from '../server/src/modules/orders/orders.routes.ts';
import paymentsRoutes, { handleGatewaySuccess } from '../server/src/modules/payments/payments.routes.ts';
import { AuditLogModel } from '../server/src/modules/support/support.model.ts';
import { CustomerGroupModel, NotificationRecordModel, RoleDefinitionModel, UserModel } from '../server/src/modules/users/user.model.ts';
import { initiateSslCommerzRefund } from '../server/src/services/payment.service.ts';

function oid() {
  return new mongoose.Types.ObjectId();
}

function makeDoc<T extends Record<string, unknown>>(obj: T): T & {
  save: () => Promise<T>;
  toObject: () => T;
  set: (patch: Record<string, unknown>) => void;
} {
  const doc = obj as T & {
    save: () => Promise<T>;
    toObject: () => T;
    set: (patch: Record<string, unknown>) => void;
  };
  doc.save = async () => doc;
  doc.toObject = () => ({ ...doc });
  doc.set = (patch: Record<string, unknown>) => {
    Object.assign(doc, patch);
  };
  return doc;
}

function thenable<T>(value: T) {
  const p = Promise.resolve(value) as Promise<T> & {
    lean: () => Promise<T>;
    select: () => typeof p;
    sort: () => typeof p;
    limit: () => typeof p;
    skip: () => typeof p;
    populate: () => typeof p;
    session: () => typeof p;
  };
  p.lean = async () => value;
  p.select = () => p;
  p.sort = () => p;
  p.limit = () => p;
  p.skip = () => p;
  p.populate = () => p;
  p.session = () => p;
  return p;
}

const CUSTOMER_ID = oid();
const ADMIN_ID = oid();

// In-memory backing stores for integration scenarios
const products = new Map<string, ReturnType<typeof makeDoc<Record<string, unknown>>>>();
const reservations = new Map<string, ReturnType<typeof makeDoc<Record<string, unknown>>>>();
const movements: Array<Record<string, unknown>> = [];
const orders = new Map<string, ReturnType<typeof makeDoc<Record<string, unknown>>>>();
const transactions = new Map<string, ReturnType<typeof makeDoc<Record<string, unknown>>>>();
const refunds = new Map<string, ReturnType<typeof makeDoc<Record<string, unknown>>>>();
const coupons = new Map<string, ReturnType<typeof makeDoc<Record<string, unknown>>>>();
const couponRedemptions: Array<Record<string, unknown>> = [];
const carts = new Map<string, ReturnType<typeof makeDoc<Record<string, unknown>>>>();
const notifications: Array<Record<string, unknown>> = [];
const auditLogs: Array<Record<string, unknown>> = [];
const users = new Map<string, ReturnType<typeof makeDoc<Record<string, unknown>>>>();

function matchFilter(doc: Record<string, unknown>, filter: Record<string, unknown> = {}): boolean {
  for (const [k, v] of Object.entries(filter)) {
    if (k === '$or' && Array.isArray(v)) {
      if (!v.some((sub) => matchFilter(doc, sub as Record<string, unknown>))) return false;
      continue;
    }
    if (k === '$expr') continue;
    if (v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof mongoose.Types.ObjectId)) {
      const ops = v as Record<string, unknown>;
      if ('$in' in ops && Array.isArray(ops.$in)) {
        if (!ops.$in.map(String).includes(String(doc[k]))) return false;
        continue;
      }
      if ('$nin' in ops && Array.isArray(ops.$nin)) {
        if (ops.$nin.map(String).includes(String(doc[k]))) return false;
      }
      if ('$ne' in ops) {
        if (String(doc[k]) === String(ops.$ne)) return false;
      }
      if ('$exists' in ops) {
        const hasVal = doc[k] !== undefined && doc[k] !== null;
        if (Boolean(ops.$exists) !== hasVal) return false;
      }
      if ('$lt' in ops) {
        const dv = doc[k] instanceof Date ? (doc[k] as Date).getTime() : Number(doc[k]);
        const lv = ops.$lt instanceof Date ? (ops.$lt as Date).getTime() : Number(ops.$lt);
        if (!(dv < lv)) return false;
      }
      if ('$lte' in ops) {
        const dv = doc[k] instanceof Date ? (doc[k] as Date).getTime() : Number(doc[k]);
        const lv = ops.$lte instanceof Date ? (ops.$lte as Date).getTime() : Number(ops.$lte);
        if (!(dv <= lv)) return false;
      }
      if ('$gt' in ops) {
        const dv = doc[k] instanceof Date ? (doc[k] as Date).getTime() : Number(doc[k]);
        const gv = ops.$gt instanceof Date ? (ops.$gt as Date).getTime() : Number(ops.$gt);
        if (!(dv > gv)) return false;
      }
      if ('$gte' in ops) {
        const dv = doc[k] instanceof Date ? (doc[k] as Date).getTime() : Number(doc[k]);
        const gv = ops.$gte instanceof Date ? (ops.$gte as Date).getTime() : Number(ops.$gte);
        if (!(dv >= gv)) return false;
      }
      if ('$elemMatch' in ops && Array.isArray(doc[k])) {
        const sub = ops.$elemMatch as Record<string, unknown>;
        const arr = doc[k] as Array<Record<string, unknown>>;
        if (!arr.some((entry) => matchFilter(entry, sub))) return false;
      }
      continue;
    }
    if (String(doc[k]) !== String(v)) return false;
  }
  return true;
}

function applyUpdate(doc: Record<string, unknown>, update: Record<string, unknown>) {
  if (update.$set && typeof update.$set === 'object') {
    Object.assign(doc, update.$set);
  }
  if (update.$inc && typeof update.$inc === 'object') {
    for (const [k, delta] of Object.entries(update.$inc as Record<string, number>)) {
      doc[k] = Number(doc[k] || 0) + Number(delta);
    }
  }
  if (update.$push && typeof update.$push === 'object') {
    for (const [k, item] of Object.entries(update.$push as Record<string, unknown>)) {
      if (!Array.isArray(doc[k])) doc[k] = [];
      (doc[k] as unknown[]).push(item);
    }
  }
  if (update.$addToSet && typeof update.$addToSet === 'object') {
    for (const [k, item] of Object.entries(update.$addToSet as Record<string, unknown>)) {
      if (!Array.isArray(doc[k])) doc[k] = [];
      const arr = doc[k] as unknown[];
      if (!arr.includes(item)) arr.push(item);
    }
  }
}

let server: ReturnType<express.Express['listen']>;
let baseUrl = '';
const origFetch = globalThis.fetch;
const origPayment = { ...env.payment };
const origOAuth = {
  googleClientId: env.oauth.googleClientId,
  googleClientSecret: env.oauth.googleClientSecret,
  facebookAppId: env.oauth.facebookAppId,
  facebookAppSecret: env.oauth.facebookAppSecret,
};
const origAppUrl = env.appUrl;
const origReadyState = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState');

const savedOriginals = {
  userFindOne: UserModel.findOne,
  userFindById: UserModel.findById,
  userCreate: UserModel.create,
  roleFindOne: RoleDefinitionModel.findOne,
  settingsFindOne: StoreSettingsModel.findOne,
  productFind: ProductModel.find,
  productFindOne: ProductModel.findOne,
  productFindOneAndUpdate: ProductModel.findOneAndUpdate,
  resFindOne: InventoryReservationModel.findOne,
  resFindOneAndUpdate: InventoryReservationModel.findOneAndUpdate,
  movCreate: InventoryMovementModel.create,
  movCount: InventoryMovementModel.countDocuments,
  orderFind: OrderModel.find,
  orderFindOne: OrderModel.findOne,
  orderFindById: OrderModel.findById,
  orderFindOneAndUpdate: OrderModel.findOneAndUpdate,
  orderFindByIdAndDelete: OrderModel.findByIdAndDelete,
  orderCreate: OrderModel.create,
  orderCount: OrderModel.countDocuments,
  txFind: PaymentTransactionModel.find,
  txFindOne: PaymentTransactionModel.findOne,
  txFindOneAndUpdate: PaymentTransactionModel.findOneAndUpdate,
  txUpdateOne: PaymentTransactionModel.updateOne,
  txUpdateMany: PaymentTransactionModel.updateMany,
  txDeleteMany: PaymentTransactionModel.deleteMany,
  txCreate: PaymentTransactionModel.create,
  rfFind: RefundRecordModel.find,
  rfFindOne: RefundRecordModel.findOne,
  rfFindById: RefundRecordModel.findById,
  rfFindOneAndUpdate: RefundRecordModel.findOneAndUpdate,
  rfCreate: RefundRecordModel.create,
  retFind: ReturnRequestModel.find,
  couponFindOne: CouponModel.findOne,
  couponFindOneAndUpdate: CouponModel.findOneAndUpdate,
  redemptionCount: CouponRedemptionModel.countDocuments,
  redemptionFindOne: CouponRedemptionModel.findOne,
  redemptionCreate: CouponRedemptionModel.create,
  redemptionDeleteMany: CouponRedemptionModel.deleteMany,
  cartFindOne: CartModel.findOne,
  discountFind: DiscountRuleModel.find,
  groupFindById: CustomerGroupModel.findById,
  catFind: CategoryModel.find,
  notifCreate: AdminNotificationModel.create,
  notifDeleteMany: AdminNotificationModel.deleteMany,
  auditCreate: AuditLogModel.create,
  emailNotifCreate: NotificationRecordModel.create,
  startSession: mongoose.startSession,
};

before(async () => {
  Object.defineProperty(mongoose.connection, 'readyState', {
    configurable: true,
    get: () => 1,
  });

  // Disable replica-set session attempt in unit test runtime so non-tx path / compensation runs deterministically
  (mongoose as unknown as Record<string, unknown>).startSession = async () => {
    throw new Error('Transaction numbers are only allowed on a replica set member');
  };

  (UserModel as unknown as Record<string, unknown>).findById = (id: unknown) => {
    const u = users.get(String(id)) || null;
    return thenable(u);
  };
  (UserModel as unknown as Record<string, unknown>).findOne = (filter: Record<string, unknown>) => {
    for (const u of users.values()) {
      if (matchFilter(u, filter)) return thenable(u);
    }
    return thenable(null);
  };
  (UserModel as unknown as Record<string, unknown>).create = async (doc: Record<string, unknown>) => {
    const _id = (doc._id as mongoose.Types.ObjectId) || oid();
    const rec = makeDoc({ _id, isActive: true, tokenVersion: 0, linkedProviders: [], ...doc });
    users.set(String(_id), rec);
    return rec;
  };
  (RoleDefinitionModel as unknown as Record<string, unknown>).findOne = () => thenable(null);
  (StoreSettingsModel as unknown as Record<string, unknown>).findOne = () =>
    thenable({
      key: 'primary',
      paymentMethods: [
        { key: 'cod', name: 'COD', enabled: true },
        { key: 'sslcommerz', name: 'SSLCommerz', enabled: true },
      ],
      securitySettings: { sessionTimeoutMinutes: 60, requireEmailVerification: false },
      shippingRates: { dhakaMetro: 60, dhakaSuburb: 90, outsideDhaka: 130, freeShippingThreshold: 10000 },
      taxConfig: { enabled: false, ratePercent: 0 },
      notificationSettings: { adminNewOrder: false, adminLowStock: false },
    });

  // Products
  (ProductModel as unknown as Record<string, unknown>).find = (filter: Record<string, unknown>) => {
    const matched = Array.from(products.values()).filter((p) => {
      if (filter._id && typeof filter._id === 'object' && '$in' in (filter._id as object)) {
        const ids = ((filter._id as { $in: unknown[] }).$in || []).map(String);
        if (!ids.includes(String(p._id))) return false;
      }
      if (filter.status && p.status !== filter.status) return false;
      return true;
    });
    return thenable(matched);
  };
  (ProductModel as unknown as Record<string, unknown>).findOne = (filter: Record<string, unknown>) => {
    for (const p of products.values()) {
      if (String(p._id) === String(filter._id) && (!filter.status || p.status === filter.status)) {
        return thenable(p);
      }
    }
    return thenable(null);
  };
  (ProductModel as unknown as Record<string, unknown>).findOneAndUpdate = async (
    filter: Record<string, unknown>,
    update: Record<string, unknown>
  ) => {
    const p = products.get(String(filter._id));
    if (!p) return null;
    if (filter.status && p.status !== filter.status) return null;

    const inc = (update.$inc || {}) as Record<string, number>;
    const resDelta = Number(inc.reservedStock || 0);
    const stockDelta = Number(inc.stockOnHand || 0);

    // Simulate atomic $expr / threshold stock checks
    if (filter.$or && Array.isArray(filter.$or) && resDelta > 0) {
      const avail = Number(p.stockOnHand) - Number(p.reservedStock);
      if (avail < resDelta && !p.allowBackorders) return null;
    }
    if (filter.reservedStock && typeof filter.reservedStock === 'object' && '$gte' in (filter.reservedStock as object)) {
      const reqMin = Number((filter.reservedStock as { $gte: number }).$gte);
      if (Number(p.reservedStock) < reqMin) return null;
    }
    if (filter.stockOnHand && typeof filter.stockOnHand === 'object' && '$gte' in (filter.stockOnHand as object)) {
      const reqMin = Number((filter.stockOnHand as { $gte: number }).$gte);
      if (Number(p.stockOnHand) < reqMin) return null;
    }

    if (resDelta) p.reservedStock = Number(p.reservedStock) + resDelta;
    if (stockDelta) p.stockOnHand = Number(p.stockOnHand) + stockDelta;
    if (inc.salesCount) p.salesCount = Number(p.salesCount || 0) + Number(inc.salesCount);
    return p;
  };

  // Inventory reservations & movements
  (InventoryReservationModel as unknown as Record<string, unknown>).findOne = async (
    filter: Record<string, unknown>
  ) => {
    for (const r of reservations.values()) {
      if (matchFilter(r, filter)) return r;
    }
    return null;
  };
  (InventoryReservationModel as unknown as Record<string, unknown>).findOneAndUpdate = async (
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    options?: { upsert?: boolean }
  ) => {
    let existing: ReturnType<typeof makeDoc<Record<string, unknown>>> | null = null;
    for (const r of reservations.values()) {
      if (matchFilter(r, filter)) {
        existing = r;
        break;
      }
    }
    if (!existing) {
      if (!options?.upsert) return null;
      const _id = oid();
      const doc = makeDoc<Record<string, unknown>>({ _id, reservationKey: filter.reservationKey });
      applyUpdate(doc, update);
      reservations.set(String(_id), doc);
      return doc;
    }
    applyUpdate(existing, update);
    return existing;
  };
  (InventoryMovementModel as unknown as Record<string, unknown>).create = async (
    input: Record<string, unknown> | Array<Record<string, unknown>>
  ) => {
    const arr = Array.isArray(input) ? input : [input];
    movements.push(...arr);
    return input;
  };
  (InventoryMovementModel as unknown as Record<string, unknown>).countDocuments = async (
    filter: Record<string, unknown>
  ) => movements.filter((m) => matchFilter(m, filter)).length;

  // Orders
  (OrderModel as unknown as Record<string, unknown>).find = (filter: Record<string, unknown>) =>
    thenable(Array.from(orders.values()).filter((o) => matchFilter(o, filter)));
  (OrderModel as unknown as Record<string, unknown>).findOne = (filter: Record<string, unknown>) => {
    for (const o of orders.values()) {
      if (matchFilter(o, filter)) return thenable(o);
    }
    return thenable(null);
  };
  (OrderModel as unknown as Record<string, unknown>).findById = (id: unknown) =>
    thenable(orders.get(String(id)) || null);
  (OrderModel as unknown as Record<string, unknown>).findOneAndUpdate = async (
    filter: Record<string, unknown>,
    update: Record<string, unknown>
  ) => {
    for (const o of orders.values()) {
      if (!matchFilter(o, filter)) continue;
      // Handle $expr refund total cap checks if present
      const exprObj = filter.$expr as { $lte?: unknown } | undefined;
      if (Array.isArray(exprObj?.$lte)) {
        const inc = (update.$inc || {}) as Record<string, number>;
        const added = Number(inc.pendingRefundAmount || 0);
        const totalRefundCommitted =
          Number(o.refundedAmount || 0) + Number(o.pendingRefundAmount || 0) + added;
        if (totalRefundCommitted > Number(o.totalAmount || 0)) return null;
      }
      applyUpdate(o, update);
      return o;
    }
    return null;
  };
  (OrderModel as unknown as Record<string, unknown>).findByIdAndDelete = async (id: unknown) => {
    const existing = orders.get(String(id)) || null;
    orders.delete(String(id));
    return existing;
  };
  (OrderModel as unknown as Record<string, unknown>).create = async (
    input: Record<string, unknown> | Array<Record<string, unknown>>
  ) => {
    const arr = Array.isArray(input) ? input : [input];
    const created = arr.map((item) => {
      const _id = (item._id as mongoose.Types.ObjectId) || oid();
      const doc = makeDoc<Record<string, unknown>>({
        refundedAmount: 0,
        pendingRefundAmount: 0,
        duplicatePaymentDetected: false,
        duplicateCapturedAmount: 0,
        statusHistory: [],
        ...item,
        _id,
      });
      orders.set(String(_id), doc);
      return doc;
    });
    return Array.isArray(input) ? created : created[0];
  };
  (OrderModel as unknown as Record<string, unknown>).countDocuments = async () => orders.size;

  // Payment Transactions
  (PaymentTransactionModel as unknown as Record<string, unknown>).find = (
    filter: Record<string, unknown>
  ) => thenable(Array.from(transactions.values()).filter((t) => matchFilter(t, filter)));
  (PaymentTransactionModel as unknown as Record<string, unknown>).findOne = (
    filter: Record<string, unknown>
  ) => {
    for (const t of transactions.values()) {
      if (matchFilter(t, filter)) return thenable(t);
    }
    return thenable(null);
  };
  (PaymentTransactionModel as unknown as Record<string, unknown>).findOneAndUpdate = async (
    filter: Record<string, unknown>,
    update: Record<string, unknown>
  ) => {
    for (const t of transactions.values()) {
      if (!matchFilter(t, filter)) continue;
      applyUpdate(t, update);
      return t;
    }
    return null;
  };
  (PaymentTransactionModel as unknown as Record<string, unknown>).updateOne = async (
    filter: Record<string, unknown>,
    update: Record<string, unknown>
  ) => {
    for (const t of transactions.values()) {
      if (matchFilter(t, filter)) {
        applyUpdate(t, update);
        return { matchedCount: 1, modifiedCount: 1 };
      }
    }
    return { matchedCount: 0, modifiedCount: 0 };
  };
  (PaymentTransactionModel as unknown as Record<string, unknown>).updateMany = async (
    filter: Record<string, unknown>,
    update: Record<string, unknown>
  ) => {
    let count = 0;
    for (const t of transactions.values()) {
      if (matchFilter(t, filter)) {
        applyUpdate(t, update);
        count += 1;
      }
    }
    return { matchedCount: count, modifiedCount: count };
  };
  (PaymentTransactionModel as unknown as Record<string, unknown>).deleteMany = async (
    filter: Record<string, unknown>
  ) => {
    for (const [k, t] of transactions.entries()) {
      if (matchFilter(t, filter)) transactions.delete(k);
    }
    return { deletedCount: 1 };
  };
  (PaymentTransactionModel as unknown as Record<string, unknown>).create = async (
    input: Record<string, unknown> | Array<Record<string, unknown>>
  ) => {
    const arr = Array.isArray(input) ? input : [input];
    const created = arr.map((item) => {
      const _id = (item._id as mongoose.Types.ObjectId) || oid();
      const doc = makeDoc<Record<string, unknown>>({ processedIpnKeys: [], ...item, _id });
      transactions.set(String(_id), doc);
      return doc;
    });
    return Array.isArray(input) ? created : created[0];
  };

  // Refunds
  (RefundRecordModel as unknown as Record<string, unknown>).find = (filter: Record<string, unknown>) =>
    thenable(Array.from(refunds.values()).filter((r) => matchFilter(r, filter)));
  (RefundRecordModel as unknown as Record<string, unknown>).findOne = (filter: Record<string, unknown>) => {
    for (const r of refunds.values()) {
      if (matchFilter(r, filter)) return thenable(r);
    }
    return thenable(null);
  };
  (RefundRecordModel as unknown as Record<string, unknown>).findById = (id: unknown) =>
    thenable(refunds.get(String(id)) || null);
  (RefundRecordModel as unknown as Record<string, unknown>).findOneAndUpdate = async (
    filter: Record<string, unknown>,
    update: Record<string, unknown>
  ) => {
    for (const r of refunds.values()) {
      if (!matchFilter(r, filter)) continue;
      applyUpdate(r, update);
      return r;
    }
    return null;
  };
  (RefundRecordModel as unknown as Record<string, unknown>).create = async (
    input: Record<string, unknown> | Array<Record<string, unknown>>
  ) => {
    const arr = Array.isArray(input) ? input : [input];
    const created = arr.map((item) => {
      const _id = (item._id as mongoose.Types.ObjectId) || oid();
      const doc = makeDoc<Record<string, unknown>>({
        refundType: 'order_refund',
        needsReconciliation: false,
        attempts: [],
        ...item,
        _id,
      });
      refunds.set(String(_id), doc);
      return doc;
    });
    return Array.isArray(input) ? created : created[0];
  };
  (ReturnRequestModel as unknown as Record<string, unknown>).find = () => thenable([]);

  // Coupons & Carts
  (CouponModel as unknown as Record<string, unknown>).findOne = (filter: Record<string, unknown>) => {
    for (const c of coupons.values()) {
      if (matchFilter(c, filter)) return thenable(c);
    }
    return thenable(null);
  };
  (CouponModel as unknown as Record<string, unknown>).findOneAndUpdate = async (
    filter: Record<string, unknown>,
    update: Record<string, unknown>
  ) => {
    for (const c of coupons.values()) {
      if (!matchFilter(c, filter)) continue;
      if (update.$inc && typeof (update.$inc as { usedCount?: number }).usedCount === 'number') {
        const delta = Number((update.$inc as { usedCount: number }).usedCount);
        if (delta > 0 && c.usageLimit != null && Number(c.usedCount) + delta > Number(c.usageLimit)) {
          return null;
        }
        if (delta < 0 && Number(c.usedCount) + delta < 0) return null;
        c.usedCount = Number(c.usedCount) + delta;
      }
      return c;
    }
    return null;
  };
  (CouponRedemptionModel as unknown as Record<string, unknown>).countDocuments = async (
    filter: Record<string, unknown>
  ) => couponRedemptions.filter((r) => matchFilter(r, filter)).length;
  (CouponRedemptionModel as unknown as Record<string, unknown>).findOne = async (
    filter: Record<string, unknown>
  ) => couponRedemptions.find((r) => matchFilter(r, filter)) || null;
  (CouponRedemptionModel as unknown as Record<string, unknown>).create = async (
    input: Record<string, unknown> | Array<Record<string, unknown>>
  ) => {
    const arr = Array.isArray(input) ? input : [input];
    couponRedemptions.push(...arr);
    return input;
  };
  (CouponRedemptionModel as unknown as Record<string, unknown>).deleteMany = async (
    filter: Record<string, unknown>
  ) => {
    for (let i = couponRedemptions.length - 1; i >= 0; i -= 1) {
      if (matchFilter(couponRedemptions[i], filter)) {
        couponRedemptions.splice(i, 1);
      }
    }
    return { deletedCount: 1 };
  };
  (CartModel as unknown as Record<string, unknown>).findOne = (filter: Record<string, unknown>) => {
    for (const c of carts.values()) {
      if (matchFilter(c, filter)) return thenable(c);
    }
    return thenable(null);
  };
  (DiscountRuleModel as unknown as Record<string, unknown>).find = () => thenable([]);
  (CustomerGroupModel as unknown as Record<string, unknown>).findById = () => thenable(null);
  (CategoryModel as unknown as Record<string, unknown>).find = () => thenable([]);

  (AdminNotificationModel as unknown as Record<string, unknown>).create = async (
    input: Record<string, unknown> | Array<Record<string, unknown>>
  ) => {
    const arr = Array.isArray(input) ? input : [input];
    notifications.push(...arr);
    return input;
  };
  (AdminNotificationModel as unknown as Record<string, unknown>).deleteMany = async () => ({
    deletedCount: 0,
  });
  (AuditLogModel as unknown as Record<string, unknown>).create = async (
    input: Record<string, unknown>
  ) => {
    auditLogs.push(input);
    return input;
  };
  (NotificationRecordModel as unknown as Record<string, unknown>).create = async () => ({});

  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use('/api/auth', authRoutes);
  app.use('/api/orders', ordersRoutes);
  app.use('/api/payments', paymentsRoutes);
  app.use(errorHandler);

  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

beforeEach(() => {
  products.clear();
  reservations.clear();
  movements.length = 0;
  orders.clear();
  transactions.clear();
  refunds.clear();
  coupons.clear();
  couponRedemptions.length = 0;
  carts.clear();
  notifications.length = 0;
  auditLogs.length = 0;
  users.clear();

  users.set(
    String(CUSTOMER_ID),
    makeDoc({
      _id: CUSTOMER_ID,
      name: 'Audit Customer',
      email: 'customer.audit@novara.test',
      phone: '01711111111',
      role: 'customer',
      isActive: true,
      emailVerified: true,
      authProvider: 'local',
      linkedProviders: [],
      tokenVersion: 0,
    })
  );
  users.set(
    String(ADMIN_ID),
    makeDoc({
      _id: ADMIN_ID,
      name: 'Audit Admin',
      email: 'admin.audit@novara.test',
      role: 'super_admin',
      isActive: true,
      emailVerified: true,
      authProvider: 'local',
      linkedProviders: [],
      tokenVersion: 0,
    })
  );

  Object.assign(env.payment, origPayment);
  env.oauth.googleClientId = origOAuth.googleClientId;
  env.oauth.googleClientSecret = origOAuth.googleClientSecret;
  env.oauth.facebookAppId = origOAuth.facebookAppId;
  env.oauth.facebookAppSecret = origOAuth.facebookAppSecret;
  env.appUrl = origAppUrl;
  globalThis.fetch = origFetch;
});

after(async () => {
  Object.assign(env.payment, origPayment);
  env.oauth.googleClientId = origOAuth.googleClientId;
  env.oauth.googleClientSecret = origOAuth.googleClientSecret;
  env.oauth.facebookAppId = origOAuth.facebookAppId;
  env.oauth.facebookAppSecret = origOAuth.facebookAppSecret;
  env.appUrl = origAppUrl;
  globalThis.fetch = origFetch;
  UserModel.findOne = savedOriginals.userFindOne;
  UserModel.findById = savedOriginals.userFindById;
  UserModel.create = savedOriginals.userCreate;
  RoleDefinitionModel.findOne = savedOriginals.roleFindOne;
  StoreSettingsModel.findOne = savedOriginals.settingsFindOne;
  ProductModel.find = savedOriginals.productFind;
  ProductModel.findOne = savedOriginals.productFindOne;
  ProductModel.findOneAndUpdate = savedOriginals.productFindOneAndUpdate;
  InventoryReservationModel.findOne = savedOriginals.resFindOne;
  InventoryReservationModel.findOneAndUpdate = savedOriginals.resFindOneAndUpdate;
  InventoryMovementModel.create = savedOriginals.movCreate;
  InventoryMovementModel.countDocuments = savedOriginals.movCount;
  OrderModel.find = savedOriginals.orderFind;
  OrderModel.findOne = savedOriginals.orderFindOne;
  OrderModel.findById = savedOriginals.orderFindById;
  OrderModel.findOneAndUpdate = savedOriginals.orderFindOneAndUpdate;
  OrderModel.findByIdAndDelete = savedOriginals.orderFindByIdAndDelete;
  OrderModel.create = savedOriginals.orderCreate;
  OrderModel.countDocuments = savedOriginals.orderCount;
  PaymentTransactionModel.find = savedOriginals.txFind;
  PaymentTransactionModel.findOne = savedOriginals.txFindOne;
  PaymentTransactionModel.findOneAndUpdate = savedOriginals.txFindOneAndUpdate;
  PaymentTransactionModel.updateOne = savedOriginals.txUpdateOne;
  PaymentTransactionModel.updateMany = savedOriginals.txUpdateMany;
  PaymentTransactionModel.deleteMany = savedOriginals.txDeleteMany;
  PaymentTransactionModel.create = savedOriginals.txCreate;
  RefundRecordModel.find = savedOriginals.rfFind;
  RefundRecordModel.findOne = savedOriginals.rfFindOne;
  RefundRecordModel.findById = savedOriginals.rfFindById;
  RefundRecordModel.findOneAndUpdate = savedOriginals.rfFindOneAndUpdate;
  RefundRecordModel.create = savedOriginals.rfCreate;
  ReturnRequestModel.find = savedOriginals.retFind;
  CouponModel.findOne = savedOriginals.couponFindOne;
  CouponModel.findOneAndUpdate = savedOriginals.couponFindOneAndUpdate;
  CouponRedemptionModel.countDocuments = savedOriginals.redemptionCount;
  CouponRedemptionModel.findOne = savedOriginals.redemptionFindOne;
  CouponRedemptionModel.create = savedOriginals.redemptionCreate;
  CouponRedemptionModel.deleteMany = savedOriginals.redemptionDeleteMany;
  CartModel.findOne = savedOriginals.cartFindOne;
  DiscountRuleModel.find = savedOriginals.discountFind;
  CustomerGroupModel.findById = savedOriginals.groupFindById;
  CategoryModel.find = savedOriginals.catFind;
  AdminNotificationModel.create = savedOriginals.notifCreate;
  AdminNotificationModel.deleteMany = savedOriginals.notifDeleteMany;
  AuditLogModel.create = savedOriginals.auditCreate;
  NotificationRecordModel.create = savedOriginals.emailNotifCreate;
  (mongoose as unknown as Record<string, unknown>).startSession = savedOriginals.startSession;

  if (origReadyState) {
    Object.defineProperty(mongoose.connection, 'readyState', origReadyState);
  } else {
    delete (mongoose.connection as unknown as Record<string, unknown>).readyState;
  }

  await new Promise<void>((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
});

// =========================================================================
// Problem G & D: Inventory Idempotency & Atomic Shipment Fulfillment
// =========================================================================

test('Inventory reservations prevent duplicate release across orders and block shipment on fulfillment failure', async () => {
  const prodId = oid();
  products.set(
    String(prodId),
    makeDoc({
      _id: prodId,
      name: 'Audit Speaker',
      sku: 'SPK-01',
      status: 'published',
      stockOnHand: 5,
      reservedStock: 0,
      allowBackorders: false,
      variants: [],
      lowStockThreshold: 1,
    })
  );

  const order1Id = oid();
  const order2Id = oid();

  await reserveInventoryAtomically({
    items: [{ productId: String(prodId), variantId: null, quantity: 2 }],
    orderId: order1Id,
  });
  await reserveInventoryAtomically({
    items: [{ productId: String(prodId), variantId: null, quantity: 2 }],
    orderId: order2Id,
  });

  // Duplicate reserve for same orderId is idempotent
  await reserveInventoryAtomically({
    items: [{ productId: String(prodId), variantId: null, quantity: 2 }],
    orderId: order1Id,
  });

  assert.equal(products.get(String(prodId))!.reservedStock, 4);

  // Release order1 twice -> only releases 2 units; order2's 2 reserved units remain intact!
  await releaseReservedInventory({
    items: [{ productId: String(prodId), variantId: null, quantity: 2 }],
    reason: 'Order 1 cancelled',
    orderId: order1Id,
  });
  await releaseReservedInventory({
    items: [{ productId: String(prodId), variantId: null, quantity: 2 }],
    reason: 'Duplicate release callback',
    orderId: order1Id,
  });
  assert.equal(products.get(String(prodId))!.reservedStock, 2);

  // Attempting to ship Order 1 via admin transition fails cleanly because reservation was released
  const adminToken = signAuthToken(String(ADMIN_ID), 'super_admin', 0, 3600);
  orders.set(
    String(order1Id),
    makeDoc({
      _id: order1Id,
      orderNumber: 'NVR-SHIP-FAIL',
      userId: CUSTOMER_ID,
      orderStatus: 'packed',
      paymentStatus: 'paid',
      fulfillmentStatus: 'unfulfilled',
      paymentMethod: 'sslcommerz',
      totalAmount: 2000,
      items: [{ productId: prodId, variantId: null, sku: 'SPK-01', quantity: 2 }],
      statusHistory: [],
    })
  );

  const shipFailRes = await fetch(`${baseUrl}/api/orders/admin/${order1Id}/transition`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${adminToken}`,
    },
    body: JSON.stringify({ nextStatus: 'shipped' }),
  });
  assert.equal(shipFailRes.status, 409);
  const shipFailBody = (await shipFailRes.json()) as { code?: string };
  assert.equal(shipFailBody.code, 'INVENTORY_RESERVATION_RELEASED');
  assert.equal(orders.get(String(order1Id))!.orderStatus, 'packed');
  assert.equal(products.get(String(prodId))!.stockOnHand, 5);

  // Order 2 ships successfully and fulfills once; second call to fulfillReservedInventory is idempotent
  orders.set(
    String(order2Id),
    makeDoc({
      _id: order2Id,
      orderNumber: 'NVR-SHIP-OK',
      userId: CUSTOMER_ID,
      orderStatus: 'packed',
      paymentStatus: 'paid',
      fulfillmentStatus: 'unfulfilled',
      paymentMethod: 'sslcommerz',
      totalAmount: 2000,
      items: [{ productId: prodId, variantId: null, sku: 'SPK-01', quantity: 2 }],
      statusHistory: [],
    })
  );

  const shipOkRes = await fetch(`${baseUrl}/api/orders/admin/${order2Id}/transition`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${adminToken}`,
    },
    body: JSON.stringify({ nextStatus: 'shipped', trackingNumber: 'TRK-7788' }),
  });
  assert.equal(shipOkRes.status, 200);
  assert.equal(orders.get(String(order2Id))!.orderStatus, 'shipped');
  assert.equal(orders.get(String(order2Id))!.fulfillmentStatus, 'shipped');
  assert.equal(products.get(String(prodId))!.stockOnHand, 3);
  assert.equal(products.get(String(prodId))!.reservedStock, 0);

  // Repeating fulfillReservedInventory must NOT double-deduct stock
  await fulfillReservedInventory({
    items: [{ productId: String(prodId), variantId: null, sku: 'SPK-01', quantity: 2 }],
    orderId: order2Id,
  });
  assert.equal(products.get(String(prodId))!.stockOnHand, 3);
});

// =========================================================================
// Problem A & B: Late Payment Re-Reservation & Duplicate Capture Detection
// =========================================================================

test('Late payment on payment_failed re-reserves stock when available, and routes to refund_pending when out of stock', async () => {
  env.payment.isGatewayConfigured = true;
  env.payment.sandbox = true;
  env.payment.storeId = 'sbx_audit';
  env.payment.storePassword = 'sbx_password';

  const prodId = oid();
  products.set(
    String(prodId),
    makeDoc({
      _id: prodId,
      name: 'Keyboard',
      sku: 'KB-1',
      status: 'published',
      stockOnHand: 3,
      reservedStock: 0,
      allowBackorders: false,
      variants: [],
      lowStockThreshold: 1,
    })
  );

  // Case 1: payment_failed with available stock -> re-reserves & confirms
  const orderAvailId = oid();
  orders.set(
    String(orderAvailId),
    makeDoc({
      _id: orderAvailId,
      orderNumber: 'NVR-LATE-AVAIL',
      userId: CUSTOMER_ID,
      customerEmail: 'customer.audit@novara.test',
      customerName: 'Audit Customer',
      orderStatus: 'payment_failed',
      paymentStatus: 'failed',
      fulfillmentStatus: 'cancelled',
      paymentMethod: 'sslcommerz',
      totalAmount: 1500,
      items: [{ productId: prodId, variantId: null, sku: 'KB-1', quantity: 2 }],
      statusHistory: [],
    })
  );
  await PaymentTransactionModel.create({
    orderId: orderAvailId,
    orderNumber: 'NVR-LATE-AVAIL',
    userId: CUSTOMER_ID,
    provider: 'sslcommerz',
    transactionRef: 'NVX-LATE-AVAIL',
    amount: 1500,
    status: 'failed',
  });

  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        status: 'VALID',
        store_id: 'sbx_audit',
        tran_id: 'NVX-LATE-AVAIL',
        val_id: 'VAL-LATE-AVAIL',
        bank_tran_id: 'BANK-LATE-AVAIL',
        amount: '1500.00',
        currency: 'BDT',
      }),
      { status: 200 }
    )) as typeof fetch;

  const res1 = await handleGatewaySuccess('NVX-LATE-AVAIL', 'VAL-LATE-AVAIL', { source: 'ipn' });
  assert.equal(res1.verified, true);
  assert.equal(res1.repaired, true);
  assert.equal(orders.get(String(orderAvailId))!.orderStatus, 'confirmed');
  assert.equal(orders.get(String(orderAvailId))!.paymentStatus, 'paid');
  assert.equal(products.get(String(prodId))!.reservedStock, 2);

  // Case 2: payment_failed when remaining stock (1 left) is insufficient for qty 2 -> refund_pending + RefundRecord
  const orderOosId = oid();
  orders.set(
    String(orderOosId),
    makeDoc({
      _id: orderOosId,
      orderNumber: 'NVR-LATE-OOS',
      userId: CUSTOMER_ID,
      customerEmail: 'customer.audit@novara.test',
      customerName: 'Audit Customer',
      orderStatus: 'payment_failed',
      paymentStatus: 'failed',
      fulfillmentStatus: 'cancelled',
      paymentMethod: 'sslcommerz',
      totalAmount: 1500,
      items: [{ productId: prodId, variantId: null, sku: 'KB-1', quantity: 2 }],
      statusHistory: [],
    })
  );
  await PaymentTransactionModel.create({
    orderId: orderOosId,
    orderNumber: 'NVR-LATE-OOS',
    userId: CUSTOMER_ID,
    provider: 'sslcommerz',
    transactionRef: 'NVX-LATE-OOS',
    amount: 1500,
    status: 'failed',
  });

  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        status: 'VALID',
        store_id: 'sbx_audit',
        tran_id: 'NVX-LATE-OOS',
        val_id: 'VAL-LATE-OOS',
        bank_tran_id: 'BANK-LATE-OOS',
        amount: '1500.00',
        currency: 'BDT',
      }),
      { status: 200 }
    )) as typeof fetch;

  const res2 = await handleGatewaySuccess('NVX-LATE-OOS', 'VAL-LATE-OOS', { source: 'ipn' });
  assert.equal(res2.verified, true);
  assert.equal(res2.conflictCancelledOrder, true);
  assert.equal(orders.get(String(orderOosId))!.paymentStatus, 'refund_pending');
  assert.notEqual(orders.get(String(orderOosId))!.orderStatus, 'confirmed');
  const queuedRefund = Array.from(refunds.values()).find(
    (r) => String(r.orderId) === String(orderOosId)
  );
  assert.ok(queuedRefund);
  assert.equal(queuedRefund!.status, 'pending');
  assert.equal(queuedRefund!.providerStatus, 'AWAITING_GATEWAY_SUBMISSION');
});

test('Payment retry precheck blocks duplicate retries & 2nd verified capture flags duplicatePaymentDetected', async () => {
  env.payment.isGatewayConfigured = true;
  env.payment.sandbox = true;
  env.payment.storeId = 'sbx_audit';
  env.payment.storePassword = 'sbx_password';

  const customerToken = signAuthToken(String(CUSTOMER_ID), 'customer', 0, 3600);
  const orderId = oid();
  orders.set(
    String(orderId),
    makeDoc({
      _id: orderId,
      orderNumber: 'NVR-DUP-1',
      userId: CUSTOMER_ID,
      customerEmail: 'customer.audit@novara.test',
      customerName: 'Audit Customer',
      orderStatus: 'pending',
      paymentStatus: 'pending',
      fulfillmentStatus: 'unfulfilled',
      paymentMethod: 'sslcommerz',
      paymentChannel: 'bkash',
      transactionRef: 'NVX-DUP-ATTEMPT-1',
      totalAmount: 1000,
      items: [],
      statusHistory: [],
    })
  );
  await PaymentTransactionModel.create({
    orderId,
    orderNumber: 'NVR-DUP-1',
    userId: CUSTOMER_ID,
    provider: 'sslcommerz',
    transactionRef: 'NVX-DUP-ATTEMPT-1',
    amount: 1000,
    status: 'initiated',
  });

  // 1. Precheck hits gateway outage -> returns 503 GATEWAY_UNREACHABLE instead of issuing 2nd attempt
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const urlStr = typeof input === 'string' ? input : input.toString();
    if (urlStr.includes('127.0.0.1')) return origFetch(input, init);
    return new Response('Gateway Down', { status: 503 });
  }) as typeof fetch;

  const outageRetry = await fetch(`${baseUrl}/api/orders/my/NVR-DUP-1/retry-payment`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${customerToken}` },
  });
  assert.equal(outageRetry.status, 503);
  const outageBody = (await outageRetry.json()) as { code?: string };
  assert.equal(outageBody.code, 'GATEWAY_UNREACHABLE');
  assert.equal(transactions.size, 1);

  // 2. Suppose attempt 1 already settled AND attempt 2 (retried earlier) ALSO settles -> duplicate capture detected
  orders.get(String(orderId))!.orderStatus = 'confirmed';
  orders.get(String(orderId))!.paymentStatus = 'paid';
  await PaymentTransactionModel.updateOne(
    { transactionRef: 'NVX-DUP-ATTEMPT-1' },
    { $set: { status: 'verified', bankTranId: 'BANK-1' } }
  );
  await PaymentTransactionModel.create({
    orderId,
    orderNumber: 'NVR-DUP-1',
    userId: CUSTOMER_ID,
    provider: 'sslcommerz',
    transactionRef: 'NVX-DUP-ATTEMPT-2',
    amount: 1000,
    status: 'cancelled',
  });

  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        status: 'VALID',
        store_id: 'sbx_audit',
        tran_id: 'NVX-DUP-ATTEMPT-2',
        val_id: 'VAL-DUP-2',
        bank_tran_id: 'BANK-DUP-2',
        amount: '1000.00',
        currency: 'BDT',
      }),
      { status: 200 }
    )) as typeof fetch;

  const dupResult = await handleGatewaySuccess('NVX-DUP-ATTEMPT-2', 'VAL-DUP-2', {
    source: 'ipn',
  });
  assert.equal(dupResult.duplicatePaymentDetected, true);
  assert.equal(orders.get(String(orderId))!.duplicatePaymentDetected, true);
  assert.equal(orders.get(String(orderId))!.duplicateCapturedAmount, 1000);

  const dupRefund = Array.from(refunds.values()).find(
    (r) => r.refundType === 'duplicate_payment_refund'
  );
  assert.ok(dupRefund);
  assert.equal(dupRefund!.amount, 1000);
});

// =========================================================================
// Problem C: Refund Timeout, Transient Sync, Reconciliation & Crash Recovery
// =========================================================================

test('Refund timeout stays pending (needsReconciliation), blocks blind retry, submits queued refunds cleanly, and recovers stale submitting records', async () => {
  env.payment.isGatewayConfigured = true;
  env.payment.sandbox = true;
  env.payment.storeId = 'sbx_audit';
  env.payment.storePassword = 'sbx_password';

  // 1. Timeout during SSLCommerz refund submission -> pending + transientError + TIMEOUT_RECONCILIATION_REQUIRED
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const urlStr = typeof input === 'string' ? input : input.toString();
    if (urlStr.includes('127.0.0.1')) return origFetch(input, init);
    throw new Error('Request timed out');
  }) as typeof fetch;

  const timeoutOutcome = await initiateSslCommerzRefund({
    bankTranId: 'BANK-TMO-1',
    refundAmount: 500,
    refundRemarks: 'Timeout test',
    refId: 'RF-TMO-1',
  });
  globalThis.fetch = origFetch;
  assert.equal(timeoutOutcome.status, 'pending');
  assert.equal(timeoutOutcome.transientError, true);
  assert.equal(timeoutOutcome.providerStatus, 'TIMEOUT_RECONCILIATION_REQUIRED');

  // 2. Queued refund retry safety: needsReconciliation blocks blind retry (409); AWAITING_GATEWAY_SUBMISSION submits once with original reference
  const adminToken = signAuthToken(String(ADMIN_ID), 'super_admin', 0, 3600);
  const orderId = oid();
  orders.set(
    String(orderId),
    makeDoc({
      _id: orderId,
      orderNumber: 'NVR-RF-SAFE',
      userId: CUSTOMER_ID,
      orderStatus: 'cancelled',
      paymentStatus: 'refund_pending',
      fulfillmentStatus: 'cancelled',
      totalAmount: 900,
      refundedAmount: 0,
      pendingRefundAmount: 900,
      statusHistory: [],
    })
  );

  const reconRefundId = oid();
  refunds.set(
    String(reconRefundId),
    makeDoc({
      _id: reconRefundId,
      orderId,
      orderNumber: 'NVR-RF-SAFE',
      amount: 900,
      refundMode: 'gateway_api',
      refundType: 'order_refund',
      status: 'pending',
      needsReconciliation: true,
      bankTranId: 'BANK-SAFE-1',
      reference: 'RF-SAFE-1',
      retryCount: 0,
    })
  );

  const blockedRetryRes = await fetch(`${baseUrl}/api/payments/admin/refunds/${reconRefundId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ action: 'retry' }),
  });
  assert.equal(blockedRetryRes.status, 409);
  const blockedRetryBody = (await blockedRetryRes.json()) as { code?: string };
  assert.equal(blockedRetryBody.code, 'REFUND_RECONCILIATION_REQUIRED');

  // Sync returning transient error must return 503 WITHOUT overwriting refund state
  (refunds.get(String(reconRefundId))!).refundRefId = 'GW-REF-SYNC-1';
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const urlStr = typeof input === 'string' ? input : input.toString();
    if (urlStr.includes('127.0.0.1')) return origFetch(input, init);
    return new Response('Gateway Timeout', { status: 504 });
  }) as typeof fetch;

  const syncOutageRes = await fetch(`${baseUrl}/api/payments/admin/refunds/${reconRefundId}/sync`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(syncOutageRes.status, 503);
  assert.equal(refunds.get(String(reconRefundId))!.status, 'pending');

  // Queued cancellation refund (AWAITING_GATEWAY_SUBMISSION) submits using exact reference (no -A1)
  const queuedId = oid();
  refunds.set(
    String(queuedId),
    makeDoc({
      _id: queuedId,
      orderId,
      orderNumber: 'NVR-RF-SAFE',
      amount: 900,
      refundMode: 'gateway_api',
      refundType: 'order_refund',
      status: 'pending',
      needsReconciliation: false,
      providerStatus: 'AWAITING_GATEWAY_SUBMISSION',
      bankTranId: 'BANK-SAFE-2',
      reference: 'RF-QUEUED-1',
      retryCount: 0,
      attempts: [],
    })
  );

  let sentRefeId = '';
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const urlStr = typeof input === 'string' ? input : input.toString();
    if (urlStr.includes('127.0.0.1')) return origFetch(input, init);
    sentRefeId = new URL(urlStr).searchParams.get('refe_id') || '';
    return new Response(
      JSON.stringify({ APIConnect: 'DONE', status: 'success', refund_ref_id: 'GW-Q-1' }),
      { status: 200 }
    );
  }) as typeof fetch;

  const submitQueuedRes = await fetch(`${baseUrl}/api/payments/admin/refunds/${queuedId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ action: 'retry' }),
  });
  assert.equal(submitQueuedRes.status, 200);
  assert.equal(sentRefeId, 'RF-QUEUED-1');
  assert.equal(refunds.get(String(queuedId))!.refundRefId, 'GW-Q-1');

  // 3. Stale 'submitting' crash recovery in reconcilePendingGatewayRefunds
  refunds.clear();
  const staleId = oid();
  refunds.set(
    String(staleId),
    makeDoc({
      _id: staleId,
      orderId,
      orderNumber: 'NVR-RF-SAFE',
      amount: 900,
      refundMode: 'gateway_api',
      status: 'submitting',
      reference: 'RF-STALE-1',
      createdAt: new Date(Date.now() - 10 * 60_000),
      updatedAt: new Date(Date.now() - 10 * 60_000),
    })
  );
  const recSweep = await reconcilePendingGatewayRefunds();
  globalThis.fetch = origFetch;
  assert.equal(recSweep.recoveredStaleSubmitting, 1);
  assert.equal(refunds.get(String(staleId))!.status, 'pending');
  assert.equal(refunds.get(String(staleId))!.needsReconciliation, true);
  assert.equal(refunds.get(String(staleId))!.providerStatus, 'CRASH_RECOVERY_RECONCILE');
});

// =========================================================================
// Problem E & F: Cancellation Eligibility Consistency & Paid-Order Refunds
// =========================================================================

test('Customer cancellation matches shared state machine, blocks duplicate cancel requests, and creates refund for paid orders', async () => {
  const customerToken = signAuthToken(String(CUSTOMER_ID), 'customer', 0, 3600);
  assert.equal(canCustomerCancelOrder('payment_failed'), true);
  assert.equal(canCustomerCancelOrder('confirmed'), true);
  assert.equal(canCustomerCancelOrder('packed'), false);

  const prodId = oid();
  products.set(
    String(prodId),
    makeDoc({
      _id: prodId,
      name: 'Headset',
      sku: 'HD-1',
      status: 'published',
      stockOnHand: 10,
      reservedStock: 2,
      allowBackorders: false,
      variants: [],
    })
  );

  // 1. Customer can cancel payment_failed order cleanly
  const failedOrderId = oid();
  orders.set(
    String(failedOrderId),
    makeDoc({
      _id: failedOrderId,
      orderNumber: 'NVR-CAN-FAIL',
      userId: CUSTOMER_ID,
      customerEmail: 'customer.audit@novara.test',
      customerName: 'Audit Customer',
      orderStatus: 'payment_failed',
      paymentStatus: 'failed',
      fulfillmentStatus: 'cancelled',
      paymentMethod: 'sslcommerz',
      totalAmount: 1200,
      items: [{ productId: prodId, variantId: null, sku: 'HD-1', quantity: 1 }],
      statusHistory: [],
    })
  );
  const cancelFailedRes = await fetch(`${baseUrl}/api/orders/my/NVR-CAN-FAIL/cancel`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${customerToken}` },
    body: JSON.stringify({ reason: 'Paying by COD instead' }),
  });
  assert.equal(cancelFailedRes.status, 200);
  assert.equal(orders.get(String(failedOrderId))!.orderStatus, 'cancelled');
  // Did NOT release product reservedStock because order was already payment_failed!
  assert.equal(products.get(String(prodId))!.reservedStock, 2);

  // 2. Customer cancelling a PAID confirmed order keeps orderStatus='cancelled', sets paymentStatus='refund_pending', creates RefundRecord
  const paidOrderId = oid();
  orders.set(
    String(paidOrderId),
    makeDoc({
      _id: paidOrderId,
      orderNumber: 'NVR-CAN-PAID',
      userId: CUSTOMER_ID,
      customerEmail: 'customer.audit@novara.test',
      customerName: 'Audit Customer',
      orderStatus: 'confirmed',
      paymentStatus: 'paid',
      fulfillmentStatus: 'unfulfilled',
      paymentMethod: 'sslcommerz',
      totalAmount: 2400,
      items: [{ productId: prodId, variantId: null, sku: 'HD-1', quantity: 2 }],
      statusHistory: [],
    })
  );
  await PaymentTransactionModel.create({
    orderId: paidOrderId,
    orderNumber: 'NVR-CAN-PAID',
    userId: CUSTOMER_ID,
    provider: 'sslcommerz',
    transactionRef: 'NVX-CAN-PAID',
    bankTranId: 'BANK-CAN-PAID',
    amount: 2400,
    status: 'verified',
  });

  const cancelPaidRes = await fetch(`${baseUrl}/api/orders/my/NVR-CAN-PAID/cancel`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${customerToken}` },
    body: JSON.stringify({ reason: 'Changed my mind' }),
  });
  assert.equal(cancelPaidRes.status, 200);
  assert.equal(orders.get(String(paidOrderId))!.orderStatus, 'cancelled');
  assert.equal(orders.get(String(paidOrderId))!.paymentStatus, 'refund_pending');
  assert.equal(orders.get(String(paidOrderId))!.pendingRefundAmount, 2400);
  assert.equal(products.get(String(prodId))!.reservedStock, 0);

  const createdRefund = Array.from(refunds.values()).find(
    (r) => String(r.orderId) === String(paidOrderId)
  );
  assert.ok(createdRefund);
  assert.equal(createdRefund!.status, 'pending');
  assert.equal(createdRefund!.amount, 2400);

  // 3. Duplicate cancel-request rejected with 409 CANCELLATION_REQUEST_EXISTS
  const packedOrderId = oid();
  orders.set(
    String(packedOrderId),
    makeDoc({
      _id: packedOrderId,
      orderNumber: 'NVR-PACK-REQ',
      userId: CUSTOMER_ID,
      customerEmail: 'customer.audit@novara.test',
      customerName: 'Audit Customer',
      orderStatus: 'packed',
      paymentStatus: 'paid',
      fulfillmentStatus: 'unfulfilled',
      paymentMethod: 'sslcommerz',
      totalAmount: 1000,
      items: [],
      statusHistory: [],
    })
  );
  const req1 = await fetch(`${baseUrl}/api/orders/my/NVR-PACK-REQ/cancel-request`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${customerToken}` },
    body: JSON.stringify({ reason: 'Need to cancel' }),
  });
  assert.equal(req1.status, 200);
  const req2 = await fetch(`${baseUrl}/api/orders/my/NVR-PACK-REQ/cancel-request`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${customerToken}` },
    body: JSON.stringify({ reason: 'Duplicate click' }),
  });
  assert.equal(req2.status, 409);
  const req2Body = (await req2.json()) as { code?: string };
  assert.equal(req2Body.code, 'CANCELLATION_REQUEST_EXISTS');
});

// =========================================================================
// Coupons: Transactional / Compensation Rollback on Inventory Failure
// =========================================================================

test('Checkout rolls back coupon usedCount and redemptions when inventory reservation fails mid-checkout', async () => {
  const customerToken = signAuthToken(String(CUSTOMER_ID), 'customer', 0, 3600);
  const prod1Id = oid();
  const prod2Id = oid();
  const catId = oid();
  const couponId = oid();

  products.set(
    String(prod1Id),
    makeDoc({
      _id: prod1Id,
      name: 'In-Stock Mouse',
      sku: 'MS-1',
      categoryId: catId,
      status: 'published',
      basePrice: 1000,
      stockOnHand: 5,
      reservedStock: 0,
      allowBackorders: false,
      codEligible: true,
      variants: [],
      images: [],
    })
  );
  products.set(
    String(prod2Id),
    makeDoc({
      _id: prod2Id,
      name: 'Out-of-Stock Monitor',
      sku: 'MN-2',
      categoryId: catId,
      status: 'published',
      basePrice: 2000,
      stockOnHand: 0,
      reservedStock: 0,
      allowBackorders: false,
      codEligible: true,
      variants: [],
      images: [],
    })
  );
  coupons.set(
    String(couponId),
    makeDoc({
      _id: couponId,
      code: 'SAVE10',
      type: 'percentage',
      value: 10,
      minOrderAmount: 500,
      usageLimit: 10,
      usedCount: 0,
      perCustomerLimit: 1,
      isActive: true,
    })
  );
  carts.set(
    String(CUSTOMER_ID),
    makeDoc({
      _id: oid(),
      userId: CUSTOMER_ID,
      appliedCouponCode: 'SAVE10',
      items: [
        { productId: prod1Id, variantId: null, quantity: 1 },
        { productId: prod2Id, variantId: null, quantity: 1 },
      ],
    })
  );

  const checkoutRes = await fetch(`${baseUrl}/api/orders`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${customerToken}` },
    body: JSON.stringify({
      paymentMethod: 'cod',
      deliveryMethod: 'standard',
      termsAccepted: true,
      couponCode: 'SAVE10',
      shippingAddress: {
        recipientName: 'Audit Customer',
        phone: '01711111111',
        divisionCode: '30',
        districtCode: '26',
        upazilaCode: '492',
        areaCode: '4654',
        houseAddress: 'House 12, Road 4',
      },
    }),
  });

  assert.equal(checkoutRes.status, 409);
  // Stock of prod1 must be restored, coupon usedCount MUST still be 0, redemptions empty, cart preserved!
  assert.equal(products.get(String(prod1Id))!.reservedStock, 0);
  assert.equal(coupons.get(String(couponId))!.usedCount, 0);
  assert.equal(couponRedemptions.length, 0);
  assert.equal(orders.size, 0);
  assert.equal((carts.get(String(CUSTOMER_ID))!.items as unknown[]).length, 2);
});

// =========================================================================
// Problem I: Facebook OAuth Email Collision Prevention & Explicit Linking
// =========================================================================

test('Facebook OAuth blocks email collision auto-linking (409) and requires explicit authenticated reauth link flow', async () => {
  env.appUrl = baseUrl;
  env.oauth.facebookAppId = 'test-fb-app-id';
  env.oauth.facebookAppSecret = 'test-fb-app-secret';

  // Existing unverified local customer sharing the same email
  const localCustomer = users.get(String(CUSTOMER_ID))!;
  const bcrypt = await import('bcryptjs');
  localCustomer.emailVerified = false;
  localCustomer.passwordHash = await bcrypt.default.hash('CorrectPass123!', 10);

  let mockFbUserId = 'fb-attacker-999';
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const urlStr = typeof input === 'string' ? input : input.toString();
    if (urlStr.startsWith('https://graph.facebook.com/v19.0/oauth/access_token')) {
      return new Response(JSON.stringify({ access_token: 'fb-tok-collision' }), { status: 200 });
    }
    if (urlStr.startsWith('https://graph.facebook.com/debug_token')) {
      return new Response(
        JSON.stringify({
          data: { is_valid: true, app_id: env.oauth.facebookAppId, user_id: mockFbUserId },
        }),
        { status: 200 }
      );
    }
    if (urlStr.startsWith('https://graph.facebook.com/me')) {
      return new Response(
        JSON.stringify({
          id: mockFbUserId,
          name: 'Attacker FB',
          email: 'customer.audit@novara.test',
        }),
        { status: 200 }
      );
    }
    return origFetch(input, init);
  }) as typeof fetch;

  // 1. Public Facebook OAuth attempt with same email MUST be rejected (409), zero takeover, emailVerified stays false!
  const urlRes = await fetch(
    `${baseUrl}/api/auth/oauth/facebook/url?openerOrigin=${encodeURIComponent(baseUrl)}`
  );
  const fbCookie = urlRes.headers.get('set-cookie')?.split(';')[0] || '';
  const fbState = new URL(((await urlRes.json()) as { url: string }).url).searchParams.get('state') || '';

  const collisionCb = await fetch(
    `${baseUrl}/api/auth/oauth/facebook/callback?code=fb-code-atk&state=${encodeURIComponent(fbState)}`,
    { headers: { Cookie: fbCookie } }
  );
  assert.equal(collisionCb.status, 409);
  const collisionHtml = await collisionCb.text();
  assert.ok(collisionHtml.includes('NOVARA_OAUTH_ERROR'));
  assert.equal(localCustomer.emailVerified, false);
  assert.equal((localCustomer.linkedProviders as unknown[]).length, 0);

  // 2. Explicit authenticated linking fails without valid current password
  const customerToken = signAuthToken(String(CUSTOMER_ID), 'customer', 0, 3600);
  const badPwdLinkRes = await fetch(`${baseUrl}/api/auth/oauth/facebook/link-url`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${customerToken}`,
    },
    body: JSON.stringify({ currentPassword: 'WrongPassword!', openerOrigin: baseUrl }),
  });
  assert.equal(badPwdLinkRes.status, 401);

  // 3. Explicit authenticated linking succeeds with valid password, preserves local authProvider & emailVerified=false
  mockFbUserId = 'fb-legit-owner-777';
  const goodLinkRes = await fetch(`${baseUrl}/api/auth/oauth/facebook/link-url`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${customerToken}`,
    },
    body: JSON.stringify({ currentPassword: 'CorrectPass123!', openerOrigin: baseUrl }),
  });
  assert.equal(goodLinkRes.status, 200);
  const linkCookie = goodLinkRes.headers.get('set-cookie')?.split(';')[0] || '';
  const linkState = new URL(((await goodLinkRes.json()) as { url: string }).url).searchParams.get('state') || '';

  const linkCb = await fetch(
    `${baseUrl}/api/auth/oauth/facebook/callback?code=fb-code-link&state=${encodeURIComponent(linkState)}`,
    { headers: { Cookie: linkCookie } }
  );
  assert.equal(linkCb.status, 200);
  const linkHtml = await linkCb.text();
  assert.ok(linkHtml.includes('NOVARA_OAUTH_SUCCESS'));
  assert.equal(localCustomer.authProvider, 'local');
  assert.equal(localCustomer.emailVerified, false);
  assert.deepEqual(
    (localCustomer.linkedProviders as Array<{ provider: string; providerId: string }>).map((x) => ({
      provider: x.provider,
      providerId: x.providerId,
    })),
    [{ provider: 'facebook', providerId: 'fb-legit-owner-777' }]
  );

  // 4. Subsequent public Facebook login by linked providerId signs in seamlessly + redirect mode works cleanly!
  const urlRedirectRes = await fetch(
    `${baseUrl}/api/auth/oauth/facebook/url?openerOrigin=${encodeURIComponent(baseUrl)}&mode=redirect&returnTo=${encodeURIComponent('/checkout')}`
  );
  const redirectCookie = urlRedirectRes.headers.get('set-cookie')?.split(';')[0] || '';
  const redirectState =
    new URL(((await urlRedirectRes.json()) as { url: string }).url).searchParams.get('state') || '';

  const redirectCb = await fetch(
    `${baseUrl}/api/auth/oauth/facebook/callback?code=fb-code-rel&state=${encodeURIComponent(redirectState)}`,
    { headers: { Cookie: redirectCookie }, redirect: 'manual' }
  );
  assert.equal(redirectCb.status, 302);
  assert.equal(redirectCb.headers.get('location'), `${baseUrl}/checkout`);
});
