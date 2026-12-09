import crypto from 'node:crypto';
import { env } from '../config/env.ts';
import type { IOrder } from '../modules/orders/order.model.ts';

const SSLCOMMERZ_FETCH_TIMEOUT_MS = 15_000;

export interface PaymentInitiationResult {
  initiated: boolean;
  provider: 'cod' | 'sslcommerz';
  transactionRef: string;
  sessionKey?: string;
  gatewayUrl?: string;
  message?: string;
}

export interface PaymentVerificationResult {
  verified: boolean;
  transactionRef: string;
  providerValId?: string;
  bankTranId?: string;
  amount: number;
  storeAmount?: number;
  riskLevel?: number;
  channel?: string;
  rawSummary?: Record<string, unknown>;
  reason?: string;
  transientError?: boolean;
}

export interface SslCommerzTransactionQueryResult {
  found: boolean;
  verified: boolean;
  status: string;
  transactionRef: string;
  valId?: string;
  bankTranId?: string;
  amount?: number;
  currency?: string;
  transientError?: boolean;
  reason?: string;
}

export interface SslCommerzRefundResult {
  success: boolean;
  status: 'processed' | 'pending' | 'failed';
  providerStatus: string;
  refundRefId?: string;
  bankTranId?: string;
  errorReason?: string;
  transientError?: boolean;
}

interface SslCommerzValidationPayload {
  status?: string;
  store_id?: string;
  tran_id?: string;
  val_id?: string;
  bank_tran_id?: string;
  amount?: string;
  store_amount?: string;
  currency?: string;
  card_type?: string;
  risk_level?: string | number;
}

interface SslCommerzTranQueryPayload {
  APIConnect?: string;
  no_of_trans_found?: number;
  element?: Array<{
    status?: string;
    tran_id?: string;
    val_id?: string;
    bank_tran_id?: string;
    amount?: string;
    currency?: string;
    store_id?: string;
  }>;
}

interface SslCommerzRefundApiPayload {
  APIConnect?: string;
  bank_tran_id?: string;
  refund_ref_id?: string;
  status?: string;
  errorReason?: string;
}

export function generateTransactionRef(orderNumber: string): string {
  return `NVX-${orderNumber}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

export function getActiveSslCommerzCredentials() {
  return {
    sandbox: env.payment.sandbox,
    storeId: env.payment.storeId,
    storePassword: env.payment.storePassword,
    isConfigured: env.payment.isGatewayConfigured,
  };
}

export function getPaymentGatewayStatus(codEnabled = true) {
  const active = getActiveSslCommerzCredentials();
  return {
    provider: env.payment.provider,
    mode: active.sandbox ? ('sandbox' as const) : ('live' as const),
    sandbox: active.sandbox,
    codAvailable: codEnabled,
    codEnabled,
    gatewayConfigured: active.isConfigured,
    sslcommerzConfigured: active.isConfigured,
    webhookSecretConfigured: Boolean(env.payment.webhookSecret),
    reservationTtlMinutes: env.payment.reservationTtlMinutes,
    supportedMethods: active.isConfigured
      ? [
          ...(codEnabled ? ['Cash on Delivery (COD)'] : []),
          'Cards (VISA / Mastercard)',
          'bKash / Nagad / Rocket (via SSLCommerz)',
        ]
      : codEnabled
        ? ['Cash on Delivery (COD)']
        : [],
  };
}

function getValidatorApiBase(sandbox: boolean): string {
  return sandbox
    ? 'https://sandbox.sslcommerz.com/validator/api/validationserverAPI.php'
    : 'https://securepay.sslcommerz.com/validator/api/validationserverAPI.php';
}

function getMerchantApiBase(sandbox: boolean): string {
  return sandbox
    ? 'https://sandbox.sslcommerz.com/validator/api/merchantTransIDvalidationAPI.php'
    : 'https://securepay.sslcommerz.com/validator/api/merchantTransIDvalidationAPI.php';
}

export async function initiateOrderPayment(
  order: IOrder,
  options?: { transactionRef?: string }
): Promise<PaymentInitiationResult> {
  const transactionRef = options?.transactionRef?.trim() || generateTransactionRef(order.orderNumber);

  if (order.paymentMethod === 'cod') {
    return {
      initiated: true,
      provider: 'cod',
      transactionRef,
      message: 'Cash on Delivery selected. Payment will be collected upon delivery.',
    };
  }

  if (!Number.isFinite(order.totalAmount) || order.totalAmount <= 0) {
    throw Object.assign(
      new Error('Online payment gateway requires a payable total greater than ৳0. Please use Cash on Delivery for zero-balance orders.'),
      { statusCode: 400, code: 'ZERO_AMOUNT_GATEWAY_UNSUPPORTED' }
    );
  }

  const active = getActiveSslCommerzCredentials();
  if (!active.isConfigured) {
    throw Object.assign(
      new Error(
        'Online payment gateway (SSLCommerz) credentials are not configured for the active environment mode. Please choose Cash on Delivery or configure SSLCommerz store credentials.'
      ),
      { statusCode: 503, code: 'PAYMENT_GATEWAY_UNCONFIGURED' }
    );
  }

  const endpoint = active.sandbox
    ? 'https://sandbox.sslcommerz.com/gwprocess/v4/api.php'
    : 'https://securepay.sslcommerz.com/gwprocess/v4/api.php';

  const body = new URLSearchParams({
    store_id: active.storeId,
    store_passwd: active.storePassword,
    total_amount: order.totalAmount.toFixed(2),
    currency: 'BDT',
    tran_id: transactionRef,
    success_url: `${env.appUrl}/api/payments/sslcommerz/success`,
    fail_url: `${env.appUrl}/api/payments/sslcommerz/fail`,
    cancel_url: `${env.appUrl}/api/payments/sslcommerz/cancel`,
    ipn_url: `${env.appUrl}/api/payments/sslcommerz/ipn`,
    shipping_method: order.deliveryMethod === 'express' ? 'YES' : 'NO',
    product_name: `NOVARA Order ${order.orderNumber}`,
    product_category: 'Retail',
    product_profile: 'general',
    cus_name: order.customerName,
    cus_email: order.customerEmail,
    cus_add1: order.shippingAddress.houseAddress,
    cus_city: order.shippingAddress.districtName,
    cus_state: order.shippingAddress.divisionName,
    cus_postcode: '1000',
    cus_country: 'Bangladesh',
    cus_phone: order.customerPhone,
    ship_name: order.shippingAddress.recipientName,
    ship_add1: order.shippingAddress.houseAddress,
    ship_city: order.shippingAddress.districtName,
    ship_country: 'Bangladesh',
  });

  if (order.paymentChannel === 'bkash') {
    body.set('multi_card_name', 'bkash');
  } else if (order.paymentChannel === 'nagad') {
    body.set('multi_card_name', 'nagad');
  }

  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      signal: AbortSignal.timeout(SSLCOMMERZ_FETCH_TIMEOUT_MS),
    });
  } catch (err) {
    throw Object.assign(
      new Error(
        err instanceof Error && err.name === 'TimeoutError'
          ? 'SSLCommerz gateway timed out while initializing payment session.'
          : 'Unable to reach SSLCommerz payment gateway.'
      ),
      { statusCode: 504, code: 'PAYMENT_GATEWAY_TIMEOUT' }
    );
  }

  const rawText = await response.text();
  let payload: {
    status?: string;
    sessionkey?: string;
    GatewayPageURL?: string;
    failedreason?: string;
  } | null;
  try {
    payload = JSON.parse(rawText) as {
      status?: string;
      sessionkey?: string;
      GatewayPageURL?: string;
      failedreason?: string;
    };
  } catch {
    payload = null;
  }

  if (!response.ok || !payload || payload.status !== 'SUCCESS' || !payload.GatewayPageURL) {
    throw Object.assign(
      new Error(payload?.failedreason || 'Unable to initialize SSLCommerz payment session.'),
      { statusCode: 502, code: payload ? 'PAYMENT_INIT_FAILED' : 'PAYMENT_GATEWAY_INVALID_RESPONSE' }
    );
  }

  return {
    initiated: true,
    provider: 'sslcommerz',
    transactionRef,
    sessionKey: payload.sessionkey,
    gatewayUrl: payload.GatewayPageURL,
  };
}

export async function verifySslCommerzCallback(params: {
  valId?: string;
  tranId?: string;
  expectedAmount: number;
}): Promise<PaymentVerificationResult> {
  const active = getActiveSslCommerzCredentials();
  if (!active.isConfigured) {
    return {
      verified: false,
      transactionRef: params.tranId || '',
      amount: 0,
      reason: 'Payment gateway credentials not configured.',
    };
  }
  if (!params.valId || !params.tranId) {
    return {
      verified: false,
      transactionRef: params.tranId || '',
      amount: 0,
      reason: 'Missing val_id or tran_id from payment callback.',
    };
  }

  const url = new URL(getValidatorApiBase(active.sandbox));
  url.searchParams.set('val_id', params.valId);
  url.searchParams.set('store_id', active.storeId);
  url.searchParams.set('store_passwd', active.storePassword);
  url.searchParams.set('format', 'json');

  let res: Response;
  try {
    res = await fetch(url.toString(), {
      signal: AbortSignal.timeout(SSLCOMMERZ_FETCH_TIMEOUT_MS),
    });
  } catch {
    return {
      verified: false,
      transactionRef: params.tranId,
      providerValId: params.valId,
      amount: 0,
      transientError: true,
      reason: 'Gateway validation request timed out or failed due to network error.',
    };
  }

  const rawValidationText = await res.text();
  let data: SslCommerzValidationPayload | null;
  try {
    data = JSON.parse(rawValidationText) as SslCommerzValidationPayload;
  } catch {
    data = null;
  }

  if (!res.ok || !data) {
    return {
      verified: false,
      transactionRef: params.tranId,
      providerValId: params.valId,
      amount: 0,
      transientError: res.status >= 500 || res.status === 429,
      reason: 'Payment gateway returned an invalid verification response.',
    };
  }

  const paidAmount = Number(data.amount || 0);
  const storeAmount = Number(data.store_amount || 0);
  const riskLevel = data.risk_level !== undefined ? Number(data.risk_level) : undefined;
  const statusValid = data.status === 'VALID' || data.status === 'VALIDATED';
  const tranValid = data.tran_id === params.tranId;
  const valIdValid = !data.val_id || data.val_id === params.valId;
  const storeValid = !data.store_id || data.store_id === active.storeId;
  const amountValid =
    Number.isFinite(paidAmount) &&
    paidAmount > 0 &&
    Math.abs(paidAmount - params.expectedAmount) < 0.01 &&
    data.currency === 'BDT';

  if (!statusValid || !tranValid || !valIdValid || !storeValid || !amountValid) {
    return {
      verified: false,
      transactionRef: params.tranId,
      providerValId: params.valId,
      amount: Number.isFinite(paidAmount) ? paidAmount : 0,
      reason: 'Gateway validation mismatch on status, store, transaction ID, or BDT amount.',
      rawSummary: {
        status: data.status,
        store_id: data.store_id,
        val_id: data.val_id,
        amount: data.amount,
        currency: data.currency,
      },
    };
  }

  return {
    verified: true,
    transactionRef: params.tranId,
    providerValId: data.val_id || params.valId,
    bankTranId: data.bank_tran_id || undefined,
    amount: paidAmount,
    storeAmount: Number.isFinite(storeAmount) ? storeAmount : undefined,
    riskLevel: riskLevel !== undefined && Number.isFinite(riskLevel) ? riskLevel : undefined,
    channel: data.card_type || 'SSLCommerz',
    rawSummary: {
      status: data.status,
      card_type: data.card_type,
      amount: data.amount,
      store_amount: data.store_amount,
      bank_tran_id: data.bank_tran_id,
      risk_level: data.risk_level,
      val_id: data.val_id || params.valId,
    },
  };
}

export async function querySslCommerzTransactionByTranId(
  tranId: string
): Promise<SslCommerzTransactionQueryResult> {
  const active = getActiveSslCommerzCredentials();
  if (!active.isConfigured || !tranId) {
    return {
      found: false,
      verified: false,
      status: 'UNCONFIGURED',
      transactionRef: tranId,
      reason: 'SSLCommerz credentials are not configured.',
    };
  }

  const url = new URL(getMerchantApiBase(active.sandbox));
  url.searchParams.set('tran_id', tranId);
  url.searchParams.set('store_id', active.storeId);
  url.searchParams.set('store_passwd', active.storePassword);
  url.searchParams.set('format', 'json');

  let res: Response;
  try {
    res = await fetch(url.toString(), {
      signal: AbortSignal.timeout(SSLCOMMERZ_FETCH_TIMEOUT_MS),
    });
  } catch {
    return {
      found: false,
      verified: false,
      status: 'NETWORK_ERROR',
      transactionRef: tranId,
      transientError: true,
      reason: 'SSLCommerz transaction query timed out or failed.',
    };
  }

  const rawText = await res.text();
  let data: SslCommerzTranQueryPayload | null;
  try {
    data = JSON.parse(rawText) as SslCommerzTranQueryPayload;
  } catch {
    data = null;
  }

  if (!res.ok || !data || data.APIConnect !== 'DONE') {
    return {
      found: false,
      verified: false,
      status: 'API_ERROR',
      transactionRef: tranId,
      transientError: res.status >= 500 || res.status === 429,
      reason: 'Unable to query SSLCommerz transaction status.',
    };
  }

  const elements = Array.isArray(data.element) ? data.element : [];
  if (elements.length === 0) {
    return {
      found: false,
      verified: false,
      status: 'NOT_FOUND',
      transactionRef: tranId,
      reason: 'No transaction elements returned by SSLCommerz.',
    };
  }

  const validMatch =
    elements.find((e) => (e.status === 'VALID' || e.status === 'VALIDATED') && e.tran_id === tranId) ||
    elements[0];
  const normalizedStatus = String(validMatch?.status || 'UNKNOWN').toUpperCase();
  const isVerified = normalizedStatus === 'VALID' || normalizedStatus === 'VALIDATED';

  return {
    found: true,
    verified: isVerified,
    status: normalizedStatus,
    transactionRef: validMatch?.tran_id || tranId,
    valId: validMatch?.val_id,
    bankTranId: validMatch?.bank_tran_id,
    amount: validMatch?.amount !== undefined ? Number(validMatch.amount) : undefined,
    currency: validMatch?.currency,
  };
}

export async function initiateSslCommerzRefund(params: {
  bankTranId: string;
  refundAmount: number;
  refundRemarks: string;
  refId: string;
}): Promise<SslCommerzRefundResult> {
  const active = getActiveSslCommerzCredentials();
  if (!active.isConfigured) {
    return {
      success: false,
      status: 'failed',
      providerStatus: 'UNCONFIGURED',
      bankTranId: params.bankTranId,
      errorReason: 'SSLCommerz credentials are not configured on the server.',
    };
  }

  const url = new URL(getMerchantApiBase(active.sandbox));
  url.searchParams.set('bank_tran_id', params.bankTranId);
  url.searchParams.set('refund_amount', params.refundAmount.toFixed(2));
  url.searchParams.set('refund_remarks', params.refundRemarks.slice(0, 200));
  url.searchParams.set('refe_id', params.refId);
  url.searchParams.set('store_id', active.storeId);
  url.searchParams.set('store_passwd', active.storePassword);
  url.searchParams.set('v', '1');
  url.searchParams.set('format', 'json');

  let res: Response;
  try {
    res = await fetch(url.toString(), {
      signal: AbortSignal.timeout(SSLCOMMERZ_FETCH_TIMEOUT_MS),
    });
  } catch {
    return {
      success: false,
      status: 'pending',
      providerStatus: 'TIMEOUT_RECONCILIATION_REQUIRED',
      bankTranId: params.bankTranId,
      transientError: true,
      errorReason: 'SSLCommerz refund API request timed out or failed due to network error.',
    };
  }

  const rawText = await res.text();
  let data: SslCommerzRefundApiPayload | null;
  try {
    data = JSON.parse(rawText) as SslCommerzRefundApiPayload;
  } catch {
    data = null;
  }

  const isTransientHttpError = res.status >= 500 || res.status === 429;
  if (!res.ok || !data || data.APIConnect !== 'DONE') {
    return {
      success: false,
      status: isTransientHttpError ? 'pending' : 'failed',
      providerStatus: isTransientHttpError
        ? 'GATEWAY_ERROR_RECONCILIATION_REQUIRED'
        : data?.status || 'API_ERROR',
      bankTranId: params.bankTranId,
      transientError: isTransientHttpError,
      errorReason: data?.errorReason || 'SSLCommerz refund API request failed.',
    };
  }

  const normalized = String(data.status || '').toLowerCase();
  if (normalized === 'success') {
    return {
      success: true,
      status: 'processed',
      providerStatus: data.status || 'success',
      refundRefId: data.refund_ref_id,
      bankTranId: data.bank_tran_id || params.bankTranId,
    };
  }
  if (normalized === 'processing') {
    return {
      success: true,
      status: 'pending',
      providerStatus: data.status || 'processing',
      refundRefId: data.refund_ref_id,
      bankTranId: data.bank_tran_id || params.bankTranId,
    };
  }

  return {
    success: false,
    status: 'failed',
    providerStatus: data.status || 'failed',
    refundRefId: data.refund_ref_id,
    bankTranId: data.bank_tran_id || params.bankTranId,
    errorReason: data.errorReason || 'SSLCommerz rejected the refund request.',
  };
}

export async function querySslCommerzRefundStatus(refundRefId: string): Promise<SslCommerzRefundResult> {
  const active = getActiveSslCommerzCredentials();
  if (!active.isConfigured) {
    return {
      success: false,
      status: 'failed',
      providerStatus: 'UNCONFIGURED',
      refundRefId,
      errorReason: 'SSLCommerz credentials are not configured on the server.',
    };
  }

  const url = new URL(getMerchantApiBase(active.sandbox));
  url.searchParams.set('refund_ref_id', refundRefId);
  url.searchParams.set('store_id', active.storeId);
  url.searchParams.set('store_passwd', active.storePassword);
  url.searchParams.set('format', 'json');

  let res: Response;
  try {
    res = await fetch(url.toString(), {
      signal: AbortSignal.timeout(SSLCOMMERZ_FETCH_TIMEOUT_MS),
    });
  } catch {
    return {
      success: false,
      status: 'failed',
      providerStatus: 'NETWORK_ERROR',
      refundRefId,
      transientError: true,
      errorReason: 'Unable to reach SSLCommerz refund status API (network/timeout).',
    };
  }

  const rawText = await res.text();
  let data: SslCommerzRefundApiPayload | null;
  try {
    data = JSON.parse(rawText) as SslCommerzRefundApiPayload;
  } catch {
    data = null;
  }

  if (!res.ok || !data || data.APIConnect !== 'DONE') {
    return {
      success: false,
      status: 'failed',
      providerStatus: data?.status || 'API_ERROR',
      refundRefId,
      transientError: res.status >= 500 || res.status === 429,
      errorReason: data?.errorReason || 'Unable to query SSLCommerz refund status.',
    };
  }

  const normalized = String(data.status || '').toLowerCase();
  if (normalized === 'refunded' || normalized === 'success') {
    return {
      success: true,
      status: 'processed',
      providerStatus: data.status || 'refunded',
      refundRefId: data.refund_ref_id || refundRefId,
      bankTranId: data.bank_tran_id,
    };
  }
  if (normalized === 'processing' || normalized === 'initiated') {
    return {
      success: true,
      status: 'pending',
      providerStatus: data.status || 'processing',
      refundRefId: data.refund_ref_id || refundRefId,
      bankTranId: data.bank_tran_id,
    };
  }

  return {
    success: false,
    status: 'failed',
    providerStatus: data.status || 'cancelled',
    refundRefId: data.refund_ref_id || refundRefId,
    bankTranId: data.bank_tran_id,
    errorReason: data.errorReason || `Gateway refund reported status: ${data.status || 'unknown'}`,
  };
}

export function verifySslCommerzIpnSignature(
  payload: Record<string, unknown>,
  storePassword: string
): boolean {
  const verifySign = typeof payload.verify_sign === 'string' ? payload.verify_sign.trim() : '';
  const verifyKeyRaw = typeof payload.verify_key === 'string' ? payload.verify_key.trim() : '';
  if (!verifySign || !verifyKeyRaw || !storePassword) {
    return false;
  }

  const keys = verifyKeyRaw
    .split(',')
    .map((k) => k.trim())
    .filter(Boolean);
  if (keys.length === 0) return false;

  const storePasswdMd5 = crypto.createHash('md5').update(storePassword).digest('hex');
  const map: Record<string, string> = { store_passwd: storePasswdMd5 };
  for (const key of keys) {
    if (key === 'store_passwd') continue;
    const rawVal = payload[key];
    map[key] = rawVal === undefined || rawVal === null ? '' : String(rawVal);
  }

  const sortedQuery = Object.keys(map)
    .sort()
    .map((k) => `${k}=${map[k]}`)
    .join('&');
  const expectedHash = crypto.createHash('md5').update(sortedQuery).digest('hex');

  const expectedBuf = Buffer.from(expectedHash.toLowerCase(), 'utf8');
  const receivedBuf = Buffer.from(verifySign.toLowerCase(), 'utf8');

  return (
    expectedBuf.length === receivedBuf.length &&
    crypto.timingSafeEqual(expectedBuf, receivedBuf)
  );
}
