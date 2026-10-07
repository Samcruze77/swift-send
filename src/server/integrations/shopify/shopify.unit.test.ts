// Shopify adapter: pure unit tests (no database, no network).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
process.env.DATABASE_URL = process.env.DATABASE_URL ?? 'postgresql://x:x@127.0.0.1:1/x';
import { isValidShopDomain, normalizeShop } from './shopDomain';
import { oauthHmac, oauthMessage, verifyOAuthHmac, verifyWebhookHmac, webhookHmac } from './hmac';
import { ShopifyAdapter, ShopifyMappingContext, STATUS_RANK, STATUS_TO_SHOPIFY, mapOrder, matchLagosZone, shopifyOrderSchema, externalReferenceFor, inLagos } from './shopify.adapter';
import { shopBaseUrl } from './config';
import { shopifyRequest, ShopifyApiError } from './shopifyClient';
import { adapters } from '../adapters/EcommerceAdapter';
import '../adapters/customStore.adapter'; // registers 'custom'
import { allowedNextStatuses, DELIVERY_STATUSES } from '../../domain/delivery/deliveryStateMachine';
// the sandbox signs with its OWN implementation of Shopify's documented schemes
// @ts-ignore (plain .mjs)
import { createShopifySandbox } from '../../../../scripts/shopify-sandbox.mjs';

const SECRET = 'shpss_unit_test_secret';

describe('shop domain validation (the SSRF guard for every Shopify call)', () => {
  it('accepts only canonical <name>.myshopify.com domains', () => {
    for (const ok of ['my-store.myshopify.com', 'a1.myshopify.com', 'x-y-z-1.myshopify.com']) assert.equal(isValidShopDomain(ok), true, ok);
    for (const bad of ['', 'myshopify.com', '.myshopify.com', 'evil.com', 'my-store.myshopify.com.evil.com', 'evil.com/my-store.myshopify.com', 'my-store.myshopify.com@evil.com', 'my store.myshopify.com', 'MY-STORE.myshopify.com', '-bad.myshopify.com', 'bad-.myshopify.com', 'localhost', '127.0.0.1', '169.254.169.254', 'my-store.myshopify.com:8080', `${'a'.repeat(70)}.myshopify.com`, 'a.b.myshopify.com', 'my-store.myshopify.com/', 'my-store.myshopify.com\n.evil.com', 'my-store.myshopify.co']) assert.equal(isValidShopDomain(bad), false, JSON.stringify(bad));
    assert.equal(isValidShopDomain(undefined), false); assert.equal(isValidShopDomain(123), false);
  });
  it('normalizes friendly input and refuses anything else', () => {
    assert.equal(normalizeShop('My-Store'), 'my-store.myshopify.com');
    assert.equal(normalizeShop(' https://my-store.myshopify.com/admin/orders?x=1 '), 'my-store.myshopify.com');
    for (const bad of ['evil.com', 'http://169.254.169.254/', 'my-store.evil.com', '../x', 'a b', null, 5, 'x'.repeat(300)]) assert.equal(normalizeShop(bad as any), null, String(bad));
  });
  it('the HTTP client refuses a non-Shopify host even if the data was corrupted, and never leaks the token', async () => {
    assert.throws(() => shopBaseUrl('evil.com'), /invalid shop domain/);
    await assert.rejects(() => shopifyRequest({ shopDomain: 'evil.com', accessTokenEnc: 'v1.a.b.c', apiVersion: '2026-07' }, 'GET', '/x.json'), /invalid shop domain/);
    await assert.rejects(() => shopifyRequest({ shopDomain: 'a.myshopify.com', accessTokenEnc: null, apiVersion: '2026-07' }, 'GET', '/x.json'), (e: any) => e instanceof ShopifyApiError && e.kind === 'auth');
  });
});

describe('HMAC verification (Shopify\'s two schemes)', () => {
  const sandbox = createShopifySandbox({ apiSecret: SECRET });
  it('webhook: base64 HMAC-SHA256 of the raw body, checked against an independent signer', () => {
    const raw = Buffer.from(JSON.stringify({ id: 1, name: '#1001', note: 'ünïcode ✓' }));
    const good = sandbox.signWebhook(raw);
    assert.equal(good, crypto.createHmac('sha256', SECRET).update(raw).digest('base64'));
    assert.equal(webhookHmac(SECRET, raw), good);
    assert.equal(verifyWebhookHmac(SECRET, raw, good), true);
    // any change to body, secret or signature fails; so do missing/odd inputs
    assert.equal(verifyWebhookHmac(SECRET, Buffer.from(raw.toString() + ' '), good), false, 'whitespace change');
    assert.equal(verifyWebhookHmac('other', raw, good), false);
    assert.equal(verifyWebhookHmac(SECRET, raw, good.slice(0, -2) + 'AA'), false);
    for (const h of [undefined, '', 'x', ['a', 'b'] as any, good.toLowerCase() === good ? good.toUpperCase() : good.toLowerCase()]) if (h !== good) assert.equal(verifyWebhookHmac(SECRET, raw, h as any), false, JSON.stringify(h));
    assert.equal(verifyWebhookHmac(undefined, raw, good), false); assert.equal(verifyWebhookHmac(SECRET, undefined, good), false);
    assert.equal(verifyWebhookHmac(SECRET, Buffer.alloc(0), webhookHmac(SECRET, Buffer.alloc(0))), true, 'an empty body signed correctly is still just a valid signature');
  });

  it('oauth query: hex HMAC over the sorted key=value pairs without hmac, checked against the independent signer', () => {
    const q: Record<string, string> = { shop: 'my-store.myshopify.com', code: 'abc123', state: 'nonce', timestamp: '1700000000', host: 'YWRtaW4' };
    const sig = sandbox.signQuery(q);
    assert.equal(oauthHmac(SECRET, q), sig);
    assert.equal(verifyOAuthHmac(SECRET, { ...q, hmac: sig }), true);
    assert.equal(verifyOAuthHmac(SECRET, { ...q, hmac: sig.toUpperCase() }), true, 'hex is case-insensitive');
    assert.equal(verifyOAuthHmac(SECRET, { ...q, hmac: sig, extra: 'x' }), false, 'an added parameter invalidates it');
    assert.equal(verifyOAuthHmac(SECRET, { ...q, shop: 'other.myshopify.com', hmac: sig }), false);
    assert.equal(verifyOAuthHmac(SECRET, { ...q, hmac: 'z'.repeat(64) }), false); assert.equal(verifyOAuthHmac(SECRET, { ...q }), false);
    assert.equal(verifyOAuthHmac(SECRET, { ...q, hmac: [sig, sig] as any }), false); assert.equal(verifyOAuthHmac(undefined, { ...q, hmac: sig }), false);
    assert.equal(oauthMessage({ b: '2', a: '1', hmac: 'x', signature: 'y' }), 'a=1&b=2', 'sorted, hmac/signature excluded');
    assert.equal(oauthMessage({ 'a&b': 'c%d&e' }), 'a%26b=c%25d%26e', 'special characters are encoded as Shopify documents');
  });
});

const ctx = (over: Partial<ShopifyMappingContext> = {}): ShopifyMappingContext => ({
  shopDomain: 'my-store.myshopify.com', mode: 'SWIFTSEND_SHIPPING_ONLY', shippingMatch: 'swiftsend',
  pickup: { address: '12 Example Street, Lekki Phase 1', lat: 6.4474, lng: 3.4842, zone: 'Lekki Phase 1', contactName: 'Example Store', contactPhone: '+2348000000001' }, ...over,
});
const base = (over: Record<string, unknown> = {}) => shopifyOrderSchema.parse({
  id: 450789469, name: '#1001', financial_status: 'paid', fulfillment_status: null, cancelled_at: null, phone: '+2348012345678',
  customer: { first_name: 'Ada', last_name: 'Example', phone: null },
  shipping_address: { name: 'Ada Example', address1: '5 Sample Avenue', address2: 'Victoria Island', city: 'Lagos', province: 'Lagos', zip: '101241', country_code: 'NG', phone: null, latitude: null, longitude: null },
  shipping_lines: [{ code: 'SwiftSend Same-day', title: 'SwiftSend delivery', source: 'swiftsend' }],
  line_items: [{ title: 'Shirt', quantity: 2, grams: 300, requires_shipping: true }, { title: 'Hat', quantity: 1, grams: 0, requires_shipping: true }], ...over,
});

describe('order -> delivery mapping (pure)', () => {
  it('maps a paid SwiftSend order into the provider-neutral delivery request', () => {
    const r = mapOrder(base(), ctx()); assert.equal(r.kind, 'create'); if (r.kind !== 'create') return;
    const i = r.input;
    assert.equal(i.externalReference, 'shopify:my-store.myshopify.com:450789469');
    assert.equal(externalReferenceFor('a.myshopify.com', '1'), 'shopify:a.myshopify.com:1');
    assert.deepEqual({ lat: i.dropoff.lat, lng: i.dropoff.lng, zone: i.dropoff.zone }, { lat: 6.4281, lng: 3.4219, zone: 'Victoria Island (VI)' }, 'zone centre when Shopify has no coordinates');
    assert.equal(i.dropoff.contactName, 'Ada Example'); assert.equal(i.dropoff.contactPhone, '+2348012345678', 'falls back to the order phone');
    assert.equal(i.package.weightKg, 1.1, '2 x 300 g + 1 item with unknown weight counted as 500 g'); assert.match(i.package.description, /2x Shirt, 1x Hat/);
    assert.deepEqual(i.pickup, { address: '12 Example Street, Lekki Phase 1', lat: 6.4474, lng: 3.4842, zone: 'Lekki Phase 1', contactName: 'Example Store', contactPhone: '+2348000000001' });
    assert.deepEqual(i.metadata, { adapter: 'shopify', shop: 'my-store.myshopify.com', order_id: '450789469', order_name: '#1001' });
    assert.equal(i.express, false);
  });
  it('uses Shopify coordinates when they are inside Lagos, ignores impossible ones, and flags test orders / express shipping', () => {
    const o = base({ test: true, shipping_address: { ...base().shipping_address, latitude: 6.5, longitude: 3.35 }, shipping_lines: [{ code: 'swiftsend-express', title: 'SwiftSend Express', source: 'x' }] });
    const r = mapOrder(o, ctx()); assert.equal(r.kind, 'create'); if (r.kind === 'create') { assert.equal(r.input.dropoff.lat, 6.5); assert.equal(r.input.express, true); assert.equal(r.input.metadata!.test_order, true); }
    const far = mapOrder(base({ shipping_address: { ...base().shipping_address, address2: '', city: 'Lagos', latitude: 51.5, longitude: -0.1 } }), ctx());
    assert.equal(far.kind, 'fail'); if (far.kind === 'fail') assert.equal(far.code, 'unmappable_address');
    assert.equal(inLagos(6.45, 3.4), true); assert.equal(inLagos(9.0, 7.4), false);
  });
  it('ignores what SwiftSend must not deliver, with a stable reason', () => {
    const cases: Array<[string, Record<string, unknown>, string]> = [
      ['pending payment', { financial_status: 'pending' }, 'not_paid'], ['authorized only', { financial_status: 'authorized' }, 'not_paid'], ['refunded', { financial_status: 'refunded' }, 'not_paid'],
      ['cancelled', { cancelled_at: '2026-10-01T10:00:00Z' }, 'cancelled'], ['fulfilled elsewhere', { fulfillment_status: 'fulfilled' }, 'already_fulfilled'],
      ['no shipping address', { shipping_address: null }, 'no_shipping_address'], ['blank address', { shipping_address: { ...base().shipping_address, address1: '  ' } }, 'no_shipping_address'],
      ['outside Nigeria', { shipping_address: { ...base().shipping_address, country_code: 'GH' } }, 'country_not_supported'],
      ['digital only', { line_items: [{ title: 'Ebook', quantity: 1, requires_shipping: false }] }, 'no_shippable_items'], ['no items', { line_items: [] }, 'no_shippable_items'],
      ['other carrier', { shipping_lines: [{ code: 'DHL', title: 'DHL Express', source: 'dhl' }] }, 'not_swiftsend_shipping'], ['no shipping line', { shipping_lines: [] }, 'not_swiftsend_shipping'],
    ];
    for (const [name, over, reason] of cases) { const r = mapOrder(base(over), ctx()); assert.deepEqual(r.kind === 'ignore' ? r.reason : r.kind, reason, name); }
    assert.equal(mapOrder(base({ shipping_lines: [{ code: 'DHL', title: 'DHL', source: 'dhl' }] }), ctx({ mode: 'ALL_PAID' })).kind, 'create', 'ALL_PAID takes any paid order with a shipping address');
    assert.equal(mapOrder(base({ shipping_lines: [{ code: 'x', title: 'Courier SWIFTSEND same day' }] }), ctx()).kind, 'create', 'matching is a case-insensitive substring');
  });
  it('flags orders a person must look at, never guessing', () => {
    const fail = (over: Record<string, unknown>, c = ctx()) => { const r = mapOrder(base(over), c); return r.kind === 'fail' ? r.code : r.kind; };
    assert.equal(fail({ phone: null, customer: { first_name: 'A', phone: null } }), 'missing_phone');
    assert.equal(fail({ phone: '12' }), 'missing_phone', 'too short to be a phone number');
    assert.equal(fail({ shipping_address: { ...base().shipping_address, address1: 'Somewhere', address2: null, city: 'Unknownville', province: null, zip: null } }), 'unmappable_address');
    assert.equal(fail({}, ctx({ pickup: { address: null, lat: null, lng: null, zone: null, contactName: null, contactPhone: null } })), 'pickup_not_configured');
    assert.equal(fail({}, ctx({ pickup: { ...ctx().pickup, lat: 40, lng: -74 } })), 'pickup_not_configured', 'a pickup outside Lagos is not accepted');
    assert.equal(fail({ line_items: [{ title: 'Anvil', quantity: 10, grams: 15000, requires_shipping: true }] }), 'invalid_weight');
  });
  it('zone matching is deterministic, prefers the most specific alias, and skips bridge zones', () => {
    assert.equal(matchLagosZone('12 Admiralty Way, Lekki Phase 1, Lagos')?.id, 'lekki_1');
    assert.equal(matchLagosZone('Plot 5, Ikeja GRA')?.name, 'Ikeja (GRA / Alausa / Allen)');
    assert.equal(matchLagosZone('Victoria Island')?.id, 'victoria_island'); assert.equal(matchLagosZone('Flat 3 VI, Lagos')?.id, 'victoria_island');
    assert.equal(matchLagosZone('Somewhere in Abuja'), null);
    assert.equal(matchLagosZone('Third Mainland Bridge'), null, 'bridges are not destinations');
  });
  it('the order schema tolerates Shopify extras and rejects malformed shapes', () => {
    assert.equal(shopifyOrderSchema.safeParse({ id: 1, unknown_field: { deep: true } }).success, true);
    assert.equal(shopifyOrderSchema.parse({ id: '123' }).id, '123');
    for (const bad of [{}, { id: -1 }, { id: 'abc' }, { id: 1, line_items: [{ quantity: 'two' }] }, { id: 1, shipping_address: 'a string' }, { id: 1, shipping_lines: 'x' }, null, [], 'x']) assert.equal(shopifyOrderSchema.safeParse(bad).success, false, JSON.stringify(bad));
  });
});

describe('status mapping SwiftSend -> Shopify', () => {
  it('pushes exactly the unambiguous states and nothing else', () => {
    assert.deepEqual(Object.keys(STATUS_TO_SHOPIFY).sort(), ['arrived_at_destination', 'delivered', 'failed', 'in_transit', 'picked_up']);
    assert.deepEqual(STATUS_TO_SHOPIFY.picked_up, { kind: 'fulfill' });
    assert.deepEqual(STATUS_TO_SHOPIFY.in_transit, { kind: 'event', status: 'in_transit' });
    assert.deepEqual(STATUS_TO_SHOPIFY.arrived_at_destination, { kind: 'event', status: 'out_for_delivery' });
    assert.deepEqual(STATUS_TO_SHOPIFY.delivered, { kind: 'event', status: 'delivered' });
    assert.deepEqual(STATUS_TO_SHOPIFY.failed, { kind: 'event', status: 'failure' });
    for (const s of ['draft', 'quoted', 'confirmed', 'payment_pending', 'paid', 'searching_for_rider', 'rider_assigned', 'rider_accepted', 'arrived_at_pickup', 'cancelled', 'return_required', 'returned', 'disputed']) assert.equal(STATUS_TO_SHOPIFY[s], undefined, `${s} must not be pushed`);
  });
  it('every mapped key is a real status and the progress ranks are monotonic along the real lifecycle', () => {
    for (const k of Object.keys(STATUS_TO_SHOPIFY)) assert.ok(DELIVERY_STATUSES.map((s) => s.toLowerCase()).includes(k as any), k);
    assert.ok(STATUS_RANK.picked_up < STATUS_RANK.in_transit && STATUS_RANK.in_transit < STATUS_RANK.arrived_at_destination && STATUS_RANK.arrived_at_destination < STATUS_RANK.delivered);
    assert.ok(allowedNextStatuses('PICKED_UP').includes('IN_TRANSIT'));
  });
  it('is registered as an adapter next to the custom one, and translates SwiftSend events without leaking internals', () => {
    assert.ok(adapters.get('shopify') instanceof ShopifyAdapter); assert.ok(adapters.get('custom'));
    const a = adapters.get('shopify')!;
    const ev = (status: string, ref = 'shopify:s.myshopify.com:1') => ({ id: 'evt_1', type: 'delivery.x', created: '', data: { status, previous_status: null, delivery: { external_reference: ref, tracking_number: 'SWF-1', tracking_url: 'https://app.example.com/track/AB12CD34', rider: { phone: '+2348000000009' } } } });
    assert.deepEqual(a.toProviderUpdate(ev('delivered')), { externalReference: 'shopify:s.myshopify.com:1', state: 'delivered', message: 'delivery.x', trackingNumber: 'SWF-1', trackingUrl: 'https://app.example.com/track/AB12CD34' });
    assert.equal(a.toProviderUpdate(ev('rider_assigned')), null); assert.equal(a.toProviderUpdate(ev('delivered', 'ORDER-9')), null, 'only Shopify-originated deliveries');
    assert.equal(JSON.stringify(a.toProviderUpdate(ev('in_transit'))).includes('2348000000009'), false, 'rider phone never leaves');
    assert.equal(a.verifyInbound({ headers: { 'x-shopify-hmac-sha256': webhookHmac(SECRET, Buffer.from('{}')) }, rawBody: Buffer.from('{}') }, { webhookSecret: SECRET }), true);
    assert.equal(a.verifyInbound({ headers: {}, rawBody: Buffer.from('{}') }, { webhookSecret: SECRET }), false);
  });
});
