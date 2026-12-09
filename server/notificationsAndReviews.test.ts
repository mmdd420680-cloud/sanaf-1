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
import ordersRoutes from '../server/src/modules/orders/orders.routes.ts';
import reviewsRoutes from '../server/src/modules/reviews/reviews.routes.ts';
import { RoleDefinitionModel, UserModel } from '../server/src/modules/users/user.model.ts';
import { emitAdminNotification } from '../server/src/services/adminNotification.service.ts';

interface FakeNotification {
  _id: string;
  type: string;
  title: string;
  message: string;
  targetPath?: string;
  entityType?: string;
  entityId?: string;
  dedupKey?: string;
  isRead: boolean;
  readAt?: Date;
  readBy?: string;
  createdAt: Date;
}

interface FakeUser {
  _id: string;
  name: string;
  email: string;
  role: 'customer' | 'catalog_manager' | 'customer_support' | 'super_admin';
  isActive: boolean;
  tokenVersion: number;
}

const VALID_PRODUCT_ID = '507f1f77bcf86cd799439101';
const VALID_CUST_DELIVERED_ID = '507f1f77bcf86cd799439102';
const VALID_CUST_PARTIAL_REFUND_ID = '507f1f77bcf86cd799439103';
const VALID_CUST_NO_ORDER_ID = '507f1f77bcf86cd799439104';
const VALID_STAFF_PM_ID = '507f1f77bcf86cd799439105';
const VALID_ORDER_1_ID = '507f1f77bcf86cd799439106';
const VALID_ORDER_2_ID = '507f1f77bcf86cd799439107';

const fakeUsers = new Map<string, FakeUser>();
const fakeNotifications: FakeNotification[] = [];
const fakeReviews: Array<{
  _id: string;
  productId: unknown;
  userId: unknown;
  userName: string;
  rating: number;
  title?: string;
  comment: string;
  images: unknown[];
  verifiedPurchase: boolean;
  orderId: string;
  status: string;
  createdAt: Date;
}> = [];
let fakeOrders: Array<{
  _id: string;
  userId: string;
  orderStatus: string;
  deliveredAt: Date | null;
  items: Array<{ productId: string }>;
}> = [];

function resetFixtures() {
  fakeUsers.clear();
  fakeUsers.set(VALID_CUST_DELIVERED_ID, {
    _id: VALID_CUST_DELIVERED_ID,
    name: 'Delivered Buyer',
    email: 'buyer@novara.test',
    role: 'customer',
    isActive: true,
    tokenVersion: 1,
  });
  fakeUsers.set(VALID_CUST_PARTIAL_REFUND_ID, {
    _id: VALID_CUST_PARTIAL_REFUND_ID,
    name: 'Partial Refund Buyer',
    email: 'partial@novara.test',
    role: 'customer',
    isActive: true,
    tokenVersion: 1,
  });
  fakeUsers.set(VALID_CUST_NO_ORDER_ID, {
    _id: VALID_CUST_NO_ORDER_ID,
    name: 'Window Shopper',
    email: 'shopper@novara.test',
    role: 'customer',
    isActive: true,
    tokenVersion: 1,
  });
  fakeUsers.set(VALID_STAFF_PM_ID, {
    _id: VALID_STAFF_PM_ID,
    name: 'Catalog Manager',
    email: 'catalog@novara.test',
    role: 'catalog_manager',
    isActive: true,
    tokenVersion: 1,
  });

  fakeNotifications.length = 0;
  fakeNotifications.push(
    {
      _id: '507f1f77bcf86cd799439201',
      type: 'new_order',
      title: 'New Order · NV-1001',
      message: 'BDT 1,500 placed',
      targetPath: '/admin/orders',
      isRead: false,
      createdAt: new Date('2026-11-26T08:00:00Z'),
    },
    {
      _id: '507f1f77bcf86cd799439202',
      type: 'customer_registered',
      title: 'New Customer Registered',
      message: 'Amina joined',
      targetPath: '/admin/customers',
      isRead: false,
      createdAt: new Date('2026-11-26T09:00:00Z'),
    },
    {
      _id: '507f1f77bcf86cd799439203',
      type: 'low_stock',
      title: 'Low Stock · Sony XM5',
      message: '2 left in stock',
      targetPath: '/admin/inventory',
      isRead: true,
      createdAt: new Date('2026-11-26T07:00:00Z'),
    }
  );

  fakeReviews.length = 0;
  fakeReviews.push({
    _id: '507f1f77bcf86cd799439301',
    productId: {
      _id: VALID_PRODUCT_ID,
      name: 'Sony WH-1000XM5',
      slug: 'sony-wh-1000xm5',
      images: [{ url: 'https://cdn.example/sony.jpg' }],
    },
    userId: { _id: '507f1f77bcf86cd799439109', name: 'Old Approved Reviewer', avatarUrl: 'https://cdn.example/u.jpg' },
    userName: 'Old Approved Reviewer',
    rating: 5,
    comment: 'Superb ANC and clear microphone.',
    images: [],
    verifiedPurchase: true,
    orderId: '507f1f77bcf86cd799439399',
    status: 'approved',
    createdAt: new Date('2026-11-25T10:00:00Z'),
  });

  fakeOrders = [
    {
      _id: VALID_ORDER_1_ID,
      userId: VALID_CUST_DELIVERED_ID,
      orderStatus: 'delivered',
      deliveredAt: new Date('2026-11-24T10:00:00Z'),
      items: [{ productId: VALID_PRODUCT_ID }],
    },
    {
      _id: VALID_ORDER_2_ID,
      userId: VALID_CUST_PARTIAL_REFUND_ID,
      orderStatus: 'partially_refunded',
      deliveredAt: new Date('2026-11-24T12:00:00Z'),
      items: [{ productId: VALID_PRODUCT_ID }],
    },
    {
      _id: '507f1f77bcf86cd799439108',
      userId: VALID_CUST_NO_ORDER_ID,
      orderStatus: 'pending',
      deliveredAt: null,
      items: [{ productId: VALID_PRODUCT_ID }],
    },
  ];
}

let server: ReturnType<express.Express['listen']>;
let baseUrl = '';

const originalReadyStateDescriptor = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState');
const originals = {
  userFindById: UserModel.findById,
  roleFindOne: RoleDefinitionModel.findOne,
  notifFind: AdminNotificationModel.find,
  notifFindOne: AdminNotificationModel.findOne,
  notifCount: AdminNotificationModel.countDocuments,
  notifCreate: AdminNotificationModel.create,
  notifFindByIdAndUpdate: AdminNotificationModel.findByIdAndUpdate,
  notifUpdateMany: AdminNotificationModel.updateMany,
  productFindById: ProductModel.findById,
  reviewFind: ReviewModel.find,
  reviewFindOne: ReviewModel.findOne,
  reviewCreate: ReviewModel.create,
  orderFindOne: OrderModel.findOne,
};

function matchesOrderFilter(
  order: (typeof fakeOrders)[number],
  query: Record<string, unknown>
): boolean {
  if (query.userId && String(order.userId) !== String(query.userId)) return false;
  if (query['items.productId'] && !order.items.some((i) => String(i.productId) === String(query['items.productId']))) {
    return false;
  }
  if (Array.isArray(query.$or)) {
    const ok = query.$or.some((clause: Record<string, unknown>) => {
      if (clause.orderStatus && order.orderStatus !== clause.orderStatus) return false;
      if (clause.deliveredAt && typeof clause.deliveredAt === 'object' && '$ne' in clause.deliveredAt) {
        if (order.deliveredAt === null) return false;
      }
      return true;
    });
    if (!ok) return false;
  }
  return true;
}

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

  (AdminNotificationModel as unknown as Record<string, unknown>).find = (filter: { isRead?: boolean } = {}) => {
    let items = [...fakeNotifications].filter((n) =>
      typeof filter.isRead === 'boolean' ? n.isRead === filter.isRead : true
    );
    let skipN = 0;
    let limitN = items.length;
    const chain = {
      sort() {
        items = items.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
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
      lean: async () => items.slice(skipN, skipN + limitN),
    };
    return chain;
  };

  (AdminNotificationModel as unknown as Record<string, unknown>).findOne = (filter: {
    dedupKey?: string;
    isRead?: boolean;
  }) => ({
    lean: async () =>
      fakeNotifications.find(
        (n) =>
          (!filter.dedupKey || n.dedupKey === filter.dedupKey) &&
          (typeof filter.isRead !== 'boolean' || n.isRead === filter.isRead)
      ) || null,
  });

  (AdminNotificationModel as unknown as Record<string, unknown>).countDocuments = async (
    filter: { isRead?: boolean } = {}
  ) =>
    fakeNotifications.filter((n) =>
      typeof filter.isRead === 'boolean' ? n.isRead === filter.isRead : true
    ).length;

  (AdminNotificationModel as unknown as Record<string, unknown>).create = async (
    doc: Record<string, unknown> | Array<Record<string, unknown>>
  ) => {
    const payload = Array.isArray(doc) ? doc[0] : doc;
    const created: FakeNotification = {
      _id: `507f1f77bcf86cd799439${String(fakeNotifications.length + 210)}`,
      type: String(payload.type || 'new_order'),
      title: String(payload.title || ''),
      message: String(payload.message || ''),
      targetPath: payload.targetPath ? String(payload.targetPath) : undefined,
      entityType: payload.entityType ? String(payload.entityType) : undefined,
      entityId: payload.entityId ? String(payload.entityId) : undefined,
      dedupKey: payload.dedupKey ? String(payload.dedupKey) : undefined,
      isRead: false,
      createdAt: new Date(),
    };
    fakeNotifications.push(created);
    return created;
  };

  (AdminNotificationModel as unknown as Record<string, unknown>).findByIdAndUpdate = async (
    id: string,
    update: { isRead?: boolean; readAt?: Date; readBy?: string }
  ) => {
    const item = fakeNotifications.find((n) => n._id === String(id));
    if (!item) return null;
    if (typeof update.isRead === 'boolean') item.isRead = update.isRead;
    if (update.readAt) item.readAt = update.readAt;
    if (update.readBy) item.readBy = String(update.readBy);
    return item;
  };

  (AdminNotificationModel as unknown as Record<string, unknown>).updateMany = async () => {
    for (const n of fakeNotifications) {
      n.isRead = true;
    }
    return { modifiedCount: fakeNotifications.length };
  };

  (ProductModel as unknown as Record<string, unknown>).findById = async (id: string) =>
    String(id) === VALID_PRODUCT_ID
      ? { _id: VALID_PRODUCT_ID, name: 'Sony WH-1000XM5', status: 'published' }
      : null;

  (ReviewModel as unknown as Record<string, unknown>).findOne = (filter: {
    productId?: string;
    userId?: string;
  }) => {
    const found =
      fakeReviews.find(
        (r) =>
          String((r.productId as { _id?: unknown })?._id || r.productId) === String(filter.productId) &&
          String((r.userId as { _id?: unknown })?._id || r.userId) === String(filter.userId)
      ) || null;
    return {
      lean: async () => found,
      then: (resolve: (val: unknown) => void, reject?: (err: unknown) => void) =>
        Promise.resolve(found).then(resolve, reject),
    };
  };

  (ReviewModel as unknown as Record<string, unknown>).find = (filter: { status?: string } = {}) => {
    const matched = fakeReviews.filter((r) => (!filter.status ? true : r.status === filter.status));
    const chain = {
      sort() {
        return chain;
      },
      limit() {
        return chain;
      },
      populate() {
        return chain;
      },
      lean: async () => matched,
    };
    return chain;
  };

  (ReviewModel as unknown as Record<string, unknown>).create = async (payload: Record<string, unknown>) => {
    const created = {
      _id: `507f1f77bcf86cd799439${String(fakeReviews.length + 310)}`,
      productId: payload.productId,
      userId: payload.userId,
      userName: String(payload.userName || 'Customer'),
      rating: Number(payload.rating || 5),
      title: payload.title ? String(payload.title) : undefined,
      comment: String(payload.comment || ''),
      images: [],
      verifiedPurchase: Boolean(payload.verifiedPurchase),
      orderId: String(payload.orderId || ''),
      status: String(payload.status || 'pending'),
      createdAt: new Date(),
    };
    fakeReviews.push(created);
    return created;
  };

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

  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use('/api/orders', ordersRoutes);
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
  AdminNotificationModel.find = originals.notifFind;
  AdminNotificationModel.findOne = originals.notifFindOne;
  AdminNotificationModel.countDocuments = originals.notifCount;
  AdminNotificationModel.create = originals.notifCreate;
  AdminNotificationModel.findByIdAndUpdate = originals.notifFindByIdAndUpdate;
  AdminNotificationModel.updateMany = originals.notifUpdateMany;
  ProductModel.findById = originals.productFindById;
  ReviewModel.find = originals.reviewFind;
  ReviewModel.findOne = originals.reviewFindOne;
  ReviewModel.create = originals.reviewCreate;
  OrderModel.findOne = originals.orderFindOne;

  if (originalReadyStateDescriptor) {
    Object.defineProperty(mongoose.connection, 'readyState', originalReadyStateDescriptor);
  } else {
    delete (mongoose.connection as unknown as Record<string, unknown>).readyState;
  }

  await new Promise<void>((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
});

test('GET /api/orders/admin/notifications enforces dashboard:view RBAC, paginates, and supports mark read / read-all', async () => {
  resetFixtures();
  const unauthRes = await fetch(`${baseUrl}/api/orders/admin/notifications`);
  assert.equal(unauthRes.status, 401);

  const custToken = signAuthToken(VALID_CUST_DELIVERED_ID, 'customer', 1, 3600);
  const custRes = await fetch(`${baseUrl}/api/orders/admin/notifications`, {
    headers: { Authorization: `Bearer ${custToken}` },
  });
  assert.equal(custRes.status, 403);

  // Non-order staff role (catalog_manager) has dashboard:view permission
  const pmToken = signAuthToken(VALID_STAFF_PM_ID, 'catalog_manager', 1, 3600);
  const page1Res = await fetch(`${baseUrl}/api/orders/admin/notifications?page=1&limit=2`, {
    headers: { Authorization: `Bearer ${pmToken}` },
  });
  assert.equal(page1Res.status, 200);
  const page1 = (await page1Res.json()) as {
    notifications: Array<{ _id: string }>;
    unreadCount: number;
    total: number;
    page: number;
    totalPages: number;
    hasMore: boolean;
  };
  assert.equal(page1.notifications.length, 2);
  assert.equal(page1.unreadCount, 2);
  assert.equal(page1.total, 3);
  assert.equal(page1.totalPages, 2);
  assert.equal(page1.hasMore, true);

  const markOneRes = await fetch(
    `${baseUrl}/api/orders/admin/notifications/507f1f77bcf86cd799439201/read`,
    {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${pmToken}` },
    }
  );
  assert.equal(markOneRes.status, 200);
  const markOneBody = (await markOneRes.json()) as { unreadCount: number };
  assert.equal(markOneBody.unreadCount, 1);

  const markAllRes = await fetch(`${baseUrl}/api/orders/admin/notifications/read-all`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${pmToken}` },
  });
  assert.equal(markAllRes.status, 200);
  const markAllBody = (await markAllRes.json()) as { unreadCount: number };
  assert.equal(markAllBody.unreadCount, 0);
});

test('emitAdminNotification deduplicates unread notifications by dedupKey', async () => {
  resetFixtures();
  const initialLen = fakeNotifications.length;

  await emitAdminNotification({
    type: 'low_stock',
    title: 'Low Stock · SKU-1',
    message: '3 left',
    dedupKey: 'low_stock:SKU-1',
    targetPath: '/admin/inventory',
  });
  assert.equal(fakeNotifications.length, initialLen + 1);

  await emitAdminNotification({
    type: 'low_stock',
    title: 'Low Stock · SKU-1',
    message: '2 left',
    dedupKey: 'low_stock:SKU-1',
    targetPath: '/admin/inventory',
  });
  assert.equal(fakeNotifications.length, initialLen + 1);
});

test('product review eligibility & submission allow delivered & delivered partially_refunded orders, block pending orders/duplicates, and emit admin alert', async () => {
  resetFixtures();
  const shopperToken = signAuthToken(VALID_CUST_NO_ORDER_ID, 'customer', 1, 3600);
  const deliveredToken = signAuthToken(VALID_CUST_DELIVERED_ID, 'customer', 1, 3600);
  const partialToken = signAuthToken(VALID_CUST_PARTIAL_REFUND_ID, 'customer', 1, 3600);

  // Pending order customer is NOT eligible
  const shopperElig = await fetch(
    `${baseUrl}/api/reviews/product/${VALID_PRODUCT_ID}/eligibility`,
    { headers: { Authorization: `Bearer ${shopperToken}` } }
  );
  assert.equal(shopperElig.status, 200);
  assert.equal(((await shopperElig.json()) as { canReview: boolean }).canReview, false);

  const blockedSubmit = await fetch(`${baseUrl}/api/reviews`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${shopperToken}`,
    },
    body: JSON.stringify({
      productId: VALID_PRODUCT_ID,
      rating: 5,
      comment: 'Trying to review an undelivered order.',
    }),
  });
  assert.equal(blockedSubmit.status, 403);

  // Delivered order customer IS eligible and emits review_submitted notification
  const deliveredBeforeNotifs = fakeNotifications.length;
  const okSubmit = await fetch(`${baseUrl}/api/reviews`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${deliveredToken}`,
    },
    body: JSON.stringify({
      productId: VALID_PRODUCT_ID,
      rating: 5,
      comment: 'Arrived on time and sounds great!',
    }),
  });
  assert.equal(okSubmit.status, 201);
  // Wait a tick for void emitAdminNotification
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(fakeNotifications.length, deliveredBeforeNotifs + 1);
  assert.equal(fakeNotifications[fakeNotifications.length - 1].type, 'review_submitted');

  // Duplicate review by same user is blocked with 409
  const dupSubmit = await fetch(`${baseUrl}/api/reviews`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${deliveredToken}`,
    },
    body: JSON.stringify({
      productId: VALID_PRODUCT_ID,
      rating: 4,
      comment: 'Duplicate submission attempt.',
    }),
  });
  assert.equal(dupSubmit.status, 409);

  // Customer whose delivered order later became partially_refunded is still eligible
  const partialElig = await fetch(
    `${baseUrl}/api/reviews/product/${VALID_PRODUCT_ID}/eligibility`,
    { headers: { Authorization: `Bearer ${partialToken}` } }
  );
  assert.equal(partialElig.status, 200);
  assert.equal(((await partialElig.json()) as { canReview: boolean }).canReview, true);

  // Featured endpoint returns productId.imageUrl and no pending reviews
  const featuredRes = await fetch(`${baseUrl}/api/reviews/featured`);
  assert.equal(featuredRes.status, 200);
  const featuredBody = (await featuredRes.json()) as {
    reviews: Array<{ productId?: { imageUrl?: string } | null }>;
  };
  assert.equal(featuredBody.reviews.length, 1);
  assert.equal(featuredBody.reviews[0].productId?.imageUrl, 'https://cdn.example/sony.jpg');
});

test('GET /api/reviews/featured filters out draft-product reviews and still returns 4 latest published reviews', async () => {
  resetFixtures();
  // Add 2 newer approved reviews on draft/archived products plus 3 more published ones
  fakeReviews.push(
    {
      _id: '507f1f77bcf86cd799439310',
      productId: { _id: 'p-draft', name: 'Hidden Draft', slug: 'hidden-draft', status: 'draft' },
      userId: { _id: 'u1', name: 'Draft Buyer' },
      userName: 'Draft Buyer',
      rating: 5,
      comment: 'Should not show publicly on homepage.',
      images: [],
      verifiedPurchase: true,
      orderId: 'o1',
      status: 'approved',
      createdAt: new Date('2026-11-27T12:00:00Z'),
    },
    {
      _id: '507f1f77bcf86cd799439311',
      productId: { _id: VALID_PRODUCT_ID, name: 'Sony WH-1000XM5', slug: 'sony-wh-1000xm5', status: 'published' },
      userId: { _id: 'u2', name: 'Nusrat' },
      userName: 'Nusrat',
      rating: 5,
      comment: 'Crystal clear sound.',
      images: [{ url: 'https://cdn.example/review-nusrat.jpg' }],
      verifiedPurchase: true,
      orderId: 'o2',
      status: 'approved',
      createdAt: new Date('2026-11-26T12:00:00Z'),
    },
    {
      _id: '507f1f77bcf86cd799439312',
      productId: { _id: VALID_PRODUCT_ID, name: 'Sony WH-1000XM5', slug: 'sony-wh-1000xm5', status: 'published' },
      userId: { _id: 'u3', name: 'Karim' },
      userName: 'Karim',
      rating: 4,
      comment: 'Comfortable fit.',
      images: [],
      verifiedPurchase: true,
      orderId: 'o3',
      status: 'approved',
      createdAt: new Date('2026-11-26T11:00:00Z'),
    },
    {
      _id: '507f1f77bcf86cd799439313',
      productId: { _id: VALID_PRODUCT_ID, name: 'Sony WH-1000XM5', slug: 'sony-wh-1000xm5', status: 'published' },
      userId: { _id: 'u4', name: 'Tania' },
      userName: 'Tania',
      rating: 5,
      comment: 'Fast delivery in Dhaka.',
      images: [],
      verifiedPurchase: true,
      orderId: 'o4',
      status: 'approved',
      createdAt: new Date('2026-11-26T10:00:00Z'),
    }
  );

  const res = await fetch(`${baseUrl}/api/reviews/featured`);
  assert.equal(res.status, 200);
  const body = (await res.json()) as {
    reviews: Array<{ _id: string; userName: string; imageUrl?: string }>;
  };
  assert.equal(body.reviews.length, 4);
  assert.equal(body.reviews.some((r) => r.userName === 'Draft Buyer'), false);
  assert.equal(body.reviews[0].userName, 'Nusrat');
  assert.equal(body.reviews[0].imageUrl, 'https://cdn.example/review-nusrat.jpg');
});

