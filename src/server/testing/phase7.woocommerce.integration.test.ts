// Stage 7: WooCommerce integration against LOCAL WooCommerce stand-ins (scripts/woocommerce-sandbox.mjs, one instance per store).
// Real PostgreSQL, real HTTP in BOTH directions (the stand-in sends signed webhooks to the running API and the API calls the stand-in's REST API),
// real workers; only WooCommerce itself is simulated. Passing here proves our side of the contract; it does NOT prove behaviour against a real store.
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import dns from 'dns';
import { startHarness, Harness } from './harness';
import { makeKit } from './kit';
// @ts-ignore (plain .mjs)
import { createWooSandbox } from '../../../scripts/woocommerce-sandbox.mjs';

let h: Harness; let kit: ReturnType<typeof makeKit>;
let svc: typeof import('../integrations/woocommerce/woo.service');
let outbound: typeof import('../modules/webhooks/outbound');
let client: typeof import('../integrations/woocommerce/wooClient');
let adapter: typeof import('../integrations/woocommerce/woo.adapter');
let secretBox: typeof import('../config/secretBox');
let ownerA: string; let ownerB: string; let staffA: string; let bizA: string; let bizB: string;
const tok: Record<string, string> = {}; const uid: Record<string, string> = {};
const R_ = { babatunde: 'babatunde.lawal@swiftsend.test', tunde: 'tunde.adeyemi@swiftsend.test', emeka: 'emeka.okafor@swiftsend.test' };
const Z = '00000000-0000-0000-0000-000000000000';
interface Store { sb: any; ck: string; cs: string }
const stores: Store[] = [];
const envKeep = { PUBLIC_APP_URL: process.env.PUBLIC_APP_URL };

before(async () => {
  process.env.QUIET_COMMS = '1';
  h = await startHarness();
  Object.assign(process.env, { PUBLIC_APP_URL: h.baseUrl, WOOCOMMERCE_MIN_INTERVAL_MS: '0' }); // the stand-in's webhooks must reach THIS server
  const { resetRateLimits } = await import('../auth/auth.middleware');
  kit = makeKit(h, resetRateLimits);
  svc = await import('../integrations/woocommerce/woo.service');
  client = await import('../integrations/woocommerce/wooClient');
  adapter = await import('../integrations/woocommerce/woo.adapter');
  secretBox = await import('../config/secretBox');
  outbound = await import('../modules/webhooks/outbound');
  ownerA = (await h.login('merchant@swiftsend.test')).token; ownerB = (await h.login('merchant2@swiftsend.test')).token; staffA = (await h.login('staff@swiftsend.test')).token;
  for (const [k, e] of [['ops', 'ops@swiftsend.test'], ['operations', 'operations@swiftsend.test'], ['finance', 'finance@swiftsend.test'], ['support', 'support@swiftsend.test'], ['dispatch', 'dispatch@swiftsend.test'], ['analytics', 'analytics@swiftsend.test'], ['customer', 'customer@swiftsend.test']] as const) { const l = await h.login(e); tok[k] = l.token; uid[k] = l.user.id; }
  uid.ownerA = (await h.prisma.user.findUniqueOrThrow({ where: { email: 'merchant@swiftsend.test' } })).id; uid.ownerB = (await h.prisma.user.findUniqueOrThrow({ where: { email: 'merchant2@swiftsend.test' } })).id;
  bizA = (await h.prisma.business.findFirstOrThrow({ where: { user: { email: 'merchant@swiftsend.test' } } })).id; bizB = (await h.prisma.business.findFirstOrThrow({ where: { user: { email: 'merchant2@swiftsend.test' } } })).id;
  await kit.topup(ownerA, 900_000);
  await h.prisma.wallet.updateMany({ where: { businessId: bizB }, data: { balanceNgn: 900_000 } });
});
after(async () => { for (const s of stores) await s.sb.stop().catch(() => {}); if (envKeep.PUBLIC_APP_URL) process.env.PUBLIC_APP_URL = envKeep.PUBLIC_APP_URL; await h.stop(); });
beforeEach(() => { for (const s of stores) s.sb.clearFaults(); client.resetWooPacing(); svc.resetOutboundActionLimiter(); });

// ---------------------------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------------------------
let seq = 0;
async function makeStore(o: { write?: boolean } = {}): Promise<Store> {
  const sb = createWooSandbox(); await sb.start(); sb.setPing(false); const n = ++seq;
  const s = { sb, ck: `ck_t${n}aaaaaaaaaaaaaa`, cs: `cs_t${n}bbbbbbbbbbbbbb` }; sb.addKeys(s.ck, s.cs, { write: o.write ?? true }); stores.push(s); return s;
}
const PICKUP = { address: '12 Example Street, Lekki Phase 1', lat: 6.4474, lng: 3.4842, zone: 'Lekki Phase 1', contactName: 'Example Store', contactPhone: '+2348000000001' };
const bizApi = (token: string, m: string, p: string, body?: unknown) => h.call(m, `/api/business/integrations/woocommerce${p}`, { token, body });
const admin = (token: string | null, m: string, p: string, body?: unknown) => h.call(m, `/api/admin${p}`, { token: token ?? undefined, body });
const connectBody = (s: Store, over: Record<string, unknown> = {}) => ({ siteUrl: s.sb.url, consumerKey: s.ck, consumerSecret: s.cs, ...over });
async function connectStore(token: string, s: Store, settings: Record<string, unknown> | null = { pickup: PICKUP }) {
  const r = await bizApi(token, 'POST', '/connect', connectBody(s)); assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.data.webhookError, null, String(r.body.data.webhookError));
  const conn = await h.prisma.wooConnection.findFirstOrThrow({ where: { siteUrl: s.sb.url, status: 'ACTIVE' } });
  if (settings) assert.equal((await bizApi(token, 'PATCH', `/${conn.id}`, settings)).status, 200);
  return h.prisma.wooConnection.findUniqueOrThrow({ where: { id: conn.id } });
}
const secretOf = (s: Store) => s.sb.secretsOf()[0] as string;
const ref = (s: Store, id: number | string) => `woocommerce:${s.sb.url.replace('http://', '')}:${id}`;
const hookUrl = (connId: string) => `${h.baseUrl}/api/integrations/woocommerce/webhooks/${connId}`;
interface Post { topic?: string | null; sig?: string | null; secret?: string; deliveryId?: string; extra?: Record<string, string> }
/** A raw request to the webhook endpoint, signed with whatever secret the test chooses (the stand-in's independent signer). */
async function post(connId: string, raw: string, o: Post & { by?: Store } = {}) {
  const headers: Record<string, string> = { 'content-type': 'application/json', 'x-wc-webhook-delivery-id': o.deliveryId ?? crypto.randomUUID(), 'x-wc-webhook-resource': 'order', ...(o.extra ?? {}) };
  if (o.topic !== null) headers['x-wc-webhook-topic'] = o.topic ?? 'order.updated';
  const signer = (o.by ?? stores[0]).sb;
  const sig = o.sig === undefined ? signer.signWebhook(raw, o.secret ?? '') : o.sig; if (sig) headers['x-wc-webhook-signature'] = sig;
  const res = await fetch(hookUrl(connId), { method: 'POST', headers, body: raw });
  const text = await res.text(); let json: any = null; try { json = JSON.parse(text); } catch { /* */ }
  return { status: res.status, body: json };
}
const receiptsOf = (connId: string) => h.prisma.wooWebhookReceipt.findMany({ where: { connectionId: connId }, orderBy: { receivedAt: 'asc' } });
const receiptFor = (connId: string, orderId: number | string) => h.prisma.wooWebhookReceipt.findFirstOrThrow({ where: { connectionId: connId, wooOrderId: String(orderId) }, orderBy: { receivedAt: 'desc' } });
const deliveryOf = (biz: string, s: Store, id: number | string) => h.prisma.delivery.findFirst({ where: { businessId: biz, externalReference: ref(s, id) } });
const walletOf = async (biz: string) => (await h.prisma.wallet.findFirstOrThrow({ where: { businessId: biz } })).balanceNgn.toNumber();
let nextOrder = 9_000;
const oid = () => ++nextOrder;
/** The store sends the order (like WooCommerce would after a change) and the worker processes it. */
async function ingest(s: Store, conn: { id: string; businessId: string }, over: Record<string, unknown> = {}, id = oid(), topic = 'order.updated') {
  s.sb.addOrder(id, over);
  const sent = await s.sb.deliver(topic, id); assert.equal(sent.length, 1); assert.equal(sent[0].status, 200, sent[0].body);
  await svc.processDueReceipts();
  const rc = await receiptFor(conn.id, id); const delivery = await deliveryOf(conn.businessId, s, id);
  return { id, rc, delivery, sent: sent[0] };
}
async function sync(rounds = 8) { let total = 0; await outbound.fanoutOutbox(200); for (let i = 0; i < rounds; i++) total += await svc.processDueSyncJobs(50); return total; }
const forceDue = () => h.prisma.wooSyncJob.updateMany({ where: { status: 'RETRY' }, data: { nextAttemptAt: new Date() } });
/** Settles whatever earlier tests left queued so call counts in a test belong to that test alone. */
const drain = async () => { await svc.processDueReceipts(); await h.prisma.wooConnection.updateMany({ data: { pausedUntil: null } }); await forceDue(); await h.prisma.wooSyncJob.updateMany({ where: { status: 'PENDING' }, data: { nextAttemptAt: new Date() } }); await sync(); for (const s of stores) s.sb.resetCalls(); };
const callsTo = (s: Store, re: RegExp) => s.sb.calls.filter((c: any) => re.test(`${c.method} ${c.path.replace('/wp-json/wc/v3', '')}`));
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
async function deliverIt(deliveryId: string, rt: string) {
  const d = await h.prisma.delivery.findUniqueOrThrow({ where: { id: deliveryId } }); const { deriveOtp } = await import('../modules/deliveries/otp');
  assert.equal((await h.call('POST', `/api/deliveries/${deliveryId}/verify-otp`, { token: rt, body: { otp: deriveOtp(d.id, d.otpVersion) } })).status, 200);
}
const trackingUrl = (d: { publicTrackingCode: string }) => `${process.env.PUBLIC_APP_URL}/track/${d.publicTrackingCode}`;

// ---------------------------------------------------------------------------------------------
describe('Connection and credentials', () => {
  it('only a business owner can connect a store; staff, customers and anonymous callers cannot; unknown fields and bad formats are refused', async () => {
    const s = await makeStore();
    assert.equal((await h.call('POST', '/api/business/integrations/woocommerce/connect', { body: connectBody(s) })).status, 401);
    assert.equal((await bizApi(tok.customer, 'POST', '/connect', connectBody(s))).status, 403);
    assert.equal((await bizApi(staffA, 'POST', '/connect', connectBody(s))).status, 403, 'staff do not hold business:integrations:manage');
    assert.equal((await bizApi(staffA, 'GET', '')).status, 200, 'staff may view');
    assert.equal((await bizApi(ownerA, 'POST', '/connect', {})).status, 400);
    assert.equal((await bizApi(ownerA, 'POST', '/connect', connectBody(s, { extra: 1 }))).status, 400, 'strict body');
    for (const bad of [{ consumerKey: 'nope' }, { consumerSecret: 'cs_' }, { consumerKey: 'ck_short' }, { consumerKey: 'cs_t1bbbbbbbbbbbbbb' }]) { const r = await bizApi(ownerA, 'POST', '/connect', connectBody(s, bad)); assert.equal(r.status, 400); assert.equal(r.body.error, 'invalid_credentials_format'); }
    assert.equal(s.sb.calls.length, 0, 'nothing reached the store for malformed input');
  });

  it('connect and verify are rate limited per business (they make outbound requests to merchant-chosen hosts), and the limit is per business, not global', async () => {
    const s = await makeStore(); svc.resetOutboundActionLimiter();
    for (let i = 0; i < svc.OUTBOUND_ACTION_LIMIT.max; i++) assert.equal((await bizApi(ownerA, 'POST', '/connect', connectBody(s, { consumerKey: 'ck_wrongwrongwrong' }))).status, 400);
    const blocked = await bizApi(ownerA, 'POST', '/connect', connectBody(s)); assert.equal(blocked.status, 429); assert.equal(blocked.body.error, 'too_many_requests');
    const before = s.sb.calls.length; assert.equal((await bizApi(ownerA, 'POST', '/connect', connectBody(s))).status, 429); assert.equal(s.sb.calls.length, before, 'a limited request makes no outbound call');
    assert.equal((await bizApi(ownerB, 'POST', '/connect', connectBody(s, { consumerKey: 'ck_wrongwrongwrong' }))).status, 400, 'another business is unaffected');
    svc.resetOutboundActionLimiter();
  });

  it('refuses store addresses that are not plain https hosts (credentials, queries, odd schemes, dot segments)', async () => {
    const s = await makeStore();
    for (const siteUrl of ['ftp://shop.example.com', 'javascript:alert(1)', 'https://user:pw@shop.example.com', 'https://shop.example.com?x=1', 'https://shop.example.com/../etc', 'https://shop.example.com/a b', '', 'not a url']) {
      const r = await bizApi(ownerA, 'POST', '/connect', connectBody(s, { siteUrl })); assert.equal(r.status, 400, siteUrl); assert.equal(r.body.error, 'invalid_site_url', siteUrl);
    }
    assert.equal((await bizApi(ownerA, 'POST', '/connect', connectBody(s, { siteUrl: 'x'.repeat(300) }))).status, 400, 'over-long input is a plain validation error');
    assert.equal(s.sb.calls.length, 0); assert.equal(await h.prisma.wooConnection.count({ where: { siteUrl: { contains: 'shop.example.com' } } }), 0);
  });

  it('SSRF: with private targets disallowed (production behaviour), IP literals are refused and a host that RESOLVES privately is refused at connect time; nothing is stored', async () => {
    const s = await makeStore(); const keep = process.env.ALLOW_PRIVATE_WEBHOOK_TARGETS; const origLookup = dns.lookup;
    delete process.env.ALLOW_PRIVATE_WEBHOOK_TARGETS;
    try {
      for (const siteUrl of ['https://127.0.0.1', 'https://169.254.169.254', 'https://10.0.0.5', 'https://[::1]', 'http://shop.example.com', s.sb.url]) {
        const r = await bizApi(ownerA, 'POST', '/connect', connectBody(s, { siteUrl })); assert.equal(r.status, 400, siteUrl); assert.equal(r.body.error, 'invalid_site_url', siteUrl);
      }
      for (const addr of ['10.1.2.3', '169.254.169.254', '127.0.0.1', '192.168.0.9', '::1']) {
        (dns as any).lookup = (_h: string, opts: any, cb: any) => { const list = [{ address: addr, family: addr.includes(':') ? 6 : 4 }]; (typeof opts === 'function' ? opts : cb)(null, ...(opts?.all ? [list] : [list[0].address, list[0].family])); };
        const r = await bizApi(ownerA, 'POST', '/connect', connectBody(s, { siteUrl: 'https://rebinding.example.com' })); assert.equal(r.status, 400, addr); assert.equal(r.body.error, 'store_not_allowed', addr);
      }
    } finally { (dns as any).lookup = origLookup; if (keep === undefined) delete process.env.ALLOW_PRIVATE_WEBHOOK_TARGETS; else process.env.ALLOW_PRIVATE_WEBHOOK_TARGETS = keep; }
    assert.equal(s.sb.calls.length, 0, 'no request ever reached any address'); assert.equal(await h.prisma.wooConnection.count({ where: { siteUrl: { contains: 'rebinding' } } }), 0);
  });

  it('verifies the keys BEFORE storing anything and maps store failures to clear errors', async () => {
    const s = await makeStore();
    const wrong = await bizApi(ownerA, 'POST', '/connect', connectBody(s, { consumerKey: 'ck_wrongwrongwrong' })); assert.equal(wrong.status, 400); assert.equal(wrong.body.error, 'credentials_rejected');
    s.sb.fail({ match: /^GET \/orders/, status: 'html404' }); const gone = await bizApi(ownerA, 'POST', '/connect', connectBody(s)); assert.equal(gone.status, 502); assert.equal(gone.body.error, 'store_api_unavailable');
    s.sb.fail({ match: /^GET \/orders/, status: 429, retryAfter: 5 }); assert.equal((await bizApi(ownerA, 'POST', '/connect', connectBody(s))).body.error, 'store_rate_limited');
    s.sb.fail({ match: /^GET \/orders/, status: 403 }); assert.equal((await bizApi(ownerA, 'POST', '/connect', connectBody(s))).body.error, 'key_lacks_permission');
    const closed = await bizApi(ownerA, 'POST', '/connect', connectBody(s, { siteUrl: 'http://127.0.0.1:1' })); assert.equal(closed.status, 502); assert.equal(closed.body.error, 'store_unreachable');
    assert.equal(await h.prisma.wooConnection.count({ where: { siteUrl: s.sb.url } }), 0, 'no connection was created by any failed attempt'); assert.equal(callsTo(s, /^(POST|DELETE) \/webhooks/).length, 0);
  });

  it('a read-only key connects but webhook registration fails visibly (webhookError, missing topics) instead of pretending to work', async () => {
    const s = await makeStore({ write: false });
    const r = await bizApi(ownerA, 'POST', '/connect', connectBody(s)); assert.equal(r.status, 200);
    assert.ok(r.body.data.webhookError, 'a warning is returned'); assert.match(r.body.data.webhookError, /Read\/Write|refused/);
    assert.deepEqual(r.body.data.connection.webhooks.missing.sort(), ['order.created', 'order.updated']);
    const conn = await h.prisma.wooConnection.findFirstOrThrow({ where: { siteUrl: s.sb.url } });
    await bizApi(ownerA, 'POST', `/${conn.id}/disconnect`, {});
  });

  it('stores keys and the webhook secret ENCRYPTED, registers per-connection webhooks, attributes the audit entry, and no API ever returns a credential', async () => {
    const s = await makeStore(); const r = await bizApi(ownerA, 'POST', '/connect', connectBody(s)); assert.equal(r.status, 200); assert.equal(r.body.data.reinstall, false);
    const conn = await h.prisma.wooConnection.findFirstOrThrow({ where: { siteUrl: s.sb.url, status: 'ACTIVE' } });
    const whSecret = secretOf(s);
    for (const col of [conn.consumerKeyEnc!, conn.consumerSecretEnc!, conn.webhookSecretEnc!]) assert.ok(col.startsWith('v1.'), 'AES-GCM box');
    assert.equal(secretBox.decryptSecret(conn.consumerKeyEnc!), s.ck); assert.equal(secretBox.decryptSecret(conn.consumerSecretEnc!), s.cs); assert.equal(secretBox.decryptSecret(conn.webhookSecretEnc!), whSecret);
    assert.ok(whSecret.length >= 40 && whSecret !== s.cs && whSecret !== s.ck, 'the webhook secret is generated by SwiftSend, never the store keys');
    const row = JSON.stringify(conn); for (const plain of [s.ck, s.cs, whSecret]) assert.equal(row.includes(plain), false, 'no plaintext column');
    const hooks = [...s.sb.webhooks.values()] as any[]; assert.deepEqual(hooks.map((x) => x.topic).sort(), ['order.created', 'order.updated']);
    assert.ok(hooks.every((x) => x.delivery_url === hookUrl(conn.id) && x.status === 'active' && x.secret === whSecret));
    assert.equal(Object.keys((conn.webhookIds ?? {}) as object).length, 2);
    const a = await auditFor({ entityName: 'WooConnection', entityId: conn.id, action: 'WOO_CONNECTED' }); assert.equal(a.length, 1); assert.equal(a[0].actorId, uid.ownerA);
    const surfaces = [JSON.stringify(r.body), JSON.stringify((await bizApi(ownerA, 'GET', '')).body), JSON.stringify((await admin(tok.ops, 'GET', '/integrations/woocommerce')).body), JSON.stringify((await admin(tok.ops, 'GET', `/integrations/woocommerce/${conn.id}`)).body), JSON.stringify(await auditFor({ entityId: conn.id }))];
    for (const x of surfaces) for (const bad of [s.ck, s.cs, whSecret, conn.consumerKeyEnc!, conn.consumerSecretEnc!, conn.webhookSecretEnc!, 'consumerKeyEnc', 'consumerSecretEnc', 'webhookSecretEnc']) assert.equal(x.includes(bad), false, `leaked ${bad.slice(0, 12)}`);
    assert.equal((await bizApi(ownerA, 'GET', '')).body.data.connections.find((c: any) => c.id === conn.id).hasCredentials, true);
    // the keys travel only in the Authorization header, never in a URL
    assert.ok(s.sb.calls.length > 0 && s.sb.calls.every((c: any) => !c.path.includes('ck_') && !c.query.includes('ck_') && !c.query.includes('cs_')));
  });

  it('every connection gets its OWN webhook secret', async () => {
    const a = await makeStore(); const b = await makeStore(); await connectStore(ownerA, a, null); await connectStore(ownerB, b, null);
    assert.notEqual(secretOf(a), secretOf(b)); assert.equal(new Set([...a.sb.secretsOf(), ...b.sb.secretsOf()]).size, 2);
  });

  it('a store belongs to ONE business at a time (application check, database constraint, and a concurrent race)', async () => {
    const s = await makeStore(); const conn = await connectStore(ownerA, s, null);
    const r = await bizApi(ownerB, 'POST', '/connect', connectBody(s)); assert.equal(r.status, 409); assert.equal(r.body.error, 'store_already_connected'); assert.equal(JSON.stringify(r.body).includes(bizA), false, 'does not reveal which business holds it');
    await assert.rejects(() => h.prisma.wooConnection.create({ data: { businessId: bizB, siteUrl: s.sb.url, status: 'ACTIVE' } }), /Unique|unique/, 'the partial unique index refuses a second ACTIVE connection');
    const race = await makeStore();
    const [x, y] = await Promise.all([bizApi(ownerA, 'POST', '/connect', connectBody(race)), bizApi(ownerB, 'POST', '/connect', connectBody(race))]);
    assert.deepEqual([x.status, y.status].sort(), [200, 409], 'exactly one wins');
    const winner = await h.prisma.wooConnection.findFirstOrThrow({ where: { siteUrl: race.sb.url, status: 'ACTIVE' } });
    assert.equal(await h.prisma.wooConnection.count({ where: { siteUrl: race.sb.url, status: 'ACTIVE' } }), 1);
    assert.ok([...race.sb.webhooks.values()].every((w: any) => w.delivery_url === hookUrl(winner.id)), 'only the winner has webhooks on the store'); void conn;
  });

  it('reconnecting the same store reuses the connection, issues a NEW webhook secret, removes the old subscriptions, and keeps settings', async () => {
    const s = await makeStore(); const first = await connectStore(ownerA, s); const oldSecret = secretOf(s);
    const again = await bizApi(ownerA, 'POST', '/connect', connectBody(s)); assert.equal(again.status, 200); assert.equal(again.body.data.reinstall, true);
    const rows = await h.prisma.wooConnection.findMany({ where: { siteUrl: s.sb.url } }); assert.equal(rows.length, 1); assert.equal(rows[0].id, first.id);
    assert.notEqual(secretOf(s), oldSecret); assert.equal(s.sb.webhooks.size, 2, 'old subscriptions were replaced, not accumulated'); assert.equal(rows[0].pickupAddress, PICKUP.address);
    const o = oid(); s.sb.addOrder(o); const old = await post(first.id, JSON.stringify(s.sb.getOrder(o)), { by: s, secret: oldSecret }); assert.equal(old.status, 401, 'the old secret no longer works');
    assert.equal((await auditFor({ entityId: first.id, action: 'WOO_CONNECTED' })).length, 2);
  });

  it('verify repairs a store that disabled or lost our webhooks, is owner-only and audited', async () => {
    const s = await makeStore(); const conn = await connectStore(ownerA, s);
    const [w1, w2] = [...s.sb.webhooks.values()] as any[]; w1.status = 'disabled'; s.sb.webhooks.delete(w2.id);
    assert.equal((await bizApi(ownerB, 'POST', `/${conn.id}/verify`, {})).status, 404); assert.equal((await bizApi(staffA, 'POST', `/${conn.id}/verify`, {})).status, 403);
    const r = await bizApi(ownerA, 'POST', `/${conn.id}/verify`, {}); assert.equal(r.status, 200);
    assert.equal(r.body.data.webhooksReactivated.length + r.body.data.webhooksRecreated.length, 2);
    const hooks = [...s.sb.webhooks.values()] as any[]; assert.equal(hooks.length, 2); assert.ok(hooks.every((x) => x.status === 'active' && x.secret === secretOf(s)));
    assert.ok((await h.prisma.wooConnection.findUniqueOrThrow({ where: { id: conn.id } })).lastVerifiedAt); assert.equal((await auditFor({ entityId: conn.id, action: 'WOO_VERIFIED' }))[0].actorId, uid.ownerA);
  });

  it('disconnect removes webhooks at the store, wipes keys and secret, stops syncing, is attributed to the owner and idempotent; a released store can be claimed by another business', async () => {
    const s = await makeStore(); const conn = await connectStore(ownerA, s); const secret = secretOf(s);
    assert.equal((await bizApi(ownerB, 'POST', `/${conn.id}/disconnect`, {})).status, 404, 'another business cannot');
    const r = await bizApi(ownerA, 'POST', `/${conn.id}/disconnect`, { reason: 'switching platforms' }); assert.equal(r.status, 200); assert.equal(r.body.data.status, 'DISCONNECTED'); assert.equal(r.body.data.hasCredentials, false);
    const after = await h.prisma.wooConnection.findUniqueOrThrow({ where: { id: conn.id } });
    assert.deepEqual([after.consumerKeyEnc, after.consumerSecretEnc, after.webhookSecretEnc], [null, null, null]); assert.equal(s.sb.webhooks.size, 0, 'subscriptions deleted at the store');
    const a = await auditFor({ entityId: conn.id, action: 'WOO_DISCONNECTED' }); assert.equal(a.length, 1); assert.equal(a[0].actorId, uid.ownerA);
    assert.equal((await bizApi(ownerA, 'POST', `/${conn.id}/disconnect`, {})).status, 200); assert.equal((await auditFor({ entityId: conn.id, action: 'WOO_DISCONNECTED' })).length, 1);
    const n = (await receiptsOf(conn.id)).length; assert.equal((await post(conn.id, '{"id":1,"status":"processing"}', { by: s, secret })).status, 401, 'webhooks for a disconnected connection are refused'); assert.equal((await receiptsOf(conn.id)).length, n);
    assert.equal((await connectStore(ownerB, s)).businessId, bizB);
  });
});

// ---------------------------------------------------------------------------------------------
describe('Inbound webhooks: authenticity, replay, duplicates, acknowledgement', () => {
  let s: Store; let conn: Awaited<ReturnType<typeof connectStore>>; let secret: string;
  before(async () => { s = await makeStore(); conn = await connectStore(ownerA, s); secret = secretOf(s); });
  const body = (id: number, over: Record<string, unknown> = {}) => JSON.stringify({ ...s.sb.addOrder(id, over) });

  it('missing, wrong, tampered and other-store signatures are refused with 401 BEFORE the body is parsed or anything is stored', async () => {
    const n = (await receiptsOf(conn.id)).length; const raw = body(oid()); const good = s.sb.signWebhook(raw, secret);
    assert.equal((await post(conn.id, raw, { sig: null })).status, 401);
    assert.equal((await post(conn.id, raw, { sig: 'AAAA' })).status, 401);
    assert.equal((await post(conn.id, raw, { secret: 'not-the-secret' })).status, 401);
    assert.equal((await post(conn.id, raw + ' ', { sig: good })).status, 401, 'one extra byte');
    assert.equal((await post(conn.id, raw.replace('Shirt', 'Shirt2'), { sig: good })).status, 401, 'tampered body');
    assert.equal((await post(conn.id, '{ not json', { sig: 'AAAA' })).status, 401, 'malformed JSON with a bad signature is a 401, never parsed');
    assert.equal((await post(conn.id, JSON.stringify(JSON.parse(raw), null, 2), { sig: good })).status, 401, 'a signature over reserialised JSON does not verify');
    assert.equal((await post(conn.id, raw, { sig: s.sb.signWebhook(raw, s.ck) })).status, 401, 'signing with the REST consumer key is not enough');
    assert.equal((await receiptsOf(conn.id)).length, n, 'nothing was stored');
  });

  it('a signature for ONE store never works for another store\'s connection, and unknown or malformed connection ids are the same plain 401', async () => {
    const other = await makeStore(); const oc = await connectStore(ownerB, other, null); const raw = body(oid());
    assert.equal((await post(oc.id, raw, { by: s, secret })).status, 401, 'store A\'s secret on store B\'s URL');
    assert.equal((await post(conn.id, raw, { by: other, secret: secretOf(other) })).status, 401, 'store B\'s secret on store A\'s URL');
    assert.equal((await post(Z, raw, { by: s, secret })).status, 401); assert.equal((await post('not-a-uuid', raw, { by: s, secret })).status, 401); assert.equal((await post(`${conn.id}/../x`, raw, { by: s, secret })).status, 401);
    assert.equal((await receiptsOf(oc.id)).length, 0); assert.equal(await h.prisma.wooWebhookReceipt.count({ where: { connectionId: Z } }), 0);
  });

  it('WooCommerce\'s signed ping is acknowledged without creating an event; missing topic is 400; unsupported topics and malformed JSON are stored as ignored (no retry storm)', async () => {
    const n = (await receiptsOf(conn.id)).length;
    const ping = await post(conn.id, 'webhook_id=42', { by: s, secret, extra: { 'content-type': 'application/x-www-form-urlencoded' } }); assert.equal(ping.status, 200); assert.equal(ping.body.ping, true); assert.equal((await receiptsOf(conn.id)).length, n);
    assert.equal((await post(conn.id, body(oid()), { by: s, secret, topic: null })).status, 400);
    const t = await post(conn.id, body(oid()), { by: s, secret, topic: 'order.deleted' }); assert.equal(t.status, 200);
    const m = await post(conn.id, '{ not json', { by: s, secret }); assert.equal(m.status, 200);
    const rows = (await receiptsOf(conn.id)).slice(n); assert.deepEqual(rows.map((r) => [r.status, (r.summary as any).reason]), [['IGNORED', 'unsupported_topic'], ['IGNORED', 'malformed_json']]); assert.ok(rows.every((r) => r.payload === null));
    assert.ok((await h.prisma.wooConnection.findUniqueOrThrow({ where: { id: conn.id } })).lastWebhookAt);
  });

  it('answers 200 immediately and processes asynchronously; an identical body (even with another delivery id) is acknowledged but never processed twice', async () => {
    const id = oid(); const raw = body(id);
    const first = await post(conn.id, raw, { by: s, secret }); assert.equal(first.status, 200); assert.equal(first.body.duplicate, undefined);
    assert.equal((await receiptFor(conn.id, id)).status, 'RECEIVED', 'accepted, not yet processed: acknowledgement does not wait for processing');
    assert.equal(await h.prisma.delivery.count({ where: { externalReference: ref(s, id) } }), 0);
    const dup = await post(conn.id, raw, { by: s, secret, deliveryId: 'a-different-delivery-id' }); assert.equal(dup.status, 200); assert.equal(dup.body.duplicate, true);
    await svc.processDueReceipts(); assert.equal((await post(conn.id, raw, { by: s, secret })).body.duplicate, true);
    await svc.processDueReceipts();
    assert.equal(await h.prisma.wooWebhookReceipt.count({ where: { connectionId: conn.id, wooOrderId: String(id) } }), 1); assert.equal(await h.prisma.delivery.count({ where: { externalReference: ref(s, id) } }), 1);
  });

  it('replay protection: an order last modified more than 3 days ago (or in the future) is refused; a fresh retry and a missing date are fine', async () => {
    const iso = (ms: number) => new Date(Date.now() + ms).toISOString().slice(0, 19);
    assert.equal((await post(conn.id, body(oid(), { date_modified_gmt: iso(-4 * 86_400_000) }), { by: s, secret })).status, 401);
    assert.equal((await post(conn.id, body(oid(), { date_modified_gmt: iso(3600_000) }), { by: s, secret })).status, 401);
    assert.equal((await post(conn.id, body(oid(), { date_modified_gmt: iso(-24 * 3600_000) }), { by: s, secret })).status, 200, 'WooCommerce retries within hours');
    assert.equal((await post(conn.id, body(oid(), { date_modified_gmt: undefined }), { by: s, secret })).status, 200, 'no date: accepted, de-duplication and order idempotency still protect');
    assert.equal((await post(conn.id, body(oid(), { date_modified_gmt: iso(-86_400_000) }).replace(/T(\d\d:\d\d:\d\d)/, 'T$1Z'), { by: s, secret })).status, 200, 'a trailing Z is understood');
  });

  it('bodies over 1 MB are rejected without processing', async () => {
    const big = JSON.stringify({ id: 1, status: 'processing', note: 'x'.repeat(1_100_000) }); const r = await post(conn.id, big, { by: s, secret }); assert.ok([413, 400].includes(r.status), String(r.status));
  });
});

// ---------------------------------------------------------------------------------------------
describe('Order ingestion: a paid WooCommerce order becomes a SwiftSend delivery through the existing engine', () => {
  let s: Store; let conn: Awaited<ReturnType<typeof connectStore>>;
  before(async () => { s = await makeStore(); conn = await connectStore(ownerA, s); await kit.onlyRiders([R_.babatunde]); });
  beforeEach(async () => { await svc.processDueReceipts(); }); // events left over from earlier suites must not be charged inside this test's before/after window

  it('creates exactly one delivery with the external reference, charges the wallet once, links it, purges the PII payload and audits the ingestion', async () => {
    const before = await walletOf(bizA); const id = oid();
    const { rc, delivery: d } = await ingest(s, conn, {}, id); assert.equal(rc.status, 'DONE'); assert.ok(d);
    assert.equal(d!.externalReference, ref(s, id)); assert.equal(d!.source, 'API'); assert.equal((d!.metadata as any).adapter, 'woocommerce'); assert.equal((d!.metadata as any).order_id, String(id));
    assert.equal(d!.dropoffReceiverName, 'Ada Example'); assert.equal(d!.dropoffReceiverPhone, '+2348012345678'); assert.equal(d!.dropoffZoneName, 'Victoria Island (VI)'); assert.equal(d!.paymentStatus, 'HELD_IN_ESCROW'); assert.equal(d!.weightKg, 1);
    assert.equal(before - (await walletOf(bizA)), d!.totalFareNgn.toNumber(), 'charged to the business wallet, once'); assert.equal(d!.apiKeyId, `woocommerce:${conn.id}`, 'integration identity recorded');
    assert.equal(rc.payload, null, 'customer data removed once processed'); assert.equal(rc.deliveryId, d!.id); assert.equal((rc.summary as any).deliveryId, d!.id);
    const link = await h.prisma.wooOrderLink.findUniqueOrThrow({ where: { deliveryId: d!.id } }); assert.equal(link.wooOrderId, String(id)); assert.equal(link.businessId, bizA); assert.equal(link.orderNumber, String(id));
    const ing = await auditFor({ entityName: 'WooOrderLink', entityId: d!.id, action: 'WOO_ORDER_INGESTED' }); assert.equal(ing.length, 1); assert.equal(ing[0].actorId, null); assert.equal((ing[0].metadata as any).integration, 'woocommerce');
    const created = await auditFor({ entityName: 'Delivery', entityId: d!.id, action: 'CREATE' }); assert.equal(created[0].actorId, uid.ownerA); assert.match(String((created[0].metadata as any).apiKeyId), /^woocommerce:/);
    const key = (await h.call('POST', '/api/business/api-keys', { token: ownerA, body: { name: 'woo check', scopes: ['deliveries:read'] } })).body.key;
    const v1 = await (await fetch(`${h.baseUrl}/v1/deliveries/${d!.id}`, { headers: { authorization: `Bearer ${key}` } })).json();
    const R = await import('../openapi/v1.responses'); assert.equal(R.Delivery.safeParse(v1).success, true); assert.equal(v1.external_reference, ref(s, id)); assert.equal(v1.metadata.adapter, 'woocommerce');
  });

  it('works for order.created as well as order.updated, and an order that arrives unpaid is delivered when a LATER event shows it paid', async () => {
    const a = await ingest(s, conn, {}, oid(), 'order.created'); assert.equal(a.rc.status, 'DONE'); assert.ok(a.delivery);
    const id = oid(); const wallet = await walletOf(bizA);
    const early = await ingest(s, conn, { status: 'on-hold', date_paid_gmt: null }, id); assert.equal(early.rc.status, 'IGNORED'); assert.equal((early.rc.summary as any).reason, 'not_paid'); assert.equal(early.delivery, null); assert.equal(await walletOf(bizA), wallet);
    const o = s.sb.getOrder(id); o.status = 'processing'; o.date_paid_gmt = new Date().toISOString().slice(0, 19); o.date_modified_gmt = o.date_paid_gmt;
    const sent = await s.sb.deliver('order.updated', id); assert.equal(sent[0].status, 200); await svc.processDueReceipts();
    assert.equal((await receiptFor(conn.id, id)).status, 'DONE'); assert.ok(await deliveryOf(bizA, s, id), 'the paid update created it');
  });

  it('is idempotent: repeated and different events for the same order never create a second delivery or a second charge', async () => {
    const id = oid(); const before = await walletOf(bizA); const first = await ingest(s, conn, {}, id); assert.ok(first.delivery);
    const o = s.sb.getOrder(id);
    for (const mutate of [() => { o.line_items[0].quantity = 3; }, () => { o.customer_note = 'edited'; }, () => { o.status = 'completed'; }]) { mutate(); o.date_modified_gmt = new Date().toISOString().slice(0, 19); await s.sb.deliver('order.updated', id); await s.sb.deliver('order.created', id); }
    await svc.processDueReceipts();
    assert.equal(await h.prisma.delivery.count({ where: { businessId: bizA, externalReference: ref(s, id) } }), 1); assert.equal(await h.prisma.wooOrderLink.count({ where: { wooOrderId: String(id), connectionId: conn.id } }), 1);
    const rcs = (await receiptsOf(conn.id)).filter((r) => r.wooOrderId === String(id)); assert.ok(rcs.length >= 4); assert.ok(rcs.every((r) => r.status === 'DONE'), 'later events are acknowledged as linked, not new work');
    assert.ok(before - (await walletOf(bizA)) > 0 && before - (await walletOf(bizA)) < 20_000, 'charged for ONE delivery');
  });

  it('is safe under concurrent workers (several processors racing on events for one order)', async () => {
    const id = oid(); const before = await walletOf(bizA); const o = s.sb.addOrder(id);
    await s.sb.deliver('order.updated', id); o.customer_note = 'again'; o.date_modified_gmt = new Date(Date.now() + 1000).toISOString().slice(0, 19); await s.sb.deliver('order.created', id);
    await Promise.all([svc.processDueReceipts(1), svc.processDueReceipts(1), svc.processDueReceipts(5)]); await svc.processDueReceipts();
    assert.equal(await h.prisma.delivery.count({ where: { businessId: bizA, externalReference: ref(s, id) } }), 1); assert.equal(await h.prisma.wooOrderLink.count({ where: { wooOrderId: String(id), connectionId: conn.id } }), 1); assert.ok(before - (await walletOf(bizA)) < 20_000);
  });

  it('recovers from partial processing: a delivery created but never linked is adopted, not duplicated or charged again', async () => {
    const id = oid(); const k = await h.call('POST', '/api/business/api-keys', { token: ownerA, body: { name: 'recovery', scopes: ['deliveries:write', 'deliveries:read'] } });
    const created = await fetch(`${h.baseUrl}/v1/deliveries`, { method: 'POST', headers: { authorization: `Bearer ${k.body.key}`, 'content-type': 'application/json', 'idempotency-key': `rec-${id}-aaaa` }, body: JSON.stringify({ pickup: { address: PICKUP.address, lat: PICKUP.lat, lng: PICKUP.lng }, dropoff: { address: '5 Sample Avenue', lat: 6.4281, lng: 3.4219, contact_name: 'Ada', contact_phone: '+2348012345678' }, package: { description: 'x', weight_kg: 1 }, external_reference: ref(s, id) }) });
    assert.equal(created.status, 201); const existing = await created.json(); const wallet = await walletOf(bizA);
    const r = await ingest(s, conn, {}, id); assert.equal(r.rc.status, 'DONE'); assert.equal((r.rc.summary as any).deliveryId, existing.id);
    assert.equal(await h.prisma.delivery.count({ where: { businessId: bizA, externalReference: ref(s, id) } }), 1); assert.equal(await walletOf(bizA), wallet, 'no second charge');
    assert.equal((await h.prisma.wooOrderLink.findUniqueOrThrow({ where: { deliveryId: existing.id } })).wooOrderId, String(id));
  });

  it('a crash after claiming is resumed by the next pass (lease expiry), without losing or duplicating the order', async () => {
    const id = oid(); s.sb.addOrder(id); await s.sb.deliver('order.updated', id); const rc = await receiptFor(conn.id, id);
    await h.prisma.wooWebhookReceipt.update({ where: { id: rc.id }, data: { attempts: 1, nextAttemptAt: new Date(Date.now() + 60_000) } }); // as if a worker claimed it and died
    assert.equal(await svc.processDueReceipts(), 0, 'still leased: nobody touches it');
    await h.prisma.wooWebhookReceipt.update({ where: { id: rc.id }, data: { nextAttemptAt: new Date() } }); await svc.processDueReceipts();
    assert.equal((await receiptFor(conn.id, id)).status, 'DONE'); assert.equal(await h.prisma.delivery.count({ where: { externalReference: ref(s, id) } }), 1);
  });

  it('unsupported order states are recorded as ignored with a reason and create nothing (no money moves)', async () => {
    const wallet = await walletOf(bizA); const n = await h.prisma.delivery.count({ where: { businessId: bizA, source: 'API' } });
    const sh = { first_name: 'Ada', last_name: 'E', address_1: '5 Sample Avenue', address_2: 'Victoria Island', city: 'Lagos', state: 'LA', postcode: '1', country: 'NG', phone: '+2348012345678' };
    const cases: Array<[string, Record<string, unknown>]> = [
      ['not_paid', { status: 'pending', date_paid_gmt: null }], ['not_paid', { status: 'failed', date_paid_gmt: null }], ['not_paid', { status: 'trash' }], ['not_a_swiftsend_order', { status: 'cancelled' }], ['refunded', { status: 'refunded' }], ['already_fulfilled', { status: 'completed' }],
      ['cash_on_delivery', { payment_method: 'cod', date_paid_gmt: null }], ['no_shipping_address', { shipping: { ...sh, address_1: '' } }], ['country_not_supported', { shipping: { ...sh, country: 'GH' } }], ['outside_lagos', { shipping: { ...sh, state: 'FC' } }],
      ['no_shippable_items', { shipping_lines: [] }], ['no_shippable_items', { shipping_lines: [{ method_id: 'local_pickup', method_title: 'SwiftSend pickup' }] }], ['not_swiftsend_shipping', { shipping_lines: [{ method_id: 'flat_rate', method_title: 'DHL' }] }],
    ];
    for (const [reason, over] of cases) { const r = await ingest(s, conn, over); assert.equal(r.rc.status, 'IGNORED', reason); assert.equal((r.rc.summary as any).reason, reason); assert.equal(r.delivery, null); assert.equal(r.rc.payload, null); }
    assert.equal(await h.prisma.delivery.count({ where: { businessId: bizA, source: 'API' } }), n); assert.equal(await walletOf(bizA), wallet);
    assert.equal(await h.prisma.payment.count({ where: { delivery: { externalReference: { startsWith: 'woocommerce:' } } } }), 0, 'no provider payment is ever created for store orders');
  });

  it('ALL_PAID mode delivers any paid, shippable Nigerian order; express comes from the method title; the default weight is per connection', async () => {
    const s2 = await makeStore(); const c2 = await connectStore(ownerA, s2); const other = { shipping_lines: [{ method_id: 'flat_rate', method_title: 'Standard shipping' }] };
    assert.equal((await ingest(s2, c2, other)).rc.status, 'IGNORED');
    assert.equal((await bizApi(ownerA, 'PATCH', `/${c2.id}`, { mode: 'ALL_PAID', defaultWeightKg: 4.5 })).status, 200);
    const r = await ingest(s2, c2, other); assert.equal(r.rc.status, 'DONE'); assert.equal(r.delivery!.weightKg, 4.5);
    const e = await ingest(s2, c2, { shipping_lines: [{ method_id: 'flat_rate', method_title: 'SwiftSend Express' }] }); assert.equal(e.delivery!.isExpress, true);
    for (const bad of [0, 0.01, 101, -1]) assert.equal((await bizApi(ownerA, 'PATCH', `/${c2.id}`, { defaultWeightKg: bad })).status, 400, String(bad));
  });

  it('orders that need a person are flagged NEEDS_ATTENTION with a reason (never guessed), listed without payloads, and retried after the cause is fixed', async () => {
    const s2 = await makeStore(); const c2 = await connectStore(ownerA, s2, null);
    const noPickup = await ingest(s2, c2, {}); assert.equal(noPickup.rc.status, 'NEEDS_ATTENTION'); assert.equal((noPickup.rc.summary as any).reason, 'pickup_not_configured'); assert.ok(noPickup.rc.payload, 'kept so it can be retried');
    const list = await bizApi(ownerA, 'GET', `/${c2.id}/orders?status=NEEDS_ATTENTION`); const item = list.body.data.find((x: any) => x.id === noPickup.rc.id);
    assert.equal(item.canRetry, true); assert.equal(item.error, 'pickup_not_configured'); assert.equal('payload' in item, false, 'the order payload (customer data) is never returned');
    assert.equal((await bizApi(ownerA, 'POST', `/${c2.id}/orders/${noPickup.rc.id}/retry`)).status, 202); await svc.processDueReceipts(); assert.equal((await receiptFor(c2.id, noPickup.id)).status, 'NEEDS_ATTENTION', 'still not fixed');
    assert.equal((await bizApi(ownerA, 'PATCH', `/${c2.id}`, { pickup: PICKUP })).status, 200);
    assert.equal((await bizApi(ownerA, 'POST', `/${c2.id}/orders/${noPickup.rc.id}/retry`)).status, 202); await svc.processDueReceipts();
    const fixed = await receiptFor(c2.id, noPickup.id); assert.equal(fixed.status, 'DONE'); assert.ok(fixed.deliveryId);
    const a = await auditFor({ entityName: 'WooWebhookReceipt', entityId: noPickup.rc.id, action: 'WOO_RECEIPT_RETRY' }); assert.ok(a.length >= 2 && a.every((x) => x.actorId === uid.ownerA));
    assert.equal((await bizApi(ownerA, 'POST', `/${c2.id}/orders/${fixed.id}/retry`)).status, 409, 'finished items cannot be re-run');
    const sh = { first_name: 'A', last_name: 'B', address_1: 'Plot 5', address_2: '', city: 'Nowhere', state: 'LA', postcode: '', country: 'NG', phone: '+2348012345678' };
    for (const [reason, over] of [['missing_phone', { billing: { phone: '' }, shipping: { ...sh, address_1: '5 Sample Avenue', address_2: 'Victoria Island', phone: '' } }], ['unmappable_address', { shipping: sh }]] as const) {
      const r = await ingest(s2, c2, over as any); assert.equal(r.rc.status, 'NEEDS_ATTENTION', reason); assert.equal((r.rc.summary as any).reason, reason); assert.equal(r.delivery, null);
    }
  });

  it('malformed order payloads (valid signature, wrong shape) never crash the worker and never create deliveries', async () => {
    const bad: unknown[] = [{ name: 'no id' }, { id: 'abc', status: 'processing' }, { id: 1 }, { id: 2, status: 'processing', line_items: 'x' }, { id: 3, status: 'processing', line_items: [{ quantity: 'two' }] }, { id: 4, status: '' }, [], null, 'text', 42];
    const before = await h.prisma.delivery.count({ where: { businessId: bizA, source: 'API' } });
    for (const b of bad) assert.equal((await post(conn.id, JSON.stringify(b), { by: s, secret: secretOf(s) })).status, 200);
    await svc.processDueReceipts();
    const rows = await h.prisma.wooWebhookReceipt.findMany({ where: { connectionId: conn.id, status: 'NEEDS_ATTENTION', lastError: 'invalid_order_payload' } }); assert.ok(rows.length >= 6, `flagged ${rows.length}`);
    for (const r of rows) assert.ok(Array.isArray((r.summary as any).fields) && JSON.stringify(r.summary).length < 400, 'only field names, no values');
    assert.equal(await h.prisma.delivery.count({ where: { businessId: bizA, source: 'API' } }), before); assert.equal(await h.prisma.wooWebhookReceipt.count({ where: { connectionId: conn.id, status: 'RECEIVED' } }), 0, 'nothing is left stuck');
  });

  it('an insufficient wallet is retried with backoff, then needs attention; funding the wallet and retrying delivers the order', async () => {
    const s2 = await makeStore(); const c2 = await connectStore(ownerB, s2); await h.prisma.wallet.updateMany({ where: { businessId: bizB }, data: { balanceNgn: 0 } });
    const r1 = await ingest(s2, c2, {}); let rc = r1.rc; assert.equal(rc.status, 'RETRY'); assert.equal(rc.lastError, 'insufficient_funds'); assert.ok(rc.nextAttemptAt.getTime() > Date.now() + 20_000, 'backoff scheduled'); assert.equal(await svc.processDueReceipts(), 0, 'not due: no hammering');
    await h.prisma.wallet.updateMany({ where: { businessId: bizB }, data: { balanceNgn: 500_000 } }); await h.prisma.wooWebhookReceipt.update({ where: { id: rc.id }, data: { nextAttemptAt: new Date() } }); await svc.processDueReceipts();
    assert.equal((await receiptFor(c2.id, r1.id)).status, 'DONE'); assert.ok(await deliveryOf(bizB, s2, r1.id));
    await h.prisma.wallet.updateMany({ where: { businessId: bizB }, data: { balanceNgn: 0 } });
    const id2 = oid(); s2.sb.addOrder(id2); await s2.sb.deliver('order.updated', id2); const w2 = await receiptFor(c2.id, id2); await h.prisma.wooWebhookReceipt.update({ where: { id: w2.id }, data: { attempts: svc.MAX_RECEIPT_ATTEMPTS - 1 } }); await svc.processDueReceipts();
    const rc2 = await receiptFor(c2.id, id2); assert.equal(rc2.status, 'NEEDS_ATTENTION'); assert.equal(rc2.lastError, 'insufficient_funds');
    await h.prisma.wallet.updateMany({ where: { businessId: bizB }, data: { balanceNgn: 900_000 } }); assert.equal((await bizApi(ownerB, 'POST', `/${c2.id}/orders/${rc2.id}/retry`)).status, 202); await svc.processDueReceipts(); assert.equal((await receiptFor(c2.id, id2)).status, 'DONE');
  });
});

// ---------------------------------------------------------------------------------------------
describe('Cancellation and refund semantics', () => {
  let s: Store; let conn: Awaited<ReturnType<typeof connectStore>>;
  before(async () => { s = await makeStore(); conn = await connectStore(ownerA, s); });
  beforeEach(drain);
  const setStatus = async (id: number, status: string) => { const o = s.sb.getOrder(id); o.status = status; o.date_modified_gmt = new Date().toISOString().slice(0, 19); await s.sb.deliver('order.updated', id); await svc.processDueReceipts(); return receiptFor(conn.id, id); };

  it('a store cancel BEFORE pickup is a cancel request through the engine: delivery cancelled, escrow refunded to the wallet by the existing policy', async () => {
    await kit.onlyRiders([]); const wallet0 = await walletOf(bizA);
    const { delivery: d, id } = await ingest(s, conn); assert.equal(d!.status, 'SEARCHING_FOR_RIDER'); assert.ok(wallet0 - (await walletOf(bizA)) > 0);
    const rc = await setStatus(id, 'cancelled'); assert.equal(rc.status, 'DONE'); assert.equal((rc.summary as any).outcome, 'APPLIED');
    const after = await h.prisma.delivery.findUniqueOrThrow({ where: { id: d!.id } }); assert.equal(after.status, 'CANCELLED'); assert.equal(after.paymentStatus, 'REFUNDED_TO_MERCHANT'); assert.equal(await walletOf(bizA), wallet0, 'refunded by the engine\'s existing rule');
    assert.equal((await h.prisma.wooOrderLink.findUniqueOrThrow({ where: { deliveryId: d!.id } })).cancelOutcome, 'APPLIED');
    const a = await auditFor({ entityName: 'Delivery', entityId: d!.id, action: 'STATUS_CHANGE' }); assert.ok(a.some((x) => (x.newValues as any).status === 'CANCELLED' && x.actorId === uid.ownerA));
    assert.equal((await auditFor({ entityName: 'WooOrderLink', entityId: d!.id, action: 'WOO_CANCEL_APPLIED' })).length, 1);
    const again = await setStatus(id, 'cancelled'); assert.equal(again.status, 'DONE'); assert.equal(await walletOf(bizA), wallet0, 'a second cancel event never refunds twice');
  });

  it('a store cancel AFTER pickup is refused by the engine: delivery and money untouched, order flagged for a person', async () => {
    await kit.onlyRiders([R_.babatunde]); const { delivery: d, id } = await ingest(s, conn); await riderFlow(d!.id); const wallet = await walletOf(bizA);
    const rc = await setStatus(id, 'cancelled'); assert.equal(rc.status, 'NEEDS_ATTENTION'); assert.equal(rc.lastError, 'cancel_not_applicable'); assert.equal((rc.summary as any).outcome, 'REJECTED_NOT_CANCELLABLE');
    const after = await h.prisma.delivery.findUniqueOrThrow({ where: { id: d!.id } }); assert.equal(after.status, 'IN_TRANSIT'); assert.equal(after.paymentStatus, 'HELD_IN_ESCROW'); assert.equal(await walletOf(bizA), wallet);
    assert.equal((await auditFor({ entityName: 'WooOrderLink', entityId: d!.id, action: 'WOO_CANCEL_REJECTED' })).length, 1);
  });

  it('a store REFUND never triggers a SwiftSend refund or cancellation: a live delivery is flagged for a person, nothing changes', async () => {
    await kit.onlyRiders([]); const wallet0 = await walletOf(bizA); const { delivery: d, id } = await ingest(s, conn); const wallet = await walletOf(bizA); assert.ok(wallet < wallet0);
    const rc = await setStatus(id, 'refunded'); assert.equal(rc.status, 'NEEDS_ATTENTION'); assert.equal(rc.lastError, 'order_refunded_in_store'); assert.equal((rc.summary as any).deliveryStatus, 'searching_for_rider');
    const after = await h.prisma.delivery.findUniqueOrThrow({ where: { id: d!.id } }); assert.equal(after.status, 'SEARCHING_FOR_RIDER'); assert.equal(after.paymentStatus, 'HELD_IN_ESCROW'); assert.equal(await walletOf(bizA), wallet, 'no automatic refund');
    const unseen = s.sb.addOrder(oid(), { status: 'refunded' }); await s.sb.deliver('order.updated', unseen.id); await svc.processDueReceipts(); assert.equal((await receiptFor(conn.id, unseen.id)).status, 'IGNORED');
    await h.prisma.delivery.update({ where: { id: d!.id }, data: { status: 'DELIVERED' } }); const o = s.sb.getOrder(id); o.date_modified_gmt = new Date(Date.now() + 2000).toISOString().slice(0, 19); o.customer_note = 'x'; await s.sb.deliver('order.updated', id); await svc.processDueReceipts();
    assert.equal((await receiptFor(conn.id, id)).status, 'DONE', 'a refund of an already finished delivery needs nobody');
  });

  it('cancellations of orders SwiftSend never saw are ignored; a SwiftSend-side cancel is NOT pushed to the store', async () => {
    const o = s.sb.addOrder(oid(), { status: 'cancelled' }); await s.sb.deliver('order.updated', o.id); await svc.processDueReceipts(); assert.equal((await receiptFor(conn.id, o.id)).status, 'IGNORED');
    await kit.onlyRiders([]); const { delivery: d } = await ingest(s, conn); s.sb.resetCalls();
    const key = (await h.call('POST', '/api/business/api-keys', { token: ownerA, body: { name: 'cancel', scopes: ['deliveries:write'] } })).body.key;
    assert.equal((await fetch(`${h.baseUrl}/v1/deliveries/${d!.id}/cancel`, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: '{}' })).status, 200);
    await sync(); assert.equal(s.sb.calls.length, 0, 'SwiftSend cancellation is not written to the store (no unambiguous equivalent)');
  });
});

// ---------------------------------------------------------------------------------------------
describe('Status synchronization SwiftSend -> WooCommerce', () => {
  let s: Store; let conn: Awaited<ReturnType<typeof connectStore>>;
  before(async () => { s = await makeStore(); conn = await connectStore(ownerA, s); });
  beforeEach(drain);

  it('pushes only the mapped states: tracking meta + customer note at pickup, delivered note + "completed" at delivery; nothing for the other states', async () => {
    await kit.onlyRiders([R_.babatunde]); const { delivery: d0, id } = await ingest(s, conn); s.sb.resetCalls();
    const rt = await riderFlow(d0!.id, ['accept', 'ARRIVED_AT_PICKUP']); await sync(); assert.equal(s.sb.calls.length, 0, 'assigned / accepted / at pickup are not pushed');
    await kit.status(rt, d0!.id, 'PICKED_UP'); await sync();
    const dd = await h.prisma.delivery.findUniqueOrThrow({ where: { id: d0!.id } }); const order = s.sb.getOrder(id); const notes = s.sb.notesOf(id);
    assert.equal(order.status, 'processing', 'pickup does not change the order status');
    assert.deepEqual(order.meta_data.map((m: any) => [m.key, m.value]).sort(), [['_swiftsend_tracking_number', dd.trackingNumber], ['_swiftsend_tracking_url', trackingUrl(dd)]]);
    assert.equal(notes.length, 1); assert.equal(notes[0].customer_note, true); assert.equal(notes[0].note, adapter.noteFor('dispatched', dd.trackingNumber, trackingUrl(dd)).text);
    const sent = JSON.stringify(s.sb.calls.filter((c: any) => c.method !== 'GET').map((c: any) => c.body)).toLowerCase();
    for (const leak of ['+2348', 'rider', 'plate', 'otp', 'handover', dd.id.toLowerCase(), 'whsec', 'ssk_', bizA.toLowerCase()]) assert.equal(sent.includes(leak), false, `store payload must not contain ${leak}`);
    s.sb.resetCalls(); await kit.status(rt, d0!.id, 'IN_TRANSIT'); await kit.status(rt, d0!.id, 'ARRIVED_AT_DESTINATION'); await sync(); assert.equal(s.sb.calls.length, 0, 'in_transit / arrived are not pushed (each note would email the customer)');
    await deliverIt(d0!.id, rt); await sync();
    assert.equal(s.sb.getOrder(id).status, 'completed'); const n2 = s.sb.notesOf(id); assert.equal(n2.length, 2); assert.equal(n2[1].note, adapter.noteFor('delivered', dd.trackingNumber, trackingUrl(dd)).text); assert.equal(n2[1].customer_note, true);
    const link = await h.prisma.wooOrderLink.findUniqueOrThrow({ where: { deliveryId: d0!.id } }); assert.equal(link.lastSyncedStatus, 'delivered'); assert.equal(await h.prisma.wooSyncJob.count({ where: { linkId: link.id, status: 'DONE' } }), 2);
    assert.ok(s.sb.calls.every((c: any) => c.ck === s.ck), 'only this store\'s credentials were used');
  });

  it('the store\'s echo of our own change ("completed") is a harmless no-op: no second delivery, no loop', async () => {
    s.sb.setEcho(true);
    try {
      await kit.onlyRiders([R_.tunde]); const { delivery: d0, id } = await ingest(s, conn); const rt = await riderFlow(d0!.id, ['accept', 'ARRIVED_AT_PICKUP', 'PICKED_UP', 'IN_TRANSIT', 'ARRIVED_AT_DESTINATION']); await deliverIt(d0!.id, rt); await sync();
      await new Promise((r) => setTimeout(r, 300)); await svc.processDueReceipts(); await sync();
      assert.equal(s.sb.getOrder(id).status, 'completed'); assert.equal(await h.prisma.delivery.count({ where: { businessId: bizA, externalReference: ref(s, id) } }), 1);
      const rcs = (await receiptsOf(conn.id)).filter((r) => r.wooOrderId === String(id)); assert.ok(rcs.length >= 2 && rcs.every((r) => ['DONE'].includes(r.status)), rcs.map((r) => r.status).join());
      assert.equal(s.sb.notesOf(id).length, 2, 'no extra notes from the echo');
    } finally { s.sb.setEcho(false); }
  });

  it('completeOnDelivery=false leaves the order status alone; an order the merchant already closed is never touched', async () => {
    assert.equal((await bizApi(ownerA, 'PATCH', `/${conn.id}`, { completeOnDelivery: false })).status, 200);
    await kit.onlyRiders([R_.babatunde]); const a = await ingest(s, conn); const rt = await riderFlow(a.delivery!.id, ['accept', 'ARRIVED_AT_PICKUP', 'PICKED_UP', 'IN_TRANSIT', 'ARRIVED_AT_DESTINATION']); await deliverIt(a.delivery!.id, rt); await sync();
    assert.equal(s.sb.getOrder(a.id).status, 'processing'); assert.equal(s.sb.notesOf(a.id).length, 2, 'notes still written'); assert.equal(callsTo(s, /^PUT \/orders\/\d+$/).filter((c: any) => c.body?.status).length, 0);
    assert.equal((await bizApi(ownerA, 'PATCH', `/${conn.id}`, { completeOnDelivery: true })).status, 200);
    await kit.onlyRiders([R_.tunde]); const b = await ingest(s, conn); const rt2 = await riderFlow(b.delivery!.id, ['accept', 'ARRIVED_AT_PICKUP']); s.sb.getOrder(b.id).status = 'cancelled'; s.sb.resetCalls();
    await kit.status(rt2, b.delivery!.id, 'PICKED_UP'); await sync(); assert.equal(s.sb.notesOf(b.id).length, 0, 'a cancelled order gets no note'); assert.equal(callsTo(s, /^(POST|PUT)/).length, 0);
    const jobB = await h.prisma.wooSyncJob.findFirstOrThrow({ where: { link: { deliveryId: b.delivery!.id } } }); assert.equal(jobB.status, 'SKIPPED'); assert.match(jobB.lastError!, /order_not_active/);
    await kit.onlyRiders([R_.babatunde]); const c = await ingest(s, conn); const rt3 = await riderFlow(c.delivery!.id, ['accept', 'ARRIVED_AT_PICKUP', 'PICKED_UP', 'IN_TRANSIT', 'ARRIVED_AT_DESTINATION']); await sync(); s.sb.getOrder(c.id).status = 'completed'; s.sb.resetCalls(); await deliverIt(c.delivery!.id, rt3); await sync();
    assert.equal(callsTo(s, /^PUT \/orders\/\d+$/).length, 0, 'an already completed order is not rewritten'); assert.equal(s.sb.notesOf(c.id).length, 2, 'the delivered note is still written');
  });

  it('is idempotent: re-running workers, replaying the outbox, or a note that already exists never repeat a write', async () => {
    await kit.onlyRiders([R_.emeka]); const { delivery: d, id } = await ingest(s, conn); await riderFlow(d!.id, ['accept', 'ARRIVED_AT_PICKUP', 'PICKED_UP']); await sync(); s.sb.resetCalls();
    await sync(); await sync(); await svc.processDueSyncJobs(); await outbound.fanoutOutbox(); await sync(); assert.equal(s.sb.calls.length, 0);
    await h.prisma.outboxEvent.updateMany({ where: { deliveryId: d!.id }, data: { processedAt: null } }); await outbound.fanoutOutbox(500); await sync(); assert.equal(s.sb.calls.length, 0, 'replayed outbox rows create no duplicate jobs');
    assert.equal(await h.prisma.wooSyncJob.count({ where: { link: { deliveryId: d!.id }, targetStatus: 'picked_up' } }), 1); assert.equal(s.sb.notesOf(id).length, 1);
    // crash after the store accepted the note but before we recorded it: the retry finds the note and does not add another
    const e = await ingest(s, conn); const dd = await h.prisma.delivery.findUniqueOrThrow({ where: { id: e.delivery!.id } }); const link = await h.prisma.wooOrderLink.findUniqueOrThrow({ where: { deliveryId: dd.id } });
    s.sb.notes.set(String(e.id), [{ id: 1, note: adapter.noteFor('dispatched', dd.trackingNumber, trackingUrl(dd)).text, customer_note: true }]);
    await h.prisma.wooSyncJob.create({ data: { linkId: link.id, targetStatus: 'picked_up', dedupeKey: `${dd.id}:picked_up` } }); s.sb.resetCalls(); await svc.processDueSyncJobs();
    assert.equal(callsTo(s, /^POST \/orders\/\d+\/notes$/).length, 0, 'the existing note was recognised'); assert.equal(s.sb.notesOf(e.id).length, 1); assert.equal((await h.prisma.wooSyncJob.findFirstOrThrow({ where: { linkId: link.id } })).status, 'DONE');
  });

  it('never moves the store backwards: a delivered job that runs first still writes the note, and the late picked_up job is skipped as superseded', async () => {
    const { delivery: d, id } = await ingest(s, conn); const link = await h.prisma.wooOrderLink.findUniqueOrThrow({ where: { deliveryId: d!.id } }); s.sb.resetCalls();
    const mk = (status: string, ago: number) => h.prisma.wooSyncJob.create({ data: { linkId: link.id, targetStatus: status, dedupeKey: `${d!.id}:${status}`, createdAt: new Date(Date.now() - ago) } });
    const late = await mk('picked_up', 1000); const deliveredJob = await mk('delivered', 3000); await h.prisma.wooSyncJob.update({ where: { id: late.id }, data: { nextAttemptAt: new Date(Date.now() + 3600_000) } });
    await svc.processDueSyncJobs(); assert.equal((await h.prisma.wooSyncJob.findUniqueOrThrow({ where: { id: deliveredJob.id } })).status, 'DONE'); assert.equal(s.sb.getOrder(id).status, 'completed');
    await h.prisma.wooSyncJob.update({ where: { id: late.id }, data: { nextAttemptAt: new Date() } }); await svc.processDueSyncJobs();
    const l = await h.prisma.wooSyncJob.findUniqueOrThrow({ where: { id: late.id } }); assert.equal(l.status, 'SKIPPED'); assert.match(l.lastError!, /superseded/); assert.equal(s.sb.notesOf(id).length, 1, 'only the delivered note');
  });

  it('failure after pickup writes a PRIVATE note (no customer email, no status change); failure before pickup writes nothing; syncEnabled=false disables pushes', async () => {
    await kit.onlyRiders([R_.babatunde]); const a = await ingest(s, conn); const link = await h.prisma.wooOrderLink.findUniqueOrThrow({ where: { deliveryId: a.delivery!.id } }); s.sb.resetCalls();
    await h.prisma.wooSyncJob.create({ data: { linkId: link.id, targetStatus: 'failed', dedupeKey: `${a.delivery!.id}:failed` } }); await svc.processDueSyncJobs();
    assert.equal(s.sb.calls.length, 0); assert.match((await h.prisma.wooSyncJob.findFirstOrThrow({ where: { linkId: link.id } })).lastError!, /failed_before_pickup/);
    await kit.onlyRiders([R_.babatunde]); const b = await ingest(s, conn); const rt = await riderFlow(b.delivery!.id, ['accept', 'ARRIVED_AT_PICKUP', 'PICKED_UP', 'IN_TRANSIT']); await sync();
    assert.equal((await kit.status(rt, b.delivery!.id, 'FAILED', 'recipient unreachable')).status, 200); await sync();
    const bd = await h.prisma.delivery.findUniqueOrThrow({ where: { id: b.delivery!.id } }); const notes = s.sb.notesOf(b.id); assert.equal(notes.length, 2); assert.equal(notes[1].customer_note, false); assert.equal(notes[1].note, adapter.noteFor('failed', bd.trackingNumber, '').text); assert.equal(s.sb.getOrder(b.id).status, 'processing');
    assert.equal((await bizApi(ownerA, 'PATCH', `/${conn.id}`, { syncEnabled: false })).status, 200);
    await kit.onlyRiders([R_.tunde]); const c = await ingest(s, conn); s.sb.resetCalls(); await riderFlow(c.delivery!.id, ['accept', 'ARRIVED_AT_PICKUP', 'PICKED_UP']); await sync();
    assert.equal(s.sb.calls.length, 0); assert.equal(await h.prisma.wooSyncJob.count({ where: { link: { deliveryId: c.delivery!.id } } }), 0); assert.equal((await bizApi(ownerA, 'PATCH', `/${conn.id}`, { syncEnabled: true })).status, 200);
  });

  it('a failing store NEVER changes a SwiftSend delivery; jobs retry with the documented backoff, then die visibly, and a manual retry recovers', async () => {
    await kit.onlyRiders([R_.babatunde]); const { delivery: d, id } = await ingest(s, conn); s.sb.fail({ match: /^(GET|PUT|POST) \/orders/, status: 500, count: 1000 });
    const rt = await riderFlow(d!.id, ['accept', 'ARRIVED_AT_PICKUP', 'PICKED_UP', 'IN_TRANSIT', 'ARRIVED_AT_DESTINATION']); await sync(); await deliverIt(d!.id, rt);
    const delivered = await h.prisma.delivery.findUniqueOrThrow({ where: { id: d!.id } }); assert.equal(delivered.status, 'DELIVERED', 'the delivery completes while the store is down'); assert.equal(delivered.paymentStatus, 'RELEASED_TO_RIDER'); await sync();
    const job = await h.prisma.wooSyncJob.findFirstOrThrow({ where: { link: { deliveryId: d!.id }, targetStatus: 'picked_up' } });
    assert.equal(job.status, 'RETRY'); assert.equal(job.attempts, 1); assert.match(job.lastError!, /error/i); const wait = job.nextAttemptAt.getTime() - Date.now(); assert.ok(wait > 20_000 && wait <= svc.SYNC_RETRY_S[0] * 1000 + 2000, `first backoff ~${svc.SYNC_RETRY_S[0]} s, got ${wait}`);
    await svc.processDueSyncJobs(); await svc.processDueSyncJobs(); const same = await h.prisma.wooSyncJob.findUniqueOrThrow({ where: { id: job.id } }); assert.equal(same.attempts, 1, 'not due: no retry storm'); assert.equal(same.nextAttemptAt.getTime(), job.nextAttemptAt.getTime());
    for (let i = 1; i < svc.MAX_SYNC_ATTEMPTS; i++) { await forceDue(); await svc.processDueSyncJobs(); const j = await h.prisma.wooSyncJob.findUniqueOrThrow({ where: { id: job.id } }); if (j.status === 'RETRY') assert.ok(j.nextAttemptAt.getTime() - Date.now() <= svc.SYNC_RETRY_S[Math.min(j.attempts - 1, svc.SYNC_RETRY_S.length - 1)] * 1000 + 2000); }
    const dead = await h.prisma.wooSyncJob.findUniqueOrThrow({ where: { id: job.id } }); assert.equal(dead.status, 'DEAD'); assert.equal(dead.attempts, svc.MAX_SYNC_ATTEMPTS);
    assert.equal((await h.prisma.delivery.findUniqueOrThrow({ where: { id: d!.id } })).status, 'DELIVERED', 'unchanged by all of it');
    assert.ok((await bizApi(ownerA, 'GET', `/${conn.id}/sync-jobs?status=DEAD`)).body.data.some((j: any) => j.id === job.id && j.canRetry));
    s.sb.clearFaults(); assert.equal((await bizApi(ownerA, 'POST', `/${conn.id}/sync-jobs/${job.id}/retry`)).status, 202); await sync();
    assert.ok(['DONE', 'SKIPPED'].includes((await h.prisma.wooSyncJob.findUniqueOrThrow({ where: { id: job.id } })).status)); assert.ok(s.sb.notesOf(id).length >= 1, 'recovered'); assert.equal((await auditFor({ entityName: 'WooSyncJob', entityId: job.id, action: 'WOO_SYNC_RETRY' }))[0].actorId, uid.ownerA);
  });

  it('rate limits: a 429 pauses the STORE (persisted), later jobs wait without calling it, attempts are not burned, and updates resume after the pause', async () => {
    const mkLink = async () => { const r = await ingest(s, conn); return { ...r, link: await h.prisma.wooOrderLink.findUniqueOrThrow({ where: { deliveryId: r.delivery!.id } }) }; };
    await kit.onlyRiders([]); const one = await mkLink(); const two = await mkLink(); const three = await mkLink(); s.sb.resetCalls();
    for (const x of [one, two, three]) await h.prisma.wooSyncJob.create({ data: { linkId: x.link.id, targetStatus: 'picked_up', dedupeKey: `${x.delivery!.id}:picked_up` } });
    s.sb.fail({ match: /^GET \/orders\/\d+$/, status: 429, retryAfter: 30, count: 1 }); await svc.processDueSyncJobs(50);
    assert.equal(s.sb.calls.length, 1, 'ONE call hit the store; the other jobs saw the pause and did not call (no retry storm)');
    const c = await h.prisma.wooConnection.findUniqueOrThrow({ where: { id: conn.id } }); assert.ok(c.pausedUntil && c.pausedUntil.getTime() > Date.now() + 20_000 && c.pausedUntil.getTime() < Date.now() + 40_000, 'pause persisted from Retry-After');
    const jobs = await h.prisma.wooSyncJob.findMany({ where: { linkId: { in: [one.link.id, two.link.id, three.link.id] } } }); assert.ok(jobs.every((j) => j.status === 'RETRY' && j.attempts === 0 && j.nextAttemptAt.getTime() >= c.pausedUntil!.getTime() - 1500), 'deferred to the pause end without consuming attempts');
    assert.equal((await bizApi(ownerA, 'GET', '')).body.data.connections.find((x: any) => x.id === conn.id).pausedUntil !== null, true, 'visible to the merchant');
    client.resetWooPacing(); await forceDue(); await svc.processDueSyncJobs(50); assert.equal(s.sb.calls.length, 1, 'a restart forgets process memory but the persisted pause still holds');
    await h.prisma.wooConnection.update({ where: { id: conn.id }, data: { pausedUntil: new Date(Date.now() - 1000) } }); await forceDue(); for (let i = 0; i < 4; i++) await svc.processDueSyncJobs(50);
    const after = await h.prisma.wooSyncJob.findMany({ where: { linkId: { in: [one.link.id, two.link.id, three.link.id] } } }); assert.ok(after.every((j) => j.status === 'DONE'), 'after the pause every job is delivered'); for (const x of [one, two, three]) assert.equal(s.sb.notesOf(x.id).length, 1);
  });

  it('pacing: calls to one store are spaced by the configured interval', async () => {
    process.env.WOOCOMMERCE_MIN_INTERVAL_MS = '120';
    try {
      const fresh = await h.prisma.wooConnection.findUniqueOrThrow({ where: { id: conn.id } }); s.sb.resetCalls(); client.resetWooPacing();
      const t0 = Date.now(); for (let i = 0; i < 4; i++) await client.wooRequest(fresh, 'GET', '/orders?per_page=1');
      const times = s.sb.calls.map((c: any) => c.at); assert.equal(times.length, 4); for (let i = 1; i < times.length; i++) assert.ok(times[i] - times[i - 1] >= 100, `gap ${times[i] - times[i - 1]} ms`); assert.ok(Date.now() - t0 >= 330);
    } finally { process.env.WOOCOMMERCE_MIN_INTERVAL_MS = '0'; client.resetWooPacing(); }
  });

  it('special store responses: a missing order is skipped, a rejected write dies without retry, a 403 (read-only key or security plugin) retries but never disconnects, a 301 is not followed', async () => {
    const mk = async () => { const r = await ingest(s, conn); return { ...r, link: await h.prisma.wooOrderLink.findUniqueOrThrow({ where: { deliveryId: r.delivery!.id } }) }; };
    const job = (x: any) => h.prisma.wooSyncJob.create({ data: { linkId: x.link.id, targetStatus: 'picked_up', dedupeKey: `${x.delivery!.id}:picked_up` } });
    const gone = await mk(); s.sb.orders.delete(String(gone.id)); const j1 = await job(gone); await svc.processDueSyncJobs(); assert.equal((await h.prisma.wooSyncJob.findUniqueOrThrow({ where: { id: j1.id } })).status, 'SKIPPED');
    const bad = await mk(); const j2 = await job(bad); s.sb.fail({ match: /^POST \/orders\/\d+\/notes$/, status: 400 }); await svc.processDueSyncJobs(); const d2 = await h.prisma.wooSyncJob.findUniqueOrThrow({ where: { id: j2.id } }); assert.equal(d2.status, 'DEAD'); assert.equal(d2.attempts, 1, 'a 400 is permanent: no retries');
    const forb = await mk(); const j3 = await job(forb); s.sb.fail({ match: /^GET \/orders\/\d+$/, status: 403, count: 5 }); await svc.processDueSyncJobs(); const f3 = await h.prisma.wooSyncJob.findUniqueOrThrow({ where: { id: j3.id } });
    assert.equal(f3.status, 'RETRY'); assert.match(f3.lastError!, /403/); assert.equal((await h.prisma.wooConnection.findUniqueOrThrow({ where: { id: conn.id } })).status, 'ACTIVE', 'a 403 is not a revocation');
    s.sb.clearFaults(); await forceDue(); await svc.processDueSyncJobs(); assert.equal((await h.prisma.wooSyncJob.findUniqueOrThrow({ where: { id: j3.id } })).status, 'DONE');
    const red = await mk(); const j4 = await job(red); const sink = await makeStore(); s.sb.fail({ match: /^GET \/orders\/\d+$/, status: 301, location: `${sink.sb.url}/wp-json/wc/v3/orders/${red.id}` }); await svc.processDueSyncJobs();
    assert.equal(sink.sb.calls.length, 0, 'the redirect target never saw our credentials'); assert.equal((await h.prisma.wooSyncJob.findUniqueOrThrow({ where: { id: j4.id } })).status, 'RETRY');
  });

  it('revoked keys: a 401 revokes the connection, wipes keys and secret, skips queued updates, audits it, and stops all calls; reconnecting restores service', async () => {
    const s2 = await makeStore(); const c2 = await connectStore(ownerA, s2); const r = await ingest(s2, c2); const link = await h.prisma.wooOrderLink.findUniqueOrThrow({ where: { deliveryId: r.delivery!.id } }); const secret = secretOf(s2);
    for (const st of ['picked_up', 'delivered']) await h.prisma.wooSyncJob.create({ data: { linkId: link.id, targetStatus: st, dedupeKey: `${r.delivery!.id}:${st}` } });
    s2.sb.revokeKeys(); s2.sb.resetCalls(); await svc.processDueSyncJobs();
    const after = await h.prisma.wooConnection.findUniqueOrThrow({ where: { id: c2.id } }); assert.equal(after.status, 'REVOKED'); assert.deepEqual([after.consumerKeyEnc, after.consumerSecretEnc, after.webhookSecretEnc], [null, null, null]);
    const calls = s2.sb.calls.length; await svc.processDueSyncJobs(); assert.equal(s2.sb.calls.length, calls, 'no further calls');
    assert.deepEqual((await h.prisma.wooSyncJob.findMany({ where: { linkId: link.id }, orderBy: { createdAt: 'asc' } })).map((j) => j.status), ['SKIPPED', 'SKIPPED']);
    const a = await auditFor({ entityId: c2.id, action: 'WOO_REVOKED' }); assert.equal(a.length, 1); assert.equal(a[0].actorId, null);
    assert.equal((await h.prisma.delivery.findUniqueOrThrow({ where: { id: r.delivery!.id } })).status !== 'CANCELLED', true, 'the SwiftSend delivery is unaffected');
    assert.equal((await post(c2.id, JSON.stringify({ id: 1, status: 'processing' }), { by: s2, secret })).status, 401, 'webhooks stop being accepted');
    s2.sb.addKeys('ck_newnewnewnewnew', 'cs_newnewnewnewnew'); const re = await bizApi(ownerA, 'POST', '/connect', { siteUrl: s2.sb.url, consumerKey: 'ck_newnewnewnewnew', consumerSecret: 'cs_newnewnewnewnew' }); assert.equal(re.status, 200); assert.equal((await h.prisma.wooConnection.findUniqueOrThrow({ where: { id: c2.id } })).status, 'ACTIVE');
  });

  it('old updates expire instead of piling up: a job older than 48 hours is marked dead without calling the store', async () => {
    const r = await ingest(s, conn); s.sb.resetCalls(); const link = await h.prisma.wooOrderLink.findUniqueOrThrow({ where: { deliveryId: r.delivery!.id } });
    const j = await h.prisma.wooSyncJob.create({ data: { linkId: link.id, targetStatus: 'picked_up', dedupeKey: `${r.delivery!.id}:picked_up`, createdAt: new Date(Date.now() - 49 * 3600_000) } });
    await svc.processDueSyncJobs(); assert.equal((await h.prisma.wooSyncJob.findUniqueOrThrow({ where: { id: j.id } })).status, 'DEAD'); assert.equal(s.sb.calls.length, 0);
  });
});

// ---------------------------------------------------------------------------------------------
describe('Tenant isolation', () => {
  let sA: Store; let sB: Store; let cA: any; let cB: any;
  before(async () => { sA = await makeStore(); sB = await makeStore(); cA = await connectStore(ownerA, sA); cB = await connectStore(ownerB, sB); await kit.onlyRiders([]); });
  beforeEach(drain);

  it('a business sees and manages only its own connections: every foreign id is a plain 404', async () => {
    const mineA = (await bizApi(ownerA, 'GET', '')).body.data.connections.map((c: any) => c.id); const mineB = (await bizApi(ownerB, 'GET', '')).body.data.connections.map((c: any) => c.id);
    assert.ok(mineA.includes(cA.id) && !mineA.includes(cB.id)); assert.ok(mineB.includes(cB.id) && !mineB.includes(cA.id));
    const rcA = await ingest(sA, cA); const jobA = await h.prisma.wooSyncJob.create({ data: { linkId: (await h.prisma.wooOrderLink.findUniqueOrThrow({ where: { deliveryId: rcA.delivery!.id } })).id, targetStatus: 'picked_up', dedupeKey: `${rcA.delivery!.id}:picked_up`, status: 'DEAD' } });
    for (const [m, p, body] of [['PATCH', `/${cA.id}`, { syncEnabled: false }], ['POST', `/${cA.id}/disconnect`, {}], ['POST', `/${cA.id}/verify`, {}], ['GET', `/${cA.id}/orders`, undefined], ['GET', `/${cA.id}/sync-jobs`, undefined], ['POST', `/${cA.id}/orders/${rcA.rc.id}/retry`, undefined], ['POST', `/${cA.id}/sync-jobs/${jobA.id}/retry`, undefined]] as const) {
      assert.equal((await bizApi(ownerB, m, p, body)).status, 404, `${m} ${p}`);
    }
    assert.equal((await bizApi(ownerB, 'POST', `/${cB.id}/orders/${rcA.rc.id}/retry`)).status, 404); assert.equal((await bizApi(ownerB, 'POST', `/${cB.id}/sync-jobs/${jobA.id}/retry`)).status, 404);
    assert.equal((await bizApi(ownerB, 'GET', `/${cB.id}/orders`)).body.data.some((x: any) => x.id === rcA.rc.id), false); assert.equal((await h.prisma.wooConnection.findUniqueOrThrow({ where: { id: cA.id } })).syncEnabled, true, 'untouched'); assert.equal((await bizApi(tok.customer, 'GET', '')).status, 403);
  });

  it('events for one store only ever create deliveries, links and receipts for the business that owns THAT store; the same order id in two stores is two deliveries', async () => {
    const same = oid(); await ingest(sA, cA, {}, same); await ingest(sB, cB, {}, same);
    const a = await h.prisma.delivery.findFirstOrThrow({ where: { businessId: bizA, externalReference: ref(sA, same) } }); const b = await h.prisma.delivery.findFirstOrThrow({ where: { businessId: bizB, externalReference: ref(sB, same) } }); assert.notEqual(a.id, b.id);
    assert.equal(await h.prisma.delivery.count({ where: { businessId: bizB, externalReference: ref(sA, same) } }), 0); assert.equal(await h.prisma.wooOrderLink.count({ where: { wooOrderId: String(same), businessId: bizB, connectionId: cA.id } }), 0);
    const o = sB.sb.getOrder(same); o.status = 'cancelled'; o.date_modified_gmt = new Date().toISOString().slice(0, 19); await sB.sb.deliver('order.updated', same); await svc.processDueReceipts();
    assert.equal((await h.prisma.delivery.findUniqueOrThrow({ where: { id: b.id } })).status, 'CANCELLED'); assert.notEqual((await h.prisma.delivery.findUniqueOrThrow({ where: { id: a.id } })).status, 'CANCELLED', 'a cancel from store B cannot touch store A');
  });

  it('status pushes use only the owning store\'s credentials and never mention another business', async () => {
    const ra = await ingest(sA, cA); const rb = await ingest(sB, cB); sA.sb.resetCalls(); sB.sb.resetCalls();
    for (const [x, id] of [[ra, ra.delivery!.id], [rb, rb.delivery!.id]] as const) await h.prisma.wooSyncJob.create({ data: { linkId: (await h.prisma.wooOrderLink.findUniqueOrThrow({ where: { deliveryId: id } })).id, targetStatus: 'picked_up', dedupeKey: `${id}:picked_up` } });
    await svc.processDueSyncJobs(50);
    assert.ok(sA.sb.calls.length > 0 && sA.sb.calls.every((c: any) => c.ck === sA.ck)); assert.ok(sB.sb.calls.length > 0 && sB.sb.calls.every((c: any) => c.ck === sB.ck));
    assert.equal(sA.sb.notesOf(ra.id).length, 1); assert.equal(sB.sb.notesOf(rb.id).length, 1); assert.equal(JSON.stringify(sA.sb.calls).includes(bizB), false); assert.equal(JSON.stringify(sB.sb.calls).includes(bizA), false);
  });

  it('a store released by one business and claimed by another does not leak history either way', async () => {
    const s = await makeStore(); const c1 = await connectStore(ownerA, s); const old = await ingest(s, c1); assert.equal((await bizApi(ownerA, 'POST', `/${c1.id}/disconnect`, {})).status, 200);
    const c2 = await connectStore(ownerB, s); assert.equal(c2.businessId, bizB); assert.notEqual(c2.id, c1.id); assert.equal((await bizApi(ownerB, 'GET', `/${c2.id}/orders`)).body.data.length, 0, 'B does not inherit A\'s receipts');
    const o = s.sb.getOrder(old.id); o.status = 'cancelled'; o.date_modified_gmt = new Date().toISOString().slice(0, 19); await s.sb.deliver('order.updated', old.id); await svc.processDueReceipts();
    assert.notEqual((await h.prisma.delivery.findUniqueOrThrow({ where: { id: old.delivery!.id } })).status, 'CANCELLED', 'events now belong to B and cannot touch A\'s old delivery'); assert.ok((await bizApi(ownerA, 'GET', `/${c1.id}/orders`)).body.data.length >= 1, 'A keeps its own history');
  });
});

// ---------------------------------------------------------------------------------------------
describe('Admin integration (monitoring and privileged actions)', () => {
  let s: Store; let conn: any; let failed: any;
  before(async () => { s = await makeStore(); conn = await connectStore(ownerA, s, null); failed = await ingest(s, conn); });

  it('is gated by integrations:manage (operations and super admin only) on every route', async () => {
    const routes: Array<[string, string, unknown?]> = [['GET', '/integrations/woocommerce'], ['GET', `/integrations/woocommerce/${conn.id}`], ['POST', `/integrations/woocommerce/${conn.id}/disconnect`, { reason: 'probe probe' }], ['POST', `/integrations/woocommerce/receipts/${Z}/retry`, {}], ['POST', `/integrations/woocommerce/sync-jobs/${Z}/retry`, {}]];
    for (const [m, p, b] of routes) {
      assert.equal((await admin(null, m, p, b)).status, 401, `${m} ${p}`);
      for (const who of ['customer', 'finance', 'support', 'dispatch', 'analytics']) assert.equal((await admin(tok[who], m, p, b)).status, 403, `${who} ${m} ${p}`);
      for (const who of ['ops', 'operations']) assert.notEqual((await admin(tok[who], m, p, m === 'POST' && p.endsWith('disconnect') ? undefined : b)).status, 403);
    }
    assert.equal((await admin(ownerA, 'GET', '/integrations/woocommerce')).status, 403, 'business owners are not administrators');
    const me = (await admin(tok.operations, 'GET', '/me')).body.data.sections; assert.equal(me.integrations, true); assert.equal((await admin(tok.finance, 'GET', '/me')).body.data.sections.integrations, false);
  });

  it('lists connections across businesses with health counts, never a key, secret or payload', async () => {
    const list = await admin(tok.operations, 'GET', `/integrations/woocommerce?q=${new URL(s.sb.url).port}`); assert.equal(list.status, 200);
    const row = list.body.data.find((c: any) => c.id === conn.id); assert.equal(row.business.id, bizA); assert.equal(row.status, 'ACTIVE'); assert.ok(row.counts.receipts.NEEDS_ATTENTION >= 1); assert.equal(row.hasCredentials, true);
    const detail = (await admin(tok.ops, 'GET', `/integrations/woocommerce/${conn.id}`)).body.data; assert.ok(detail.receipts.some((r: any) => r.id === failed.rc.id && r.status === 'NEEDS_ATTENTION' && r.canRetry));
    const raw = JSON.stringify([list.body, detail]); for (const bad of ['consumerKeyEnc', 'consumerSecretEnc', 'webhookSecretEnc', s.ck, s.cs, secretOf(s), 'v1.', '"payload"', '+2348012345678', 'Ada Example']) assert.equal(raw.includes(bad), false, `admin view leaked ${bad}`);
    assert.equal((await admin(tok.ops, 'GET', `/integrations/woocommerce?status=BOGUS`)).status, 400); assert.equal((await admin(tok.ops, 'GET', `/integrations/woocommerce/${Z}`)).status, 404);
  });

  it('admin retry and disconnect are audited under the ADMINISTRATOR; disconnect needs a reason and wipes the keys', async () => {
    assert.equal((await bizApi(ownerA, 'PATCH', `/${conn.id}`, { pickup: PICKUP })).status, 200);
    assert.equal((await admin(tok.ops, 'POST', `/integrations/woocommerce/receipts/${failed.rc.id}/retry`, {})).status, 202);
    assert.equal((await h.prisma.auditLog.findMany({ where: { entityName: 'WooWebhookReceipt', entityId: failed.rc.id, action: 'WOO_RECEIPT_RETRY', actorId: uid.ops } })).length, 1);
    assert.equal((await admin(tok.operations, 'POST', `/integrations/woocommerce/${conn.id}/disconnect`, {})).status, 400); assert.equal((await admin(tok.operations, 'POST', `/integrations/woocommerce/${conn.id}/disconnect`, { reason: 'ab' })).status, 400);
    const d = await admin(tok.operations, 'POST', `/integrations/woocommerce/${conn.id}/disconnect`, { reason: 'merchant requested removal' }); assert.equal(d.status, 200); assert.equal(d.body.data.status, 'DISCONNECTED');
    const a = await auditFor({ entityId: conn.id, action: 'WOO_DISCONNECTED' }); assert.equal(a.length, 1); assert.equal(a[0].actorId, uid.operations); assert.match(String((a[0].newValues as any).reason), /merchant requested removal/);
    const row = await h.prisma.wooConnection.findUniqueOrThrow({ where: { id: conn.id } }); assert.deepEqual([row.consumerKeyEnc, row.consumerSecretEnc, row.webhookSecretEnc], [null, null, null]); assert.equal((await admin(tok.ops, 'POST', `/integrations/woocommerce/receipts/${Z}/retry`, {})).status, 404);
  });
});

// ---------------------------------------------------------------------------------------------
describe('Secret redaction and contract surfaces', () => {
  it('logs, receipts, jobs and audit entries never contain keys, the webhook secret or the Authorization header, even through failures and revocation', async () => {
    const s = await makeStore(); const conn = await connectStore(ownerA, s); const secret = secretOf(s); await kit.onlyRiders([]);
    const logs: string[] = []; const orig = { e: console.error, l: console.log, w: console.warn }; for (const k of ['error', 'log', 'warn'] as const) (console as any)[k] = (...a: unknown[]) => { logs.push(a.map(String).join(' ')); };
    try {
      const r = await ingest(s, conn); const link = await h.prisma.wooOrderLink.findUniqueOrThrow({ where: { deliveryId: r.delivery!.id } });
      s.sb.fail({ match: /./, status: 500, count: 3 }); await h.prisma.wooSyncJob.create({ data: { linkId: link.id, targetStatus: 'picked_up', dedupeKey: `${r.delivery!.id}:picked_up` } }); await svc.processDueSyncJobs();
      s.sb.fail({ match: /./, status: 401, count: 1 }); await forceDue(); await svc.processDueSyncJobs();
    } finally { Object.assign(console, { error: orig.e, log: orig.l, warn: orig.w }); s.sb.clearFaults(); }
    const everything = JSON.stringify([logs, await h.prisma.wooSyncJob.findMany({ where: { link: { connectionId: conn.id } } }), await h.prisma.wooWebhookReceipt.findMany({ where: { connectionId: conn.id } }), await auditFor({ entityName: { startsWith: 'Woo' } })]);
    for (const bad of [s.ck, s.cs, secret, 'Authorization', 'Basic ']) assert.equal(everything.includes(bad), false, `leaked ${bad.slice(0, 10)}`);
    assert.equal((await h.prisma.wooWebhookReceipt.findMany({ where: { connectionId: conn.id, status: { in: ['DONE', 'IGNORED'] } } })).every((x) => x.payload === null), true);
    const wa = await h.prisma.auditLog.findMany({ where: { action: { startsWith: 'WOO_' } } }); assert.ok(wa.length >= 8);
    for (const a of wa) assert.ok(a.actorId !== null || ['WOO_ORDER_INGESTED', 'WOO_CANCEL_APPLIED', 'WOO_CANCEL_REJECTED', 'WOO_REVOKED'].includes(a.action), `${a.action} has no actor`);
    for (const a of wa.filter((x) => x.actorId === null && x.action !== 'WOO_REVOKED')) assert.equal((a.metadata as any)?.integration, 'woocommerce', `${a.action} names the integration`);
  });

  it('WooCommerce endpoints are not part of the public /v1 contract; the OpenAPI document is unchanged and mentions no WooCommerce internals', async () => {
    const fs = await import('fs'); const text = fs.readFileSync('docs/openapi/v1.json', 'utf8'); assert.equal(/woocommerce/i.test(text), false, 'no provider internals in the public contract'); for (const p of Object.keys(JSON.parse(text).paths)) assert.match(p, /^\/v1\//);
    assert.equal((await fetch(`${h.baseUrl}/v1/integrations/woocommerce`)).status, 401);
    const { buildV1OpenApi } = await import('../openapi/v1.openapi'); assert.equal(JSON.stringify(buildV1OpenApi(), null, 2) + '\n', text);
  });

  it('the WooCommerce routes are classified: the provider endpoint is public-by-signature, every dashboard and admin route needs a session', async () => {
    for (const [m, p] of [['GET', '/api/business/integrations/woocommerce'], ['POST', '/api/business/integrations/woocommerce/connect'], ['PATCH', `/api/business/integrations/woocommerce/${Z}`], ['POST', `/api/business/integrations/woocommerce/${Z}/verify`], ['POST', `/api/business/integrations/woocommerce/${Z}/disconnect`], ['GET', `/api/business/integrations/woocommerce/${Z}/orders`], ['POST', `/api/business/integrations/woocommerce/${Z}/orders/${Z}/retry`], ['GET', `/api/business/integrations/woocommerce/${Z}/sync-jobs`], ['POST', `/api/business/integrations/woocommerce/${Z}/sync-jobs/${Z}/retry`]] as const) assert.equal((await h.call(m, p, { body: m === 'GET' ? undefined : {} })).status, 401, `${m} ${p}`);
    assert.equal((await fetch(`${h.baseUrl}/api/integrations/woocommerce/webhooks/${Z}`, { method: 'POST', body: '{}' })).status, 401);
    assert.equal((await fetch(`${h.baseUrl}/api/integrations/woocommerce/webhooks`, { method: 'POST', body: '{}' })).status, 404);
  });

  it('the maintenance loop runs the WooCommerce workers, and the engine does not know about WooCommerce', async () => {
    const { runMaintenanceOnce } = await import('../workers/maintenance'); const out = await runMaintenanceOnce(); assert.ok('woocommerce' in out, JSON.stringify(out)); assert.equal(typeof out.woocommerce, 'number');
    const fs = await import('fs'); for (const f of ['src/server/modules/deliveries/delivery.service.ts', 'src/server/modules/deliveries/transitions.ts', 'src/server/modules/dispatch/dispatch.service.ts', 'src/server/domain/delivery/deliveryStateMachine.ts', 'src/server/modules/wallet/wallet.service.ts']) assert.equal(/woocommerce/i.test(fs.readFileSync(f, 'utf8')), false, `${f} must not know about WooCommerce`);
  });
});
