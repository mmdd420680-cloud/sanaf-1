import { createAsyncThunk, createSlice, type PayloadAction } from '@reduxjs/toolkit';
import {
  buildCartLineKey,
  dedupeCartLineItems,
  getEffectiveCartItemMaxQty,
  type CartAddMode,
  type CartOrderSummaryResult,
} from '../../../shared/cartHelpers.ts';
import { apiRequest } from '../../lib/api.ts';
import { clearAuthSession, logoutUser } from '../auth/authSlice.ts';
import type { CartItem } from '../../types/domain.ts';

const GUEST_CART_STORAGE_KEY = 'novara_guest_cart_v1';

function isValidStoredGuestItem(raw: unknown): raw is CartItem {
  if (!raw || typeof raw !== 'object') return false;
  const item = raw as Record<string, unknown>;
  return (
    typeof item.productId === 'string' &&
    item.productId.trim().length > 0 &&
    typeof item.name === 'string' &&
    item.name.trim().length > 0 &&
    typeof item.unitPrice === 'number' &&
    Number.isFinite(item.unitPrice) &&
    item.unitPrice >= 0 &&
    typeof item.quantity === 'number' &&
    Number.isFinite(item.quantity) &&
    item.quantity >= 1
  );
}

function loadGuestCart(): CartItem[] {
  try {
    const raw = localStorage.getItem(GUEST_CART_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const valid = parsed.filter(isValidStoredGuestItem).map((item) => {
      const cap = getEffectiveCartItemMaxQty({
        availableStock: Number(item.availableStock) || 0,
        maxOrderQuantity: item.maxOrderQuantity,
        allowBackorders: Boolean(item.allowBackorders),
      });
      return {
        ...item,
        variantId: item.variantId ? String(item.variantId) : null,
        quantity: Math.max(1, Math.min(cap, Math.floor(item.quantity))),
      };
    });
    return dedupeCartLineItems(valid);
  } catch {
    return [];
  }
}

function saveGuestCart(items: CartItem[]): void {
  try {
    localStorage.setItem(GUEST_CART_STORAGE_KEY, JSON.stringify(items));
  } catch {
    // Ignore storage quota issues
  }
}

export function hasPendingGuestCart(): boolean {
  if (typeof window === 'undefined') return false;
  return loadGuestCart().length > 0;
}

interface CartState {
  items: CartItem[];
  subtotal: number;
  discountAmount: number;
  appliedCouponCode: string | null;
  couponMessage?: string;
  summary: CartOrderSummaryResult | null;
  loading: boolean;
  merging: boolean;
  syncedUserId: string | null;
  activeSyncId: string | null;
  activeMutationId: string | null;
  drawerOpen: boolean;
  error: string | null;
}

const initialGuestItems = loadGuestCart();

const initialState: CartState = {
  items: initialGuestItems,
  subtotal: initialGuestItems.reduce((sum, i) => sum + i.unitPrice * i.quantity, 0),
  discountAmount: 0,
  appliedCouponCode: null,
  summary: null,
  loading: false,
  merging: false,
  syncedUserId: null,
  activeSyncId: null,
  activeMutationId: null,
  drawerOpen: false,
  error: null,
};

interface ServerCartPayload {
  items: CartItem[];
  subtotal: number;
  discountAmount: number;
  appliedCouponCode: string | null;
  couponMessage?: string;
  summary?: CartOrderSummaryResult;
  alreadyInCart?: boolean;
}

export const syncServerCart = createAsyncThunk(
  'cart/sync',
  async (_userId?: string) => {
    return apiRequest<ServerCartPayload>('/api/cart');
  }
);

export const mergeGuestCartOnLogin = createAsyncThunk(
  'cart/merge',
  async (_userId?: string) => {
    const guestItems = loadGuestCart();
    if (guestItems.length === 0) {
      return apiRequest<ServerCartPayload>('/api/cart');
    }
    const merged = await apiRequest<ServerCartPayload>('/api/cart/merge', {
      method: 'POST',
      body: JSON.stringify({
        items: guestItems.map((i) => ({
          productId: i.productId,
          variantId: i.variantId,
          quantity: i.quantity,
        })),
      }),
    });
    localStorage.removeItem(GUEST_CART_STORAGE_KEY);
    return merged;
  }
);

export const addToServerCart = createAsyncThunk(
  'cart/addServerItem',
  async (payload: {
    productId: string;
    variantId?: string | null;
    quantity: number;
    mode?: CartAddMode;
  }) => {
    return apiRequest<ServerCartPayload>('/api/cart/items', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }
);

export const updateServerCartQty = createAsyncThunk(
  'cart/updateServerQty',
  async (payload: { productId: string; variantId?: string | null; quantity: number }) => {
    return apiRequest<ServerCartPayload>('/api/cart/items', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  }
);

export const clearServerCart = createAsyncThunk('cart/clearServerCart', async () => {
  return apiRequest<ServerCartPayload>('/api/cart', {
    method: 'DELETE',
  });
});

export const applyServerCoupon = createAsyncThunk('cart/applyCoupon', async (code: string) => {
  return apiRequest<ServerCartPayload>('/api/cart/coupon', {
    method: 'POST',
    body: JSON.stringify({ code }),
  });
});

export const removeServerCoupon = createAsyncThunk('cart/removeCoupon', async () => {
  return apiRequest<ServerCartPayload>('/api/cart/coupon', {
    method: 'DELETE',
  });
});

function applyServerPayload(state: CartState, payload: ServerCartPayload) {
  state.items = payload.items;
  state.subtotal = payload.subtotal;
  state.discountAmount = payload.discountAmount;
  state.appliedCouponCode = payload.appliedCouponCode;
  state.couponMessage = payload.couponMessage;
  state.summary = payload.summary || null;
  state.loading = false;
  state.error = null;
}

const cartSlice = createSlice({
  name: 'cart',
  initialState,
  reducers: {
    setCartDrawerOpen(state, action: PayloadAction<boolean>) {
      state.drawerOpen = action.payload;
    },
    addGuestCartItem(state, action: PayloadAction<CartItem & { mode?: CartAddMode }>) {
      const { mode = 'increment', ...rawIncoming } = action.payload;
      const incoming: CartItem = {
        ...rawIncoming,
        variantId: rawIncoming.variantId ? String(rawIncoming.variantId) : null,
      };
      const cap = getEffectiveCartItemMaxQty({
        availableStock: incoming.availableStock,
        maxOrderQuantity: incoming.maxOrderQuantity,
        allowBackorders: incoming.allowBackorders,
      });
      const incomingKey = buildCartLineKey(incoming.productId, incoming.variantId);
      const existing = state.items.find(
        (i) => buildCartLineKey(i.productId, i.variantId) === incomingKey
      );
      if (existing) {
        if (mode === 'add_if_absent') {
          existing.quantity = Math.min(cap, Math.max(1, existing.quantity));
        } else if (mode === 'set') {
          existing.quantity = Math.min(cap, Math.max(1, incoming.quantity));
        } else {
          Object.assign(existing, {
            ...incoming,
            quantity: Math.min(cap, existing.quantity + incoming.quantity),
          });
        }
      } else {
        state.items.push({
          ...incoming,
          quantity: Math.min(cap, Math.max(1, incoming.quantity)),
        });
      }
      state.subtotal = state.items.reduce((sum, i) => sum + i.unitPrice * i.quantity, 0);
      saveGuestCart(state.items);
    },
    updateGuestCartQty(
      state,
      action: PayloadAction<{ productId: string; variantId?: string | null; quantity: number }>
    ) {
      const { productId, variantId, quantity } = action.payload;
      if (quantity <= 0) {
        state.items = state.items.filter(
          (i) => !(i.productId === productId && (i.variantId || null) === (variantId || null))
        );
      } else {
        const target = state.items.find(
          (i) => i.productId === productId && (i.variantId || null) === (variantId || null)
        );
        if (target) {
          const cap = getEffectiveCartItemMaxQty({
            availableStock: target.availableStock,
            maxOrderQuantity: target.maxOrderQuantity,
            allowBackorders: target.allowBackorders,
          });
          target.quantity = Math.max(1, Math.min(cap, quantity));
        }
      }
      state.subtotal = state.items.reduce((sum, i) => sum + i.unitPrice * i.quantity, 0);
      saveGuestCart(state.items);
    },
    clearGuestCart(state) {
      state.items = [];
      state.subtotal = 0;
      state.discountAmount = 0;
      state.appliedCouponCode = null;
      state.couponMessage = undefined;
      state.summary = null;
      state.loading = false;
      state.activeSyncId = null;
      state.activeMutationId = null;
      try {
        localStorage.removeItem(GUEST_CART_STORAGE_KEY);
      } catch {
        // Ignore when storage is unavailable
      }
    },
    clearCartAfterOrder(state) {
      state.items = [];
      state.subtotal = 0;
      state.discountAmount = 0;
      state.appliedCouponCode = null;
      state.couponMessage = undefined;
      state.summary = null;
      state.loading = false;
      state.activeSyncId = null;
      state.activeMutationId = null;
      try {
        localStorage.removeItem(GUEST_CART_STORAGE_KEY);
      } catch {
        // Ignore when storage is unavailable
      }
    },
    restoreGuestCartOnLogout(state) {
      const guest = loadGuestCart();
      state.items = guest;
      state.subtotal = guest.reduce((sum, i) => sum + i.unitPrice * i.quantity, 0);
      state.discountAmount = 0;
      state.appliedCouponCode = null;
      state.couponMessage = undefined;
      state.summary = null;
      state.loading = false;
      state.merging = false;
      state.syncedUserId = null;
      state.activeSyncId = null;
      state.activeMutationId = null;
    },
  },
  extraReducers: (builder) => {
    builder
      .addCase(syncServerCart.pending, (state, action) => {
        if (!state.merging && !state.activeMutationId) {
          state.activeSyncId = action.meta.requestId;
          state.loading = true;
          state.error = null;
        }
      })
      .addCase(syncServerCart.fulfilled, (state, action) => {
        if (state.merging || state.activeMutationId || state.activeSyncId !== action.meta.requestId) {
          return;
        }
        state.activeSyncId = null;
        if (action.meta.arg) {
          state.syncedUserId = action.meta.arg;
        }
        applyServerPayload(state, action.payload);
      })
      .addCase(syncServerCart.rejected, (state, action) => {
        if (state.activeSyncId === action.meta.requestId) {
          state.activeSyncId = null;
          if (!state.activeMutationId && !state.merging) {
            state.loading = false;
          }
          state.error = action.error.message || 'Cart operation failed';
        }
      })
      .addCase(mergeGuestCartOnLogin.pending, (state) => {
        state.merging = true;
        state.activeSyncId = null;
        state.activeMutationId = null;
        state.loading = true;
        state.error = null;
      })
      .addCase(mergeGuestCartOnLogin.fulfilled, (state, action) => {
        state.merging = false;
        state.activeSyncId = null;
        state.activeMutationId = null;
        if (action.meta.arg) {
          state.syncedUserId = action.meta.arg;
        }
        applyServerPayload(state, action.payload);
      })
      .addCase(mergeGuestCartOnLogin.rejected, (state, action) => {
        state.merging = false;
        state.loading = false;
        state.error = action.error.message || 'Cart merge failed';
      })
      .addCase(clearAuthSession, (state) => {
        const guest = loadGuestCart();
        state.items = guest;
        state.subtotal = guest.reduce((sum, i) => sum + i.unitPrice * i.quantity, 0);
        state.discountAmount = 0;
        state.appliedCouponCode = null;
        state.couponMessage = undefined;
        state.summary = null;
        state.loading = false;
        state.merging = false;
        state.syncedUserId = null;
        state.activeSyncId = null;
        state.activeMutationId = null;
      })
      .addCase(logoutUser.fulfilled, (state) => {
        state.merging = false;
        state.syncedUserId = null;
        state.activeSyncId = null;
        state.activeMutationId = null;
      })
      .addCase(logoutUser.rejected, (state) => {
        state.merging = false;
        state.syncedUserId = null;
        state.activeSyncId = null;
        state.activeMutationId = null;
      });

    const mutationThunks = [
      addToServerCart,
      updateServerCartQty,
      clearServerCart,
      applyServerCoupon,
      removeServerCoupon,
    ];
    for (const thunk of mutationThunks) {
      builder
        .addCase(thunk.pending, (state, action) => {
          state.activeSyncId = null;
          state.activeMutationId = action.meta.requestId;
          state.loading = true;
          state.error = null;
        })
        .addCase(thunk.fulfilled, (state, action) => {
          if (state.activeMutationId && state.activeMutationId !== action.meta.requestId) {
            return;
          }
          state.activeSyncId = null;
          state.activeMutationId = null;
          applyServerPayload(state, action.payload);
        })
        .addCase(thunk.rejected, (state, action) => {
          if (!state.activeMutationId || state.activeMutationId === action.meta.requestId) {
            state.activeMutationId = null;
            state.loading = false;
            state.error = action.error.message || 'Cart operation failed';
          }
        });
    }
  },
});

export const {
  setCartDrawerOpen,
  addGuestCartItem,
  updateGuestCartQty,
  clearGuestCart,
  clearCartAfterOrder,
  restoreGuestCartOnLogout,
} = cartSlice.actions;

export default cartSlice.reducer;
