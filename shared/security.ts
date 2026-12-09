export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function escapeXml(value: string): string {
  return escapeHtml(value);
}

export function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function isSafeDestinationUrl(
  url: string,
  options: { allowRelative?: boolean; allowEmpty?: boolean } = { allowRelative: true, allowEmpty: false }
): boolean {
  const trimmed = url.trim();
  if (!trimmed) return Boolean(options.allowEmpty);
  if (trimmed.startsWith('/')) {
    return Boolean(options.allowRelative) && !trimmed.startsWith('//');
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function sanitizeHref(url?: string | null): string | undefined {
  if (!url) return undefined;
  const trimmed = url.trim();
  if (!trimmed) return undefined;
  return isSafeDestinationUrl(trimmed, { allowRelative: true, allowEmpty: false }) ? trimmed : undefined;
}

export function sanitizeCsvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  let str = String(value);
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function parseCsvLine(line: string): string[] {
  const cols: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      cols.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  cols.push(current.trim());
  return cols;
}

export function normalizePhoneDigits(phone: string): string {
  return phone.replace(/\D/g, '');
}

export function shouldReleaseInventoryOnCancel(previousOrderStatus: string): boolean {
  return !['payment_failed', 'cancelled', 'refunded'].includes(previousOrderStatus);
}

export interface SecurityPolicyConfig {
  sessionTimeoutMinutes?: number;
  maxLoginAttempts?: number;
  lockoutMinutes?: number;
  minPasswordLength?: number;
  requireStrongPassword?: boolean;
  requireEmailVerification?: boolean;
}

const COMMON_WEAK_PASSWORDS = new Set([
  'password',
  'password1',
  'password12',
  'password123',
  'password1234',
  'password!123',
  '123456',
  '12345678',
  '123456789',
  '1234567890',
  '123456789012',
  'qwerty',
  'qwerty123',
  'qwertyuiop',
  'admin123',
  'admin123456',
  'superadmin123',
  'novara123',
  'novaracommerce',
  'welcome123',
  'letmein123',
  'changeme123',
  'iloveyou123',
  'abc123456',
  'passw0rd!',
]);

export function validatePasswordAgainstPolicy(
  password: string,
  policy?: SecurityPolicyConfig | null
): { valid: boolean; message?: string } {
  const minLen = Math.min(32, Math.max(8, Number(policy?.minPasswordLength ?? 12)));
  if (password.length < minLen) {
    return {
      valid: false,
      message: `Password must be at least ${minLen} characters long.`,
    };
  }
  const normalized = password.trim().toLowerCase();
  if (
    COMMON_WEAK_PASSWORDS.has(normalized) ||
    /^(.)\1+$/.test(password)
  ) {
    return {
      valid: false,
      message: 'This password is too common or predictable. Choose a stronger passphrase.',
    };
  }
  const requireStrong = policy?.requireStrongPassword ?? true;
  if (requireStrong) {
    const hasUpper = /[A-Z]/.test(password);
    const hasLower = /[a-z]/.test(password);
    const hasDigit = /\d/.test(password);
    const hasSpecial = /[^A-Za-z0-9]/.test(password);
    if (!hasUpper || !hasLower || !hasDigit || !hasSpecial) {
      return {
        valid: false,
        message:
          'Strong password policy requires uppercase, lowercase, numeric, and special characters.',
      };
    }
  }
  return { valid: true };
}

export function computeSessionTtl(
  sessionTimeoutMinutes?: number | null
): { expiresInSeconds: number; maxAgeMs: number } {
  const minutes = Math.min(43200, Math.max(15, Number(sessionTimeoutMinutes || 10080)));
  const expiresInSeconds = Math.round(minutes * 60);
  return {
    expiresInSeconds,
    maxAgeMs: expiresInSeconds * 1000,
  };
}

export function validateAdminLoginInput(input: {
  email: string;
  password: string;
}): { valid: boolean; email: string; errors: { email?: string; password?: string } } {
  const email = input.email.trim().toLowerCase();
  const errors: { email?: string; password?: string } = {};

  if (!email) {
    errors.email = 'Administrator email address is required.';
  } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    errors.email = 'Please enter a valid email address.';
  }

  if (!input.password) {
    errors.password = 'Password is required.';
  }

  return {
    valid: Object.keys(errors).length === 0,
    email,
    errors,
  };
}

export function getUserInitials(name?: string | null): string {
  const trimmed = (name || '').trim();
  if (!trimmed) return 'NC';
  const parts = trimmed.split(/\s+/).filter(Boolean);
  if (parts.length === 1) {
    return parts[0].charAt(0).toUpperCase();
  }
  return `${parts[0].charAt(0)}${parts[1].charAt(0)}`.toUpperCase();
}

function getFirstGrapheme(token: string): string {
  if (!token) return '';
  try {
    const SegmenterCtor = (
      Intl as unknown as {
        Segmenter?: new (
          locale?: string,
          opts?: { granularity: 'grapheme' }
        ) => { segment(input: string): Iterable<{ segment: string }> };
      }
    ).Segmenter;
    if (typeof SegmenterCtor === 'function') {
      for (const seg of new SegmenterCtor(undefined, { granularity: 'grapheme' }).segment(token)) {
        if (seg.segment) return seg.segment;
      }
    }
  } catch {
    // Fallback to code-point splitting when Intl.Segmenter is unavailable
  }
  return Array.from(token)[0] || '';
}

export function getAvatarInitials(name?: string | null): string {
  if (!name || typeof name !== 'string') return '';
  const trimmed = name.trim();
  if (!trimmed) return '';
  const lower = trimmed.toLowerCase();
  if (lower === 'null' || lower === 'undefined' || lower === 'n/a') return '';

  const meaningfulParts = trimmed
    .split(/\s+/)
    .map((part) => part.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''))
    .filter((part) => /[\p{L}\p{N}]/u.test(part));

  if (meaningfulParts.length === 0) return '';
  if (meaningfulParts.length === 1) {
    return getFirstGrapheme(meaningfulParts[0]).toLocaleUpperCase();
  }
  const first = getFirstGrapheme(meaningfulParts[0]);
  const last = getFirstGrapheme(meaningfulParts[meaningfulParts.length - 1]);
  return `${first}${last}`.toLocaleUpperCase();
}

export function isSafeAvatarImageSrc(src?: string | null): boolean {
  if (!src || typeof src !== 'string') return false;
  const trimmed = src.trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();
  if (lower === 'null' || lower === 'undefined' || lower === 'about:blank') return false;
  return isSafeDestinationUrl(trimmed, { allowRelative: true, allowEmpty: false });
}

export function validateFullName(name: string): {
  valid: boolean;
  normalized: string;
  message?: string;
} {
  const normalized = name.trim().replace(/\s+/g, ' ');
  if (normalized.length < 2) {
    return {
      valid: false,
      normalized,
      message: 'Please enter your complete full name (at least 2 characters).',
    };
  }
  if (normalized.length > 100) {
    return {
      valid: false,
      normalized,
      message: 'Full name must be 100 characters or fewer.',
    };
  }
  if (/[<>]/.test(normalized)) {
    return {
      valid: false,
      normalized,
      message: 'Full name contains invalid characters.',
    };
  }
  return { valid: true, normalized };
}

export function validateCustomerRegistrationInput(
  input: {
    name: string;
    email: string;
    phone?: string;
    password: string;
    confirmPassword: string;
    termsAccepted?: boolean;
  },
  isValidPhoneFn: (phone: string) => boolean,
  policy?: SecurityPolicyConfig | null,
  options?: {
    requirePhone?: boolean;
    requireTermsCheckbox?: boolean;
  }
): {
  valid: boolean;
  errors: {
    name?: string;
    email?: string;
    phone?: string;
    password?: string;
    confirmPassword?: string;
    termsAccepted?: string;
  };
} {
  const requirePhone = options?.requirePhone !== false;
  const requireTermsCheckbox = options?.requireTermsCheckbox !== false;
  const errors: {
    name?: string;
    email?: string;
    phone?: string;
    password?: string;
    confirmPassword?: string;
    termsAccepted?: string;
  } = {};

  const nameCheck = validateFullName(input.name);
  if (!nameCheck.valid) {
    errors.name = nameCheck.message;
  }

  const email = input.email.trim().toLowerCase();
  if (!email) {
    errors.email = 'Email address is required.';
  } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    errors.email = 'Please enter a valid email address.';
  }

  const phone = (input.phone || '').trim();
  if (requirePhone && !phone) {
    errors.phone = 'Bangladesh mobile number is required.';
  } else if (phone && !isValidPhoneFn(phone)) {
    errors.phone = 'Enter a valid Bangladesh mobile number (e.g. +880 17XXXXXXXX).';
  }

  const passCheck = validatePasswordAgainstPolicy(input.password, policy);
  if (!passCheck.valid) {
    errors.password = passCheck.message;
  }

  if (!input.confirmPassword) {
    errors.confirmPassword = 'Please confirm your password.';
  } else if (input.password !== input.confirmPassword) {
    errors.confirmPassword = 'Passwords do not match.';
  }

  if (requireTermsCheckbox && !input.termsAccepted) {
    errors.termsAccepted = 'You must accept the Terms & Conditions and Privacy Policy.';
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors,
  };
}
