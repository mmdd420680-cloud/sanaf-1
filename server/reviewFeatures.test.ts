import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import test, { after, before } from 'node:test';
import cookieParser from 'cookie-parser';
import express from 'express';
import mongoose from 'mongoose';
import { signAuthToken } from '../server/src/middleware/auth.middleware.ts';
import { errorHandler } from '../server/src/middleware/error.middleware.ts';
import { ProductModel } from '../server/src/modules/catalog/catalog.model.ts';
import { ReviewModel } from '../server/src/modules/marketing/marketing.model.ts';
import { AdminNotificationModel, OrderModel } from '../server/src/modules/orders/order.model.ts';
import reviewsRoutes from '../server/src/modules/reviews/reviews.routes.ts';
import { RoleDefinitionModel, UserModel } from '../server/src/modules/users/user.model.ts';

const PRODUCT_A_ID = '507f1f77bcf86cd799439801';
const PRODUCT_B_ID = '507f1f77bcf86cd799439802';
const USER_A_ID = '507f1f77bcf86cd799439811';
const USER_B_ID = '507f1f77bcf86cd799439812';
const USER_NO_ORDER_ID = '507f1f77bcf86cd799439813';
const USER_ADMIN_ID = '507f1f77bcf86cd799439814';

interface FakeOrderDoc {
  _id: string;
  userId: string;
  orderStatus: string;
  deliveredAt: Date | null;
  items: Array<{ productId: string; quantity?: number }>;
}

interface FakeReviewDoc {
  _id: string;
  productId: string;
  userId: string;
  userName: string;
  rating: number;
  title?: string;
  comment: string;
  images: unknown[];
  verifiedPurchase: boolean;
  orderId: string | null;
  status: 'pending' | 'approved' | 'rejected';
  reports?: Array<{ userId?: string; reason: string; createdAt: Date }>;
  createdAt: Date;
  save?: () => Promise<FakeReviewDoc>;
}

const fakeUsers = new Map<
  string,
  { _id: string; name: string; email: string; role: 'customer' | 'super_admin'; isActive: boolean; tokenVersion: number }
>();
let fakeOrders: FakeOrderDoc[] = [];
let fakeReviews: FakeReviewDoc[] = [];
let forceDuplicate11000OnCreate = false;

function resetFixtures() {
  forceDuplicate11000OnCreate = false;
  fakeUsers.clear();
  fakeUsers.set(USER_A_ID, {
    _id: USER_A_ID,
    name: 'Customer Alpha',
    email: 'alpha@novara.test',
    role: 'customer',
    isActive: true,
    tokenVersion: 1,
  });
  fakeUsers.set(USER_B_ID, {
    _id: USER_B_ID,
    name: 'Customer Beta',
    email: 'beta@novara.test',
    role: 'customer',
    isActive: true,
    tokenVersion: 1,
  });
  fakeUsers.set(USER_NO_ORDER_ID, {
    _id: USER_NO_ORDER_ID,
    name: 'Customer Window',
    email: 'window@novara.test',
    role: 'customer',
    isActive: true,
    tokenVersion: 1,
  });
  fakeUsers.set(USER_ADMIN_ID, {
    _id: USER_ADMIN_ID,
    name: 'Admin Reviewer',
    email: 'admin-rev@novara.test',
    role: 'super_admin',
    isActive: true,
    tokenVersion: 1,
  });

  fakeOrders = [];
  fakeReviews = [];
}

function matchesOrderFilter(order: FakeOrderDoc, query: Record<string, unknown>): boolean {
  if (query.userId && String(order.userId) !== String(query.userId)) return false;
  if (
    query['items.productId'] &&
    !order.items.some((item) => String(item.productId) === String(query['items.productId']))
  ) {
    return false;
  }
  if (query.orderStatus && typeof query.orderStatus === 'object' && '$nin' in query.orderStatus) {
    const blocked = (query.orderStatus as { $nin: string[] }).$nin;
    if (blocked.includes(order.orderStatus)) return false;
  }
  if (Array.isArray(query.$or)) {
    const matched = query.$or.some((clause: Record<string, unknown>) => {
      if (clause.orderStatus && order.orderStatus !== clause.orderStatus) return false;
      if (clause.deliveredAt && typeof clause.deliveredAt === 'object' && '$ne' in clause.deliveredAt) {
        if (order.deliveredAt === null) return false;
      }
      return true;
    });
    if (!matched) return false;
  }
  return true;
}

let server: ReturnType<express.Express['listen']>;
let baseUrl = '';

const originalReadyState = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState');
const originals = {
  userFindById: UserModel.findById,
  roleFindOne: RoleDefinitionModel.findOne,
  productFind: ProductModel.find,
  productFindById: ProductModel.findById,
  productFindByIdAndUpdate: ProductModel.findByIdAndUpdate,
  reviewFind: ReviewModel.find,
  reviewFindById: ReviewModel.findById,
  reviewFindOne: ReviewModel.findOne,
  reviewCountDocuments: ReviewModel.countDocuments,
  reviewCreate: ReviewModel.create,
  orderFindOne: OrderModel.findOne,
  notifFindOne: AdminNotificationModel.findOne,
  notifCreate: AdminNotificationModel.create,
};

before(async () => {
  resetFixtures();
  Object.defineProperty(mongoose.connection, 'readyState', {
    configurable: true,
    get: () => 1,
  });

  (UserModel as unknown as Record<string, unknown>).findById = async (id: string) =>
    fakeUsers.get(String(id)) || null;
  (RoleDefinitionModel as unknown as Record<string, unknown>).findOne = () => ({
    lean: async () => null,
  });
  (ProductModel as unknown as Record<string, unknown>).find = (filter: { $or?: Array<Record<string, RegExp>> } = {}) => {
    const prods = [
      { _id: PRODUCT_A_ID, name: 'Product A', sku: 'SKU-PRODA' },
      { _id: PRODUCT_B_ID, name: 'Product B', sku: 'SKU-PRODB' },
    ].filter((p) => {
      if (!Array.isArray(filter.$or)) return true;
      return filter.$or.some(
        (clause) =>
          (clause.name instanceof RegExp && clause.name.test(p.name)) ||
          (clause.sku instanceof RegExp && clause.sku.test(p.sku))
      );
    });
    const chain = {
      select() {
        return chain;
      },
      limit() {
        return chain;
      },
      lean: async () => prods,
    };
    return chain;
  };
  (ProductModel as unknown as Record<string, unknown>).findById = async (id: string) =>
    String(id) === PRODUCT_A_ID || String(id) === PRODUCT_B_ID
      ? { _id: String(id), name: id === PRODUCT_A_ID ? 'Product A' : 'Product B', status: 'published' }
      : null;
  (ProductModel as unknown as Record<string, unknown>).findByIdAndUpdate = async () => ({});

  (OrderModel as unknown as Record<string, unknown>).findOne = (query: Record<string, unknown>) => {
    const found = fakeOrders.find((o) => matchesOrderFilter(o, query)) || null;
    return {
      select() {
        return { lean: async () => found };
      },
      then: (resolve: (val: unknown) => void, reject?: (err: unknown) => void) =>
        Promise.resolve(found).then(resolve, reject),
    };
  };

  (ReviewModel as unknown as Record<string, unknown>).findOne = (filter: {
    productId?: string;
    userId?: string;
  }) => {
    const found =
      fakeReviews.find(
        (r) =>
          String(r.productId) === String(filter.productId) &&
          String(r.userId) === String(filter.userId)
      ) || null;
    return {
      lean: async () => found,
      then: (resolve: (val: unknown) => void, reject?: (err: unknown) => void) =>
        Promise.resolve(found).then(resolve, reject),
    };
  };

  (ReviewModel as unknown as Record<string, unknown>).findById = async (id: string) => {
    const found = fakeReviews.find((r) => String(r._id) === String(id)) || null;
    if (!found) return null;
    found.save = async () => found;
    return found;
  };

  const matchReviewFilter = (r: FakeReviewDoc, filter: Record<string, unknown>) => {
    if (filter.productId && String(r.productId) !== String(filter.productId)) return false;
    if (filter.status && r.status !== filter.status) return false;
    if (typeof filter.rating === 'number' && r.rating !== filter.rating) return false;
    if (filter['reports.0'] && !(Array.isArray(r.reports) && r.reports.length > 0)) return false;
    if (Array.isArray(filter.$or)) {
      const hit = filter.$or.some((clause: Record<string, unknown>) => {
        if (clause.userName instanceof RegExp) return clause.userName.test(r.userName);
        if (clause.title instanceof RegExp) return Boolean(r.title && clause.title.test(r.title));
        if (clause.comment instanceof RegExp) return clause.comment.test(r.comment);
        if (clause.productId && typeof clause.productId === 'object' && '$in' in clause.productId) {
          const ids = (clause.productId as { $in: unknown[] }).$in.map(String);
          return ids.includes(String(r.productId));
        }
        return false;
      });
      if (!hit) return false;
    }
    return true;
  };

  (ReviewModel as unknown as Record<string, unknown>).find = (filter: Record<string, unknown> = {}) => {
    let matched = fakeReviews.filter((r) => matchReviewFilter(r, filter));
    let skipN = 0;
    let limitN = matched.length || 100;
    const chain = {
      populate() {
        return chain;
      },
      sort() {
        matched = [...matched].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
        return chain;
      },
      skip(n: number) {
        skipN = n;
        return chain;
      },
      limit(n: number) {
        limitN = n;
        return chain;
      },
      select() {
        return chain;
      },
      lean: async () => matched.slice(skipN, skipN + limitN),
    };
    return chain;
  };

  (ReviewModel as unknown as Record<string, unknown>).countDocuments = async (
    filter: Record<string, unknown> = {}
  ) => fakeReviews.filter((r) => matchReviewFilter(r, filter)).length;

  (ReviewModel as unknown as Record<string, unknown>).create = async (payload: Record<string, unknown>) => {
    if (forceDuplicate11000OnCreate) {
      const err = new Error('E11000 duplicate key error collection: reviews') as Error & { code: number };
      err.code = 11000;
      throw err;
    }
    const existing = fakeReviews.find(
      (r) =>
        String(r.productId) === String(payload.productId) &&
        String(r.userId) === String(payload.userId)
    );
    if (existing) {
      const err = new Error('E11000 duplicate key error collection: reviews') as Error & { code: number };
      err.code = 11000;
      throw err;
    }
    const created: FakeReviewDoc = {
      _id: `507f1f77bcf86cd7994399${fakeReviews.length + 10}`,
      productId: String(payload.productId),
      userId: String(payload.userId),
      userName: String(payload.userName),
      rating: Number(payload.rating),
      title: payload.title ? String(payload.title) : undefined,
      comment: String(payload.comment),
      images: Array.isArray(payload.images) ? payload.images : [],
      verifiedPurchase: Boolean(payload.verifiedPurchase),
      orderId: payload.orderId ? String(payload.orderId) : null,
      status: (payload.status as FakeReviewDoc['status']) || 'pending',
      createdAt: new Date(),
    };
    fakeReviews.push(created);
    return created;
  };

  (AdminNotificationModel as unknown as Record<string, unknown>).findOne = () => ({
    lean: async () => null,
  });
  (AdminNotificationModel as unknown as Record<string, unknown>).create = async () => ({});

  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use('/api/reviews', reviewsRoutes);
  app.use(errorHandler);

  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

after(async () => {
  UserModel.findById = originals.userFindById;
  RoleDefinitionModel.findOne = originals.roleFindOne;
  ProductModel.find = originals.productFind;
  ProductModel.findById = originals.productFindById;
  ProductModel.findByIdAndUpdate = originals.productFindByIdAndUpdate;
  ReviewModel.find = originals.reviewFind;
  ReviewModel.findById = originals.reviewFindById;
  ReviewModel.findOne = originals.reviewFindOne;
  ReviewModel.countDocuments = originals.reviewCountDocuments;
  ReviewModel.create = originals.reviewCreate;
  OrderModel.findOne = originals.orderFindOne;
  AdminNotificationModel.findOne = originals.notifFindOne;
  AdminNotificationModel.create = originals.notifCreate;

  if (originalReadyState) {
    Object.defineProperty(mongoose.connection, 'readyState', originalReadyState);
  } else {
    delete (mongoose.connection as unknown as Record<string, unknown>).readyState;
  }

  await new Promise<void>((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
});

test('Guest and unpurchased users cannot submit reviews and receive clear eligibility state', async () => {
  resetFixtures();

  const guestElig = await fetch(`${baseUrl}/api/reviews/product/${PRODUCT_A_ID}/eligibility`);
  assert.equal(guestElig.status, 200);
  const guestData = (await guestElig.json()) as {
    authenticated: boolean;
    canReview: boolean;
    eligible: boolean;
    reason: string;
  };
  assert.equal(guestData.authenticated, false);
  assert.equal(guestData.canReview, false);
  assert.equal(guestData.eligible, false);
  assert.equal(guestData.reason, 'not_authenticated');

  const guestSubmit = await fetch(`${baseUrl}/api/reviews`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      productId: PRODUCT_A_ID,
      rating: 5,
      comment: 'Guest trying to post review without login.',
    }),
  });
  assert.equal(guestSubmit.status, 401);

  const windowToken = signAuthToken(USER_NO_ORDER_ID, 'customer', 1, 3600);
  const noOrderElig = await fetch(`${baseUrl}/api/reviews/product/${PRODUCT_A_ID}/eligibility`, {
    headers: { Authorization: `Bearer ${windowToken}` },
  });
  const noOrderData = (await noOrderElig.json()) as {
    canReview: boolean;
    reason: string;
  };
  assert.equal(noOrderData.canReview, false);
  assert.equal(noOrderData.reason, 'not_purchased');

  const noOrderSubmit = await fetch(`${baseUrl}/api/reviews`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${windowToken}`,
    },
    body: JSON.stringify({
      productId: PRODUCT_A_ID,
      rating: 5,
      comment: 'Cart-only user trying to submit review without order.',
    }),
  });
  assert.equal(noOrderSubmit.status, 403);
});

test('Non-delivered order statuses (pending, confirmed, processing, packed, shipped, cancelled, payment_failed, refunded) do not grant review eligibility', async () => {
  const userToken = signAuthToken(USER_A_ID, 'customer', 1, 3600);
  const nonDeliveredStatuses = [
    'pending',
    'confirmed',
    'processing',
    'packed',
    'shipped',
    'cancelled',
    'payment_failed',
    'refunded',
  ];

  for (const status of nonDeliveredStatuses) {
    resetFixtures();
    fakeOrders.push({
      _id: `507f1f77bcf86cd799439899`,
      userId: USER_A_ID,
      orderStatus: status,
      deliveredAt: null,
      items: [{ productId: PRODUCT_A_ID, quantity: 1 }],
    });

    const eligRes = await fetch(`${baseUrl}/api/reviews/product/${PRODUCT_A_ID}/eligibility`, {
      headers: { Authorization: `Bearer ${userToken}` },
    });
    assert.equal(eligRes.status, 200);
    const eligBody = (await eligRes.json()) as { canReview: boolean; hasDeliveredOrder: boolean };
    assert.equal(eligBody.canReview, false, `Status ${status} must not grant eligibility`);
    assert.equal(eligBody.hasDeliveredOrder, false, `Status ${status} must not count as delivered`);

    const submitRes = await fetch(`${baseUrl}/api/reviews`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userToken}`,
      },
      body: JSON.stringify({
        productId: PRODUCT_A_ID,
        rating: 5,
        comment: `Trying to review while order status is ${status}.`,
        verifiedPurchase: true,
        orderStatus: 'delivered',
        isEligible: true,
      }),
    });
    assert.equal(submitRes.status, 403, `POST must reject status ${status} even with forged flags`);
  }
});

test('Delivered order grants eligibility only for exact purchased product & owner, rejects wrong product/other customer, and rejects forged flags', async () => {
  resetFixtures();
  fakeOrders.push({
    _id: '507f1f77bcf86cd799439850',
    userId: USER_A_ID,
    orderStatus: 'delivered',
    deliveredAt: new Date('2026-11-26T10:00:00Z'),
    items: [{ productId: PRODUCT_A_ID, quantity: 1 }],
  });

  const userAToken = signAuthToken(USER_A_ID, 'customer', 1, 3600);
  const userBToken = signAuthToken(USER_B_ID, 'customer', 1, 3600);

  // User A cannot review Product B (not in their order)
  const wrongProdSubmit = await fetch(`${baseUrl}/api/reviews`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${userAToken}`,
    },
    body: JSON.stringify({
      productId: PRODUCT_B_ID,
      rating: 5,
      comment: 'Reviewing product B when I only bought product A.',
    }),
  });
  assert.equal(wrongProdSubmit.status, 403);

  // User B cannot leverage User A's order even if passing User A's userId or verifiedPurchase in JSON
  const otherUserSubmit = await fetch(`${baseUrl}/api/reviews`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${userBToken}`,
    },
    body: JSON.stringify({
      productId: PRODUCT_A_ID,
      userId: USER_A_ID,
      verifiedPurchase: true,
      orderId: '507f1f77bcf86cd799439850',
      rating: 5,
      comment: 'Trying to impersonate User A delivered order.',
    }),
  });
  assert.equal(otherUserSubmit.status, 403);

  // User A CAN submit review for Product A
  const eligA = await fetch(`${baseUrl}/api/reviews/product/${PRODUCT_A_ID}/eligibility`, {
    headers: { Authorization: `Bearer ${userAToken}` },
  });
  const eligBody = (await eligA.json()) as { canReview: boolean; eligible: boolean; reason: string };
  assert.equal(eligBody.canReview, true);
  assert.equal(eligBody.eligible, true);
  assert.equal(eligBody.reason, 'eligible');

  const okSubmit = await fetch(`${baseUrl}/api/reviews`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${userAToken}`,
    },
    body: JSON.stringify({
      productId: PRODUCT_A_ID,
      rating: 5,
      comment: 'Genuine delivered order review with verified purchase badge.',
    }),
  });
  assert.equal(okSubmit.status, 201);
  const createdBody = (await okSubmit.json()) as { review: FakeReviewDoc };
  assert.equal(createdBody.review.verifiedPurchase, true);
  assert.equal(createdBody.review.orderId, '507f1f77bcf86cd799439850');

  // After review, eligibility reports alreadyReviewed and editing own review still works
  const afterElig = await fetch(`${baseUrl}/api/reviews/product/${PRODUCT_A_ID}/eligibility`, {
    headers: { Authorization: `Bearer ${userAToken}` },
  });
  const afterBody = (await afterElig.json()) as {
    canReview: boolean;
    alreadyReviewed: boolean;
    reason: string;
  };
  assert.equal(afterBody.canReview, false);
  assert.equal(afterBody.alreadyReviewed, true);
  assert.equal(afterBody.reason, 'already_reviewed');

  const editRes = await fetch(`${baseUrl}/api/reviews/${createdBody.review._id}`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${userAToken}`,
    },
    body: JSON.stringify({
      rating: 4,
      comment: 'Updated genuine review details after one week of use.',
    }),
  });
  assert.equal(editRes.status, 200);
});

test('Concurrent duplicate E11000 collision returns 409 Conflict instead of 500, and partial refund/legacy verifiedPurchase rules hold', async () => {
  resetFixtures();
  fakeOrders.push({
    _id: '507f1f77bcf86cd799439860',
    userId: USER_A_ID,
    orderStatus: 'partially_refunded',
    deliveredAt: null, // Refunded before delivery -> NOT eligible
    items: [{ productId: PRODUCT_A_ID, quantity: 1 }],
  });

  const userAToken = signAuthToken(USER_A_ID, 'customer', 1, 3600);
  const preDeliveryRefundSubmit = await fetch(`${baseUrl}/api/reviews`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${userAToken}`,
    },
    body: JSON.stringify({
      productId: PRODUCT_A_ID,
      rating: 3,
      comment: 'Trying to review a partially refunded order that was never delivered.',
    }),
  });
  assert.equal(preDeliveryRefundSubmit.status, 403);

  // Now simulate concurrent E11000 race on delivered order
  fakeOrders[0] = {
    _id: '507f1f77bcf86cd799439860',
    userId: USER_A_ID,
    orderStatus: 'delivered',
    deliveredAt: new Date('2026-11-26T12:00:00Z'),
    items: [{ productId: PRODUCT_A_ID, quantity: 1 }],
  };
  forceDuplicate11000OnCreate = true;

  const raceSubmit = await fetch(`${baseUrl}/api/reviews`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${userAToken}`,
    },
    body: JSON.stringify({
      productId: PRODUCT_A_ID,
      rating: 5,
      comment: 'Concurrent request colliding at database unique index.',
    }),
  });
  assert.equal(raceSubmit.status, 409);

  // Legacy unverified review preserves verifiedPurchase: false in public listing
  forceDuplicate11000OnCreate = false;
  fakeReviews.push({
    _id: '507f1f77bcf86cd799439890',
    productId: PRODUCT_B_ID,
    userId: USER_B_ID,
    userName: 'Legacy User',
    rating: 4,
    comment: 'Legacy review imported without order record.',
    images: [],
    verifiedPurchase: false,
    orderId: null,
    status: 'approved',
    createdAt: new Date('2025-01-01T00:00:00Z'),
  });

  const listRes = await fetch(`${baseUrl}/api/reviews/product/${PRODUCT_B_ID}`);
  assert.equal(listRes.status, 200);
  const listBody = (await listRes.json()) as { reviews: FakeReviewDoc[] };
  assert.equal(listBody.reviews.length, 1);
  assert.equal(listBody.reviews[0].verifiedPurchase, false);
});

test('GET /api/reviews/admin/list supports search (including product SKU), rating filter, and pagination', async () => {
  resetFixtures();
  const adminToken = signAuthToken(USER_ADMIN_ID, 'super_admin', 1, 3600);
  fakeReviews.push(
    {
      _id: '507f1f77bcf86cd799439951',
      productId: PRODUCT_A_ID,
      userId: USER_A_ID,
      userName: 'Anika',
      rating: 5,
      title: 'Superb battery',
      comment: 'Lasts all week long.',
      images: [],
      verifiedPurchase: true,
      orderId: null,
      status: 'pending',
      createdAt: new Date('2026-11-26T10:00:00Z'),
    },
    {
      _id: '507f1f77bcf86cd799439952',
      productId: PRODUCT_B_ID,
      userId: USER_B_ID,
      userName: 'Babu',
      rating: 2,
      title: 'Too small',
      comment: 'Not ideal for wide desks.',
      images: [],
      verifiedPurchase: true,
      orderId: null,
      status: 'pending',
      createdAt: new Date('2026-11-25T10:00:00Z'),
    },
    {
      _id: '507f1f77bcf86cd799439953',
      productId: PRODUCT_A_ID,
      userId: USER_A_ID,
      userName: 'Champa',
      rating: 5,
      comment: 'Second pending review for Product A',
      images: [],
      verifiedPurchase: true,
      orderId: null,
      status: 'pending',
      createdAt: new Date('2026-11-24T10:00:00Z'),
    }
  );

  const page1Res = await fetch(
    `${baseUrl}/api/reviews/admin/list?status=pending&rating=5&page=1&limit=1`,
    { headers: { Authorization: `Bearer ${adminToken}` } }
  );
  assert.equal(page1Res.status, 200);
  const page1Body = (await page1Res.json()) as {
    reviews: FakeReviewDoc[];
    total: number;
    page: number;
    totalPages: number;
  };
  assert.equal(page1Body.reviews.length, 1);
  assert.equal(page1Body.total, 2);
  assert.equal(page1Body.totalPages, 2);
  assert.equal(page1Body.reviews[0].userName, 'Anika');

  const skuSearchRes = await fetch(
    `${baseUrl}/api/reviews/admin/list?status=pending&q=SKU-PRODB`,
    { headers: { Authorization: `Bearer ${adminToken}` } }
  );
  assert.equal(skuSearchRes.status, 200);
  const skuBody = (await skuSearchRes.json()) as { reviews: FakeReviewDoc[]; total: number };
  assert.equal(skuBody.total, 1);
  assert.equal(skuBody.reviews[0].userName, 'Babu');
});

