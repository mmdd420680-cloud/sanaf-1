import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildIntendedPath,
  isAuthRoutePath,
  parseSafeReturnTo,
  resolvePostAuthDestination,
  sanitizeReturnTo,
} from './authRedirect.ts';
import { isValidBangladeshPhone } from './bangladeshLocations.ts';
import { validateCustomerRegistrationInput } from './security.ts';

test('isAuthRoutePath detects registration, login, and verification loop routes', () => {
  assert.equal(isAuthRoutePath('/register'), true);
  assert.equal(isAuthRoutePath('/register/'), true);
  assert.equal(isAuthRoutePath('/signup'), true);
  assert.equal(isAuthRoutePath('/login'), true);
  assert.equal(isAuthRoutePath('/verify-email'), true);
  assert.equal(isAuthRoutePath('/reset-password'), true);

  assert.equal(isAuthRoutePath('/'), false);
  assert.equal(isAuthRoutePath('/shop'), false);
  assert.equal(isAuthRoutePath('/product/sony-wh-1000xm5'), false);
  assert.equal(isAuthRoutePath('/checkout'), false);
});

test('parseSafeReturnTo and sanitizeReturnTo block open redirects and auth loops', () => {
  assert.equal(parseSafeReturnTo('/product/example?color=green#reviews'), '/product/example?color=green#reviews');
  assert.equal(parseSafeReturnTo('/checkout'), '/checkout');

  // External origins & protocol-relative URLs rejected
  assert.equal(parseSafeReturnTo('https://evil.example/phish'), null);
  assert.equal(parseSafeReturnTo('http://evil.example'), null);
  assert.equal(parseSafeReturnTo('//evil.example/login'), null);
  assert.equal(parseSafeReturnTo('/\\evil.example'), null);
  assert.equal(parseSafeReturnTo('javascript:alert(1)'), null);
  assert.equal(parseSafeReturnTo('data:text/html,<script>alert(1)</script>'), null);

  // Auth route loops rejected
  assert.equal(parseSafeReturnTo('/register'), null);
  assert.equal(parseSafeReturnTo('/register?redirect=/shop'), null);
  assert.equal(parseSafeReturnTo('/signup'), null);
  assert.equal(parseSafeReturnTo('/login'), null);

  // Same-origin full URL normalized safely
  assert.equal(
    parseSafeReturnTo('https://shop.novara.test/cart?coupon=SAVE10', 'https://shop.novara.test'),
    '/cart?coupon=SAVE10'
  );
  assert.equal(
    parseSafeReturnTo('https://other.novara.test/cart', 'https://shop.novara.test'),
    null
  );

  // Fallback defaults to '/'
  assert.equal(sanitizeReturnTo('//evil.com'), '/');
  assert.equal(sanitizeReturnTo('/register'), '/');
  assert.equal(sanitizeReturnTo(''), '/');
});

test('resolvePostAuthDestination respects priority order and safely falls through invalid candidates', () => {
  assert.equal(
    resolvePostAuthDestination({
      stateFrom: '/product/earbuds-pro',
      queryRedirect: '/shop',
      sessionStored: '/cart',
      fallback: '/',
    }),
    '/product/earbuds-pro'
  );

  // Unsafe stateFrom falls through to queryRedirect
  assert.equal(
    resolvePostAuthDestination({
      stateFrom: '//evil.com',
      queryRedirect: '/checkout',
      sessionStored: '/shop',
      fallback: '/',
    }),
    '/checkout'
  );

  // Auth loop stateFrom & queryRedirect fall through to sessionStored
  assert.equal(
    resolvePostAuthDestination({
      stateFrom: '/register',
      queryRedirect: 'https://evil.com',
      sessionStored: '/account/wishlist',
      fallback: '/',
    }),
    '/account/wishlist'
  );

  // All invalid/missing -> '/'
  assert.equal(
    resolvePostAuthDestination({
      stateFrom: null,
      queryRedirect: '/login',
      sessionStored: '',
    }),
    '/'
  );

  assert.equal(buildIntendedPath('/shop', '?category=audio'), '/shop?category=audio');
  assert.equal(buildIntendedPath('/register', '?foo=1'), null);
});

test('validateCustomerRegistrationInput supports 4-field full-page registration without phone', () => {
  const valid = validateCustomerRegistrationInput(
    {
      name: 'Ayesha Rahman',
      email: 'ayesha@novara.test',
      password: 'Password123!',
      confirmPassword: 'Password123!',
    },
    isValidBangladeshPhone,
    undefined,
    { requirePhone: false, requireTermsCheckbox: false }
  );
  assert.equal(valid.valid, true);
  assert.deepEqual(valid.errors, {});

  // Invalid confirmPassword still rejected
  const mismatch = validateCustomerRegistrationInput(
    {
      name: 'Ayesha Rahman',
      email: 'ayesha@novara.test',
      password: 'Password123!',
      confirmPassword: 'OtherPassword123!',
    },
    isValidBangladeshPhone,
    undefined,
    { requirePhone: false, requireTermsCheckbox: false }
  );
  assert.equal(mismatch.valid, false);
  assert.ok(mismatch.errors.confirmPassword);

  // Optional non-empty invalid phone still caught
  const badOptionalPhone = validateCustomerRegistrationInput(
    {
      name: 'Ayesha Rahman',
      email: 'ayesha@novara.test',
      phone: '123',
      password: 'Password123!',
      confirmPassword: 'Password123!',
    },
    isValidBangladeshPhone,
    undefined,
    { requirePhone: false, requireTermsCheckbox: false }
  );
  assert.equal(badOptionalPhone.valid, false);
  assert.ok(badOptionalPhone.errors.phone);
});
