import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

function installBrowserShims() {
  const storage = new Map<string, string>();
  const mockStorage = {
    getItem(key: string) {
      return storage.has(key) ? storage.get(key)! : null;
    },
    setItem(key: string, val: string) {
      storage.set(key, String(val));
    },
    removeItem(key: string) {
      storage.delete(key);
    },
    clear() {
      storage.clear();
    },
  };

  Object.defineProperty(globalThis, 'localStorage', {
    value: mockStorage,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'window', {
    value: {
      localStorage: mockStorage,
      sessionStorage: mockStorage,
    },
    configurable: true,
    writable: true,
  });
  return mockStorage;
}

test('cartSlice: stale mutation & sync responses do not overwrite newer state or reset loading prematurely', async () => {
  const storage = installBrowserShims();
  storage.clear();

  const { clearAuthSession } = await import('./auth/authSlice.ts');
  const {
    default: cartReducer,
    addGuestCartItem,
    hasPendingGuestCart,
    syncServerCart,
    updateServerCartQty,
  } = await import('./cart/cartSlice.ts');

  const makePayload = (qty: number, code: string | null = null) => ({
    items: [
      {
        productId: 'prod-1',
        variantId: null,
        slug: 'item-1',
        sku: 'SKU-1',
        name: 'Item 1',
        variantTitle: null,
        selectedOptions: {},
        imageUrl: '',
        quantity: qty,
        unitPrice: 1000,
        originalPrice: 1200,
        availableStock: 10,
        allowBackorders: false,
        codEligible: true,
      },
    ],
    subtotal: qty * 1000,
    discountAmount: 0,
    appliedCouponCode: code,
    summary: undefined,
  });

  // 1. Pending guest cart detection
  let state = cartReducer(undefined, { type: '@@INIT' });
  assert.equal(hasPendingGuestCart(), false);

  state = cartReducer(
    state,
    addGuestCartItem({
      productId: 'prod-guest',
      variantId: null,
      slug: 'guest-item',
      sku: 'G-1',
      name: 'Guest Item',
      variantTitle: null,
      selectedOptions: {},
      imageUrl: '',
      quantity: 1,
      unitPrice: 500,
      originalPrice: 600,
      availableStock: 5,
      allowBackorders: false,
      codEligible: true,
    })
  );
  assert.equal(hasPendingGuestCart(), true);

  // 2. Out-of-order concurrent updateServerCartQty: req-1 finishes AFTER req-2
  state = cartReducer(
    state,
    updateServerCartQty.pending('req-1', { productId: 'prod-1', quantity: 2 })
  );
  state = cartReducer(
    state,
    updateServerCartQty.pending('req-2', { productId: 'prod-1', quantity: 5 })
  );
  assert.equal(state.loading, true);

  // Older req-1 arrives late -> MUST NOT overwrite req-2's pending state or flip loading=false
  state = cartReducer(
    state,
    updateServerCartQty.fulfilled(makePayload(2), 'req-1', { productId: 'prod-1', quantity: 2 })
  );
  assert.equal(state.loading, true);
  assert.equal(state.activeMutationId, 'req-2');

  // Newer req-2 resolves -> applies qty 5 cleanly
  state = cartReducer(
    state,
    updateServerCartQty.fulfilled(makePayload(5), 'req-2', { productId: 'prod-1', quantity: 5 })
  );
  assert.equal(state.loading, false);
  assert.equal(state.items[0]?.quantity, 5);

  // 3. Stale syncServerCart cannot overwrite newer mutation or prematurely clear loading
  state = cartReducer(state, syncServerCart.pending('sync-1', 'user-1'));
  state = cartReducer(
    state,
    updateServerCartQty.pending('req-3', { productId: 'prod-1', quantity: 7 })
  );
  state = cartReducer(state, syncServerCart.fulfilled(makePayload(1), 'sync-1', 'user-1'));
  assert.equal(state.loading, true);
  assert.equal(state.items[0]?.quantity, 5);
  state = cartReducer(
    state,
    updateServerCartQty.fulfilled(makePayload(7, 'SAVE10'), 'req-3', {
      productId: 'prod-1',
      quantity: 7,
    })
  );
  assert.equal(state.items[0]?.quantity, 7);
  assert.equal(state.appliedCouponCode, 'SAVE10');

  // 4. 401 session expiry (clearAuthSession) clears server items/coupon & restores guest cart
  state = cartReducer(state, clearAuthSession());
  assert.equal(state.syncedUserId, null);
  assert.equal(state.appliedCouponCode, null);
  assert.equal(state.loading, false);
  assert.equal(state.items.length, 1);
  assert.equal(state.items[0]?.productId, 'prod-guest');
});

test('frontend regression invariants: auth initialization guards, review error handling, and modal focus preventScroll', () => {
  const root = process.cwd();
  const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');

  const appSrc = read('src/App.tsx');
  assert.match(appSrc, /hasPendingGuestCart\(\)/);
  assert.match(appSrc, /mergeGuestCartOnLogin\(userId\)/);
  assert.match(appSrc, /mergeGuestWishlistOnLogin\(\)/);

  const cartPageSrc = read('src/pages/CartPage.tsx');
  assert.match(cartPageSrc, /initialized:\s*authInitialized/);
  assert.match(cartPageSrc, /if\s*\(!authInitialized\)/);

  const cartDrawerSrc = read('src/components/layout/CartDrawer.tsx');
  assert.match(cartDrawerSrc, /initialized:\s*authInitialized/);
  assert.match(cartDrawerSrc, /if\s*\(!authInitialized\)/);

  const headerSrc = read('src/components/layout/StorefrontHeader.tsx');
  assert.match(headerSrc, /initialized:\s*authInitialized/);
  assert.match(headerSrc, /setPendingProtectedNav/);

  const mobileDrawerSrc = read('src/components/navigation/MobileNavigationDrawer.tsx');
  assert.match(mobileDrawerSrc, /selectUniqueCartLineCount\(s\.cart\.items\)/);
  assert.match(mobileDrawerSrc, /initialized:\s*authInitialized/);

  const sidebarSrc = read('src/components/account/CustomerDashboardSidebar.tsx');
  assert.match(sidebarSrc, /item\.requiresAuth\s*&&\s*authInitialized\s*&&\s*!user/);

  const pdpSrc = read('src/pages/ProductDetailPage.tsx');
  assert.match(pdpSrc, /addingRef\.current/);
  assert.match(pdpSrc, /wishlistBusyRef\.current/);
  assert.match(pdpSrc, /setPendingBuyNow\(true\)/);

  const reviewsSrc = read('src/components/product/ProductReviewsSection.tsx');
  assert.match(reviewsSrc, /err instanceof ApiError && err\.status === 401/);

  const modalSrc = read('src/components/ui/Modal.tsx');
  assert.match(modalSrc, /preventScroll:\s*true/);
});
