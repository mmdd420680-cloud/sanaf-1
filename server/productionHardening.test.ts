import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import test, { after, before } from 'node:test';
import cookieParser from 'cookie-parser';
import express from 'express';
import mongoose from 'mongoose';
import { selectUniqueCartLineCount } from '../shared/cartHelpers.ts';
import { hasEffectivePermission, resolveRolePermissions } from '../shared/rbac.ts';
import { isPlaceholderMongoUri, resolveConfiguredMongoUri } from '../server/src/config/env.ts';
import {
  AUTH_COOKIE_NAME,
  CSRF_COOKIE_NAME,
  issueCsrfCookie,
  requireAuth,
  requirePermission,
  signAuthToken,
} from '../server/src/middleware/auth.middleware.ts';
import { errorHandler } from '../server/src/middleware/error.middleware.ts';
import {
  addItemToCart,
  buildHydratedCart,
  mergeGuestItemsIntoCart,
} from '../server/src/modules/cart/cart.service.ts';
import { CartModel } from '../server/src/modules/cart/cart.model.ts';
import {
  BrandModel,
  CategoryModel,
  ProductModel,
} from '../server/src/modules/catalog/catalog.model.ts';
import catalogRoutes from '../server/src/modules/catalog/catalog.routes.ts';
import { StoreSettingsModel } from '../server/src/modules/cms/cms.model.ts';
import { CouponModel, DiscountRuleModel } from '../server/src/modules/marketing/marketing.model.ts';
import { OrderModel, PaymentTransactionModel } from '../server/src/modules/orders/order.model.ts';
import ordersRoutes from '../server/src/modules/orders/orders.routes.ts';
import paymentsRoutes from '../server/src/modules/payments/payments.routes.ts';
import {
  AuditLogModel,
  NewsletterSubscriptionModel,
} from '../server/src/modules/support/support.model.ts';
import supportRoutes from '../server/src/modules/support/support.routes.ts';
import { RoleDefinitionModel, UserModel } from '../server/src/modules/users/user.model.ts';
import {
  buildRobotsTxt,
  buildSitemapXml,
  injectRouteSeoIntoHtml,
  resolveRouteSeoMetadata,
} from '../server/src/services/seo.service.ts';
import {
  extractCanonicalRequestPath,
  resolveHttpRequestLogLevel,
} from '../server/src/services/logger.service.ts';

function oid(hex?: string): mongoose.Types.ObjectId {
  return hex ? new mongoose.Types.ObjectId(hex) : new mongoose.Types.ObjectId();
}

function makeDoc<T extends Record<string, unknown>>(seed: T) {
  const doc: Record<string, unknown> = {
    ...seed,
    async save() {
      return this;
    },
  };
  return doc as T & { save: () => Promise<unknown> };
}

function thenable<T>(value: T) {
  const q = Promise.resolve(value) as Promise<T> & {
    lean: () => Promise<T>;
    select: () => typeof q;
    sort: () => typeof q;
    skip: () => typeof q;
    limit: () => typeof q;
    populate: () => typeof q;
  };
  q.lean = async () => value;
  q.select = () => q;
  q.sort = () => q;
  q.skip = () => q;
  q.limit = () => q;
  q.populate = () => q;
  return q;
}

const ANALYST_ID = oid('507f1f77bcf86cd799439101');
const FINANCE_ID = oid('507f1f77bcf86cd799439102');
const ADMIN_ID = oid('507f1f77bcf86cd799439103');
const CUSTOMER_ID = oid('507f1f77bcf86cd799439104');

let server: ReturnType<express.Express['listen']>;
let baseUrl = '';
const originalReadyStateDescriptor = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState');

const stores = {
  users: new Map<string, ReturnType<typeof makeDoc<Record<string, unknown>>>>(),
  products: new Map<string, ReturnType<typeof makeDoc<Record<string, unknown>>>>(),
  categories: new Map<string, ReturnType<typeof makeDoc<Record<string, unknown>>>>(),
  orders: new Map<string, ReturnType<typeof makeDoc<Record<string, unknown>>>>(),
  transactions: new Map<string, ReturnType<typeof makeDoc<Record<string, unknown>>>>(),
  carts: new Map<string, ReturnType<typeof makeDoc<Record<string, unknown>>>>(),
  subscriptions: new Map<string, ReturnType<typeof makeDoc<Record<string, unknown>>>>(),
};

const originals = {
  userFindById: UserModel.findById,
  roleFindOne: RoleDefinitionModel.findOne,
  settingsFindOne: StoreSettingsModel.findOne,
  productFind: ProductModel.find,
  productFindOne: ProductModel.findOne,
  productFindById: ProductModel.findById,
  categoryFindById: CategoryModel.findById,
  brandFindById: BrandModel.findById,
  orderFindOne: OrderModel.findOne,
  orderExists: OrderModel.exists,
  txFindById: PaymentTransactionModel.findById,
  cartFindOne: CartModel.findOne,
  cartCreate: CartModel.create,
  subFindOne: NewsletterSubscriptionModel.findOne,
  subCreate: NewsletterSubscriptionModel.create,
  discountFind: DiscountRuleModel.find,
  couponFindOne: CouponModel.findOne,
  auditCreate: AuditLogModel.create,
};

before(async () => {
  Object.defineProperty(mongoose.connection, 'readyState', {
    configurable: true,
    get: () => 1,
  });

  stores.users.set(
    String(ANALYST_ID),
    makeDoc({
      _id: ANALYST_ID,
      name: 'Analyst User',
      email: 'analyst@novara.test',
      role: 'read_only_analyst',
      isActive: true,
      tokenVersion: 1,
    })
  );
  stores.users.set(
    String(FINANCE_ID),
    makeDoc({
      _id: FINANCE_ID,
      name: 'Finance Officer',
      email: 'finance@novara.test',
      role: 'finance_accounts',
      isActive: true,
      tokenVersion: 1,
    })
  );
  stores.users.set(
    String(ADMIN_ID),
    makeDoc({
      _id: ADMIN_ID,
      name: 'Super Admin',
      email: 'super@novara.test',
      role: 'super_admin',
      isActive: true,
      tokenVersion: 1,
    })
  );
  stores.users.set(
    String(CUSTOMER_ID),
    makeDoc({
      _id: CUSTOMER_ID,
      name: 'Customer',
      email: 'customer@novara.test',
      role: 'customer',
      isActive: true,
      tokenVersion: 1,
    })
  );

  (UserModel as unknown as Record<string, unknown>).findById = (id: unknown) =>
    thenable(stores.users.get(String(id)) || null);

  (RoleDefinitionModel as unknown as Record<string, unknown>).findOne = () => thenable(null);
  (StoreSettingsModel as unknown as Record<string, unknown>).findOne = () => thenable(null);
  (DiscountRuleModel as unknown as Record<string, unknown>).find = () => thenable([]);
  (CouponModel as unknown as Record<string, unknown>).findOne = () => thenable(null);
  (AuditLogModel as unknown as Record<string, unknown>).create = async (d: unknown) => d;

  (ProductModel as unknown as Record<string, unknown>).find = (filter: Record<string, unknown> = {}) => {
    const inClause = (filter._id as { $in?: unknown[] } | undefined)?.$in;
    const all = Array.from(stores.products.values()).filter((p) => {
      if (Array.isArray(inClause)) {
        return inClause.map(String).includes(String(p._id));
      }
      return true;
    });
    return thenable(all);
  };
  (ProductModel as unknown as Record<string, unknown>).findOne = (filter: Record<string, unknown> = {}) => {
    for (const p of stores.products.values()) {
      if (filter._id && String(p._id) !== String(filter._id)) continue;
      if (filter.status && p.status !== filter.status) continue;
      return thenable(p);
    }
    return thenable(null);
  };
  (ProductModel as unknown as Record<string, unknown>).findById = (id: unknown) =>
    thenable(stores.products.get(String(id)) || null);
  (CategoryModel as unknown as Record<string, unknown>).findById = (id: unknown) =>
    thenable(stores.categories.get(String(id)) || null);
  (BrandModel as unknown as Record<string, unknown>).findById = () => thenable(null);

  (OrderModel as unknown as Record<string, unknown>).findOne = (filter: Record<string, unknown>) => {
    for (const o of stores.orders.values()) {
      if (filter.orderNumber && String(o.orderNumber) === String(filter.orderNumber)) {
        return thenable(o);
      }
    }
    return thenable(null);
  };
  (OrderModel as unknown as Record<string, unknown>).exists = async (filter: Record<string, unknown>) => {
    for (const o of stores.orders.values()) {
      const items = (o.items as Array<{ productId: unknown; variantId?: unknown }>) || [];
      const hit = items.some(
        (it) =>
          String(it.productId) === String(filter['items.productId']) &&
          String(it.variantId) === String(filter['items.variantId'])
      );
      if (hit) return { _id: o._id };
    }
    return null;
  };

  (PaymentTransactionModel as unknown as Record<string, unknown>).findById = (id: unknown) =>
    thenable(stores.transactions.get(String(id)) || null);

  (CartModel as unknown as Record<string, unknown>).findOne = (filter: Record<string, unknown>) =>
    thenable(stores.carts.get(String(filter.userId)) || null);
  (CartModel as unknown as Record<string, unknown>).create = async (input: Record<string, unknown>) => {
    const doc = makeDoc({ _id: oid(), ...input });
    stores.carts.set(String(input.userId), doc);
    return doc;
  };

  (NewsletterSubscriptionModel as unknown as Record<string, unknown>).findOne = (
    filter: Record<string, unknown>
  ) => {
    if (filter.email) {
      return thenable(stores.subscriptions.get(String(filter.email).toLowerCase()) || null);
    }
    if (Array.isArray(filter.$or)) {
      const conds = filter.$or as Array<Record<string, unknown>>;
      for (const s of stores.subscriptions.values()) {
        for (const cond of conds) {
          if (cond.unsubscribeTokenHash && s.unsubscribeTokenHash === cond.unsubscribeTokenHash) {
            return thenable(s);
          }
          if (cond.unsubscribeToken && s.unsubscribeToken === cond.unsubscribeToken) {
            return thenable(s);
          }
        }
      }
    }
    return thenable(null);
  };
  (NewsletterSubscriptionModel as unknown as Record<string, unknown>).create = async (
    input: Record<string, unknown>
  ) => {
    const doc = makeDoc({ _id: oid(), ...input });
    stores.subscriptions.set(String(input.email).toLowerCase(), doc);
    return doc;
  };

  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.get('/api/test/csrf-check', requireAuth, (req, res) => {
    issueCsrfCookie(res);
    res.json({ ok: true, user: req.url });
  });
  app.post('/api/test/protected', requireAuth, requirePermission('orders:read'), (_req, res) => {
    res.json({ ok: true });
  });
  app.use('/api/payments', paymentsRoutes);
  app.use('/api/support', supportRoutes);
  app.use('/api/orders', ordersRoutes);
  app.use('/api/catalog', catalogRoutes);
  app.use(errorHandler);

  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const addr = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  Object.assign(UserModel, { findById: originals.userFindById });
  Object.assign(RoleDefinitionModel, { findOne: originals.roleFindOne });
  Object.assign(StoreSettingsModel, { findOne: originals.settingsFindOne });
  Object.assign(ProductModel, {
    find: originals.productFind,
    findOne: originals.productFindOne,
    findById: originals.productFindById,
  });
  Object.assign(CategoryModel, { findById: originals.categoryFindById });
  Object.assign(BrandModel, { findById: originals.brandFindById });
  Object.assign(OrderModel, { findOne: originals.orderFindOne, exists: originals.orderExists });
  Object.assign(PaymentTransactionModel, { findById: originals.txFindById });
  Object.assign(CartModel, { findOne: originals.cartFindOne, create: originals.cartCreate });
  Object.assign(NewsletterSubscriptionModel, {
    findOne: originals.subFindOne,
    create: originals.subCreate,
  });
  Object.assign(DiscountRuleModel, { find: originals.discountFind });
  Object.assign(CouponModel, { findOne: originals.couponFindOne });
  Object.assign(AuditLogModel, { create: originals.auditCreate });
  if (originalReadyStateDescriptor) {
    Object.defineProperty(mongoose.connection, 'readyState', originalReadyStateDescriptor);
  }
});

test('RBAC separates payments:reconcile from read_only_analyst while allowing finance_accounts', async () => {
  assert.equal(hasEffectivePermission({ role: 'read_only_analyst' }, 'payments:reconcile'), false);
  assert.equal(hasEffectivePermission({ role: 'finance_accounts' }, 'payments:reconcile'), true);
  assert.ok(resolveRolePermissions('finance_accounts').includes('payments:reconcile'));

  const analystToken = signAuthToken(String(ANALYST_ID), 'read_only_analyst', 1, 3600);
  const financeToken = signAuthToken(String(FINANCE_ID), 'finance_accounts', 1, 3600);
  const txId = oid();
  stores.transactions.set(
    String(txId),
    makeDoc({
      _id: txId,
      orderId: oid(),
      provider: 'cod',
      transactionRef: 'TX-NON-GW',
      status: 'initiated',
    })
  );

  const deniedRes = await fetch(`${baseUrl}/api/payments/admin/transactions/${txId}/reconcile`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${analystToken}` },
  });
  assert.equal(deniedRes.status, 403);

  const allowedRes = await fetch(`${baseUrl}/api/payments/admin/transactions/${txId}/reconcile`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${financeToken}` },
  });
  // Finance reaches business check (400 COD not reconcilable) rather than 403 RBAC rejection
  assert.equal(allowedRes.status, 400);
});

test('CSRF double-submit cookie & untrusted Origin rejection guard cookie-authenticated mutations', async () => {
  const customerToken = signAuthToken(String(CUSTOMER_ID), 'customer', 1, 3600);

  const meRes = await fetch(`${baseUrl}/api/test/csrf-check`, {
    headers: { Cookie: `${AUTH_COOKIE_NAME}=${customerToken}` },
  });
  assert.equal(meRes.status, 200);
  const setCookieHeader = meRes.headers.get('set-cookie') || '';
  const csrfMatch = setCookieHeader.match(new RegExp(`${CSRF_COOKIE_NAME}=([^;]+)`));
  assert.ok(csrfMatch, 'Expected novara_csrf cookie to be issued');
  const csrfValue = csrfMatch![1];

  // Untrusted Origin blocked even with cookie
  const badOriginRes = await fetch(`${baseUrl}/api/test/protected`, {
    method: 'POST',
    headers: {
      Cookie: `${AUTH_COOKIE_NAME}=${customerToken}; ${CSRF_COOKIE_NAME}=${csrfValue}`,
      Origin: 'https://evil-attacker.example',
      'X-CSRF-Token': csrfValue,
    },
  });
  assert.equal(badOriginRes.status, 403);

  // Missing X-CSRF-Token header when novara_csrf cookie is set -> blocked
  const missingHeaderRes = await fetch(`${baseUrl}/api/test/protected`, {
    method: 'POST',
    headers: {
      Cookie: `${AUTH_COOKIE_NAME}=${customerToken}; ${CSRF_COOKIE_NAME}=${csrfValue}`,
      Origin: baseUrl,
    },
  });
  assert.equal(missingHeaderRes.status, 403);

  // Matching cookie + X-CSRF-Token + trusted origin -> passes CSRF guard (reaches RBAC 403 for customer, not CSRF_BLOCKED)
  const validCsrfRes = await fetch(`${baseUrl}/api/test/protected`, {
    method: 'POST',
    headers: {
      Cookie: `${AUTH_COOKIE_NAME}=${customerToken}; ${CSRF_COOKIE_NAME}=${csrfValue}`,
      Origin: baseUrl,
      'X-CSRF-Token': csrfValue,
    },
  });
  const body = (await validCsrfRes.json()) as { code?: string };
  assert.notEqual(body.code, 'CSRF_BLOCKED');
});

test('Newsletter unsubscribe requires valid single-use hashed token and rejects missing/tampered tokens', async () => {
  const missingTokenRes = await fetch(`${baseUrl}/api/support/newsletter/unsubscribe`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'reader@novara.test' }),
  });
  assert.equal(missingTokenRes.status, 400);

  const rawToken = crypto.randomBytes(24).toString('hex');
  const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
  stores.subscriptions.set(
    'reader@novara.test',
    makeDoc({
      _id: oid(),
      email: 'reader@novara.test',
      status: 'subscribed',
      unsubscribeTokenHash: tokenHash,
      unsubscribeTokenExpiresAt: new Date(Date.now() + 86_400_000),
    })
  );

  const okRes = await fetch(`${baseUrl}/api/support/newsletter/unsubscribe`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: rawToken }),
  });
  assert.equal(okRes.status, 200);
  assert.equal(stores.subscriptions.get('reader@novara.test')!.status, 'unsubscribed');

  // Reusing invalidated token fails
  const replayRes = await fetch(`${baseUrl}/api/support/newsletter/unsubscribe`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: rawToken }),
  });
  assert.equal(replayRes.status, 400);
});

test('Public order tracking requires >= 10 phone digits and strips internal notes and actor PII', async () => {
  stores.orders.set(
    'NVR-TRK-1',
    makeDoc({
      _id: oid(),
      orderNumber: 'NVR-TRK-1',
      customerPhone: '+8801712345678',
      orderStatus: 'confirmed',
      paymentStatus: 'paid',
      fulfillmentStatus: 'unfulfilled',
      createdAt: new Date(),
      statusHistory: [
        {
          status: 'confirmed',
          fulfillmentStatus: 'unfulfilled',
          note: 'INTERNAL ADMIN NOTE: VIP fraud check passed',
          actorId: ADMIN_ID,
          actorRole: 'super_admin',
          createdAt: new Date(),
        },
      ],
    })
  );

  const shortPhoneRes = await fetch(`${baseUrl}/api/orders/track?orderNumber=NVR-TRK-1&phone=5678`);
  assert.equal(shortPhoneRes.status, 400);

  const okTrackRes = await fetch(
    `${baseUrl}/api/orders/track?orderNumber=NVR-TRK-1&phone=${encodeURIComponent('01712345678')}`
  );
  assert.equal(okTrackRes.status, 200);
  const trackJson = (await okTrackRes.json()) as {
    statusHistory: Array<Record<string, unknown>>;
  };
  assert.equal(trackJson.statusHistory.length, 1);
  assert.equal('note' in trackJson.statusHistory[0], false);
  assert.equal('actorId' in trackJson.statusHistory[0], false);
  assert.equal('actorRole' in trackJson.statusHistory[0], false);
});

test('OrderModel defaults termsAccepted to false and catalog blocks salePrice > basePrice & referenced variant deletion', async () => {
  const newOrder = new OrderModel({
    orderNumber: 'NVR-TEST-SCHEMA',
    userId: CUSTOMER_ID,
    customerName: 'Test Buyer',
    customerEmail: 'buyer@novara.test',
    customerPhone: '01712345678',
    shippingAddress: {
      recipientName: 'Test Buyer',
      phone: '01712345678',
      divisionCode: '30',
      divisionName: 'Dhaka',
      districtCode: '26',
      districtName: 'Dhaka',
      upazilaCode: '492',
      upazilaName: 'Dhaka South',
      areaCode: '4654',
      areaName: 'Dhanmondi',
      houseAddress: 'House 1',
      zone: 'dhaka_metro',
    },
    subtotal: 1000,
    totalAmount: 1000,
  });
  assert.equal(newOrder.termsAccepted, false);

  const catId = oid();
  stores.categories.set(String(catId), makeDoc({ _id: catId, name: 'Audio', isActive: true }));
  const prodId = oid();
  const varId = oid();
  stores.products.set(
    String(prodId),
    makeDoc({
      _id: prodId,
      name: 'Studio Headphones',
      slug: 'studio-headphones',
      sku: 'HDR-001',
      categoryId: catId,
      basePrice: 2000,
      salePrice: 1800,
      stockOnHand: 10,
      reservedStock: 0,
      images: [],
      variants: [
        {
          _id: varId,
          sku: 'HDR-001-BLK',
          title: 'Black',
          options: { color: 'Black' },
          stockOnHand: 10,
          reservedStock: 0,
          isActive: true,
        },
      ],
    })
  );
  stores.orders.set(
    'NVR-VAR-REF',
    makeDoc({
      _id: oid(),
      orderNumber: 'NVR-VAR-REF',
      items: [{ productId: prodId, variantId: varId, quantity: 1 }],
    })
  );

  const adminToken = signAuthToken(String(ADMIN_ID), 'super_admin', 1, 3600);

  const invalidSaleRes = await fetch(`${baseUrl}/api/catalog/admin/products/${prodId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ salePrice: 2500 }),
  });
  assert.equal(invalidSaleRes.status, 400);

  const deleteRefVariantRes = await fetch(`${baseUrl}/api/catalog/admin/products/${prodId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ variants: [] }),
  });
  assert.equal(deleteRefVariantRes.status, 409);

  // Admin product videoUrl accepts valid YouTube/Vimeo/MP4/bare YouTube URLs, allows clearing to "", and rejects javascript:
  const validYtRes = await fetch(`${baseUrl}/api/catalog/admin/products/${prodId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ videoUrl: 'youtube.com/watch?v=dQw4w9WgXcQ' }),
  });
  assert.equal(validYtRes.status, 200);
  assert.equal(stores.products.get(String(prodId))?.videoUrl, 'youtube.com/watch?v=dQw4w9WgXcQ');

  const clearVideoRes = await fetch(`${baseUrl}/api/catalog/admin/products/${prodId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ videoUrl: '' }),
  });
  assert.equal(clearVideoRes.status, 200);
  assert.equal(stores.products.get(String(prodId))?.videoUrl, '');

  const invalidVideoRes = await fetch(`${baseUrl}/api/catalog/admin/products/${prodId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ videoUrl: 'javascript:alert(1)' }),
  });
  assert.equal(invalidVideoRes.status, 400);
});

test('Cart service add_if_absent does not auto-increment, merge avoids doubling, and unique line count tracks distinct items', async () => {
  const prodId = oid();
  stores.products.set(
    String(prodId),
    makeDoc({
      _id: prodId,
      name: 'Mechanical Keyboard',
      slug: 'mech-kb',
      sku: 'MKB-1',
      categoryId: oid(),
      status: 'published',
      basePrice: 3500,
      salePrice: null,
      stockOnHand: 20,
      reservedStock: 0,
      maxOrderQuantity: 10,
      allowBackorders: false,
      codEligible: true,
      images: [{ url: '/kb.jpg', publicId: 'kb' }],
      variants: [],
      ratingAverage: 4.8,
      ratingCount: 5,
    })
  );
  stores.carts.clear();

  const first = await addItemToCart(String(CUSTOMER_ID), {
    productId: String(prodId),
    variantId: null,
    quantity: 1,
    mode: 'add_if_absent',
  });
  assert.equal(first.alreadyInCart, false);
  assert.equal(first.items.length, 1);
  assert.equal(first.items[0].quantity, 1);

  const second = await addItemToCart(String(CUSTOMER_ID), {
    productId: String(prodId),
    variantId: null,
    quantity: 1,
    mode: 'add_if_absent',
  });
  assert.equal(second.alreadyInCart, true);
  assert.equal(second.items[0].quantity, 1);

  const merged = await mergeGuestItemsIntoCart(String(CUSTOMER_ID), [
    { productId: String(prodId), variantId: null, quantity: 3 },
  ]);
  assert.equal(merged.items[0].quantity, 3);
  assert.equal(selectUniqueCartLineCount(merged.items), 1);

  // Deduplication on buildHydratedCart if duplicate DB lines ever existed
  stores.carts.set(
    String(CUSTOMER_ID),
    makeDoc({
      _id: oid(),
      userId: CUSTOMER_ID,
      items: [
        { productId: prodId, variantId: null, quantity: 2 },
        { productId: prodId, variantId: null, quantity: 1 },
      ],
      appliedCouponCode: null,
    })
  );
  const hydrated = await buildHydratedCart(String(CUSTOMER_ID));
  assert.equal(hydrated.items.length, 1);
  assert.equal(hydrated.items[0].quantity, 2);

  // Mongoose-style subdocument items must NOT be wiped during buildHydratedCart
  const subDocItem: Record<string, unknown> = {
    _doc: { productId: prodId, variantId: null, quantity: 4 },
    toObject() {
      return { productId: prodId, variantId: null, quantity: 4 };
    },
  };
  Object.defineProperties(subDocItem, {
    productId: { enumerable: false, get: () => prodId },
    variantId: { enumerable: false, get: () => null },
    quantity: { enumerable: false, get: () => 4 },
  });
  stores.carts.set(
    String(CUSTOMER_ID),
    makeDoc({
      _id: oid(),
      userId: CUSTOMER_ID,
      items: [subDocItem],
      appliedCouponCode: null,
    })
  );
  const subHydrated = await buildHydratedCart(String(CUSTOMER_ID));
  assert.equal(subHydrated.items.length, 1);
  assert.equal(subHydrated.items[0].quantity, 4);

  // Concurrent buildHydratedCart + mergeGuestItemsIntoCart on empty cart must never throw E11000 or wipe merged items
  stores.carts.clear();
  const origCartCreate = CartModel.create;
  let createCalls = 0;
  (CartModel as unknown as Record<string, unknown>).create = async (input: Record<string, unknown>) => {
    createCalls += 1;
    if (createCalls === 1 && stores.carts.has(String(input.userId))) {
      const err = new Error('E11000 duplicate key') as Error & { code?: number };
      err.code = 11000;
      throw err;
    }
    return origCartCreate(input as never);
  };
  try {
    const [r1, r2] = await Promise.all([
      buildHydratedCart(String(CUSTOMER_ID)),
      mergeGuestItemsIntoCart(String(CUSTOMER_ID), [
        { productId: String(prodId), variantId: null, quantity: 2 },
      ]),
    ]);
    assert.ok(r1);
    assert.equal(r2.items.length, 1);
    assert.equal(r2.items[0].quantity, 2);
  } finally {
    CartModel.create = origCartCreate;
  }
});

test('SEO helpers generate escaped image sitemaps, robots.txt, noindex SSR headers, and Product JSON-LD', async () => {
  const robots = buildRobotsTxt({ sitemapEnabled: true, appUrl: 'https://novara.test/' });
  assert.ok(robots.includes('Disallow: /checkout'));
  assert.ok(robots.includes('Disallow: /login'));
  assert.ok(robots.includes('Sitemap: https://novara.test/sitemap.xml'));

  const sitemap = buildSitemapXml({
    baseUrl: 'https://novara.test',
    entries: [
      {
        loc: 'https://novara.test/product/sony-&-bose',
        lastmod: '2026-11-27',
        changefreq: 'daily',
        priority: '0.85',
        images: [{ url: 'https://cdn.novara.test/img.jpg', title: 'Sony & Bose <Pro>' }],
      },
    ],
  });
  assert.equal(sitemap.isIndex, false);
  assert.ok(sitemap.xml.includes('xmlns:image="http://www.google.com/schemas/sitemap-image/1.1"'));
  assert.ok(sitemap.xml.includes('<lastmod>2026-11-27</lastmod>'));
  assert.ok(sitemap.xml.includes('Sony &amp; Bose &lt;Pro&gt;'));

  const checkoutMeta = await resolveRouteSeoMetadata('/checkout', 'https://novara.test');
  assert.equal(checkoutMeta.noindex, true);

  const productMeta = await resolveRouteSeoMetadata('/product/sony-xm5', 'https://novara.test', {
    findProductBySlug: async () => ({
      name: 'Sony WH-1000XM5',
      sku: 'SNY-XM5',
      shortDescription: 'Flagship ANC headphones',
      basePrice: 38000,
      salePrice: 34990,
      totalAvailableStock: 6,
      images: [{ url: '/images/xm5.jpg' }],
    }),
  });
  assert.equal(productMeta.noindex, false);
  assert.equal(productMeta.ogType, 'product');
  assert.equal(productMeta.ogImage, 'https://novara.test/images/xm5.jpg');

  const baseHtml =
    '<!doctype html><html><head><title>Default</title><meta name="description" content="Default" /></head><body><div id="root"></div></body></html>';
  const renderedCheckout = injectRouteSeoIntoHtml(baseHtml, checkoutMeta);
  assert.ok(renderedCheckout.includes('<meta name="robots" content="noindex, nofollow" />'));

  const renderedProduct = injectRouteSeoIntoHtml(baseHtml, productMeta);
  assert.ok(renderedProduct.includes('<title>Sony WH-1000XM5 | NOVARA COMMERCE</title>'));
  assert.ok(renderedProduct.includes('id="novara-ssr-structured-data"'));
  assert.ok(renderedProduct.includes('"@type":"Product"'));
});

test('SSR SEO resolver uses Mongoose schema fields (seoTitle, seoDescription, ogImage, featuredImageUrl, flashSalePrice, real stock)', async () => {
  const prodMeta = await resolveRouteSeoMetadata('/product/flash-watch', 'https://novara.test', {
    findProductBySlug: async () => ({
      name: 'Flash Watch',
      sku: 'FW-01',
      shortDescription: 'Fallback short description',
      basePrice: 5000,
      salePrice: 4500,
      flashSalePrice: 3990,
      flashSaleStart: new Date(Date.now() - 60_000),
      flashSaleEnd: new Date(Date.now() + 60_000),
      stockOnHand: 3,
      reservedStock: 3,
      allowBackorders: false,
      variants: [],
      ogImage: { url: '/images/watch-og.jpg' },
      images: [{ url: '/images/watch-main.jpg' }],
      brandId: { name: 'ChronoTech' },
      ratingAverage: 4.9,
      ratingCount: 14,
      seoTitle: 'Custom Flash Watch Title',
      seoDescription: 'Custom Flash Watch SEO Description',
    }),
  });
  assert.equal(prodMeta.title, 'Custom Flash Watch Title');
  assert.equal(prodMeta.description, 'Custom Flash Watch SEO Description');
  assert.equal(prodMeta.ogImage, 'https://novara.test/images/watch-og.jpg');
  const prodGraph = (prodMeta.structuredData as { '@graph': Array<Record<string, unknown>> })['@graph'];
  const ldProduct = prodGraph[0];
  assert.equal((ldProduct.brand as { name: string }).name, 'ChronoTech');
  assert.equal((ldProduct.aggregateRating as { reviewCount: number }).reviewCount, 14);
  assert.equal((ldProduct.offers as { price: number }).price, 3990);
  assert.equal((ldProduct.offers as { availability: string }).availability, 'https://schema.org/OutOfStock');

  const catMeta = await resolveRouteSeoMetadata('/category/electronics', 'https://novara.test', {
    findCategoryBySlug: async () => ({
      name: 'Electronics',
      description: 'Fallback category description',
      seoTitle: 'Best Electronics BD',
      seoDescription: 'Top electronics across Bangladesh',
      image: { url: '/cat.jpg' },
    }),
  });
  assert.equal(catMeta.title, 'Best Electronics BD');
  assert.equal(catMeta.description, 'Top electronics across Bangladesh');

  const blogMeta = await resolveRouteSeoMetadata('/blog/buying-guide', 'https://novara.test', {
    findBlogBySlug: async () => ({
      title: '2026 Buying Guide',
      excerpt: 'Fallback excerpt',
      featuredImageUrl: '/uploads/guide-hero.jpg',
      authorName: 'Amina Rahman',
      publishedAt: '2026-11-20T00:00:00.000Z',
      updatedAt: '2026-11-25T00:00:00.000Z',
      seoTitle: '2026 Buying Guide | SEO',
      seoDescription: 'Expert buying guide SEO summary',
    }),
  });
  assert.equal(blogMeta.title, '2026 Buying Guide | SEO');
  assert.equal(blogMeta.description, 'Expert buying guide SEO summary');
  assert.equal(blogMeta.ogImage, 'https://novara.test/uploads/guide-hero.jpg');
  assert.equal(
    ((blogMeta.structuredData as Record<string, unknown>).author as { name: string }).name,
    'Amina Rahman'
  );

  const pageMeta = await resolveRouteSeoMetadata('/page/warranty', 'https://novara.test', {
    findPageBySlug: async () => ({
      title: 'Warranty Policy',
      seoTitle: 'Official Warranty Policy | NOVARA',
      seoDescription: 'Read our official warranty terms.',
    }),
  });
  assert.equal(pageMeta.title, 'Official Warranty Policy | NOVARA');
  assert.equal(pageMeta.description, 'Read our official warranty terms.');
});

test('HTTP logger preserves full API path and treats unconfigured/initializing DB 503s as warn rather than error', () => {
  assert.equal(
    extractCanonicalRequestPath('/api/navigation/public?path=%2F', '/public'),
    '/api/navigation/public'
  );
  assert.equal(extractCanonicalRequestPath(undefined, '/api/health'), '/api/health');

  assert.equal(
    resolveHttpRequestLogLevel({ statusCode: 503, mongodbConfigured: false, dbInitializing: false }),
    'warn'
  );
  assert.equal(
    resolveHttpRequestLogLevel({ statusCode: 503, mongodbConfigured: true, dbInitializing: true }),
    'warn'
  );
  assert.equal(
    resolveHttpRequestLogLevel({ statusCode: 503, mongodbConfigured: true, dbInitializing: false }),
    'error'
  );
  assert.equal(
    resolveHttpRequestLogLevel({ statusCode: 500, mongodbConfigured: false, dbInitializing: false }),
    'error'
  );
  assert.equal(
    resolveHttpRequestLogLevel({ statusCode: 200, mongodbConfigured: false, dbInitializing: false }),
    'info'
  );
});

test('resolveConfiguredMongoUri ignores placeholder templates like <cluster>.mongodb.net and preserves valid URIs', () => {
  assert.equal(
    isPlaceholderMongoUri('mongodb+srv://<username>:<password>@<cluster>.mongodb.net/novara'),
    true
  );
  assert.equal(
    isPlaceholderMongoUri('mongodb+srv://user:pass@cluster.mongodb.net/novara'),
    true
  );
  assert.equal(
    isPlaceholderMongoUri('mongodb+srv://user:pass@cluster0.ab12c.mongodb.net/novara'),
    false
  );

  const placeholderResult = resolveConfiguredMongoUri(
    'mongodb+srv://app:<password>@<cluster>.mongodb.net/novara'
  );
  assert.equal(placeholderResult.uri, '');
  assert.ok(placeholderResult.ignoredReason);

  const invalidSchemeResult = resolveConfiguredMongoUri('https://cluster0.mongodb.net');
  assert.equal(invalidSchemeResult.uri, '');
  assert.ok(invalidSchemeResult.ignoredReason);

  const validResult = resolveConfiguredMongoUri(
    'mongodb+srv://user:secret@cluster0.example.mongodb.net/novara'
  );
  assert.equal(validResult.uri, 'mongodb+srv://user:secret@cluster0.example.mongodb.net/novara');
  assert.equal(validResult.ignoredReason, null);
});
