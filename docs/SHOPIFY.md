# Shopify integration

Status: **implemented and verified against a local stand-in only** (`scripts/shopify-sandbox.mjs`). It has **not** been run against a real Shopify development store. See "Verification status" before relying on it.

## What it does

A merchant connects a Shopify store. From then on:

1. Shopify tells SwiftSend when an order is **paid** (`orders/paid`) or **cancelled** (`orders/cancelled`), or when the app is **uninstalled** (`app/uninstalled`).
2. A paid order that qualifies becomes an ordinary SwiftSend delivery, created through the same merchant facade as `POST /v1/deliveries` (quote, pricing, wallet escrow, dispatch, state machine, audit). There is no Shopify state machine.
3. As the delivery progresses, SwiftSend pushes a **fulfilment with a tracking link** and shipment events back to Shopify, so the customer sees tracking in their order status page.

SwiftSend is the system of record for the delivery; Shopify is only told about it.

## Architecture

```
Shopify ──signed webhook──▶ POST /api/integrations/shopify/webhooks ──▶ verify HMAC (raw body) ─▶ store receipt ─▶ 200
                                                                                       │
                                                  worker (maintenance loop / setImmediate)
                                                                                       ▼
                                                       mapOrder ─▶ createMerchantDelivery (existing engine) ─▶ ShopifyOrderLink
SwiftSend delivery.status_changed ─▶ OutboxEvent ─▶ outbox consumer (same transaction) ─▶ ShopifySyncJob ─▶ worker ─▶ Shopify Admin REST
```

Code: `src/server/integrations/shopify/` (`shopify.service.ts` orchestration, `shopify.adapter.ts` pure mapping, `shopifyClient.ts` HTTP client, `hmac.ts`, `shopDomain.ts`, `config.ts`, `shopify.routes.ts`), `src/server/modules/admin/admin.integrations.routes.ts`. The delivery engine does not import the integration; the outbox exposes a generic `registerOutboxConsumer` hook.

## Endpoints

| Surface | Endpoint | Auth |
|---|---|---|
| Shopify → SwiftSend | `POST /api/integrations/shopify/webhooks` | HMAC over the raw body (`X-Shopify-Hmac-Sha256`) |
| Shopify → SwiftSend | `GET /api/integrations/shopify/callback` | OAuth query HMAC + single-use `state` bound to the business and shop |
| Dashboard (business owner) | `GET /api/business/integrations/shopify`, `POST …/connect`, `PATCH …/:id`, `POST …/:id/disconnect`, `GET …/:id/orders`, `POST …/:id/orders/:rid/retry`, `GET …/:id/sync-jobs`, `POST …/:id/sync-jobs/:jid/retry` | user session; `business:integrations:manage` for changes (staff may view) |
| Admin | `GET /api/admin/integrations/shopify`, `GET …/:id`, `POST …/:id/disconnect`, `POST …/receipts/:rid/retry`, `POST …/sync-jobs/:jid/retry` | admin session; `integrations:manage` (Operations Admin, Super Admin) |

**Not under `/v1`, deliberately.** `/v1` is the stable public API-key contract. The Shopify endpoints are provider-facing (signature auth) or dashboard/admin (session auth) and change with the product. Orders that arrive from Shopify are visible in `/v1` as normal deliveries with `external_reference = "shopify:<shop>:<order id>"` and `metadata.adapter = "shopify"`. The OpenAPI document is unchanged and a test asserts it mentions no Shopify internals.

## Connection and credentials

* Install: the owner enters a shop domain → `POST …/connect` returns Shopify's authorize URL with a random `state` (only its SHA-256 is stored, 30-minute expiry, single use, bound to the business, user and shop). The callback verifies Shopify's query HMAC, the timestamp freshness, the state and that the shop matches, exchanges the code for an offline token, **encrypts it with the existing AES-256-GCM `secretBox`**, and registers the webhook subscriptions.
* The shop domain is validated against `^[a-z0-9-]+\.myshopify.com$` before any use, so outbound calls can only ever go to `<name>.myshopify.com` (SSRF guard). Redirects are never followed.
* Store identity (`ShopifyConnection.shopDomain`) is separate from business identity (`businessId`). One ACTIVE connection per shop, enforced by a partial unique index as well as application checks.
* The token is decrypted only inside the HTTP client for the duration of a call. No API response, log line, audit entry or error contains a token, the encrypted token or the app secret (tests assert this on every read surface).
* Revocation: `app/uninstalled`, a 401/403 from Shopify, a business disconnect, or an admin disconnect all end in the same routine: webhooks removed at Shopify (best effort), token erased, queued updates skipped, audited. Reinstalling restores service.

## Order ingestion

* Signature first: HMAC-SHA256 of the **raw request bytes** with the app secret, base64, constant-time compare, before any JSON parsing. Unsigned or wrongly signed requests get 401 and nothing is stored.
* Replay: `X-Shopify-Triggered-At` older than 3 days or more than 10 minutes in the future is refused (the HMAC does not cover headers). Shopify retries for 48 hours, so fresh retries still pass.
* Duplicates: `X-Shopify-Webhook-Id` is unique in `ShopifyWebhookReceipt`; a duplicate id is acknowledged with 200 and not processed again. The event id and order id are recorded.
* Acknowledgement: the endpoint stores the receipt and returns **200 immediately**; a worker does the real work. A malformed-JSON body with a valid signature is stored as ignored (returning 400 would make Shopify retry for 48 hours).
* Idempotency of delivery creation: `external_reference` is unique per business in the engine, the order link is unique per `(connection, shopify order id)`, and a delivery that exists without a link (crash window) is adopted instead of recreated. Different webhook ids for the same order, concurrent workers, and re-processing never create a second delivery or a second charge.
* Qualifying orders: `financial_status = "paid"`, not cancelled, not already fulfilled, shippable items, a Lagos address (Nigeria, inside the Lagos bounding box, matched to a SwiftSend zone). Default mode requires a shipping rate containing the configured text (default "SwiftSend"); `ALL_PAID` mode delivers every qualifying paid order.
* Orders that need a person are **never guessed**: they are kept as `NEEDS_ATTENTION` with a reason (`pickup_not_configured`, `insufficient_funds`, `missing_phone`, `unmappable_address`, `invalid_weight`, …) and can be retried from the dashboard after fixing the cause. Unsupported states are recorded as `IGNORED` with a reason.
* Customer data in the stored webhook body is deleted as soon as processing finishes (kept only while an item needs attention so it can be retried).

## Payment and cancellation semantics

* Payment truth: only a signed `orders/paid` event with `financial_status = "paid"` is acted on. Browser redirects, thank-you pages, query parameters and notes are never evidence. The fare is charged to the business's SwiftSend **wallet** through the normal escrow path; no provider payment is created for Shopify orders, and SwiftSend never charges the Shopify customer.
* Shopify cancellation = a cancel request through the engine's own rules: before pickup the delivery is cancelled and the escrow is refunded **by the existing policy**; after pickup the engine refuses, nothing changes, and the order is flagged for a person (`cancel_not_applicable`).
* SwiftSend → Shopify cancellation is not pushed (no unambiguous Shopify equivalent). Shopify refunds (`refunds/create`) are ignored; no SwiftSend refund is ever issued because of a Shopify event.

## Status mapping (SwiftSend → Shopify)

| SwiftSend status | Shopify action |
|---|---|
| `PICKED_UP` | create a fulfilment (all open fulfilment orders) with tracking company "SwiftSend", the delivery's tracking number and the public tracking URL, `notify_customer: true` |
| `IN_TRANSIT` | fulfilment event `in_transit` |
| `ARRIVED_AT_DESTINATION` | fulfilment event `out_for_delivery` |
| `DELIVERED` | fulfilment event `delivered` |
| `FAILED` after pickup | fulfilment event `failure` |
| anything else (searching, assigned, accepted, at pickup, cancelled, failed before pickup) | nothing |

Updates never move Shopify backwards (rank check; stale jobs are `SKIPPED` as superseded); if a later job runs first it creates the fulfilment itself. An existing SwiftSend fulfilment (crash after Shopify accepted but before we saved the id) is adopted, not duplicated. The tracking payload contains only the tracking number and public tracking URL: no rider details, OTP, internal ids or admin data.

## Retries and rate limits

* Inbound receipts: backoff 30 s, 2 min, 10 min, 30 min, 2 h; the sixth failure ends in `NEEDS_ATTENTION`/`DEAD` (visible, retryable). Claims use a 2-minute lease, so a crashed worker's item is picked up again.
* Outbound jobs: backoff 30 s, 2 min, 10 min, 30 min, 2 h, 6 h, 12 h; 8 attempts, then `DEAD` (visible, retryable by the merchant or an admin). Jobs older than 48 h are marked dead without calling Shopify. A Shopify failure never changes SwiftSend state.
* Error classes: 429 pauses the **whole shop** using `Retry-After` (persisted in `pausedUntil`, survives restarts, jobs wait without burning attempts); 5xx and network errors retry with backoff; 404 skips; 422 is permanent; 401/403 revokes the connection.
* Pacing: at most about 2 requests/second per shop, slowing further as `X-Shopify-Shop-Api-Call-Limit` fills. One job per order per pass keeps updates in order.

## Compliance topics

`customers/data_request`, `customers/redact`, `shop/redact` are handled: redaction anonymises **finished** deliveries of the listed orders (active ones are flagged, never blanked), and `shop/redact` erases stored payloads and credentials. These must also be subscribed in the Partner dashboard (mandatory webhooks) and are untested against real Shopify.

## Configuration

`SHOPIFY_API_KEY` and `SHOPIFY_API_SECRET` (both or neither; unset = integration disabled and endpoints answer 503). Optional `SHOPIFY_SCOPES`, `SHOPIFY_API_VERSION`. In the Partner dashboard set the redirect URL to `<PUBLIC_APP_URL>/api/integrations/shopify/callback`. Default scopes: `read_orders`, `read_merchant_managed_fulfillment_orders`, `write_merchant_managed_fulfillment_orders`. `SHOPIFY_TEST_BASE_URL` is for the local stand-in only; production refuses to start if it is set. Never commit real credentials.

## Local stand-in

`npm run dev:shopify-sandbox` starts `scripts/shopify-sandbox.mjs` (default port 4020). It implements the documented shapes of the endpoints used above, signs webhooks and OAuth redirects with an independent implementation of Shopify's schemes, and injects faults (429 + Retry-After, 5xx, revoked tokens). It is **not Shopify**.

## Verification status

Verified locally (real PostgreSQL, real HTTP, against the stand-in): `src/server/integrations/shopify/shopify.unit.test.ts` (14) and `src/server/testing/phase6.shopify.integration.test.ts` (53), covering installation and credential encryption, signature and replay handling, duplicates, order→delivery, idempotency and concurrency, partial-processing recovery, unsupported/malformed payloads, cancellation, status sync, failures, backoff, rate limits, revocation, tenant isolation, admin RBAC and audit attribution, secret redaction, privacy topics and production guards.

**Not verified (needs a Shopify development store):**
* The exact current Admin API version string (`2026-07` is a default, unverified), scope names, and webhook subscription payloads.
* That Shopify's real HMAC, `Retry-After`, `X-Shopify-Shop-Api-Call-Limit` and error bodies behave as the stand-in and documentation suggest.
* Fulfilment creation against real fulfilment orders (merchant-managed vs third-party locations, partial fulfilments, multiple locations), whether `notify_customer` emails and the tracking link render, and fulfilment event visibility in the order status page.
* The OAuth install flow through Shopify's real consent screen, the `host`/embedded-app behaviour, and app-store/Partner review requirements (including the mandatory privacy webhooks).
* Real order payload variations (gateway names, draft orders, POS, subscriptions, multi-currency, local-pickup shipping lines).

Suggested first real test: create a Partner development store, set the two env vars, connect, place a test order with a "SwiftSend" shipping rate, and walk one delivery to `DELIVERED`.
