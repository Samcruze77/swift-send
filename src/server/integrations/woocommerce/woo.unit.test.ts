// WooCommerce adapter: pure unit tests (no database, no real network).
import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import dns from 'dns';
process.env.DATABASE_URL = process.env.DATABASE_URL ?? 'postgresql://x:x@127.0.0.1:1/x';
import { normalizeSiteUrl, siteKey } from './siteUrl';
import { verifyWooSignature, wooSignature, newWebhookSecret } from './hmac';
import { WooCommerceAdapter, WooMappingContext, STATUS_RANK, STATUS_TO_WOO, classifyStatus, externalReferenceFor, mapOrder, noteFor, wooOrderSchema } from './woo.adapter';
import { WooApiError, wooRequest } from './wooClient';
import { encryptSecret } from '../../config/secretBox';
import { adapters } from '../adapters/EcommerceAdapter';
import '../adapters/customStore.adapter';
import { allowedNextStatuses, DELIVERY_STATUSES } from '../../domain/delivery/deliveryStateMachine';
// the sandbox signs with its OWN implementation of WooCommerce's documented scheme
// @ts-ignore (plain .mjs)
import { createWooSandbox } from '../../../../scripts/woocommerce-sandbox.mjs';

const keep = process.env.ALLOW_PRIVATE_WEBHOOK_TARGETS;
afterEach(() => { if (keep === undefined) delete process.env.ALLOW_PRIVATE_WEBHOOK_TARGETS; else process.env.ALLOW_PRIVATE_WEBHOOK_TARGETS = keep; });

describe('store URL validation (the first SSRF layer: the address is merchant-chosen)', () => {
  it('accepts a public https host name and canonicalises it', () => {
    delete process.env.ALLOW_PRIVATE_WEBHOOK_TARGETS;
    assert.equal(normalizeSiteUrl('https://Shop.Example.com'), 'https://shop.example.com');
    assert.equal(normalizeSiteUrl('shop.example.com/'), 'https://shop.example.com');
    assert.equal(normalizeSiteUrl('https://shop.example.com:443/store/'), 'https://shop.example.com/store');
    assert.equal(normalizeSiteUrl('https://shop.example.com:8443'), 'https://shop.example.com:8443');
  });
  it('refuses http, IP literals, single labels, credentials, queries and odd paths in production mode', () => {
    delete process.env.ALLOW_PRIVATE_WEBHOOK_TARGETS;
    for (const bad of ['http://shop.example.com', 'https://127.0.0.1', 'https://169.254.169.254/latest/meta-data', 'https://10.0.0.5', 'https://[::1]', 'https://localhost', 'https://intranet', 'https://user:pw@shop.example.com',
      'https://shop.example.com?x=1', 'https://shop.example.com#frag', 'https://shop.example.com/a b', 'https://shop.example.com/../etc', 'ftp://shop.example.com', 'https://-bad-.example.com', 'javascript:alert(1)', '', 'x'.repeat(300), 'https://shop.example.com/%00']) {
      assert.equal(normalizeSiteUrl(bad), null, bad);
    }
    for (const bad of [null, undefined, 5, {}, []]) assert.equal(normalizeSiteUrl(bad as any), null);
  });
  it('only the explicit dev/test flag allows http and localhost stand-ins', () => {
    process.env.ALLOW_PRIVATE_WEBHOOK_TARGETS = 'true';
    assert.equal(normalizeSiteUrl('http://127.0.0.1:4030'), 'http://127.0.0.1:4030');
    assert.equal(normalizeSiteUrl('http://localhost:4030/'), 'http://localhost:4030');
    assert.equal(normalizeSiteUrl('https://user:pw@127.0.0.1'), null, 'credentials are never allowed');
  });
  it('siteKey is short and stable', () => {
    const h = (s: string) => 'abcdef0123456789ffffffff';
    assert.equal(siteKey('https://shop.example.com', h), 'shop.example.com');
    assert.equal(siteKey(`https://${'a'.repeat(30)}.${'b'.repeat(40)}.com`, h), 'abcdef0123456789');
  });
});

describe('the HTTP client (second SSRF layer, credentials handling)', () => {
  const creds = (siteUrl: string) => ({ siteUrl, consumerKeyEnc: encryptSecret('ck_unit000000000'), consumerSecretEnc: encryptSecret('cs_unit000000000') });
  const stubDns = (addrs: string[]) => { const orig = dns.lookup; (dns as any).lookup = (_h: string, opts: any, cb: any) => { const list = addrs.map((a) => ({ address: a, family: a.includes(':') ? 6 : 4 })); (typeof opts === 'function' ? opts : cb)(null, ...(opts?.all ? [list] : [list[0].address, list[0].family])); }; return () => { (dns as any).lookup = orig; }; };

  it('refuses a host that RESOLVES to a private, loopback, link-local, metadata or mixed address (DNS rebinding included)', async () => {
    delete process.env.ALLOW_PRIVATE_WEBHOOK_TARGETS;
    for (const addrs of [['10.0.0.5'], ['127.0.0.1'], ['169.254.169.254'], ['192.168.1.10'], ['172.16.0.1'], ['100.64.0.1'], ['::1'], ['fd00::1'], ['::ffff:10.0.0.1'], ['93.184.216.34', '10.0.0.5']]) {
      const restore = stubDns(addrs);
      try { await assert.rejects(() => wooRequest(creds('https://shop.example.com'), 'GET', '/orders'), (e: any) => e instanceof WooApiError && e.kind === 'blocked' && !e.retryable, addrs.join()); } finally { restore(); }
    }
  });
  it('refuses IP-literal and http stores and missing credentials before any network use', async () => {
    delete process.env.ALLOW_PRIVATE_WEBHOOK_TARGETS;
    await assert.rejects(() => wooRequest(creds('https://93.184.216.34'), 'GET', '/orders'), (e: any) => e.kind === 'blocked');
    await assert.rejects(() => wooRequest(creds('http://shop.example.com'), 'GET', '/orders'), (e: any) => e.kind === 'blocked');
    await assert.rejects(() => wooRequest({ siteUrl: 'https://shop.example.com', consumerKeyEnc: null, consumerSecretEnc: null }, 'GET', '/orders'), (e: any) => e.kind === 'auth');
  });
  it('against the stand-in: Basic auth is used, a 301 is NOT followed (credentials never leave), error kinds are classified', async () => {
    process.env.ALLOW_PRIVATE_WEBHOOK_TARGETS = 'true'; process.env.WOOCOMMERCE_MIN_INTERVAL_MS = '0';
    const a = createWooSandbox(); const sink = createWooSandbox(); await a.start(); await sink.start();
    a.addKeys('ck_unit000000000', 'cs_unit000000000'); a.addKeys('ck_readonly0000000', 'cs_readonly0000000', { write: false }); a.addOrder(1);
    sink.addKeys('ck_unit000000000', 'cs_unit000000000');
    try {
      const c = creds(a.url);
      assert.equal((await wooRequest(c, 'GET', '/orders/1')).json.id, 1);
      assert.equal(a.calls.at(-1).ck, 'ck_unit000000000');
      assert.match(a.calls.at(-1).headers.authorization, /^Basic /); assert.equal(a.calls.at(-1).path.includes('ck_'), false, 'never in the URL'); assert.equal(a.calls.at(-1).query.includes('ck_'), false);
      a.fail({ match: /orders\/1/, status: 301, location: `${sink.url}/wp-json/wc/v3/orders/1` });
      await assert.rejects(() => wooRequest(c, 'GET', '/orders/1'), (e: any) => e.kind === 'server' && /redirect/.test(e.message));
      assert.equal(sink.calls.length, 0, 'the redirect target never received a request, so the credentials never reached it');
      await assert.rejects(() => wooRequest(c, 'GET', '/orders/999'), (e: any) => e.kind === 'notfound');
      a.fail({ match: /orders\/1/, status: 'html404' as any }); await assert.rejects(() => wooRequest(c, 'GET', '/orders/1'), (e: any) => e.kind === 'server' && /not reachable/.test(e.message));
      a.fail({ match: /orders\/1/, status: 429, retryAfter: 17 }); await assert.rejects(() => wooRequest(c, 'GET', '/orders/1'), (e: any) => e.kind === 'rate' && e.retryAfterSec === 17 && e.retryable);
      a.fail({ match: /orders\/1/, status: 503 }); await assert.rejects(() => wooRequest(c, 'GET', '/orders/1'), (e: any) => e.kind === 'server' && e.retryable);
      await assert.rejects(() => wooRequest({ ...c, consumerKeyEnc: encryptSecret('ck_wrong0000000000') }, 'GET', '/orders/1'), (e: any) => e.kind === 'auth' && !e.retryable);
      await assert.rejects(() => wooRequest({ ...c, consumerKeyEnc: encryptSecret('ck_readonly0000000'), consumerSecretEnc: encryptSecret('cs_readonly0000000') }, 'PUT', '/orders/1', { status: 'completed' }), (e: any) => e.kind === 'forbidden' && e.retryable && !/ck_|cs_/.test(e.message));
      await assert.rejects(() => wooRequest(creds('http://127.0.0.1:1'), 'GET', '/orders'), (e: any) => e.kind === 'network');
    } finally { await a.stop(); await sink.stop(); delete process.env.WOOCOMMERCE_MIN_INTERVAL_MS; }
  });
});

describe('webhook signature (WooCommerce scheme: base64 HMAC-SHA256 of the raw body with the webhook secret)', () => {
  const sandbox = createWooSandbox();
  const raw = Buffer.from(JSON.stringify({ id: 1, status: 'processing' }));
  it('verifies against an independent signer and rejects every wrong variant', () => {
    const secret = newWebhookSecret();
    const sig = sandbox.signWebhook(raw.toString(), secret);
    assert.equal(wooSignature(secret, raw), sig);
    assert.equal(verifyWooSignature(secret, raw, sig), true);
    assert.equal(verifyWooSignature(secret, Buffer.from(raw.toString() + ' '), sig), false, 'one extra byte');
    assert.equal(verifyWooSignature('other-secret', raw, sig), false);
    for (const bad of [undefined, '', 'AAAA', sig.slice(1), sig + 'A', [sig] as any]) assert.equal(verifyWooSignature(secret, raw, bad as any), false);
    assert.equal(verifyWooSignature(undefined, raw, sig), false); assert.equal(verifyWooSignature(null, raw, sig), false); assert.equal(verifyWooSignature(secret, undefined, sig), false);
  });
  it('per-connection secrets are random and long', () => { const a = newWebhookSecret(), b = newWebhookSecret(); assert.notEqual(a, b); assert.ok(a.length >= 40); });
});

const ctx = (over: Partial<WooMappingContext> = {}): WooMappingContext => ({
  siteUrl: 'https://shop.example.com', siteKey: 'shop.example.com', mode: 'SWIFTSEND_SHIPPING_ONLY', shippingMatch: 'swiftsend', defaultWeightKg: 1,
  pickup: { address: '12 Example Street, Lekki', lat: 6.4474, lng: 3.4842, zone: 'Lekki Phase 1', contactName: 'Store', contactPhone: '+2348000000001' }, ...over,
});
const order = (over: Record<string, unknown> = {}) => wooOrderSchema.parse({
  id: 1001, number: '1001', status: 'processing', payment_method: 'bacs', date_paid_gmt: '2026-10-08T10:00:00',
  billing: { first_name: 'Ada', last_name: 'Example', phone: '+2348012345678', country: 'NG' },
  shipping: { first_name: 'Ada', last_name: 'Example', address_1: '5 Sample Avenue', address_2: 'Victoria Island', city: 'Lagos', state: 'LA', postcode: '101241', country: 'NG', phone: '+2348012345678' },
  shipping_lines: [{ method_id: 'flat_rate', method_title: 'SwiftSend delivery' }], line_items: [{ name: 'Shirt', quantity: 2 }], ...over,
});

describe('order mapping', () => {
  it('a paid, processing, SwiftSend-shipped Lagos order becomes a delivery request with the external reference', () => {
    const r = mapOrder(order(), ctx()); assert.equal(r.kind, 'create'); if (r.kind !== 'create') return;
    assert.equal(r.input.externalReference, 'woocommerce:shop.example.com:1001'); assert.equal(r.input.externalReference, externalReferenceFor('shop.example.com', '1001'));
    assert.equal(r.input.dropoff.contactName, 'Ada Example'); assert.equal(r.input.dropoff.contactPhone, '+2348012345678'); assert.equal(r.input.dropoff.zone, 'Victoria Island (VI)');
    assert.equal(r.input.package.weightKg, 1); assert.equal(r.input.express, false); assert.deepEqual(r.input.metadata, { adapter: 'woocommerce', site: 'shop.example.com', order_id: '1001', order_number: '1001' });
    assert.match(r.input.package.description, /2x Shirt/); assert.equal(r.orderNumber, '1001');
  });
  it('status decides eligibility: only "processing" with a paid date; every other status is classified and ignored with a reason', () => {
    const reasons: Array<[Record<string, unknown>, string]> = [
      [{ status: 'pending' }, 'not_paid'], [{ status: 'on-hold' }, 'not_paid'], [{ status: 'failed' }, 'not_paid'], [{ status: 'trash' }, 'not_paid'], [{ status: 'checkout-draft' }, 'not_paid'], [{ status: 'weird-custom' }, 'not_paid'],
      [{ status: 'cancelled' }, 'cancelled'], [{ status: 'refunded' }, 'refunded'], [{ status: 'completed' }, 'already_fulfilled'],
      [{ date_paid_gmt: null, date_paid: null }, 'not_paid'], [{ date_paid_gmt: '', date_paid: null }, 'not_paid'], [{ payment_method: 'cod', date_paid_gmt: null }, 'cash_on_delivery'],
      [{ shipping: { ...order().shipping, address_1: '' } }, 'no_shipping_address'], [{ shipping: null }, 'no_shipping_address'], [{ shipping_lines: [] }, 'no_shippable_items'],
      [{ shipping_lines: [{ method_id: 'local_pickup', method_title: 'SwiftSend pickup' }] }, 'no_shippable_items'], [{ line_items: [] }, 'no_shippable_items'], [{ line_items: [{ name: 'x', quantity: 0 }] }, 'no_shippable_items'],
      [{ shipping: { ...order().shipping, country: 'GB' } }, 'country_not_supported'], [{ shipping: { ...order().shipping, state: 'AB' } }, 'outside_lagos'], [{ shipping_lines: [{ method_id: 'flat_rate', method_title: 'DHL' }] }, 'not_swiftsend_shipping'],
    ];
    for (const [over, reason] of reasons) { const r = mapOrder(order(over), ctx()); assert.deepEqual(r.kind === 'ignore' ? r.reason : r, reason, JSON.stringify(over).slice(0, 80)); }
    for (const [s, k] of [['processing', 'paid_candidate'], ['PROCESSING', 'paid_candidate'], ['cancelled', 'cancelled'], ['refunded', 'refunded'], ['completed', 'completed'], ['on-hold', 'unpaid']] as const) assert.equal(classifyStatus(s), k);
  });
  it('a paid date from the site timezone field alone is accepted (date_paid) and Lagos is recognised as state LA or free text', () => {
    assert.equal(mapOrder(order({ date_paid_gmt: null, date_paid: '2026-10-08T11:00:00' }), ctx()).kind, 'create');
    for (const state of ['LA', 'la', 'Lagos', 'Lagos State', '']) assert.equal(mapOrder(order({ shipping: { ...order().shipping, state } }), ctx()).kind, 'create', state);
  });
  it('ALL_PAID mode ignores the shipping method; express comes from the method title; matching is case-insensitive', () => {
    const other = { shipping_lines: [{ method_id: 'flat_rate', method_title: 'Standard shipping' }] };
    assert.equal(mapOrder(order(other), ctx()).kind, 'ignore');
    assert.equal(mapOrder(order(other), ctx({ mode: 'ALL_PAID' })).kind, 'create');
    const e = mapOrder(order({ shipping_lines: [{ method_id: 'flat_rate', method_title: 'SwiftSend Express' }] }), ctx()); assert.equal(e.kind === 'create' && e.input.express, true);
    const s = mapOrder(order({ shipping_lines: [{ method_id: 'flat_rate', method_title: 'SwiftSend Same-day' }] }), ctx()); assert.equal(s.kind === 'create' && s.input.express, false);
    assert.equal(mapOrder(order({ shipping_lines: [{ method_id: 'SWIFTSEND_flat', method_title: 'Delivery' }] }), ctx()).kind, 'create', 'method id also matches');
  });
  it('orders that need a person are failures with a code, never guesses', () => {
    const f = (o: Record<string, unknown>, c: WooMappingContext = ctx()) => { const r = mapOrder(order(o), c); return r.kind === 'fail' ? r.code : r.kind; };
    assert.equal(f({}, ctx({ pickup: { address: null, lat: null, lng: null, zone: null, contactName: null, contactPhone: null } })), 'pickup_not_configured');
    assert.equal(f({}, ctx({ pickup: { ...ctx().pickup, lat: 9.0, lng: 7.4 } })), 'pickup_not_configured', 'pickup outside Lagos');
    assert.equal(f({ billing: { phone: '' }, shipping: { ...order().shipping, phone: '' } }), 'missing_phone');
    assert.equal(f({ billing: { phone: '+2348099999999' }, shipping: { ...order().shipping, phone: '' } }), 'create', 'billing phone is the fallback');
    assert.equal(f({ shipping: { ...order().shipping, address_1: 'Plot 5', address_2: '', city: 'Nowhere', postcode: '' } }), 'unmappable_address');
    assert.equal(f({}, ctx({ defaultWeightKg: 150 })), 'invalid_weight'); assert.equal(f({}, ctx({ defaultWeightKg: 0 })), 'invalid_weight');
  });
  it('malformed payloads fail the schema instead of throwing later', () => {
    for (const bad of [{}, { id: 'abc', status: 'processing' }, { id: 1 }, { id: 1, status: '' }, { id: 1, status: 'processing', line_items: 'x' }, { id: 1, status: 'processing', line_items: [{ quantity: 'two' }] }, null, 'x', [], 42]) assert.equal(wooOrderSchema.safeParse(bad).success, false, JSON.stringify(bad));
    assert.equal(wooOrderSchema.parse({ id: '77', status: 'processing' }).id, '77');
  });
});

describe('SwiftSend status -> WooCommerce mapping (exact and deliberately small)', () => {
  it('only picked_up, delivered and failed are pushed; everything else is not', () => {
    const pushed = DELIVERY_STATUSES.filter((s) => STATUS_TO_WOO[s.toLowerCase()]);
    assert.deepEqual(pushed.map((s) => s.toLowerCase()).sort(), ['delivered', 'failed', 'picked_up']);
    assert.deepEqual(STATUS_TO_WOO, { picked_up: 'dispatched', delivered: 'delivered', failed: 'failed' });
    for (const s of ['in_transit', 'arrived_at_destination', 'cancelled', 'searching_for_rider', 'rider_assigned', 'returned', 'disputed']) assert.equal(STATUS_TO_WOO[s], undefined, s);
  });
  it('rank is monotonic and every mapped status exists in the real state machine', () => {
    assert.ok(STATUS_RANK.picked_up < STATUS_RANK.delivered);
    const known = new Set<string>(DELIVERY_STATUSES.map((s) => s.toLowerCase()));
    for (const s of Object.keys(STATUS_TO_WOO)) assert.ok(known.has(s), s);
    assert.ok(allowedNextStatuses('PICKED_UP').includes('IN_TRANSIT'));
  });
  it('notes expose only the tracking number and public link, and are fixed strings (the idempotency marker)', () => {
    const n = noteFor('dispatched', 'SWF123', 'https://app.example/track/abc');
    assert.equal(n.customer, true); assert.match(n.text, /SWF123/); assert.match(n.text, /https:\/\/app\.example\/track\/abc/);
    assert.equal(noteFor('dispatched', 'SWF123', 'https://app.example/track/abc').text, n.text);
    assert.equal(noteFor('delivered', 'SWF123', 'u').customer, true); assert.equal(noteFor('failed', 'SWF123', 'u').customer, false, 'failures are private notes');
    for (const a of ['dispatched', 'delivered', 'failed'] as const) assert.equal(/rider|plate|otp|handover|\+234|@/i.test(noteFor(a, 'SWF123', 'https://x/track/y').text), false);
  });
});

describe('adapter registration', () => {
  it('registers woocommerce next to custom and shopify, verifies inbound by the WooCommerce header, and maps events', () => {
    const a = adapters.get('woocommerce') as WooCommerceAdapter; assert.ok(a); assert.ok(adapters.get('custom'));
    const secret = 's3cret'; const rawBody = Buffer.from('{"id":1}'); const sig = wooSignature(secret, rawBody);
    assert.equal(a.verifyInbound({ headers: { 'x-wc-webhook-signature': sig }, rawBody }, { webhookSecret: secret }), true);
    assert.equal(a.verifyInbound({ headers: { 'x-shopify-hmac-sha256': sig }, rawBody }, { webhookSecret: secret }), false, 'a Shopify-style header does not count');
    const ev = (status: string, ref = 'woocommerce:s:1') => ({ id: 'e', type: 'delivery.status_changed', created: '', data: { status, previous_status: null, delivery: { external_reference: ref, tracking_number: 'T', tracking_url: 'U' } } });
    assert.equal(a.toProviderUpdate(ev('picked_up'))!.state, 'dispatched'); assert.equal(a.toProviderUpdate(ev('delivered'))!.state, 'delivered');
    assert.equal(a.toProviderUpdate(ev('in_transit')), null); assert.equal(a.toProviderUpdate(ev('picked_up', 'shopify:s:1')), null); assert.equal(a.toProviderUpdate(ev('picked_up', 'custom-1')), null);
    assert.throws(() => a.toDeliveryRequest(order()), /connection context/);
  });
});
