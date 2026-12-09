import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { env } from '../config/env.ts';
import { UserModel, type IUser } from '../modules/users/user.model.ts';
import { isStaffRole, type Permission, type StaffRole } from '../../../shared/rbac.ts';
import { getEffectivePermissionsForRole, userHasEffectivePermission } from '../services/rbac.service.ts';

export interface AuthJwtPayload {
  sub: string;
  role: StaffRole;
  tv?: number;
}

export interface AuthenticatedRequest extends Request {
  user?: IUser;
  authPayload?: AuthJwtPayload;
  effectivePermissions?: Permission[];
}

export const AUTH_COOKIE_NAME = 'novara_token';
export const CSRF_COOKIE_NAME = 'novara_csrf';

export function hasUsableJwtSecret(): boolean {
  if (env.isProd) {
    return Boolean(env.hasConfiguredJwtSecret && env.jwtSecret.trim().length >= 32);
  }
  return Boolean(env.jwtSecret && env.jwtSecret.trim().length >= 16);
}

export function signAuthToken(
  userId: string,
  role: StaffRole,
  tokenVersion = 0,
  expiresInSeconds?: number
): string {
  if (!hasUsableJwtSecret()) {
    throw Object.assign(new Error('Authentication secret is not configured.'), {
      statusCode: 503,
      code: 'AUTH_MISCONFIGURED',
    });
  }
  return jwt.sign({ sub: userId, role, tv: tokenVersion }, env.jwtSecret, {
    expiresIn: (expiresInSeconds ?? env.jwtExpiresIn) as jwt.SignOptions['expiresIn'],
  });
}

export function getCookieSecurityOptions(req?: Request): {
  secure: boolean;
  sameSite: 'none' | 'lax';
  partitioned?: boolean;
} {
  if (!req) {
    return { secure: true, sameSite: 'none', partitioned: true };
  }
  const forwardedProto = String(req.headers['x-forwarded-proto'] || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  const isHttps = Boolean(req.secure || forwardedProto === 'https');
  if (isHttps) {
    return { secure: true, sameSite: 'none', partitioned: true };
  }
  return { secure: false, sameSite: 'lax' };
}

export function issueCsrfCookie(res: Response, maxAgeMs?: number): string {
  const secOpts = getCookieSecurityOptions(res.req);
  const existing = res.req?.cookies?.[CSRF_COOKIE_NAME];
  const csrfToken =
    typeof existing === 'string' && existing.length >= 24
      ? existing
      : crypto.randomBytes(24).toString('hex');
  res.cookie(CSRF_COOKIE_NAME, csrfToken, {
    httpOnly: false,
    ...secOpts,
    maxAge: maxAgeMs ?? 7 * 24 * 60 * 60 * 1000,
    path: '/',
  });
  return csrfToken;
}

export function setAuthCookie(res: Response, token: string, maxAgeMs?: number): void {
  const secOpts = getCookieSecurityOptions(res.req);
  res.cookie(AUTH_COOKIE_NAME, token, {
    httpOnly: true,
    ...secOpts,
    maxAge: maxAgeMs ?? 7 * 24 * 60 * 60 * 1000,
    path: '/',
  });
  issueCsrfCookie(res, maxAgeMs);
}

export function clearAuthCookie(res: Response): void {
  const secOpts = getCookieSecurityOptions(res.req);
  res.clearCookie(AUTH_COOKIE_NAME, {
    httpOnly: true,
    ...secOpts,
    path: '/',
  });
  res.clearCookie(CSRF_COOKIE_NAME, {
    httpOnly: false,
    ...secOpts,
    path: '/',
  });
}

export function extractAuthToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (authHeader?.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  const cookieToken = req.cookies?.[AUTH_COOKIE_NAME];
  if (typeof cookieToken === 'string' && cookieToken.length > 0) {
    return cookieToken;
  }
  return null;
}

function isTrustedRequestOrigin(candidateOrigin: string, hostHeader?: string | string[]): boolean {
  try {
    const parsed = new URL(candidateOrigin);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return false;
    }
    const normalized = parsed.origin.replace(/\/$/, '');
    const primaryHost = String(hostHeader || '')
      .split(',')[0]
      .trim()
      .toLowerCase();
    if (primaryHost && parsed.host.toLowerCase() === primaryHost) {
      return true;
    }
    if (normalized === env.appUrl || env.allowedCorsOrigins.includes(normalized)) {
      return true;
    }
    if (!env.isProd) {
      const isLocalhost = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(normalized);
      const isAiStudioPreview =
        /^https:\/\/ais-(dev|pre)-[a-z0-9-]+\.[a-z0-9-]+\.run\.app$/i.test(normalized);
      if (isLocalhost || isAiStudioPreview) {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

export function isCsrfSafeRequest(req: Request): boolean {
  if (req.headers.authorization?.startsWith('Bearer ')) {
    return true;
  }

  const host = req.headers['x-forwarded-host'] || req.headers.host;
  const originHeader = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
  const refererHeader = typeof req.headers.referer === 'string' ? req.headers.referer.trim() : '';

  if (originHeader) {
    if (!isTrustedRequestOrigin(originHeader, host)) {
      return false;
    }
  } else if (refererHeader) {
    if (!isTrustedRequestOrigin(refererHeader, host)) {
      return false;
    }
  } else {
    const secFetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
    if (secFetchSite && secFetchSite !== 'same-origin') {
      return false;
    }
    if (!req.headers['x-requested-with'] && env.isProd) {
      return false;
    }
  }

  const csrfCookie = req.cookies?.[CSRF_COOKIE_NAME];
  const csrfHeaderRaw = req.headers['x-csrf-token'];
  const csrfHeader = typeof csrfHeaderRaw === 'string' ? csrfHeaderRaw.trim() : '';
  if (typeof csrfCookie === 'string' && csrfCookie.length >= 16) {
    if (!csrfHeader || csrfHeader.length !== csrfCookie.length) {
      return false;
    }
    try {
      return crypto.timingSafeEqual(Buffer.from(csrfHeader), Buffer.from(csrfCookie));
    } catch {
      return false;
    }
  }

  return Boolean(originHeader || refererHeader || req.headers['x-requested-with']);
}

export async function optionalAuth(
  req: AuthenticatedRequest,
  _res: Response,
  next: NextFunction
): Promise<void> {
  try {
    if (!hasUsableJwtSecret()) {
      next();
      return;
    }
    const token = extractAuthToken(req);
    if (!token) {
      next();
      return;
    }
    const decoded = jwt.verify(token, env.jwtSecret) as AuthJwtPayload;
    const user = await UserModel.findById(decoded.sub);
    if (user && user.isActive && (decoded.tv ?? 0) === (user.tokenVersion ?? 0)) {
      req.user = user;
      req.authPayload = decoded;
      req.effectivePermissions = await getEffectivePermissionsForRole(user.role);
    }
  } catch {
    // Invalid or expired token treated as unauthenticated for optionalAuth
  }
  next();
}

export async function requireAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    if (!hasUsableJwtSecret()) {
      res.status(503).json({
        error: 'Authentication service misconfigured',
        code: 'AUTH_MISCONFIGURED',
        message: 'Server JWT configuration is invalid.',
      });
      return;
    }
    const token = extractAuthToken(req);
    if (!token) {
      res.status(401).json({
        error: 'Authentication required',
        code: 'AUTH_REQUIRED',
        message: 'Please sign in to continue.',
      });
      return;
    }

    const decoded = jwt.verify(token, env.jwtSecret) as AuthJwtPayload;
    const user = await UserModel.findById(decoded.sub);
    if (!user || !user.isActive || (decoded.tv ?? 0) !== (user.tokenVersion ?? 0)) {
      res.status(401).json({
        error: 'Account unavailable',
        code: 'AUTH_INVALID',
        message: 'Your session is invalid or expired. Please sign in again.',
      });
      return;
    }

    // For cookie-authenticated state-changing requests, enforce Origin/Referer + CSRF double-submit check
    const isMutation = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method);
    if (isMutation && !isCsrfSafeRequest(req)) {
      res.status(403).json({
        error: 'CSRF verification failed',
        code: 'CSRF_BLOCKED',
      });
      return;
    }

    req.user = user;
    req.authPayload = decoded;
    req.effectivePermissions = await getEffectivePermissionsForRole(user.role);
    next();
  } catch (err) {
    const errName = err instanceof Error ? err.name : '';
    const isJwtError =
      errName === 'JsonWebTokenError' ||
      errName === 'TokenExpiredError' ||
      errName === 'NotBeforeError';
    if (isJwtError) {
      res.status(401).json({
        error: 'Invalid or expired session',
        code: 'TOKEN_EXPIRED',
        message: 'Please sign in again.',
      });
      return;
    }
    next(err);
  }
}

export function requireStaff(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): void {
  if (!req.user || !isStaffRole(req.user.role)) {
    res.status(403).json({
      error: 'Forbidden',
      code: 'STAFF_ONLY',
      message: 'Staff authorization is required for this resource.',
    });
    return;
  }
  next();
}

export function requirePermission(permission: Permission) {
  return async (req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const allowed = req.user
        ? await userHasEffectivePermission(req.user, permission, req.effectivePermissions)
        : false;
      if (!allowed) {
        res.status(403).json({
          error: 'Insufficient permissions',
          code: 'PERMISSION_DENIED',
          message: `Required permission: ${permission}`,
        });
        return;
      }
      next();
    } catch (err) {
      next(err);
    }
  };
}
