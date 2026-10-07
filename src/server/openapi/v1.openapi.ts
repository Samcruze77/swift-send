// OpenAPI 3.1 document for the public SwiftSend Merchant API (/v1) and its outbound webhooks.
//
// SINGLE SOURCE: this file + v1.responses.ts + the request schemas exported from modules/merchant (merchant.service.ts,
// v1.schemas.ts). Request bodies/queries are generated from the SAME zod schemas the route handlers parse with; response and
// webhook schemas are the strict zod schemas in v1.responses.ts that the contract tests check against real traffic.
// Generate the checked-in copy with `npm run openapi:generate`; `npm run openapi:check` (and the test suite) fail if it is stale.
//
// Scope: ONLY the integration contract. Customer, rider, business-dashboard, admin and provider-facing endpoints are deliberately
// not part of this document (see docs/OPENAPI.md for the surface map).
import { z } from 'zod';
import { allowedNextStatuses, DELIVERY_STATUSES } from '../domain/delivery/deliveryStateMachine';
import { merchantDeliverySchema, merchantQuoteSchema } from '../modules/merchant/merchant.service';
import { v1CancelBody, v1ListDeliveriesQuery, v1ReplayBody, v1WebhookEndpointCreate, v1WebhookEndpointPatch, v1WebhookEventsQuery } from '../modules/merchant/v1.schemas';
import { API_SCOPES } from '../modules/merchant/apiKeys';
import { MERCHANT_EVENTS, API_VERSION } from '../modules/webhooks/outbound';
import * as R from './v1.responses';
import { EXAMPLES } from './v1.examples';

export const OPENAPI_VERSION = '3.1.0';
export const API_DOC_VERSION = '1.0.0';

type Json = Record<string, any>;

// ---------------------------------------------------------------------------------------------
// JSON Schema generation (zod -> JSON Schema 2020-12 == OpenAPI 3.1 schema objects)
// ---------------------------------------------------------------------------------------------
const ref = (id: string) => `#/components/schemas/${id}`;

function toSchemas(items: Array<[string, z.ZodType]>, io: 'input' | 'output'): Record<string, Json> {
  const reg = z.registry<{ id: string }>();
  for (const [id, schema] of items) reg.add(schema, { id });
  const out = z.toJSONSchema(reg, { target: 'draft-2020-12', io, unrepresentable: 'any', uri: (id: string) => ref(id) } as any) as { schemas: Record<string, Json> };
  // only JSON Schema keywords ($schema/$id) are stripped; a PROPERTY called "id" must survive
  const clean = (n: any): any => { if (Array.isArray(n)) return n.map(clean); if (n && typeof n === 'object') { const { $schema, $id, ...rest } = n; void $schema; void $id; return Object.fromEntries(Object.entries(rest).map(([k, v]) => [k, clean(v)])); } return n; };
  return Object.fromEntries(Object.entries(out.schemas).map(([k, v]) => [k, clean(v)]));
}

/** Query parameters from a zod object: names, requiredness and constraints come from the schema the handler parses with. */
function queryParams(schema: z.ZodObject<any>, overrides: Record<string, Json> = {}, descriptions: Record<string, string> = {}): Json[] {
  return Object.entries(schema.shape).map(([name, s]) => {
    const js = overrides[name] ?? (() => { const { $schema, ...rest } = z.toJSONSchema(s as z.ZodType, { target: 'draft-2020-12', io: 'input', unrepresentable: 'any' }) as Json; void $schema; return rest; })();
    const required = !(s as z.ZodType).safeParse(undefined).success;
    return { name, in: 'query', required, ...(descriptions[name] ? { description: descriptions[name] } : {}), schema: js };
  });
}

// ---------------------------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------------------------
interface ErrDoc { status: number; codes: string[]; description: string }

export const ERR = {
  auth: { status: 401, codes: ['invalid_api_key', 'api_key_revoked', 'api_key_expired'], description: 'Missing, malformed, unknown, revoked or expired API key. Unknown and wrong keys are indistinguishable.' },
  scope: { status: 403, codes: ['insufficient_scope', 'account_inactive'], description: 'The key lacks the scope this endpoint needs, or the business account is not active.' },
  validation: { status: 400, codes: ['invalid_request', 'invalid_json'], description: 'The body or query failed validation (details maps each field to a message), or the body is not valid JSON.' },
  tooLarge: { status: 413, codes: ['payload_too_large'], description: 'The JSON body exceeds 100 KB.' },
  notFound: { status: 404, codes: ['not_found'], description: 'No such object for this business. Objects of other businesses are reported exactly like missing ones.' },
  rate: { status: 429, codes: ['rate_limited'], description: 'Rate limit exceeded; wait for the number of seconds in Retry-After.' },
  server: { status: 500, codes: ['internal_error'], description: 'Unexpected server error. Retry with the same Idempotency-Key where applicable and quote request_id to support.' },
} satisfies Record<string, ErrDoc>;

const errorResponse = (e: ErrDoc) => ({
  description: `${e.description}${e.codes.length ? ` Codes: ${e.codes.map((c) => `\`${c}\``).join(', ')}.` : ''}`,
  headers: { 'X-Request-Id': { $ref: '#/components/headers/XRequestId' }, ...(e.status === 429 ? { 'Retry-After': { $ref: '#/components/headers/RetryAfter' } } : {}) },
  content: { 'application/json': { schema: { $ref: ref('Error') }, example: EXAMPLES.error(e.status, e.codes[0]) } },
  'x-codes': e.codes,
});

// ---------------------------------------------------------------------------------------------
// Operations
// ---------------------------------------------------------------------------------------------
export interface OperationDef {
  method: 'get' | 'post' | 'patch' | 'delete';
  path: string; // OpenAPI style: /v1/deliveries/{id}
  operationId: string;
  tag: string;
  summary: string;
  description: string;
  scope: (typeof API_SCOPES)[number];
  params?: Json[];
  body?: { schemaId: string; example: unknown };
  idempotency?: 'required';
  responses: Array<{ status: number; schemaId?: string; description: string; example?: unknown; headers?: string[] }>;
  errors: ErrDoc[];
}

const idParam = (what: string): Json => ({ name: 'id', in: 'path', required: true, description: `${what} id (UUID). For deliveries the tracking number is also accepted.`, schema: { type: 'string' } });
const idOnly = (what: string): Json => ({ name: 'id', in: 'path', required: true, description: `${what} id`, schema: { type: 'string' } });

const deliveryParam = idParam('Delivery');

const quoteErrors: ErrDoc[] = [ERR.auth, ERR.scope, ERR.validation, ERR.tooLarge, ERR.rate, ERR.server];

export const OPERATIONS: OperationDef[] = [
  {
    method: 'get', path: '/v1/account', operationId: 'getAccount', tag: 'Account', scope: 'account:read', summary: 'Retrieve the business account behind the API key',
    description: 'Returns the business, its wallet balance (spendable and held in escrow for active deliveries) and the scopes of the key used. Useful as a connectivity and credentials check.',
    responses: [{ status: 200, schemaId: 'Account', description: 'The account.', example: EXAMPLES.account }], errors: [ERR.auth, ERR.scope, ERR.rate, ERR.server],
  },
  {
    method: 'post', path: '/v1/quotes', operationId: 'createQuote', tag: 'Quotes', scope: 'quotes:write', summary: 'Price a trip and lock the price for 15 minutes',
    description: 'Computes the fare for a pickup/dropoff pair, weight and service level and returns a quote id. Pass the id as `quote_id` to **Create a delivery** within 15 minutes to be charged exactly this price. A quote is single-use and only valid for the same trip zones, weight and express flag.',
    body: { schemaId: 'CreateQuoteRequest', example: EXAMPLES.quoteRequest },
    responses: [{ status: 201, schemaId: 'Quote', description: 'The quote.', example: EXAMPLES.quote }], errors: quoteErrors,
  },
  {
    method: 'post', path: '/v1/deliveries', operationId: 'createDelivery', tag: 'Deliveries', scope: 'deliveries:write', idempotency: 'required',
    summary: 'Create a delivery',
    description: [
      'Creates a delivery for the business behind the API key, charges the fare to the **business wallet** (held in escrow until the delivery completes) and starts looking for a rider.',
      '',
      '**Idempotency-Key is required.** Retrying the same request with the same key returns the original response (header `Idempotent-Replayed: true`) and never creates or charges twice. The same key with a different body is rejected (422). Only successful responses are stored, so after fixing a rejected request you may reuse the key.',
      '',
      'If `external_reference` is given it must be unique per business (409 `duplicate_external_reference` otherwise, with the existing delivery id in `details.deliveryId`).',
      '',
      '**Payment:** API deliveries are paid from the wallet only. If the wallet cannot cover the fare the request fails and nothing is created. There is no card checkout in this API, so there are no payment redirects to handle; see "Payments" in the API description for how funding and refunds work.',
    ].join('\n'),
    body: { schemaId: 'CreateDeliveryRequest', example: EXAMPLES.deliveryRequest },
    responses: [{ status: 201, schemaId: 'Delivery', description: 'The created delivery (includes `handover_code`).', example: EXAMPLES.delivery, headers: ['IdempotentReplayed'] }],
    errors: [ERR.auth, ERR.scope, ERR.validation, ERR.tooLarge, ERR.rate, ERR.server,
      { status: 400, codes: ['idempotency_key_required', 'invalid_idempotency_key'], description: 'Idempotency-Key missing, or not 8-128 characters.' },
      { status: 402, codes: ['insufficient_funds'], description: 'The business wallet balance is too low (or the wallet is not active).' },
      { status: 404, codes: ['quote_not_found', 'branch_not_found'], description: 'The quote_id or branch_id does not exist for this business.' },
      { status: 409, codes: ['quote_already_used', 'quote_mismatch', 'duplicate_external_reference', 'idempotency_in_progress', 'idempotency_conflict'], description: 'The quote was already used or was issued for a different trip/weight/service level, the external reference is taken, or a request with this Idempotency-Key is still in progress (retry shortly).' },
      { status: 410, codes: ['quote_expired'], description: 'The quote has expired (quotes live 15 minutes).' },
      { status: 422, codes: ['idempotency_key_reused'], description: 'This Idempotency-Key was already used with a different request.' }],
  },
  {
    method: 'get', path: '/v1/deliveries', operationId: 'listDeliveries', tag: 'Deliveries', scope: 'deliveries:read', summary: 'List deliveries',
    description: 'Lists the business\'s deliveries (all sources: API, web and mobile), newest first, using **cursor pagination**: pass the previous response\'s `next_cursor` as `cursor` while `has_more` is true. The cursor is opaque. Default and maximum page sizes are 50 and 100. There is no total count and no custom sort order (always newest first). `handover_code` is not included in lists.',
    params: [], // filled below from the zod query schema
    responses: [{ status: 200, schemaId: 'DeliveryList', description: 'A page of deliveries.', example: EXAMPLES.deliveryList }], errors: [ERR.auth, ERR.scope, ERR.validation, ERR.rate, ERR.server],
  },
  {
    method: 'get', path: '/v1/deliveries/{id}', operationId: 'getDelivery', tag: 'Deliveries', scope: 'deliveries:read', summary: 'Retrieve a delivery',
    description: 'Returns one delivery. While it is not finished the response includes `handover_code`, the 4-digit code your recipient must give the rider.',
    params: [deliveryParam], responses: [{ status: 200, schemaId: 'Delivery', description: 'The delivery.', example: EXAMPLES.delivery }], errors: [ERR.auth, ERR.scope, ERR.notFound, ERR.rate, ERR.server],
  },
  {
    method: 'get', path: '/v1/deliveries/{id}/status', operationId: 'getDeliveryStatus', tag: 'Deliveries', scope: 'deliveries:read', summary: 'Retrieve a delivery\'s status and history',
    description: 'Lightweight status view with the full status history. Prefer webhooks over polling this endpoint.',
    params: [deliveryParam], responses: [{ status: 200, schemaId: 'DeliveryStatusObject', description: 'The status and its history.', example: EXAMPLES.status }], errors: [ERR.auth, ERR.scope, ERR.notFound, ERR.rate, ERR.server],
  },
  {
    method: 'get', path: '/v1/deliveries/{id}/tracking', operationId: 'getDeliveryTracking', tag: 'Deliveries', scope: 'deliveries:read', summary: 'Retrieve live tracking',
    description: 'ETA, rider details and the rider\'s latest position. `location` is non-null only while the delivery is live (rider accepted until arrived at drop-off). For a customer-facing page use the `tracking_url` of the delivery instead.',
    params: [deliveryParam], responses: [{ status: 200, schemaId: 'Tracking', description: 'Tracking information.', example: EXAMPLES.tracking }], errors: [ERR.auth, ERR.scope, ERR.notFound, ERR.rate, ERR.server],
  },
  {
    method: 'post', path: '/v1/deliveries/{id}/cancel', operationId: 'cancelDelivery', tag: 'Deliveries', scope: 'deliveries:write', summary: 'Cancel a delivery',
    description: [
      'Asks the delivery engine to cancel. **Cancelling is the only status change a client can request**; every other status is set by the platform (payment, dispatch, rider actions). The engine enforces the lifecycle: cancellation is accepted only from the states listed under "Delivery lifecycle" in the API description; anything else is rejected with 409 `invalid_state_transition`.',
      '',
      'A cancellation before pickup refunds the escrowed fare to the business wallet (`payment.status` becomes `refunded_to_merchant`).',
    ].join('\n'),
    params: [deliveryParam], body: { schemaId: 'CancelDeliveryRequest', example: { reason: 'Customer changed their mind' } },
    responses: [{ status: 200, schemaId: 'Delivery', description: 'The delivery after cancellation.', example: EXAMPLES.deliveryCancelled }],
    errors: [ERR.auth, ERR.scope, ERR.validation, ERR.notFound, ERR.rate, ERR.server, { status: 409, codes: ['invalid_state_transition'], description: 'The delivery is not in a state from which it can be cancelled (details.from / details.to).' },
      { status: 403, codes: ['insufficient_scope', 'account_inactive', 'transition_not_permitted'], description: 'Missing scope, inactive account, or the lifecycle does not allow your role to make this change.' }],
  },
  {
    method: 'get', path: '/v1/webhook-endpoints', operationId: 'listWebhookEndpoints', tag: 'Webhooks', scope: 'webhooks:manage', summary: 'List webhook endpoints',
    description: 'Your registered endpoints and the event types you can subscribe to.',
    responses: [{ status: 200, schemaId: 'WebhookEndpointList', description: 'Endpoints.', example: EXAMPLES.endpointList }], errors: [ERR.auth, ERR.scope, ERR.rate, ERR.server],
  },
  {
    method: 'post', path: '/v1/webhook-endpoints', operationId: 'createWebhookEndpoint', tag: 'Webhooks', scope: 'webhooks:manage', summary: 'Register a webhook endpoint',
    description: 'Registers an HTTPS URL. The URL must be public (private/loopback/link-local addresses are refused) and must not contain credentials. At most 10 endpoints per business. The response contains the **signing secret, shown only once**. An endpoint only receives events created after it was registered.',
    body: { schemaId: 'CreateWebhookEndpointRequest', example: EXAMPLES.endpointRequest },
    responses: [{ status: 201, schemaId: 'WebhookEndpointCreated', description: 'The endpoint and its secret.', example: EXAMPLES.endpointCreated }],
    errors: [ERR.auth, ERR.scope, ERR.validation, ERR.tooLarge, ERR.rate, ERR.server,
      { status: 400, codes: ['invalid_webhook_url', 'invalid_events', 'invalid_request'], description: 'The URL is not a public https URL, or an unknown event type was requested.' },
      { status: 409, codes: ['endpoint_limit'], description: 'The business already has 10 endpoints.' }],
  },
  {
    method: 'patch', path: '/v1/webhook-endpoints/{id}', operationId: 'updateWebhookEndpoint', tag: 'Webhooks', scope: 'webhooks:manage', summary: 'Update a webhook endpoint',
    description: 'Change the URL, subscribed events or description, or enable/disable the endpoint (`active`). Re-enabling resets the failure counter. Endpoints that fail 25 times in a row are disabled automatically (`disabled_reason`).',
    params: [idOnly('Webhook endpoint')], body: { schemaId: 'UpdateWebhookEndpointRequest', example: { active: false } },
    responses: [{ status: 200, schemaId: 'WebhookEndpoint', description: 'The updated endpoint.', example: EXAMPLES.endpoint }],
    errors: [ERR.auth, ERR.scope, ERR.validation, ERR.tooLarge, ERR.notFound, ERR.rate, ERR.server, { status: 400, codes: ['invalid_webhook_url', 'invalid_events', 'invalid_request'], description: 'Invalid URL or event type.' }],
  },
  {
    method: 'delete', path: '/v1/webhook-endpoints/{id}', operationId: 'deleteWebhookEndpoint', tag: 'Webhooks', scope: 'webhooks:manage', summary: 'Delete a webhook endpoint',
    description: 'Deletes the endpoint and its delivery history.', params: [idOnly('Webhook endpoint')],
    responses: [{ status: 204, description: 'Deleted. No body.' }], errors: [ERR.auth, ERR.scope, ERR.notFound, ERR.rate, ERR.server],
  },
  {
    method: 'post', path: '/v1/webhook-endpoints/{id}/rotate-secret', operationId: 'rotateWebhookSecret', tag: 'Webhooks', scope: 'webhooks:manage', summary: 'Rotate the signing secret',
    description: 'Generates a new signing secret, returned once. The old secret stops being used for new deliveries immediately.', params: [idOnly('Webhook endpoint')],
    responses: [{ status: 200, schemaId: 'RotatedSecret', description: 'The new secret.', example: { secret: 'whsec_<48 hex characters>' } }], errors: [ERR.auth, ERR.scope, ERR.notFound, ERR.rate, ERR.server],
  },
  {
    method: 'post', path: '/v1/webhook-endpoints/{id}/test', operationId: 'sendTestWebhook', tag: 'Webhooks', scope: 'webhooks:manage', summary: 'Send a test event',
    description: 'Queues a synthetic `webhook.test` event to this endpoint so you can check URL reachability and your signature verification.', params: [idOnly('Webhook endpoint')],
    responses: [{ status: 202, schemaId: 'TestEventQueued', description: 'The event was queued for delivery.', example: { event_id: 'evt_0123456789abcdef01234567' } }], errors: [ERR.auth, ERR.scope, ERR.notFound, ERR.rate, ERR.server],
  },
  {
    method: 'get', path: '/v1/webhook-events', operationId: 'listWebhookEvents', tag: 'Webhooks', scope: 'webhooks:manage', summary: 'List webhook events and delivery attempts',
    description: 'Event history for your business, newest first, with per-endpoint delivery status and every attempt. Cursor pagination as for deliveries (default page size 25, maximum 100).',
    params: [], responses: [{ status: 200, schemaId: 'WebhookEventList', description: 'A page of events.', example: EXAMPLES.eventList }], errors: [ERR.auth, ERR.scope, ERR.validation, ERR.rate, ERR.server],
  },
  {
    method: 'post', path: '/v1/webhook-events/{id}/replay', operationId: 'replayWebhookEvent', tag: 'Webhooks', scope: 'webhooks:manage', summary: 'Replay an event',
    description: 'Re-queues the event to all of its active endpoints (or one, with `endpoint_id`) with a fresh retry budget. The event id and payload are unchanged, so de-duplicate on the event id.',
    params: [idOnly('Event')], body: { schemaId: 'ReplayWebhookEventRequest', example: {} },
    responses: [{ status: 202, schemaId: 'ReplayQueued', description: 'Re-queued.', example: { queued: 1 } }], errors: [ERR.auth, ERR.scope, ERR.validation, ERR.notFound, ERR.rate, ERR.server],
  },
];

// ---------------------------------------------------------------------------------------------
// Narrative (API description). Everything stated here is checked by tests against the implementation.
// ---------------------------------------------------------------------------------------------
function lifecycleTable(): string {
  const rows = DELIVERY_STATUSES.map((s) => {
    const next = allowedNextStatuses(s).map((x) => `\`${x.toLowerCase()}\``).join(', ') || '(final)';
    const cancel = allowedNextStatuses(s, 'BUSINESS').includes('CANCELLED') ? 'yes' : 'no';
    return `| \`${s.toLowerCase()}\` | ${next} | ${cancel} |`;
  });
  return ['| Status | Can move to (by the platform, any actor) | You can cancel |', '|---|---|---|', ...rows].join('\n');
}

export const DESCRIPTION = `
The SwiftSend Merchant API lets a business create and track same-day deliveries in Lagos and receive signed webhooks as they progress.
This document describes the **integration API under \`/v1\`** and its **outbound webhooks** only. Customer apps, rider apps, the business
dashboard, the admin portal and payment-provider callbacks use different, non-public interfaces and are not covered.

## Authentication
Every \`/v1\` request needs an **API key** in the \`Authorization\` header:

\`\`\`
Authorization: Bearer ssk_<prefix>_<secret>
\`\`\`

* Keys are created and revoked by the business owner in the dashboard (Developers). The full key is shown **once**; SwiftSend stores only a hash. Treat it like a password: keep it on your server, never in a browser or mobile app, never in a URL.
* A key belongs to exactly one business. The business is **never** taken from the request: you can only see and change your own data, and objects of other businesses look like they do not exist (404).
* Keys carry **scopes**. An endpoint that needs a scope the key lacks returns 403 \`insufficient_scope\`. Scopes: ${API_SCOPES.map((s) => `\`${s}\``).join(', ')}.
* Only the \`Authorization: Bearer\` header is accepted (not query strings, cookies or other headers). Dashboard/session tokens do not work here and API keys do not work on any other SwiftSend API.
* Unknown paths are also authenticated first, so an unauthenticated request to any \`/v1\` path returns 401.

## Requests, responses and request ids
JSON in, JSON out (\`Content-Type: application/json\`, bodies up to 100 KB, snake_case fields, ISO 8601 UTC timestamps, amounts in NGN as decimal numbers). Every response carries \`X-Request-Id\`; error bodies repeat it as \`error.request_id\`. Responses are never cacheable (\`Cache-Control: no-store\`). Unsupported methods on a known path are reported like unknown paths (404 \`unknown_endpoint\`), not 405.

## Rate limits
Each key may make ${'`MERCHANT_API_RATE_LIMIT`'} requests per minute (default 120) in fixed one-minute windows, reported in \`X-RateLimit-Limit\`, \`X-RateLimit-Remaining\` and \`X-RateLimit-Reset\` (Unix seconds) on every authenticated response. A separate per-IP limit protects against key guessing. When exceeded you get 429 \`rate_limited\` with \`Retry-After\` (seconds).

## Errors
All errors use one format, whatever the cause:

\`\`\`json
{ "error": { "type": "invalid_request_error", "code": "invalid_request", "message": "The request body or query is invalid.", "request_id": "req_0123456789abcdef0123", "details": { "dropoff.contact_phone": "..." } } }
\`\`\`

Malformed JSON (400 \`invalid_json\`) and bodies over 100 KB (413 \`payload_too_large\`) are rejected **before authentication**, so you can receive them without a valid key; they still carry a request id.

\`type\` is a coarse category (by HTTP status), \`code\` is stable and machine-readable (lower-case snake_case; branch on it), \`message\` is for humans and may change. \`details\` appears for some errors. Each operation lists the codes it can return.

## Idempotency
\`POST /v1/deliveries\` **requires** an \`Idempotency-Key\` header (8-128 characters; a UUID is ideal). Use one key per logical order and reuse it when retrying after a timeout or network error. Keys are scoped to your business. A replay returns the original status and body with \`Idempotent-Replayed: true\`; reuse with a different body returns 422 \`idempotency_key_reused\`; a request still in progress returns 409 \`idempotency_in_progress\`. Failed requests are not stored, so you can correct and retry with the same key. Other endpoints do not take idempotency keys: \`cancel\` and webhook management are naturally safe to repeat or return a clear 409/404.

## Pagination
List endpoints return \`{ "object": "list", "data": [...], "has_more": bool, "next_cursor": string|null }\`. Request the next page with \`cursor=<next_cursor>\` (opaque) and the same filters. Results are newest first. \`limit\` defaults to 50 (deliveries) or 25 (webhook events) and is capped at 100. Filters on deliveries: \`status\` (comma-separated), \`external_reference\`, \`q\`, \`from\`, \`to\`, \`source\`.

## Payments
* **Deliveries created through this API are paid from the business wallet.** The fare is moved into escrow when the delivery is created; if the balance is too low the call fails with 402 \`insufficient_funds\` and nothing is created. This API has no card-checkout flow and returns no payment redirect.
* **Funding the wallet** happens in the SwiftSend dashboard through the payment provider. Money is credited **only** when the server has confirmed it with the provider (server-to-server verification or a provider webhook whose signature checks out). A browser redirect or any client-side message is **never** treated as proof of payment. Provider payment references are generated by SwiftSend and are unique; settling the same reference twice (a repeated webhook, a repeated verification) credits once.
* **Refunds follow platform rules.** Cancelling before pickup, or a failure before pickup, releases the escrow back to the wallet (\`payment.status\`: \`refunded_to_merchant\`). Once a parcel has been picked up the fare stays in escrow: it is paid to the rider on delivery, or held until the parcel is returned. \`payment.status\` values: ${Object.values(R.PaymentStatusEnum.enum).map((s) => `\`${s}\``).join(', ')}.
* The pricing breakdown on each delivery is final: it is the quote you accepted or the price computed at creation.

## Delivery lifecycle
A delivery moves through a fixed state machine that **only the platform advances**: payment, dispatch and rider actions set the status. Clients cannot set statuses; the single client-requested change is **cancel**, which is accepted only from the states marked below and is otherwise rejected (409 \`invalid_state_transition\`). Transitions are validated server-side for every actor.

${lifecycleTable()}

Typical path: \`draft\` → \`quoted\` → \`confirmed\` → \`payment_pending\` → \`paid\` → \`searching_for_rider\` → \`rider_assigned\` → \`rider_accepted\` → \`arrived_at_pickup\` → \`picked_up\` → \`in_transit\` → \`arrived_at_destination\` → \`delivered\`. A rider that goes away before pickup sends the delivery back to \`searching_for_rider\`. Completion requires the recipient's handover code, so \`delivered\` cannot be forced by any API client.

## Webhooks
Register an HTTPS endpoint (see *Webhooks* operations) and receive an event for each lifecycle change. Event types: ${MERCHANT_EVENTS.map((e) => `\`${e}\``).join(', ')}.

**Delivery.** SwiftSend POSTs the JSON event (see the \`delivery.event\` webhook below) with headers \`Content-Type: application/json\`, \`User-Agent: SwiftSend-Webhooks/1.0\`, \`X-SwiftSend-Signature\`, \`X-SwiftSend-Event\`, \`X-SwiftSend-Event-Id\` and \`X-SwiftSend-Delivery-Attempt\`. Respond with any **2xx** within 8 seconds. Anything else (non-2xx, timeout, connection error, or a redirect, which is never followed) counts as a failed attempt.
**Retries.** Failed attempts are retried after 10 s, 1 min, 5 min, 30 min, 2 h and 6 h; after the 7th failure the delivery is marked dead (visible in the event history; you can replay it). An endpoint that fails 25 times in a row is disabled automatically.
**At-least-once, in order per endpoint.** An event can arrive more than once; the event \`id\` is stable across retries and replays, so de-duplicate on it. Events of one endpoint are sent in order of creation. Respond 2xx quickly and process asynchronously.
**Signature.** \`X-SwiftSend-Signature: t=<unix seconds>,v1=<hex>\` where \`v1\` is the lower-case hex **HMAC-SHA256** of the string \`<t>.<raw request body>\` keyed with your endpoint's signing secret (\`whsec_...\`). Verify against the **raw bytes** you received (not re-serialized JSON), compare in constant time, and reject timestamps older than 5 minutes to block replays. Example (Node.js):

\`\`\`js
import crypto from 'node:crypto';
export function verify(secret, rawBody, header, toleranceSeconds = 300) {
  const parts = Object.fromEntries(header.split(',').map((p) => p.trim().split('=')));
  const t = Number(parts.t);
  if (!Number.isInteger(t) || !parts.v1 || Math.abs(Date.now() / 1000 - t) > toleranceSeconds) return false;
  const expected = crypto.createHmac('sha256', secret).update(\`\${t}.\${rawBody}\`).digest('hex');
  const a = Buffer.from(expected), b = Buffer.from(parts.v1);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
\`\`\`

Webhook payloads never contain \`handover_code\`. Use \`POST /v1/webhook-endpoints/{id}/test\` to try your receiver.

## Versioning
The path version (\`/v1\`) changes only for breaking changes. New optional fields and new event types may be added at any time: ignore fields you do not know. Webhook events carry \`api_version\` (currently \`${API_VERSION}\`).

## Conventions
Place names: \`zone\` accepts a Lagos zone name or id; if omitted the nearest zone to the coordinates is used. Phone numbers are free text up to 30 characters; use international format (+234...). Test data: use synthetic data only; the examples in this document are fictional.
`.trim();

// ---------------------------------------------------------------------------------------------
// Assembly
// ---------------------------------------------------------------------------------------------
const WEBHOOK_HEADERS: Json[] = [
  { name: 'X-SwiftSend-Signature', in: 'header', required: true, description: 'Signature: `t=<unix seconds>,v1=<hex hmac-sha256 of "<t>.<raw body>">`. See "Webhooks" in the API description.', schema: { type: 'string', examples: ['t=1767225600,v1=<64 hex characters>'] } },
  { name: 'X-SwiftSend-Event', in: 'header', required: true, description: 'The event type', schema: { type: 'string', enum: [...MERCHANT_EVENTS] } },
  { name: 'X-SwiftSend-Event-Id', in: 'header', required: true, description: 'Same as `id` in the body; stable across retries and replays', schema: { type: 'string' } },
  { name: 'X-SwiftSend-Delivery-Attempt', in: 'header', required: true, description: '1 for the first attempt, increasing with each retry', schema: { type: 'integer', minimum: 1 } },
];

export function buildV1OpenApi(): Json {
  const requestSchemas = toSchemas([
    ['CreateDeliveryRequest', merchantDeliverySchema], ['CreateQuoteRequest', merchantQuoteSchema], ['CancelDeliveryRequest', v1CancelBody],
    ['CreateWebhookEndpointRequest', v1WebhookEndpointCreate], ['UpdateWebhookEndpointRequest', v1WebhookEndpointPatch], ['ReplayWebhookEventRequest', v1ReplayBody],
  ], 'input');
  const responseSchemas = toSchemas([
    ['Delivery', R.Delivery], ['DeliveryList', R.DeliveryList], ['DeliveryStatusObject', R.DeliveryStatusObject], ['Tracking', R.Tracking], ['Quote', R.Quote],
    ['Account', R.Account], ['WebhookEndpoint', R.WebhookEndpoint], ['WebhookEndpointCreated', R.WebhookEndpointCreated], ['WebhookEndpointList', R.WebhookEndpointList],
    ['RotatedSecret', R.RotatedSecret], ['TestEventQueued', R.TestEventQueued], ['ReplayQueued', R.ReplayQueued], ['WebhookEvent', R.WebhookEvent],
    ['WebhookEventRecord', R.WebhookEventRecord], ['WebhookEventList', R.WebhookEventList], ['Error', R.ErrorBody],
  ], 'output');

  const paths: Record<string, Json> = {};
  for (const op of OPERATIONS) {
    let params = op.params ?? [];
    if (op.operationId === 'listDeliveries') {
      params = queryParams(v1ListDeliveriesQuery, {
        status: { type: 'string', examples: ['paid,searching_for_rider'] },
        from: { type: 'string', format: 'date-time' }, to: { type: 'string', format: 'date-time' },
      }, {
        status: 'Filter by status, comma-separated (case-insensitive). Values that are not statuses are ignored.',
        external_reference: 'Exact match on your own order reference', q: 'Substring match on tracking number or external reference',
        from: 'Only deliveries created at or after this time', to: 'Only deliveries created at or before this time',
        source: 'Where the delivery was created. Upper-case.', limit: 'Page size (1-100, default 50)', cursor: 'Opaque cursor from `next_cursor`',
      });
    }
    if (op.operationId === 'listWebhookEvents') {
      params = queryParams(v1WebhookEventsQuery, {}, { limit: 'Page size (1-100, default 25)', cursor: 'Opaque cursor from `next_cursor`', delivery_id: 'Only events about this delivery', type: 'Only this event type' });
    }
    if (op.idempotency) params = [...params, { name: 'Idempotency-Key', in: 'header', required: true, description: 'Unique key (8-128 characters) identifying this logical request. Retries with the same key and body return the original response.', schema: { type: 'string', minLength: 8, maxLength: 128 }, example: 'order-10042-attempt-1' }];

    const successHeaders = (names: string[] = []) => ({
      'X-Request-Id': { $ref: '#/components/headers/XRequestId' }, 'X-RateLimit-Limit': { $ref: '#/components/headers/RateLimitLimit' },
      'X-RateLimit-Remaining': { $ref: '#/components/headers/RateLimitRemaining' }, 'X-RateLimit-Reset': { $ref: '#/components/headers/RateLimitReset' },
      ...(names.includes('IdempotentReplayed') ? { 'Idempotent-Replayed': { $ref: '#/components/headers/IdempotentReplayed' } } : {}),
    });
    const responses: Record<string, Json> = {};
    for (const r of op.responses) {
      responses[String(r.status)] = {
        description: r.description, headers: successHeaders(r.headers),
        ...(r.schemaId ? { content: { 'application/json': { schema: { $ref: ref(r.schemaId) }, ...(r.example !== undefined ? { example: r.example } : {}) } } } : {}),
      };
    }
    const byStatus = new Map<number, ErrDoc[]>();
    for (const e of op.errors) byStatus.set(e.status, [...(byStatus.get(e.status) ?? []), e]);
    for (const [status, list] of [...byStatus.entries()].sort((a, b) => a[0] - b[0])) {
      const merged: ErrDoc = { status, codes: [...new Set(list.flatMap((e) => e.codes))], description: list.map((e) => e.description).join(' ') };
      responses[String(status)] = errorResponse(merged);
    }
    paths[op.path] = {
      ...(paths[op.path] ?? {}),
      [op.method]: {
        operationId: op.operationId, tags: [op.tag], summary: op.summary, description: op.description,
        security: [{ ApiKeyBearer: [op.scope] }], 'x-required-scope': op.scope, ...(op.idempotency ? { 'x-idempotency': 'required' } : {}),
        ...(params.length ? { parameters: params } : {}),
        ...(op.body ? { requestBody: { required: op.operationId !== 'cancelDelivery' && op.operationId !== 'replayWebhookEvent', content: { 'application/json': { schema: { $ref: ref(op.body.schemaId) }, example: op.body.example } } } } : {}),
        responses,
      },
    };
  }

  return {
    openapi: OPENAPI_VERSION,
    info: {
      title: 'SwiftSend Merchant API', version: API_DOC_VERSION, summary: 'Create and track deliveries in Lagos; receive signed webhooks.', description: DESCRIPTION,
      contact: { name: 'SwiftSend developer support' }, 'x-api-version': API_VERSION,
    },
    servers: [{ url: '{baseUrl}', description: 'Your SwiftSend API host (use the base URL shown in your dashboard)', variables: { baseUrl: { default: 'https://api.example.com', description: 'Replace with the production base URL provided to you' } } }],
    tags: [
      { name: 'Account', description: 'Business account behind the API key' }, { name: 'Quotes', description: 'Price locking' },
      { name: 'Deliveries', description: 'Create, list, track and cancel deliveries' }, { name: 'Webhooks', description: 'Manage webhook endpoints and inspect/replay events' },
    ],
    security: [{ ApiKeyBearer: [] }],
    paths,
    webhooks: {
      'delivery.event': {
        post: {
          operationId: 'receiveWebhookEvent', tags: ['Webhooks'], summary: 'Event delivered to your endpoint (you implement this)',
          description: 'SwiftSend sends this request to each active endpoint subscribed to the event type. **Always verify `X-SwiftSend-Signature` before trusting the body**, then respond with a 2xx. See "Webhooks" in the API description for retries, ordering and de-duplication.',
          security: [{ WebhookSignature: [] }], parameters: WEBHOOK_HEADERS,
          requestBody: { required: true, content: { 'application/json': { schema: { $ref: ref('WebhookEvent') }, examples: { delivery_in_transit: { summary: 'delivery.in_transit', value: EXAMPLES.webhookEvent }, test: { summary: 'webhook.test', value: EXAMPLES.webhookTest } } } } },
          responses: { '2XX': { description: 'Acknowledged. Any 2xx status marks the attempt successful; the body is ignored.' }, default: { description: 'Any other status, a timeout (8 s) or a redirect counts as a failed attempt and is retried.' } },
        },
      },
    },
    components: {
      securitySchemes: {
        ApiKeyBearer: { type: 'http', scheme: 'bearer', bearerFormat: 'ssk_<prefix>_<secret>', description: 'Merchant API key in the Authorization header. The scopes listed on each operation are required.' },
        WebhookSignature: { type: 'apiKey', in: 'header', name: 'X-SwiftSend-Signature', description: 'Authenticates SwiftSend to YOU on webhook deliveries: `t=<unix>,v1=<hex HMAC-SHA256("<t>.<raw body>", signing secret)>`.' },
      },
      headers: {
        XRequestId: { description: 'Unique id of this request (also `error.request_id` in error bodies)', schema: { type: 'string', examples: ['req_0123456789abcdef0123'] } },
        RateLimitLimit: { description: 'Requests allowed per minute for this key', schema: { type: 'integer' } },
        RateLimitRemaining: { description: 'Requests left in the current window', schema: { type: 'integer' } },
        RateLimitReset: { description: 'Unix time (seconds) when the window resets', schema: { type: 'integer' } },
        RetryAfter: { description: 'Seconds to wait before retrying', schema: { type: 'integer' } },
        IdempotentReplayed: { description: '`true` when this response is a replay of an earlier request with the same Idempotency-Key', schema: { type: 'string', enum: ['true'] } },
      },
      schemas: { ...requestSchemas, ...responseSchemas },
    },
  };
}

export const REQUEST_SCHEMA_IDS = ['CreateDeliveryRequest', 'CreateQuoteRequest', 'CancelDeliveryRequest', 'CreateWebhookEndpointRequest', 'UpdateWebhookEndpointRequest', 'ReplayWebhookEventRequest'] as const;
