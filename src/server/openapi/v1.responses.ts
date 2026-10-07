// Response and webhook schemas of the public /v1 API.
//
// The server builds these objects in publicDelivery.ts / merchant.service.ts / outbound.ts as plain objects (there is no schema
// object there to reuse), so they are described here ONCE, as strict zod schemas, and the contract tests (phase5.openapi.*.test.ts)
// parse every real response against them. `z.strictObject` means an undocumented extra field, or a missing documented one, fails
// the test: the documentation cannot silently drift from the implementation. Enumerations come from the authoritative sources
// (state machine, Prisma enums, MERCHANT_EVENTS, API scopes).
import { z } from 'zod';
import { DeliveryStatus as PrismaDeliveryStatus, PackageCategory, PaymentStatus, VerificationStatus } from '@prisma/client';
import { DELIVERY_STATUSES } from '../domain/delivery/deliveryStateMachine';
import { MERCHANT_EVENTS, API_VERSION } from '../modules/webhooks/outbound';
import { API_SCOPES } from '../modules/merchant/apiKeys';

const lower = <T extends string>(xs: readonly T[]) => xs.map((x) => x.toLowerCase()) as [Lowercase<T>, ...Lowercase<T>[]];
const iso = z.string().datetime({ offset: true }).describe('ISO 8601 timestamp (UTC)');
const nullableIso = iso.nullable();
const ngn = z.number().describe('Amount in Nigerian naira (NGN), a decimal number');

export const DeliveryStatusEnum = z.enum(lower(DELIVERY_STATUSES)).describe('Lifecycle status (lower-case). See the lifecycle section of the API description.');
export const PaymentStatusEnum = z.enum(lower(Object.values(PaymentStatus))).describe('Payment state of the delivery');
export const ScopeEnum = z.enum(API_SCOPES);
export const EventTypeEnum = z.enum(MERCHANT_EVENTS);

void PrismaDeliveryStatus; // (keeps the Prisma enum import honest: a test asserts the Prisma enum and the state machine list agree)

const contactPoint = (nullableContact: boolean) => z.strictObject({
  address: z.string(), lat: z.number(), lng: z.number(), zone: z.string().nullable(), landmark: z.string().nullable(),
  contact_name: nullableContact ? z.string().nullable() : z.string(), contact_phone: nullableContact ? z.string().nullable() : z.string(),
});

export const Pricing = z.strictObject({
  currency: z.literal('NGN'), total: ngn, base_fare: ngn, distance_fare: ngn, weight_surcharge: ngn, bridge_toll: ngn, express_surcharge: ngn,
  surge_multiplier: z.number(), distance_km: z.number(), estimated_minutes: z.number(),
});

export const Delivery = z.strictObject({
  id: z.string().uuid(), object: z.literal('delivery'), status: DeliveryStatusEnum,
  tracking_number: z.string().describe('Human-readable tracking number'),
  tracking_url: z.string().url().describe('Public recipient tracking page (no sign-in needed)'),
  external_reference: z.string().nullable().describe('Your own order reference, unique per business'),
  metadata: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
  source: z.enum(['web', 'mobile', 'api']),
  created_at: iso,
  pickup: contactPoint(true), dropoff: contactPoint(false),
  package: z.strictObject({ description: z.string(), weight_kg: z.number(), category: z.enum(lower(Object.values(PackageCategory))), fragile: z.boolean() }),
  express: z.boolean(), pricing: Pricing,
  payment: z.strictObject({
    method: z.string().describe('"wallet" for deliveries created through this API'),
    status: PaymentStatusEnum, reference: z.string().nullable().describe('For wallet payments, the wallet hold reference (HOLD-<delivery id>). Null while no payment has been taken.'),
  }),
  rider: z.strictObject({ name: z.string(), phone: z.string(), vehicle: z.string(), plate: z.string() }).nullable().describe('Present only while a rider is working the job'),
  handover_code: z.string().regex(/^\d{4}$/).optional().describe('4-digit code the recipient gives the rider. Returned by create and get-one for deliveries that are not finished; never in lists or webhooks.'),
  failure_reason: z.string().nullable(), cancellation_reason: z.string().nullable(),
  timestamps: z.strictObject({ assigned_at: nullableIso, picked_up_at: nullableIso, in_transit_at: nullableIso, arrived_at: nullableIso, delivered_at: nullableIso, cancelled_at: nullableIso }),
});

/** Delivery as embedded in webhook events: identical to Delivery but the handover code is never included. */
export const WebhookDelivery = Delivery;

export const DeliveryList = z.strictObject({ object: z.literal('list'), data: z.array(Delivery), has_more: z.boolean(), next_cursor: z.string().nullable() });

export const DeliveryStatusObject = z.strictObject({
  object: z.literal('delivery_status'), id: z.string().uuid(), status: DeliveryStatusEnum, payment_status: PaymentStatusEnum, updated_at: iso,
  history: z.array(z.strictObject({ status: DeliveryStatusEnum, label: z.string(), at: iso })),
});

export const Tracking = z.strictObject({
  object: z.literal('tracking'), delivery_id: z.string().uuid(), tracking_number: z.string(), status: DeliveryStatusEnum, live: z.boolean(),
  eta_minutes: z.number(),
  rider: z.strictObject({ name: z.string(), phone: z.string(), vehicle: z.string(), plate: z.string() }).nullable(),
  location: z.strictObject({ lat: z.number(), lng: z.number(), heading: z.number().nullable(), speed_kmh: z.number().nullable(), updated_at: z.string().nullable() }).nullable()
    .describe('Latest rider position, only while the delivery is live (rider accepted .. arrived)'),
  pickup: z.strictObject({ lat: z.number(), lng: z.number() }), dropoff: z.strictObject({ lat: z.number(), lng: z.number() }),
  history: z.array(z.strictObject({ status: DeliveryStatusEnum, label: z.string(), at: z.string() })),
});

export const Quote = z.strictObject({
  object: z.literal('quote'), id: z.string().uuid().describe('Pass as quote_id when creating the delivery'), expires_at: iso, currency: z.literal('NGN'), total: ngn,
  pickup_zone: z.string(), dropoff_zone: z.string(), distance_km: z.number(), estimated_minutes: z.number(),
  breakdown: z.strictObject({ base_fare: ngn, distance_fare: ngn, weight_surcharge: ngn, bridge_toll: ngn, express_surcharge: ngn, surge_multiplier: z.number() }),
});

export const Account = z.strictObject({
  object: z.literal('account'), id: z.string().uuid(), business_name: z.string(), email: z.string(),
  verification_status: z.enum(lower(Object.values(VerificationStatus))).describe('Informational label; it does not currently restrict API use'),
  wallet: z.strictObject({ currency: z.literal('NGN'), balance: ngn, held_in_escrow: ngn }),
  api_key: z.strictObject({ id: z.string().uuid(), scopes: z.array(ScopeEnum) }),
});

export const WebhookEndpoint = z.strictObject({
  id: z.string().uuid(), url: z.string().url(), description: z.string().nullable(),
  events: z.array(z.union([EventTypeEnum, z.literal('*')])).describe('Subscribed event types; ["*"] means all'),
  active: z.boolean(), disabled_reason: z.string().nullable(), consecutive_failures: z.number().int(), last_success_at: nullableIso, created_at: iso,
});
export const WebhookEndpointCreated = WebhookEndpoint.extend({ secret: z.string().startsWith('whsec_').describe('Signing secret. Shown ONCE, here; store it securely.') });
export const WebhookEndpointList = z.strictObject({ object: z.literal('list'), data: z.array(WebhookEndpoint), available_events: z.array(EventTypeEnum) });
export const RotatedSecret = z.strictObject({ secret: z.string().startsWith('whsec_') });
export const TestEventQueued = z.strictObject({ event_id: z.string().startsWith('evt_') });
export const ReplayQueued = z.strictObject({ queued: z.number().int().describe('Number of endpoint deliveries re-queued') });

/** The JSON body POSTed to your endpoint. */
export const WebhookEvent = z.strictObject({
  id: z.string().startsWith('evt_').describe('Stable event id: identical on every retry and replay. Use it to de-duplicate.'),
  object: z.literal('event'), api_version: z.literal(API_VERSION), created: iso, type: EventTypeEnum,
  data: z.union([
    z.strictObject({ delivery: WebhookDelivery, status: DeliveryStatusEnum, previous_status: DeliveryStatusEnum.nullable() }).describe('Delivery events'),
    z.strictObject({ message: z.string() }).describe('webhook.test events'),
  ]),
});

export const WebhookAttempt = z.strictObject({ attempt: z.number().int(), status_code: z.number().int().nullable(), duration_ms: z.number(), error: z.string().nullable(), at: iso });
export const WebhookEventRecord = z.strictObject({
  id: z.string().startsWith('evt_'), type: EventTypeEnum, delivery_id: z.string().uuid().nullable(), created_at: iso, payload: WebhookEvent,
  deliveries: z.array(z.strictObject({
    id: z.string().uuid(), endpoint_id: z.string().uuid(), status: z.enum(['pending', 'success', 'dead']), attempts: z.number().int(), last_status_code: z.number().int().nullable(),
    last_error: z.string().nullable(), delivered_at: nullableIso, attempt_log: z.array(WebhookAttempt),
  })),
});
export const WebhookEventList = z.strictObject({ object: z.literal('list'), data: z.array(WebhookEventRecord), has_more: z.boolean(), next_cursor: z.string().nullable() });

/** The ONE error format of /v1 (also used for 404 unknown endpoint, 429, malformed JSON, ...). */
export const ErrorBody = z.strictObject({
  error: z.strictObject({
    type: z.enum(['invalid_request_error', 'authentication_error', 'payment_error', 'permission_error', 'not_found_error', 'conflict_error', 'gone_error', 'idempotency_error', 'locked_error', 'rate_limit_error', 'api_error']),
    code: z.string().describe('Stable machine-readable code (lower-case snake_case)'),
    message: z.string().describe('Human-readable explanation; may change, do not parse'),
    request_id: z.string().describe('Quote this when contacting support. Also returned in the X-Request-Id header.'),
    details: z.unknown().optional().describe('Extra structured information for some errors (for example per-field validation messages)'),
  }),
});
