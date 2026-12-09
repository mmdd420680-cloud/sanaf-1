# Security Summary

This audit reviewed the full NOVARA COMMERCE codebase (frontend storefront, admin dashboard, Express API modules, authentication/OAuth flows, inventory reservation, payment webhooks, CMS settings, and CSV import/export) to verify end-to-end production readiness and close security and transactional integrity defects without changing the visual design or removing features.

## Key Security & Integrity Fixes Implemented

1. **OAuth Login Request Binding, Active-Account Enforcement & Target Origin Restriction** (`server/src/modules/auth/auth.routes.ts`, `src/components/auth/AuthModal.tsx`)
   - Bound the generated `state` value in `/api/auth/oauth/:provider/url` to a signed `HttpOnly`, `Secure`, `SameSite=None` cookie (`novara_oauth_state`) and verified it using constant-time comparison in `/api/auth/oauth/:provider/callback`.
   - Enforced `user.isActive` and Google `verified_email !== false` during OAuth login so disabled accounts cannot re-authenticate via social login.
   - Restricted `window.opener.postMessage` on the server to `new URL(env.appUrl).origin` and restricted the client listener strictly to `event.origin === window.location.origin`.

2. **Authenticated SSLCommerz IPN Verification & Double-Release Prevention** (`server/src/services/payment.service.ts`, `server/src/modules/payments/payments.routes.ts`, `server/src/modules/orders/orders.routes.ts`)
   - Added `verifySslCommerzIpnSignature` (MD5 canonical signature check over `verify_key` + `store_passwd` hash) and required valid gateway signature (matching `store_id` and `verify_sign`) or `x-webhook-secret` before processing `FAILED` / `CANCELLED` IPNs, preventing anonymous callers from cancelling pending orders or releasing stock.
   - Added `shouldReleaseInventoryOnCancel(order.orderStatus)` to prevent cancelling a `payment_failed` order from releasing reserved stock a second time.
   - Updated `/api/payments/admin/refunds` so partial refunds transition the order to `refund_pending` until cumulative refunds reach `order.totalAmount`, allowing subsequent partial refunds to succeed.

3. **Atomic Variant Stock Locking & Negative Stock Guards** (`server/src/modules/inventory/inventory.routes.ts`)
   - Replaced the non-standard `$expr` inside `$elemMatch` and unsafe fallback query with a single `$elemMatch` predicate matching `_id`, `isActive: true`, `stockOnHand`, and `reservedStock` on the same variant array element.
   - Added lower-bound `$gte: item.quantity` checks to `releaseReservedInventory` and `fulfillReservedInventory` so stock and reserved counters cannot go negative.

4. **Draft/Inactive Catalog Access Control** (`server/src/modules/catalog/catalog.routes.ts`)
   - Protected `?includeAll=true`, `?all=true` on categories/brands, and draft product access by slug behind `optionalAuth` + `hasPermission(req.user?.role, 'catalog:read')`, and filtered collection population strictly to `status: 'published'`.

5. **Input Validation, Output Escaping & Origin Hardening** (`shared/security.ts`, `server.ts`, `server/src/middleware/auth.middleware.ts`, `server/src/modules/cms/cms.routes.ts`, `server/src/modules/users/users.routes.ts`, `server/src/modules/support/support.routes.ts`)
   - Escaped dynamic user/product values interpolated into HTML emails (`escapeHtml`), `/sitemap.xml` (`escapeXml`), and Mongo `$regex` search queries (`escapeRegex`).
   - Enforced safe HTTP/HTTPS/relative URL checks (`isSafeDestinationUrl` / `sanitizeHref`) on CMS hero links, dual banner links, and social links both in API validation and frontend components.
   - Neutralized spreadsheet formula prefixes (`=`, `+`, `-`, `@`, `\t`, `\r`) in CSV exports and added quoted-comma parsing plus initial `InventoryMovementModel` ledger entries on bulk CSV import.
   - Tightened CORS origin matching against regex patterns for localhost and AI Studio preview hosts, wrapped CSRF `Origin` parsing safely to return `403 CSRF_BLOCKED`, rate-limited `/api/orders/track` with digit-normalized phone matching, prevented deactivating/demoting the last active Super Admin, and deduplicated review abuse reports per user.

6. **Session Token Revocation, Coupon/CMS Hardening & Active-Variant Parity** (`server/src/modules/users/user.model.ts`, `server/src/middleware/auth.middleware.ts`, `server/src/modules/auth/auth.routes.ts`, `server/src/modules/users/users.routes.ts`, `server/src/modules/cms/cms.routes.ts`, `server/src/modules/catalog/catalog.routes.ts`, `server/src/modules/cart/cart.routes.ts`, `server/src/modules/marketing/marketing.routes.ts`, `src/components/account/CustomerCouponsView.tsx`, `src/pages/AccountPage.tsx`)
   - Added persistent `tokenVersion` (`tv` JWT claim) checked on every authenticated request; signing out (with valid CSRF/Origin check), changing passwords, confirming password resets, or deactivating/changing staff roles immediately invalidates prior issued tokens. Changing password rotates and returns a fresh session token so the active session continues uninterrupted.
   - Added explicit `ObjectId` parameter validation and chronological `startsAt <= endsAt` schedule checks across Wishlist Hero Slides, Promotional Placements, and Coupons, plus a one-time `wishlistDefaultsSeeded` flag so deleted default slides/promos do not silently re-seed.
   - Filtered `/api/marketing/my-coupons` against both global `usageLimit` and per-customer `perCustomerLimit`, and fixed `CustomerCouponsView` to read `discountAmount` from coupon redemption records so redemption savings render accurately instead of `৳NaN`.
   - Aligned `catalog.routes.ts`, `cart.routes.ts`, `ProductCard.tsx`, and `ProductDetailPage.tsx` on active-variant stock calculation (`calculateAvailableProductStock` / `v.isActive !== false`), expanded `POST /api/catalog/products/by-ids` to match the 100-item wishlist cap, cleared user-scoped client state on sign-out, and added explicit error/retry states in Customer Dashboard, Orders, Reviews, and Coupons views.

7. **Database-Backed RBAC Overrides & Dynamic Security Policy Enforcement** (`shared/rbac.ts`, `shared/security.ts`, `server/src/services/rbac.service.ts`, `server/src/middleware/auth.middleware.ts`, `server/src/modules/users/user.model.ts`, `server/src/modules/auth/auth.routes.ts`, `server/src/modules/users/users.routes.ts`, `server/src/modules/orders/orders.routes.ts`)
   - Connected persisted `RoleDefinition` overrides into every authorization boundary (`requirePermission` and `userHasEffectivePermission` across catalog, inventory, orders, payments, marketing, reviews, support, CMS, and users) and returned `effectivePermissions` from `/api/auth/me` so sidebar visibility and backend checks stay aligned.
   - Enforced `StoreSettings.securitySettings` dynamically on authentication flows: `passwordMinLength`, `requireStrongPasswords`, `sessionTimeoutMinutes` JWT TTL, `maxLoginAttempts` + timed lockout (`lockoutUntil` persisted on `User`), and `requireEmailVerification` checkout enforcement.
   - Protected `/api/users/admin/roles/:roleKey` against privilege escalation (`super_admin` permissions remain locked and custom role assignments validate permission identifiers strictly).

8. **Server-Authoritative Pricing, Discount Rules, Customer Groups, Tax & Payment Channel Gating** (`shared/pricing.ts`, `server/src/modules/cart/cart.service.ts`, `server/src/modules/orders/orders.routes.ts`, `server/src/modules/cms/cms.routes.ts`, `server/src/services/email.service.ts`)
   - Enforced active `DiscountRule` rules (sitewide, category, product, and customer group targeting with priority ordering, stackability, and max cap) plus `CustomerGroup.discountPercent` VIP tiers and `Coupon.eligibleCustomerGroupIds` server-side across cart totals and order creation.
   - Replaced hardcoded 0% tax with `StoreSettings.taxSettings` computation (`computeTaxBreakdown`) and enforced `StoreSettings.paymentMethods` (`codEnabled`, `sslCommerzEnabled`, `bkashEnabled`, `nagadEnabled`, `cardEnabled`) via `validateCheckoutPaymentChannel` on order creation.
   - Wired `StoreSettings.emailSettings` and `notificationSettings` into transactional email dispatch and order notification triggers.

9. **Input ObjectId Validation, Safe Delete Guards, Inventory Ledger Parity & Media Cleanup** (`server/src/modules/catalog/catalog.routes.ts`, `server/src/modules/inventory/inventory.routes.ts`, `server/src/modules/payments/payments.routes.ts`, `server/src/modules/reviews/reviews.routes.ts`, `server/src/modules/support/support.routes.ts`, `server/src/services/cloudinary.service.ts`)
   - Added explicit `mongoose.Types.ObjectId.isValid` guards returning clean `400` errors on catalog, inventory adjustment, payment refund, review, and support enquiry routes instead of unhandled Mongoose cast errors.
   - Enforced reservation-floor integrity (`stockOnHand >= reservedStock`), preserved `reservedStock` during product/variant updates, and logged `InventoryMovementModel` adjustment/initial ledger records on product edits.
   - Added reference-checked `DELETE` endpoints for products, categories, and brands (`409 Conflict` when dependent subcategories, products, or historical orders exist) and expanded `destroyCloudinaryAssetIfUnused` across advertisements, campaigns, promo popups, blog posts, store logo, and mobile hero/checkout banners.

11. **Production Remediation — Packaging, Financial Integrity, Transaction Recovery, DB Failover, Health Sanitization & Technical SEO** (`package.json`, `package-lock.json`, `shared/orderStateMachine.ts`, `server/src/modules/orders/orders.routes.ts`, `server/src/modules/orders/orderRefund.service.ts`, `server/src/modules/orders/orderExpiration.service.ts`, `server/src/modules/payments/payments.routes.ts`, `server/src/services/payment.service.ts`, `server/src/database/connection.ts`, `server/src/services/seo.service.ts`, `server.ts`, `.env.example`, `README.md`, `src/pages/admin/AdminOrdersPage.tsx`, `src/pages/OrderDetailPage.tsx`)
    - **Dependencies & Deploy Parity**: Added a reproducible `package-lock.json`, moved `tsx` to runtime `dependencies`, removed the conflicting stale `esbuild` dev pin so `npm ci --omit=dev` installs cleanly, removed unused `public/assets/aistudio/` artifacts, added `.env.example`, and corrected `README.md` scripts and deploy steps.
    - **COD Financial Integrity**: Decoupled `delivered` transitions from marking COD orders `paid`, introduced `'partially_paid'` state + installment ledger (`codCollection.collections[]`, `outstandingAmount`) + atomic CAS protection against concurrent collections, and updated customer/admin order UIs and `getOrderMaxRefundableAmount` so refunds never exceed collected COD amounts.
    - **Concurrency, Refunds & Crash Recovery**: Added atomic 45s lease locking (`paymentRetryLockToken` + `paymentRetryLockedAt`) and `503` precheck guards on `/api/orders/my/:orderNumber/retry-payment`; wrapped gateway failure, customer/admin cancellation, and expiration flows in `runWithOptionalTransaction`; added idempotent `reconcileOrphanedOrdersAndInventory` crash recovery; and enforced 2-decimal precision, `pendingRefundAmount` reservation rollback, and orphan healing in refund creation/retries.
    - **IPN Signature Hardening & Sanitized Redirects**: Checked UTF-8 byte lengths before `crypto.timingSafeEqual` on SSLCommerz signatures, skipped duplicate IPN array appends, and sanitized gateway redirect URLs with `encodeURIComponent`.
    - **Database Failover, Sanitized Health & Strict 404 SEO**: Added single-flight exponential backoff for initial DB startup without interfering with post-connect driver failover, registered post-connect seed/sweep callbacks with sweep overlap guards and graceful `disconnectDatabase()` shutdown, removed internal DB error/hostname/transaction/integration details from `/api/health` and `503` responses, and returned real HTTP `404` + `noindex, nofollow` + `X-Robots-Tag` headers on unknown routes and unpublished dynamic entities.

### Safeguards Verified (Latest Remediation)
| Area | File | How It's Protected | Status |
|---|---|---|---|
| Production Dependencies & Lockfile | `package.json`, `package-lock.json` | `tsx` is listed in `dependencies` and `package-lock.json` matches clean `npm ci` and `npm ci --omit=dev` installs with zero vulnerabilities. | Fixed |
| COD Collection & Refund Ceiling | `orders.routes.ts`, `orderRefund.service.ts` | Installments use atomic conditional updates on cumulative collected amounts and cap refunds strictly at `collectedAmount`. | Fixed |
| Payment Retry Race Prevention | `orders.routes.ts` | Acquires a short-lived `paymentRetryLockToken` lease before gateway prechecks and releases it in `finally`. | Fixed |
| Refund Reservation Consistency | `payments.routes.ts`, `orderRefund.service.ts` | Reserves `pendingRefundAmount` inside transactions (with compensating release on non-transactional failures) and rolls back orphan pending balances during reconciliation. | Fixed |
| Constant-Time Signature & IPN Safety | `payment.service.ts`, `payments.routes.ts` | Verifies equal UTF-8 byte lengths prior to `crypto.timingSafeEqual`, deduplicates processed IPN keys, and encodes redirect parameters. | Fixed |
| Health & 503 Error Sanitization | `database/connection.ts`, `server.ts` | Strips internal connection errors, cluster hostnames, transaction capability flags, and integration telemetry from public health/503 responses. | Fixed |
| Unknown Route 404 & Indexing Control | `seo.service.ts`, `server.ts` | Unknown paths (including `/admin/*`) and missing dynamic entities return HTTP `404` with `<meta name="robots" content="noindex, nofollow" />` and `X-Robots-Tag: noindex, nofollow`. | Fixed |
| Live Atlas / SSLCommerz / Render Integration | `.env.example`, `render.yaml` | Requires live production credentials in Render/Atlas/SSLCommerz for final end-to-end verification in a connected environment. | Needs Follow-Up |

---

## PoC Verification

Because `MONGODB_URI` and third-party provider credentials (`PAYMENT_STORE_*`, `GOOGLE_CLIENT_*`, `FACEBOOK_APP_*`, `RESEND_API_KEY`, `CLOUDINARY_*`) are not provisioned in this sandbox environment, database-backed and gateway flows were verified via automated tests with in-memory model harnesses, strict TypeScript + ESLint checks, clean `npm ci --omit=dev` production builds/boot, live HTTP inspection, and headless Chromium verification on port 3000.

### 1. Automated Suite, Strict TypeScript & Dependency Audit
- **`npm test`**: All 196 automated tests across 33 test files passed (including `server/remediationRegression.test.ts` covering 4.1–4.13).
- **`npm run lint:ts` & `eslint .` & `vite build`**: Zero TypeScript errors, zero ESLint errors, clean production bundle with zero `public/assets/aistudio/` files in `dist/`.
- **Isolated `npm ci --omit=dev` & `npm audit --omit=dev`**: Verified clean production-only installation in a clean temporary directory (248 production packages, 0 vulnerabilities) and confirmed `npm run start` (`NODE_ENV=production tsx server.ts`) boots cleanly without `devDependencies`.

### 2. COD Partial Collection & Over-Refund Guard
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Order transitions to `delivered` (`PATCH /api/orders/admin/:id/status`) | `paymentStatus` remains `unpaid` for COD orders rather than auto-flipping to `paid`. |
| 2 | Zero or over-remaining COD collection (`collectedAmount: 0` or `2000`) hits `POST /api/orders/admin/:id/cod-collect` | Validation rejects with HTTP `400`. |
| 3 | Partial cash installment (`600` on `1500` total) executes atomic CAS update on `codCollection.collectedAmount` | Order transitions to `partially_paid`, `outstandingAmount` becomes `900`, and refund request of `700` is blocked with `400`. |
| 4 | Final installment (`900`) completes balance | Order marks `paid`, transaction marks `verified`, and repeat collection returns `409`. |

### 3. Concurrent Payment Retry & Signature Timing-Safe Length Guard
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Two simultaneous `POST /api/orders/my/:orderNumber/retry-payment` requests race on the same pending order | Atomic `paymentRetryLockToken` lease grants access to one request and returns `409` to the concurrent caller, releasing the lock in `finally`. |
| 2 | Mismatched UTF-8 length signature payload hits `verifySslCommerzIpnSignature` or `isAuthorizedSslCommerzIpn` | UTF-8 `Buffer.byteLength` comparison rejects unequal buffers before calling `crypto.timingSafeEqual`, returning `false` cleanly without throwing a `RangeError`. |

### 4. Health Endpoint Sanitization & Strict 404 Non-Soft-404 Handling
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `GET /api/health` is requested against production server without `MONGODB_URI` | Returns HTTP `503` with `{"status":"degraded","initializing":false,"service":"novara-commerce","database":{"connected":false,"configured":false,"state":"unconfigured"}}` (no error strings, hostnames, or integration flags). |
| 2 | `GET /does-not-exist` and `GET /admin/nonexistent` are requested | Express returns HTTP `404` HTML with `X-Robots-Tag: noindex, nofollow`, `<title>Page Not Found | NOVARA COMMERCE</title>`, and `<meta name="robots" content="noindex, nofollow" />`. |
| 3 | Playwright Chromium inspects desktop (`1440x900`) `/` and `/does-not-exist`, and mobile (`390x844`) `/shop` | Zero uncaught `pageerror` exceptions, zero horizontal overflow (`scrollWidth === innerWidth`), all active images/fonts loaded cleanly. |

**Remaining Live Environment Verification Required**: Live MongoDB Atlas replica-set multi-document transactions, live SSLCommerz sandbox/production IPN/refund API calls, OAuth social callbacks, and live Render build/deployment remain to be verified once production secrets are set in the deployment environment.



