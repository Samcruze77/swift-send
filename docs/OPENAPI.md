# OpenAPI documentation for the public API (`/v1`)

The integration contract that external developers use (the Merchant API under `/v1`, plus the signed webhooks SwiftSend sends to
merchants) is described by an **OpenAPI 3.1** document generated from the code.

## Where things live

| What | Where |
|---|---|
| The specification (checked-in artifact) | [`docs/openapi/v1.json`](openapi/v1.json) |
| Served by the API | `GET /openapi/v1.json` (public, static, no authentication) |
| Document builder (paths, narrative, errors) | `src/server/openapi/v1.openapi.ts` |
| Response / webhook schemas (strict zod) | `src/server/openapi/v1.responses.ts` |
| Synthetic examples | `src/server/openapi/v1.examples.ts` |
| Request schemas (**authoritative, shared with the handlers**) | `src/server/modules/merchant/merchant.service.ts` (`merchantDeliverySchema`, `merchantQuoteSchema`) and `src/server/modules/merchant/v1.schemas.ts` |
| The routes themselves | `src/server/modules/merchant/v1.routes.ts` |
| Generator / drift check | `scripts/generate-openapi.ts` |

## How it is built (no duplicated schemas)

* **Request bodies and query parameters** are produced by `z.toJSONSchema()` from the *same zod schemas the route handlers parse with*
  (`merchantDeliverySchema`, `merchantQuoteSchema`, `v1ListDeliveriesQuery`, ...). Change a validation rule and the document changes with it.
* **Responses and webhook payloads** have no schema object in the server (the handlers build plain objects), so they are described once, as
  **strict** zod schemas in `v1.responses.ts`. Enumerations are not re-typed: delivery statuses come from the state machine, payment and
  package enums from the Prisma schema, event types from `MERCHANT_EVENTS`, scopes from `API_SCOPES`. Contract tests parse real traffic against
  these schemas, so an extra, missing or renamed field fails the build.
* **The lifecycle table** in the API description is generated from the state machine (`allowedNextStatuses`), including which states a business may cancel from.
* **Numbers quoted in prose** (retry schedule, timeouts, limits, tolerances) are asserted against the source constants by tests.

```bash
npm run openapi:generate   # rewrite docs/openapi/v1.json from the code
npm run openapi:check      # fail if the checked-in file is stale (the test suite does the same)
```

## How it is validated

| Check | Test |
|---|---|
| Valid OpenAPI 3.1 document; every `$ref` resolves; every operation documents 401/429 and a success response | `src/server/openapi/v1.openapi.test.ts` |
| Every documented method+path is a real route on the `/v1` router, and every real route is documented (exact match, both directions) | same |
| Documented scope per operation = the `scope(...)` the route enforces; `Idempotency-Key` documented exactly where the code requires it | same |
| Request schemas in the document = schemas the handlers use; query parameters, defaults and bounds | same |
| Prose numbers/headers = source constants; lifecycle table = state machine; event types = server list; every documented error code exists in the source | same |
| Every example validates against its JSON Schema (Ajv) *and* the strict zod schema; no secrets, tokens, real-looking keys, internal hosts or non-synthetic contact data in the document; the webhook verification code sample in the document is extracted and executed | same |
| Checked-in `docs/openapi/v1.json` equals the generated document | same |
| Real HTTP against the real app + PostgreSQL: every success response, every error (status + code documented for that operation), headers, pagination, idempotency, tenancy, rate limiting, wallet/refund behaviour, webhook payloads and signatures, event history and replay | `src/server/testing/phase5.openapi.contract.integration.test.ts` |
| `/openapi/v1.json` is public, equals the artifact, supports ETag; no interactive docs or other specs are served | same |

## Updating the API

1. Change the route / schema / behaviour in `src/server/modules/merchant/*` (or the webhook code).
2. If you added or changed an **endpoint**, add or edit its entry in `OPERATIONS` (`v1.openapi.ts`): method, path, scope, summary, description, errors, responses and, for a new response shape, a schema in `v1.responses.ts` plus an example in `v1.examples.ts`. Register the new schema ids in `buildV1OpenApi()`.
3. Run `npm run openapi:generate` and commit `docs/openapi/v1.json`.
4. Run `npm test`. The consistency test fails if a route exists without documentation (or vice versa), the scope or idempotency rule differs, a number in the prose no longer matches the code, or the artifact is stale; the contract test fails if a real response no longer matches its schema or an error code is undocumented.
5. A new error code must be added to the operation's `errors` **and** be present in the source (the test checks), and either triggered in the contract test or listed with a reason in its "not triggerable" table.

## How consumers obtain the specification

* From a running API: `GET <base-url>/openapi/v1.json` (no API key needed).
* From the repository: `docs/openapi/v1.json`.
* Import it into Swagger UI, Redoc, Postman, Insomnia or a code generator. The `servers` entry is a variable (`{baseUrl}`); use the base URL SwiftSend gives you.

## Decision: serve the JSON, no interactive `/docs`

* **`GET /openapi/v1.json` is served.** It describes only the public contract, contains no secrets or internal endpoints (tests scan for both), is static and cacheable (ETag, `Cache-Control: public, max-age=300`) and removes the need for developers to ask for a file. It lives **outside** `/v1`, so `/v1` stays fully authenticated.
* **No `/docs` page.** An interactive explorer would mean serving third-party scripts from the API origin and adds attack surface for little benefit; developers can load the JSON into any tool. A test asserts that `/docs`, `/swagger*`, `/openapi.json` and similar paths do not serve documentation.
* **No spec for other surfaces.** Customer, rider, dashboard, admin and provider-facing endpoints are internal contracts that change with the apps; publishing them would expose undocumented internals for convenience. Admin APIs are never part of the public document.

## API surface map

| Surface | Prefix(es) | Authentication | In the public OpenAPI? |
|---|---|---|---|
| **Merchant / integration API** | `/v1/*` | API key (`Authorization: Bearer ssk_...`) + scopes | **Yes** |
| **Outbound webhooks** (SwiftSend to the merchant) | the merchant's URL | HMAC signature header (`X-SwiftSend-Signature`) | **Yes** (OpenAPI `webhooks`) |
| Customer apps (web + mobile) | `/api/auth`, `/api/quotes`, `/api/deliveries`, `/api/payments`, `/api/wallet`, `/api/addresses`, `/api/devices`, `/api/notifications`, `/api/pricing`, `/api/analytics`, `/api/realtime` | user JWT (`Authorization: Bearer`) + permissions + ownership checks | No (internal app contract) |
| Rider apps (web + mobile) | `/api/rider`, `/api/riders`, rider-permitted routes of `/api/deliveries` | user JWT, role RIDER | No |
| Business dashboard | `/api/business` (profile, branches, staff, API keys, webhooks, reports) | user JWT, business roles | No (API-key management is a dashboard feature, not an API-key feature) |
| Admin portal | `/api/admin` | user JWT, administrator role + permission | **No, by design** (documented in `docs/PHASE3.md` Stage 4) |
| Public recipient tracking | `/api/track/:code` | none (32-bit code, rate limited, minimal data) | No (use the `tracking_url` in the delivery object) |
| Payment-provider callbacks | `/api/webhooks/:provider` | provider signature over the raw body | No (provider-facing; not for merchants) |
| Shopify integration (provider-facing) | `/api/integrations/shopify` (`/webhooks`, `/callback`) | Shopify HMAC over the raw body / OAuth query HMAC + single-use state | No (provider-facing; see `docs/SHOPIFY.md`). The merchant-facing management endpoints live under `/api/business/integrations/shopify` (dashboard session) and `/api/admin/integrations/shopify` (admin). Orders that arrive from Shopify are ordinary deliveries in `/v1` with an `external_reference` of `shopify:<shop>:<order id>` and `metadata.adapter = "shopify"`. |
| WooCommerce integration (provider-facing) | `/api/integrations/woocommerce` (`/webhooks/:connectionId`) | per-connection HMAC (`X-WC-Webhook-Signature`) over the raw body | No (provider-facing; see `docs/WOOCOMMERCE.md`). The merchant-facing management endpoints live under `/api/business/integrations/woocommerce` (dashboard session) and `/api/admin/integrations/woocommerce` (admin). Orders that arrive from WooCommerce are ordinary deliveries in `/v1` with an `external_reference` of `woocommerce:<store>:<order id>` and `metadata.adapter = "woocommerce"`. |
| Operations | `/health`, `/api/health`, `/metrics` | none / bearer `METRICS_TOKEN` | No |
| Spec | `/openapi/v1.json` | none | (this document) |

## Inconsistencies found in `/v1` while documenting it

| # | Finding | Status |
|---|---|---|
| 1 | Malformed-JSON (`invalid_json`) and oversized-body (`payload_too_large`) errors were produced by the body parser **before** the request-id middleware, so they had no `request_id` and no `X-Request-Id` header, contradicting "every response carries a request id". | **Fixed** (request-id middleware now runs first; covered by the contract test). These errors still precede authentication; that is now documented. |
| 2 | An unknown `status` filter value on `GET /v1/deliveries` is silently ignored (the filter is not applied) instead of a 400; `source` is validated but upper-case (`WEB`/`MOBILE`/`API`) while responses use lower-case. | Kept for backward compatibility; **documented** and covered by a test. |
| 3 | A wrong HTTP method on an existing path is 404 `unknown_endpoint`, not 405. | Kept; documented. |
| 4 | Unknown paths are authenticated first (401 without a key, 404 `unknown_endpoint` with one). | Kept; documented. |
| 5 | Default page sizes differ: deliveries 50, webhook events 25 (both capped at 100). | Documented. |
| 6 | `GET /v1/deliveries` lists the business's deliveries from **all** sources (API, web, mobile), not only API-created ones. | Documented. |
| 7 | `payment.reference` for wallet-paid deliveries is a wallet hold reference (`HOLD-<delivery id>`), not `null`; the first draft of the examples assumed `null`. | Corrected in the schema, examples and docs. |
| 8 | `account.verification_status` is informational and is not enforced anywhere. | Documented as such. |
| 9 | `transition_not_permitted` (403 on cancel) is defined in the error mapper but no test could make it occur for a business actor (the lifecycle allows or refuses a cancel for every business request); `idempotency_in_progress` / `idempotency_conflict` need truly concurrent identical requests. | Documented as possible codes; listed with reasons in the contract test. |
| 10 | Stored idempotency records are only removed when a request fails; there is no expiry job. | The API description promises nothing about key lifetime; a retention policy is a possible future change. |

Note on `/docs`: the API serves no documentation page. In a browser, unknown non-API paths such as `/docs` return the web application's own shell like any other client-side route; they never return API documentation.
