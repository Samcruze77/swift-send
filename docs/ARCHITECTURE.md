# Swift-Send: Audit, Target Architecture & Roadmap

Baseline: the AI Studio export (`swiftsend---lagos-dispatch-delivery-saas.zip`, unmodified, kept next to the project folder).

## 1. Audit of the existing codebase

| Area | Finding |
|---|---|
| Stack | Vite 8 + React 19 + Tailwind 4 SPA; Express 4 server (`server.ts`, run via `tsx`); socket.io; ioredis; pg; Prisma schema (not wired up). TypeScript. |
| Frontend | Single SPA, state in `App.tsx` (`currentRole` state, no router). Feature folders: dashboard, delivery, merchant, rider, riders, tracking, wallet, analytics, settings, admin, auth modal. `services/apiService.ts` falls back to `localStorage` when the API fails. |
| Backend | Real modules: `auth/` (scrypt hashing, hand-rolled HS256 JWT, refresh tokens, reset/verify tokens, rate-limit, `requireRoles`), `pricing/` (Lagos zone pricing, Google Distance Matrix), `realtime/` (socket.io tracking, Redis, Postgres adapter creating its own tables), `monitoring/` (logger, Prometheus metrics). |
| Core delivery/wallet/riders/analytics | **In-memory arrays inside `server.ts`**, seeded with demo data. Lost on restart; single-instance only. |
| Database | `prisma/schema.prisma` (992 lines, ~30 models) is a good design draft but **unused**. `realtime/db.ts` separately creates its own `riders`/`deliveries` tables. Two competing schemas. |
| Auth | Working signup/login/refresh/me, but users are an in-memory array with seeded demo accounts. Single `role` string per user. |
| Integrations | Paystack/Flutterwave webhook stubs, Google Maps, Gemini dependency (unused in server). No API keys, no merchant webhooks, no Shopify/Woo. |
| Tests | Only `pricing.test.ts`, which exports a function nothing runs (previously no test script). |
| Build/deploy | `npm run lint` (tsc) and `npm run build` pass. CI workflow, docker-compose, railway.json, vercel.json exist, but **no Dockerfile**, and `npm start` runs `node server.js`, which is never produced. |

### Problems found (ranked)

1. **Critical: `/api/deliveries`, `/api/riders`, `/api/wallet`, `/api/wallet/topup`, `/api/analytics`, `/api/deliveries/:id/status|verify-otp` have no authentication.** Anyone can read all deliveries, credit a wallet, or set any status. The frontend does not send tokens.
2. **Critical (fixed here):** hard-coded JWT fallback secrets; unsigned Paystack webhook that credits the wallet.
3. High: status changes accept any string (no state machine); socket.io CORS `*`; CORS reflected manually; no input validation outside auth/pricing; no idempotency.
4. High: seeded demo accounts with known passwords, including a SUPER_ADMIN, live in the auth module. They must be dev-only.
5. Medium: two DB schemas; `package.json` name `react-example`; esbuild peer conflict (fixed); 600 kB single bundle; AI Studio's `DISABLE_HMR` config; frontend role is client-chosen state.
6. Low: README is AI Studio boilerplate; `GEMINI_API_KEY` doc is stale.

## 2. Mapping to the product architecture

| Product area | Exists | Verdict |
|---|---|---|
| Auth (JWT, refresh, reset, verify) | Yes, in-memory | **Retain**, move storage to DB, add multi-role |
| Pricing/quotes/zones | Yes, tested logic | **Retain**; persist rules and zones, admin-managed |
| Customer/Business delivery creation, tracking, OTP proof | UI + in-memory API | **Refactor** into delivery domain service + DB |
| Rider portal | UI + in-memory | Refactor; add onboarding/KYC, availability, jobs |
| Realtime tracking | socket.io + Redis | **Retain**; authenticate sockets, restrict CORS, per-delivery rooms |
| Wallet / payments | Mock, unauthenticated | **Refactor**: ledger-based wallet, verified gateway webhooks |
| Admin dashboard | UI over unauthenticated data | Refactor onto permission-based RBAC |
| Roles | 7 coarse roles | **Replace** with roles + permissions (done in code; DB next) |
| Missing | Merchant API keys, public API, webhooks out, Shopify/Woo adapters, dispatch engine, payouts, commissions, support, ratings UI, KYC, audit logging, push, mobile app, notifications service |

## 3. Proposed project structure

Evolve in place (no rewrite). Server domain code moves behind services; the SPA stays but gains routing. Convert to workspaces only when the mobile app starts.

```
server.ts                      # composition root only (thin)
src/server/
  domain/                      # pure business logic, no Express/DB imports
    delivery/ (deliveryStateMachine.ts [done], deliveryService.ts)
    dispatch/  pricing/  wallet/  payouts/  ratings/
  rbac/ (permissions.ts [done])
  integrations/
    webhookSignature.ts [done]
    apiKeys/ idempotency/ webhookDispatcher/
    adapters/ (EcommerceAdapter interface; shopify/, woocommerce/, custom/)
  api/
    v1/        # public merchant API, API-key auth  (/v1/deliveries, /v1/quotes, ...)
    app/       # first-party apps, JWT auth
    admin/     # permission-gated
  db/          # Prisma client, repositories, migrations
  auth/ pricing/ realtime/ monitoring/   # existing, retained
  audit/       # audit log writer
src/ (web)     # routes: / public, /app customer, /business, /admin  (react-router)
apps/mobile/   # Expo (React Native) - customer + rider in one app, role-based navigation
docs/ prisma/ scripts/
```

Why Expo/React Native for mobile: one TypeScript codebase reusing API types and the state machine, with camera, GPS/background location, push (FCM/APNs), and maps. The rider and customer experiences ship as one app with role-based navigation.

**Integration layer design:** the delivery engine only knows `Delivery` and emits domain events (`delivery.status_changed`). Adapters implement `EcommerceAdapter { verifyInbound(req), toDeliveryRequest(payload), statusToProvider(event) }`. Shopify/Woo are thin adapters over the public `/v1` API and webhook dispatcher, so they can be replaced without touching dispatch or pricing. Merchant API keys are stored as hashes (prefix + SHA-256), scoped to a business, with `Idempotency-Key` support on `POST /v1/deliveries`. Outbound webhooks are signed with `signWebhook`, retried with backoff, and logged in `webhook_events`.

## 4. Domain/database model (reconciled with existing Prisma schema)

The existing Prisma schema is the base. Keep: `User, Business, Rider, Delivery, DeliveryMilestone (-> delivery_status_history), RiderLocationHistory, Wallet, Transaction, PayoutAccount, SavedAddress (-> customer_addresses), Review (-> ratings), Notification, AuditLog, Zone, PricingRule, Dispute, RefreshToken, tokens, OAuthAccount`.

Replace: `UserRole` enum and `AdminProfile` boolean-style admin with **`roles`, `permissions`, `role_permissions`, `user_roles`** (mirrors `rbac/permissions.ts`). Replace `DeliveryStatus` enum with the canonical states in `deliveryStateMachine.ts` (migration maps old values).

Add (phased): `business_users`, `business_branches`, `business_api_keys`, `idempotency_keys`, `delivery_items`, `delivery_quotes`, `dispatch_jobs`, `rider_assignments`, `rider_documents`, `rider_vehicles`, `rider_availability`, `payments`, `payouts`, `commissions`, `proof_of_delivery`, `support_tickets`, `integrations`, `webhooks`, `webhook_events`, `system_settings`. `audit_logs` gains `actor_id, action, entity, entity_id, before, after, ip, user_agent, request_id`.

Rules: money as integer kobo; wallet balance derived from an append-only ledger (`transactions`); `delivery_status_history` is written in the same DB transaction as every status change; `rider_locations` is time-partitioned/retained.

## 5. Phased roadmap

- **Phase 0, foundations (in progress):** audit, install/build fix, tests, state machine, RBAC, webhook signing, secret hardening. *(done; see section 6)*
- **Phase 1, persistence and authz:** wire Prisma/Postgres (dev via docker-compose), migrate users/deliveries/wallet/riders off in-memory; add Dockerfile and fix `npm start`; apply `authenticateToken` + `requirePermission` + ownership checks to every `/api` route; update frontend `apiService` to send tokens and drop silent localStorage fallback; remove seed accounts outside development; socket auth and CORS allow-list; request validation (zod); audit-log writer.
- **Phase 2, delivery core:** `DeliveryService` using the state machine + status history in transactions; quotes persisted; payments with verified Paystack/Flutterwave webhooks, idempotent crediting; ledger wallet; customer and business flows on real data.
- **Phase 3, dispatch and riders:** rider onboarding/KYC/vehicles/availability; dispatch jobs and offers with timeouts; proof of delivery (OTP, photo, signature); live location through authenticated channels; earnings and payouts.
- **Phase 4, admin and business tooling:** admin portal on RBAC (role/permission management, Super Admin only), audit log viewer, zones/pricing/commissions/settlements/disputes; business portal (branches, staff, bulk upload, reports).
- **Phase 5, public API and integrations:** API keys, `/v1` API, OpenAPI spec, idempotency, outbound webhooks, adapter interface, Shopify then WooCommerce adapters.
- **Phase 6, mobile:** Expo app (auth, push, GPS, maps/navigation, camera/POD, offline queue); web routing split into public/customer/business/admin portals.
- **Phase 7, production readiness:** CI with tests and migrations, observability, backups, load tests, security review, code-splitting.

## 6. Done in Phase 0 (verified)

- `esbuild` bumped to `^0.28.0` to resolve the Vite 8 peer conflict (`npm install` previously failed).
- `npm test` added; 17 tests passing (state machine, RBAC, webhook signatures; the existing pricing file runs but contains no assertions that execute: it needs conversion to real tests in Phase 1).
- `domain/delivery/deliveryStateMachine.ts`: canonical lifecycle, actor-aware transitions, legacy alias map. **Not yet wired into the API.**
- `rbac/permissions.ts`: roles, permissions, `requirePermission`; Super Admin only for admin/role/audit management. **Not yet applied to routes.**
- `integrations/webhookSignature.ts`: signed, replay-protected webhooks; Paystack verification now enforced in `server.ts` (required in production).
- Removed hard-coded JWT secrets (required in production, ephemeral in dev).
- Verified: `tsc` clean, `vite build` OK, server boots and login works. `/health` reports DOWN locally because Redis/Postgres are not running.

## 7. Phase 1 status (production foundation): done

PostgreSQL + Prisma replaces every in-memory store (one reconciled schema; `realtime/db.ts` raw tables removed; migration
`20261006133115_init_foundation`). Real authentication on every protected route; permission-based RBAC and ownership scoping
enforced server-side; the delivery state machine drives every status change; OTP is derived (never stored), attempt-limited,
owner-visible only; wallets are a guarded ledger with audit rows; idempotency keys on delivery creation and top-ups; signed
webhooks; sockets authenticated and room-scoped; Dockerfile + corrected compose/Railway/CI; Redis optional.
Details and the full route classification: [PHASE1_SECURITY_REVIEW.md](PHASE1_SECURITY_REVIEW.md).

Layout that emerged (matches the plan in section 3): `src/server/{config,db,http,audit,idempotency,domain,rbac,integrations,modules/*,realtime,auth,pricing,monitoring}`,
`server.ts` (composition root), `src/server/app.ts` (app factory used by tests).

## 8. Phase 2 status (logistics engine): done

See [PHASE2.md](PHASE2.md): payments, delivery engine and dispatch, realtime tracking, rider/customer/business experiences, public /v1 merchant API with signed outbound webhooks, e-commerce adapter interface, Expo mobile foundation. Repo structure: single repo with packages/shared and apps/mobile (no workspaces).
