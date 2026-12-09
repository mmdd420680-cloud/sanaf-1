export const PENDING_AUTH_RETURN_KEY = 'novara_pending_auth_return_to';

const AUTH_LOOP_PATH_PREFIXES = [
  '/register',
  '/signup',
  '/login',
  '/verify-email',
  '/reset-password',
];

export function isAuthRoutePath(pathname: string): boolean {
  const normalized = (pathname || '/').trim().toLowerCase().replace(/\/+$/, '') || '/';
  return AUTH_LOOP_PATH_PREFIXES.some(
    (prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`)
  );
}

/**
 * Validates and normalizes an internal redirect target.
 * Returns null if the candidate is empty, unsafe (external host, protocol-relative,
 * javascript:/data: scheme, control chars/backslashes), or points to an auth loop route.
 */
export function parseSafeReturnTo(raw?: string | null, allowedOrigin?: string): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // Block control chars and backslashes used in parser-differential open redirects (e.g. /\evil.com)
  const hasControlOrBackslash = Array.from(trimmed).some((ch) => {
    const code = ch.charCodeAt(0);
    return code <= 0x1f || code === 0x7f || ch === '\\';
  });
  if (hasControlOrBackslash) {
    return null;
  }

  let candidate = trimmed;

  // Handle full URLs ONLY if an allowedOrigin was provided and matches strictly
  if (/^[a-zA-Z][a-zA-Z\d+.-]*:/.test(candidate)) {
    if (!allowedOrigin) return null;
    try {
      const parsed = new URL(candidate);
      const originParsed = new URL(allowedOrigin);
      if (parsed.origin !== originParsed.origin) {
        return null;
      }
      candidate = `${parsed.pathname}${parsed.search}${parsed.hash}`;
    } catch {
      return null;
    }
  }

  // Must start with a single forward slash; reject protocol-relative URLs like //evil.com
  if (!candidate.startsWith('/') || candidate.startsWith('//')) {
    return null;
  }

  try {
    const resolved = new URL(candidate, 'https://novara.internal');
    if (resolved.origin !== 'https://novara.internal') {
      return null;
    }
    if (isAuthRoutePath(resolved.pathname)) {
      return null;
    }
    return `${resolved.pathname}${resolved.search}${resolved.hash}`;
  } catch {
    return null;
  }
}

export function sanitizeReturnTo(
  raw?: string | null,
  options: { fallback?: string; allowedOrigin?: string } = {}
): string {
  const fallback = options.fallback ?? '/';
  return parseSafeReturnTo(raw, options.allowedOrigin) ?? fallback;
}

export function resolvePostAuthDestination(params: {
  stateFrom?: string | null;
  queryRedirect?: string | null;
  sessionStored?: string | null;
  fallback?: string;
  allowedOrigin?: string;
}): string {
  const origin =
    params.allowedOrigin ??
    (typeof window !== 'undefined' ? window.location.origin : undefined);

  const candidates = [params.stateFrom, params.queryRedirect, params.sessionStored];
  for (const candidate of candidates) {
    const safe = parseSafeReturnTo(candidate, origin);
    if (safe) return safe;
  }
  return params.fallback ?? '/';
}

export function buildIntendedPath(pathname: string, search = '', hash = ''): string | null {
  return parseSafeReturnTo(`${pathname}${search}${hash}`);
}

export function savePendingAuthReturnTo(raw?: string | null): string | null {
  const origin = typeof window !== 'undefined' ? window.location.origin : undefined;
  const safe = parseSafeReturnTo(raw, origin);
  if (!safe) return null;
  if (typeof window !== 'undefined') {
    try {
      window.sessionStorage.setItem(PENDING_AUTH_RETURN_KEY, safe);
    } catch {
      // Ignore storage quota/privacy mode failures
    }
  }
  return safe;
}

export function readPendingAuthReturnTo(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(PENDING_AUTH_RETURN_KEY);
    return parseSafeReturnTo(raw, window.location.origin);
  } catch {
    return null;
  }
}

export function clearPendingAuthReturnTo(): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(PENDING_AUTH_RETURN_KEY);
  } catch {
    // Ignore storage failures
  }
}
