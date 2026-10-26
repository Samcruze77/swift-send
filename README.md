# SwiftSend

Lagos dispatch / delivery platform: customers, businesses, riders and administrators on one API-first backend.
Originally prototyped in Google AI Studio; this repository keeps that application and builds the production
foundation around it. Architecture, roadmap and security review: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md),
[docs/PHASE1_SECURITY_REVIEW.md](docs/PHASE1_SECURITY_REVIEW.md), [docs/PHASE2.md](docs/PHASE2.md), [docs/PHASE3.md](docs/PHASE3.md), [docs/OPENAPI.md](docs/OPENAPI.md) (public API spec: `docs/openapi/v1.json`, served at `/openapi/v1.json`), [docs/SHOPIFY.md](docs/SHOPIFY.md) (Shopify integration), [docs/WOOCOMMERCE.md](docs/WOOCOMMERCE.md) (WooCommerce integration), [docs/ANDROID.md](docs/ANDROID.md) (Android emulator on Windows) (payments, dispatch, tracking, merchant API, mobile).

**Stack:** React 19 + Vite + Tailwind (SPA) · Express + Socket.io · PostgreSQL via Prisma · Redis (optional) · Expo/React Native app in `apps/mobile` · shared client in `packages/shared`.

## Run locally

```bash
npm install
cp .env.example .env          # defaults work for local development
npm run db:dev                # terminal 1: local PostgreSQL (no Docker needed). Docker users: docker compose up -d postgres
npm run db:migrate            # terminal 2: apply migrations (first time / after pulling)
npm run dev                   # API + web on http://localhost:3000 (SEED_DEV_DATA=true loads demo data)
```

Development accounts (only exist in development databases; password `SwiftSend2026!`, admins `SwiftSendAdmin2026!`):
`merchant@swiftsend.test`, `staff@swiftsend.test`, `customer@swiftsend.test`, `tunde.adeyemi@swiftsend.test` (rider),
`ops@swiftsend.test` (Super Admin), plus `dispatch|finance|support|analytics|operations@swiftsend.test`.

## Scripts

| Script | Purpose |
|---|---|
| `npm run dev` | API + Vite dev middleware (one process, port 3000) |
| `npm test` | Unit + integration tests (starts a throwaway real PostgreSQL; nothing to install) |
| `npm run dev:sandbox` | local Paystack stand-in on :4010 (set `PAYSTACK_BASE_URL=http://localhost:4010`) |
| `npm run lint` | TypeScript check |
| `npm run build` / `npm start` | SPA build + server bundle / run the production bundle |
| `npm run db:migrate` | `prisma migrate deploy` (apply committed migrations) |
| `npm run db:migrate:dev` | create a new migration after editing `prisma/schema.prisma` |
| `npm run db:seed` | load development data (refuses in production) |
| `npm run admin:create` | create the production Super Admin (credentials via env vars, no defaults) |

## Production

* Build the image: `docker build -t swiftsend .` (migrations run on container start).
* Required environment: `DATABASE_URL`, `JWT_SECRET`, `JWT_REFRESH_SECRET`, `OTP_SECRET` (each ≥ 32 chars, distinct),
  `ENCRYPTION_KEY`, `PUBLIC_APP_URL`, `EMAIL_PROVIDER`/`SMS_PROVIDER`/`PUSH_PROVIDER` (+ vendor credentials), `STORAGE_DRIVER=s3` (+ `S3_*`), `PAYSTACK_SECRET_KEY`, `CORS_ORIGINS`/`TRUST_PROXY` as applicable, `METRICS_TOKEN`. The server refuses to start otherwise,
  and refuses a `PAYSTACK_BASE_URL` override / `SEED_DEV_DATA`.
* Create the first administrator once: `ADMIN_EMAIL=… ADMIN_NAME=… ADMIN_PHONE=… ADMIN_PASSWORD=… npm run admin:create`.
* Redis is **not** required. Run a single API replica until the Socket.io Redis adapter lands (Phase 3).
* Never commit secrets. `.env*` is git-ignored except `.env.example`.
