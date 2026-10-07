// Synthetic examples for the OpenAPI document. Fictional people, addresses, phone numbers and ids only: no real credentials, tokens,
// secrets or customer data. The tests parse every example against its schema, so an example cannot drift from the contract.
import { API_VERSION } from '../modules/webhooks/outbound';

const DELIVERY_ID = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const ENDPOINT_ID = '2b5f6c1e-3a4d-4e7a-9d10-5c8a1f0e9b21';
const QUOTE_ID = '9a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d';
const TS = '2026-10-07T09:30:00.000Z';

const pricing = { currency: 'NGN', total: 3450, base_fare: 1500, distance_fare: 1200, weight_surcharge: 0, bridge_toll: 750, express_surcharge: 0, surge_multiplier: 1, distance_km: 14.2, estimated_minutes: 42 };

const delivery = {
  id: DELIVERY_ID, object: 'delivery', status: 'in_transit', tracking_number: 'SWF-LOS-2026-12345', tracking_url: 'https://app.example.com/track/AB12CD34',
  external_reference: 'ORDER-10042', metadata: { channel: 'web', note: 'ring twice' }, source: 'api', created_at: TS,
  pickup: { address: '12 Example Street, Lekki Phase 1', lat: 6.4474, lng: 3.4842, zone: 'Lekki Phase 1', landmark: 'Blue gate', contact_name: 'Example Store', contact_phone: '+2348000000001' },
  dropoff: { address: '5 Sample Avenue, Victoria Island', lat: 6.4281, lng: 3.4219, zone: 'Victoria Island (VI)', landmark: null, contact_name: 'Ada Example', contact_phone: '+2348000000002' },
  package: { description: 'Two folded shirts', weight_kg: 1.5, category: 'fashion_apparel', fragile: false },
  express: false, pricing,
  payment: { method: 'wallet', status: 'held_in_escrow', reference: 'HOLD-7c9e6679-7425-40de-944b-e07fc1f90ae7' },
  rider: { name: 'Sample Rider', phone: '+2348000000003', vehicle: 'Sample 150', plate: 'ABC-123-XY' },
  handover_code: '0000', failure_reason: null, cancellation_reason: null,
  timestamps: { assigned_at: TS, picked_up_at: TS, in_transit_at: TS, arrived_at: null, delivered_at: null, cancelled_at: null },
};

const endpoint = {
  id: ENDPOINT_ID, url: 'https://hooks.example.com/swiftsend', description: 'Order system', events: ['delivery.picked_up', 'delivery.delivered'],
  active: true, disabled_reason: null, consecutive_failures: 0, last_success_at: TS, created_at: TS,
};

const { handover_code: _omit, ...deliveryNoCode } = delivery;
void _omit;

const webhookEvent = { id: 'evt_0123456789abcdef01234567', object: 'event', api_version: API_VERSION, created: TS, type: 'delivery.in_transit', data: { delivery: deliveryNoCode, status: 'in_transit', previous_status: 'picked_up' } };
const webhookTest = { id: 'evt_89abcdef0123456789abcdef', object: 'event', api_version: API_VERSION, created: TS, type: 'webhook.test', data: { message: 'This is a test event from SwiftSend.' } };

export const EXAMPLES = {
  account: { object: 'account', id: '5d3e7c0a-1b2c-4d5e-8f60-7a8b9c0d1e2f', business_name: 'Example Store Ltd', email: 'dev@example.com', verification_status: 'approved', wallet: { currency: 'NGN', balance: 25000, held_in_escrow: 3450 }, api_key: { id: '0f1e2d3c-4b5a-4968-8776-655443322110', scopes: ['deliveries:read', 'deliveries:write', 'quotes:write'] } },
  quoteRequest: { pickup: { lat: 6.4474, lng: 3.4842, zone: 'Lekki Phase 1' }, dropoff: { lat: 6.4281, lng: 3.4219, zone: 'Victoria Island (VI)' }, weight_kg: 1.5, express: false },
  quote: { object: 'quote', id: QUOTE_ID, expires_at: '2026-10-07T09:45:00.000Z', currency: 'NGN', total: 3450, pickup_zone: 'Lekki Phase 1', dropoff_zone: 'Victoria Island (VI)', distance_km: 14.2, estimated_minutes: 42, breakdown: { base_fare: 1500, distance_fare: 1200, weight_surcharge: 0, bridge_toll: 750, express_surcharge: 0, surge_multiplier: 1 } },
  deliveryRequest: {
    pickup: { address: '12 Example Street, Lekki Phase 1', lat: 6.4474, lng: 3.4842, zone: 'Lekki Phase 1', contact_name: 'Example Store', contact_phone: '+2348000000001' },
    dropoff: { address: '5 Sample Avenue, Victoria Island', lat: 6.4281, lng: 3.4219, contact_name: 'Ada Example', contact_phone: '+2348000000002' },
    package: { description: 'Two folded shirts', weight_kg: 1.5, category: 'fashion_apparel', fragile: false },
    express: false, quote_id: QUOTE_ID, external_reference: 'ORDER-10042', metadata: { channel: 'web' },
  },
  delivery,
  deliveryCancelled: { ...deliveryNoCode, status: 'cancelled', rider: null, payment: { method: 'wallet', status: 'refunded_to_merchant', reference: 'HOLD-7c9e6679-7425-40de-944b-e07fc1f90ae7' }, cancellation_reason: 'Customer changed their mind', timestamps: { ...delivery.timestamps, in_transit_at: null, picked_up_at: null, assigned_at: null, cancelled_at: TS } },
  deliveryList: { object: 'list', data: [deliveryNoCode], has_more: false, next_cursor: null },
  status: { object: 'delivery_status', id: DELIVERY_ID, status: 'in_transit', payment_status: 'held_in_escrow', updated_at: TS, history: [{ status: 'paid', label: 'Order placed & escrow secured', at: TS }, { status: 'in_transit', label: 'In transit to dropoff', at: TS }] },
  tracking: { object: 'tracking', delivery_id: DELIVERY_ID, tracking_number: 'SWF-LOS-2026-12345', status: 'in_transit', live: true, eta_minutes: 18, rider: delivery.rider, location: { lat: 6.44, lng: 3.43, heading: 90, speed_kmh: 24, updated_at: TS }, pickup: { lat: 6.4474, lng: 3.4842 }, dropoff: { lat: 6.4281, lng: 3.4219 }, history: [{ status: 'in_transit', label: 'In transit to dropoff', at: TS }] },
  endpointRequest: { url: 'https://hooks.example.com/swiftsend', events: ['delivery.picked_up', 'delivery.delivered'], description: 'Order system' },
  endpoint,
  endpointCreated: { ...endpoint, secret: 'whsec_<48 hex characters>' },
  endpointList: { object: 'list', data: [endpoint], available_events: ['delivery.created', 'delivery.paid', 'delivery.delivered', 'webhook.test'] },
  eventList: { object: 'list', data: [{ id: webhookEvent.id, type: 'delivery.in_transit', delivery_id: DELIVERY_ID, created_at: TS, payload: webhookEvent, deliveries: [{ id: '3c4d5e6f-7a8b-4c9d-8e0f-1a2b3c4d5e6f', endpoint_id: ENDPOINT_ID, status: 'success', attempts: 1, last_status_code: 200, last_error: null, delivered_at: TS, attempt_log: [{ attempt: 1, status_code: 200, duration_ms: 84, error: null, at: TS }] }] }], has_more: false, next_cursor: null },
  webhookEvent, webhookTest,
  error: (status: number, code: string) => ({ error: { type: ({ 400: 'invalid_request_error', 401: 'authentication_error', 402: 'payment_error', 403: 'permission_error', 404: 'not_found_error', 409: 'conflict_error', 410: 'gone_error', 413: 'invalid_request_error', 422: 'idempotency_error', 429: 'rate_limit_error' } as Record<number, string>)[status] ?? 'api_error', code, message: 'Human-readable explanation.', request_id: 'req_0123456789abcdef0123' } }),
};
