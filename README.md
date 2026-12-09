# NOVARA COMMERCE — Bangladesh Single-Vendor E-Commerce Platform

Full-stack TypeScript e-commerce storefront and operations platform tailored for the Bangladesh retail market.

## Architecture & Stack
- **Frontend**: React 19, TypeScript, Vite 8, Tailwind CSS v4, **Redux Toolkit** (Cart, Auth, Toast state), React Router 7.
- **Backend**: Node.js + Express 4 (`server.ts` on Port `3000`), Zod schema validation, RBAC permissions, atomic stock reservation, idempotent checkout & SSLCommerz IPN handling, Helmet security headers.
- **Database**: **MongoDB Atlas** via Mongoose (explicit `503 DB_UNAVAILABLE` when disconnected — zero mock fallback; automatic initial exponential backoff retry).
- **Media**: **Cloudinary** signed server-side upload with magic-byte verification & reference-safe asset deletion.
- **Email**: **Nodemailer SMTP** transport for transactional notifications (`order_confirmation`, `shipment_update`, `payment_status`, `refund_update`, `back_in_stock`, `password_reset`, `verification`).

## Required Environment Variables (`.env`)
Copy `.env.example` to `.env` and configure:
- `MONGODB_URI`: MongoDB Atlas SRV connection string (`mongodb+srv://...`).
- `JWT_SECRET`: Strong random secret (minimum 32 characters; required in production).
- `APP_URL`: Public URL of your deployment (for redirects, OAuth callbacks, sitemap, and SSLCommerz callbacks).
- `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`: Cloudinary media credentials.
- `EMAIL_PROVIDER`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM_EMAIL`, `SMTP_FROM_NAME`: SMTP email delivery credentials (port 587 with `SMTP_SECURE=false` for STARTTLS, or port 465 with `SMTP_SECURE=true` for implicit TLS).
- `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`: Google OAuth 2.0 Web Client credentials.
- `FACEBOOK_APP_ID`, `FACEBOOK_APP_SECRET`: Facebook Login App credentials.
- `SSLCOMMERZ_IS_LIVE`: Set `"false"` for sandbox (`SSLCOMMERZ_SANDBOX_STORE_ID` / `SSLCOMMERZ_SANDBOX_STORE_PASSWORD`), or `"true"` with distinct live credentials (`SSLCOMMERZ_LIVE_STORE_ID` / `SSLCOMMERZ_LIVE_STORE_PASSWORD`) and HTTPS `APP_URL` in production.
- `PAYMENT_WEBHOOK_SECRET`: Optional header secret (`x-webhook-secret`) for authorized IPN verification alongside MD5 `verify_sign`.

## OAuth Callback URLs
Configure these exact Authorized Redirect URIs in Google Cloud Console and Facebook Developers using your `APP_URL`:
- **Google**: `<APP_URL>/api/auth/oauth/google/callback`
- **Facebook**: `<APP_URL>/api/auth/oauth/facebook/callback`

## Commands
- `npm ci` — Install exact reproducible dependencies from `package-lock.json`.
- `npm run dev` — Start Express + Vite dev server on port `3000`.
- `npm run build` — Build production Vite client bundle (`dist/`).
- `npm run start` — Serve production build & API via `tsx server.ts` (`NODE_ENV=production`).
- `npm test` — Run all shared & backend unit/integration test suites via `tsx --test`.
- `npm run lint` — Run ESLint across the codebase.
- `npm run lint:ts` — Run TypeScript typecheck (`tsc --noEmit`).
- `npm run seed` — Run idempotent Bangladesh catalog seed against `MONGODB_URI`.
- `npm run rotate-admin` — Provision or rotate admin credentials using configured environment variables.
- `npm run clean` — Remove build artifacts (`dist/`).

## Deployment Notes (Render)
- `render.yaml` deploys with `npm ci && npm run build` and starts with `npm run start`.
- Ensure all required `sync: false` environment variables (`MONGODB_URI`, `APP_URL`, Cloudinary, SMTP credentials, OAuth, SSLCommerz credentials) are configured in the Render dashboard.
- Keep `SSLCOMMERZ_IS_LIVE=false` in staging/sandbox environments; set `SSLCOMMERZ_IS_LIVE=true` only with verified merchant store credentials and an HTTPS `APP_URL`.

## First-Time Super Admin & Catalog Setup
1. Configure `MONGODB_URI` and `JWT_SECRET` in `.env` (or Render Environment Variables).
2. Open the app, click **Account → Sign In / Register**, and use **Bootstrap First Super Admin** (available only when zero staff accounts exist in MongoDB Atlas), or set `ADMIN_EMAIL` / `ADMIN_PASSWORD`.
3. Navigate to **Admin Panel → Overview** and click **Seed Bangladesh Catalog** (or run `npm run seed`) to populate catalog items, `NOVARA10` coupon, and CMS defaults.
