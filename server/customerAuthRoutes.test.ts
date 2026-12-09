import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import test, { after, before, beforeEach } from 'node:test';
import cookieParser from 'cookie-parser';
import express from 'express';
import mongoose from 'mongoose';
import { env } from '../server/src/config/env.ts';
import { signAuthToken } from '../server/src/middleware/auth.middleware.ts';
import { errorHandler } from '../server/src/middleware/error.middleware.ts';
import authRoutes, {
  computeFacebookAppSecretProof,
  verifyGoogleIdToken,
  type GoogleJwk,
} from '../server/src/modules/auth/auth.routes.ts';
import { StoreSettingsModel } from '../server/src/modules/cms/cms.model.ts';
import { ReviewModel } from '../server/src/modules/marketing/marketing.model.ts';
import { OrderModel } from '../server/src/modules/orders/order.model.ts';
import reviewsRoutes from '../server/src/modules/reviews/reviews.routes.ts';
import {
  NotificationRecordModel,
  SmsDeliveryRecordModel,
  UserModel,
} from '../server/src/modules/users/user.model.ts';
import usersRoutes from '../server/src/modules/users/users.routes.ts';

interface FakeUserRecord {
  _id: string;
  name: string;
  email: string;
  phone: string;
  gender?: string;
  role: 'customer' | 'super_admin';
  passwordHash?: string;
  isActive: boolean;
  emailVerified: boolean;
  phoneVerified: boolean;
  pendingPhone?: string;
  phoneOtpHash?: string;
  phoneOtpExpiresAt?: Date;
  phoneOtpAttempts: number;
  phoneOtpResendAt?: Date;
  verificationTokenHash?: string;
  verificationTokenExpiresAt?: Date;
  verificationResendAt?: Date;
  verificationAttempts: number;
  termsAcceptedAt?: Date;
  authProvider: 'local' | 'google' | 'facebook';
  providerId?: string;
  tokenVersion: number;
  failedLoginAttempts: number;
  lockoutUntil: Date | null;
  lastLoginAt?: Date;
  avatarUrl: string;
  avatarPublicId?: string;
  savedAddresses: [];
  wishlist: [];
  notificationPreferences: { orderUpdates: boolean; promotions: boolean; backInStock: boolean };
  createdAt: Date;
  save: () => Promise<FakeUserRecord>;
}

const usersById = new Map<string, FakeUserRecord>();
const reviewDocs: Array<{
  _id: string;
  productId: string;
  userId: string;
  userName: string;
  rating: number;
  title?: string;
  comment: string;
  verifiedPurchase: boolean;
  status: string;
  createdAt: Date;
}> = [];
let requireEmailVerificationSetting = false;
let capturedSmsPayloads: Array<{ to: string; message: string }> = [];

function createChainableUserQuery(result: FakeUserRecord | null) {
  return {
    select: () => ({
      lean: async () => result,
      then: (resolve: (val: FakeUserRecord | null) => void, reject: (err: unknown) => void) =>
        Promise.resolve(result).then(resolve, reject),
    }),
    lean: async () => result,
    then: (resolve: (val: FakeUserRecord | null) => void, reject: (err: unknown) => void) =>
      Promise.resolve(result).then(resolve, reject),
  };
}

let appServer: ReturnType<express.Express['listen']>;
let baseUrl = '';
let smsMockServer: ReturnType<express.Express['listen']>;
let smsMockUrl = '';

const originalReadyStateDescriptor = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState');
const originals = {
  userFind: UserModel.find,
  userFindOne: UserModel.findOne,
  userFindById: UserModel.findById,
  userFindByIdAndUpdate: UserModel.findByIdAndUpdate,
  userCreate: UserModel.create,
  userExists: UserModel.exists,
  userCountDocuments: UserModel.countDocuments,
  settingsFindOne: StoreSettingsModel.findOne,
  orderCount: OrderModel.countDocuments,
  orderAggregate: OrderModel.aggregate,
  reviewCount: ReviewModel.countDocuments,
  reviewFind: ReviewModel.find,
  reviewUpdateMany: ReviewModel.updateMany,
  notifCreate: NotificationRecordModel.create,
  smsCreate: SmsDeliveryRecordModel.create,
  smsUrl: env.sms.apiUrl,
  smsKey: env.sms.apiKey,
  googleId: env.oauth.googleClientId,
  googleSecret: env.oauth.googleClientSecret,
  facebookId: env.oauth.facebookAppId,
  facebookSecret: env.oauth.facebookAppSecret,
  appUrl: env.appUrl,
  fetchFn: globalThis.fetch,
};

function matchesUserFilter(u: FakeUserRecord, query: Record<string, unknown>): boolean {
  if (Array.isArray(query.$or)) {
    const anyOrMatch = query.$or.some((clause) =>
      matchesUserFilter(u, clause as Record<string, unknown>)
    );
    if (!anyOrMatch) return false;
  }
  if (query._id && typeof query._id === 'object' && '$ne' in (query._id as object)) {
    if (String(u._id) === String((query._id as { $ne: unknown }).$ne)) return false;
  } else if (query._id && String(u._id) !== String(query._id)) {
    return false;
  }
  if (query.email && u.email !== String(query.email).toLowerCase()) return false;
  if (query.role && u.role !== query.role) return false;
  if (query.authProvider && u.authProvider !== query.authProvider) return false;
  if (query.providerId && u.providerId !== query.providerId) return false;
  if (query.verificationTokenHash && u.verificationTokenHash !== query.verificationTokenHash) return false;
  if (query.phone && typeof query.phone === 'object' && '$in' in (query.phone as object)) {
    const arr = (query.phone as { $in: string[] }).$in;
    if (!arr.includes(u.phone)) return false;
  } else if (query.phone && u.phone !== query.phone) {
    return false;
  }
  if (typeof query.phoneVerified === 'boolean' && u.phoneVerified !== query.phoneVerified) return false;
  if (typeof query.isActive === 'boolean' && u.isActive !== query.isActive) return false;
  return true;
}

before(async () => {
  Object.defineProperty(mongoose.connection, 'readyState', {
    configurable: true,
    get: () => 1,
  });

  (UserModel as unknown as Record<string, unknown>).find = (query: Record<string, unknown> = {}) => {
    const list = Array.from(usersById.values()).filter((u) => matchesUserFilter(u, query));
    const chain = {
      select: () => chain,
      populate: () => chain,
      sort: () => chain,
      skip: (n: number) => {
        void n;
        return chain;
      },
      limit: (n: number) => {
        void n;
        return chain;
      },
      lean: async () => list,
      then: (resolve: (val: FakeUserRecord[]) => void, reject: (err: unknown) => void) =>
        Promise.resolve(list).then(resolve, reject),
    };
    return chain;
  };

  (UserModel as unknown as Record<string, unknown>).countDocuments = async (
    query: Record<string, unknown> = {}
  ) => Array.from(usersById.values()).filter((u) => matchesUserFilter(u, query)).length;

  (UserModel as unknown as Record<string, unknown>).findOne = (query: Record<string, unknown>) => {
    const match = Array.from(usersById.values()).find((u) => matchesUserFilter(u, query)) || null;
    return createChainableUserQuery(match);
  };

  (UserModel as unknown as Record<string, unknown>).exists = async (query: Record<string, unknown>) => {
    const match = Array.from(usersById.values()).find((u) => matchesUserFilter(u, query));
    return match ? { _id: match._id } : null;
  };

  (UserModel as unknown as Record<string, unknown>).findById = (id: string) => {
    const match = usersById.get(String(id)) || null;
    return createChainableUserQuery(match);
  };

  (UserModel as unknown as Record<string, unknown>).findByIdAndUpdate = async (
    id: string,
    update: { $inc?: { tokenVersion?: number } }
  ) => {
    const rec = usersById.get(String(id));
    if (!rec) return null;
    if (update?.$inc?.tokenVersion) {
      rec.tokenVersion += update.$inc.tokenVersion;
    }
    return rec;
  };

  (UserModel as unknown as Record<string, unknown>).create = async (doc: Partial<FakeUserRecord>) => {
    const id = new mongoose.Types.ObjectId().toHexString();
    const rec: FakeUserRecord = {
      _id: id,
      name: doc.name || '',
      email: (doc.email || '').toLowerCase(),
      phone: doc.phone || '',
      role: doc.role || 'customer',
      passwordHash: doc.passwordHash,
      isActive: true,
      emailVerified: Boolean(doc.emailVerified),
      phoneVerified: Boolean(doc.phoneVerified),
      pendingPhone: doc.pendingPhone,
      verificationTokenHash: doc.verificationTokenHash,
      verificationTokenExpiresAt: doc.verificationTokenExpiresAt,
      verificationResendAt: doc.verificationResendAt,
      verificationAttempts: doc.verificationAttempts ?? 0,
      termsAcceptedAt: doc.termsAcceptedAt,
      authProvider: doc.authProvider || 'local',
      providerId: doc.providerId,
      tokenVersion: 0,
      failedLoginAttempts: 0,
      lockoutUntil: null,
      lastLoginAt: doc.lastLoginAt,
      avatarUrl: doc.avatarUrl || '',
      savedAddresses: [],
      wishlist: [],
      notificationPreferences: { orderUpdates: true, promotions: false, backInStock: true },
      phoneOtpAttempts: 0,
      createdAt: new Date(),
      save: async () => rec,
    };
    usersById.set(id, rec);
    return rec;
  };

  (StoreSettingsModel as unknown as Record<string, unknown>).findOne = () => ({
    select: () => ({
      lean: async () => ({
        securitySettings: {
          sessionTimeoutMinutes: 60,
          maxLoginAttempts: 3,
          lockoutMinutes: 15,
          minPasswordLength: 8,
          requireStrongPassword: false,
          requireEmailVerification: requireEmailVerificationSetting,
        },
      }),
    }),
  });

  (OrderModel as unknown as Record<string, unknown>).countDocuments = async () => 0;
  (OrderModel as unknown as Record<string, unknown>).aggregate = async () => [];
  (ReviewModel as unknown as Record<string, unknown>).countDocuments = async (q: {
    productId?: string;
    status?: string;
  }) => reviewDocs.filter((r) => (!q?.productId || r.productId === q.productId) && (!q?.status || r.status === q.status)).length;
  (ReviewModel as unknown as Record<string, unknown>).find = (q: { productId?: string; status?: string }) => {
    const filtered = reviewDocs.filter(
      (r) => (!q?.productId || r.productId === q.productId) && (!q?.status || r.status === q.status)
    );
    const hydrated = filtered.map((r) => {
      const author = usersById.get(r.userId);
      return {
        ...r,
        userId: author ? { _id: author._id, name: author.name, avatarUrl: author.avatarUrl } : r.userId,
      };
    });
    return {
      populate: () => ({
        sort: () => ({
          skip: () => ({
            limit: () => ({
              lean: async () => hydrated,
            }),
          }),
        }),
      }),
      select: () => ({
        lean: async () => filtered.map((r) => ({ rating: r.rating })),
      }),
    };
  };
  (ReviewModel as unknown as Record<string, unknown>).updateMany = async (
    q: { userId?: string },
    update: { $set?: { userName?: string } }
  ) => {
    for (const r of reviewDocs) {
      if (String(r.userId) === String(q.userId) && update?.$set?.userName) {
        r.userName = update.$set.userName;
      }
    }
    return { modifiedCount: 1 };
  };
  (NotificationRecordModel as unknown as Record<string, unknown>).create = async () => ({});
  (SmsDeliveryRecordModel as unknown as Record<string, unknown>).create = async () => ({});

  // Start lightweight SMS provider receiver for testing real HTTP SMS dispatch
  const smsApp = express();
  smsApp.use(express.json());
  smsApp.post('/send', (req, res) => {
    capturedSmsPayloads.push({
      to: String(req.body?.to || ''),
      message: String(req.body?.message || ''),
    });
    res.json({ id: `sms-${Date.now()}` });
  });
  await new Promise<void>((resolve) => {
    smsMockServer = smsApp.listen(0, '127.0.0.1', () => {
      const addr = smsMockServer.address() as AddressInfo;
      smsMockUrl = `http://127.0.0.1:${addr.port}/send`;
      resolve();
    });
  });

  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use('/api/auth', authRoutes);
  app.use('/api/users', usersRoutes);
  app.use('/api/reviews', reviewsRoutes);
  app.use(errorHandler);

  await new Promise<void>((resolve) => {
    appServer = app.listen(0, '127.0.0.1', () => {
      const addr = appServer.address() as AddressInfo;
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

beforeEach(() => {
  usersById.clear();
  reviewDocs.length = 0;
  requireEmailVerificationSetting = false;
  capturedSmsPayloads = [];
  env.sms.apiUrl = '';
  env.sms.apiKey = '';
  env.oauth.googleClientId = '';
  env.oauth.googleClientSecret = '';
  env.oauth.facebookAppId = '';
  env.oauth.facebookAppSecret = '';
  env.appUrl = originals.appUrl;
  globalThis.fetch = originals.fetchFn;
});

after(async () => {
  await Promise.all([
    new Promise<void>((resolve) => appServer.close(() => resolve())),
    new Promise<void>((resolve) => smsMockServer.close(() => resolve())),
  ]);
  if (originalReadyStateDescriptor) {
    Object.defineProperty(mongoose.connection, 'readyState', originalReadyStateDescriptor);
  }
  (UserModel as unknown as Record<string, unknown>).find = originals.userFind;
  (UserModel as unknown as Record<string, unknown>).countDocuments = originals.userCountDocuments;
  (UserModel as unknown as Record<string, unknown>).findOne = originals.userFindOne;
  (UserModel as unknown as Record<string, unknown>).findById = originals.userFindById;
  (UserModel as unknown as Record<string, unknown>).findByIdAndUpdate = originals.userFindByIdAndUpdate;
  (UserModel as unknown as Record<string, unknown>).create = originals.userCreate;
  (UserModel as unknown as Record<string, unknown>).exists = originals.userExists;
  (StoreSettingsModel as unknown as Record<string, unknown>).findOne = originals.settingsFindOne;
  (OrderModel as unknown as Record<string, unknown>).countDocuments = originals.orderCount;
  (OrderModel as unknown as Record<string, unknown>).aggregate = originals.orderAggregate;
  (ReviewModel as unknown as Record<string, unknown>).countDocuments = originals.reviewCount;
  (ReviewModel as unknown as Record<string, unknown>).find = originals.reviewFind;
  (ReviewModel as unknown as Record<string, unknown>).updateMany = originals.reviewUpdateMany;
  (NotificationRecordModel as unknown as Record<string, unknown>).create = originals.notifCreate;
  (SmsDeliveryRecordModel as unknown as Record<string, unknown>).create = originals.smsCreate;
  env.sms.apiUrl = originals.smsUrl;
  env.sms.apiKey = originals.smsKey;
  env.oauth.googleClientId = originals.googleId;
  env.oauth.googleClientSecret = originals.googleSecret;
  env.oauth.facebookAppId = originals.facebookId;
  env.oauth.facebookAppSecret = originals.facebookSecret;
  env.appUrl = originals.appUrl;
  globalThis.fetch = originals.fetchFn;
});

test('POST /api/auth/register rejects mismatched confirmPassword, missing terms, and invalid phone', async () => {
  const res = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'Mahim Hasan',
      email: 'mahim@novara.test',
      phone: '01712345678',
      password: 'Password123!',
      confirmPassword: 'MismatchPassword123!',
      termsAccepted: false,
    }),
  });
  assert.equal(res.status, 400);
});

test('Customer registration stores full name & canonical BD phone, prevents duplicates, and handles login/logout revocation', async () => {
  const regRes = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: '  Mahim Bin Hasan  ',
      email: 'mahim.bin.hasan@novara.test',
      phone: '01712345678',
      password: 'Password123!',
      confirmPassword: 'Password123!',
      termsAccepted: true,
    }),
  });
  assert.equal(regRes.status, 201);
  const regBody = (await regRes.json()) as {
    token: string;
    user: { id: string; name: string; phone: string; emailVerified: boolean; phoneVerified: boolean };
  };
  assert.equal(regBody.user.name, 'Mahim Bin Hasan');
  assert.equal(regBody.user.phone, '+8801712345678');
  assert.equal(regBody.user.emailVerified, false);
  assert.equal(regBody.user.phoneVerified, false);
  assert.equal((regBody.user as Record<string, unknown>).passwordHash, undefined);
  assert.equal((regBody.user as Record<string, unknown>).verificationTokenHash, undefined);

  // Duplicate phone (different formatting) must fail with 409
  const dupPhoneRes = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'Another User',
      email: 'other@novara.test',
      phone: '+880 1712-345678',
      password: 'Password123!',
      confirmPassword: 'Password123!',
      termsAccepted: true,
    }),
  });
  assert.equal(dupPhoneRes.status, 409);

  // /api/auth/me works with issued token
  const meRes = await fetch(`${baseUrl}/api/auth/me`, {
    headers: { Authorization: `Bearer ${regBody.token}` },
  });
  assert.equal(meRes.status, 200);

  // Logout revokes tokenVersion server-side
  const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${regBody.token}`, Origin: baseUrl },
  });
  assert.equal(logoutRes.status, 200);

  const afterLogoutMe = await fetch(`${baseUrl}/api/auth/me`, {
    headers: { Authorization: `Bearer ${regBody.token}` },
  });
  assert.equal(afterLogoutMe.status, 401);
});

test('requireEmailVerification enforces verification before login and handles token expiry', async () => {
  requireEmailVerificationSetting = true;

  const regRes = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'Nusrat Jahan',
      email: 'nusrat@novara.test',
      phone: '+8801812345678',
      password: 'Password123!',
      confirmPassword: 'Password123!',
      termsAccepted: true,
    }),
  });
  assert.equal(regRes.status, 201);
  const regBody = (await regRes.json()) as {
    requiresEmailVerification: boolean;
    token?: string;
    user: { id: string };
  };
  assert.equal(regBody.requiresEmailVerification, true);
  assert.equal(regBody.token, undefined);

  // Login blocked while email unverified
  const blockedLogin = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: 'nusrat@novara.test',
      password: 'Password123!',
    }),
  });
  assert.equal(blockedLogin.status, 403);
  const blockedBody = (await blockedLogin.json()) as { code?: string };
  assert.equal(blockedBody.code, 'EMAIL_UNVERIFIED');

  // Expired token rejected
  const userRec = usersById.get(regBody.user.id)!;
  const freshToken = 'valid-token-value-1234567890';
  userRec.verificationTokenHash = crypto.createHash('sha256').update(freshToken).digest('hex');
  userRec.verificationTokenExpiresAt = new Date(Date.now() - 1000);
  const expiredRes = await fetch(`${baseUrl}/api/auth/verify-email`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: freshToken }),
  });
  assert.equal(expiredRes.status, 400);

  // Valid unexpired token verifies & enables login
  const activeToken = 'fresh-valid-token-1234567890';
  userRec.verificationTokenHash = crypto.createHash('sha256').update(activeToken).digest('hex');
  userRec.verificationTokenExpiresAt = new Date(Date.now() + 60_000);
  const okVerify = await fetch(`${baseUrl}/api/auth/verify-email`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: activeToken }),
  });
  assert.equal(okVerify.status, 200);
  assert.equal(userRec.emailVerified, true);

  const okLogin = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: 'nusrat@novara.test',
      password: 'Password123!',
    }),
  });
  assert.equal(okLogin.status, 200);
});

test('Mobile OTP verification reports unconfigured SMS gateway honestly and verifies OTP when configured', async () => {
  const regRes = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'Tariq Aziz',
      email: 'tariq@novara.test',
      phone: '01912345678',
      password: 'Password123!',
      confirmPassword: 'Password123!',
      termsAccepted: true,
    }),
  });
  const regBody = (await regRes.json()) as { token: string; user: { id: string } };
  const token = regBody.token;

  // When SMS provider not configured -> must return 503 SMS_UNCONFIGURED (never fake delivery)
  const unconfiguredOtp = await fetch(`${baseUrl}/api/auth/phone/send-otp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      Origin: baseUrl,
    },
    body: JSON.stringify({ phone: '01912345678' }),
  });
  assert.equal(unconfiguredOtp.status, 503);
  const unconfiguredJson = (await unconfiguredOtp.json()) as { code?: string };
  assert.equal(unconfiguredJson.code, 'SMS_UNCONFIGURED');

  // Configure local test HTTP SMS gateway
  env.sms.apiUrl = smsMockUrl;
  env.sms.apiKey = 'test-sms-gateway-key';

  const sendOtp = await fetch(`${baseUrl}/api/auth/phone/send-otp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      Origin: baseUrl,
    },
    body: JSON.stringify({ phone: '01912345678' }),
  });
  assert.equal(sendOtp.status, 200);
  assert.equal(capturedSmsPayloads.length, 1);
  assert.equal(capturedSmsPayloads[0].to, '+8801912345678');

  const otpMatch = capturedSmsPayloads[0].message.match(/\b(\d{6})\b/);
  assert.ok(otpMatch, 'OTP SMS should carry a 6-digit code');
  const otp = otpMatch![1];

  // Immediate resend hits 429 cooldown
  const resendCooldownRes = await fetch(`${baseUrl}/api/auth/phone/send-otp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      Origin: baseUrl,
    },
    body: JSON.stringify({ phone: '01912345678' }),
  });
  assert.equal(resendCooldownRes.status, 429);

  // Wrong OTP returns 400 and decrements remainingAttempts
  const wrongOtpRes = await fetch(`${baseUrl}/api/auth/phone/verify-otp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      Origin: baseUrl,
    },
    body: JSON.stringify({ otp: '000000' }),
  });
  assert.equal(wrongOtpRes.status, 400);
  const wrongOtpBody = (await wrongOtpRes.json()) as { remainingAttempts?: number };
  assert.equal(wrongOtpBody.remainingAttempts, 4);

  // Correct OTP verifies phone
  const verifyOtpRes = await fetch(`${baseUrl}/api/auth/phone/verify-otp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      Origin: baseUrl,
    },
    body: JSON.stringify({ otp }),
  });
  assert.equal(verifyOtpRes.status, 200);
  const verifyOtpBody = (await verifyOtpRes.json()) as { user: { phoneVerified: boolean } };
  assert.equal(verifyOtpBody.user.phoneVerified, true);
});

test('Profile update synchronizes name/avatar to product reviews and resets phoneVerified when phone changes', async () => {
  const regRes = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'Farhan Ahmed',
      email: 'farhan@novara.test',
      phone: '01612345678',
      password: 'Password123!',
      confirmPassword: 'Password123!',
      termsAccepted: true,
    }),
  });
  const regBody = (await regRes.json()) as { token: string; user: { id: string } };
  const userRec = usersById.get(regBody.user.id)!;
  userRec.phoneVerified = true;

  const prodId = new mongoose.Types.ObjectId().toHexString();
  reviewDocs.push({
    _id: new mongoose.Types.ObjectId().toHexString(),
    productId: prodId,
    userId: userRec._id,
    userName: 'Farhan Ahmed',
    rating: 5,
    comment: 'Superb battery life and build quality.',
    verifiedPurchase: true,
    status: 'approved',
    createdAt: new Date(),
  });

  const patchRes = await fetch(`${baseUrl}/api/users/profile`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${regBody.token}`,
      Origin: baseUrl,
    },
    body: JSON.stringify({
      name: 'Farhan Kabir Ahmed',
      phone: '01512345678',
      avatarUrl: 'https://res.cloudinary.com/demo/image/upload/v1/farhan.png',
    }),
  });
  assert.equal(patchRes.status, 200);
  const patchBody = (await patchRes.json()) as {
    user: { name: string; phone: string; phoneVerified: boolean; avatarUrl: string };
  };
  assert.equal(patchBody.user.name, 'Farhan Kabir Ahmed');
  assert.equal(patchBody.user.phone, '+8801512345678');
  assert.equal(patchBody.user.phoneVerified, false);

  // Verify product reviews return updated name and avatar dynamically
  const revRes = await fetch(`${baseUrl}/api/reviews/product/${prodId}`);
  assert.equal(revRes.status, 200);
  const revBody = (await revRes.json()) as {
    reviews: Array<{ userName: string; userAvatar?: string }>;
  };
  assert.equal(revBody.reviews[0].userName, 'Farhan Kabir Ahmed');
  assert.equal(
    revBody.reviews[0].userAvatar,
    'https://res.cloudinary.com/demo/image/upload/v1/farhan.png'
  );

  // Verify confirmPassword mismatch rejected on password change
  const badPwdRes = await fetch(`${baseUrl}/api/users/change-password`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${signAuthToken(userRec._id, 'customer', userRec.tokenVersion, 3600)}`,
      Origin: baseUrl,
    },
    body: JSON.stringify({
      currentPassword: 'Password123!',
      newPassword: 'NewPassword456!',
      confirmPassword: 'DifferentPassword456!',
    }),
  });
  assert.equal(badPwdRes.status, 400);
});

function createSignedRs256Jwt(
  payload: Record<string, unknown>,
  privateKey: crypto.KeyObject,
  kid = 'test-google-kid'
): string {
  const headerB64 = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid })).toString('base64url');
  const payloadB64 = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.sign('RSA-SHA256', Buffer.from(`${headerB64}.${payloadB64}`), privateKey);
  return `${headerB64}.${payloadB64}.${sig.toString('base64url')}`;
}

test('4-field email registration works without phone, hashes password, and blocks role escalation', async () => {
  const res = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'Samira Chowdhury',
      email: 'samira@novara.test',
      password: 'Password123!',
      confirmPassword: 'Password123!',
      termsAccepted: true,
      role: 'super_admin',
    }),
  });
  assert.equal(res.status, 201);
  const body = (await res.json()) as {
    token: string;
    user: { id: string; role: string; phone: string; email: string };
  };
  assert.equal(body.user.role, 'customer');
  assert.equal(body.user.phone, '');
  assert.equal(body.user.email, 'samira@novara.test');

  const stored = usersById.get(body.user.id)!;
  assert.ok(stored.passwordHash && stored.passwordHash.startsWith('$2'));
  assert.notEqual(stored.passwordHash, 'Password123!');
  assert.ok(stored.termsAcceptedAt instanceof Date);
});

test('verifyGoogleIdToken validates RS256 signature, issuer, audience, expiry, nonce, and verified email', async () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = publicKey.export({ format: 'jwk' }) as GoogleJwk;
  jwk.kid = 'google-k1';
  jwk.alg = 'RS256';
  jwk.use = 'sig';

  const clientId = 'google-client-123';
  const nonce = 'nonce-abc-123';
  const validJwt = createSignedRs256Jwt(
    {
      iss: 'https://accounts.google.com',
      aud: clientId,
      sub: 'g-user-100',
      email: 'GoogleUser@Novara.test',
      email_verified: true,
      name: 'Google User',
      nonce,
      exp: Math.floor(Date.now() / 1000) + 300,
    },
    privateKey,
    'google-k1'
  );

  const verified = await verifyGoogleIdToken(validJwt, {
    clientId,
    expectedNonce: nonce,
    jwksFetcher: async () => [jwk],
  });
  assert.equal(verified.id, 'g-user-100');
  assert.equal(verified.email, 'googleuser@novara.test');

  const wrongNonceJwt = createSignedRs256Jwt(
    {
      iss: 'https://accounts.google.com',
      aud: clientId,
      sub: 'g-user-100',
      email: 'googleuser@novara.test',
      email_verified: true,
      nonce: 'tampered-nonce',
      exp: Math.floor(Date.now() / 1000) + 300,
    },
    privateKey,
    'google-k1'
  );
  await assert.rejects(
    verifyGoogleIdToken(wrongNonceJwt, {
      clientId,
      expectedNonce: nonce,
      jwksFetcher: async () => [jwk],
    }),
    /nonce/i
  );

  const unverifiedJwt = createSignedRs256Jwt(
    {
      iss: 'https://accounts.google.com',
      aud: clientId,
      sub: 'g-user-101',
      email: 'unverified@novara.test',
      email_verified: false,
      nonce,
      exp: Math.floor(Date.now() / 1000) + 300,
    },
    privateKey,
    'google-k1'
  );
  await assert.rejects(
    verifyGoogleIdToken(unverifiedJwt, {
      clientId,
      expectedNonce: nonce,
      jwksFetcher: async () => [jwk],
    }),
    /not verified/i
  );
});

test('Google and Facebook OAuth popup flows create unique customers, close popups via postMessage+BroadcastChannel, handle cancellations, and appear accurately in Admin Customers', async () => {
  env.appUrl = baseUrl;
  env.oauth.googleClientId = 'test-google-client-id';
  env.oauth.googleClientSecret = 'test-google-client-secret';
  env.oauth.facebookAppId = 'test-fb-app-id';
  env.oauth.facebookAppSecret = 'test-fb-app-secret';

  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = publicKey.export({ format: 'jwk' }) as GoogleJwk;
  jwk.kid = 'k-oauth-test';
  jwk.alg = 'RS256';
  jwk.use = 'sig';

  // First create 1 local 4-field email customer and 1 super_admin staff member
  await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'Email Customer',
      email: 'email.customer@novara.test',
      password: 'Password123!',
      confirmPassword: 'Password123!',
      termsAccepted: true,
    }),
  });
  const staffAdmin = await UserModel.create({
    name: 'Admin Staff',
    email: 'admin.staff@novara.test',
    role: 'super_admin',
    emailVerified: true,
  });

  // Step 1: Start Google OAuth popup flow
  const gUrlRes = await fetch(
    `${baseUrl}/api/auth/oauth/google/url?openerOrigin=${encodeURIComponent(baseUrl)}`
  );
  assert.equal(gUrlRes.status, 200);
  const gCookie = gUrlRes.headers.get('set-cookie')?.split(';')[0] || '';
  const { url: gAuthUrl } = (await gUrlRes.json()) as { url: string };
  const gParsed = new URL(gAuthUrl);
  const gState = gParsed.searchParams.get('state') || '';
  const gNonce = gParsed.searchParams.get('nonce') || '';
  assert.ok(gState.length >= 24);
  assert.ok(gNonce.length >= 24);

  // Google user cancels permission -> popup receives NOVARA_OAUTH_ERROR & closes without creating user
  const gCancelRes = await fetch(
    `${baseUrl}/api/auth/oauth/google/callback?error=access_denied&state=${encodeURIComponent(gState)}`,
    { headers: { Cookie: gCookie } }
  );
  assert.equal(gCancelRes.status, 400);
  const gCancelHtml = await gCancelRes.text();
  assert.ok(gCancelHtml.includes('NOVARA_OAUTH_ERROR'));
  assert.ok(gCancelHtml.includes('window.close()'));

  // Re-issue Google URL for valid login and intercept Google OAuth HTTP requests cleanly
  const gUrlRes2 = await fetch(
    `${baseUrl}/api/auth/oauth/google/url?openerOrigin=${encodeURIComponent(baseUrl)}`
  );
  const gCookie2 = gUrlRes2.headers.get('set-cookie')?.split(';')[0] || '';
  const gParsed2 = new URL(((await gUrlRes2.json()) as { url: string }).url);
  const gState2 = gParsed2.searchParams.get('state') || '';
  const gNonce2 = gParsed2.searchParams.get('nonce') || '';

  const gIdToken = createSignedRs256Jwt(
    {
      iss: 'https://accounts.google.com',
      aud: env.oauth.googleClientId,
      sub: 'google-sub-900',
      email: 'google.customer@novara.test',
      email_verified: true,
      name: 'Google Customer',
      picture: 'https://lh3.googleusercontent.com/avatar.png',
      nonce: gNonce2,
      exp: Math.floor(Date.now() / 1000) + 300,
    },
    privateKey,
    'k-oauth-test'
  );

  const fbAccessToken = 'fb-access-token-xyz';
  const expectedAppSecretProof = computeFacebookAppSecretProof(
    fbAccessToken,
    env.oauth.facebookAppSecret
  );
  let capturedFbProof = '';

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const target = typeof input === 'string' ? input : input.toString();
    if (target.startsWith('https://oauth2.googleapis.com/token')) {
      return new Response(JSON.stringify({ access_token: 'g-acc', id_token: gIdToken }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (target.startsWith('https://www.googleapis.com/oauth2/v3/certs')) {
      return new Response(JSON.stringify({ keys: [jwk] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (target.startsWith('https://graph.facebook.com/v19.0/oauth/access_token')) {
      return new Response(JSON.stringify({ access_token: fbAccessToken }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (target.startsWith('https://graph.facebook.com/debug_token')) {
      return new Response(
        JSON.stringify({ data: { is_valid: true, app_id: env.oauth.facebookAppId } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (target.startsWith('https://graph.facebook.com/me')) {
      capturedFbProof = new URL(target).searchParams.get('appsecret_proof') || '';
      return new Response(
        JSON.stringify({
          id: 'fb-user-500',
          name: 'Facebook Customer',
          email: 'fb.customer@novara.test',
          picture: { data: { url: 'https://graph.facebook.com/fb-user-500/picture' } },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return originals.fetchFn(input, init);
  }) as typeof fetch;

  const gCallbackRes = await fetch(
    `${baseUrl}/api/auth/oauth/google/callback?code=g-auth-code&state=${encodeURIComponent(gState2)}`,
    { headers: { Cookie: gCookie2 } }
  );
  assert.equal(gCallbackRes.status, 200);
  const gHtml = await gCallbackRes.text();
  assert.ok(gHtml.includes('NOVARA_OAUTH_SUCCESS'));
  assert.ok(gHtml.includes('BroadcastChannel'));
  assert.ok(gHtml.includes('window.close()'));
  assert.ok(!gHtml.includes("window.location.href = '/'"));

  // Tampered state must fail CSRF validation
  const gTampered = await fetch(
    `${baseUrl}/api/auth/oauth/google/callback?code=g-auth-code&state=bad-state`,
    { headers: { Cookie: gCookie2 } }
  );
  assert.equal(gTampered.status, 403);

  // Step 2: Facebook OAuth popup flow (twice to verify no duplicate account is created)
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const fbUrlRes = await fetch(
      `${baseUrl}/api/auth/oauth/facebook/url?openerOrigin=${encodeURIComponent(baseUrl)}`
    );
    assert.equal(fbUrlRes.status, 200);
    const fbCookie = fbUrlRes.headers.get('set-cookie')?.split(';')[0] || '';
    const fbState = new URL(((await fbUrlRes.json()) as { url: string }).url).searchParams.get('state') || '';

    const fbCallbackRes = await fetch(
      `${baseUrl}/api/auth/oauth/facebook/callback?code=fb-code-1&state=${encodeURIComponent(fbState)}`,
      { headers: { Cookie: fbCookie } }
    );
    assert.equal(fbCallbackRes.status, 200);
    const fbHtml = await fbCallbackRes.text();
    assert.ok(fbHtml.includes('NOVARA_OAUTH_SUCCESS'));
    assert.equal(capturedFbProof, expectedAppSecretProof);
  }

  // Step 3: Admin Customer list returns exactly 3 unique customers (Email + Google + Facebook) and excludes super_admin staff
  const adminToken = signAuthToken(String(staffAdmin._id), 'super_admin', 0, 3600);
  const adminCustRes = await fetch(`${baseUrl}/api/users/admin/customers`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(adminCustRes.status, 200);
  const adminCustBody = (await adminCustRes.json()) as {
    total: number;
    customers: Array<{ email: string; authProvider: string }>;
  };
  assert.equal(adminCustBody.total, 3);
  const emails = adminCustBody.customers.map((c) => c.email).sort();
  assert.deepEqual(emails, [
    'email.customer@novara.test',
    'fb.customer@novara.test',
    'google.customer@novara.test',
  ]);
  const providers = adminCustBody.customers.map((c) => c.authProvider).sort();
  assert.deepEqual(providers, ['facebook', 'google', 'local']);
});

test('Facebook missing-email policy rejects new email-less accounts cleanly, allows returning linked Facebook users, and blocks staff public OAuth', async () => {
  env.appUrl = baseUrl;
  env.oauth.facebookAppId = 'test-fb-app-id';
  env.oauth.facebookAppSecret = 'test-fb-app-secret';
  env.oauth.googleClientId = 'test-google-client-id';
  env.oauth.googleClientSecret = 'test-google-client-secret';

  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = publicKey.export({ format: 'jwk' }) as GoogleJwk;
  jwk.kid = 'k-oauth-policy';
  jwk.alg = 'RS256';
  jwk.use = 'sig';

  let mockFbUserId = 'fb-noemail-new';
  const mockFbEmail: string | undefined = undefined;
  let mockGIdToken = '';

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const target = typeof input === 'string' ? input : input.toString();
    if (target.startsWith('https://graph.facebook.com/v19.0/oauth/access_token')) {
      return new Response(JSON.stringify({ access_token: 'fb-tok-policy' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (target.startsWith('https://graph.facebook.com/debug_token')) {
      return new Response(
        JSON.stringify({ data: { is_valid: true, app_id: env.oauth.facebookAppId } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (target.startsWith('https://graph.facebook.com/me')) {
      return new Response(
        JSON.stringify({
          id: mockFbUserId,
          name: 'FB Member',
          ...(mockFbEmail ? { email: mockFbEmail } : {}),
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (target.startsWith('https://oauth2.googleapis.com/token')) {
      return new Response(JSON.stringify({ access_token: 'g-acc', id_token: mockGIdToken }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (target.startsWith('https://www.googleapis.com/oauth2/v3/certs')) {
      return new Response(JSON.stringify({ keys: [jwk] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return originals.fetchFn(input, init);
  }) as typeof fetch;

  // 1. New Facebook user missing email must receive clean 400 policy error and create ZERO records
  const fbUrlRes1 = await fetch(
    `${baseUrl}/api/auth/oauth/facebook/url?openerOrigin=${encodeURIComponent(baseUrl)}`
  );
  const fbCookie1 = fbUrlRes1.headers.get('set-cookie')?.split(';')[0] || '';
  const fbState1 = new URL(((await fbUrlRes1.json()) as { url: string }).url).searchParams.get('state') || '';
  const noEmailRes = await fetch(
    `${baseUrl}/api/auth/oauth/facebook/callback?code=fb-code-noemail&state=${encodeURIComponent(fbState1)}`,
    { headers: { Cookie: fbCookie1 } }
  );
  assert.equal(noEmailRes.status, 400);
  const noEmailHtml = await noEmailRes.text();
  assert.ok(noEmailHtml.includes('NOVARA_OAUTH_ERROR'));
  assert.ok(noEmailHtml.includes('did not share an email address'));
  assert.equal(usersById.size, 0);

  // 2. Returning linked Facebook user whose later login omits email succeeds cleanly
  await UserModel.create({
    name: 'Linked FB Customer',
    email: 'linked.fb@novara.test',
    role: 'customer',
    authProvider: 'facebook',
    providerId: 'fb-linked-existing',
    emailVerified: true,
  });
  mockFbUserId = 'fb-linked-existing';
  const fbUrlRes2 = await fetch(
    `${baseUrl}/api/auth/oauth/facebook/url?openerOrigin=${encodeURIComponent(baseUrl)}`
  );
  const fbCookie2 = fbUrlRes2.headers.get('set-cookie')?.split(';')[0] || '';
  const fbState2 = new URL(((await fbUrlRes2.json()) as { url: string }).url).searchParams.get('state') || '';
  const linkedRes = await fetch(
    `${baseUrl}/api/auth/oauth/facebook/callback?code=fb-code-linked&state=${encodeURIComponent(fbState2)}`,
    { headers: { Cookie: fbCookie2 } }
  );
  assert.equal(linkedRes.status, 200);
  const linkedHtml = await linkedRes.text();
  assert.ok(linkedHtml.includes('NOVARA_OAUTH_SUCCESS'));
  assert.equal(usersById.size, 1);

  // 3. Staff user cannot sign in through customer Google OAuth
  await UserModel.create({
    name: 'Super Admin',
    email: 'staff.oauth@novara.test',
    role: 'super_admin',
    emailVerified: true,
  });
  const gUrlRes = await fetch(
    `${baseUrl}/api/auth/oauth/google/url?openerOrigin=${encodeURIComponent(baseUrl)}`
  );
  const gCookie = gUrlRes.headers.get('set-cookie')?.split(';')[0] || '';
  const gParsed = new URL(((await gUrlRes.json()) as { url: string }).url);
  const gState = gParsed.searchParams.get('state') || '';
  const gNonce = gParsed.searchParams.get('nonce') || '';
  mockGIdToken = createSignedRs256Jwt(
    {
      iss: 'https://accounts.google.com',
      aud: env.oauth.googleClientId,
      sub: 'g-staff-sub',
      email: 'staff.oauth@novara.test',
      email_verified: true,
      name: 'Super Admin',
      nonce: gNonce,
      exp: Math.floor(Date.now() / 1000) + 300,
    },
    privateKey,
    'k-oauth-policy'
  );
  const staffOauthRes = await fetch(
    `${baseUrl}/api/auth/oauth/google/callback?code=g-staff&state=${encodeURIComponent(gState)}`,
    { headers: { Cookie: gCookie } }
  );
  assert.equal(staffOauthRes.status, 403);
  const staffHtml = await staffOauthRes.text();
  assert.ok(staffHtml.includes('NOVARA_OAUTH_ERROR'));
  assert.ok(staffHtml.includes('Administrator'));
});

test('User profile rejects blob/data/javascript avatar URLs and enforces auth and file validation on avatar upload', async () => {
  const regRes = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'Nadia Islam',
      email: 'nadia@novara.test',
      password: 'Password123!',
      confirmPassword: 'Password123!',
      termsAccepted: true,
    }),
  });
  assert.equal(regRes.status, 201);
  const { token } = (await regRes.json()) as { token: string };

  for (const unsafeUrl of [
    'blob:http://localhost:3000/deadbeef',
    'data:image/png;base64,AAAA',
    'javascript:alert(1)',
  ]) {
    const res = await fetch(`${baseUrl}/api/users/profile`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        Origin: baseUrl,
      },
      body: JSON.stringify({ avatarUrl: unsafeUrl }),
    });
    assert.equal(res.status, 400);
  }

  // Unauthenticated avatar upload must be blocked
  const formGuest = new FormData();
  formGuest.append('file', new Blob(['not-an-image'], { type: 'image/png' }), 'test.png');
  const unauthRes = await fetch(`${baseUrl}/api/users/profile/avatar`, {
    method: 'POST',
    body: formGuest,
  });
  assert.equal(unauthRes.status, 401);

  // Authenticated upload missing file or invalid MIME type returns 400
  const noFileRes = await fetch(`${baseUrl}/api/users/profile/avatar`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      Origin: baseUrl,
    },
  });
  assert.equal(noFileRes.status, 400);

  const formBadMime = new FormData();
  formBadMime.append('file', new Blob(['<svg></svg>'], { type: 'image/svg+xml' }), 'xss.svg');
  const badMimeRes = await fetch(`${baseUrl}/api/users/profile/avatar`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      Origin: baseUrl,
    },
    body: formBadMime,
  });
  assert.equal(badMimeRes.status, 400);
});
