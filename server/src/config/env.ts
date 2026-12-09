import crypto from 'node:crypto';
import dotenv from 'dotenv';

dotenv.config();

const EPHEMERAL_JWT_SECRET = crypto.randomBytes(32).toString('hex');

const WEAK_PLACEHOLDER_SECRETS = new Set([
  'secret',
  'changeme',
  'change-me',
  'change_me',
  'jwt-secret',
  'your-secret-key',
  'supersecret',
  'novara-secret',
  'test-secret',
  'dev-secret',
]);

export function resolveAdminBootstrapCredentials(
  source: Record<string, string | undefined> = process.env
): { email: string; password: string; isConfigured: boolean; isPartial: boolean } {
  const email = (source.ADMIN_EMAIL || source.SUPER_ADMIN_EMAIL || '').trim().toLowerCase();
  const password = (source.ADMIN_PASSWORD || source.SUPER_ADMIN_PASSWORD || '').trim();
  const isConfigured = Boolean(email && password);
  const isPartial = Boolean((email && !password) || (!email && password));
  return { email, password, isConfigured, isPartial };
}

export function resolvePaymentEnvironment(source: Record<string, string | undefined> = process.env) {
  const isLiveExplicit = source.SSLCOMMERZ_IS_LIVE === 'true';
  const isSandboxExplicitFalse = source.PAYMENT_SANDBOX === 'false';
  const isSandboxExplicitTrue = source.PAYMENT_SANDBOX === 'true';
  const conflictingModeFlags = isLiveExplicit && isSandboxExplicitTrue;

  const sandbox = isLiveExplicit ? false : !isSandboxExplicitFalse;

  const legacyStoreId = source.PAYMENT_STORE_ID?.trim() || source.SSLCOMMERZ_STORE_ID?.trim() || '';
  const legacyStorePassword =
    source.PAYMENT_STORE_PASSWORD?.trim() || source.SSLCOMMERZ_STORE_PASSWORD?.trim() || '';

  const sandboxStoreId = source.SSLCOMMERZ_SANDBOX_STORE_ID?.trim() || (sandbox ? legacyStoreId : '');
  const sandboxStorePassword =
    source.SSLCOMMERZ_SANDBOX_STORE_PASSWORD?.trim() || (sandbox ? legacyStorePassword : '');

  const liveStoreId = source.SSLCOMMERZ_LIVE_STORE_ID?.trim() || (!sandbox ? legacyStoreId : '');
  const liveStorePassword =
    source.SSLCOMMERZ_LIVE_STORE_PASSWORD?.trim() || (!sandbox ? legacyStorePassword : '');

  const storeId = sandbox ? sandboxStoreId : liveStoreId;
  const storePassword = sandbox ? sandboxStorePassword : liveStorePassword;
  const parsedTtl = Number(source.PAYMENT_RESERVATION_TTL_MINUTES || 30);
  const reservationTtlMinutes = Number.isFinite(parsedTtl)
    ? Math.max(5, Math.min(240, Math.round(parsedTtl)))
    : 30;

  return {
    provider: source.PAYMENT_PROVIDER?.trim() || 'sslcommerz',
    sandbox,
    isLiveExplicit,
    conflictingModeFlags,
    storeId,
    storePassword,
    sandboxStoreId,
    sandboxStorePassword,
    liveStoreId,
    liveStorePassword,
    webhookSecret: source.PAYMENT_WEBHOOK_SECRET?.trim() || '',
    reservationTtlMinutes,
    isGatewayConfigured: Boolean(storeId && storePassword),
  };
}

export interface StartupSecurityValidationInput {
  isProd: boolean;
  hasConfiguredJwtSecret: boolean;
  jwtSecret: string;
  appUrl?: string;
  payment: {
    sandbox: boolean;
    isLiveExplicit: boolean;
    conflictingModeFlags: boolean;
    storeId: string;
    storePassword: string;
    sandboxStoreId: string;
    liveStoreId: string;
    isGatewayConfigured: boolean;
  };
}

export function validateStartupSecurityConfig(config: StartupSecurityValidationInput): string[] {
  const errors: string[] = [];

  if (config.payment.conflictingModeFlags) {
    errors.push(
      'Conflicting SSLCommerz mode configuration: SSLCOMMERZ_IS_LIVE=true cannot be combined with PAYMENT_SANDBOX=true.'
    );
  }

  if (config.payment.isLiveExplicit && !config.payment.isGatewayConfigured) {
    errors.push(
      'SSLCOMMERZ_IS_LIVE=true requires live gateway credentials (SSLCOMMERZ_LIVE_STORE_ID and SSLCOMMERZ_LIVE_STORE_PASSWORD).'
    );
  }

  if (
    !config.payment.sandbox &&
    config.payment.sandboxStoreId &&
    config.payment.liveStoreId &&
    config.payment.sandboxStoreId === config.payment.liveStoreId
  ) {
    errors.push(
      'Live payment mode cannot reuse sandbox store credentials (SSLCOMMERZ_LIVE_STORE_ID must differ from SSLCOMMERZ_SANDBOX_STORE_ID).'
    );
  }

  if (config.isProd && !config.payment.sandbox && config.appUrl) {
    const normalizedUrl = config.appUrl.trim().toLowerCase();
    if (!normalizedUrl.startsWith('https://') || /^https:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(normalizedUrl)) {
      errors.push(
        'Production live SSLCommerz mode requires a public HTTPS APP_URL for gateway callbacks and IPN verification.'
      );
    }
  }

  if (config.isProd) {
    const trimmedSecret = config.jwtSecret.trim();
    if (!config.hasConfiguredJwtSecret || trimmedSecret.length < 32) {
      errors.push(
        'Production startup requires a strong JWT_SECRET environment variable (at least 32 characters).'
      );
    } else if (WEAK_PLACEHOLDER_SECRETS.has(trimmedSecret.toLowerCase())) {
      errors.push('Production JWT_SECRET cannot use a weak placeholder value.');
    }
  }

  return errors;
}

export function assertProductionStartupConfig(config: StartupSecurityValidationInput = env): void {
  const errors = validateStartupSecurityConfig(config);
  if (errors.length > 0) {
    throw new Error(`[Startup Security Error] ${errors.join(' ')}`);
  }
}

const resolvedAdmin = resolveAdminBootstrapCredentials(process.env);
if (resolvedAdmin.isPartial) {
  console.warn(
    '[Env Warning] Both ADMIN_EMAIL and ADMIN_PASSWORD (or SUPER_ADMIN_EMAIL and SUPER_ADMIN_PASSWORD) must be set together to provision an admin user.'
  );
}

export function isPlaceholderMongoUri(uri: string): boolean {
  const trimmed = uri.trim();
  if (!trimmed) return false;
  if (/<[^>\s]+>/.test(trimmed)) return true;
  if (/@(?:cluster|your[_-]?cluster)\.mongodb\.net(?:\/|\?|$)/i.test(trimmed)) return true;
  return false;
}

export function resolveConfiguredMongoUri(rawUri?: string): {
  uri: string;
  ignoredReason: string | null;
} {
  const trimmed = rawUri?.trim() || '';
  if (!trimmed) {
    return { uri: '', ignoredReason: null };
  }
  if (!/^mongodb(?:\+srv)?:\/\//i.test(trimmed)) {
    return {
      uri: '',
      ignoredReason:
        'MONGODB_URI does not start with mongodb:// or mongodb+srv:// and will be treated as unconfigured.',
    };
  }
  if (isPlaceholderMongoUri(trimmed)) {
    return {
      uri: '',
      ignoredReason:
        'MONGODB_URI contains an unresolved placeholder template (e.g. <cluster>.mongodb.net) and will be treated as unconfigured until replaced with a real MongoDB Atlas URI.',
    };
  }
  return { uri: trimmed, ignoredReason: null };
}

function parseCorsOrigins(
  source: Record<string, string | undefined> = process.env
): string[] {
  const raw = [
    source.APP_URL,
    source.CLIENT_URL,
    source.RENDER_EXTERNAL_URL,
    ...(source.CORS_ORIGINS ? source.CORS_ORIGINS.split(',') : []),
  ];
  const normalized = new Set<string>();
  for (const item of raw) {
    const trimmed = item?.trim().replace(/\/$/, '');
    if (trimmed && /^https?:\/\//i.test(trimmed)) {
      normalized.add(trimmed);
    }
  }
  return [...normalized];
}

export function resolveEmailEnvironment(
  source: Record<string, string | undefined> = process.env
) {
  const provider = (source.EMAIL_PROVIDER?.trim() || 'smtp').toLowerCase();
  const host = source.SMTP_HOST?.trim() || '';
  const rawPort = source.SMTP_PORT?.trim();
  const parsedPort = Number(rawPort || 587);
  const hasValidPort = Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort <= 65535;
  const port = hasValidPort ? parsedPort : 587;

  const rawSecure = source.SMTP_SECURE?.trim().toLowerCase();
  const secure = rawSecure ? rawSecure === 'true' : port === 465;

  const user = source.SMTP_USER?.trim() || '';
  const pass = source.SMTP_PASS || '';
  const fromEmail =
    source.SMTP_FROM_EMAIL?.trim() ||
    source.EMAIL_FROM?.trim() ||
    (user.includes('@') ? user : '') ||
    '';
  const fromName = source.SMTP_FROM_NAME?.trim() || 'NOVARA COMMERCE';

  const connectionTimeoutMs = Math.max(
    2000,
    Math.min(60000, Number(source.SMTP_CONNECTION_TIMEOUT_MS?.trim() || 10000) || 10000)
  );
  const greetingTimeoutMs = Math.max(
    2000,
    Math.min(60000, Number(source.SMTP_GREETING_TIMEOUT_MS?.trim() || 10000) || 10000)
  );
  const socketTimeoutMs = Math.max(
    3000,
    Math.min(120000, Number(source.SMTP_SOCKET_TIMEOUT_MS?.trim() || 15000) || 15000)
  );

  const missingFields: string[] = [];
  if (provider !== 'smtp') missingFields.push('EMAIL_PROVIDER (must be smtp)');
  if (!host) missingFields.push('SMTP_HOST');
  if (rawPort && !hasValidPort) missingFields.push('SMTP_PORT (invalid port)');
  if (!user) missingFields.push('SMTP_USER');
  if (!pass.trim()) missingFields.push('SMTP_PASS');
  if (!fromEmail) missingFields.push('SMTP_FROM_EMAIL');

  return {
    provider,
    host,
    port,
    secure,
    user,
    pass,
    fromEmail,
    fromName,
    connectionTimeoutMs,
    greetingTimeoutMs,
    socketTimeoutMs,
    missingFields,
    get isConfigured() {
      return (
        this.provider === 'smtp' &&
        Boolean(this.host && hasValidPort && this.user && this.pass.trim() && this.fromEmail)
      );
    },
  };
}

const isProdEnv = process.env.NODE_ENV === 'production';
const configuredJwtSecret = process.env.JWT_SECRET?.trim() || '';
const paymentEnv = resolvePaymentEnvironment(process.env);
const resolvedMongo = resolveConfiguredMongoUri(process.env.MONGODB_URI);
const resolvedEmail = resolveEmailEnvironment(process.env);

export const env = {
  nodeEnv: process.env.NODE_ENV || 'development',
  isProd: isProdEnv,
  port: Number(process.env.PORT || 3000),
  appUrl: (
    process.env.APP_URL ||
    process.env.RENDER_EXTERNAL_URL ||
    process.env.CLIENT_URL ||
    'http://localhost:3000'
  ).replace(/\/$/, ''),
  allowedCorsOrigins: parseCorsOrigins(process.env),
  mongodbUri: resolvedMongo.uri,
  mongodbUriNotice: resolvedMongo.ignoredReason,
  jwtSecret: isProdEnv ? configuredJwtSecret : configuredJwtSecret || EPHEMERAL_JWT_SECRET,
  hasConfiguredJwtSecret: Boolean(configuredJwtSecret),
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '7d',
  adminEmail: resolvedAdmin.email,
  adminPassword: resolvedAdmin.password,
  superAdminEmail: resolvedAdmin.email,
  superAdminPassword: resolvedAdmin.password,
  cloudinary: {
    cloudName: process.env.CLOUDINARY_CLOUD_NAME?.trim() || '',
    apiKey: process.env.CLOUDINARY_API_KEY?.trim() || '',
    apiSecret: process.env.CLOUDINARY_API_SECRET?.trim() || '',
    get isConfigured() {
      return Boolean(this.cloudName && this.apiKey && this.apiSecret);
    },
  },
  email: resolvedEmail,
  oauth: {
    googleClientId: process.env.GOOGLE_CLIENT_ID?.trim() || '',
    googleClientSecret: process.env.GOOGLE_CLIENT_SECRET?.trim() || '',
    facebookAppId: process.env.FACEBOOK_APP_ID?.trim() || '',
    facebookAppSecret: process.env.FACEBOOK_APP_SECRET?.trim() || '',
    get isGoogleConfigured() {
      return Boolean(this.googleClientId && this.googleClientSecret);
    },
    get isFacebookConfigured() {
      return Boolean(this.facebookAppId && this.facebookAppSecret);
    },
  },
  payment: paymentEnv,
  sms: {
    provider: process.env.SMS_PROVIDER?.trim() || '',
    apiUrl: process.env.SMS_API_URL?.trim() || '',
    apiKey: process.env.SMS_API_KEY?.trim() || '',
    senderId: process.env.SMS_SENDER_ID?.trim() || 'NOVARA',
    get isConfigured() {
      return Boolean(this.apiUrl && this.apiKey);
    },
  },
};
