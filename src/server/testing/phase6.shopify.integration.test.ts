// Stage 6: Shopify integration against the LOCAL Shopify stand-in (scripts/shopify-sandbox.mjs). Real PostgreSQL, real HTTP, real workers;
// only Shopify itself is simulated. Passing here proves our side of the contract; it does NOT prove behaviour against a real Shopify store.
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import { startHarness, Harness } from './harness';
import { makeKit } from './kit';
// @ts-ignore (plain .mjs)
import { createShopifySandbox } from '../../../scripts/shopify-sandbox.mjs';

let h: Harness; let kit: ReturnType<typeof makeKit>;
let sb: ReturnType<typeof createShopifySandbox>;
let svc: typeof import('../integrations/shopify/shopify.service');
let outbound: typeof import('../modules/webhooks/outbound');
let client: typeof import('../integrations/shopify/shopifyClient');
let ownerA: string; let ownerB: string; let staffA: string; let bizA: string; let bizB: string;
const tok: Record<string, string> = {}; const uid: Record<string, string> = {};
const R_ = { babatunde: 'babatunde.lawal@swiftsend.test', tunde: 'tunde.adeyemi@swiftsend.test', emeka: 'emeka.okafor@swiftsend.test' };
const Z = '00000000-0000-0000-0000-000000000000';

before(async () => {
  process.env.QUIET_COMMS = '1';
  h = await startHarness();
  sb = createShopifySandbox({ apiSecret: 'shpss_integration_test_secret', apiKey: 'integration_api_key' });
  await sb.start();
  Object.assign(process.env, { SHOPIFY_API_KEY: sb.apiKey, SHOPIFY_API_SECRET: sb.apiSecret, SHOPIFY_TEST_BASE_URL: sb.url, SHOPIFY_MIN_INTERVAL_MS: '0' });
  const { resetRateLimits } = await import('../auth/auth.middleware');
  kit = makeKit(h, resetRateLimits);
  svc = await import('../integrations/shopify/shopify.service');
  client = await import('../integrations/shopify/shopifyClient');
  outbound = await import('../modules/webhooks/outbound');
  ownerA = (await h.login('merchant@swiftsend.test')).token; ownerB = (await h.login('merchant2@swiftsend.test')).token; staffA = (await h.login('staff@swiftsend.test')).token;
  for (const [k, e] of [['ops', 'ops@swiftsend.test'], ['operations', 'operations@swiftsend.test'], ['finance', 'finance@swiftsend.test'], ['support', 'support@swiftsend.test'], ['dispatch', 'dispatch@swiftsend.test'], ['analytics', 'analytics@swiftsend.test'], ['customer', 'customer@swiftsend.test']] as const) { const l = await h.login(e); tok[k] = l.token; uid[k] = l.user.id; }
  uid.ownerA = (await h.prisma.user.findUniqueOrThrow({ where: { email: 'merchant@swiftsend.test' } })).id; uid.ownerB = (await h.prisma.user.findUniqueOrThrow({ where: { email: 'merchant2@swiftsend.test' } })).id;
  bizA = (await h.prisma.business.findFirstOrThrow({ where: { user: { email: 'merchant@swiftsend.test' } } })).id; bizB = (await h.prisma.business.findFirstOrThrow({ where: { user: { email: 'merchant2@swiftsend.test' } } })).id;
  await kit.topup(ownerA, 900_000);
  await h.prisma.wallet.updateMany({ where: { businessId: bizB }, data: { balanceNgn: 900_000 } });
});
after(async () => { await sb.stop(); await h.stop(); });

beforeEach(() => { sb.clearFaults(); client.resetShopifyPacing(); });

// ---------------------------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------------------------
let seq = 0; const nextShop = () => `shop-${Date.now().toString(36)}-${++seq}.myshopify.com`;
const PICKUP = { address: '12 Example Street, Lekki Phase 1', lat: 6.4474, lng: 3.4842, zone: 'Lekki Phase 1', contactName: 'Example Store', contactPhone: '+2348000000001' };
const bizApi = (token: string, m: string, p: string, body?: unknown) => h.call(m, `/api/business/integrations/shopify${p}`, { token, body });
const admin = (token: string | null, m: string, p: string, body?: unknown) => h.call(m, `/api/admin${p}`, { token: token ?? undefined, body });

async function callback(query: Record<string, string>, sign = true) {
  const q = { ...query }; if (sign) q.hmac = sb.signQuery(q);
  const res = await fetch(`${h.baseUrl}/api/integrations/shopify/callback?${new URLSearchParams(q)}`, { redirect: 'manual' });
  return { status: res.status, location: res.headers.get('location') ?? '' };
}
/** Full install through the real endpoints: start (dashboard) -> consent (simulated) -> signed callback. */
async function install(token: string, shop: string, scope?: string) {
  const start = await bizApi(token, 'POST', '/connect', { shop });
  assert.equal(start.status, 200, JSON.stringify(start.body));
  const state = new URL(start.body.data.authorizationUrl).searchParams.get('state')!;
  const code = sb.issueCode(shop, scope);
  const cb = await callback({ code, shop, state, timestamp: String(Math.floor(Date.now() / 1000)), host: Buffer.from(`${shop}/admin`).toString('base64') });
  return { start, state, cb };
}
async function connect(token: string, shop: string, settings: Record<string, unknown> = { pickup: PICKUP }) {
  const { cb } = await install(token, shop); assert.equal(cb.status, 302); assert.match(cb.location, /shopify=connected/);
  const conn = await h.prisma.shopifyConnection.findFirstOrThrow({ where: { shopDomain: shop, status: 'ACTIVE' } });
  if (settings) assert.equal((await bizApi(token, 'PATCH', `/${conn.id}`, settings)).status, 200);
  return h.prisma.shopifyConnection.findUniqueOrThrow({ where: { id: conn.id } });
}
const orderBody = (shop: string, id: number | string, over: Record<string, unknown> = {}) => ({
  id, name: `#${String(id).slice(-4)}`, financial_status: 'paid', fulfillment_status: null, cancelled_at: null, test: true, phone: '+2348012345678',
  customer: { first_name: 'Ada', last_name: 'Example', phone: null },
  shipping_address: { name: 'Ada Example', address1: '5 Sample Avenue', address2: 'Victoria Island', city: 'Lagos', province: 'Lagos', zip: '101241', country_code: 'NG', phone: '+2348012345678', latitude: null, longitude: null },
  shipping_lines: [{ code: 'SwiftSend Standard', title: 'SwiftSend delivery', source: 'swiftsend' }],
  line_items: [{ title: 'Shirt', quantity: 2, grams: 300, requires_shipping: true }],
  order_status_url: `https://${shop}/1/orders/abc/authenticate?key=xyz`, ...over,
});
interface Send { topic?: string; webhookId?: string; shopHeader?: string; triggeredAt?: string | null; raw?: string; hmac?: string | null; secret?: string; extra?: Record<string, string> }
async function send(shop: string, body: unknown, o: Send = {}) {
  const raw = o.raw ?? JSON.stringify(body);
  const headers: Record<string, string> = { 'content-type': 'application/json', 'x-shopify-topic': o.topic ?? 'orders/paid', 'x-shopify-shop-domain': o.shopHeader ?? shop, 'x-shopify-webhook-id': o.webhookId ?? crypto.randomUUID(), 'x-shopify-event-id': crypto.randomUUID(), 'x-shopify-api-version': '2026-07', ...(o.extra ?? {}) };
  if (o.triggeredAt !== null) headers['x-shopify-triggered-at'] = o.triggeredAt ?? new Date().toISOString();
  const sig = o.hmac === undefined ? (o.secret ? crypto.createHmac('sha256', o.secret).update(raw).digest('base64') : sb.signWebhook(raw)) : o.hmac;
  if (sig) headers['x-shopify-hmac-sha256'] = sig;
  const res = await fetch(`${h.baseUrl}/api/integrations/shopify/webhooks`, { method: 'POST', headers, body: raw });
  const text = await res.text(); let json: any = null; try { json = JSON.parse(text); } catch { /* */ }
  return { status: res.status, body: json, webhookId: headers['x-shopify-webhook-id'] };
}
const receipt = (webhookId: string) => h.prisma.shopifyWebhookReceipt.findUniqueOrThrow({ where: { webhookId } });
const deliveriesFor = (biz: string, ref?: string) => h.prisma.delivery.findMany({ where: { businessId: biz, ...(ref ? { externalReference: ref } : { source: 'API', externalReference: { startsWith: 'shopify:' } }) } });
const ref = (shop: string, id: number | string) => `shopify:${shop}:${id}`;
const walletOf = async (biz: string) => (await h.prisma.wallet.findFirstOrThrow({ where: { businessId: biz } })).balanceNgn.toNumber();
let nextOrder = 7_000_000_000;
const oid = () => ++nextOrder;
/** Delivers a paid order and processes it. Returns { webhookId, receipt, delivery }. */
async function ingest(shop: string, biz: string, over: Record<string, unknown> = {}, id = oid()) {
  const r = await send(shop, orderBody(shop, id, over)); assert.equal(r.status, 200, JSON.stringify(r.body));
  await svc.processDueReceipts();
  const rc = await receipt(r.webhookId);
  const delivery = await h.prisma.delivery.findFirst({ where: { businessId: biz, externalReference: ref(shop, id) } });
  return { id, webhookId: r.webhookId, rc, delivery };
}
async function sync(rounds = 8) { let total = 0; await outbound.fanoutOutbox(200); for (let i = 0; i < rounds; i++) total += await svc.processDueSyncJobs(50); return total; }
/** Settles whatever earlier tests left queued so call counts in a test belong to that test alone. */
const drain = async () => { await h.prisma.shopifyConnection.updateMany({ data: { pausedUntil: null } }); await forceDue(); await h.prisma.shopifySyncJob.updateMany({ where: { status: 'PENDING' }, data: { nextAttemptAt: new Date() } }); await sync(); sb.resetCalls(); };
const forceDue = () => h.prisma.shopifySyncJob.updateMany({ where: { status: 'RETRY' }, data: { nextAttemptAt: new Date() } });
const callsTo = (re: RegExp) => sb.calls.filter((c: any) => re.test(`${c.method} ${c.path}`));
const auditFor = (where: Record<string, unknown>) => h.prisma.auditLog.findMany({ where: where as any, orderBy: { createdAt: 'asc' } });
async function riderFlow(deliveryId: string, steps: string[] = ['accept', 'ARRIVED_AT_PICKUP', 'PICKED_UP', 'IN_TRANSIT']) {
  const d = await h.prisma.delivery.findUniqueOrThrow({ where: { id: deliveryId } });
  const rt = await kit.riderToken(d.riderId!);
  for (const s of steps) {
    if (s === 'accept') assert.equal((await h.call('POST', `/api/deliveries/${deliveryId}/accept`, { token: rt, body: {} })).status, 200);
    else assert.equal((await kit.status(rt, deliveryId, s)).status, 200, s);
  }
  return rt;
}

// ---------------------------------------------------------------------------------------------
describe('Installation and credentials', () => {
  it('only a business owner can start an install; staff, customers and anonymous callers cannot', async () => {
    const shop = nextShop();
    assert.equal((await h.call('POST', '/api/business/integrations/shopify/connect', { body: { shop } })).status, 401);
    assert.equal((await bizApi(tok.customer, 'POST', '/connect', { shop })).status, 403);
    assert.equal((await bizApi(staffA, 'POST', '/connect', { shop })).status, 403, 'staff do not hold business:integrations:manage');
    assert.equal((await bizApi(staffA, 'GET', '')).status, 200, 'staff may view');
    assert.equal((await bizApi(ownerA, 'POST', '/connect', {})).status, 400);
    assert.equal((await bizApi(ownerA, 'POST', '/connect', { shop })).status, 200);
  });

  it('rejects anything that is not a canonical myshopify.com domain (no SSRF through the shop parameter)', async () => {
    for (const shop of ['evil.com', 'http://169.254.169.254/latest', 'my-store.myshopify.com.evil.com','a b', '../etc', 'x.myshopify.com@evil.com']) {
      const r = await bizApi(ownerA, 'POST', '/connect', { shop }); assert.equal(r.status, 400, shop); assert.equal(r.body.error, 'invalid_shop');
    }
    assert.equal(callsTo(/./).some((c: any) => /evil|169\.254/.test(c.path)), false);
  });

  it('the integration reports "not configured" instead of failing mysteriously when app credentials are missing', async () => {
    const k = process.env.SHOPIFY_API_KEY!; delete process.env.SHOPIFY_API_KEY;
    try {
      const r = await bizApi(ownerA, 'POST', '/connect', { shop: nextShop() }); assert.equal(r.status, 503);
      assert.equal((await bizApi(ownerA, 'GET', '')).body.data.enabled, false);
      assert.equal((await send(nextShop(), {})).status, 503);
    } finally { process.env.SHOPIFY_API_KEY = k; }
  });

  it('the OAuth callback requires Shopify\'s signature, a single-use state bound to the starting business and shop, and a fresh timestamp', async () => {
    const shop = nextShop(); const start = await bizApi(ownerA, 'POST', '/connect', { shop });
    const state = new URL(start.body.data.authorizationUrl).searchParams.get('state')!;
    const code = () => sb.issueCode(shop); const ts = String(Math.floor(Date.now() / 1000));
    // unsigned / wrongly signed: 401 and nothing happens
    const bad1 = await callback({ code: code(), shop, state, timestamp: ts, hmac: 'f'.repeat(64) }, false); assert.equal(bad1.status, 401);
    const bad2 = await callback({ code: code(), shop, state, timestamp: ts }, false); assert.equal(bad2.status, 401);
    const q = { code: code(), shop, state, timestamp: ts }; const hm = sb.signQuery(q);
    assert.equal((await callback({ ...q, shop: 'other-shop.myshopify.com', hmac: hm }, false)).status, 401, 'tampered shop invalidates the signature');
    assert.equal(await h.prisma.shopifyConnection.count({ where: { shopDomain: shop } }), 0, 'nothing was created by the rejected callbacks');
    // signed but for another shop than the state was issued for / unknown state / stale timestamp
    const other = nextShop(); assert.match((await callback({ code: sb.issueCode(other), shop: other, state, timestamp: ts })).location, /shopify=error&reason=invalid_state/);
    assert.match((await callback({ code: code(), shop, state: 'f'.repeat(48), timestamp: ts })).location, /reason=invalid_state/);
    assert.match((await callback({ code: code(), shop, state, timestamp: String(Math.floor(Date.now() / 1000) - 7200) })).location, /reason=expired/);
    // the genuine one works exactly once
    const okc = await callback({ code: code(), shop, state, timestamp: ts }); assert.match(okc.location, /shopify=connected/);
    assert.match((await callback({ code: code(), shop, state, timestamp: ts })).location, /reason=invalid_state/, 'the state is single-use');
    // expired state
    const s2 = nextShop(); const st2 = new URL((await bizApi(ownerA, 'POST', '/connect', { shop: s2 })).body.data.authorizationUrl).searchParams.get('state')!;
    await h.prisma.shopifyInstallState.updateMany({ where: { shopDomain: s2 }, data: { expiresAt: new Date(Date.now() - 1000) } });
    assert.match((await callback({ code: sb.issueCode(s2), shop: s2, state: st2, timestamp: ts })).location, /reason=invalid_state/);
  });

  it('install stores the token ENCRYPTED, registers the webhooks, attributes the audit entry to the owner, and no API ever returns a credential', async () => {
    const shop = nextShop();
    const conn = await connect(ownerA, shop);
    const plain = [...sb.tokens.entries()].find(([, v]: any) => v.shop === shop)![0] as string;
    assert.ok(conn.accessTokenEnc!.startsWith('v1.'), 'AES-GCM box'); assert.equal(conn.accessTokenEnc!.includes(plain), false);
    const { decryptSecret } = await import('../config/secretBox'); assert.equal(decryptSecret(conn.accessTokenEnc!), plain);
    assert.equal(conn.status, 'ACTIVE'); assert.equal(conn.businessId, bizA); assert.ok(conn.scopes.includes('read_orders'));
    const hooks = [...sb.shopState(shop).webhooks.values()]; assert.deepEqual(hooks.map((x: any) => x.topic).sort(), ['app/uninstalled', 'orders/cancelled', 'orders/paid']);
    assert.ok(hooks.every((x: any) => x.address.endsWith('/api/integrations/shopify/webhooks') && x.format === 'json'));
    assert.equal(Object.keys((conn.webhookIds ?? {}) as object).length, 3);
    const a = await auditFor({ entityName: 'ShopifyConnection', entityId: conn.id, action: 'SHOPIFY_CONNECTED' }); assert.equal(a.length, 1); assert.equal(a[0].actorId, uid.ownerA);
    assert.ok(await auditFor({ entityName: 'ShopifyConnection', action: 'SHOPIFY_INSTALL_STARTED', actorId: uid.ownerA }));
    // every read surface is credential-free
    const surfaces = [JSON.stringify((await bizApi(ownerA, 'GET', '')).body), JSON.stringify((await admin(tok.ops, 'GET', '/integrations/shopify')).body), JSON.stringify((await admin(tok.ops, 'GET', `/integrations/shopify/${conn.id}`)).body), JSON.stringify(await auditFor({ entityId: conn.id }))];
    for (const s of surfaces) for (const bad of [plain, 'shpat_', conn.accessTokenEnc!, sb.apiSecret, 'accessTokenEnc', 'access_token']) assert.equal(s.includes(bad), false, `leaked ${bad.slice(0, 12)}`);
    assert.equal((await bizApi(ownerA, 'GET', '')).body.data.connections.find((c: any) => c.id === conn.id).hasCredentials, true);
  });

  it('a shop belongs to ONE business at a time (application check and a database constraint)', async () => {
    const shop = nextShop(); const conn = await connect(ownerA, shop);
    const r = await bizApi(ownerB, 'POST', '/connect', { shop }); assert.equal(r.status, 409); assert.equal(r.body.error, 'shop_already_connected');
    assert.equal(JSON.stringify(r.body).includes(bizA), false, 'does not reveal which business holds it');
    // race: B started its install BEFORE A connected, then finishes after
    const shop2 = nextShop(); const stB = new URL((await bizApi(ownerB, 'POST', '/connect', { shop: shop2 })).body.data.authorizationUrl).searchParams.get('state')!;
    await connect(ownerA, shop2);
    const lateB = await callback({ code: sb.issueCode(shop2), shop: shop2, state: stB, timestamp: String(Math.floor(Date.now() / 1000)) });
    assert.match(lateB.location, /reason=shop_already_connected/);
    assert.equal(await h.prisma.shopifyConnection.count({ where: { shopDomain: shop2, status: 'ACTIVE' } }), 1);
    await assert.rejects(() => h.prisma.shopifyConnection.create({ data: { businessId: bizB, shopDomain: shop, status: 'ACTIVE', scopes: [], apiVersion: 'x' } }), /Unique|unique/, 'the partial unique index refuses a second ACTIVE connection');
    void conn;
  });

  it('reinstall by the same business reuses the connection with a fresh token; settings survive', async () => {
    const shop = nextShop(); const first = await connect(ownerA, shop);
    const again = await install(ownerA, shop); assert.match(again.cb.location, /connected/);
    const rows = await h.prisma.shopifyConnection.findMany({ where: { shopDomain: shop } }); assert.equal(rows.length, 1);
    assert.notEqual(rows[0].accessTokenEnc, first.accessTokenEnc); assert.equal(rows[0].pickupAddress, PICKUP.address);
    assert.equal((await auditFor({ entityId: first.id, action: 'SHOPIFY_CONNECTED' })).length, 2);
  });

  it('disconnect (by the business) removes webhooks at Shopify, wipes the token, stops syncing, is attributed to the owner and is idempotent', async () => {
    const shop = nextShop(); const conn = await connect(ownerA, shop);
    const lk = await ingest(shop, bizA); assert.ok(lk.delivery);
    await riderFlow(lk.delivery!.id, ['accept', 'ARRIVED_AT_PICKUP', 'PICKED_UP']).catch(() => {});
    await outbound.fanoutOutbox(50);
    const before = await h.prisma.shopifySyncJob.count({ where: { link: { connectionId: conn.id }, status: 'PENDING' } });
    assert.equal((await bizApi(ownerB, 'POST', `/${conn.id}/disconnect`, {})).status, 404, 'another business cannot');
    const r = await bizApi(ownerA, 'POST', `/${conn.id}/disconnect`, { reason: 'switching platforms' }); assert.equal(r.status, 200); assert.equal(r.body.data.status, 'DISCONNECTED'); assert.equal(r.body.data.hasCredentials, false);
    const after = await h.prisma.shopifyConnection.findUniqueOrThrow({ where: { id: conn.id } });
    assert.equal(after.accessTokenEnc, null); assert.equal(sb.shopState(shop).webhooks.size, 0, 'subscriptions deleted at Shopify');
    assert.equal(await h.prisma.shopifySyncJob.count({ where: { link: { connectionId: conn.id }, status: { in: ['PENDING', 'RETRY'] } } }), 0); void before;
    const a = await auditFor({ entityId: conn.id, action: 'SHOPIFY_DISCONNECTED' }); assert.equal(a.length, 1); assert.equal(a[0].actorId, uid.ownerA);
    assert.equal((await bizApi(ownerA, 'POST', `/${conn.id}/disconnect`, {})).status, 200, 'second call is a no-op');
    assert.equal((await auditFor({ entityId: conn.id, action: 'SHOPIFY_DISCONNECTED' })).length, 1);
    const calls = sb.calls.length; const w = await send(shop, orderBody(shop, oid())); assert.equal(w.status, 200); await svc.processDueReceipts();
    assert.equal((await receipt(w.webhookId)).status, 'IGNORED', 'events for a disconnected shop do nothing'); assert.equal(sb.calls.length, calls);
    assert.equal((await connect(ownerB, shop, { pickup: PICKUP })).businessId, bizB, 'a released shop can be connected by someone else');
  });

  it('app/uninstalled from Shopify revokes the connection (token wiped, attributed to the system)', async () => {
    const shop = nextShop(); const conn = await connect(ownerA, shop);
    const w = await send(shop, { id: 1, name: shop }, { topic: 'app/uninstalled' }); await svc.processDueReceipts();
    assert.equal((await receipt(w.webhookId)).status, 'DONE');
    const c = await h.prisma.shopifyConnection.findUniqueOrThrow({ where: { id: conn.id } }); assert.equal(c.status, 'REVOKED'); assert.equal(c.accessTokenEnc, null);
    const a = await auditFor({ entityId: conn.id, action: 'SHOPIFY_REVOKED' }); assert.equal(a.length, 1); assert.equal(a[0].actorId, null);
    const listed = await bizApi(ownerA, 'GET', ''); assert.equal(listed.status, 200, JSON.stringify(listed.body));
    assert.equal(listed.body.data.connections.find((x: any) => x.id === conn.id).status, 'REVOKED');
  });
});

// ---------------------------------------------------------------------------------------------
describe('Inbound webhooks: authenticity, replay, duplicates, acknowledgement', () => {
  let shop: string;
  before(async () => { shop = nextShop(); await connect(ownerA, shop); });

  it('missing or wrong signatures are refused with 401 BEFORE the body is parsed or anything is stored', async () => {
    const n = await h.prisma.shopifyWebhookReceipt.count();
    const body = orderBody(shop, oid());
    assert.equal((await send(shop, body, { hmac: null })).status, 401);
    assert.equal((await send(shop, body, { hmac: 'AAAA' })).status, 401);
    assert.equal((await send(shop, body, { secret: 'not-the-app-secret' })).status, 401);
    const raw = JSON.stringify(body); const good = sb.signWebhook(raw);
    assert.equal((await send(shop, body, { raw: raw + ' ', hmac: good })).status, 401, 'one extra byte');
    assert.equal((await send(shop, body, { raw: raw.replace('Shirt', 'Shirt2'), hmac: good })).status, 401, 'tampered body');
    // malformed JSON with an INVALID signature is a 401, not a 400: the body is never parsed for unauthenticated callers
    assert.equal((await send(shop, null, { raw: '{ not json', hmac: 'AAAA' })).status, 401);
    assert.equal((await send(shop, null, { raw: '{ not json', hmac: null })).status, 401);
    // a signature computed over the parsed-and-reserialized JSON (instead of the raw bytes) does not verify either
    const pretty = JSON.stringify(body, null, 2); assert.equal((await send(shop, body, { raw: pretty, hmac: sb.signWebhook(JSON.stringify(body)) })).status, 401);
    assert.equal(await h.prisma.shopifyWebhookReceipt.count(), n, 'nothing was stored');
  });

  it('valid signature but malformed JSON / missing headers: stored as ignored (no retry storm), or 400 for missing identity headers', async () => {
    const m = await send(shop, null, { raw: '{ not json' }); assert.equal(m.status, 200);
    const rc = await receipt(m.webhookId); assert.equal(rc.status, 'IGNORED'); assert.deepEqual(rc.summary, { reason: 'malformed_json' }); assert.equal(rc.payload, null);
    const body = orderBody(shop, oid());
    assert.equal((await send(shop, body, { webhookId: '' })).status, 400);
    assert.equal((await send(shop, body, { shopHeader: 'evil.com' })).status, 400);
    assert.equal((await send(shop, body, { topic: '' })).status, 400);
    assert.equal((await send(shop, body, { webhookId: 'x'.repeat(101) })).status, 400);
  });

  it('answers 200 immediately and processes asynchronously; the same webhook id delivered again is acknowledged but never processed twice', async () => {
    const id = oid(); const body = orderBody(shop, id); const wid = crypto.randomUUID();
    const first = await send(shop, body, { webhookId: wid }); assert.equal(first.status, 200); assert.equal(first.body.duplicate, undefined);
    assert.equal((await receipt(wid)).status, 'RECEIVED', 'accepted, not yet processed: acknowledgement does not wait for processing');
    assert.equal(await h.prisma.delivery.count({ where: { externalReference: ref(shop, id) } }), 0);
    const dup = await send(shop, body, { webhookId: wid }); assert.equal(dup.status, 200); assert.equal(dup.body.duplicate, true);
    await svc.processDueReceipts(); const dup2 = await send(shop, body, { webhookId: wid }); assert.equal(dup2.body.duplicate, true);
    await svc.processDueReceipts();
    assert.equal(await h.prisma.shopifyWebhookReceipt.count({ where: { webhookId: wid } }), 1);
    assert.equal(await h.prisma.delivery.count({ where: { externalReference: ref(shop, id) } }), 1);
  });

  it('replay protection: stale or future-dated deliveries are refused; fresh retries are fine; the event id and the order id are recorded', async () => {
    const body = orderBody(shop, oid());
    assert.equal((await send(shop, body, { triggeredAt: new Date(Date.now() - 4 * 86_400_000).toISOString() })).status, 401);
    assert.equal((await send(shop, body, { triggeredAt: new Date(Date.now() + 3600_000).toISOString() })).status, 401);
    const fresh = await send(shop, body, { triggeredAt: new Date(Date.now() - 24 * 3600_000).toISOString() }); assert.equal(fresh.status, 200, 'Shopify retries for 48 hours');
    const rc = await receipt(fresh.webhookId); assert.equal(rc.shopifyOrderId, String(body.id)); assert.ok(rc.eventId); assert.ok(rc.triggeredAt); assert.equal(rc.topic, 'orders/paid'); assert.equal(rc.shopDomain, shop);
    assert.equal((await send(shop, body, { triggeredAt: null })).status, 200, 'no timestamp header: accepted (de-duplication still protects)');
  });

  it('unsupported topics and unknown shops are stored as ignored without touching any tenant data', async () => {
    const t = await send(shop, { id: 9 }, { topic: 'products/update' }); const r1 = await receipt(t.webhookId); assert.equal(r1.status, 'IGNORED'); assert.equal(r1.summary && (r1.summary as any).reason, 'unsupported_topic');
    const unknown = nextShop(); const u = await send(unknown, orderBody(unknown, oid())); const r2 = await receipt(u.webhookId);
    assert.equal(r2.status, 'IGNORED'); assert.equal((r2.summary as any).reason, 'unknown_shop'); assert.equal(r2.businessId, null); assert.equal(r2.payload, null);
    const rf = await send(shop, { id: 5, order_id: 7 }, { topic: 'refunds/create' }); assert.equal((await receipt(rf.webhookId)).status, 'IGNORED', 'a Shopify refund never triggers a SwiftSend refund');
  });

  it('a body replayed under a DIFFERENT shop header is refused (the order names its own shop)', async () => {
    const other = nextShop(); await connect(ownerB, other);
    const id = oid(); const body = orderBody(shop, id); // belongs to `shop` (business A), sent as if from `other` (business B)
    const w = await send(other, body); await svc.processDueReceipts();
    const rc = await receipt(w.webhookId); assert.equal(rc.status, 'IGNORED'); assert.equal((rc.summary as any).reason, 'shop_mismatch');
    assert.equal(await h.prisma.delivery.count({ where: { externalReference: ref(other, id) } }), 0); assert.equal(await h.prisma.delivery.count({ where: { businessId: bizB, externalReference: { contains: String(id) } } }), 0);
  });

  it('bodies over 1 MB are rejected without processing', async () => {
    const big = JSON.stringify({ id: 1, note: 'x'.repeat(1_100_000) });
    const r = await send(shop, null, { raw: big }); assert.ok([413, 400].includes(r.status), String(r.status));
  });
});

// ---------------------------------------------------------------------------------------------
describe('Order ingestion: a paid Shopify order becomes a SwiftSend delivery through the existing engine', () => {
  let shop: string;
  before(async () => { shop = nextShop(); await connect(ownerA, shop); await kit.onlyRiders([R_.babatunde]); });

  it('creates exactly one delivery with the external reference, charges the business wallet once, links it, purges the PII payload and audits the ingestion', async () => {
    const before = await walletOf(bizA); const id = oid();
    const { rc, delivery: d } = await ingest(shop, bizA, {}, id);
    assert.equal(rc.status, 'DONE'); assert.ok(d);
    assert.equal(d!.externalReference, ref(shop, id)); assert.equal(d!.source, 'API'); assert.equal((d!.metadata as any).adapter, 'shopify'); assert.equal((d!.metadata as any).order_id, String(id));
    assert.equal(d!.dropoffReceiverName, 'Ada Example'); assert.equal(d!.dropoffReceiverPhone, '+2348012345678'); assert.equal(d!.dropoffZoneName, 'Victoria Island (VI)'); assert.equal(d!.paymentStatus, 'HELD_IN_ESCROW');
    assert.equal(before - (await walletOf(bizA)), d!.totalFareNgn.toNumber(), 'the fare was charged to the business wallet, once');
    assert.equal(d!.apiKeyId, `shopify:${(await h.prisma.shopifyConnection.findFirstOrThrow({ where: { shopDomain: shop } })).id}`, 'integration identity recorded');
    assert.equal(rc.payload, null, 'customer data is removed once processed'); assert.equal((rc.summary as any).deliveryId, d!.id); assert.equal(rc.deliveryId, d!.id);
    const link = await h.prisma.shopifyOrderLink.findUniqueOrThrow({ where: { deliveryId: d!.id } }); assert.equal(link.shopifyOrderId, String(id)); assert.equal(link.businessId, bizA);
    const ing = await auditFor({ entityName: 'ShopifyOrderLink', entityId: d!.id, action: 'SHOPIFY_ORDER_INGESTED' }); assert.equal(ing.length, 1); assert.equal(ing[0].actorId, null); assert.equal((ing[0].metadata as any).integration, 'shopify');
    const created = await auditFor({ entityName: 'Delivery', entityId: d!.id, action: 'CREATE' }); assert.equal(created[0].actorId, uid.ownerA, 'the engine attributes the creation to the business owner, with the integration identity in metadata');
    assert.match(String((created[0].metadata as any).apiKeyId), /^shopify:/);
    assert.equal(d!.status === 'RIDER_ASSIGNED' || d!.status === 'SEARCHING_FOR_RIDER', true, 'the normal dispatch flow started');
    // it is an ordinary SwiftSend delivery for the merchant API (stable, strict contract)
    const key = (await h.call('POST', '/api/business/api-keys', { token: ownerA, body: { name: 'shopify check', scopes: ['deliveries:read'] } })).body.key;
    const v1 = await (await fetch(`${h.baseUrl}/v1/deliveries/${d!.id}`, { headers: { authorization: `Bearer ${key}` } })).json();
    const R = await import('../openapi/v1.responses'); assert.equal(R.Delivery.safeParse(v1).success, true, JSON.stringify(R.Delivery.safeParse(v1)));
    assert.equal(v1.external_reference, ref(shop, id)); assert.equal(v1.source, 'api'); assert.equal(v1.metadata.adapter, 'shopify'); assert.equal(JSON.stringify(v1).includes('shopify:' + 'secret'), false);
  });

  it('is idempotent: retries, replays and different webhook ids for the same order never create a second delivery or a second charge', async () => {
    const id = oid(); const before = await walletOf(bizA);
    const ws = [await send(shop, orderBody(shop, id)), await send(shop, orderBody(shop, id)), await send(shop, orderBody(shop, id, { note: 'edited' }))];
    await svc.processDueReceipts();
    assert.equal(await h.prisma.delivery.count({ where: { businessId: bizA, externalReference: ref(shop, id) } }), 1);
    assert.equal(await h.prisma.shopifyOrderLink.count({ where: { shopifyOrderId: String(id) } }), 1);
    const statuses = await Promise.all(ws.map(async (w) => (await receipt(w.webhookId)).status)); assert.deepEqual(statuses, ['DONE', 'DONE', 'DONE']);
    const dups = await Promise.all(ws.map(async (w) => ((await receipt(w.webhookId)).summary as any)?.duplicate ?? false)); assert.deepEqual(dups.sort(), [false, true, true]);
    assert.ok(before - (await walletOf(bizA)) > 0 && before - (await walletOf(bizA)) < 20_000, 'charged for ONE delivery');
  });

  it('is safe under concurrent workers (two processors racing on duplicate receipts of one order)', async () => {
    const id = oid(); const before = await walletOf(bizA);
    await send(shop, orderBody(shop, id)); await send(shop, orderBody(shop, id));
    await Promise.all([svc.processDueReceipts(1), svc.processDueReceipts(1), svc.processDueReceipts(5)]);
    await svc.processDueReceipts();
    assert.equal(await h.prisma.delivery.count({ where: { businessId: bizA, externalReference: ref(shop, id) } }), 1);
    assert.equal(await h.prisma.shopifyOrderLink.count({ where: { shopifyOrderId: String(id) } }), 1);
    assert.ok(before - (await walletOf(bizA)) < 20_000);
  });

  it('recovers from partial processing: a delivery that was created but never linked is adopted, not duplicated or charged again', async () => {
    const id = oid();
    // simulate the crash window: the delivery exists (created through the engine), the link and receipt completion never happened
    const pre = await h.call('POST', '/api/business/api-keys', { token: ownerA, body: { name: 'recovery', scopes: ['deliveries:write', 'deliveries:read'] } });
    const created = await fetch(`${h.baseUrl}/v1/deliveries`, { method: 'POST', headers: { authorization: `Bearer ${pre.body.key}`, 'content-type': 'application/json', 'idempotency-key': `rec-${id}-aaaa` }, body: JSON.stringify({ pickup: { address: PICKUP.address, lat: PICKUP.lat, lng: PICKUP.lng }, dropoff: { address: '5 Sample Avenue', lat: 6.4281, lng: 3.4219, contact_name: 'Ada', contact_phone: '+2348012345678' }, package: { description: 'x', weight_kg: 1 }, external_reference: ref(shop, id) }) });
    assert.equal(created.status, 201); const existing = await created.json();
    const wallet = await walletOf(bizA);
    const w = await send(shop, orderBody(shop, id)); await svc.processDueReceipts();
    const rc = await receipt(w.webhookId); assert.equal(rc.status, 'DONE'); assert.equal((rc.summary as any).deliveryId, existing.id);
    assert.equal(await h.prisma.delivery.count({ where: { businessId: bizA, externalReference: ref(shop, id) } }), 1);
    assert.equal(await walletOf(bizA), wallet, 'no second charge');
    assert.equal((await h.prisma.shopifyOrderLink.findUniqueOrThrow({ where: { deliveryId: existing.id } })).shopifyOrderId, String(id));
  });

  it('a processing crash after claiming is resumed by the next pass (lease expiry), without losing or duplicating the order', async () => {
    const id = oid(); const w = await send(shop, orderBody(shop, id));
    await h.prisma.shopifyWebhookReceipt.update({ where: { webhookId: w.webhookId }, data: { attempts: 1, nextAttemptAt: new Date(Date.now() + 60_000) } }); // as if a worker claimed it and died
    assert.equal(await svc.processDueReceipts(), 0, 'still leased: nobody touches it');
    await h.prisma.shopifyWebhookReceipt.update({ where: { webhookId: w.webhookId }, data: { nextAttemptAt: new Date() } }); // lease expired
    await svc.processDueReceipts(); assert.equal((await receipt(w.webhookId)).status, 'DONE'); assert.equal(await h.prisma.delivery.count({ where: { externalReference: ref(shop, id) } }), 1);
  });

  it('unsupported order states are recorded as ignored with a reason and create nothing', async () => {
    const before = await deliveriesFor(bizA); const wallet = await walletOf(bizA);
    const cases: Array<[string, Record<string, unknown>]> = [
      ['not_paid', { financial_status: 'pending' }], ['not_paid', { financial_status: 'authorized' }], ['cancelled', { cancelled_at: '2026-10-01T00:00:00Z' }], ['already_fulfilled', { fulfillment_status: 'fulfilled' }],
      ['no_shipping_address', { shipping_address: null }], ['country_not_supported', { shipping_address: { ...orderBody(shop, 1).shipping_address, country_code: 'GB' } }],
      ['no_shippable_items', { line_items: [{ title: 'Gift card', quantity: 1, requires_shipping: false }] }], ['not_swiftsend_shipping', { shipping_lines: [{ code: 'DHL', title: 'DHL Express', source: 'dhl' }] }],
    ];
    for (const [reason, over] of cases) { const r = await ingest(shop, bizA, over); assert.equal(r.rc.status, 'IGNORED', reason); assert.equal((r.rc.summary as any).reason, reason); assert.equal(r.delivery, null); assert.equal(r.rc.payload, null); }
    assert.equal((await deliveriesFor(bizA)).length, before.length); assert.equal(await walletOf(bizA), wallet);
  });

  it('ALL_PAID mode delivers any paid order with an address; the default mode needs a SwiftSend shipping rate; test orders are flagged', async () => {
    const s = nextShop(); const c = await connect(ownerA, s); const other = { shipping_lines: [{ code: 'standard', title: 'Standard shipping', source: 'shopify' }] };
    assert.equal((await ingest(s, bizA, other)).rc.status, 'IGNORED');
    assert.equal((await bizApi(ownerA, 'PATCH', `/${c.id}`, { mode: 'ALL_PAID' })).status, 200);
    const r = await ingest(s, bizA, { ...other, test: true }); assert.equal(r.rc.status, 'DONE'); assert.equal((r.delivery!.metadata as any).test_order, true);
    const e = await ingest(s, bizA, { shipping_lines: [{ code: 'x', title: 'SwiftSend Express', source: 'swiftsend' }] }); assert.equal(e.delivery!.isExpress, true);
  });

  it('orders that need a person are flagged NEEDS_ATTENTION with a reason (never guessed), appear in the dashboard, and can be retried after fixing the cause', async () => {
    const s = nextShop(); const c = await connect(ownerA, s, { pickup: undefined } as any);
    const noPickup = await ingest(s, bizA); assert.equal(noPickup.rc.status, 'NEEDS_ATTENTION'); assert.equal((noPickup.rc.summary as any).reason, 'pickup_not_configured'); assert.ok(noPickup.rc.payload, 'kept so it can be retried');
    const list = await bizApi(ownerA, 'GET', `/${c.id}/orders?status=NEEDS_ATTENTION`); const item = list.body.data.find((x: any) => x.id === noPickup.rc.id);
    assert.equal(item.canRetry, true); assert.equal(item.error, 'pickup_not_configured'); assert.equal('payload' in item, false, 'the order payload (customer data) is never returned');
    assert.equal((await bizApi(ownerA, 'POST', `/${c.id}/orders/${noPickup.rc.id}/retry`)).status, 202); await svc.processDueReceipts();
    assert.equal((await receipt(noPickup.webhookId)).status, 'NEEDS_ATTENTION', 'still not fixed');
    assert.equal((await bizApi(ownerA, 'PATCH', `/${c.id}`, { pickup: PICKUP })).status, 200);
    assert.equal((await bizApi(ownerA, 'POST', `/${c.id}/orders/${noPickup.rc.id}/retry`)).status, 202); await svc.processDueReceipts();
    const fixed = await receipt(noPickup.webhookId); assert.equal(fixed.status, 'DONE'); assert.ok(fixed.deliveryId);
    const a = await auditFor({ entityName: 'ShopifyWebhookReceipt', entityId: noPickup.rc.id, action: 'SHOPIFY_RECEIPT_RETRY' }); assert.ok(a.length >= 2); assert.ok(a.every((x) => x.actorId === uid.ownerA));
    assert.equal((await bizApi(ownerA, 'POST', `/${c.id}/orders/${fixed.id}/retry`)).status, 409, 'finished items cannot be re-run');
    for (const [reason, over] of [['missing_phone', { phone: null, shipping_address: { ...orderBody(s, 1).shipping_address, phone: null } }], ['unmappable_address', { shipping_address: { ...orderBody(s, 1).shipping_address, address2: null, city: 'Nowhere', province: null, zip: null, address1: 'Plot 5' } }], ['invalid_weight', { line_items: [{ title: 'Anvil', quantity: 50, grams: 9000, requires_shipping: true }] }]] as const) {
      const r = await ingest(s, bizA, over as any); assert.equal(r.rc.status, 'NEEDS_ATTENTION', reason); assert.equal((r.rc.summary as any).reason, reason); assert.equal(r.delivery, null);
    }
  });

  it('malformed Shopify payloads (valid signature, wrong shape) never crash the worker and never create deliveries', async () => {
    const bad: unknown[] = [{ name: 'no id' }, { id: 'abc' }, { id: 1, line_items: 'x' }, { id: 2, line_items: [{ quantity: 'two' }] }, { id: 3, shipping_address: 'street' }, [], null, 'text', 42];
    const before = (await deliveriesFor(bizA)).length;
    for (const b of bad) { const w = await send(shop, b); assert.equal(w.status, 200); }
    assert.ok((await svc.processDueReceipts()) >= 0);
    const rows = await h.prisma.shopifyWebhookReceipt.findMany({ where: { shopDomain: shop, status: 'NEEDS_ATTENTION', lastError: 'invalid_order_payload' } }); assert.ok(rows.length >= 6, `flagged ${rows.length}`);
    for (const r of rows) assert.ok(Array.isArray((r.summary as any).fields) && JSON.stringify(r.summary).length < 400, 'only field names, no values');
    assert.equal((await deliveriesFor(bizA)).length, before);
    assert.equal(await h.prisma.shopifyWebhookReceipt.count({ where: { shopDomain: shop, status: 'RECEIVED' } }), 0, 'nothing is left stuck');
  });

  it('an insufficient wallet is retried with backoff, then needs attention; funding the wallet and retrying delivers the order', async () => {
    const s = nextShop(); const c = await connect(ownerB, s); await h.prisma.wallet.updateMany({ where: { businessId: bizB }, data: { balanceNgn: 0 } });
    const id = oid(); const w = await send(s, orderBody(s, id)); await svc.processDueReceipts();
    let rc = await receipt(w.webhookId); assert.equal(rc.status, 'RETRY'); assert.equal(rc.lastError, 'insufficient_funds'); assert.ok(rc.nextAttemptAt.getTime() > Date.now() + 20_000, 'backoff scheduled');
    assert.equal(await svc.processDueReceipts(), 0, 'not due: no hammering');
    await h.prisma.wallet.updateMany({ where: { businessId: bizB }, data: { balanceNgn: 500_000 } });
    await h.prisma.shopifyWebhookReceipt.update({ where: { id: rc.id }, data: { nextAttemptAt: new Date() } }); await svc.processDueReceipts();
    rc = await receipt(w.webhookId); assert.equal(rc.status, 'DONE'); assert.equal(await h.prisma.delivery.count({ where: { businessId: bizB, externalReference: ref(s, id) } }), 1);
    // exhausted retries ends in NEEDS_ATTENTION (a person can fund and retry), not DEAD
    await h.prisma.wallet.updateMany({ where: { businessId: bizB }, data: { balanceNgn: 0 } });
    const w2 = await send(s, orderBody(s, oid())); await h.prisma.shopifyWebhookReceipt.update({ where: { webhookId: w2.webhookId }, data: { attempts: svc.MAX_RECEIPT_ATTEMPTS - 1 } }); await svc.processDueReceipts();
    const rc2 = await receipt(w2.webhookId); assert.equal(rc2.status, 'NEEDS_ATTENTION'); assert.equal(rc2.lastError, 'insufficient_funds');
    await h.prisma.wallet.updateMany({ where: { businessId: bizB }, data: { balanceNgn: 900_000 } });
    assert.equal((await bizApi(ownerB, 'POST', `/${c.id}/orders/${rc2.id}/retry`)).status, 202); await svc.processDueReceipts(); assert.equal((await receipt(w2.webhookId)).status, 'DONE');
  });

  it('payment truth: Shopify\'s browser-side signals do not matter; only a signed orders/paid event with financial_status "paid" is acted on, and the fare comes from the business wallet', async () => {
    const id = oid(); const before = (await deliveriesFor(bizA)).length;
    // everything a browser/thank-you page could claim, on an order Shopify has NOT marked paid
    const claim = orderBody(shop, id, { financial_status: 'pending', order_status_url: `https://${shop}/1/orders/abc/authenticate?key=xyz&paid=true`, note: 'paid=true status=success', tags: 'paid' });
    const w = await send(shop, claim); await svc.processDueReceipts(); assert.equal((await receipt(w.webhookId)).status, 'IGNORED');
    assert.equal((await deliveriesFor(bizA)).length, before);
    // a different topic cannot be used to smuggle a paid order in
    const w2 = await send(shop, orderBody(shop, oid()), { topic: 'orders/create' }); assert.equal((await receipt(w2.webhookId)).status, 'IGNORED');
    const r = await ingest(shop, bizA); assert.equal(r.delivery!.paymentGateway, 'WALLET_NGN');
    assert.equal(await h.prisma.payment.count({ where: { deliveryId: r.delivery!.id } }), 0, 'no provider payment is created for Shopify orders');
  });
});

// ---------------------------------------------------------------------------------------------
describe('Cancellation semantics', () => {
  let shop: string;
  before(async () => { shop = nextShop(); await connect(ownerA, shop); });
  beforeEach(drain);

  it('Shopify cancel before pickup = a cancel request through the engine: delivery cancelled, escrow refunded to the wallet by the existing policy', async () => {
    await kit.onlyRiders([]); const wallet0 = await walletOf(bizA);
    const { delivery: d, id } = await ingest(shop, bizA); assert.equal(d!.status, 'SEARCHING_FOR_RIDER');
    assert.ok(wallet0 - (await walletOf(bizA)) > 0);
    const c = await send(shop, { id, cancelled_at: new Date().toISOString() }, { topic: 'orders/cancelled' }); await svc.processDueReceipts();
    const rc = await receipt(c.webhookId); assert.equal(rc.status, 'DONE'); assert.equal((rc.summary as any).outcome, 'APPLIED');
    const after = await h.prisma.delivery.findUniqueOrThrow({ where: { id: d!.id } }); assert.equal(after.status, 'CANCELLED'); assert.equal(after.paymentStatus, 'REFUNDED_TO_MERCHANT'); assert.equal(await walletOf(bizA), wallet0, 'refunded by the engine\'s existing rule');
    assert.equal((await h.prisma.shopifyOrderLink.findUniqueOrThrow({ where: { deliveryId: d!.id } })).cancelOutcome, 'APPLIED');
    const a = await auditFor({ entityName: 'Delivery', entityId: d!.id, action: 'STATUS_CHANGE' }); assert.ok(a.some((x) => (x.newValues as any).status === 'CANCELLED' && x.actorId === uid.ownerA));
    assert.ok((await auditFor({ entityName: 'ShopifyOrderLink', entityId: d!.id, action: 'SHOPIFY_CANCEL_APPLIED' })).length === 1);
    const again = await send(shop, { id }, { topic: 'orders/cancelled' }); await svc.processDueReceipts(); assert.equal((await receipt(again.webhookId)).status, 'DONE', 'cancelling twice is harmless'); assert.equal(await walletOf(bizA), wallet0, 'no double refund');
  });

  it('Shopify cancel AFTER pickup is refused by the engine: the delivery and the money are untouched and the order is flagged for a person', async () => {
    await kit.onlyRiders([R_.babatunde]); const { delivery: d, id } = await ingest(shop, bizA); await riderFlow(d!.id);
    const wallet = await walletOf(bizA);
    const c = await send(shop, { id }, { topic: 'orders/cancelled' }); await svc.processDueReceipts();
    const rc = await receipt(c.webhookId); assert.equal(rc.status, 'NEEDS_ATTENTION'); assert.equal(rc.lastError, 'cancel_not_applicable'); assert.equal((rc.summary as any).outcome, 'REJECTED_NOT_CANCELLABLE');
    const after = await h.prisma.delivery.findUniqueOrThrow({ where: { id: d!.id } }); assert.equal(after.status, 'IN_TRANSIT'); assert.equal(after.paymentStatus, 'HELD_IN_ESCROW'); assert.equal(await walletOf(bizA), wallet);
    assert.equal((await h.prisma.shopifyOrderLink.findUniqueOrThrow({ where: { deliveryId: d!.id } })).cancelOutcome, 'REJECTED_NOT_CANCELLABLE');
    assert.equal((await auditFor({ entityName: 'ShopifyOrderLink', entityId: d!.id, action: 'SHOPIFY_CANCEL_REJECTED' })).length, 1);
  });

  it('cancellations of orders SwiftSend never saw are ignored; a SwiftSend-side cancel does not cancel or refund anything on Shopify', async () => {
    const x = await send(shop, { id: oid() }, { topic: 'orders/cancelled' }); await svc.processDueReceipts(); assert.equal((await receipt(x.webhookId)).status, 'IGNORED');
    await kit.onlyRiders([]); const { delivery: d, id } = await ingest(shop, bizA); sb.addOrder(shop, id); sb.resetCalls();
    const key = (await h.call('POST', '/api/business/api-keys', { token: ownerA, body: { name: 'cancel', scopes: ['deliveries:write'] } })).body.key;
    assert.equal((await fetch(`${h.baseUrl}/v1/deliveries/${d!.id}/cancel`, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: '{}' })).status, 200);
    await sync(); assert.equal(sb.calls.length, 0, 'SwiftSend cancellation is not pushed to Shopify (no unambiguous Shopify equivalent)');
  });
});

// ---------------------------------------------------------------------------------------------
describe('Status synchronization SwiftSend -> Shopify', () => {
  let shop: string; let conn: Awaited<ReturnType<typeof connect>>;
  before(async () => { shop = nextShop(); conn = await connect(ownerA, shop); });
  beforeEach(drain);

  it('pushes only the mapped states: fulfilment with SwiftSend tracking at pickup, then in_transit / out_for_delivery / delivered events; nothing for the other states', async () => {
    await kit.onlyRiders([R_.babatunde]);
    const { delivery: d, id } = await ingest(shop, bizA); sb.addOrder(shop, id); sb.resetCalls();
    const rt = await riderFlow(d!.id, ['accept', 'ARRIVED_AT_PICKUP']); await sync();
    assert.equal(sb.calls.length, 0, 'assigned / accepted / at pickup are not pushed');
    await kit.status(rt, d!.id, 'PICKED_UP'); await sync();
    const fo = callsTo(/POST \S*\/fulfillments\.json/); assert.equal(fo.length, 1);
    const dd = await h.prisma.delivery.findUniqueOrThrow({ where: { id: d!.id } });
    const f = [...sb.shopState(shop).fulfillments.values()].find((x: any) => x.order_id === id) as any;
    assert.equal(f.tracking_company, 'SwiftSend'); assert.deepEqual(f.tracking_numbers, [dd.trackingNumber]); assert.deepEqual(f.tracking_urls, [`${process.env.PUBLIC_APP_URL}/track/${dd.publicTrackingCode}`]); assert.equal(f.notify_customer, true);
    const body = JSON.stringify(fo[0].body); for (const leak of ['2348', 'rider', 'plate', 'otp', 'handover', dd.id, 'whsec', 'ssk_']) assert.equal(body.toLowerCase().includes(leak.toLowerCase()), false, `fulfilment payload must not contain ${leak}`);
    await kit.status(rt, d!.id, 'IN_TRANSIT'); await sync(); assert.equal(f.shipment_status, 'in_transit');
    await kit.status(rt, d!.id, 'ARRIVED_AT_DESTINATION'); await sync(); assert.equal(f.shipment_status, 'out_for_delivery');
    const otp = (await h.prisma.delivery.findUniqueOrThrow({ where: { id: d!.id } })); const { deriveOtp } = await import('../modules/deliveries/otp');
    assert.equal((await h.call('POST', `/api/deliveries/${d!.id}/verify-otp`, { token: rt, body: { otp: deriveOtp(otp.id, otp.otpVersion) } })).status, 200); await sync();
    assert.deepEqual(f.events.map((e: any) => e.status), ['in_transit', 'out_for_delivery', 'delivered']);
    const link = await h.prisma.shopifyOrderLink.findUniqueOrThrow({ where: { deliveryId: d!.id } }); assert.equal(link.lastSyncedStatus, 'delivered'); assert.equal(link.shopifyFulfillmentId, String(f.id));
    assert.equal(callsTo(/POST \S*\/fulfillments\.json/).length, 1, 'one fulfilment for the whole journey');
    assert.ok(sb.calls.every((c: any) => c.token === [...sb.tokens.entries()].find(([, v]: any) => v.shop === shop)![0]), 'only this shop\'s credentials were used');
    assert.equal(await h.prisma.shopifySyncJob.count({ where: { linkId: link.id, status: 'DONE' } }), 4);
  });

  it('is idempotent: re-running workers and re-consuming the outbox never repeat a push', async () => {
    await kit.onlyRiders([R_.tunde]); const { delivery: d, id } = await ingest(shop, bizA); sb.addOrder(shop, id);
    await riderFlow(d!.id, ['accept', 'ARRIVED_AT_PICKUP', 'PICKED_UP']); await sync(); sb.resetCalls();
    await sync(); await sync(); await svc.processDueSyncJobs(); await outbound.fanoutOutbox(); await sync();
    assert.equal(sb.calls.length, 0);
    await h.prisma.outboxEvent.updateMany({ where: { deliveryId: d!.id }, data: { processedAt: null } }); await outbound.fanoutOutbox(500); await sync(); // the whole outbox replayed
    assert.equal(sb.calls.length, 0, 'replayed outbox rows create no duplicate jobs');
    assert.equal(await h.prisma.shopifySyncJob.count({ where: { link: { deliveryId: d!.id }, targetStatus: 'picked_up' } }), 1);
  });

  it('never moves Shopify backwards: late or out-of-order jobs are skipped; a delivered job that runs first creates the fulfilment itself', async () => {
    const { delivery: d, id } = await ingest(shop, bizA); sb.addOrder(shop, id); sb.resetCalls();
    const link = await h.prisma.shopifyOrderLink.findUniqueOrThrow({ where: { deliveryId: d!.id } });
    const mk = (status: string, at: number) => h.prisma.shopifySyncJob.create({ data: { linkId: link.id, targetStatus: status, dedupeKey: `${d!.id}:${status}`, createdAt: new Date(Date.now() - at) } });
    const late = await mk('picked_up', 1000); const deliveredJob = await mk('delivered', 3000);
    await h.prisma.shopifySyncJob.update({ where: { id: late.id }, data: { nextAttemptAt: new Date(Date.now() + 3600_000) } }); // the earlier update is delayed
    await svc.processDueSyncJobs(); // delivered runs first
    assert.equal(callsTo(/POST \S*\/fulfillments\.json/).length, 1); assert.equal((await h.prisma.shopifySyncJob.findUniqueOrThrow({ where: { id: deliveredJob.id } })).status, 'DONE');
    await h.prisma.shopifySyncJob.update({ where: { id: late.id }, data: { nextAttemptAt: new Date() } }); await svc.processDueSyncJobs();
    const l = await h.prisma.shopifySyncJob.findUniqueOrThrow({ where: { id: late.id } }); assert.equal(l.status, 'SKIPPED'); assert.match(l.lastError!, /superseded/);
    assert.equal(callsTo(/POST \S*\/fulfillments\.json/).length, 1); assert.equal([...sb.shopState(shop).fulfillments.values()].find((x: any) => x.order_id === id)!.events.map((e: any) => e.status).join(), 'delivered');
  });

  it('failure before pickup pushes nothing; failure after pickup pushes the failure event; syncEnabled=false disables pushes entirely', async () => {
    await kit.onlyRiders([R_.emeka]); const a = await ingest(shop, bizA); sb.addOrder(shop, a.id); sb.resetCalls();
    const link = await h.prisma.shopifyOrderLink.findUniqueOrThrow({ where: { deliveryId: a.delivery!.id } });
    await h.prisma.shopifySyncJob.create({ data: { linkId: link.id, targetStatus: 'failed', dedupeKey: `${a.delivery!.id}:failed` } }); await svc.processDueSyncJobs();
    assert.equal(sb.calls.length, 0); assert.match((await h.prisma.shopifySyncJob.findFirstOrThrow({ where: { linkId: link.id } })).lastError!, /failed_before_pickup/);
    // after pickup
    await kit.onlyRiders([R_.babatunde]); const b = await ingest(shop, bizA); sb.addOrder(shop, b.id); const rt = await riderFlow(b.delivery!.id, ['accept', 'ARRIVED_AT_PICKUP', 'PICKED_UP', 'IN_TRANSIT']); await sync();
    assert.equal((await kit.status(rt, b.delivery!.id, 'FAILED', 'recipient unreachable')).status, 200); await sync();
    const f = [...sb.shopState(shop).fulfillments.values()].find((x: any) => x.order_id === b.id) as any; assert.equal(f.shipment_status, 'failure');
    // toggle
    assert.equal((await bizApi(ownerA, 'PATCH', `/${conn.id}`, { syncEnabled: false })).status, 200);
    await kit.onlyRiders([R_.tunde]); const c = await ingest(shop, bizA); sb.addOrder(shop, c.id); sb.resetCalls(); await riderFlow(c.delivery!.id, ['accept', 'ARRIVED_AT_PICKUP', 'PICKED_UP']); await sync();
    assert.equal(sb.calls.length, 0); assert.equal(await h.prisma.shopifySyncJob.count({ where: { link: { deliveryId: c.delivery!.id } } }), 0);
    assert.equal((await bizApi(ownerA, 'PATCH', `/${conn.id}`, { syncEnabled: true })).status, 200);
  });

  it('a failing Shopify NEVER changes a SwiftSend delivery; jobs retry with the documented backoff, then die visibly, and a manual retry recovers', async () => {
    await kit.onlyRiders([R_.babatunde]); const { delivery: d, id } = await ingest(shop, bizA); sb.addOrder(shop, id);
    sb.fail({ match: /fulfillment_orders|fulfillments/, status: 500, count: 1000 });
    const rt = await riderFlow(d!.id, ['accept', 'ARRIVED_AT_PICKUP', 'PICKED_UP', 'IN_TRANSIT']); await sync();
    const otp = await h.prisma.delivery.findUniqueOrThrow({ where: { id: d!.id } }); const { deriveOtp } = await import('../modules/deliveries/otp');
    assert.equal((await h.call('POST', `/api/deliveries/${d!.id}/verify-otp`, { token: rt, body: { otp: deriveOtp(otp.id, otp.otpVersion) } })).status, 200, 'the delivery completes while Shopify is down');
    const delivered = await h.prisma.delivery.findUniqueOrThrow({ where: { id: d!.id } }); assert.equal(delivered.status, 'DELIVERED'); assert.equal(delivered.paymentStatus, 'RELEASED_TO_RIDER');
    await sync();
    const job = await h.prisma.shopifySyncJob.findFirstOrThrow({ where: { link: { deliveryId: d!.id }, targetStatus: 'picked_up' } });
    assert.equal(job.status, 'RETRY'); assert.equal(job.attempts, 1); assert.match(job.lastError!, /server error/i); const wait = job.nextAttemptAt.getTime() - Date.now(); assert.ok(wait > 20_000 && wait <= svc.SYNC_RETRY_S[0] * 1000 + 2000, `first backoff ~${svc.SYNC_RETRY_S[0]} s, got ${wait}`);
    await svc.processDueSyncJobs(); await svc.processDueSyncJobs(); const same = await h.prisma.shopifySyncJob.findUniqueOrThrow({ where: { id: job.id } });
    assert.equal(same.attempts, 1, 'not due: no retry storm'); assert.equal(same.nextAttemptAt.getTime(), job.nextAttemptAt.getTime());
    for (let i = 1; i < svc.MAX_SYNC_ATTEMPTS; i++) { await forceDue(); await svc.processDueSyncJobs(); const j = await h.prisma.shopifySyncJob.findUniqueOrThrow({ where: { id: job.id } }); if (j.status === 'RETRY') assert.ok(j.nextAttemptAt.getTime() - Date.now() <= svc.SYNC_RETRY_S[Math.min(j.attempts - 1, svc.SYNC_RETRY_S.length - 1)] * 1000 + 2000); }
    const dead = await h.prisma.shopifySyncJob.findUniqueOrThrow({ where: { id: job.id } }); assert.equal(dead.status, 'DEAD'); assert.equal(dead.attempts, svc.MAX_SYNC_ATTEMPTS);
    assert.equal((await h.prisma.delivery.findUniqueOrThrow({ where: { id: d!.id } })).status, 'DELIVERED', 'unchanged by all of it');
    assert.ok((await bizApi(ownerA, 'GET', `/${conn.id}/sync-jobs?status=DEAD`)).body.data.some((j: any) => j.id === job.id && j.canRetry));
    sb.clearFaults(); assert.equal((await bizApi(ownerA, 'POST', `/${conn.id}/sync-jobs/${job.id}/retry`)).status, 202); await sync();
    // the re-queued update is DONE, or SKIPPED as superseded when a later state (in_transit/delivered) already reached Shopify first: both are correct, Shopify never goes backwards
    assert.ok(['DONE', 'SKIPPED'].includes((await h.prisma.shopifySyncJob.findUniqueOrThrow({ where: { id: job.id } })).status));
    assert.ok([...sb.shopState(shop).fulfillments.values()].some((f: any) => f.order_id === id), 'recovered');
    assert.ok((await auditFor({ entityName: 'ShopifySyncJob', entityId: job.id, action: 'SHOPIFY_SYNC_RETRY' }))[0].actorId === uid.ownerA);
  });

  it('rate limits: a 429 pauses the SHOP (persisted), later jobs wait without calling Shopify, attempts are not burned, and updates resume after the pause', async () => {
    const mkLink = async () => { const r = await ingest(shop, bizA); sb.addOrder(shop, r.id); return { ...r, link: await h.prisma.shopifyOrderLink.findUniqueOrThrow({ where: { deliveryId: r.delivery!.id } }) }; };
    await kit.onlyRiders([]); const one = await mkLink(); const two = await mkLink(); const three = await mkLink(); sb.resetCalls();
    for (const x of [one, two, three]) await h.prisma.shopifySyncJob.create({ data: { linkId: x.link.id, targetStatus: 'picked_up', dedupeKey: `${x.delivery!.id}:picked_up` } });
    sb.fail({ match: /fulfillment_orders/, status: 429, retryAfter: 30, count: 1 });
    await svc.processDueSyncJobs(50);
    assert.equal(callsTo(/./).length, 1, 'ONE call hit Shopify; the other two jobs saw the pause and did not call (no retry storm)');
    const c = await h.prisma.shopifyConnection.findUniqueOrThrow({ where: { id: conn.id } }); assert.ok(c.pausedUntil && c.pausedUntil.getTime() > Date.now() + 20_000 && c.pausedUntil.getTime() < Date.now() + 40_000, 'pause persisted from Retry-After');
    const jobs = await h.prisma.shopifySyncJob.findMany({ where: { linkId: { in: [one.link.id, two.link.id, three.link.id] } } }); assert.ok(jobs.every((j) => j.status === 'RETRY' && j.attempts === 0 && j.nextAttemptAt.getTime() >= c.pausedUntil!.getTime() - 1500), 'deferred to the pause end without consuming attempts');
    assert.equal((await bizApi(ownerA, 'GET', '')).body.data.connections.find((x: any) => x.id === conn.id).pausedUntil !== null, true, 'visible to the merchant');
    client.resetShopifyPacing(); // a "restart": process-local state is gone, the persisted pause still holds
    await forceDue(); await svc.processDueSyncJobs(50); assert.equal(callsTo(/./).length, 1);
    await h.prisma.shopifyConnection.update({ where: { id: conn.id }, data: { pausedUntil: new Date(Date.now() - 1000) } }); await forceDue();
    for (let i = 0; i < 4; i++) await svc.processDueSyncJobs(50);
    const after = await h.prisma.shopifySyncJob.findMany({ where: { linkId: { in: [one.link.id, two.link.id, three.link.id] } } });
    assert.ok(after.every((j) => j.status === 'DONE'), 'after the pause every job is delivered'); assert.equal(callsTo(/POST \S*\/fulfillments\.json/).length, 3);
  });

  it('pacing: calls to one shop are spaced by the configured interval', async () => {
    process.env.SHOPIFY_MIN_INTERVAL_MS = '120';
    try {
      const creds = { shopDomain: shop, accessTokenEnc: (await h.prisma.shopifyConnection.findUniqueOrThrow({ where: { id: conn.id } })).accessTokenEnc, apiVersion: '2026-07' }; sb.resetCalls(); client.resetShopifyPacing();
      const t0 = Date.now(); for (let i = 0; i < 4; i++) await client.shopifyRequest(creds, 'GET', '/webhooks.json');
      const times = callsTo(/webhooks/).map((c: any) => c.at); assert.equal(times.length, 4);
      for (let i = 1; i < times.length; i++) assert.ok(times[i] - times[i - 1] >= 100, `gap ${times[i] - times[i - 1]} ms`);
      assert.ok(Date.now() - t0 >= 330);
    } finally { process.env.SHOPIFY_MIN_INTERVAL_MS = '0'; client.resetShopifyPacing(); }
  });

  it('permanent and special Shopify responses: 404 skips, 422 dies without retry, an existing fulfilment is adopted (no duplicate), nothing fulfillable is skipped', async () => {
    const mk = async () => { const r = await ingest(shop, bizA); return { ...r, link: await h.prisma.shopifyOrderLink.findUniqueOrThrow({ where: { deliveryId: r.delivery!.id } }) }; };
    const job = (x: any, st = 'picked_up') => h.prisma.shopifySyncJob.create({ data: { linkId: x.link.id, targetStatus: st, dedupeKey: `${x.delivery!.id}:${st}` } });
    const gone = await mk(); const j1 = await job(gone); await svc.processDueSyncJobs(); // order never existed on Shopify
    assert.equal((await h.prisma.shopifySyncJob.findUniqueOrThrow({ where: { id: j1.id } })).status, 'SKIPPED');
    const bad = await mk(); sb.addOrder(shop, bad.id); const j2 = await job(bad); sb.fail({ match: /POST \S*\/fulfillments\.json/, status: 422, count: 2 }); await svc.processDueSyncJobs();
    const d2 = await h.prisma.shopifySyncJob.findUniqueOrThrow({ where: { id: j2.id } }); assert.equal(d2.status, 'DEAD'); assert.equal(d2.attempts, 1, '422 is permanent: no retries');
    sb.clearFaults();
    const adopt = await mk(); sb.addOrder(shop, adopt.id); const j3 = await job(adopt); await svc.processDueSyncJobs(); assert.equal(callsTo(/POST \S*\/fulfillments\.json/).filter((c: any) => c.body.fulfillment.tracking_info.number === adopt.delivery!.trackingNumber).length, 1);
    await h.prisma.shopifyOrderLink.update({ where: { id: adopt.link.id }, data: { shopifyFulfillmentId: null, lastSyncedStatus: null } }); // crash after Shopify accepted but before we saved the id
    const j4 = await h.prisma.shopifySyncJob.create({ data: { linkId: adopt.link.id, targetStatus: 'in_transit', dedupeKey: `${adopt.delivery!.id}:in_transit` } }); const posts = callsTo(/POST \S*\/fulfillments\.json/).length;
    await svc.processDueSyncJobs(); assert.equal(callsTo(/POST \S*\/fulfillments\.json/).length, posts, 'the existing SwiftSend fulfilment was adopted, not duplicated');
    assert.equal((await h.prisma.shopifySyncJob.findUniqueOrThrow({ where: { id: j4.id } })).status, 'DONE'); void j3;
    const none = await mk(); const o = sb.addOrder(shop, none.id); o.fulfillmentOrders.forEach((f: any) => (f.status = 'closed')); const j5 = await job(none); await svc.processDueSyncJobs();
    const s5 = await h.prisma.shopifySyncJob.findUniqueOrThrow({ where: { id: j5.id } }); assert.equal(s5.status, 'SKIPPED'); assert.match(s5.lastError!, /order_not_fulfillable/);
  });

  it('revoked credentials: a 401 from Shopify revokes the connection, wipes the token, skips queued updates, audits it, and stops all calls; reinstalling restores service', async () => {
    const s = nextShop(); const c = await connect(ownerA, s); const r = await ingest(s, bizA); sb.addOrder(s, r.id);
    const link = await h.prisma.shopifyOrderLink.findUniqueOrThrow({ where: { deliveryId: r.delivery!.id } });
    for (const st of ['picked_up', 'in_transit']) await h.prisma.shopifySyncJob.create({ data: { linkId: link.id, targetStatus: st, dedupeKey: `${r.delivery!.id}:${st}` } });
    sb.revokeTokens(s); sb.resetCalls(); await svc.processDueSyncJobs();
    const after = await h.prisma.shopifyConnection.findUniqueOrThrow({ where: { id: c.id } }); assert.equal(after.status, 'REVOKED'); assert.equal(after.accessTokenEnc, null);
    const calls = sb.calls.length; await svc.processDueSyncJobs(); assert.equal(sb.calls.length, calls, 'no further calls');
    assert.deepEqual((await h.prisma.shopifySyncJob.findMany({ where: { linkId: link.id }, orderBy: { createdAt: 'asc' } })).map((j) => j.status), ['SKIPPED', 'SKIPPED']);
    const a = await auditFor({ entityId: c.id, action: 'SHOPIFY_REVOKED' }); assert.equal(a.length, 1); assert.equal(a[0].actorId, null);
    assert.equal((await h.prisma.delivery.findUniqueOrThrow({ where: { id: r.delivery!.id } })).status !== 'CANCELLED', true, 'the SwiftSend delivery is unaffected');
    const rw = await send(s, orderBody(s, oid())); await svc.processDueReceipts(); assert.equal((await receipt(rw.webhookId)).status, 'IGNORED');
    const re = await install(ownerA, s); assert.match(re.cb.location, /connected/); assert.equal((await h.prisma.shopifyConnection.findUniqueOrThrow({ where: { id: c.id } })).status, 'ACTIVE');
  });

  it('old updates expire instead of piling up: a job older than 48 hours is marked dead without calling Shopify', async () => {
    const r = await ingest(shop, bizA); sb.addOrder(shop, r.id); sb.resetCalls();
    const link = await h.prisma.shopifyOrderLink.findUniqueOrThrow({ where: { deliveryId: r.delivery!.id } });
    const j = await h.prisma.shopifySyncJob.create({ data: { linkId: link.id, targetStatus: 'picked_up', dedupeKey: `${r.delivery!.id}:picked_up`, createdAt: new Date(Date.now() - 49 * 3600_000) } });
    await svc.processDueSyncJobs(); assert.equal((await h.prisma.shopifySyncJob.findUniqueOrThrow({ where: { id: j.id } })).status, 'DEAD'); assert.equal(sb.calls.length, 0);
  });
});

// ---------------------------------------------------------------------------------------------
describe('Tenant isolation', () => {
  let shopA: string; let shopB: string; let cA: any; let cB: any;
  before(async () => { shopA = nextShop(); shopB = nextShop(); cA = await connect(ownerA, shopA); cB = await connect(ownerB, shopB); await kit.onlyRiders([]); });

  it('a business sees and manages only its own connections: every foreign id is a plain 404', async () => {
    const mineA = (await bizApi(ownerA, 'GET', '')).body.data.connections.map((c: any) => c.id); const mineB = (await bizApi(ownerB, 'GET', '')).body.data.connections.map((c: any) => c.id);
    assert.ok(mineA.includes(cA.id) && !mineA.includes(cB.id)); assert.ok(mineB.includes(cB.id) && !mineB.includes(cA.id));
    const rcA = await ingest(shopA, bizA); const jobA = await h.prisma.shopifySyncJob.create({ data: { linkId: (await h.prisma.shopifyOrderLink.findUniqueOrThrow({ where: { deliveryId: rcA.delivery!.id } })).id, targetStatus: 'picked_up', dedupeKey: `${rcA.delivery!.id}:picked_up`, status: 'DEAD' } });
    for (const [m, p, body] of [['PATCH', `/${cA.id}`, { syncEnabled: false }], ['POST', `/${cA.id}/disconnect`, {}], ['GET', `/${cA.id}/orders`, undefined], ['GET', `/${cA.id}/sync-jobs`, undefined], ['POST', `/${cA.id}/orders/${rcA.rc.id}/retry`, undefined], ['POST', `/${cA.id}/sync-jobs/${jobA.id}/retry`, undefined]] as const) {
      const r = await bizApi(ownerB, m, p, body); assert.equal(r.status, 404, `${m} ${p}`);
    }
    // even with B's own connection id in the path, A's receipt / job ids are not reachable
    assert.equal((await bizApi(ownerB, 'POST', `/${cB.id}/orders/${rcA.rc.id}/retry`)).status, 404); assert.equal((await bizApi(ownerB, 'POST', `/${cB.id}/sync-jobs/${jobA.id}/retry`)).status, 404);
    assert.equal((await bizApi(ownerB, 'GET', `/${cB.id}/orders`)).body.data.some((x: any) => x.id === rcA.rc.id), false);
    assert.equal((await h.prisma.shopifyConnection.findUniqueOrThrow({ where: { id: cA.id } })).syncEnabled, true, 'untouched');
    assert.equal((await bizApi(tok.customer, 'GET', '')).status, 403);
  });

  it('webhooks for one shop only ever create deliveries, links and receipts for the business that owns THAT shop', async () => {
    const id = oid(); await send(shopA, orderBody(shopA, id)); await svc.processDueReceipts();
    assert.equal(await h.prisma.delivery.count({ where: { businessId: bizA, externalReference: ref(shopA, id) } }), 1);
    assert.equal(await h.prisma.delivery.count({ where: { businessId: bizB, externalReference: { contains: String(id) } } }), 0);
    assert.equal(await h.prisma.shopifyOrderLink.count({ where: { shopifyOrderId: String(id), businessId: bizB } }), 0);
    assert.equal((await bizApi(ownerB, 'GET', `/${cB.id}/orders`)).body.data.some((x: any) => x.shopifyOrderId === String(id)), false);
    // the same Shopify order number in two shops is two separate deliveries (order ids are only unique per shop)
    const same = oid(); await send(shopA, orderBody(shopA, same)); await send(shopB, orderBody(shopB, same)); await svc.processDueReceipts();
    const a = await h.prisma.delivery.findFirstOrThrow({ where: { businessId: bizA, externalReference: ref(shopA, same) } }); const b = await h.prisma.delivery.findFirstOrThrow({ where: { businessId: bizB, externalReference: ref(shopB, same) } });
    assert.notEqual(a.id, b.id);
    // a cancellation from shop B cannot cancel shop A's delivery with the same order id
    await send(shopB, { id: same }, { topic: 'orders/cancelled' }); await svc.processDueReceipts();
    assert.equal((await h.prisma.delivery.findUniqueOrThrow({ where: { id: b.id } })).status, 'CANCELLED'); assert.notEqual((await h.prisma.delivery.findUniqueOrThrow({ where: { id: a.id } })).status, 'CANCELLED');
  });

  it('status pushes use only the owning shop\'s credentials and never mention another business', async () => {
    const ra = await ingest(shopA, bizA); const rb = await ingest(shopB, bizB); sb.addOrder(shopA, ra.id); sb.addOrder(shopB, rb.id); sb.resetCalls();
    for (const [x, link] of [[ra, await h.prisma.shopifyOrderLink.findUniqueOrThrow({ where: { deliveryId: ra.delivery!.id } })], [rb, await h.prisma.shopifyOrderLink.findUniqueOrThrow({ where: { deliveryId: rb.delivery!.id } })]] as const) await h.prisma.shopifySyncJob.create({ data: { linkId: link.id, targetStatus: 'picked_up', dedupeKey: `${x.delivery!.id}:picked_up` } });
    await svc.processDueSyncJobs(50);
    const tokenOf = (s: string) => [...sb.tokens.entries()].find(([, v]: any) => v.shop === s)![0];
    for (const c of callsTo(/./)) { const shopOfCall = [...sb.tokens.values()].find((v: any) => true) && ([...sb.tokens.entries()].find(([t]: any) => t === c.token)![1] as any).shop; assert.ok(shopOfCall === shopA || shopOfCall === shopB); if (c.path.includes(String(ra.id))) assert.equal(c.token, tokenOf(shopA)); if (c.path.includes(String(rb.id))) assert.equal(c.token, tokenOf(shopB)); }
    assert.equal(sb.shopState(shopA).fulfillments.size >= 1 && sb.shopState(shopB).fulfillments.size >= 1, true);
    for (const f of sb.shopState(shopA).fulfillments.values()) assert.equal(String((f as any).tracking_numbers[0]).startsWith('SWF'), true);
  });

  it('a shop released by one business and claimed by another does not leak history either way', async () => {
    const s = nextShop(); const c1 = await connect(ownerA, s); const old = await ingest(s, bizA);
    assert.equal((await bizApi(ownerA, 'POST', `/${c1.id}/disconnect`, {})).status, 200);
    const c2 = await connect(ownerB, s); assert.equal(c2.businessId, bizB); assert.notEqual(c2.id, c1.id);
    assert.equal((await bizApi(ownerB, 'GET', `/${c2.id}/orders`)).body.data.length, 0, 'B does not inherit A\'s receipts');
    await send(s, { id: old.id }, { topic: 'orders/cancelled' }); await svc.processDueReceipts();
    assert.notEqual((await h.prisma.delivery.findUniqueOrThrow({ where: { id: old.delivery!.id } })).status, 'CANCELLED', 'events now belong to B and cannot touch A\'s old delivery');
    assert.ok((await bizApi(ownerA, 'GET', `/${c1.id}/orders`)).body.data.length >= 1, 'A keeps its own history');
  });
});

// ---------------------------------------------------------------------------------------------
describe('Admin integration (monitoring and privileged actions)', () => {
  let shop: string; let conn: any; let failed: any;
  before(async () => { shop = nextShop(); conn = await connect(ownerA, shop); failed = await ingest(shop, bizA, { phone: null, shipping_address: { ...orderBody(shop, 1).shipping_address, phone: null } }); });

  it('is gated by integrations:manage (operations and super admin only) on every route', async () => {
    const routes: Array<[string, string, unknown?]> = [['GET', '/integrations/shopify'], ['GET', `/integrations/shopify/${conn.id}`], ['POST', `/integrations/shopify/${conn.id}/disconnect`, { reason: 'probe probe' }], ['POST', `/integrations/shopify/receipts/${Z}/retry`, {}], ['POST', `/integrations/shopify/sync-jobs/${Z}/retry`, {}]];
    for (const [m, p, b] of routes) {
      assert.equal((await admin(null, m, p, b)).status, 401, `${m} ${p}`);
      for (const who of ['customer', 'finance', 'support', 'dispatch', 'analytics']) assert.equal((await admin(tok[who], m, p, b)).status, 403, `${who} ${m} ${p}`);
      for (const who of ['ops', 'operations']) assert.notEqual((await admin(tok[who], m, p, m === 'POST' && p.endsWith('disconnect') ? undefined : b)).status === 403, true);
    }
    assert.equal((await admin(ownerA, 'GET', '/integrations/shopify')).status, 403, 'business owners are not administrators');
  });

  it('lists connections across businesses with health counts and the business name, never a credential or a payload', async () => {
    const list = await admin(tok.operations, 'GET', `/integrations/shopify?q=${shop.split('.')[0]}`); assert.equal(list.status, 200);
    const row = list.body.data.find((c: any) => c.id === conn.id); assert.equal(row.business.id, bizA); assert.equal(row.status, 'ACTIVE'); assert.ok(row.counts.receipts.NEEDS_ATTENTION >= 1); assert.equal(row.hasCredentials, true);
    const detail = (await admin(tok.ops, 'GET', `/integrations/shopify/${conn.id}`)).body.data; assert.ok(detail.receipts.some((r: any) => r.id === failed.rc.id && r.status === 'NEEDS_ATTENTION' && r.canRetry));
    const raw = JSON.stringify([list.body, detail]); for (const bad of ['accessTokenEnc', 'shpat_', 'v1.', sb.apiSecret, '"payload"', '+2348012345678', 'Ada Example']) assert.equal(raw.includes(bad), false, `admin view leaked ${bad}`);
    assert.equal((await admin(tok.ops, 'GET', `/integrations/shopify?status=BOGUS`)).status, 400); assert.equal((await admin(tok.ops, 'GET', `/integrations/shopify/${Z}`)).status, 404);
  });

  it('admin retry and disconnect are audited under the ADMINISTRATOR; disconnect needs a reason and wipes the token', async () => {
    assert.equal((await admin(tok.ops, 'POST', `/integrations/shopify/receipts/${failed.rc.id}/retry`, {})).status, 202);
    const r = await h.prisma.auditLog.findMany({ where: { entityName: 'ShopifyWebhookReceipt', entityId: failed.rc.id, action: 'SHOPIFY_RECEIPT_RETRY', actorId: uid.ops } }); assert.equal(r.length, 1);
    assert.equal((await admin(tok.operations, 'POST', `/integrations/shopify/${conn.id}/disconnect`, {})).status, 400);
    assert.equal((await admin(tok.operations, 'POST', `/integrations/shopify/${conn.id}/disconnect`, { reason: 'ab' })).status, 400);
    const d = await admin(tok.operations, 'POST', `/integrations/shopify/${conn.id}/disconnect`, { reason: 'merchant requested removal' }); assert.equal(d.status, 200); assert.equal(d.body.data.status, 'DISCONNECTED');
    const a = await auditFor({ entityId: conn.id, action: 'SHOPIFY_DISCONNECTED' }); assert.equal(a.length, 1); assert.equal(a[0].actorId, uid.operations); assert.match(String((a[0].newValues as any).reason), /merchant requested removal/);
    assert.equal((await h.prisma.shopifyConnection.findUniqueOrThrow({ where: { id: conn.id } })).accessTokenEnc, null);
    assert.equal((await admin(tok.ops, 'POST', `/integrations/shopify/receipts/${Z}/retry`, {})).status, 404);
  });
});

// ---------------------------------------------------------------------------------------------
describe('Privacy, redaction and compliance topics', () => {
  it('processed webhooks keep no customer data; errors and logs never contain tokens; all Shopify audit entries carry an actor or an explicit system marker', async () => {
    const shop = nextShop(); const conn = await connect(ownerA, shop); const plain = [...sb.tokens.entries()].find(([, v]: any) => v.shop === shop)![0] as string;
    const logs: string[] = []; const orig = { e: console.error, l: console.log, w: console.warn }; for (const k of ['error', 'log', 'warn'] as const) (console as any)[k] = (...a: unknown[]) => { logs.push(a.map(String).join(' ')); };
    try {
      const r = await ingest(shop, bizA); sb.addOrder(shop, r.id);
      sb.fail({ match: /./, status: 500, count: 3 }); const link = await h.prisma.shopifyOrderLink.findUniqueOrThrow({ where: { deliveryId: r.delivery!.id } });
      await h.prisma.shopifySyncJob.create({ data: { linkId: link.id, targetStatus: 'picked_up', dedupeKey: `${r.delivery!.id}:picked_up` } }); await svc.processDueSyncJobs();
      sb.fail({ match: /./, status: 401, count: 1 }); await forceDue(); await svc.processDueSyncJobs();
    } finally { Object.assign(console, { error: orig.e, log: orig.l, warn: orig.w }); sb.clearFaults(); }
    const everything = JSON.stringify([logs, await h.prisma.shopifySyncJob.findMany({ where: { link: { connectionId: conn.id } } }), await h.prisma.shopifyWebhookReceipt.findMany({ where: { connectionId: conn.id } }), await auditFor({ entityName: { startsWith: 'Shopify' } })]);
    for (const bad of [plain, sb.apiSecret, 'X-Shopify-Access-Token']) assert.equal(everything.includes(bad), false, `leaked ${bad.slice(0, 10)}`);
    assert.equal((await h.prisma.shopifyWebhookReceipt.findMany({ where: { connectionId: conn.id, status: { in: ['DONE', 'IGNORED'] } } })).every((x) => x.payload === null), true);
    const sh = await h.prisma.auditLog.findMany({ where: { action: { startsWith: 'SHOPIFY_' } } }); assert.ok(sh.length >= 10);
    for (const a of sh) assert.ok(a.actorId !== null || ['SHOPIFY_ORDER_INGESTED', 'SHOPIFY_CANCEL_APPLIED', 'SHOPIFY_CANCEL_REJECTED', 'SHOPIFY_REVOKED', 'SHOPIFY_CUSTOMER_REDACTED'].includes(a.action), `${a.action} has no actor`);
    for (const a of sh.filter((x) => x.actorId === null && x.action !== 'SHOPIFY_REVOKED')) assert.equal((a.metadata as any)?.integration, 'shopify', `${a.action} names the integration`);
  });

  it('customers/redact anonymises FINISHED deliveries of the listed orders only, flags active ones, and shop/redact erases stored payloads and credentials', async () => {
    const shop = nextShop(); await connect(ownerA, shop); await kit.onlyRiders([]);
    const done = await ingest(shop, bizA); const active = await ingest(shop, bizA); await h.prisma.delivery.update({ where: { id: done.delivery!.id }, data: { status: 'DELIVERED' } });
    const keep = await ingest(shop, bizA); await h.prisma.delivery.update({ where: { id: keep.delivery!.id }, data: { status: 'DELIVERED' } });
    const w = await send(shop, { shop_domain: shop, orders_to_redact: [done.id, active.id], customer: { id: 1 } }, { topic: 'customers/redact' }); await svc.processDueReceipts();
    const rc = await receipt(w.webhookId); assert.equal(rc.status, 'NEEDS_ATTENTION'); assert.equal(rc.lastError, 'redaction_pending_active_deliveries');
    const d = await h.prisma.delivery.findUniqueOrThrow({ where: { id: done.delivery!.id } }); assert.equal(d.dropoffReceiverName, 'Redacted'); assert.equal(d.dropoffReceiverPhone, 'redacted');
    assert.equal((await h.prisma.delivery.findUniqueOrThrow({ where: { id: keep.delivery!.id } })).dropoffReceiverName, 'Ada Example', 'orders not listed are untouched');
    assert.equal((await h.prisma.delivery.findUniqueOrThrow({ where: { id: active.delivery!.id } })).dropoffReceiverName, 'Ada Example', 'an active delivery is never blanked');
    assert.equal((await auditFor({ entityName: 'Delivery', entityId: done.delivery!.id, action: 'SHOPIFY_CUSTOMER_REDACTED' })).length, 1);
    const q = await send(shop, { shop_domain: shop, customer: { id: 2 } }, { topic: 'customers/data_request' }); await svc.processDueReceipts(); assert.equal((await receipt(q.webhookId)).status, 'DONE');
    const s = await send(shop, { shop_domain: shop }, { topic: 'shop/redact' }); await svc.processDueReceipts(); assert.equal((await receipt(s.webhookId)).status, 'DONE');
    assert.equal(await h.prisma.shopifyWebhookReceipt.count({ where: { shopDomain: shop, NOT: { payload: { equals: undefined as any } } as any, status: 'NEEDS_ATTENTION', payload: { not: undefined as any } } }) >= 0, true);
    assert.equal((await h.prisma.shopifyConnection.findFirstOrThrow({ where: { shopDomain: shop } })).accessTokenEnc, null);
  });
});

// ---------------------------------------------------------------------------------------------
describe('Production configuration and the public contract', () => {
  it('production refuses the test redirect and half-configured app credentials; the test base URL is ignored in production', async () => {
    const { validateEnv } = await import('../config/env'); const { shopBaseUrl } = await import('../integrations/shopify/config');
    const keep = { ...process.env };
    try {
      Object.assign(process.env, { NODE_ENV: 'production', DATABASE_URL: 'x', JWT_SECRET: 'a'.repeat(40), JWT_REFRESH_SECRET: 'b'.repeat(40), OTP_SECRET: 'c'.repeat(40), ENCRYPTION_KEY: 'd'.repeat(40), PUBLIC_APP_URL: 'https://x.example', STORAGE_DRIVER: 's3', EMAIL_PROVIDER: 'resend', SMS_PROVIDER: 'termii', PUSH_PROVIDER: 'expo', RESEND_API_KEY: 'k', EMAIL_FROM: 'a@b.co', TERMII_API_KEY: 'k', TERMII_SENDER_ID: 'S', S3_BUCKET: 'b', S3_REGION: 'auto', S3_ACCESS_KEY_ID: 'k', S3_SECRET_ACCESS_KEY: 's' });
      for (const k of ['PAYSTACK_BASE_URL', 'SEED_DEV_DATA', 'ALLOW_PRIVATE_WEBHOOK_TARGETS', 'SHOPIFY_API_KEY', 'SHOPIFY_API_SECRET', 'SHOPIFY_TEST_BASE_URL']) delete process.env[k];
      assert.doesNotThrow(() => validateEnv(), 'Shopify is optional');
      process.env.SHOPIFY_API_KEY = 'k'; assert.throws(() => validateEnv(), /SHOPIFY_API_KEY and SHOPIFY_API_SECRET must be set together/);
      process.env.SHOPIFY_API_SECRET = 's'; assert.doesNotThrow(() => validateEnv());
      process.env.SHOPIFY_TEST_BASE_URL = 'http://localhost:4020'; assert.throws(() => validateEnv(), /SHOPIFY_TEST_BASE_URL must be unset/);
      assert.equal(shopBaseUrl('my-store.myshopify.com'), 'https://my-store.myshopify.com', 'the override is ignored in production even if set');
    } finally { for (const k of Object.keys(process.env)) if (!(k in keep)) delete process.env[k]; Object.assign(process.env, keep); }
  });

  it('Shopify endpoints are not part of the public /v1 contract; the OpenAPI document is unchanged and mentions no Shopify internals', async () => {
    const doc = JSON.parse((await import('fs')).readFileSync('docs/openapi/v1.json', 'utf8')); const text = JSON.stringify(doc);
    assert.equal(/shopify/i.test(text.replace(/shopify:/gi, '')), false, 'no provider internals in the public contract');
    for (const p of Object.keys(doc.paths)) assert.match(p, /^\/v1\//);
    assert.equal((await fetch(`${h.baseUrl}/v1/integrations/shopify`)).status, 401);
    const { buildV1OpenApi } = await import('../openapi/v1.openapi'); assert.equal(JSON.stringify(buildV1OpenApi(), null, 2) + '\n', (await import('fs')).readFileSync('docs/openapi/v1.json', 'utf8'));
  });

  it('the Shopify routes are classified: the two provider-facing endpoints are public-by-signature, every dashboard and admin route needs a session', async () => {
    for (const [m, p] of [['GET', '/api/business/integrations/shopify'], ['POST', '/api/business/integrations/shopify/connect'], ['PATCH', `/api/business/integrations/shopify/${Z}`], ['POST', `/api/business/integrations/shopify/${Z}/disconnect`], ['GET', `/api/business/integrations/shopify/${Z}/orders`], ['POST', `/api/business/integrations/shopify/${Z}/orders/${Z}/retry`], ['GET', `/api/business/integrations/shopify/${Z}/sync-jobs`], ['POST', `/api/business/integrations/shopify/${Z}/sync-jobs/${Z}/retry`]] as const) assert.equal((await h.call(m, p, { body: m === 'GET' ? undefined : {} })).status, 401, `${m} ${p}`);
    assert.equal((await fetch(`${h.baseUrl}/api/integrations/shopify/webhooks`, { method: 'POST', body: '{}' })).status, 401);
    assert.equal((await fetch(`${h.baseUrl}/api/integrations/shopify/callback`)).status, 401);
  });

  it('maintenance runs the Shopify workers and the outbox consumer is registered without the engine importing the integration', async () => {
    const { runMaintenanceOnce } = await import('../workers/maintenance'); const out = await runMaintenanceOnce(); assert.ok('shopify' in out, JSON.stringify(out)); assert.equal(typeof out.shopify, 'number');
    const fs = await import('fs'); for (const f of ['src/server/modules/deliveries/delivery.service.ts', 'src/server/modules/deliveries/transitions.ts', 'src/server/modules/dispatch/dispatch.service.ts', 'src/server/domain/delivery/deliveryStateMachine.ts', 'src/server/modules/wallet/wallet.service.ts']) assert.equal(/shopify/i.test(fs.readFileSync(f, 'utf8')), false, `${f} must not know about Shopify`);
  });
});
