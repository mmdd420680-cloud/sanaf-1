import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import test, { after, before, beforeEach } from 'node:test';
import express from 'express';
import mongoose from 'mongoose';
import { env } from '../server/src/config/env.ts';
import {
  configureDatabaseConnectionForTest,
  connectDatabase,
  disconnectDatabase,
  getPublicDatabaseStatus,
  registerDatabaseReadyCallback,
  requireDatabase,
} from '../server/src/database/connection.ts';
import { signAuthToken } from '../server/src/middleware/auth.middleware.ts';
import { errorHandler } from '../server/src/middleware/error.middleware.ts';
import { ProductModel } from '../server/src/modules/catalog/catalog.model.ts';
import { StoreSettingsModel } from '../server/src/modules/cms/cms.model.ts';
import { InventoryMovementModel, InventoryReservationModel } from '../server/src/modules/inventory/inventory.model.ts';
import { CouponModel, CouponRedemptionModel } from '../server/src/modules/marketing/marketing.model.ts';
import {
  AdminNotificationModel,
  OrderModel,
  PaymentTransactionModel,
  RefundRecordModel,
} from '../server/src/modules/orders/order.model.ts';
import {
  reconcileOrphanedOrdersAndInventory,
  reconcilePendingGatewayRefunds,
} from '../server/src/modules/orders/orderExpiration.service.ts';
import { getOrderMaxRefundableAmount } from '../server/src/modules/orders/orderRefund.service.ts';
import ordersRoutes from '../server/src/modules/orders/orders.routes.ts';
import paymentsRoutes, { isAuthorizedSslCommerzIpn } from '../server/src/modules/payments/payments.routes.ts';
import { AuditLogModel } from '../server/src/modules/support/support.model.ts';
import { NotificationRecordModel, RoleDefinitionModel, UserModel } from '../server/src/modules/users/user.model.ts';
import { verifySslCommerzIpnSignature } from '../server/src/services/payment.service.ts';
import { resolveRouteSeoMetadata } from '../server/src/services/seo.service.ts';

function oid() {
  return new mongoose.Types.ObjectId();
}

function getByPath(obj: Record<string, unknown>, dotPath: string): unknown {
  const parts = dotPath.split('.');
  let curr: unknown = obj;
  for (const part of parts) {
    if (curr === null || curr === undefined || typeof curr !== 'object') return undefined;
    curr = (curr as Record<string, unknown>)[part];
  }
  return curr;
}

function setByPath(obj: Record<string, unknown>, dotPath: string, value: unknown): void {
  const parts = dotPath.split('.');
  let curr: Record<string, unknown> = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const p = parts[i];
    if (!curr[p] || typeof curr[p] !== 'object') {
      curr[p] = {};
    }
    curr = curr[p] as Record<string, unknown>;
  }
  curr[parts[parts.length - 1]] = value;
}

function evalExprValue(doc: Record<string, unknown>, expr: unknown): number {
  if (typeof expr === 'number') return expr;
  if (typeof expr === 'string' && expr.startsWith('$')) {
    return Number(getByPath(doc, expr.slice(1)) || 0);
  }
  if (expr && typeof expr === 'object') {
    const obj = expr as Record<string, unknown>;
    if ('$ifNull' in obj && Array.isArray(obj.$ifNull)) {
      const val = getByPath(doc, String(obj.$ifNull[0]).replace(/^\$/, ''));
      return val !== undefined && val !== null ? Number(val) : Number(obj.$ifNull[1] || 0);
    }
    if ('$add' in obj && Array.isArray(obj.$add)) {
      return obj.$add.reduce((sum: number, item: unknown) => sum + evalExprValue(doc, item), 0);
    }
    if ('$subtract' in obj && Array.isArray(obj.$subtract)) {
      return evalExprValue(doc, obj.$subtract[0]) - evalExprValue(doc, obj.$subtract[1]);
    }
  }
  return Number(expr || 0);
}

function matchFilter(doc: Record<string, unknown>, filter: Record<string, unknown> = {}): boolean {
  for (const [k, v] of Object.entries(filter)) {
    if (k === '$or' && Array.isArray(v)) {
      if (!v.some((sub) => matchFilter(doc, sub as Record<string, unknown>))) return false;
      continue;
    }
    if (k === '$expr' && v && typeof v === 'object') {
      const exprObj = v as Record<string, unknown>;
      if ('$lte' in exprObj && Array.isArray(exprObj.$lte)) {
        const left = evalExprValue(doc, exprObj.$lte[0]);
        const right = evalExprValue(doc, exprObj.$lte[1]);
        if (!(left <= right)) return false;
      }
      if ('$gte' in exprObj && Array.isArray(exprObj.$gte)) {
        const left = evalExprValue(doc, exprObj.$gte[0]);
        const right = evalExprValue(doc, exprObj.$gte[1]);
        if (!(left >= right)) return false;
      }
      continue;
    }

    const fieldVal = getByPath(doc, k);

    if (v === null) {
      if (fieldVal !== null && fieldVal !== undefined) return false;
      continue;
    }

    if (v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof mongoose.Types.ObjectId)) {
      const ops = v as Record<string, unknown>;
      if ('$in' in ops && Array.isArray(ops.$in)) {
        if (!ops.$in.map(String).includes(String(fieldVal))) return false;
        continue;
      }
      if ('$nin' in ops && Array.isArray(ops.$nin)) {
        if (ops.$nin.map(String).includes(String(fieldVal))) return false;
      }
      if ('$ne' in ops) {
        if (String(fieldVal) === String(ops.$ne)) return false;
      }
      if ('$exists' in ops) {
        const hasVal = fieldVal !== undefined && fieldVal !== null;
        if (Boolean(ops.$exists) !== hasVal) return false;
      }
      if ('$lt' in ops) {
        if (fieldVal === undefined || fieldVal === null) return false;
        const dv = fieldVal instanceof Date ? fieldVal.getTime() : Number(fieldVal);
        const lv = ops.$lt instanceof Date ? ops.$lt.getTime() : Number(ops.$lt);
        if (!(dv < lv)) return false;
      }
      if ('$lte' in ops) {
        if (fieldVal === undefined || fieldVal === null) return false;
        const dv = fieldVal instanceof Date ? fieldVal.getTime() : Number(fieldVal);
        const lv = ops.$lte instanceof Date ? ops.$lte.getTime() : Number(ops.$lte);
        if (!(dv <= lv)) return false;
      }
      if ('$gt' in ops) {
        if (fieldVal === undefined || fieldVal === null) return false;
        const dv = fieldVal instanceof Date ? fieldVal.getTime() : Number(fieldVal);
        const gv = ops.$gt instanceof Date ? ops.$gt.getTime() : Number(ops.$gt);
        if (!(dv > gv)) return false;
      }
      if ('$gte' in ops) {
        if (fieldVal === undefined || fieldVal === null) return false;
        const dv = fieldVal instanceof Date ? fieldVal.getTime() : Number(fieldVal);
        const gv = ops.$gte instanceof Date ? ops.$gte.getTime() : Number(ops.$gte);
        if (!(dv >= gv)) return false;
      }
      if ('$elemMatch' in ops && Array.isArray(fieldVal)) {
        const sub = ops.$elemMatch as Record<string, unknown>;
        if (!(fieldVal as Array<Record<string, unknown>>).some((entry) => matchFilter(entry, sub))) {
          return false;
        }
      }
      continue;
    }

    if (String(fieldVal) !== String(v)) return false;
  }
  return true;
}

function applyUpdate(doc: Record<string, unknown>, update: Record<string, unknown>) {
  if (update.$set && typeof update.$set === 'object') {
    for (const [k, val] of Object.entries(update.$set as Record<string, unknown>)) {
      setByPath(doc, k, val);
    }
  }
  if (update.$inc && typeof update.$inc === 'object') {
    for (const [k, delta] of Object.entries(update.$inc as Record<string, number>)) {
      const curr = Number(getByPath(doc, k) || 0);
      setByPath(doc, k, Math.round((curr + Number(delta)) * 100) / 100);
    }
  }
  if (update.$push && typeof update.$push === 'object') {
    for (const [k, item] of Object.entries(update.$push as Record<string, unknown>)) {
      const existing = getByPath(doc, k);
      const arr = Array.isArray(existing) ? existing : [];
      arr.push(item);
      setByPath(doc, k, arr);
    }
  }
  if (update.$addToSet && typeof update.$addToSet === 'object') {
    for (const [k, item] of Object.entries(update.$addToSet as Record<string, unknown>)) {
      const existing = getByPath(doc, k);
      const arr = Array.isArray(existing) ? existing : [];
      if (!arr.includes(item)) arr.push(item);
      setByPath(doc, k, arr);
    }
  }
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

const ADMIN_ID = oid();
const CUSTOMER_ID = oid();

const stores = {
  users: new Map<string, ReturnType<typeof makeDoc<Record<string, unknown>>>>(),
  products: new Map<string, ReturnType<typeof makeDoc<Record<string, unknown>>>>(),
  reservations: new Map<string, ReturnType<typeof makeDoc<Record<string, unknown>>>>(),
  orders: new Map<string, ReturnType<typeof makeDoc<Record<string, unknown>>>>(),
  transactions: new Map<string, ReturnType<typeof makeDoc<Record<string, unknown>>>>(),
  refunds: new Map<string, ReturnType<typeof makeDoc<Record<string, unknown>>>>(),
  movements: [] as Array<Record<string, unknown>>,
};

let server: ReturnType<express.Express['listen']>;
let baseUrl = '';
const origFetch = globalThis.fetch;
const origPayment = { ...env.payment };
const origReadyState = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState');

const originals = {
  userFindById: UserModel.findById,
  roleFindOne: RoleDefinitionModel.findOne,
  settingsFindOne: StoreSettingsModel.findOne,
  notifRecordCreate: NotificationRecordModel.create,
  adminNotifCreate: AdminNotificationModel.create,
  auditCreate: AuditLogModel.create,
  couponFindOneAndUpdate: CouponModel.findOneAndUpdate,
  couponRedemptionFindOneAndUpdate: CouponRedemptionModel.findOneAndUpdate,
  prodFindById: ProductModel.findById,
  prodFindOneAndUpdate: ProductModel.findOneAndUpdate,
  resFind: InventoryReservationModel.find,
  resFindOne: InventoryReservationModel.findOne,
  resFindOneAndUpdate: InventoryReservationModel.findOneAndUpdate,
  movCreate: InventoryMovementModel.create,
  movCount: InventoryMovementModel.countDocuments,
  orderFind: OrderModel.find,
  orderFindById: OrderModel.findById,
  orderFindOne: OrderModel.findOne,
  orderFindOneAndUpdate: OrderModel.findOneAndUpdate,
  txFind: PaymentTransactionModel.find,
  txFindOne: PaymentTransactionModel.findOne,
  txCreate: PaymentTransactionModel.create,
  txUpdateOne: PaymentTransactionModel.updateOne,
  txUpdateMany: PaymentTransactionModel.updateMany,
  txFindOneAndUpdate: PaymentTransactionModel.findOneAndUpdate,
  refundFind: RefundRecordModel.find,
  refundFindOne: RefundRecordModel.findOne,
  refundFindById: RefundRecordModel.findById,
  refundCreate: RefundRecordModel.create,
  refundUpdateOne: RefundRecordModel.updateOne,
  refundFindOneAndUpdate: RefundRecordModel.findOneAndUpdate,
};

let refundCreateShouldThrow = false;

before(async () => {
  Object.defineProperty(mongoose.connection, 'readyState', {
    configurable: true,
    get: () => 1,
  });

  stores.users.set(
    String(ADMIN_ID),
    makeDoc({
      _id: ADMIN_ID,
      name: 'Finance & Ops Lead',
      email: 'ops@novara.test',
      role: 'super_admin',
      isActive: true,
      tokenVersion: 1,
    })
  );
  stores.users.set(
    String(CUSTOMER_ID),
    makeDoc({
      _id: CUSTOMER_ID,
      name: 'Customer Buyer',
      email: 'buyer@novara.test',
      role: 'customer',
      isActive: true,
      tokenVersion: 1,
    })
  );

  (UserModel as unknown as Record<string, unknown>).findById = (id: unknown) =>
    thenable(stores.users.get(String(id)) || null);
  (RoleDefinitionModel as unknown as Record<string, unknown>).findOne = () => thenable(null);
  (StoreSettingsModel as unknown as Record<string, unknown>).findOne = () => thenable(null);
  (NotificationRecordModel as unknown as Record<string, unknown>).create = async (d: unknown) => d;
  (AdminNotificationModel as unknown as Record<string, unknown>).create = async (d: unknown) => d;
  (AuditLogModel as unknown as Record<string, unknown>).create = async (d: unknown) => d;
  (CouponModel as unknown as Record<string, unknown>).findOneAndUpdate = async () => null;
  (CouponRedemptionModel as unknown as Record<string, unknown>).findOneAndUpdate = async () => null;

  (ProductModel as unknown as Record<string, unknown>).findById = (id: unknown) =>
    thenable(stores.products.get(String(id)) || null);
  (ProductModel as unknown as Record<string, unknown>).findOneAndUpdate = async (
    filter: Record<string, unknown>,
    update: Record<string, unknown>
  ) => {
    for (const p of stores.products.values()) {
      if (filter._id && String(p._id) !== String(filter._id)) continue;
      if (filter.status && p.status !== filter.status) continue;
      const inc = (update.$inc || {}) as Record<string, number>;
      if (inc.reservedStock && inc.reservedStock > 0) {
        if (Number(p.stockOnHand || 0) - Number(p.reservedStock || 0) < inc.reservedStock && !p.allowBackorders) {
          return null;
        }
      }
      if (inc.reservedStock && inc.reservedStock < 0) {
        if (Number(p.reservedStock || 0) < Math.abs(inc.reservedStock)) {
          return null;
        }
      }
      applyUpdate(p, update);
      return p;
    }
    return null;
  };

  (InventoryReservationModel as unknown as Record<string, unknown>).find = (
    filter: Record<string, unknown> = {}
  ) => {
    const out = [...stores.reservations.values()].filter((r) => matchFilter(r, filter));
    return thenable(out);
  };
  (InventoryReservationModel as unknown as Record<string, unknown>).findOne = (
    filter: Record<string, unknown> = {}
  ) => {
    for (const r of stores.reservations.values()) {
      if (matchFilter(r, filter)) return thenable(r);
    }
    return thenable(null);
  };
  (InventoryReservationModel as unknown as Record<string, unknown>).findOneAndUpdate = async (
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    options?: { upsert?: boolean }
  ) => {
    for (const r of stores.reservations.values()) {
      if (matchFilter(r, filter)) {
        applyUpdate(r, update);
        return r;
      }
    }
    if (options?.upsert) {
      const created = makeDoc<Record<string, unknown>>({ _id: oid(), ...filter });
      applyUpdate(created, update);
      stores.reservations.set(String(created.reservationKey || created._id), created);
      return created;
    }
    return null;
  };

  (InventoryMovementModel as unknown as Record<string, unknown>).create = async (input: unknown) => {
    const arr = Array.isArray(input) ? input : [input];
    stores.movements.push(...(arr as Array<Record<string, unknown>>));
    return arr;
  };
  (InventoryMovementModel as unknown as Record<string, unknown>).countDocuments = async () => 0;

  (OrderModel as unknown as Record<string, unknown>).find = (filter: Record<string, unknown> = {}) => {
    const out = [...stores.orders.values()].filter((o) => matchFilter(o, filter));
    return thenable(out);
  };
  (OrderModel as unknown as Record<string, unknown>).findById = (id: unknown) =>
    thenable(stores.orders.get(String(id)) || null);
  (OrderModel as unknown as Record<string, unknown>).findOne = (filter: Record<string, unknown> = {}) => {
    for (const o of stores.orders.values()) {
      if (matchFilter(o, filter)) return thenable(o);
    }
    return thenable(null);
  };
  (OrderModel as unknown as Record<string, unknown>).findOneAndUpdate = async (
    filter: Record<string, unknown>,
    update: Record<string, unknown>
  ) => {
    for (const o of stores.orders.values()) {
      if (matchFilter(o, filter)) {
        applyUpdate(o, update);
        return o;
      }
    }
    return null;
  };

  (PaymentTransactionModel as unknown as Record<string, unknown>).find = (
    filter: Record<string, unknown> = {}
  ) => thenable([...stores.transactions.values()].filter((t) => matchFilter(t, filter)));
  (PaymentTransactionModel as unknown as Record<string, unknown>).findOne = (
    filter: Record<string, unknown> = {}
  ) => {
    const matches = [...stores.transactions.values()].filter((t) => matchFilter(t, filter));
    return thenable(matches[matches.length - 1] || null);
  };
  (PaymentTransactionModel as unknown as Record<string, unknown>).create = async (
    input: Record<string, unknown> | Array<Record<string, unknown>>
  ) => {
    const isArr = Array.isArray(input);
    const items = isArr ? input : [input];
    const docs = items.map((item) => {
      const doc = makeDoc({ _id: oid(), ...item });
      stores.transactions.set(String(doc._id), doc);
      return doc;
    });
    return isArr ? docs : docs[0];
  };
  (PaymentTransactionModel as unknown as Record<string, unknown>).updateOne = async (
    filter: Record<string, unknown>,
    update: Record<string, unknown>
  ) => {
    for (const tx of stores.transactions.values()) {
      if (matchFilter(tx, filter)) {
        applyUpdate(tx, update);
        return { matchedCount: 1, modifiedCount: 1 };
      }
    }
    return { matchedCount: 0, modifiedCount: 0 };
  };
  (PaymentTransactionModel as unknown as Record<string, unknown>).updateMany = async (
    filter: Record<string, unknown>,
    update: Record<string, unknown>
  ) => {
    let modifiedCount = 0;
    for (const tx of stores.transactions.values()) {
      if (matchFilter(tx, filter)) {
        applyUpdate(tx, update);
        modifiedCount += 1;
      }
    }
    return { matchedCount: modifiedCount, modifiedCount };
  };
  (PaymentTransactionModel as unknown as Record<string, unknown>).findOneAndUpdate = async (
    filter: Record<string, unknown>,
    update: Record<string, unknown>
  ) => {
    for (const tx of stores.transactions.values()) {
      if (matchFilter(tx, filter)) {
        applyUpdate(tx, update);
        return tx;
      }
    }
    return null;
  };

  (RefundRecordModel as unknown as Record<string, unknown>).find = (
    filter: Record<string, unknown> = {}
  ) => thenable([...stores.refunds.values()].filter((r) => matchFilter(r, filter)));
  (RefundRecordModel as unknown as Record<string, unknown>).findOne = (
    filter: Record<string, unknown> = {}
  ) => {
    for (const r of stores.refunds.values()) {
      if (matchFilter(r, filter)) return thenable(r);
    }
    return thenable(null);
  };
  (RefundRecordModel as unknown as Record<string, unknown>).findById = (id: unknown) =>
    thenable(stores.refunds.get(String(id)) || null);
  (RefundRecordModel as unknown as Record<string, unknown>).create = async (
    input: Record<string, unknown> | Array<Record<string, unknown>>
  ) => {
    if (refundCreateShouldThrow) {
      throw new Error('Simulated crash writing RefundRecordModel');
    }
    const isArr = Array.isArray(input);
    const items = isArr ? input : [input];
    const docs = items.map((item) => {
      const doc = makeDoc({ _id: oid(), ...item });
      stores.refunds.set(String(doc._id), doc);
      return doc;
    });
    return isArr ? docs : docs[0];
  };
  (RefundRecordModel as unknown as Record<string, unknown>).updateOne = async (
    filter: Record<string, unknown>,
    update: Record<string, unknown>
  ) => {
    for (const r of stores.refunds.values()) {
      if (matchFilter(r, filter)) {
        applyUpdate(r, update);
        return { matchedCount: 1, modifiedCount: 1 };
      }
    }
    return { matchedCount: 0, modifiedCount: 0 };
  };
  (RefundRecordModel as unknown as Record<string, unknown>).findOneAndUpdate = async (
    filter: Record<string, unknown>,
    update: Record<string, unknown>
  ) => {
    for (const r of stores.refunds.values()) {
      if (matchFilter(r, filter)) {
        applyUpdate(r, update);
        return r;
      }
    }
    return null;
  };

  const app = express();
  app.use(express.json());
  app.use('/api/orders', ordersRoutes);
  app.use('/api/payments', paymentsRoutes);
  app.use(errorHandler);

  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const addr = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

beforeEach(() => {
  stores.products.clear();
  stores.reservations.clear();
  stores.orders.clear();
  stores.transactions.clear();
  stores.refunds.clear();
  stores.movements.length = 0;
  refundCreateShouldThrow = false;
  Object.assign(env.payment, origPayment);
  globalThis.fetch = origFetch;
  Object.defineProperty(mongoose.connection, 'readyState', {
    configurable: true,
    get: () => 1,
  });
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  globalThis.fetch = origFetch;
  Object.assign(env.payment, origPayment);
  Object.assign(UserModel, { findById: originals.userFindById });
  Object.assign(RoleDefinitionModel, { findOne: originals.roleFindOne });
  Object.assign(StoreSettingsModel, { findOne: originals.settingsFindOne });
  Object.assign(NotificationRecordModel, { create: originals.notifRecordCreate });
  Object.assign(AdminNotificationModel, { create: originals.adminNotifCreate });
  Object.assign(AuditLogModel, { create: originals.auditCreate });
  Object.assign(CouponModel, { findOneAndUpdate: originals.couponFindOneAndUpdate });
  Object.assign(CouponRedemptionModel, { findOneAndUpdate: originals.couponRedemptionFindOneAndUpdate });
  Object.assign(ProductModel, {
    findById: originals.prodFindById,
    findOneAndUpdate: originals.prodFindOneAndUpdate,
  });
  Object.assign(InventoryReservationModel, {
    find: originals.resFind,
    findOne: originals.resFindOne,
    findOneAndUpdate: originals.resFindOneAndUpdate,
  });
  Object.assign(InventoryMovementModel, {
    create: originals.movCreate,
    countDocuments: originals.movCount,
  });
  Object.assign(OrderModel, {
    find: originals.orderFind,
    findById: originals.orderFindById,
    findOne: originals.orderFindOne,
    findOneAndUpdate: originals.orderFindOneAndUpdate,
  });
  Object.assign(PaymentTransactionModel, {
    find: originals.txFind,
    findOne: originals.txFindOne,
    create: originals.txCreate,
    updateOne: originals.txUpdateOne,
    updateMany: originals.txUpdateMany,
    findOneAndUpdate: originals.txFindOneAndUpdate,
  });
  Object.assign(RefundRecordModel, {
    find: originals.refundFind,
    findOne: originals.refundFindOne,
    findById: originals.refundFindById,
    create: originals.refundCreate,
    updateOne: originals.refundUpdateOne,
    findOneAndUpdate: originals.refundFindOneAndUpdate,
  });
  if (origReadyState) {
    Object.defineProperty(mongoose.connection, 'readyState', origReadyState);
  }
});

test('4.1 / 4.2 / 4.8 / 4.11: runtime tsx dependency, lockfile, removed AI Studio public assets, and .env.example hygiene', () => {
  const root = process.cwd();
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  assert.ok(pkg.dependencies?.tsx, 'tsx must be installed as a production dependency');
  assert.equal(pkg.devDependencies?.tsx, undefined, 'tsx should not remain only in devDependencies');
  assert.equal(fs.existsSync(path.join(root, 'package-lock.json')), true, 'package-lock.json must exist');
  assert.equal(
    fs.existsSync(path.join(root, 'public/assets/aistudio')),
    false,
    'public/assets/aistudio must not exist or be bundled into production dist'
  );
  assert.equal(fs.existsSync(path.join(root, '.env.example')), true, '.env.example must exist');
  const envExample = fs.readFileSync(path.join(root, '.env.example'), 'utf8');
  assert.ok(envExample.includes('SSLCOMMERZ_IS_LIVE=false'));
  assert.ok(envExample.includes('MONGODB_URI='));
});

test('4.3: Delivering COD order keeps paymentStatus unpaid; cod-collect enforces amount bounds, partial installments, refund cap, and CAS concurrency', async () => {
  const adminToken = signAuthToken(String(ADMIN_ID), 'super_admin', 1, 3600);
  const orderId = oid();
  const txId = oid();
  const orderNumber = 'NVR-COD-100';

  stores.orders.set(
    String(orderId),
    makeDoc({
      _id: orderId,
      orderNumber,
      userId: CUSTOMER_ID,
      customerName: 'COD Buyer',
      customerEmail: 'buyer@novara.test',
      customerPhone: '01712345678',
      paymentMethod: 'cod',
      paymentChannel: 'cod',
      orderStatus: 'shipped',
      paymentStatus: 'unpaid',
      fulfillmentStatus: 'shipped',
      totalAmount: 1500,
      refundedAmount: 0,
      pendingRefundAmount: 0,
      items: [],
      statusHistory: [],
    })
  );
  stores.transactions.set(
    String(txId),
    makeDoc({
      _id: txId,
      orderId,
      orderNumber,
      userId: CUSTOMER_ID,
      provider: 'cod',
      transactionRef: 'COD-REF-100',
      amount: 1500,
      status: 'pending',
    })
  );

  // Transitioning COD order to delivered must NOT auto-mark paymentStatus = 'paid'
  const deliverRes = await fetch(`${baseUrl}/api/orders/admin/${orderId}/transition`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ nextStatus: 'delivered', note: 'Parcel handed over' }),
  });
  assert.equal(deliverRes.status, 200);
  const orderAfterDeliver = stores.orders.get(String(orderId))!;
  assert.equal(orderAfterDeliver.orderStatus, 'delivered');
  assert.equal(orderAfterDeliver.paymentStatus, 'unpaid');
  assert.equal(stores.transactions.get(String(txId))!.status, 'pending');

  // Zero / negative / over-collection rejected
  const zeroRes = await fetch(`${baseUrl}/api/orders/admin/${orderId}/cod-collect`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ collectedAmount: 0 }),
  });
  assert.equal(zeroRes.status, 400);

  const overRes = await fetch(`${baseUrl}/api/orders/admin/${orderId}/cod-collect`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ collectedAmount: 2000 }),
  });
  assert.equal(overRes.status, 400);

  // Partial installment sets partially_paid and leaves tx pending
  const partialRes = await fetch(`${baseUrl}/api/orders/admin/${orderId}/cod-collect`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ collectedAmount: 600, note: 'First cash installment' }),
  });
  assert.equal(partialRes.status, 200);
  const partialOrder = stores.orders.get(String(orderId))!;
  assert.equal(partialOrder.paymentStatus, 'partially_paid');
  assert.equal((partialOrder.codCollection as { collectedAmount: number }).collectedAmount, 600);
  assert.equal((partialOrder.codCollection as { outstandingAmount: number }).outstandingAmount, 900);
  assert.equal(stores.transactions.get(String(txId))!.status, 'pending');
  assert.equal(
    getOrderMaxRefundableAmount(
      partialOrder as unknown as Parameters<typeof getOrderMaxRefundableAmount>[0]
    ),
    600
  );

  // Cannot refund more than collected COD amount
  const excessiveRefund = await fetch(`${baseUrl}/api/payments/admin/refunds`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({
      orderId: String(orderId),
      amount: 700,
      method: 'Manual Bank/MFS',
      reason: 'Exceeds partial collection',
    }),
  });
  assert.equal(excessiveRefund.status, 400);

  // Remaining installment completes payment and marks tx verified
  const finalRes = await fetch(`${baseUrl}/api/orders/admin/${orderId}/cod-collect`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ collectedAmount: 900, note: 'Final cash balance' }),
  });
  assert.equal(finalRes.status, 200);
  const paidOrder = stores.orders.get(String(orderId))!;
  assert.equal(paidOrder.paymentStatus, 'paid');
  assert.equal((paidOrder.codCollection as { collectedAmount: number }).collectedAmount, 1500);
  assert.equal((paidOrder.codCollection as { outstandingAmount: number }).outstandingAmount, 0);
  assert.equal((paidOrder.codCollection as { collections: unknown[] }).collections.length, 2);
  assert.equal(stores.transactions.get(String(txId))!.status, 'verified');

  // Second collection when already paid fails 409
  const dupRes = await fetch(`${baseUrl}/api/orders/admin/${orderId}/cod-collect`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ collectedAmount: 100 }),
  });
  assert.equal(dupRes.status, 409);

  // Concurrent full collections cannot collect twice
  const order2Id = oid();
  stores.orders.set(
    String(order2Id),
    makeDoc({
      _id: order2Id,
      orderNumber: 'NVR-COD-200',
      userId: CUSTOMER_ID,
      paymentMethod: 'cod',
      orderStatus: 'delivered',
      paymentStatus: 'unpaid',
      fulfillmentStatus: 'delivered',
      totalAmount: 500,
      refundedAmount: 0,
      pendingRefundAmount: 0,
      items: [],
      statusHistory: [],
    })
  );
  const [raceA, raceB] = await Promise.all([
    fetch(`${baseUrl}/api/orders/admin/${order2Id}/cod-collect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ collectedAmount: 500 }),
    }),
    fetch(`${baseUrl}/api/orders/admin/${order2Id}/cod-collect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ collectedAmount: 500 }),
    }),
  ]);
  const raceStatuses = [raceA.status, raceB.status].sort();
  assert.deepEqual(raceStatuses, [200, 409]);
});

test('4.4: Payment retry enforces order lock against concurrent retries, surfaces 503 on transient precheck error, and cleans lock on failure', async () => {
  env.payment.sandbox = true;
  env.payment.isGatewayConfigured = true;
  env.payment.sandboxStoreId = 'novara_sandbox';
  env.payment.sandboxStorePassword = 'sandbox_password';
  env.payment.storeId = 'novara_sandbox';
  env.payment.storePassword = 'sandbox_password';

  const customerToken = signAuthToken(String(CUSTOMER_ID), 'customer', 1, 3600);
  const orderId = oid();
  const txId = oid();
  const orderNumber = 'NVR-RETRY-CONC';

  stores.orders.set(
    String(orderId),
    makeDoc({
      _id: orderId,
      orderNumber,
      userId: CUSTOMER_ID,
      customerName: 'Retry Buyer',
      customerEmail: 'buyer@novara.test',
      customerPhone: '01712345678',
      shippingAddress: {
        recipientName: 'Retry Buyer',
        phone: '01712345678',
        divisionCode: '30',
        divisionName: 'Dhaka',
        districtCode: '26',
        districtName: 'Dhaka',
        upazilaCode: '492',
        upazilaName: 'Dhanmondi',
        areaCode: '4654',
        areaName: 'Dhanmondi',
        zone: 'dhaka_metro',
        houseAddress: 'House 12',
      },
      deliveryMethod: 'standard',
      paymentMethod: 'sslcommerz',
      paymentChannel: 'card',
      orderStatus: 'pending',
      paymentStatus: 'pending',
      fulfillmentStatus: 'unfulfilled',
      totalAmount: 2500,
      transactionRef: 'NVX-RETRY-1',
      items: [],
      statusHistory: [],
    })
  );
  stores.transactions.set(
    String(txId),
    makeDoc({
      _id: txId,
      orderId,
      orderNumber,
      userId: CUSTOMER_ID,
      provider: 'sslcommerz',
      transactionRef: 'NVX-RETRY-1',
      amount: 2500,
      status: 'initiated',
      createdAt: new Date(),
    })
  );

  // Slow gateway precheck & session creation to overlap two concurrent retry requests
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith(baseUrl)) return origFetch(input, init);
    if (url.includes('merchantTransIDvalidationAPI.php')) {
      await new Promise((r) => setTimeout(r, 40));
      return new Response(JSON.stringify({ APIConnect: 'DONE', element: [] }), { status: 200 });
    }
    if (url.includes('gwprocess')) {
      await new Promise((r) => setTimeout(r, 60));
      return new Response(
        JSON.stringify({
          status: 'SUCCESS',
          sessionkey: 'SESS-RETRY-NEW',
          GatewayPageURL: 'https://sandbox.sslcommerz.com/gw/sess-retry-new',
        }),
        { status: 200 }
      );
    }
    throw new Error(`Unexpected external fetch: ${url}`);
  }) as typeof fetch;

  const [res1, res2] = await Promise.all([
    fetch(`${baseUrl}/api/orders/my/${orderNumber}/retry-payment`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${customerToken}` },
    }),
    fetch(`${baseUrl}/api/orders/my/${orderNumber}/retry-payment`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${customerToken}` },
    }),
  ]);
  const statuses = [res1.status, res2.status].sort();
  assert.deepEqual(statuses, [200, 409]);

  // Verify lock was released after completion
  assert.equal(stores.orders.get(String(orderId))!.paymentRetryLockToken, null);

  // Next retry where SSLCommerz precheck experiences network timeout -> must abort safely with 503 and release lock
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith(baseUrl)) return origFetch(input, init);
    throw new Error('ECONNRESET');
  }) as typeof fetch;

  const transientRes = await fetch(`${baseUrl}/api/orders/my/${orderNumber}/retry-payment`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${customerToken}` },
  });
  assert.equal(transientRes.status, 503);
  assert.equal(stores.orders.get(String(orderId))!.paymentRetryLockToken, null);
});

test('4.5: Orphan crash recovery sweep releases stuck reservations for cancelled/failed orders idempotently and queues missing cancellation refunds', async () => {
  const prodId = oid();
  stores.products.set(
    String(prodId),
    makeDoc({
      _id: prodId,
      sku: 'ORPHAN-SKU',
      name: 'Orphan Widget',
      stockOnHand: 10,
      reservedStock: 2,
      variants: [],
      status: 'published',
    })
  );

  const cancelledOrderId = oid();
  stores.orders.set(
    String(cancelledOrderId),
    makeDoc({
      _id: cancelledOrderId,
      orderNumber: 'NVR-CRASH-CANCELLED',
      userId: CUSTOMER_ID,
      customerEmail: 'buyer@novara.test',
      paymentMethod: 'sslcommerz',
      orderStatus: 'cancelled',
      paymentStatus: 'paid',
      totalAmount: 1800,
      refundedAmount: 0,
      pendingRefundAmount: 0,
      cancellationReason: 'Cancelled prior to crash',
      items: [{ productId: prodId, variantId: null, sku: 'ORPHAN-SKU', quantity: 2 }],
    })
  );

  // Stuck active reservation referencing already-cancelled order
  const resKey = `${String(cancelledOrderId)}:${String(prodId)}:base`;
  stores.reservations.set(
    resKey,
    makeDoc({
      _id: oid(),
      reservationKey: resKey,
      orderId: cancelledOrderId,
      productId: prodId,
      variantId: null,
      sku: 'ORPHAN-SKU',
      quantity: 2,
      status: 'reserved',
      createdAt: new Date(Date.now() - 20 * 60_000),
    })
  );

  const firstSweep = await reconcileOrphanedOrdersAndInventory();
  assert.equal(firstSweep.releasedReservations, 1);
  assert.equal(firstSweep.queuedRefunds, 1);
  assert.equal(stores.products.get(String(prodId))!.reservedStock, 0);
  assert.equal(stores.reservations.get(resKey)!.status, 'released');
  assert.equal(stores.refunds.size, 1);

  // Second run must be strictly idempotent
  const secondSweep = await reconcileOrphanedOrdersAndInventory();
  assert.equal(secondSweep.releasedReservations, 0);
  assert.equal(secondSweep.queuedRefunds, 0);
  assert.equal(stores.products.get(String(prodId))!.reservedStock, 0);
});

test('4.6 & 4.9: Database connection recovers with bounded backoff, coalesces concurrent connects, fires ready callbacks, and sanitizes public health/503 responses', async () => {
  const origConnect = mongoose.connect;
  const origDisconnect = mongoose.disconnect;
  const origMongoUri = env.mongodbUri;
  let mockReadyState = 0;
  let connectAttempts = 0;

  try {
    env.mongodbUri = 'mongodb+srv://user:secret-password@cluster0.example.mongodb.net/novara';
    configureDatabaseConnectionForTest({
      resetState: true,
      baseRetryDelayMs: 15,
      maxRetryDelayMs: 60,
      autoReconnect: true,
    });
    Object.defineProperty(mongoose.connection, 'readyState', {
      configurable: true,
      get: () => mockReadyState,
    });

    let readyCallbackCount = 0;
    registerDatabaseReadyCallback(() => {
      readyCallbackCount += 1;
    });

    (mongoose as unknown as Record<string, unknown>).connect = async () => {
      connectAttempts += 1;
      await new Promise((r) => setTimeout(r, 10));
      if (connectAttempts < 3) {
        throw new Error('ReplicaSetNoPrimary: secret-host.internal unreachable');
      }
      mockReadyState = 1;
      return mongoose;
    };
    (mongoose as unknown as Record<string, unknown>).disconnect = async () => {
      mockReadyState = 0;
    };

    // Concurrent calls coalesce into single attempt
    const [ok1, ok2] = await Promise.all([connectDatabase(), connectDatabase()]);
    assert.equal(ok1, false);
    assert.equal(ok2, false);
    assert.equal(connectAttempts, 1);

    // Public health status never leaks internal error string, hostname, or transaction internals
    const degradedPublic = getPublicDatabaseStatus();
    assert.deepEqual(degradedPublic, {
      connected: false,
      configured: true,
      state: 'disconnected',
    });

    // RequireDatabase 503 response must sanitize raw connection error & URI
    let capturedStatus = 200;
    let capturedBody: Record<string, unknown> = {};
    await requireDatabase(
      {} as express.Request,
      {
        status(code: number) {
          capturedStatus = code;
          return this;
        },
        json(payload: Record<string, unknown>) {
          capturedBody = payload;
          return this;
        },
      } as unknown as express.Response,
      () => {}
    );
    assert.equal(capturedStatus, 503);
    assert.equal(String(capturedBody.message).includes('secret-host'), false);
    assert.equal(String(capturedBody.message).includes('ReplicaSetNoPrimary'), false);

    // Wait for exponential backoff retries to connect automatically on attempt 3
    for (let i = 0; i < 20 && mockReadyState !== 1; i++) {
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.equal(mockReadyState, 1);
    assert.equal(connectAttempts, 3);
    assert.ok(readyCallbackCount >= 1);

    await disconnectDatabase();
    assert.equal(mockReadyState, 0);
  } finally {
    await disconnectDatabase().catch(() => {});
    configureDatabaseConnectionForTest({
      resetState: true,
      baseRetryDelayMs: 2000,
      maxRetryDelayMs: 30000,
      autoReconnect: true,
    });
    env.mongodbUri = origMongoUri;
    (mongoose as unknown as Record<string, unknown>).connect = origConnect;
    (mongoose as unknown as Record<string, unknown>).disconnect = origDisconnect;
  }
});

test('4.7: Refund reservation rolls back pendingRefundAmount if RefundRecordModel.create fails, and reconciliation sweep heals orphaned reservations', async () => {
  const adminToken = signAuthToken(String(ADMIN_ID), 'super_admin', 1, 3600);
  const orderId = oid();
  stores.orders.set(
    String(orderId),
    makeDoc({
      _id: orderId,
      orderNumber: 'NVR-REF-RB',
      userId: CUSTOMER_ID,
      customerEmail: 'buyer@novara.test',
      paymentMethod: 'cod',
      orderStatus: 'delivered',
      paymentStatus: 'paid',
      totalAmount: 1200,
      refundedAmount: 0,
      pendingRefundAmount: 0,
      items: [],
      statusHistory: [],
    })
  );

  refundCreateShouldThrow = true;
  const errRes = await fetch(`${baseUrl}/api/payments/admin/refunds`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({
      orderId: String(orderId),
      amount: 400,
      method: 'Manual Bank/MFS',
      reason: 'Rollback check',
    }),
  });
  assert.equal(errRes.status, 500);
  assert.equal(stores.orders.get(String(orderId))!.pendingRefundAmount, 0);

  // Also test sweep healing if a process crash ever left pendingRefundAmount > 0 with zero active refunds
  const leakedOrder = stores.orders.get(String(orderId))!;
  leakedOrder.pendingRefundAmount = 400;
  leakedOrder.paymentStatus = 'refund_pending';
  leakedOrder.orderStatus = 'refund_pending';

  const sweepStats = await reconcilePendingGatewayRefunds();
  assert.ok(sweepStats.updated >= 1);
  assert.equal(leakedOrder.pendingRefundAmount, 0);
  assert.equal(leakedOrder.paymentStatus, 'paid');
});

test('4.10: IPN timing-safe secret comparison safely rejects multi-byte UTF-8 headers without throwing RangeError and deduplicates repeated IPNs', async () => {
  const secret = '1234567890abcdef';
  // Multi-byte emoji/UTF-8 string whose .length === 16 chars while UTF-8 byteLength > 16
  const multibyteHeader = 'é'.repeat(8) + '12345678';
  assert.equal(multibyteHeader.length, secret.length);
  assert.notEqual(Buffer.byteLength(multibyteHeader, 'utf8'), Buffer.byteLength(secret, 'utf8'));

  assert.doesNotThrow(() => {
    const ok = isAuthorizedSslCommerzIpn(
      { tran_id: 'NVX-1', status: 'VALID' },
      { 'x-webhook-secret': multibyteHeader },
      { webhookSecret: secret, isGatewayConfigured: false, storeId: '', storePassword: '' }
    );
    assert.equal(ok, false);
  });

  assert.doesNotThrow(() => {
    const okSign = verifySslCommerzIpnSignature(
      {
        verify_sign: 'é'.repeat(16) + '0'.repeat(16),
        verify_key: 'amount,tran_id',
        amount: '100.00',
        tran_id: 'NVX-1',
      },
      'store-pass'
    );
    assert.equal(okSign, false);
  });

  // HTTP IPN endpoint with multibyte invalid header returns 403, not 500
  env.payment.webhookSecret = secret;
  env.payment.isGatewayConfigured = false;
  const ipnRejectRes = await fetch(`${baseUrl}/api/payments/sslcommerz/ipn`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-webhook-secret': multibyteHeader,
    },
    body: JSON.stringify({ tran_id: 'NVX-TEST', val_id: 'VAL-1', status: 'VALID' }),
  });
  assert.equal(ipnRejectRes.status, 403);

  // Authorized duplicate IPN calls are idempotent
  const orderId = oid();
  const txId = oid();
  stores.orders.set(
    String(orderId),
    makeDoc({
      _id: orderId,
      orderNumber: 'NVR-IPN-IDEM',
      userId: CUSTOMER_ID,
      customerEmail: 'buyer@novara.test',
      paymentMethod: 'sslcommerz',
      orderStatus: 'confirmed',
      paymentStatus: 'paid',
      fulfillmentStatus: 'unfulfilled',
      transactionRef: 'NVX-IPN-1',
      totalAmount: 1000,
      items: [],
      statusHistory: [],
    })
  );
  stores.transactions.set(
    String(txId),
    makeDoc({
      _id: txId,
      orderId,
      orderNumber: 'NVR-IPN-IDEM',
      userId: CUSTOMER_ID,
      provider: 'sslcommerz',
      transactionRef: 'NVX-IPN-1',
      amount: 1000,
      status: 'verified',
      processedIpnKeys: [`VALID:NVX-IPN-1:VAL-IPN-1:1000`],
    })
  );

  const dupIpnRes = await fetch(`${baseUrl}/api/payments/sslcommerz/ipn`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-webhook-secret': secret,
    },
    body: JSON.stringify({ tran_id: 'NVX-IPN-1', val_id: 'VAL-IPN-1', amount: '1000', status: 'VALID' }),
  });
  assert.equal(dupIpnRes.status, 200);
  const dupJson = (await dupIpnRes.json()) as { verified: boolean; alreadyProcessed: boolean };
  assert.equal(dupJson.verified, true);
  assert.equal(dupJson.alreadyProcessed, true);
});

test('4.13: SEO route resolver returns HTTP 404 + noindex for unknown routes and missing entities, avoiding Soft 404 indexing', async () => {
  const unknownStorefront = await resolveRouteSeoMetadata('/nonexistent-store-page', 'https://novara.test');
  assert.equal(unknownStorefront.statusCode, 404);
  assert.equal(unknownStorefront.noindex, true);

  const unknownAdmin = await resolveRouteSeoMetadata('/admin/unknown-panel', 'https://novara.test');
  assert.equal(unknownAdmin.statusCode, 404);
  assert.equal(unknownAdmin.noindex, true);

  const missingProduct = await resolveRouteSeoMetadata('/product/missing-sku-999', 'https://novara.test', {
    findProductBySlug: async () => null,
  });
  assert.equal(missingProduct.statusCode, 404);
  assert.equal(missingProduct.noindex, true);

  const missingBlog = await resolveRouteSeoMetadata('/blog/missing-post', 'https://novara.test', {
    findBlogBySlug: async () => null,
  });
  assert.equal(missingBlog.statusCode, 404);
  assert.equal(missingBlog.noindex, true);

  const validShop = await resolveRouteSeoMetadata('/shop', 'https://novara.test');
  assert.equal(validShop.statusCode, 200);
  assert.equal(validShop.noindex, false);

  const validAdmin = await resolveRouteSeoMetadata('/admin/orders', 'https://novara.test');
  assert.equal(validAdmin.statusCode, 200);
  assert.equal(validAdmin.noindex, true);
});

test('4.14: Referrer-Policy permits YouTube embeds, PromoPopup defaults to 20s, and Homepage places Reviews before Bottom Visual Promo', async () => {
  const root = process.cwd();
  const serverSource = fs.readFileSync(path.join(root, 'server.ts'), 'utf8');
  assert.ok(
    serverSource.includes("policy: 'strict-origin-when-cross-origin'"),
    'server.ts must configure Helmet referrerPolicy to strict-origin-when-cross-origin to prevent YouTube Error 153'
  );

  const marketingModel = fs.readFileSync(
    path.join(root, 'server/src/modules/marketing/marketing.model.ts'),
    'utf8'
  );
  assert.match(
    marketingModel,
    /delaySeconds:\s*\{\s*type:\s*Number,\s*default:\s*20\b/,
    'PromoPopupSchema delaySeconds must default to 20 seconds'
  );

  const homePageSource = fs.readFileSync(path.join(root, 'src/pages/HomePage.tsx'), 'utf8');
  const reviewsMarker = homePageSource.indexOf('happy-clients-heading');
  const bottomBannerMarker = homePageSource.indexOf('aria-label="Bottom promotional banner"');
  assert.ok(reviewsMarker > -1 && bottomBannerMarker > -1, 'Homepage reviews and bottom banner sections must exist');
  assert.ok(
    reviewsMarker < bottomBannerMarker,
    'Homepage customer reviews must render before the final bottom promotional image section immediately above the footer'
  );
});
