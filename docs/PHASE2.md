# Phase 2: logistics engine

Status of what was built on the Phase 1 foundation, how it is verified, and what still needs real credentials.
Legend: **VERIFIED LOCALLY** = automated tests (real PostgreSQL + local Paystack stand-in) and/or live HTTP runs.
**REQUIRES EXTERNAL CREDENTIALS / DEVICES** = code is written but cannot be proven without them.

## Repo structure decision

Smallest safe change: one repo, no workspace tooling.

```
src/server/...            API (Express, Prisma)
src/                      web SPA (Vite/React)
packages/shared/          types, ApiClient, status labels, homeFor()/can(): used by web and mobile
apps/mobile/              Expo (React Native) app for customers + riders; own package.json/.npmrc (legacy-peer-deps)
```

npm workspaces were rejected: the SPA and Expo pin different React versions and hoisting breaks one of them.
The root `tsconfig.json` excludes `apps/` (React Native types change the global `setTimeout` typings).

## Modules

| Area | Where | Notes |
|---|---|---|
| Payments | `modules/payments/*`, `modules/webhooks/payment.webhooks.ts` | provider interface (Paystack, Flutterwave), settlement = compare-and-set on `Payment.status` in one transaction; success only from provider verify or HMAC-signed webhook; refunds are recorded atomically with the cancellation and sent after commit with retry/backoff |
| Delivery engine | `modules/deliveries/*` | state machine + actor permissions, `DeliveryMilestone` history, quotes lock price 15 min (one use), OTP, proof of delivery, rating, receipt |
| Dispatch | `modules/dispatch/*` | pluggable strategy, offers with TTL, accept/reject/reassign, DB-enforced single active assignment per delivery and per rider |
| Realtime | `realtime/*`, `tracking/public.routes.ts` | socket rooms authorized per delivery, rider location throttled after authorization, public tracking returns minimal data with ~100 m rounded location |
| Business | `business/*` | profile, branches, staff, reports; delivery list/filter/search/cancel |
| Merchant API | `merchant/*` (`/v1`) | API keys (`ssk_<prefix>_<secret>`, SHA-256 hashed, scoped), tenant binding, `Idempotency-Key`, request ids, structured errors, per-key rate limit, audited |
| Outbound webhooks | `webhooks/outbound.ts` | `X-SwiftSend-Signature: t=<unix>,v1=<hmac>`, stable `evt_` ids, retries 10s/60s/5m/30m/2h/6h then DEAD, replay, SSRF guard, AES-256-GCM secret storage |
| E-commerce adapters | `integrations/adapters/*` | interface + generic custom-store adapter only; no Shopify/Woo code |
| Workers | `workers/maintenance.ts` | offer expiry, search retry/timeout, unpaid expiry, refund retry, outbox fan-out, webhook delivery |

Policy: cancel or failure **before pickup** refunds; failure **after pickup** holds funds until `RETURNED`, which pays the rider.

## Route classification (additions to the Phase 1 table)

| Prefix | Auth | Notes |
|---|---|---|
| `/v1/*` (quotes, deliveries, cancel, webhook-endpoints, webhook-events, account) | API key + scope | tenant = the key's business; mutating calls accept `Idempotency-Key`; own body parser and error format |
| `GET /api/track/:code` | public | rate limited; minimal data, rounded location |
| `POST /api/webhooks/:provider` | provider HMAC signature | raw body; unsigned/invalid rejected |
| `/api/quotes`, `/api/deliveries/*` | JWT + permission | ownership/tenant checks per row |
| `/api/payments/*`, `/api/wallet/*` | JWT + `payments:read:own` / `wallet:*` | verify asks the provider, never trusts the browser redirect |
| `/api/rider/*`, `/api/riders/me/*` | JWT, RIDER | jobs, earnings, heartbeat, availability |
| `/api/business/*` | JWT, business owner/staff (api keys, webhooks, branches, staff: owner only) | |
| `/api/admin/*` (dispatch, payments, `payments/:ref/refund`) | JWT + admin permission (refund: finance) | audited |

`src/server/testing/routeInventory.test.ts` fails if a route is added without being classified.

## Verification

* `npm test`: 172 tests against a throwaway real PostgreSQL. **VERIFIED LOCALLY.**
* `npm run lint` (tsc) and `npm run build` (vite + server bundle). **VERIFIED LOCALLY.**
* Live HTTP against the running server: customer card payment via the local stand-in, rider offer/accept, shared `ApiClient` login, 401 refresh, logout. **VERIFIED LOCALLY.**
* Mobile: `tsc --noEmit` clean; `expo export --platform android` produces a Hermes bundle. **VERIFIED LOCALLY.** Running on a device or emulator (secure store, navigation, layout): **REQUIRES DEVICE.**

Found while validating: due-time comparisons mixed the database clock (column default `now()`) with the Node clock, so a row created in the same millisecond could be skipped until the next worker tick. Rows are now stamped from the Node clock and due scans allow 1 s of grace (`outbound.ts`, `payment.service.ts`).

## Requires external credentials

* Real Paystack `sk_test_` keys. Initialize/verify/refund/webhook were implemented from the documented API and exercised against `scripts/paystack-sandbox.mjs`, a local stand-in that is **not** Paystack. Confirm the refund webhook payload with real keys.
* Real Flutterwave, email/SMS delivery of OTP and verification, S3 proof storage (local disk today), Redis adapter for more than one API instance.
* Mobile: GPS and background location, push notifications, store builds.

## Mobile foundation (`apps/mobile`)

Expo Router. Login; tokens in the OS secure store (refresh is single-flight); permission-aware routing via `homeFor()`: customers and riders get tabs, business/admin see a "use the web dashboard" screen.
Customer: wallet and active deliveries, list, detail (OTP shown to the owner, cancel), profile.
Rider: online/offline, offers accept/reject, active-job next-step buttons, OTP confirm, earnings history, profile. No GPS yet.

```bash
cd apps/mobile && npm install
EXPO_PUBLIC_API_URL=http://<LAN-IP>:3000 npx expo start
```

## Running payments locally without keys

```bash
npm run dev:sandbox                       # Paystack stand-in on :4010
PAYSTACK_BASE_URL=http://localhost:4010 PAYSTACK_SECRET_KEY=sk_test_local npm run dev
```
