import { apiRequest } from './api.ts';

export type OAuthProvider = 'google' | 'facebook';

export interface PopupWindowLike {
  closed?: boolean;
  focus: () => void;
  close: () => void;
  location: { href: string; replace?: (url: string) => void };
}

export interface LaunchOAuthOptions {
  provider: OAuthProvider;
  openerOrigin: string;
  returnTo?: string;
  fetchUrl?: (requestPath: string) => Promise<{ url: string }>;
  openWindow?: (url: string, target: string, features: string) => PopupWindowLike | null;
  navigateRedirect?: (url: string) => void;
  isInIframe?: boolean;
  onPopupOpened?: (popup: PopupWindowLike) => void;
}

export type LaunchOAuthResult =
  | { status: 'popup_opened'; popup: PopupWindowLike }
  | { status: 'redirecting'; url: string };

export function computePopupFeatures(win?: {
  screenX?: number;
  screenY?: number;
  outerWidth?: number;
  outerHeight?: number;
}): string {
  const width = 540;
  const height = 660;
  const screenX = typeof win?.screenX === 'number' ? win.screenX : 0;
  const screenY = typeof win?.screenY === 'number' ? win.screenY : 0;
  const outerWidth = typeof win?.outerWidth === 'number' && win.outerWidth > 0 ? win.outerWidth : 1024;
  const outerHeight = typeof win?.outerHeight === 'number' && win.outerHeight > 0 ? win.outerHeight : 768;
  const left = Math.max(0, Math.round(screenX + (outerWidth - width) / 2));
  const top = Math.max(0, Math.round(screenY + (outerHeight - height) / 2));
  return `width=${width},height=${height},left=${left},top=${top},scrollbars=yes,resizable=yes`;
}

export function isPopupBlocked(popup: PopupWindowLike | null | undefined): boolean {
  return !popup || Boolean(popup.closed);
}

export function preopenOAuthPopup(
  provider: OAuthProvider,
  openWindow: (url: string, target: string, features: string) => PopupWindowLike | null,
  features: string
): PopupWindowLike | null {
  return openWindow('about:blank', `novara_${provider}_oauth`, features);
}

export function sanitizeClientReturnTo(raw?: string | null): string {
  if (!raw || typeof raw !== 'string') return '/';
  const cleaned = raw.replace(/[\r\n\0]/g, '').trim();
  if (!cleaned.startsWith('/') || cleaned.startsWith('//') || cleaned.startsWith('/\\')) {
    return '/';
  }
  return cleaned;
}

export function readOAuthErrorFromSearch(search: string): string | null {
  if (!search) return null;
  const params = new URLSearchParams(search);
  const raw = params.get('oauth_error');
  return raw && raw.trim() ? raw.trim() : null;
}

/**
 * Opens the OAuth popup synchronously inside the user's click handler before awaiting
 * the backend URL request so modern browsers do not block the popup.
 * Falls back cleanly to a top-level redirect flow when popups are blocked outside iframes.
 */
export async function launchOAuthFlow(options: LaunchOAuthOptions): Promise<LaunchOAuthResult> {
  const fetchUrl =
    options.fetchUrl ||
    ((requestPath: string) => apiRequest<{ url: string }>(requestPath));
  const openWindow =
    options.openWindow ||
    ((url: string, target: string, features: string) =>
      window.open(url, target, features) as unknown as PopupWindowLike | null);
  const navigateRedirect =
    options.navigateRedirect || ((url: string) => window.location.assign(url));
  const inIframe =
    typeof options.isInIframe === 'boolean'
      ? options.isInIframe
      : typeof window !== 'undefined' && window.self !== window.top;

  const features = computePopupFeatures(typeof window !== 'undefined' ? window : undefined);
  // Synchronous open during click gesture
  const popup = preopenOAuthPopup(options.provider, openWindow, features);

  if (isPopupBlocked(popup)) {
    if (inIframe) {
      throw new Error(
        'Popup was blocked by your browser. Please allow popups for this site and try again.'
      );
    }
    const redirectQuery = new URLSearchParams({
      openerOrigin: options.openerOrigin,
      mode: 'redirect',
      returnTo: sanitizeClientReturnTo(options.returnTo),
    });
    const res = await fetchUrl(
      `/api/auth/oauth/${options.provider}/url?${redirectQuery.toString()}`
    );
    navigateRedirect(res.url);
    return { status: 'redirecting', url: res.url };
  }

  try {
    const popupQuery = new URLSearchParams({
      openerOrigin: options.openerOrigin,
    });
    const res = await fetchUrl(
      `/api/auth/oauth/${options.provider}/url?${popupQuery.toString()}`
    );
    if (popup!.closed) {
      throw new Error('Sign-in window was closed before authentication started.');
    }
    if (typeof popup!.location?.replace === 'function') {
      popup!.location.replace(res.url);
    } else {
      popup!.location.href = res.url;
    }
    try {
      popup!.focus();
    } catch {
      // Ignore cross-window focus errors
    }
    options.onPopupOpened?.(popup!);
    return { status: 'popup_opened', popup: popup! };
  } catch (err) {
    try {
      if (popup && !popup.closed) {
        popup.close();
      }
    } catch {
      // Ignore close error on already-closed popup
    }
    throw err;
  }
}
