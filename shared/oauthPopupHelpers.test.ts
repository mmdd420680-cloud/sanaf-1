import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isPopupBlocked,
  launchOAuthFlow,
  readOAuthErrorFromSearch,
  sanitizeClientReturnTo,
  type PopupWindowLike,
} from '../src/lib/oauthPopup.ts';

test('launchOAuthFlow pre-opens about:blank popup synchronously BEFORE awaiting API URL and navigates it after resolve', async () => {
  const events: string[] = [];
  let navigatedUrl = '';
  let focused = false;
  let closedCalled = false;

  const fakePopup: PopupWindowLike = {
    closed: false,
    focus: () => {
      focused = true;
    },
    close: () => {
      closedCalled = true;
      fakePopup.closed = true;
    },
    location: {
      href: 'about:blank',
      replace: (url: string) => {
        events.push('popup.location.replace');
        navigatedUrl = url;
      },
    },
  };

  let resolveFetch!: (val: { url: string }) => void;
  const fetchPromise = new Promise<{ url: string }>((resolve) => {
    resolveFetch = resolve;
  });

  const flowPromise = launchOAuthFlow({
    provider: 'google',
    openerOrigin: 'https://shop.novara.test',
    returnTo: '/checkout',
    openWindow: (url, target) => {
      events.push(`open:${url}:${target}`);
      return fakePopup;
    },
    fetchUrl: (path) => {
      events.push(`fetch:${path}`);
      return fetchPromise;
    },
  });

  // Assert popup opened synchronously BEFORE fetch resolves (first two events in exact order)
  assert.equal(events[0], 'open:about:blank:novara_google_oauth');
  assert.equal(
    events[1],
    'fetch:/api/auth/oauth/google/url?openerOrigin=https%3A%2F%2Fshop.novara.test'
  );
  assert.equal(navigatedUrl, '');

  resolveFetch({ url: 'https://accounts.google.com/o/oauth2/v2/auth?state=abc' });
  const outcome = await flowPromise;

  assert.equal(outcome.status, 'popup_opened');
  assert.equal(navigatedUrl, 'https://accounts.google.com/o/oauth2/v2/auth?state=abc');
  assert.equal(focused, true);
  assert.equal(closedCalled, false);
});

test('launchOAuthFlow closes pre-opened blank popup cleanly when backend URL request fails', async () => {
  let closed = false;
  const fakePopup: PopupWindowLike = {
    closed: false,
    focus: () => {},
    close: () => {
      closed = true;
      fakePopup.closed = true;
    },
    location: { href: 'about:blank' },
  };

  await assert.rejects(
    () =>
      launchOAuthFlow({
        provider: 'facebook',
        openerOrigin: 'https://shop.novara.test',
        openWindow: () => fakePopup,
        fetchUrl: async () => {
          throw new Error('Facebook OAuth not configured');
        },
      }),
    /Facebook OAuth not configured/
  );

  assert.equal(closed, true);
});

test('launchOAuthFlow falls back to top-level redirect when popup is blocked outside iframe, and rejects inside iframe', async () => {
  let fetchedPath = '';
  let redirectedTo = '';

  const outcome = await launchOAuthFlow({
    provider: 'google',
    openerOrigin: 'https://shop.novara.test',
    returnTo: '/account?tab=orders',
    isInIframe: false,
    openWindow: () => null,
    fetchUrl: async (path) => {
      fetchedPath = path;
      return { url: 'https://accounts.google.com/o/oauth2/v2/auth?mode=redirect' };
    },
    navigateRedirect: (url) => {
      redirectedTo = url;
    },
  });

  assert.equal(outcome.status, 'redirecting');
  assert.ok(fetchedPath.includes('mode=redirect'));
  assert.ok(fetchedPath.includes('returnTo=%2Faccount%3Ftab%3Dorders'));
  assert.equal(redirectedTo, 'https://accounts.google.com/o/oauth2/v2/auth?mode=redirect');

  await assert.rejects(
    () =>
      launchOAuthFlow({
        provider: 'google',
        openerOrigin: 'https://shop.novara.test',
        isInIframe: true,
        openWindow: () => ({ closed: true, focus: () => {}, close: () => {}, location: { href: '' } }),
      }),
    /Popup was blocked/
  );
});

test('sanitizeClientReturnTo, isPopupBlocked, and readOAuthErrorFromSearch reject unsafe URLs', () => {
  assert.equal(sanitizeClientReturnTo('https://evil.example/phish'), '/');
  assert.equal(sanitizeClientReturnTo('//evil.example/phish'), '/');
  assert.equal(sanitizeClientReturnTo('/checkout?step=2'), '/checkout?step=2');
  assert.equal(isPopupBlocked(null), true);
  assert.equal(isPopupBlocked({ closed: true, focus: () => {}, close: () => {}, location: { href: '' } }), true);
  assert.equal(readOAuthErrorFromSearch('?oauth_error=Account%20exists'), 'Account exists');
  assert.equal(readOAuthErrorFromSearch('?mode=login'), null);
});
