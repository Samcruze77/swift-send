# Phase 1 Security Review

Every route registered on the API, classified. The classification is **enforced by a test**
(`src/server/testing/routeInventory.integration.test.ts`): it walks the live Express route table, requires each
route to be on an explicit public allow-list, and fails if any other route answers an anonymous request with anything
but `401`. A new route cannot ship without someone deciding its access level.

"Authenticated" means any signed-in user; **ownership scoping is applied on top** (customers see their own
deliveries, business members their business's, riders only the deliveries assigned to them; other tenants' ids return
`404`). "Role-restricted" lists the permission required (see `src/server/rbac/permissions.ts`).

## Public (intentional)

| Route | Why public / what protects it |
|---|---|
| `GET /health`, `GET /api/health` | Liveness probe. Returns only `UP`/`DOWN` + timestamp (detail moved behind `settings:manage`). |
| `POST /api/auth/signup` | Registration. Only `CUSTOMER`, `BUSINESS_OWNER`, `RIDER` can be self-selected; riders start unverified. Rate limited. |
| `POST /api/auth/login` | Login. Rate limited; identical response for unknown email / wrong password. |
| `POST /api/auth/refresh`, `/logout` | Authenticated by the refresh token; single-use rotation with reuse detection (reuse revokes the family). |
| `POST /api/auth/forgot-password`, `/reset-password`, `/verify-email` | Authenticated by single-use tokens; rate limited; 6-digit code needs the account email and is attempt-limited (5). |
| `POST /api/auth/google` | Returns `501` unless `GOOGLE_CLIENT_ID` is configured; then verifies the Google ID token server-side. Never signs into admin roles. |
| `POST /api/pricing/quote`, `GET /api/pricing/rules`, `/zones` | Public price estimator / tariff data. Quote is rate limited. |
| `POST /api/webhooks/paystack` | HMAC-SHA512 signature over the raw body (`503` if no secret, `401` if invalid). Can only complete a top-up a logged-in user already initiated; amount/currency must match; each event processed once. |
| `POST /api/webhooks/flutterwave` | `verif-hash` header check (`503` if unset); acknowledgement only. |
| `GET /metrics`, `GET /api/metrics` | Bearer `METRICS_TOKEN` when set; **404 in production when unset**. Open only in local development. |

## Authenticated (any role; scoped to the caller's own data)

| Route | Notes |
|---|---|
| `GET /api/auth/me` | Own profile. |
| `GET /api/deliveries`, `GET /api/deliveries/:id` | `delivery:read:own` or `read:any`; list/get filtered by ownership scope. OTP shown to the paying owner only. |
| `POST /api/deliveries` | `delivery:create` (customers, business owners/staff). Idempotent via `Idempotency-Key`. Price/status/rider/owner are server-decided. |
| `POST /api/deliveries/:id/status` | `update_status:assigned`, `cancel:own` or `manage`, then the state machine decides: owners may only cancel/dispute, riders only legal forward steps on their own job. |
| `POST /api/deliveries/:id/verify-otp` | Owner, assigned rider, or operator. 4-digit OTP, 5 attempts then lock. Moves funds. |
| `GET /api/wallet` | `wallet:read:own`. Returns only the caller's wallet (business members see the business wallet). No id parameter exists. |
| `POST /api/wallet/topup` | `wallet:topup:own` (customers, business owners). Never credits directly (simulation is dev/test only). Idempotent. |
| `GET /api/riders` | Fleet admins: all riders. Rider: self. Customers/businesses: only riders on their active deliveries, without earnings. |
| `GET /api/analytics` | Platform-wide for `analytics:view`; everyone else sees figures for their own deliveries only. |
| `GET /api/realtime/delivery/:id/history` | Same ownership scope as the delivery. |
| `POST /api/pricing/matrix` | Authenticated (spends Google Maps quota). |
| WebSocket handshake | Requires a valid access token; rooms limited to readable deliveries; only the assigned rider can publish GPS; no status writes over sockets. |

## Role-restricted

| Route | Permission (roles holding it) |
|---|---|
| `PATCH /api/riders/me/availability` | `rider:self` (RIDER; must be admin-verified) |
| `POST /api/deliveries/:id/assign` | `dispatch:manage` (Dispatch Admin, Super Admin) |
| `POST /api/deliveries/:id/otp/reset` | `delivery:manage` (Operations, Dispatch, Super Admin) |
| `PATCH /api/admin/riders/:id/verification` | `rider:manage` (Operations, Dispatch, Super Admin) |
| `GET /api/admin/users` | `customer:manage` or `admins:manage` (Operations, Support, Super Admin; admins listed only for `admins:manage`) |
| `PATCH /api/admin/users/:id/status` | `customer:manage` for end users; `admins:manage` for administrator accounts. Cannot target self or the Super Admin. |
| `GET /api/pricing/test` | `pricing:manage` (Finance Admin, Super Admin) |
| `GET /api/auth/admin-only`, `/rider-only` | `dispatch:manage` / `rider:self` (session-inspector probes) |

## Super Admin only (by the role matrix)

| Route | Permission |
|---|---|
| `GET /api/admin/audit-logs` | `audit:view` |
| `POST /api/admin/admins` | `admins:manage` (cannot create a second `SUPER_ADMIN`) |
| `GET /api/admin/health` | `settings:manage` |

The Super Admin additionally holds every other permission (`'*'` in the matrix).

## Defects found and fixed during Phase 1

Inherited from the prototype:
1. All delivery / wallet / rider / analytics endpoints were anonymous; wallet top-up credited any caller.
2. `POST /api/auth/google` accepted a client-supplied email and returned tokens (account takeover, including the Super Admin).
3. Hard-coded `1234` accepted as a universal delivery OTP; OTP stored in plaintext; unlimited guesses.
4. Client-supplied price was trusted at order creation; clients could set status, rider, owner.
5. Socket.io accepted any client: anyone could subscribe to any delivery, spoof rider GPS, or broadcast status. CORS was `*`.
6. Paystack webhook credited a global wallet from unsigned events (signature check added earlier in Phase 0, now bound to initiated transactions).
7. Verification codes and reset tokens were returned in API responses; the 6-digit OTP could never be used (token length check) and was not tied to an account.
8. Signup/verification state in memory; JWT secrets hard-coded; demo super-admin with a known password.
9. `PricingEngine`: booking form ignored the chosen zones (UI price could differ from server price); identical pickup/dropoff produced a quote instead of an error; server pricing module crashed the browser bundle (`process is not defined`).
10. Docker/Railway config referenced a missing Dockerfile, `JWT_ACCESS_SECRET` / `CORS_ALLOWED_ORIGINS` names the code never read, a mandatory Redis, and 2 replicas despite no cross-instance socket support.

Found by the new tests while building Phase 1:
11. Refresh tokens issued within the same second were byte-identical (unique-constraint 500) → `jti` added.
12. `z.string().url()` accepts `javascript:` URLs for the proof-of-delivery photo → restricted to http(s).
13. Local Postgres on Windows defaulted to WIN1252 and could not store `₦` → embedded dev/test DB forced to UTF-8.

## Development accounts

Exist only in development/test databases, on the reserved `.test` domain; the seeder refuses to run when `NODE_ENV=production`
and the server refuses to boot with `SEED_DEV_DATA=true` in production. Password `SwiftSend2026!` (admins `SwiftSendAdmin2026!`).

| Role | Email |
|---|---|
| Super Admin | `ops@swiftsend.test` |
| Operations / Dispatch / Finance / Support / Analytics admin | `operations@`, `dispatch@`, `finance@`, `support@`, `analytics@swiftsend.test` |
| Business owner (Aura Luxe Lagos) / staff | `merchant@swiftsend.test` / `staff@swiftsend.test` |
| Second business (isolation tests) | `merchant2@swiftsend.test` |
| Customers | `customer@swiftsend.test`, `customer2@swiftsend.test` |
| Riders (verified) | `tunde.adeyemi@`, `emeka.okafor@`, `babatunde.lawal@`, `chinedu.eze@swiftsend.test`; unverified: `new.rider@swiftsend.test` |

## Known residual risks (not Phase 1)

* Rate limiting and idempotency-in-flight are per-process / DB-backed; move rate limits to Redis before running multiple replicas.
* Access tokens live in `localStorage` (XSS-exposed); consider an HttpOnly cookie for the refresh token on the web portal.
* No email/SMS provider: email verification and password reset cannot complete in production until one is integrated (codes are not echoed in production). Email verification is not yet required for any action.
* Roles are one-per-user and the matrix lives in code; `roles`/`permissions`/`user_roles` tables arrive with the admin portal (Phase 4).
* Flutterwave checkout and settlement are not implemented (webhook is authenticity-only); Paystack `initialize` is implemented but was **not exercised against the live API** (no keys/network in the build environment).
* Wallet balances use the guarded-update ledger described in `wallet.service.ts`; reconciliation reports and payout (withdrawal) flows are Phase 3.
