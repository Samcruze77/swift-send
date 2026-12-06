# Phase 3 (in progress): real-service readiness

Scope so far: **Stage 1** (Paystack validation tooling), **Stage 2** (communications + object storage) and **Stage 3** (mobile product + its backend).
Stage 3 (mobile product) is implemented in code (see below). Stages 4-7 (admin portal, OpenAPI, Shopify, WooCommerce) are implemented and described in their own sections below; Stages 8-9 (multi-instance prep, payouts) are **not started**.

Legend: **VERIFIED LOCALLY** = automated tests against real PostgreSQL and local HTTP stand-ins.
**UNVERIFIED** = code exists but has never talked to the real vendor / device.

## Stage 1: Paystack validation tooling

* `npm run check:paystack` drives the REAL Paystack API through SwiftSend's own `PaystackProvider` (no sandbox, no fakes).
  It refuses `sk_live_` keys and refuses a `PAYSTACK_BASE_URL` that is not paystack.co.
* Steps: initialize, verify-before-pay is not SUCCESS, unknown reference, successful payment (human pays with a Paystack
  test card; success is read only from Paystack's verify API), declined card, abandoned checkout, duplicate reference,
  partial refund, over-refund, and (optional) webhook signature + `charge.success` + refund webhook via `--webhook-port`.
* Webhooks need a public URL: `ngrok http 4020`, register it as the **test** webhook URL in the Paystack dashboard, run with `-- --webhook-port 4020`.
* `src/server/modules/payments/paystack.contract.test.ts` pins our parsing of Paystack's *documented* payloads (not the live service).
* Never-trust rule is unchanged: the browser callback is not proof; the server verify call or a signed webhook is.
* Flutterwave: implemented, **not externally verified** (no test credentials).

## Stage 2: communications and storage

### Architecture
```
domain events (after commit) ──► notify.service ──► OutboundMessage (queue, PostgreSQL) ──► worker ──► provider interface
auth flows (secrets)         ──► sendInline ───────────────────────────────────────────────────────► provider interface
```
* `src/server/comms/types.ts`: `EmailProvider`, `SmsProvider`, `PushProvider`. The domain never names a vendor.
* `registry.ts`: provider chosen by `EMAIL_PROVIDER` / `SMS_PROVIDER` / `PUSH_PROVIDER`. Adding a vendor = one class + one table entry.
  Built in: `log` (dev/test, sends nothing), `resend`, `termii`, `expo`.
* `src/server/storage/`: `ObjectStorage` (`put`/`get`/`delete`), drivers `local` and `s3` (S3-compatible via SigV4, no SDK).
  Objects are private: proofs are streamed by the API only after an authorization check; the storage key is never returned to clients.

### Queue, retry, dedupe
* `enqueue()` writes a durable row; `dedupeKey` is unique, so the same event never notifies twice (e.g. `st:<delivery>:<status>:push:<token>`).
* Worker (`processDueMessages`, run by the maintenance loop every 5 s): claims rows by compare-and-set on `attempts`.
* Retry schedule after failed attempt 1..4: 30 s, 2 min, 10 min, 1 h; the 5th failure is `DEAD`. Non-retryable provider errors go straight to `DEAD`.
* Templates render at **send** time. A template may throw `Skip` (e.g. the receiver OTP SMS when the delivery has since failed/cancelled): status `SKIPPED`.
* A provider outage never fails the delivery flow; messages wait in the queue.
* Push: a token the push service reports invalid (`DeviceNotRegistered`) deactivates that `PushDevice`.

### Notification flows
| Trigger | Who | Channels |
|---|---|---|
| Delivery status PAID, RIDER_ACCEPTED, PICKED_UP, IN_TRANSIT, ARRIVED_AT_DESTINATION, DELIVERED, CANCELLED, FAILED | ordering customer (or the business owner for merchant-API deliveries) | in-app (`Notification`), push to all active devices, email only for PAID/DELIVERED/CANCELLED/FAILED |
| PICKED_UP | delivery receiver | SMS with the handover code and public tracking link (`SMS_RECEIVER_OTP`, default on) |
| Job offered (`assignment.offered`) | the offered rider | push (data carries `deliveryId`, `assignmentId`, `expiresAt`) |

The handover code is **never stored**: it is re-derived (HMAC of delivery id + version) when the SMS is sent, and the SMS is skipped if the delivery is no longer awaiting handover.
Domain events are in-process after commit: a crash between commit and enqueue can lose a notification (the delivery state itself is never affected). Moving this to the transactional outbox is a Phase 3+ option.

### Auth email flows
* Signup and `POST /api/auth/resend-verification` (signed in) email a 6-digit code + link (24 h). `POST /api/auth/verify-email` accepts either.
* `POST /api/auth/forgot-password` emails a reset link (60 min); the response is identical whether or not the account exists, and sending is fire-and-forget so timing does not leak existence.
* Codes and links go through `sendInline`: sent immediately, only a **redacted** record is stored (no code, no token in the outbox).
* Outside production the API still echoes dev previews so local development works without a mail provider.

### Devices and in-app feed
`POST/DELETE /api/devices` (push token registration; a token follows the most recent account that registered it), `GET /api/notifications`, `POST /api/notifications/:id/read`, `POST /api/notifications/read-all`. All scoped to the caller.

### Storage requirements
* Production needs `STORAGE_DRIVER=s3` (S3, R2, MinIO, B2). Local disk is refused unless `STORAGE_ALLOW_LOCAL=true` with a persistent volume.
* Bucket must be **private**. The server needs only `PutObject`, `GetObject`, `DeleteObject` on the (prefixed) bucket.
* Uploads send `If-None-Match: *` so an existing key is never overwritten. Provider support for conditional PUT varies: confirm with `check:comms --storage`.
* Proofs are limited to 2 MB, 8 per delivery; the image type is sniffed from bytes.

### Required environment variables (production)
See `.env.example` for the full list with comments.

| Variable | Notes |
|---|---|
| `EMAIL_PROVIDER` / `SMS_PROVIDER` / `PUSH_PROVIDER` | must not be `log` in production |
| `RESEND_API_KEY`, `EMAIL_FROM` | when `EMAIL_PROVIDER=resend` |
| `TERMII_API_KEY`, `TERMII_SENDER_ID` (`TERMII_CHANNEL` optional) | when `SMS_PROVIDER=termii` |
| `EXPO_ACCESS_TOKEN` | optional |
| `STORAGE_DRIVER=s3`, `S3_BUCKET`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | `S3_ENDPOINT` for R2/MinIO; `S3_FORCE_PATH_STYLE`, `S3_KEY_PREFIX` optional |
| `SMS_RECEIVER_OTP` | optional, default `true` |
| plus Phase 1/2: `DATABASE_URL`, `JWT_SECRET`, `JWT_REFRESH_SECRET`, `OTP_SECRET`, `ENCRYPTION_KEY`, `PUBLIC_APP_URL`, `PAYSTACK_SECRET_KEY`, `METRICS_TOKEN` | |

`validateEnv()` refuses to start in production if a provider is `log`, local storage is selected without `STORAGE_ALLOW_LOCAL`, or the selected provider's credentials are missing.
`docker-compose.prod.yml` supplies the real-provider defaults (resend / termii / expo / s3) and stops with a clear message if a credential is not set.

## Live verification commands (once credentials exist)

```bash
# 1. Paystack (test keys only). Opens checkout URLs you pay by hand with Paystack test cards.
PAYSTACK_SECRET_KEY=sk_test_xxx npm run check:paystack
#    with webhooks (needs a public tunnel registered as the Paystack TEST webhook URL):
PAYSTACK_SECRET_KEY=sk_test_xxx npm run check:paystack -- --webhook-port 4020

# 2. Object storage (private bucket)
STORAGE_DRIVER=s3 S3_BUCKET=... S3_REGION=... S3_ACCESS_KEY_ID=... S3_SECRET_ACCESS_KEY=... [S3_ENDPOINT=...] npm run check:comms -- --storage

# 3. Email / SMS / push (one real message each)
EMAIL_PROVIDER=resend RESEND_API_KEY=... EMAIL_FROM="SwiftSend <no-reply@yourdomain>" npm run check:comms -- --email you@example.com
SMS_PROVIDER=termii TERMII_API_KEY=... TERMII_SENDER_ID=... npm run check:comms -- --sms +2348012345678
PUSH_PROVIDER=expo npm run check:comms -- --push "ExponentPushToken[xxxx]"      # token comes from the mobile app (Stage 3)
```
Running either script without credentials fails fast (paystack: exits 2) or reports nothing to check; it never reports a pass it did not earn.

## Verification status

| Item | Status |
|---|---|
| Paystack adapter vs documented payloads; local Paystack stand-in end-to-end (initialize, verify, webhook, refund, idempotency, persistence) | VERIFIED LOCALLY |
| Paystack against the real test API (init, checkout, success/failed/abandoned, webhook, refund, refund webhook shape) | **UNVERIFIED**: needs `sk_test_` key and a public webhook URL |
| Flutterwave | **UNVERIFIED**: needs Flutterwave test keys |
| Queue, retry, dedupe, skip, device invalidation, notification flows, auth emails, no secrets in outbox | VERIFIED LOCALLY (log provider) |
| Resend / Termii / Expo adapters | request shape verified against local stand-ins only; **UNVERIFIED** against the vendors: needs Resend key + verified sending domain, Termii key + approved sender ID, a real Expo push token from a device |
| S3 driver | SigV4 verified against AWS's published test vector and a signature-checking stand-in; **UNVERIFIED** against a real bucket (also confirms `If-None-Match` support) |
| Proof storage authorization | VERIFIED LOCALLY |
| Android / device behaviour (GPS, camera, push, secure store, navigation, UI) | **PARTLY VERIFIED** on an Android 14 emulator (Windows): the debug build installs and runs, customer sign-in, home and delivery tracking screens work against the local API, and three device-only defects were found and fixed (see `docs/ANDROID.md`). The full rider workflow (location permission, background GPS, offer/accept, status steps, camera proof upload, OTP completion, earnings) was also run on the emulator and checked against the API and database. Push, payments and the release build remain **UNVERIFIED** |

## Stage 3: mobile product (one Expo app, role-aware: CUSTOMER and RIDER)

### Backend changes (VERIFIED LOCALLY, `phase3.mobile.integration.test.ts`, 19 tests)
* **Shared rider-location service** (`src/server/realtime/locationService.ts`): the only place that authorizes, validates, throttles,
  samples, persists and fans out rider GPS. The Socket.io handler and the new REST endpoint both call `submitRiderLocation()`;
  fan-out is a `rider.location` domain event that the socket server turns into `delivery:location` / `delivery:eta` for subscribers.
  Messages and rules are unchanged (the socket and REST paths return the same refusal text).
* **`POST /api/rider/location`** (`rider:self`): body `{ lat, lng, deliveryId?, speedKmh?, heading?, accuracyMeters?, batteryLevel? }`.
  Rider id always comes from the session. A rider may publish for a delivery only while they hold it live (accepted..arrived) with an active
  assignment (409 otherwise). Without `deliveryId` it targets the rider's live delivery, or, when idle, only refreshes the rider's own position
  (needed so dispatch can find them) and broadcasts nothing. Throttled pings return `202 { accepted: false, reason: "throttled" }`.
* **`/api/addresses`** (GET, POST, GET/:id, PUT/:id, DELETE/:id; `delivery:create`): customers own their addresses; business members share the
  business's addresses and only the owner (`business:branches:manage`) may change them. Out-of-scope rows are 404. Unknown body keys (userId,
  businessId...) are rejected, defaults are exclusive per owner, max 30 per owner, soft delete, audited. Migration makes `SavedAddress`
  owned by exactly one of `businessId` / `userId` (database CHECK constraint).
* The shared `ApiClient` gained `sendLocation`, address CRUD, `zones`, device registration and notifications; the test suite drives a full
  customer + rider journey through it (login, refresh-on-401, create, offer, accept, state machine refusals, GPS, proof, OTP, receipt, rating, devices, notifications).

### Mobile app (`apps/mobile`)
| Feature | Where | Status |
|---|---|---|
| Login, secure-store session, refresh-on-401, sign-out revokes | `src/api.ts`, `src/session.tsx` | contract VERIFIED LOCALLY via the shared client; on-device NOT VERIFIED |
| Permission-aware routing (customer / rider / "use web dashboard") | `app/_layout.tsx` | IMPLEMENTED, NOT DEVICE-VERIFIED |
| Rider: online/offline, offers with countdown, accept/reject, active job, navigate (maps app), call, arrive, pickup photo + confirm pickup, start trip, drop-off photo, OTP completion, earnings, history, profile | `app/(rider)/*` | IMPLEMENTED, NOT DEVICE-VERIFIED. The client only offers the steps the server's state machine allows; the server refuses everything else (tested) |
| Background GPS (foreground service on Android, posts to `/api/rider/location`) | `src/location.ts` | IMPLEMENTED, NOT DEVICE-VERIFIED |
| Camera proof capture + upload via `/api/deliveries/:id/proof` | `src/camera.ts` | IMPLEMENTED, NOT DEVICE-VERIFIED (upload path VERIFIED LOCALLY through the API) |
| Push registration (`/api/devices`) and tap-to-open | `src/push.ts` | IMPLEMENTED, NOT DEVICE-VERIFIED. Needs a physical device, `extra.eas.projectId`, and FCM credentials in EAS |
| Customer: dashboard, wallet top-up (provider checkout, then server verify), create delivery (saved addresses / zones / current location, server quote, wallet or card), live tracking (5 s polling), history, receipt, rating, cancel, saved addresses, notifications | `app/(customer)/*`, `app/delivery/[id].tsx` | IMPLEMENTED, NOT DEVICE-VERIFIED |
| Mobile bundle | `expo export --platform android` | VERIFIED LOCALLY (Hermes bundle builds); `tsc --noEmit` clean |

Design rules kept: the app holds no delivery/pricing/dispatch logic (price from `/api/quotes`, steps from `allowedNextStatuses`, payment truth from `/api/payments/:ref/verify`); a checkout redirect is never treated as payment.
Not included: an embedded map view (needs a Google Maps SDK key; navigation and "view rider" open the phone's maps app), live tracking over sockets on mobile (polling is used), battery telemetry, saved-address editing of fields other than the default flag.

### Running the app on a device (NOT yet done)
```bash
cd apps/mobile && npm install
EXPO_PUBLIC_API_URL=http://<LAN-IP>:3000 npx expo start        # Expo Go cannot run background location/push: use a development build:
npx eas build --profile development --platform android          # requires an Expo account + eas.json
```
Set `extra.eas.projectId` in `app.json` (push), and Firebase/FCM credentials in EAS for Android push.
Checklist to move items from NOT DEVICE-VERIFIED: login + token refresh after the access token expires; offline/online network handling; go online and watch `Rider.lastLocationAt` update with the screen off; accept an offer from a push; pickup photo, delivery photo, OTP completion; customer sees the rider move; `check:comms --push <token>`.

## Stage 3 closeout audit

Audit only; no new product functionality. Evidence is in `phase3.closeout.integration.test.ts` (11 tests) plus the Stage 3 suites.

| Check | Result |
|---|---|
| Stage 3 routes authenticated + authorized | `/api/rider/location` (`rider:self`), `/api/addresses` (`delivery:create`; business writes need `business:branches:manage`), `/api/devices` and `/api/notifications` (own data only). The route-inventory test fails the build if any route accepts an anonymous request unclassified; role refusals are tested. VERIFIED LOCALLY |
| REST and socket location use one service | Both call `submitRiderLocation()`; neither imports `persistLocation`. Same refusal text (tested). VERIFIED LOCALLY |
| Saved-address isolation | Application layer: every query is scoped (`scopeOf`), foreign rows are 404, unknown body keys rejected (tested). PostgreSQL layer: a CHECK constraint guarantees exactly one owner and the FK cascades with the owner (tested). **There is no PostgreSQL row-level security in this project**: isolation between owners is enforced by the application, not by RLS policies |
| Mobile transitions are server-driven | The rider screen only offers values from the server's `allowedNextStatuses`, and `setStatus` has one call site (static test). The server refuses skipped/invalid states (tested through the shared client). VERIFIED LOCALLY for the contract; the screens themselves are NOT DEVICE-VERIFIED |
| Browser redirect is never payment proof | `src/pay.ts` ignores the browser result and reads success only from `POST /api/payments/:ref/verify` (static test); server verify behaviour is covered by the Phase 2 payment tests |
| Proof uploads | Mobile uses the existing authorized endpoint; the storage key is never returned and strangers get 404 (tested in the comms suite) |
| Background location stops when it should | Server: pings for a delivery are refused once it is not live (tested); idle pings are now accepted **only** while the rider is `AVAILABLE_ONLINE` or `ON_DELIVERY` (`409 RIDER_OFFLINE` otherwise, tested for OFFLINE, ON_BREAK, SUSPENDED, DEACTIVATED, EN_ROUTE_TO_STATION); deactivated/revoked sessions get 401. Client: the task stops itself on 401/403 and `RIDER_OFFLINE` (decision code unit-tested), and on going offline / sign-out. **A rider who is still online and idle keeps posting idle position pings by design** (dispatch needs them); these are never broadcast to customers. The Android task behaviour itself is NOT DEVICE-VERIFIED |
| Push no-ops without `extra.eas.projectId` | `pushBlockedReason()` runs before any permission prompt; `app.json` currently has `projectId: null`, so registration is skipped (unit-tested; static test that the gate precedes the prompt). Real registration NOT DEVICE-VERIFIED |
| No dev-only config in production | `validateEnv()` refuses: `log` comms providers, local storage, missing vendor credentials, `RESEND_BASE_URL` / `TERMII_BASE_URL` / `EXPO_PUSH_BASE_URL` / `PAYSTACK_BASE_URL`, `ALLOW_PRIVATE_WEBHOOK_TARGETS`, `SEED_DEV_DATA`. `docker-compose.prod.yml` defaults to real providers + S3 and sets none of the test-only variables (tested) |
| Documentation claims | Reviewed: every mobile feature is labelled IMPLEMENTED / NOT DEVICE-VERIFIED; the only VERIFIED LOCALLY mobile claims are the shared-client API contract, `tsc` and the Android bundle build. A stale "Stage 3 not started" line was corrected |

### `expo-doctor` duplicate-React warning: harmless
The repo root (web app) has React 19.3.0 and `apps/mobile` has 19.2.3 (the version Expo SDK 57 pins). `expo-doctor` flags the two copies on disk. A non-bytecode Android export with a source map shows the bundle contains exactly one React (`apps/mobile/node_modules/react`), **no** modules from the repo-root `node_modules`, and no `react-dom`; `packages/shared` imports no React. No dependency changes were made. Keep it that way: do not add React imports to `packages/shared`.

## Stage 4: admin portal

Web only (the same SPA and design system; no second UI framework). Administrators are routed to `src/components/admin/AdminPortal.tsx`
(`homeFor(user) === 'admin'`); everyone else keeps the main app. Every screen talks to `/api/admin/*` (plus the delivery engine's own
audited endpoints for actions), and the server enforces authorization on every call.

### Authorization model
* **Two server-side checks on every `/api/admin` route**: `requireAdminRole` (role must be one of the six administrative roles; customers,
  riders, business users and API-key principals get 403 on all of `/api/admin`, whatever permissions they might hold) and then the route's own
  `requirePermission`. There is no `is_admin` flag anywhere.
* **Roles are fixed permission sets** in `src/server/rbac/permissions.ts`: SUPER_ADMIN (all, exactly one), OPERATIONS_ADMIN, DISPATCH_ADMIN,
  FINANCE_ADMIN, SUPPORT_ADMIN, ANALYTICS_ADMIN. Two permissions were added: `comms:view` (operations, dispatch, support) and `comms:manage` (operations, support).
* `GET /api/admin/me` returns the caller's role, permissions and which portal sections apply; the portal builds its navigation from that
  answer. Hiding a menu item is a convenience: a deep link to a section you lack falls back to the overview and the API refuses the data anyway.
* A role is also checked against data sensitivity inside responses: wallet balances and payment records appear only with `payments:read`;
  message history on a delivery only with `comms:view`; the audit log and administrator management are Super Admin only.
* A deactivated administrator is rejected on the next request (tested), and a role change revokes that administrator's sessions.

### Routes added (all under `/api/admin`)
| Route | Permission (any-of) | Notes |
|---|---|---|
| `GET /me`, `GET /overview` | any administrator | overview sections appear only for held permissions |
| `GET /deliveries`, `GET /deliveries/:id` | `delivery:read:any` | search/filter/cursor; detail = owner, rider, timestamps, ISO history with who changed what, dispatch history, proof metadata, disputes, payment ledger (with `payments:read`), notifications (with `comms:view`), per-role `actions` |
| `GET /riders`, `GET /riders/:id` | `rider:manage`, `dispatch:manage` | status, account state, active job, last seen/position; document *presence* only |
| `POST /riders/:id/force-offline` | `rider:manage`, `dispatch:manage` | reason required; releases an unstarted job; refused (409) for a rider carrying a parcel; audited |
| `GET /customers`, `GET /customers/:id` | `customer:manage` | customers only (any other id is 404); money only with `payments:read` |
| `GET /businesses`, `GET /businesses/:id` | `business:manage`, `customer:manage` | members, branches, API-key metadata, webhook hosts; never key material or secrets |
| `POST /businesses/:id/api-keys/:keyId/revoke` | `business:manage` | audited; cross-business key id is 404 |
| `GET /admins`, `PATCH /admins/:id/role` | `admins:manage` | cannot grant/alter SUPER_ADMIN, change own role, or re-role non-administrators; audited; sessions revoked |
| `GET /payments/summary`, `GET /payments/reconciliation`, `GET /payments/:reference` | `payments:read` | aggregates of the payment ledger; raw provider payloads never returned |
| `POST /payments/:reference/verify` | `payments:manage` | asks the provider; ledger changes only on its answer; audited |
| `GET /messages/summary`, `GET /messages` | `comms:view` | recipients masked, no bodies/data/tokens, errors scrubbed |
| `POST /messages/:id/retry` | `comms:manage` | failed/dead only, never `auth.*` messages; audited |
| `GET /audit-logs` (extended) | `audit:view` | actor identity, text/date filters, cursor |

Existing routes used by the portal and unchanged in their rules: `POST /api/deliveries/:id/status|assign|otp/reset`, `GET /api/deliveries/:id/proofs/:pid/file`,
`PATCH /api/admin/users/:id/status`, `PATCH /api/admin/riders/:id/verification`, `POST /api/admin/payments/:ref/refund`, `POST /api/admin/admins`, `GET /api/admin/dispatch|payments|users|health`.
Two additions to existing behaviour: opening a proof photo as an operator is audited (`PROOF_VIEWED`), and a proof record whose object is missing from storage now returns 404 `PROOF_FILE_MISSING` instead of a 500.

### Database / schema changes
None. (Roles remain code-defined; the audit table already existed. Only two permission names were added in code.)

### Screens (`src/components/admin/`)
Overview (deliveries, riders, payments, communications, recent activity) · Deliveries (search/filter/detail drawer with proof viewer and actions) ·
Live dispatch · Riders (list + detail + force offline / verification / account) · Customers · Businesses (members, API-key metadata + revoke, webhook hosts) ·
Payments (reconciliation exceptions, all payments, detail, verify with provider, refund) · Communications (queue health, masked message list, retry) ·
Audit log · Administrators (list, create, change role, deactivate). Desktop-first with a collapsible nav and full-width drawers on phones; tables scroll horizontally.
Actions that need a reason (moving a delivery to another status, forcing a rider offline, refunds) collect it in a dialog and store it with the action (status note + audit entry, rider audit entry, refund record). Other confirmations (account deactivation, API-key revocation, role change, OTP reset, verify-with-provider) have no reason field. The API itself requires a reason only for force-offline and refunds; for status changes the reason is optional server-side and mandatory only in the portal dialog.

### Audit
Every administrative mutation records the acting administrator: status changes (`STATUS_CHANGE`), OTP reset, assignment, force-offline, rider verification,
user (de)activation, role change, admin creation, API-key revocation, payment verify requests, refunds, message retries and proof views. Tests assert the actor id on each.

### Verified locally / not verified
* VERIFIED LOCALLY: the 10-role x all-routes authorization matrix (anonymous 401, non-admins 403, each admin role allowed exactly its permissions), a check that no admin route is missing from that matrix, role-isolation and tenant tests, privacy tests (no OTP, storage keys, key material, identity numbers, raw provider payloads, full contacts, tokens), privileged-action and audit tests, and static UI-contract tests (client <-> routes, navigation <-> `/me`). In the browser (dev server) the overview, deliveries list/detail and riders list rendered with real data at desktop and phone width.
* NOT VERIFIED: automated browser/UI tests of the screens (there is no component-test framework in the repo); the remaining screens were not exercised in a browser; payment verify/refund against the REAL Paystack (only the local stand-in); real email/SMS/push delivery.

### Known limitations (deliberately not built in this stage)
* No editing of pricing rules, delivery zones or system settings; no dispute resolution workflow (disputed deliveries and open-dispute counts are visible only); no analytics/reports page inside the portal (the existing Analytics page remains for roles that had it).
* Roles are fixed in code. There is no database-backed role/permission editor and no per-user permission overrides; "role management" here means assigning one of the six fixed roles.
* A business's `verificationStatus` is informational and is not enforced anywhere in the platform today, so the portal does not offer to change it. Suspending a business is done by deactivating its owner account (tested: the owner's API keys stop working).
* No admin two-factor authentication, IP allow-listing or session-length policy beyond the existing token model.
* The portal polls (4-15 s) rather than using sockets.
* Rider identity documents are not viewable in the portal (presence only).

### Stage 4 closeout audit (no new features)
Evidence: `phase4.closeout.integration.test.ts` plus the Stage 4 suite. Findings and fixes:

| # | Finding | Fix |
|---|---|---|
| 1 | Webhook endpoint audit entries stored the **full URL** (path and query often carry secrets) and the Super Admin audit view returned it | New entries store the host only; the audit API also reduces any URL in old/new values to `scheme://host/…` when reading (covers existing rows) |
| 2 | Administrator payment views included the owner's open **checkout URL** (carries the provider access code) and raw provider failure text | Payment records shown to administrators (list, detail, verify result, delivery detail) have `authorizationUrl: null` and scrubbed failure text |
| 3 | The delivery list's Payment filter offered values that are not payment statuses, and enum filters were cast without validation (a bad value would have been a database error) | Filters are validated (400 for unknown values); the UI offers only real enum members (a test compares the screens' hard-coded lists with the schema) |
| 4 | Documentation said every privileged action used a reason dialog storing a reason | Corrected: only status moves, force-offline and refunds collect a reason; the API requires one only for force-offline and refunds |

Confirmed by tests (no change needed): single mount and guard-before-routes; case/double-slash/dot-segment/HEAD variants cannot bypass the guard; tokens are accepted only in the `Authorization` header (not query string, cookies, Basic, API keys, `alg:none`); a deactivated administrator gets 401 on **every** admin route; a sweep of every readable endpoint for every role finds no passwords, OTPs, key material, provider or storage credentials, push tokens, raw provider payloads or full contact data in monitoring views; assignment, status change, OTP reset, verification, administrator creation, user (de)activation, refunds, force-offline, role change, key revocation, verify and message retry are all attributed to the authenticated administrator even when forged `actorId`/`x-actor-id` values are sent; client claims of payment success, a forged or wrongly-signed webhook and an under-paying signed webhook never credit funds; proof viewers are blocked correctly, `PROOF_VIEWED` names the viewer, a missing object is a 404 and other storage failures return a generic 500 without storage details; every portal section is offered if and only if the server grants its endpoint, and a limited role's deep link falls back to the overview while direct API calls return 403 (also confirmed in the browser with the finance role).

Limitations in this document were re-checked against the code by tests (no pricing/zone/settings/dispute mutations, no role editor, no business-verification endpoint, no 2FA, no sockets in the portal).

## Stage 5: OpenAPI documentation for `/v1`

Full guide: [OPENAPI.md](OPENAPI.md). Specification: [`openapi/v1.json`](openapi/v1.json), also served at `GET /openapi/v1.json` (public, secret-free, ETag/cacheable).

* **Scope:** the public integration contract only: the 16 `/v1` operations (account, quotes, deliveries create/list/get/status/tracking/cancel, webhook endpoints list/create/update/delete/rotate/test, webhook events list/replay) and the signed outbound webhook (`delivery.event`, OpenAPI 3.1 `webhooks`). Customer, rider, dashboard, admin and provider-facing endpoints are not in the public document (a surface map in the guide classifies every mounted prefix).
* **Security schemes:** `ApiKeyBearer` (HTTP bearer, `ssk_<prefix>_<secret>`, per-operation scopes) and `WebhookSignature` (`X-SwiftSend-Signature`, HMAC-SHA256 over `<t>.<raw body>`). Only placeholder values appear in the document (tests scan for credentials, tokens, real-looking keys, internal hosts and non-synthetic contact data).
* **No duplicated schemas:** request bodies/queries are generated from the zod schemas the handlers parse with (the inline schemas in `v1.routes.ts` moved to `v1.schemas.ts`, imported by both); response/webhook schemas are strict zod schemas checked against real traffic; enums come from the state machine, Prisma and server constants.
* **Verified locally:** 20 consistency tests (`src/server/openapi/v1.openapi.test.ts`, no database) and 17 live contract tests (`phase5.openapi.contract.integration.test.ts`, real HTTP + PostgreSQL + a real webhook receiver). Includes route parity in both directions, scope and idempotency parity, every success response and every triggerable error (status + code documented per operation), the documented webhook verification snippet executed against real deliveries, and the claims about payments, refunds and the lifecycle.
* **Behaviour change (inconsistency fix):** `/v1` now assigns the request id before the body parser, so malformed-JSON and oversized-body errors carry `request_id` / `X-Request-Id` as documented. Other inconsistencies found are documented, not changed (listed in OPENAPI.md).
* **Not verified:** the document has not been consumed by external client generators or tools (only validated with an OpenAPI 3.1 schema validator and Ajv); it is not a substitute for an end-to-end test against a real merchant integration.
* **Not started:** Shopify (Stage 6), WooCommerce (Stage 7), multi-instance preparation (Stage 8), payouts (Stage 9).

## Stage 6: Shopify integration

Full description: `docs/SHOPIFY.md`. Summary:

* **Adapter on existing capabilities:** orders become deliveries through the merchant facade (`createMerchantDelivery`), status flows back through the transactional outbox (new generic `registerOutboxConsumer` hook) into a durable `ShopifySyncJob` queue. No Shopify state machine; the engine does not import the integration.
* **Schema:** migration `20261008090000_phase3_shopify_integration` adds `ShopifyConnection` (with a partial unique index so a shop has at most one ACTIVE connection), `ShopifyInstallState`, `ShopifyWebhookReceipt`, `ShopifyOrderLink`, `ShopifySyncJob`.
* **Security:** tokens encrypted with `secretBox`; Shopify HMAC verified on the raw body before parsing; OAuth state single-use and bound to the business; SSRF-safe shop domain validation; replay window; tenant isolation by connection; no credential in any response, log or audit entry.
* **Admin:** `integrations:manage` (Operations Admin, Super Admin); list/detail/disconnect/retry, all audited under the administrator; portal page "Integrations".
* **Not in `/v1`:** provider-facing and dashboard endpoints are not part of the public contract (documented in `docs/OPENAPI.md` surface map); `docs/openapi/v1.json` is unchanged.
* **Verified locally** against a stand-in (`scripts/shopify-sandbox.mjs`): 14 unit + 53 integration tests. **Not verified** against a real Shopify store (see `docs/SHOPIFY.md`, "Verification status").
* **Not started:** WooCommerce (Stage 7), multi-instance preparation (Stage 8), payouts (Stage 9).

## Stage 7: WooCommerce integration

Full description: `docs/WOOCOMMERCE.md`. Summary:

* **Adapter on existing capabilities:** orders become deliveries through the merchant facade (`createMerchantDelivery`); status flows back through the transactional outbox (the same `registerOutboxConsumer` hook Shopify uses) into a durable `WooSyncJob` queue. No WooCommerce state machine; the engine does not import the integration. The Lagos location helpers moved to `integrations/adapters/lagos.ts` and are shared with Shopify.
* **Schema:** migration `20261009090000_phase3_woocommerce_integration` adds `WooConnection` (with a partial unique index so a store has at most one ACTIVE connection), `WooWebhookReceipt`, `WooOrderLink`, `WooSyncJob`.
* **What is different from Shopify:** no central app (merchant pastes REST keys, verified before anything is stored); a per-connection webhook secret with the connection id in the URL; body-hash de-duplication and a modification-time freshness check because WooCommerce sends no event id or timestamp; "paid" means Processing **and** a payment date (cash on delivery is not supported); one parcel per order at a configured default weight; write-back is limited to order notes, tracking meta and the Completed status because WooCommerce has no fulfilment API.
* **Security:** keys and webhook secret encrypted with `secretBox`; two-layer SSRF protection for merchant-chosen store URLs (syntax check, then validation of the address the socket really connects to, no redirects); a signature for one store is never valid for another; only a 401 revokes (a 403 may be a security plugin); no credential in any response, log or audit entry.
* **Admin:** the existing `integrations:manage` permission; the Integrations page now has a tab per platform; all privileged actions audited under the administrator.
* **Not in `/v1`:** provider-facing and dashboard endpoints are not part of the public contract (surface map in `docs/OPENAPI.md`); `docs/openapi/v1.json` is unchanged.
* **Verified locally** against a stand-in (`scripts/woocommerce-sandbox.mjs`): 19 unit + 56 integration tests. **Not verified** against a real WooCommerce store (see `docs/WOOCOMMERCE.md`, "Verification status").
* **Not started:** multi-instance preparation (Stage 8), payouts (Stage 9).

## Customer app: send / receive packages, live map tracking

Added after Stage 7 at the product owner's request (not a numbered stage; Stages 8 and 9 are still not started).

* **Send or receive.** The booking screen (`apps/mobile/app/(customer)/new.tsx`, tab "Book") has a Send / Receive switch. *Receive* books a pickup FROM someone TO me: the sender's name and phone go on the pickup (required), my own name and number are prefilled on the drop-off, and I pay. Same server endpoint and pricing; no new delivery type.
* **Incoming to me.** `GET /api/deliveries/incoming` and `GET /api/deliveries/incoming/:id` (customers only) list packages other people booked to the signed-in customer's phone number. Numbers are compared on the national number, so `0809 990 0011`, `+2348099900011` and `2348099900011` all match. The handover code is shown only between pickup and delivery; the trail only while live; payment fields never. A delivery that is not addressed to you returns a plain 404.
* **Phone verification is required for Incoming.** Without it anyone could sign up with somebody else's number and watch their parcels. `POST /api/auth/phone/send-code` texts a 6-digit code (hashed at rest, 10-minute expiry, 5 attempts, bound to the number it was sent to; 3 sends per 15 minutes); `POST /api/auth/phone/verify` sets `isPhoneVerified`. Migration `20261126120000_phone_verification` adds `PhoneVerificationCode` (additive). In development the response includes the code (`verificationPreview`) because no SMS provider is configured. **A future "change phone number" feature must reset `isPhoneVerified`.**
* **Track a code.** `apps/mobile/app/track.tsx` uses the existing public `/api/track/:code` (areas, rider first name and position, status history only), for receivers who have not verified or have no account.
* **Live map.** `apps/mobile/src/map.tsx`: Leaflet 1.9.4 in `react-native-webview` with OpenStreetMap tiles (no API key). Pickup and drop-off pins, a rider arrow rotated by heading, the rider's trail (`TrackingDto.path`: the delivery's last 300 recorded locations, oldest first, only while live) and a dashed line to the drop-off. Updates are injected without reloading the page; the map follows the rider until the user pans. Shown on the sender's delivery screen and the receiver's incoming screen, with ETA, rider card and call button, and a DHL-style progress timeline.
* **Production note: map tiles.** OpenStreetMap's public tile server must not carry production traffic (its usage policy). Before release, point `TILE_URL` in `apps/mobile/src/map.tsx` at a hosted provider (MapTiler, Stadia, Thunderforest or self-hosted) and update the attribution. Leaflet is loaded from unpkg at runtime; bundle it into the app if offline start-up or a CDN dependency is a concern.
* **Tests:** `src/server/testing/receive.integration.test.ts` (8 tests: number normalisation; verification success, wrong code, lock-out, number binding, auth required; incoming permissions, matching across formats, isolation between customers, code only after pickup, trail newest-last, cleared after delivery).
* **Verified on the Android emulator (2026-11-26, dev database):** sender live map with a moving rider (scripted GPS pings), Receive booking (pickup from another person, drop-off prefilled with my details, wallet payment, route map while searching), phone verification on Incoming (wrong code rejected, right code unlocks the list), the receiver's incoming detail (handover code, live map with trail and ETA, rider card, timeline), and Track a code (public view: areas, rider first name and position only).
* **Defects found on the emulator and fixed:**
  * *Random sign-out when the access token expired.* Several polls got 401 together and the shared `ApiClient` started more than one refresh, because it awaited the (async, secure-storage) token read before recording the in-flight refresh. The second refresh was refused (refresh tokens are single-use) and the app signed out. The refresh promise is now recorded synchronously, and a 401 for an access token that has since been replaced reuses the stored tokens. Regression test in `phase3.mobile.integration.test.ts` uses an async store; against the old client it reproduces 3 refreshes and 2 sign-outs.
  * *Android Back closed the app after booking.* The booking screen opened the new delivery with `router.replace`; it now clears the form and uses `router.push`.
  * Receive mode asked "What are you sending?"; it now asks "What is being sent to you?". The public tracking view has no heading, so the rider arrow now follows the last observed move.
* **Back navigation (follow-up fix):** the root navigator is now a `Stack` instead of a bare `Slot`. Pushed screens (delivery, incoming package, track, notifications) sit on top of the tabs, so Back returns to the tab they came from, and the header with a back arrow those screens already declared now actually shows (`Screen header` skips the top inset under it). Verified on the emulator: Deliveries → Incoming → package → Back returns to the Incoming list; Home card → package → header arrow returns to Home; sign-out still lands on the login screen.
* **Home shows incoming (follow-up):** a "Coming to you" section lists active packages addressed to the customer's verified number, with the handover code once picked up, and opens the live incoming view; unverified customers see an "Expecting a package? Verify my number" card that opens the verify step. The second list is renamed "Booked by you" (it includes Receive bookings).
* **Login limiter (fixed):** login, Google sign-in, reset-password, verify-email and phone/verify now count only failed attempts (`authRateLimiter(..., { failuresOnly: true })`: each request is counted on arrival and given back when it succeeds), so successful sign-ins never lock anyone out. Routes that count every request (signup, refresh, send-code, forgot-password, public lookups) now say "Too many requests". Test: `src/server/auth/rateLimiter.test.ts`.
* **Rider app re-checked after the navigator change (emulator, rider `emeka.okafor@`):** Work tab with an in-transit job, job → delivery screen (header with back arrow, no handover code, map or price for the rider) → Back returns to Work; History and Profile tabs; Profile → Notifications → Back returns to Profile; sign-out lands on the login screen.
* **Rider status wording (fixed):** the rider's job card and delivery screen showed the customer's wording ("On the way to you"). `RIDER_STATUS_LABEL` / `statusLabel(status, 'rider')` in `packages/shared/src/status.ts` word the live statuses for the rider ("Heading to pickup", "At pickup", "Heading to drop-off", ...); `StatusPill rider` uses it on the rider's screens. Customer wording is unchanged. Test: `src/services/statusLabels.test.ts`. Verified on the emulator.
