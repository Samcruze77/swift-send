# WooCommerce integration

Status: **implemented and verified against a local stand-in only** (`scripts/woocommerce-sandbox.mjs`). It has **not** been run against a real WooCommerce store. See "Verification status" before relying on it.

## What it does

A merchant connects a WooCommerce store by pasting REST API keys. From then on:

1. WooCommerce tells SwiftSend when an order is created or updated (`order.created`, `order.updated`).
2. An order that is **Processing with a payment date** and qualifies becomes an ordinary SwiftSend delivery, created through the same merchant facade as `POST /v1/deliveries` (quote, pricing, wallet escrow, dispatch, state machine, audit). There is no WooCommerce state machine.
3. As the delivery progresses SwiftSend writes back to the order: a customer-visible **note with the tracking number and link** at pickup, and a note plus the **Completed** status on delivery.

SwiftSend is the system of record for the delivery; the store is only told about it.

## How WooCommerce differs from Shopify (and what we did about it)

| Difference | Consequence in this integration |
|---|---|
| Self-hosted, no central app or OAuth app registration | The merchant brings their own REST keys. **No platform-level credentials are needed**, so there is no on/off environment switch. |
| The store address is merchant-chosen | **SSRF protection is stronger** (below). Every call goes to an address the merchant typed. |
| No app secret: webhooks are signed with a secret the *subscriber* chooses | SwiftSend generates a **fresh secret per connection**, registers it on the store, stores it encrypted, and routes each webhook by connection id, so a signature for one store can never be accepted for another. |
| No webhook timestamp and no event id that is stable across WooCommerce's own retries | De-duplicate on the **SHA-256 of the raw body**; refuse a body whose order was last modified more than 3 days ago; order-level idempotency (external reference) catches everything else. |
| Cash on delivery orders also sit in "Processing" | "Paid" means a **payment date exists**. COD is not supported (SwiftSend does not collect cash) and is ignored with the reason `cash_on_delivery`. |
| Order payloads carry no product weights and no coordinates | One parcel per order with a **per-connection default weight** (default 1 kg, 0.1 to 100). Location comes from matching the address text to a SwiftSend zone; if no zone matches the order is flagged for a person, never guessed. |
| No fulfilment or shipment API | Outbound is limited to **order notes, order meta data and the Completed status**. |

## Architecture

```
Store ──signed webhook──▶ POST /api/integrations/woocommerce/webhooks/:connectionId ──▶ verify HMAC with THAT connection's secret ─▶ store receipt ─▶ 200
                                                                                                │
                                                      worker (maintenance loop / setImmediate)  ▼
                                                      mapOrder ─▶ createMerchantDelivery (existing engine) ─▶ WooOrderLink
SwiftSend delivery.status_changed ─▶ OutboxEvent ─▶ outbox consumer (same transaction) ─▶ WooSyncJob ─▶ worker ─▶ store REST API (wc/v3)
```

Code: `src/server/integrations/woocommerce/` (`woo.service.ts`, `woo.adapter.ts` pure mapping, `wooClient.ts`, `hmac.ts`, `siteUrl.ts`, `config.ts`, `woo.routes.ts`) and the admin routes in `src/server/modules/admin/admin.integrations.routes.ts`. The delivery engine does not import the integration. The Lagos location helpers moved to `integrations/adapters/lagos.ts` and are shared with Shopify.

## Endpoints

| Surface | Endpoint | Auth |
|---|---|---|
| Store → SwiftSend | `POST /api/integrations/woocommerce/webhooks/:connectionId` | HMAC (`X-WC-Webhook-Signature`) with the connection's own secret |
| Dashboard (business owner) | `GET /api/business/integrations/woocommerce`, `POST …/connect`, `PATCH …/:id`, `POST …/:id/verify`, `POST …/:id/disconnect`, `GET …/:id/orders`, `POST …/:id/orders/:rid/retry`, `GET …/:id/sync-jobs`, `POST …/:id/sync-jobs/:jid/retry` | user session; `business:integrations:manage` for changes (staff may view) |
| Admin | `GET /api/admin/integrations/woocommerce`, `GET …/:id`, `POST …/:id/disconnect`, `POST …/receipts/:rid/retry`, `POST …/sync-jobs/:jid/retry` | admin session; `integrations:manage` (Operations Admin, Super Admin) |

**Not under `/v1`, deliberately**, for the same reason as Shopify: `/v1` is the stable public API-key contract. Orders from WooCommerce appear in `/v1` as normal deliveries with `external_reference = "woocommerce:<store>:<order id>"` and `metadata.adapter = "woocommerce"`. The OpenAPI document is unchanged and a test asserts it mentions no WooCommerce internals.

## Connection and credentials

* **Connect** (`POST …/connect`): `{ siteUrl, consumerKey, consumerSecret }`. The address is validated, the keys are **verified against the store before anything is stored**, then a connection is created and the two webhooks are registered (`order.created`, `order.updated`) with a freshly generated secret. If webhook registration fails (for example a read-only key) the response says so (`webhookError`) and the dashboard shows the missing topics. `POST …/:id/verify` re-activates webhooks the store disabled (WooCommerce disables a webhook after repeated failed deliveries) and recreates missing ones.
* **Encrypted at rest** with the existing AES-256-GCM `secretBox`: consumer key, consumer secret and webhook secret. No API response, log line, audit entry or error contains any of them or their encrypted form (tests assert this on every read surface and through failures). The keys are sent only in the `Authorization: Basic` header over https, never in a URL.
* **Store identity vs business identity:** `WooConnection.siteUrl` is the store; `businessId` is the owner. One ACTIVE connection per store, enforced by a partial unique index as well as application checks (a concurrent race is covered by a test).
* **Revocation:** a business or admin disconnect, or a 401 from the store, wipes all three secrets, removes the webhooks (best effort), skips queued updates and audits it. **Only a 401 revokes.** A 403 can be a read-only key or a security plugin/WAF, so it is retried with backoff and surfaced, never an automatic disconnect.

## SSRF protection (two layers)

1. `normalizeSiteUrl`: https only, a real DNS name (no IP literals, no single-label hosts), no credentials, query or fragment, plain path prefix only, no dot segments.
2. The HTTP client validates the **address the socket actually connects to** inside a custom DNS `lookup` (private, loopback, link-local, CGNAT, multicast and metadata ranges are refused; a mixed answer is refused). Because the checked address is the one used, DNS rebinding is covered. Redirects are **never followed** (a redirect could carry the Basic-auth credentials elsewhere); responses are capped at 2 MB; calls time out after 20 s.

`connect` and `verify` make outbound requests to a merchant-chosen host, so they are limited to 30 per business per 10 minutes (in memory; sharing it across instances belongs to Stage 8) to stop the dashboard acting as a request amplifier.

Only the dev/test flag `ALLOW_PRIVATE_WEBHOOK_TARGETS=true` relaxes this (http, localhost); production refuses to start with it.

## Order ingestion

* Signature first: HMAC-SHA256 of the **raw bytes** with the connection's secret, constant-time compare, before parsing. An unknown or inactive connection id, a wrong signature and a malformed id are the same plain 401, and **nothing is stored** for them.
* WooCommerce's signed `webhook_id=<n>` ping on webhook creation is acknowledged and is not an event.
* Acknowledgement is immediate (200); a worker does the real work. A malformed-JSON body with a valid signature is stored as ignored (a 400 would make WooCommerce retry and then disable the webhook).
* Qualifying orders: status `processing` **and** a payment date, not cash on delivery, a shipping address in Nigeria and Lagos (state code `LA` or free text "Lagos"), at least one real shipping line (virtual orders and `local_pickup` are ignored), and in the default mode a shipping method whose id or title contains the configured text (default "swiftsend"). `ALL_PAID` mode skips the method match.
* Orders that need a person are kept as `NEEDS_ATTENTION` with a reason (`pickup_not_configured`, `insufficient_funds`, `missing_phone`, `unmappable_address`, `invalid_weight`, `order_refunded_in_store`, …) and can be retried from the dashboard after fixing the cause. Unsupported states are `IGNORED` with a reason. Customer data in the stored body is deleted as soon as processing finishes.
* Later events for an order we already linked (including the store echoing our own "completed" change) are acknowledged as no-ops: no loop, no second delivery.
* An order that arrives unpaid (for example On hold) and later becomes Processing with a payment date is delivered when that later event arrives.

## Payment and cancellation semantics

* Payment truth: only a signed event whose order is Processing with a payment date is acted on. Browser redirects, thank-you pages and customer notes are never evidence. The fare is charged to the business's SwiftSend **wallet** through the normal escrow path; no provider payment is created for store orders and SwiftSend never charges the store's customer.
* **Cancelled** in the store = a cancel request through the engine: before pickup the delivery is cancelled and the escrow refunded by the existing policy; after pickup the engine refuses, nothing changes and the order is flagged for a person.
* **Refunded** in the store never refunds or cancels anything in SwiftSend by itself. If the delivery is still live the order is flagged `order_refunded_in_store` for a person to decide.
* A SwiftSend-side cancellation is **not** written to the store (no unambiguous equivalent).

## Status mapping (SwiftSend → WooCommerce)

| SwiftSend status | Store action |
|---|---|
| `PICKED_UP` | order meta `_swiftsend_tracking_number` and `_swiftsend_tracking_url`, plus a **customer note** "Your order is on its way with SwiftSend. Tracking number … Track it: …" (order stays Processing) |
| `DELIVERED` | a customer note, and, if "mark completed on delivery" is on (default) and the order is still Processing, the order becomes **Completed** |
| `FAILED` after pickup | a **private** note for the merchant (no customer email, no status change) |
| anything else | nothing (`IN_TRANSIT` and `ARRIVED_AT_DESTINATION` are deliberately not pushed: each note emails the customer) |

Updates never move the store backwards (rank check; stale jobs are `SKIPPED` as superseded). Notes are fixed strings that are checked before adding, so a retry after a crash never duplicates one; meta and status updates are idempotent. An order the merchant already cancelled, refunded, trashed or failed is never touched (`order_not_active`); an already Completed order is not rewritten. Notes contain only the tracking number and the public tracking link: no rider details, OTP, internal ids or admin data.

## Retries and rate limits

* Inbound receipts: backoff 30 s, 2 min, 10 min, 30 min, 2 h; the sixth failure ends in `NEEDS_ATTENTION` or `DEAD` (visible, retryable). Claims use a 2-minute lease so a crashed worker's item is picked up again.
* Outbound jobs: backoff 30 s, 2 min, 10 min, 30 min, 2 h, 6 h, 12 h; 8 attempts, then `DEAD` (visible, retryable by the merchant or an admin). Jobs older than 48 h die without calling the store. A store failure never changes SwiftSend state.
* Error classes: 429 pauses the **whole store** using `Retry-After` (persisted in `pausedUntil`, survives restarts, jobs wait without burning attempts); 5xx, network errors and 403 retry with backoff; a missing order (404 with an order error code) is skipped; other 4xx are permanent; 401 revokes. A 404 without an order error code (REST API unreachable, permalinks) is treated as a server problem, not "order deleted".
* Pacing: at most about 2 requests/second per store (`WOOCOMMERCE_MIN_INTERVAL_MS`, default 500). One job per order per pass keeps updates in order.

## Configuration

Nothing is required. `WOOCOMMERCE_MIN_INTERVAL_MS` is an optional tuning knob. The webhook address registered on the store is `<PUBLIC_APP_URL>/api/integrations/woocommerce/webhooks/<connection id>`, so `PUBLIC_APP_URL` must be the public https URL of the API and reachable from the store. Never commit real keys.

## Local stand-in

`npm run dev:woocommerce-sandbox` starts `scripts/woocommerce-sandbox.mjs` (port 4030, run with `ALLOW_PRIVATE_WEBHOOK_TARGETS=true` on the API). It implements the documented shapes of the endpoints used above, Basic-auth keys (including read-only keys), and **sends signed webhooks to the API** with an independent implementation of WooCommerce's scheme, plus fault injection (429 + Retry-After, 5xx, HTML 404, redirects). One instance is one store. It is **not WooCommerce**.

## Verification status

Verified locally (real PostgreSQL, real HTTP in both directions, against the stand-in): `src/server/integrations/woocommerce/woo.unit.test.ts` (19) and `src/server/testing/phase7.woocommerce.integration.test.ts` (56), covering connection and credential encryption, SSRF (address validation, resolved-address blocking, no redirect following), signature and replay handling, cross-tenant signatures, duplicates, order→delivery, idempotency and concurrency, partial-processing recovery, unsupported and malformed payloads, cancellation and refund semantics, status sync, failures, backoff, rate limits, revocation, tenant isolation, admin RBAC and audit attribution, secret redaction, and the public-contract and engine-independence guards.

**Not verified (needs a real WooCommerce store):**
* That real WooCommerce signs, retries, disables and pings webhooks exactly as documented (the signature scheme, `X-WC-Webhook-*` headers, the ping body, whether a retry reuses a delivery id, the retry and auto-disable behaviour).
* The REST shapes of `orders`, `notes` and `webhooks` on real versions (field names, `date_paid_gmt`, `meta_data` update-by-key semantics, pagination), and Basic auth behaviour behind real hosts (many shared hosts and WAFs strip the `Authorization` header, which this integration reports as a failure rather than falling back to keys in the URL).
* Whether the customer note emails and the "Completed" email are sent, and how themes display notes and the tracking meta.
* HPOS (High-Performance Order Storage) and plugin interactions, multisite, subdirectory installs, non-standard order statuses, partial refunds, multi-currency, Nigerian state-code variants, and stores whose shipping lines do not follow the flat-rate convention.
* TLS and DNS behaviour against real hosting (custom ports, certificate chains, IPv6-only hosts) and the SSRF guard's behaviour with real resolvers (it is tested with a stubbed resolver and the local stand-in).
* The `wc-auth` one-click authorisation flow is not implemented; keys are pasted.

Suggested first real test: a WooCommerce site with a flat-rate method called "SwiftSend delivery", a Read/Write key, `PUBLIC_APP_URL` reachable from it, then place a prepaid test order and walk one delivery to `DELIVERED`.
