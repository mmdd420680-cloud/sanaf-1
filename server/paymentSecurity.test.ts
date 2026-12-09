import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import test, { after, before } from 'node:test';
import cookieParser from 'cookie-parser';
import express from 'express';
import mongoose from 'mongoose';
import {
  assertProductionStartupConfig,
  resolvePaymentEnvironment,
  validateStartupSecurityConfig,
} from '../server/src/config/env.ts';
import { env } from '../server/src/config/env.ts';
import { signAuthToken } from '../server/src/middleware/auth.middleware.ts';
import { errorHandler } from '../server/src/middleware/error.middleware.ts';
import { StoreSettingsModel } from '../server/src/modules/cms/cms.model.ts';
import cmsRoutes from '../server/src/modules/cms/cms.routes.ts';
import {
  AdminNotificationModel,
  OrderModel,
  PaymentTransactionModel,
  RefundRecordModel,
} from '../server/src/modules/orders/order.model.ts';
import { expireAbandonedOnlineOrders } from '../server/src/modules/orders/orderExpiration.service.ts';
import paymentsRoutes, {
  handleGatewaySuccess,
  isAuthorizedSslCommerzIpn,
} from '../server/src/modules/payments/payments.routes.ts';
import { AuditLogModel } from '../server/src/modules/support/support.model.ts';
import {
  NotificationRecordModel,
  RoleDefinitionModel,
  UserModel,
} from '../server/src/modules/users/user.model.ts';
import {
  getPaymentGatewayStatus,
  initiateOrderPayment,
  verifySslCommerzCallback,
  verifySslCommerzIpnSignature,
} from '../server/src/services/payment.service.ts';

function buildSignedSslCommerzPayload(
  fields: Record<string, string>,
  storePassword: string
): Record<string, unknown> {
  const verifyKeys = Object.keys(fields);
  const storePasswdMd5 = crypto.createHash('md5').update(storePassword).digest('hex');
  const map: Record<string, string> = {
    store_passwd: storePasswdMd5,
    ...fields,
  };
  const sortedQuery = Object.keys(map)
    .sort()
    .map((k) => `${k}=${map[k]}`)
    .join('&');
  const verifySign = crypto.createHash('md5').update(sortedQuery).digest('hex');
  return {
    ...fields,
    verify_key: verifyKeys.join(','),
    verify_sign: verifySign,
  };
}

function thenableQuery<T>(value: T) {
  const q = Promise.resolve(value) as Promise<T> & {
    lean: () => Promise<T>;
    select: () => typeof q;
    sort: () => typeof q;
    limit: () => typeof q;
  };
  q.lean = async () => value;
  q.select = () => q;
  q.sort = () => q;
  q.limit = () => q;
  return q;
}

const MARKETING_ID = '507f1f77bcf86cd799439021';
const CUSTOMER_ID = '507f1f77bcf86cd799439022';
const SUPER_ADMIN_ID = '507f1f77bcf86cd799439023';

let server: ReturnType<express.Express['listen']>;
let baseUrl = '';
const originalReadyStateDescriptor = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState');
const originals = {
  userFindById: UserModel.findById,
  roleFindOne: RoleDefinitionModel.findOne,
  settingsFindOne: StoreSettingsModel.findOne,
  auditCreate: AuditLogModel.create,
  notificationCreate: NotificationRecordModel.create,
};

before(async () => {
  Object.defineProperty(mongoose.connection, 'readyState', {
    configurable: true,
    get: () => 1,
  });

  (UserModel as unknown as Record<string, unknown>).findById = async (id: string) => {
    if (String(id) === MARKETING_ID) {
      return {
        _id: MARKETING_ID,
        name: 'Marketing User',
        email: 'marketing@novara.test',
        role: 'marketing_manager',
        isActive: true,
        tokenVersion: 1,
      };
    }
    if (String(id) === CUSTOMER_ID) {
      return {
        _id: CUSTOMER_ID,
        name: 'Customer User',
        email: 'customer@novara.test',
        role: 'customer',
        isActive: true,
        tokenVersion: 1,
      };
    }
    if (String(id) === SUPER_ADMIN_ID) {
      return {
        _id: SUPER_ADMIN_ID,
        name: 'Super Admin',
        email: 'super@novara.test',
        role: 'super_admin',
        isActive: true,
        tokenVersion: 1,
      };
    }
    return null;
  };

  (RoleDefinitionModel as unknown as Record<string, unknown>).findOne = () => ({
    select: () => ({
      lean: async () => null,
    }),
  });

  (StoreSettingsModel as unknown as Record<string, unknown>).findOne = () => ({
    select: () => ({
      lean: async () => ({
        paymentMethods: [{ key: 'cod', name: 'Cash on Delivery', enabled: true }],
      }),
    }),
  });

  (AuditLogModel as unknown as Record<string, unknown>).create = async () => ({});
  (NotificationRecordModel as unknown as Record<string, unknown>).create = async () => ({});

  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use('/api/payments', paymentsRoutes);
  app.use('/api/cms', cmsRoutes);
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
  StoreSettingsModel.findOne = originals.settingsFindOne;
  AuditLogModel.create = originals.auditCreate;
  NotificationRecordModel.create = originals.notificationCreate;

  if (originalReadyStateDescriptor) {
    Object.defineProperty(mongoose.connection, 'readyState', originalReadyStateDescriptor);
  } else {
    delete (mongoose.connection as unknown as Record<string, unknown>).readyState;
  }

  await new Promise<void>((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
});

test('resolvePaymentEnvironment prefers mode-specific SSLCommerz credentials and clamps TTL', () => {
  const sandboxEnv = resolvePaymentEnvironment({
    PAYMENT_SANDBOX: 'true',
    SSLCOMMERZ_SANDBOX_STORE_ID: 'sbx_store_01',
    SSLCOMMERZ_SANDBOX_STORE_PASSWORD: 'sbx_pass_01',
    SSLCOMMERZ_LIVE_STORE_ID: 'live_store_01',
    SSLCOMMERZ_LIVE_STORE_PASSWORD: 'live_pass_01',
    PAYMENT_RESERVATION_TTL_MINUTES: '999',
  });
  assert.equal(sandboxEnv.sandbox, true);
  assert.equal(sandboxEnv.storeId, 'sbx_store_01');
  assert.equal(sandboxEnv.storePassword, 'sbx_pass_01');
  assert.equal(sandboxEnv.reservationTtlMinutes, 240);
  assert.equal(sandboxEnv.isGatewayConfigured, true);

  const liveEnv = resolvePaymentEnvironment({
    SSLCOMMERZ_IS_LIVE: 'true',
    SSLCOMMERZ_SANDBOX_STORE_ID: 'sbx_store_01',
    SSLCOMMERZ_SANDBOX_STORE_PASSWORD: 'sbx_pass_01',
    SSLCOMMERZ_LIVE_STORE_ID: 'live_store_01',
    SSLCOMMERZ_LIVE_STORE_PASSWORD: 'live_pass_01',
    PAYMENT_RESERVATION_TTL_MINUTES: '2',
  });
  assert.equal(liveEnv.sandbox, false);
  assert.equal(liveEnv.isLiveExplicit, true);
  assert.equal(liveEnv.storeId, 'live_store_01');
  assert.equal(liveEnv.storePassword, 'live_pass_01');
  assert.equal(liveEnv.reservationTtlMinutes, 5);
});

test('validateStartupSecurityConfig & assertProductionStartupConfig enforce fail-closed startup guards', () => {
  const shortJwtErrors = validateStartupSecurityConfig({
    isProd: true,
    hasConfiguredJwtSecret: true,
    jwtSecret: 'short-secret',
    payment: resolvePaymentEnvironment({}),
  });
  assert.ok(shortJwtErrors.some((msg) => msg.includes('at least 32 characters')));

  const placeholderJwtErrors = validateStartupSecurityConfig({
    isProd: true,
    hasConfiguredJwtSecret: true,
    jwtSecret: 'secret',
    payment: resolvePaymentEnvironment({}),
  });
  assert.ok(placeholderJwtErrors.length > 0);

  const conflictErrors = validateStartupSecurityConfig({
    isProd: false,
    hasConfiguredJwtSecret: true,
    jwtSecret: 'a'.repeat(40),
    payment: resolvePaymentEnvironment({
      SSLCOMMERZ_IS_LIVE: 'true',
      PAYMENT_SANDBOX: 'true',
    }),
  });
  assert.ok(conflictErrors.some((msg) => msg.includes('Conflicting SSLCommerz mode')));

  const missingLiveCredsErrors = validateStartupSecurityConfig({
    isProd: true,
    hasConfiguredJwtSecret: true,
    jwtSecret: 'a'.repeat(40),
    payment: resolvePaymentEnvironment({
      SSLCOMMERZ_IS_LIVE: 'true',
    }),
  });
  assert.ok(missingLiveCredsErrors.some((msg) => msg.includes('SSLCOMMERZ_LIVE_STORE_ID')));

  assert.throws(() =>
    assertProductionStartupConfig({
      isProd: true,
      hasConfiguredJwtSecret: true,
      jwtSecret: 'a'.repeat(40),
      payment: resolvePaymentEnvironment({
        SSLCOMMERZ_IS_LIVE: 'true',
        SSLCOMMERZ_SANDBOX_STORE_ID: 'same_store',
        SSLCOMMERZ_LIVE_STORE_ID: 'same_store',
        SSLCOMMERZ_LIVE_STORE_PASSWORD: 'live_password',
      }),
    })
  );

  const localhostLiveErrors = validateStartupSecurityConfig({
    isProd: true,
    hasConfiguredJwtSecret: true,
    jwtSecret: 'x'.repeat(48),
    appUrl: 'http://localhost:3000',
    payment: resolvePaymentEnvironment({
      SSLCOMMERZ_IS_LIVE: 'true',
      SSLCOMMERZ_SANDBOX_STORE_ID: 'sbx_id',
      SSLCOMMERZ_LIVE_STORE_ID: 'live_id',
      SSLCOMMERZ_LIVE_STORE_PASSWORD: 'live_password',
    }),
  });
  assert.ok(localhostLiveErrors.some((msg) => msg.includes('public HTTPS')));

  // Valid production setup should pass cleanly
  assert.doesNotThrow(() =>
    assertProductionStartupConfig({
      isProd: true,
      hasConfiguredJwtSecret: true,
      jwtSecret: 'x'.repeat(48),
      appUrl: 'https://novaracommerce.com',
      payment: resolvePaymentEnvironment({
        SSLCOMMERZ_IS_LIVE: 'true',
        SSLCOMMERZ_SANDBOX_STORE_ID: 'sbx_id',
        SSLCOMMERZ_LIVE_STORE_ID: 'live_id',
        SSLCOMMERZ_LIVE_STORE_PASSWORD: 'live_password',
      }),
    })
  );
});

test('verifySslCommerzIpnSignature validates MD5 verify_sign and rejects tampered payloads', () => {
  const storePassword = 'novara_store_secret_123';
  const signed = buildSignedSslCommerzPayload(
    {
      tran_id: 'NVX-ORD-1001-AAA111',
      val_id: 'VAL-999',
      amount: '1500.00',
      currency: 'BDT',
      status: 'VALID',
    },
    storePassword
  );

  assert.equal(verifySslCommerzIpnSignature(signed, storePassword), true);
  assert.equal(verifySslCommerzIpnSignature({ ...signed, amount: '1.00' }, storePassword), false);
  assert.equal(verifySslCommerzIpnSignature(signed, 'wrong_password'), false);
  assert.equal(verifySslCommerzIpnSignature({ tran_id: 'x' }, storePassword), false);
});

test('isAuthorizedSslCommerzIpn accepts timing-safe webhook secret or valid signed store payload and rejects forgeries', () => {
  const config = {
    webhookSecret: 'whsec_test_secret_98765',
    isGatewayConfigured: true,
    storeId: 'novara_live_store',
    storePassword: 'novara_live_password',
  };

  const validSignedBody = {
    store_id: 'novara_live_store',
    ...buildSignedSslCommerzPayload(
      {
        tran_id: 'NVX-ORD-2001-BBB222',
        val_id: 'VAL-111',
        amount: '2400.00',
        status: 'VALID',
      },
      'novara_live_password'
    ),
  };

  assert.equal(isAuthorizedSslCommerzIpn(validSignedBody, {}, config), true);
  assert.equal(
    isAuthorizedSslCommerzIpn(
      { status: 'VALID', tran_id: 'NVX-ORD-2001-BBB222' },
      { 'x-webhook-secret': 'whsec_test_secret_98765' },
      config
    ),
    true
  );

  // Forged payload without secret and invalid signature must fail
  assert.equal(
    isAuthorizedSslCommerzIpn(
      { ...validSignedBody, store_id: 'wrong_store' },
      {},
      config
    ),
    false
  );
  assert.equal(
    isAuthorizedSslCommerzIpn(
      { status: 'VALID', tran_id: 'NVX-FORGED' },
      { 'x-webhook-secret': 'whsec_wrong' },
      config
    ),
    false
  );
  assert.equal(
    isAuthorizedSslCommerzIpn(
      { status: 'VALID', tran_id: 'NVX-UNCONFIGURED' },
      {},
      { webhookSecret: '', isGatewayConfigured: false, storeId: '', storePassword: '' }
    ),
    false
  );
});

test('getPaymentGatewayStatus and GET /api/payments/status expose normalized mode and COD settings', async () => {
  const statusSnapshot = getPaymentGatewayStatus(false);
  assert.equal(statusSnapshot.codAvailable, false);
  assert.equal(statusSnapshot.codEnabled, false);
  assert.ok(['sandbox', 'live'].includes(statusSnapshot.mode));
  assert.equal(typeof statusSnapshot.reservationTtlMinutes, 'number');

  const res = await fetch(`${baseUrl}/api/payments/status`);
  assert.equal(res.status, 200);
  const body = (await res.json()) as {
    provider: string;
    mode: string;
    codEnabled: boolean;
    supportedMethods: string[];
  };
  assert.equal(body.codEnabled, true);
  assert.ok(body.supportedMethods.includes('Cash on Delivery (COD)'));
});

test('POST /api/payments/sslcommerz/ipn rejects forged unsigned VALID payloads with 403 IPN_VERIFICATION_FAILED', async () => {
  const res = await fetch(`${baseUrl}/api/payments/sslcommerz/ipn`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      tran_id: 'NVX-ORD-FAKE-0001',
      val_id: 'FAKE_VAL',
      status: 'VALID',
      amount: '5000',
    }),
  });
  assert.equal(res.status, 403);
  const body = (await res.json()) as { code?: string };
  assert.equal(body.code, 'IPN_VERIFICATION_FAILED');
});

test('POST /api/cms/admin/upload permits marketing_manager (ads:write) and denies customer with 403', async () => {
  const marketingToken = signAuthToken(MARKETING_ID, 'marketing_manager', 1, 3600);
  const customerToken = signAuthToken(CUSTOMER_ID, 'customer', 1, 3600);

  const deniedRes = await fetch(`${baseUrl}/api/cms/admin/upload`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${customerToken}` },
  });
  assert.equal(deniedRes.status, 403);
  const deniedBody = (await deniedRes.json()) as { code?: string };
  assert.equal(deniedBody.code, 'PERMISSION_DENIED');

  // Marketing manager passes permission gate (400 because no multipart file uploaded, not 403)
  const permittedRes = await fetch(`${baseUrl}/api/cms/admin/upload`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${marketingToken}` },
  });
  assert.equal(permittedRes.status, 400);
});

test('initiateOrderPayment blocks zero-amount online gateway orders and verifySslCommerzCallback checks amount, currency, val_id, and transient 503', async () => {
  await assert.rejects(
    () =>
      initiateOrderPayment(
        {
          orderNumber: 'NVR-ZERO-01',
          paymentMethod: 'sslcommerz',
          totalAmount: 0,
        } as never,
        { transactionRef: 'NVX-NVR-ZERO-01-AAA' }
      ),
    (err: Error & { code?: string }) => err.code === 'ZERO_AMOUNT_GATEWAY_UNSUPPORTED'
  );

  const origPayment = { ...env.payment };
  const origFetch = globalThis.fetch;
  try {
    env.payment.isGatewayConfigured = true;
    env.payment.sandbox = true;
    env.payment.storeId = 'sbx_store_99';
    env.payment.storePassword = 'sbx_password_99';

    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          status: 'VALID',
          store_id: 'sbx_store_99',
          tran_id: 'NVX-TEST-1',
          val_id: 'VAL-TEST-1',
          bank_tran_id: 'BANK-1',
          amount: '1500.00',
          store_amount: '1462.50',
          currency: 'BDT',
          card_type: 'BKASH-BKash',
          risk_level: 0,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )) as typeof fetch;

    const valid = await verifySslCommerzCallback({
      tranId: 'NVX-TEST-1',
      valId: 'VAL-TEST-1',
      expectedAmount: 1500,
    });
    assert.equal(valid.verified, true);
    assert.equal(valid.bankTranId, 'BANK-1');

    const amountMismatch = await verifySslCommerzCallback({
      tranId: 'NVX-TEST-1',
      valId: 'VAL-TEST-1',
      expectedAmount: 2000,
    });
    assert.equal(amountMismatch.verified, false);
    assert.equal(amountMismatch.transientError, undefined);

    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          status: 'VALID',
          store_id: 'sbx_store_99',
          tran_id: 'NVX-TEST-1',
          val_id: 'VAL-DIFFERENT',
          amount: '1500.00',
          currency: 'USD',
        }),
        { status: 200 }
      )) as typeof fetch;

    const tampered = await verifySslCommerzCallback({
      tranId: 'NVX-TEST-1',
      valId: 'VAL-TEST-1',
      expectedAmount: 1500,
    });
    assert.equal(tampered.verified, false);

    globalThis.fetch = (async () =>
      new Response('Service Unavailable', { status: 503 })) as typeof fetch;

    const outage = await verifySslCommerzCallback({
      tranId: 'NVX-TEST-1',
      valId: 'VAL-TEST-1',
      expectedAmount: 1500,
    });
    assert.equal(outage.verified, false);
    assert.equal(outage.transientError, true);
  } finally {
    Object.assign(env.payment, origPayment);
    globalThis.fetch = origFetch;
  }
});

test('POST /api/payments/sslcommerz/ipn returns 503 on transient validator failure so gateway retries', async () => {
  const origPayment = { ...env.payment };
  const origTxFindOne = PaymentTransactionModel.findOne;
  const origTxUpdateOne = PaymentTransactionModel.updateOne;
  const origFetch = globalThis.fetch;

  try {
    env.payment.isGatewayConfigured = true;
    env.payment.sandbox = true;
    env.payment.storeId = 'sbx_store_99';
    env.payment.storePassword = 'sbx_password_99';
    env.payment.webhookSecret = 'whsec_test_999';

    (PaymentTransactionModel as unknown as Record<string, unknown>).findOne = async () => ({
      _id: '507f1f77bcf86cd799439061',
      orderId: '507f1f77bcf86cd799439062',
      orderNumber: 'NVR-2611-503',
      transactionRef: 'NVX-503',
      amount: 1200,
      status: 'initiated',
      processedIpnKeys: [],
    });
    (PaymentTransactionModel as unknown as Record<string, unknown>).updateOne = async () => ({});

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = typeof input === 'string' ? input : input.toString();
      if (urlStr.includes('127.0.0.1')) return origFetch(input, init);
      return new Response('Gateway Timeout', { status: 503 });
    }) as typeof fetch;

    const res = await fetch(`${baseUrl}/api/payments/sslcommerz/ipn`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-webhook-secret': 'whsec_test_999',
      },
      body: JSON.stringify({
        tran_id: 'NVX-503',
        val_id: 'VAL-503',
        status: 'VALID',
      }),
    });
    assert.equal(res.status, 503);
    const body = (await res.json()) as { code?: string };
    assert.equal(body.code, 'GATEWAY_VALIDATOR_TRANSIENT_ERROR');
  } finally {
    Object.assign(env.payment, origPayment);
    PaymentTransactionModel.findOne = origTxFindOne;
    PaymentTransactionModel.updateOne = origTxUpdateOne;
    globalThis.fetch = origFetch;
  }
});

test('handleGatewaySuccess repairs verified-tx/unpaid-order crash state and notifies admin on cancelled-order payment', async () => {
  const origTxFindOne = PaymentTransactionModel.findOne;
  const origTxFindOneAndUpdate = PaymentTransactionModel.findOneAndUpdate;
  const origTxUpdateOne = PaymentTransactionModel.updateOne;
  const origOrderFindById = OrderModel.findById;
  const origOrderFindOneAndUpdate = OrderModel.findOneAndUpdate;
  const origNotifCreate = AdminNotificationModel.create;

  const notificationsCreated: Array<Record<string, unknown>> = [];

  try {
    // Scenario 1: Crash recovery (tx is already verified, order still pending/unpaid)
    let orderRepaired = false;
    (AdminNotificationModel as unknown as Record<string, unknown>).create = async (
      doc: Record<string, unknown> | Array<Record<string, unknown>>
    ) => {
      const entry = Array.isArray(doc) ? doc[0] : doc;
      notificationsCreated.push(entry);
      return entry;
    };
    (PaymentTransactionModel as unknown as Record<string, unknown>).findOne = async () => ({
      _id: 'tx_rec_1',
      orderId: 'ord_rec_1',
      orderNumber: 'NVR-REC-1',
      transactionRef: 'NVX-REC-1',
      providerValId: 'VAL-REC-1',
      bankTranId: 'BANK-REC-1',
      amount: 1000,
      status: 'verified',
      channel: 'bKash',
    });
    (OrderModel as unknown as Record<string, unknown>).findById = () =>
      thenableQuery({
        _id: 'ord_rec_1',
        orderNumber: 'NVR-REC-1',
        orderStatus: 'pending',
        paymentStatus: 'pending',
        customerName: 'Test Buyer',
        totalAmount: 1000,
      });
    (OrderModel as unknown as Record<string, unknown>).findOneAndUpdate = async (
      filter: Record<string, unknown>,
      update: { $set?: Record<string, unknown> }
    ) => {
      if (filter._id === 'ord_rec_1' && update.$set?.paymentStatus === 'paid') {
        orderRepaired = true;
        return {
          _id: 'ord_rec_1',
          orderNumber: 'NVR-REC-1',
          orderStatus: 'confirmed',
          paymentStatus: 'paid',
          totalAmount: 1000,
          userId: CUSTOMER_ID,
          customerEmail: 'rec@novara.test',
        };
      }
      return null;
    };

    const recovery = await handleGatewaySuccess('NVX-REC-1', 'VAL-REC-1', { source: 'ipn' });
    assert.equal(recovery.verified, true);
    assert.equal(recovery.repaired, true);
    assert.equal(orderRepaired, true);

    // Scenario 2: Late verified payment arriving after order expired/cancelled triggers admin conflict alert
    notificationsCreated.length = 0;
    const origPayment = { ...env.payment };
    const origFetch = globalThis.fetch;
    try {
      env.payment.isGatewayConfigured = true;
      env.payment.sandbox = true;
      env.payment.storeId = 'sbx_store_99';
      env.payment.storePassword = 'sbx_password_99';

      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            status: 'VALID',
            store_id: 'sbx_store_99',
            tran_id: 'NVX-LATE-1',
            val_id: 'VAL-LATE-1',
            bank_tran_id: 'BANK-LATE-1',
            amount: '2200.00',
            currency: 'BDT',
          }),
          { status: 200 }
        )) as typeof fetch;

      (PaymentTransactionModel as unknown as Record<string, unknown>).findOne = async () => ({
        _id: 'tx_late_1',
        orderId: 'ord_late_1',
        orderNumber: 'NVR-LATE-1',
        transactionRef: 'NVX-LATE-1',
        amount: 2200,
        status: 'initiated',
      });
      (PaymentTransactionModel as unknown as Record<string, unknown>).findOneAndUpdate = async () => ({
        _id: 'tx_late_1',
        orderId: 'ord_late_1',
        orderNumber: 'NVR-LATE-1',
        transactionRef: 'NVX-LATE-1',
        amount: 2200,
        status: 'verified',
      });
      (PaymentTransactionModel as unknown as Record<string, unknown>).updateOne = async () => ({});
      (OrderModel as unknown as Record<string, unknown>).findOneAndUpdate = async () => null;
      (OrderModel as unknown as Record<string, unknown>).findById = () =>
        thenableQuery({
          _id: 'ord_late_1',
          orderNumber: 'NVR-LATE-1',
          orderStatus: 'cancelled',
          paymentStatus: 'failed',
          customerName: 'Late Buyer',
          customerEmail: 'late@novara.test',
          totalAmount: 2200,
          statusHistory: [],
          save: async function () {
            return this;
          },
        });

      const lateOutcome = await handleGatewaySuccess('NVX-LATE-1', 'VAL-LATE-1', {
        source: 'ipn',
      });
      assert.equal(lateOutcome.verified, true);
      assert.equal(lateOutcome.conflictCancelledOrder, true);
      assert.equal(notificationsCreated.length, 1);
      assert.ok(String(notificationsCreated[0].title).includes('Late Payment Conflict'));
    } finally {
      Object.assign(env.payment, origPayment);
      globalThis.fetch = origFetch;
    }
  } finally {
    PaymentTransactionModel.findOne = origTxFindOne;
    PaymentTransactionModel.findOneAndUpdate = origTxFindOneAndUpdate;
    PaymentTransactionModel.updateOne = origTxUpdateOne;
    OrderModel.findById = origOrderFindById;
    OrderModel.findOneAndUpdate = origOrderFindOneAndUpdate;
    AdminNotificationModel.create = origNotifCreate;
  }
});

test('Refund endpoints block concurrent balance races, forbid manual complete on gateway refunds, and use unique retry refIds', async () => {
  const adminToken = signAuthToken(SUPER_ADMIN_ID, 'super_admin', 1, 3600);
  const origOrderFindById = OrderModel.findById;
  const origOrderFindOneAndUpdate = OrderModel.findOneAndUpdate;
  const origRefundFind = RefundRecordModel.find;
  const origRefundFindById = RefundRecordModel.findById;
  const origRefundFindOneAndUpdate = RefundRecordModel.findOneAndUpdate;
  const origTxFindOne = PaymentTransactionModel.findOne;
  const origTxUpdateMany = PaymentTransactionModel.updateMany;
  const origPayment = { ...env.payment };
  const origFetch = globalThis.fetch;

  const ORDER_OID = '507f1f77bcf86cd799439051';
  const REFUND_OID = '507f1f77bcf86cd799439052';

  try {
    // 1. Concurrent over-refund race blocked with 409 REFUND_CONCURRENT_CONFLICT
    (OrderModel as unknown as Record<string, unknown>).findById = async () => ({
      _id: ORDER_OID,
      orderNumber: 'NVR-RF-1',
      totalAmount: 1000,
      paymentMethod: 'sslcommerz',
      paymentStatus: 'paid',
      orderStatus: 'confirmed',
    });
    (RefundRecordModel as unknown as Record<string, unknown>).find = async () => [];
    (PaymentTransactionModel as unknown as Record<string, unknown>).findOne = () => ({
      sort: async () => ({ _id: 'tx_rf_1', bankTranId: 'BANK-RF-1' }),
    });
    (OrderModel as unknown as Record<string, unknown>).findOneAndUpdate = async () => null;

    const raceRes = await fetch(`${baseUrl}/api/payments/admin/refunds`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        orderId: ORDER_OID,
        amount: 600,
        method: 'SSLCommerz',
        reason: 'Partial refund race test',
      }),
    });
    assert.equal(raceRes.status, 409);
    const raceBody = (await raceRes.json()) as { code?: string };
    assert.equal(raceBody.code, 'REFUND_CONCURRENT_CONFLICT');

    // 2. Manual complete forbidden on gateway_api refunds
    (RefundRecordModel as unknown as Record<string, unknown>).findById = async () => ({
      _id: REFUND_OID,
      orderId: ORDER_OID,
      orderNumber: 'NVR-RF-1',
      amount: 500,
      refundMode: 'gateway_api',
      status: 'pending',
      bankTranId: 'BANK-RF-1',
      reference: 'RF-NVR-RF-1-ABCD',
    });

    const manualCompleteRes = await fetch(`${baseUrl}/api/payments/admin/refunds/${REFUND_OID}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({ action: 'complete' }),
    });
    assert.equal(manualCompleteRes.status, 400);
    const manualBody = (await manualCompleteRes.json()) as { code?: string };
    assert.equal(manualBody.code, 'GATEWAY_MANUAL_COMPLETE_FORBIDDEN');

    // 3. Gateway refund retry claims atomically and sends unique -A1 refe_id
    env.payment.isGatewayConfigured = true;
    env.payment.sandbox = true;
    env.payment.storeId = 'sbx_store_99';
    env.payment.storePassword = 'sbx_password_99';

    let capturedRefeId = '';
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = typeof input === 'string' ? input : input.toString();
      if (urlStr.includes('127.0.0.1')) return origFetch(input, init);
      const u = new URL(urlStr);
      capturedRefeId = u.searchParams.get('refe_id') || '';
      return new Response(
        JSON.stringify({
          APIConnect: 'DONE',
          status: 'success',
          refund_ref_id: 'GW-REF-991',
          bank_tran_id: 'BANK-RF-1',
        }),
        { status: 200 }
      );
    }) as typeof fetch;

    const failedRefundDoc = {
      _id: REFUND_OID,
      orderId: ORDER_OID,
      orderNumber: 'NVR-RF-1',
      amount: 400,
      refundMode: 'gateway_api',
      status: 'failed',
      bankTranId: 'BANK-RF-1',
      reference: 'RF-NVR-RF-1-ABCD',
      retryCount: 0,
      reason: 'Customer return',
      attempts: [],
      set(next: Record<string, unknown>) {
        Object.assign(this, next);
      },
      toObject() {
        return { ...this };
      },
      save: async function () {
        return this;
      },
    };
    (RefundRecordModel as unknown as Record<string, unknown>).findById = async () => failedRefundDoc;
    (RefundRecordModel as unknown as Record<string, unknown>).findOneAndUpdate = async () =>
      failedRefundDoc;
    (OrderModel as unknown as Record<string, unknown>).findOneAndUpdate = async () => ({
      _id: ORDER_OID,
      totalAmount: 1000,
    });
    (RefundRecordModel as unknown as Record<string, unknown>).find = async () => [
      { amount: 400, status: 'pending' },
    ];
    (PaymentTransactionModel as unknown as Record<string, unknown>).updateMany = async () => ({});
    (OrderModel as unknown as Record<string, unknown>).findById = async () => ({
      _id: ORDER_OID,
      orderNumber: 'NVR-RF-1',
      totalAmount: 1000,
      paymentStatus: 'paid',
      orderStatus: 'confirmed',
      fulfillmentStatus: 'unfulfilled',
      statusHistory: [],
      save: async function () {
        return this;
      },
    });

    const retryRes = await fetch(`${baseUrl}/api/payments/admin/refunds/${REFUND_OID}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({ action: 'retry' }),
    });
    assert.equal(retryRes.status, 200);
    assert.equal(capturedRefeId, 'RF-NVR-RF-1-ABCD-A1');
  } finally {
    Object.assign(env.payment, origPayment);
    globalThis.fetch = origFetch;
    OrderModel.findById = origOrderFindById;
    OrderModel.findOneAndUpdate = origOrderFindOneAndUpdate;
    RefundRecordModel.find = origRefundFind;
    RefundRecordModel.findById = origRefundFindById;
    RefundRecordModel.findOneAndUpdate = origRefundFindOneAndUpdate;
    PaymentTransactionModel.findOne = origTxFindOne;
    PaymentTransactionModel.updateMany = origTxUpdateMany;
  }
});

test('expireAbandonedOnlineOrders reconciles settled SSLCommerz payments before cancelling', async () => {
  const origOrderFind = OrderModel.find;
  const origOrderFindById = OrderModel.findById;
  const origOrderFindOneAndUpdate = OrderModel.findOneAndUpdate;
  const origTxFindOne = PaymentTransactionModel.findOne;
  const origTxFindOneAndUpdate = PaymentTransactionModel.findOneAndUpdate;
  const origTxUpdateMany = PaymentTransactionModel.updateMany;
  const origPayment = { ...env.payment };
  const origFetch = globalThis.fetch;

  let cancelledOrderCount = 0;

  try {
    env.payment.isGatewayConfigured = true;
    env.payment.sandbox = true;
    env.payment.storeId = 'sbx_store_99';
    env.payment.storePassword = 'sbx_password_99';

    (OrderModel as unknown as Record<string, unknown>).find = () =>
      thenableQuery([
        {
          _id: 'ord_exp_paid',
          orderNumber: 'NVR-EXP-PAID',
          orderStatus: 'pending',
          paymentStatus: 'pending',
          paymentMethod: 'sslcommerz',
          totalAmount: 1500,
          transactionRef: 'NVX-EXP-PAID',
        },
      ]);

    (PaymentTransactionModel as unknown as Record<string, unknown>).findOne = () =>
      thenableQuery({
        _id: 'tx_exp_paid',
        orderId: 'ord_exp_paid',
        orderNumber: 'NVR-EXP-PAID',
        transactionRef: 'NVX-EXP-PAID',
        amount: 1500,
        status: 'initiated',
      });

    // Gateway transaction query returns VALID; handleGatewaySuccess then confirms instead of cancelling
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const urlStr = typeof input === 'string' ? input : input.toString();
      if (urlStr.includes('merchantTransIDvalidationAPI')) {
        return new Response(
          JSON.stringify({
            APIConnect: 'DONE',
            no_of_trans_found: 1,
            element: [
              {
                status: 'VALID',
                tran_id: 'NVX-EXP-PAID',
                val_id: 'VAL-EXP-PAID',
                bank_tran_id: 'BANK-EXP-PAID',
                amount: '1500.00',
                currency: 'BDT',
                store_id: 'sbx_store_99',
              },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({
          status: 'VALID',
          store_id: 'sbx_store_99',
          tran_id: 'NVX-EXP-PAID',
          val_id: 'VAL-EXP-PAID',
          bank_tran_id: 'BANK-EXP-PAID',
          amount: '1500.00',
          currency: 'BDT',
        }),
        { status: 200 }
      );
    }) as typeof fetch;

    (PaymentTransactionModel as unknown as Record<string, unknown>).findOneAndUpdate = async () => ({
      _id: 'tx_exp_paid',
      orderId: 'ord_exp_paid',
      orderNumber: 'NVR-EXP-PAID',
      transactionRef: 'NVX-EXP-PAID',
      amount: 1500,
      status: 'verified',
    });
    (OrderModel as unknown as Record<string, unknown>).findOneAndUpdate = async (
      _filter: unknown,
      update: { $set?: { orderStatus?: string } }
    ) => {
      if (update.$set?.orderStatus === 'cancelled') cancelledOrderCount += 1;
      return {
        _id: 'ord_exp_paid',
        orderNumber: 'NVR-EXP-PAID',
        orderStatus: update.$set?.orderStatus || 'confirmed',
      };
    };
    (OrderModel as unknown as Record<string, unknown>).findById = () => thenableQuery(null);
    (PaymentTransactionModel as unknown as Record<string, unknown>).updateMany = async () => ({});

    const sweep = await expireAbandonedOnlineOrders();
    assert.equal(sweep.expired, 0);
    assert.equal(sweep.reconciled, 1);
    assert.equal(cancelledOrderCount, 0);
  } finally {
    Object.assign(env.payment, origPayment);
    globalThis.fetch = origFetch;
    OrderModel.find = origOrderFind;
    OrderModel.findById = origOrderFindById;
    OrderModel.findOneAndUpdate = origOrderFindOneAndUpdate;
    PaymentTransactionModel.findOne = origTxFindOne;
    PaymentTransactionModel.findOneAndUpdate = origTxFindOneAndUpdate;
    PaymentTransactionModel.updateMany = origTxUpdateMany;
  }
});
