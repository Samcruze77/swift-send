// Stage 5: live contract tests. Every /v1 response, error and webhook is checked against the OpenAPI document (its JSON Schemas via Ajv and
// the strict zod schemas), with real HTTP, a real PostgreSQL database and a real webhook receiver. Documentation that disagrees with the
// running implementation fails here.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'http';
import crypto from 'crypto';
import fs from 'fs';
import { createRequire } from 'module';
import Ajv2020 from 'ajv/dist/2020';
import addFormats from 'ajv-formats';
import type { ZodType } from 'zod';
import { startHarness, Harness } from './harness';
import { makeKit, eventually } from './kit';
// NOTE: everything that imports Prisma is loaded dynamically AFTER the harness has pointed DATABASE_URL at the throwaway database.

const nodeRequire = createRequire(import.meta.url);
let doc: any; let R: typeof import('../openapi/v1.responses'); let DESCRIPTION: string; let API_SCOPES: readonly string[];
const ajv = new Ajv2020({ strict: false, allErrors: true }); addFormats(ajv);

let h: Harness;
let kit: ReturnType<typeof makeKit>;
let KEY = ''; let KEY_ID = ''; let ownerTok = '';
let outbound: typeof import('../modules/webhooks/outbound');
let rl: typeof import('../modules/merchant/rateLimit');
const R_ = { babatunde: 'babatunde.lawal@swiftsend.test', tunde: 'tunde.adeyemi@swiftsend.test' };

let verifyFn: (s: string, b: string, hdr: string) => boolean;

before(async () => {
  process.env.QUIET_COMMS = '1';
  h = await startHarness();
  const spec = await import('../openapi/v1.openapi'); doc = spec.buildV1OpenApi(); DESCRIPTION = spec.DESCRIPTION;
  R = await import('../openapi/v1.responses'); API_SCOPES = (await import('../modules/merchant/apiKeys')).API_SCOPES;
  {
    const code = /```js\n([\s\S]*?)```/.exec(DESCRIPTION)![1];
    const body = code.replace("import crypto from 'node:crypto';", 'const crypto = require("node:crypto");').replace('export function verify', 'function verify');
    verifyFn = new Function('require', `${body}\nreturn verify;`)(nodeRequire) as typeof verifyFn;
  }
  const { resetRateLimits } = await import('../auth/auth.middleware');
  kit = makeKit(h, resetRateLimits);
  outbound = await import('../modules/webhooks/outbound');
  rl = await import('../modules/merchant/rateLimit');
  ownerTok = (await h.login('merchant@swiftsend.test')).token;
  await kit.topup(ownerTok, 400_000);
  const k = await h.call('POST', '/api/business/api-keys', { token: ownerTok, body: { name: 'contract tests', scopes: [...API_SCOPES] } });
  assert.equal(k.status, 201, JSON.stringify(k.body)); KEY = k.body.key; KEY_ID = k.body.data.id;
});
after(async () => { await h.stop(); });

// ---------------------------------------------------------------------------------------------
interface Res { status: number; body: any; headers: Headers; raw: string }
async function v1(method: string, path: string, opts: { key?: string | null; body?: unknown; raw?: string; headers?: Record<string, string> } = {}): Promise<Res> {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  const key = opts.key === undefined ? KEY : opts.key; if (key) headers.authorization = `Bearer ${key}`;
  let body: string | undefined = opts.raw; if (body === undefined && opts.body !== undefined) body = JSON.stringify(opts.body);
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(h.baseUrl + path, { method, headers, body });
  const raw = await res.text(); let parsed: any = raw; try { parsed = raw ? JSON.parse(raw) : null; } catch { /* keep raw */ }
  return { status: res.status, body: parsed, headers: res.headers, raw };
}
const idem = () => ({ 'idempotency-key': `contract-${crypto.randomUUID()}` });

/** Operation lookup by method + path template. */
const opOf = (method: string, template: string) => doc.paths[template]?.[method.toLowerCase()];

/** Validates a body against the document's JSON Schema (Ajv) and the strict zod schema. */
function conforms(schemaId: string, zodSchema: ZodType, body: unknown, where: string) {
  const v = ajv.compile({ $ref: `#/components/schemas/${schemaId}`, components: doc.components });
  assert.equal(v(body), true, `${where}: JSON Schema ${schemaId}: ${JSON.stringify(v.errors?.slice(0, 3))} body=${JSON.stringify(body).slice(0, 300)}`);
  const z = zodSchema.safeParse(body); assert.equal(z.success, true, `${where}: zod ${schemaId}: ${z.success ? '' : JSON.stringify(z.error.issues.slice(0, 3))}`);
}

/** Checks a success response against the document: documented status, schema, success headers. */
function ok(res: Res, method: string, template: string, schemaId?: string, zodSchema?: ZodType, status?: number) {
  const op = opOf(method, template); assert.ok(op, `${method} ${template} is documented`);
  assert.ok(op.responses[String(res.status)], `${method} ${template}: status ${res.status} is not documented (${res.raw.slice(0, 200)})`);
  if (status) assert.equal(res.status, status, res.raw.slice(0, 300));
  assert.match(res.headers.get('x-request-id') ?? '', /^req_[0-9a-f]{20}$/);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.ok(res.headers.get('x-ratelimit-limit') && res.headers.get('x-ratelimit-remaining') && res.headers.get('x-ratelimit-reset'), 'rate limit headers');
  if (schemaId) conforms(schemaId, zodSchema!, res.body, `${method} ${template}`);
}

/** Checks an error response: documented (status, code) for the operation, the one error format, request id consistency. */
function err(res: Res, method: string, template: string, status: number, code: string) {
  assert.equal(res.status, status, `${method} ${template}: expected ${status}/${code}, got ${res.status} ${res.raw.slice(0, 300)}`);
  conforms('Error', R.ErrorBody, res.body, `${method} ${template} error`);
  assert.equal(res.body.error.code, code);
  assert.equal(res.body.error.request_id, res.headers.get('x-request-id'));
  const op = opOf(method, template);
  assert.ok(op.responses[String(status)], `${method} ${template}: ${status} is not documented`);
  assert.ok((op.responses[String(status)]['x-codes'] as string[]).includes(code), `${method} ${template}: code "${code}" is not documented for ${status} (documented: ${op.responses[String(status)]['x-codes']})`);
}

const point = (lat: number, lng: number, over: Record<string, unknown> = {}) => ({ lat, lng, ...over });
const deliveryBody = (over: Record<string, unknown> = {}) => ({
  pickup: { address: '12 Example Street, Lekki Phase 1', ...point(6.4474, 3.4842), zone: 'Lekki Phase 1', contact_name: 'Example Store', contact_phone: '+2348000000001' },
  dropoff: { address: '5 Sample Avenue, Victoria Island', ...point(6.4281, 3.4219), contact_name: 'Ada Example', contact_phone: '+2348000000002' },
  package: { description: 'Two folded shirts', weight_kg: 1.5, category: 'fashion_apparel', fragile: false },
  ...over,
});
const quoteBody = { pickup: point(6.4474, 3.4842, { zone: 'Lekki Phase 1' }), dropoff: point(6.4281, 3.4219, { zone: 'Victoria Island (VI)' }), weight_kg: 1.5, express: false };
const create = (over: Record<string, unknown> = {}, headers = idem()) => v1('POST', '/v1/deliveries', { body: deliveryBody(over), headers });

interface Receiver { url: string; calls: Array<{ headers: http.IncomingHttpHeaders; raw: string; json: any }>; close: () => Promise<void> }
async function receiver(): Promise<Receiver> {
  const calls: Receiver['calls'] = [];
  const srv = http.createServer((req, res) => { const c: Buffer[] = []; req.on('data', (d) => c.push(d)); req.on('end', () => { const raw = Buffer.concat(c).toString(); let json: any = null; try { json = JSON.parse(raw); } catch { /* */ } calls.push({ headers: req.headers, raw, json }); res.statusCode = 200; res.end('ok'); }); });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${(srv.address() as any).port}/hook`, calls, close: () => new Promise<void>((r) => srv.close(() => r())) };
}

// ---------------------------------------------------------------------------------------------
describe('Serving the specification', () => {
  it('GET /openapi/v1.json is public, static, cacheable, secret-free and equals the checked-in artifact; no interactive docs or other specs are exposed', async () => {
    const res = await fetch(`${h.baseUrl}/openapi/v1.json`);
    assert.equal(res.status, 200); assert.match(res.headers.get('content-type') ?? '', /application\/json/);
    assert.match(res.headers.get('cache-control') ?? '', /public, max-age=\d+/); assert.equal(res.headers.get('set-cookie'), null);
    const text = await res.text();
    assert.deepEqual(JSON.parse(text), JSON.parse(fs.readFileSync('docs/openapi/v1.json', 'utf8')));
    const etag = res.headers.get('etag')!; assert.ok(etag);
    assert.equal((await fetch(`${h.baseUrl}/openapi/v1.json`, { headers: { 'if-none-match': etag } })).status, 304);
    assert.equal(/ssk_[0-9a-f]{8}_[0-9a-f]{40}|whsec_[0-9a-f]{32}|secret/i.test(text.replace(/signing secret|webhook secret|secret\b[^"]{0,40}/gi, '')), false);
    for (const p of Object.keys(JSON.parse(text).paths)) assert.match(p, /^\/v1\//);
    for (const p of ['/docs', '/api-docs', '/swagger', '/swagger.json', '/openapi.json', '/api/openapi.json', '/openapi/admin.json', '/openapi/internal.json']) {
      const r = await fetch(`${h.baseUrl}${p}`); const body = await r.text();
      assert.equal(r.status === 200 && /"openapi"\s*:|swagger-ui|redoc/i.test(body), false, `${p} must not serve documentation`);
    }
    assert.equal((await fetch(`${h.baseUrl}/v1/openapi.json`)).status, 401, '/v1 stays fully authenticated');
  });
});

describe('Success contracts (every response checked against the document)', () => {
  it('account, quote, create, replay, get (by id and by tracking number), status, tracking', async () => {
    await kit.onlyRiders([R_.babatunde]);
    const acct = await v1('GET', '/v1/account'); ok(acct, 'GET', '/v1/account', 'Account', R.Account, 200);
    assert.deepEqual([...acct.body.api_key.scopes].sort(), [...API_SCOPES].sort());

    const q = await v1('POST', '/v1/quotes', { body: quoteBody }); ok(q, 'POST', '/v1/quotes', 'Quote', R.Quote, 201);
    const headers = idem();
    const created = await v1('POST', '/v1/deliveries', { body: deliveryBody({ quote_id: q.body.id, external_reference: `EXT-${Date.now()}`, metadata: { channel: 'web' } }), headers });
    ok(created, 'POST', '/v1/deliveries', 'Delivery', R.Delivery, 201);
    const d = created.body;
    assert.match(d.handover_code, /^\d{4}$/); assert.equal(d.source, 'api'); assert.equal(d.payment.method, 'wallet');
    assert.equal(d.pricing.total, q.body.total, 'the quote price is honoured');
    assert.equal(created.headers.get('idempotent-replayed'), null);

    const again = await v1('POST', '/v1/deliveries', { body: deliveryBody({ quote_id: q.body.id, external_reference: d.external_reference, metadata: { channel: 'web' } }), headers });
    assert.equal(again.status, 201); assert.equal(again.headers.get('idempotent-replayed'), 'true'); assert.deepEqual(again.body, created.body, 'replay returns the original body');
    assert.equal(await h.prisma.delivery.count({ where: { externalReference: d.external_reference } }), 1, 'no second delivery');

    const one = await v1('GET', `/v1/deliveries/${d.id}`); ok(one, 'GET', '/v1/deliveries/{id}', 'Delivery', R.Delivery, 200);
    const byTn = await v1('GET', `/v1/deliveries/${d.tracking_number}`); assert.equal(byTn.status, 200); assert.equal(byTn.body.id, d.id);
    const st = await v1('GET', `/v1/deliveries/${d.id}/status`); ok(st, 'GET', '/v1/deliveries/{id}/status', 'DeliveryStatusObject', R.DeliveryStatusObject, 200);
    assert.ok(st.body.history.length >= 3);
    const tr = await v1('GET', `/v1/deliveries/${d.id}/tracking`); ok(tr, 'GET', '/v1/deliveries/{id}/tracking', 'Tracking', R.Tracking, 200);
    assert.equal(tr.body.location, null, 'no position before the rider is live');
  });

  it('live tracking exposes the rider and position only while the delivery is live; the handover code disappears when finished; lists never contain it', async () => {
    await kit.onlyRiders([R_.tunde]);
    const d = (await create()).body;
    const rt = await kit.riderToken(d.id ? (await h.prisma.delivery.findUniqueOrThrow({ where: { id: d.id } })).riderId! : '');
    await kit.toInTransit(rt, d.id);
    const { resetLocationThrottle } = await import('../realtime/locationService'); resetLocationThrottle();
    assert.equal((await h.call('POST', '/api/rider/location', { token: rt, body: { lat: 6.44, lng: 3.43, speedKmh: 20 } })).status, 200);
    // the position is stored in the background after the ping is answered
    const live = await eventually(() => v1('GET', `/v1/deliveries/${d.id}/tracking`), (r) => r.body?.location?.lat === 6.44); ok(live, 'GET', '/v1/deliveries/{id}/tracking', 'Tracking', R.Tracking, 200);
    assert.equal(live.body.live, true); assert.equal(live.body.location.lat, 6.44); assert.ok(live.body.rider.plate);
    const g = await v1('GET', `/v1/deliveries/${d.id}`); assert.ok(g.body.rider); assert.match(g.body.handover_code, /^\d{4}$/);
    const list = await v1('GET', '/v1/deliveries?limit=100'); assert.equal(list.raw.includes('handover_code'), false);
    // the lifecycle belongs to the platform: no client can set a status, and cancel is refused once the parcel is picked up
    err(await v1('POST', `/v1/deliveries/${d.id}/cancel`, { body: {} }), 'POST', '/v1/deliveries/{id}/cancel', 409, 'invalid_state_transition');
    for (const [m, p, b] of [['PATCH', `/v1/deliveries/${d.id}`, { status: 'delivered' }], ['PUT', `/v1/deliveries/${d.id}`, { status: 'delivered' }], ['POST', `/v1/deliveries/${d.id}/status`, { status: 'delivered' }], ['POST', `/v1/deliveries/${d.id}/deliver`, {}]] as const) {
      const r = await v1(m, p, { body: b }); assert.equal(r.status, 404, `${m} ${p}`); assert.equal(r.body.error.code, 'unknown_endpoint');
    }
    const otp = g.body.handover_code;
    assert.equal((await h.call('POST', `/api/deliveries/${d.id}/verify-otp`, { token: rt, body: { otp } })).status, 200);
    const done = await v1('GET', `/v1/deliveries/${d.id}`); assert.equal(done.body.status, 'delivered'); assert.equal('handover_code' in done.body, false, 'no code once finished');
    assert.equal(done.body.payment.status, 'released_to_rider');
    err(await v1('POST', `/v1/deliveries/${d.id}/cancel`, { body: {} }), 'POST', '/v1/deliveries/{id}/cancel', 409, 'invalid_state_transition');
  });

  it('list: newest first, cursor pagination, filters (status, external_reference, q, source, from/to), documented defaults and bounds', async () => {
    await kit.onlyRiders([]);
    const refs = [1, 2, 3].map((i) => `LIST-${Date.now()}-${i}`);
    for (const r of refs) assert.equal((await create({ external_reference: r })).status, 201);
    const p1 = await v1('GET', '/v1/deliveries?limit=2'); ok(p1, 'GET', '/v1/deliveries', 'DeliveryList', R.DeliveryList, 200);
    assert.equal(p1.body.data.length, 2); assert.equal(p1.body.has_more, true); assert.ok(p1.body.next_cursor);
    assert.ok(new Date(p1.body.data[0].created_at) >= new Date(p1.body.data[1].created_at), 'newest first');
    const p2 = await v1('GET', `/v1/deliveries?limit=2&cursor=${encodeURIComponent(p1.body.next_cursor)}`); ok(p2, 'GET', '/v1/deliveries', 'DeliveryList', R.DeliveryList, 200);
    assert.equal(p2.body.data.some((x: any) => p1.body.data.some((y: any) => y.id === x.id)), false, 'pages do not overlap');
    const ext = await v1('GET', `/v1/deliveries?external_reference=${refs[1]}`); assert.deepEqual(ext.body.data.map((x: any) => x.external_reference), [refs[1]]);
    assert.ok((await v1('GET', `/v1/deliveries?q=${refs[2]}`)).body.data.length === 1);
    const searching = await v1('GET', '/v1/deliveries?status=searching_for_rider,SEARCHING_FOR_RIDER&limit=100'); assert.ok(searching.body.data.length >= 3); assert.ok(searching.body.data.every((x: any) => x.status === 'searching_for_rider'));
    assert.ok((await v1('GET', '/v1/deliveries?source=API&limit=100')).body.data.every((x: any) => x.source === 'api'));
    assert.equal((await v1('GET', `/v1/deliveries?from=${new Date(Date.now() + 3600_000).toISOString()}`)).body.data.length, 0);
    assert.equal((await v1('GET', '/v1/deliveries')).body.data.length <= 50, true, 'default page size is at most 50');
    // documented behaviour for unknown status values: ignored (the filter is not applied)
    const unknown = await v1('GET', '/v1/deliveries?status=not_a_status&limit=100'); assert.equal(unknown.status, 200);
    assert.ok(unknown.body.data.length >= 3, 'unknown status values are ignored, not an error');
    for (const bad of ['limit=0', 'limit=101', 'limit=abc', 'source=api', 'from=yesterday']) err(await v1('GET', `/v1/deliveries?${bad}`), 'GET', '/v1/deliveries', 400, 'invalid_request');
  });

  it('cancel before pickup refunds the escrow to the business wallet exactly as documented', async () => {
    await kit.onlyRiders([]);
    const before = (await v1('GET', '/v1/account')).body.wallet;
    const d = (await create()).body;
    const mid = (await v1('GET', '/v1/account')).body.wallet;
    assert.equal(mid.held_in_escrow, before.held_in_escrow + d.pricing.total); assert.equal(mid.balance, before.balance - d.pricing.total);
    const c = await v1('POST', `/v1/deliveries/${d.id}/cancel`, { body: { reason: 'Customer changed their mind' } }); ok(c, 'POST', '/v1/deliveries/{id}/cancel', 'Delivery', R.Delivery, 200);
    assert.equal(c.body.status, 'cancelled'); assert.equal(c.body.cancellation_reason, 'Customer changed their mind'); assert.equal(c.body.payment.status, 'refunded_to_merchant'); assert.equal('handover_code' in c.body, false);
    assert.deepEqual((await v1('GET', '/v1/account')).body.wallet, before, 'wallet is whole again');
    assert.equal((await v1('POST', `/v1/deliveries/${(await create()).body.id}/cancel`)).status, 200, 'cancel with no body works (reason optional)');
  });

  it('payment fields in the request are ignored: API deliveries are always paid from the wallet, with no provider payment or redirect', async () => {
    const before = await h.prisma.payment.count();
    const d = await create({ payment_method: 'PAYSTACK', paymentMethod: 'PAYSTACK', callback_url: 'https://evil.example.com/cb' });
    assert.equal(d.status, 201); assert.equal(d.body.payment.method, 'wallet'); assert.match(d.body.payment.reference, /^HOLD-/, 'the wallet hold reference, as documented');
    assert.equal(await h.prisma.payment.count(), before, 'no provider payment was created');
    assert.equal(d.raw.includes('authorization_url') || d.raw.includes('checkout'), false);
    assert.equal(JSON.stringify(doc.paths).includes('authorization_url'), false, 'the contract has no checkout redirect field');
  });
});

// ---------------------------------------------------------------------------------------------
describe('Error contracts (one format; every code asserted is documented for that operation and status)', () => {
  it('authentication: missing, malformed, unknown, revoked and expired keys; unauthenticated unknown paths', async () => {
    err(await v1('GET', '/v1/account', { key: null }), 'GET', '/v1/account', 401, 'invalid_api_key');
    err(await v1('GET', '/v1/account', { key: 'not-a-key' }), 'GET', '/v1/account', 401, 'invalid_api_key');
    err(await v1('GET', '/v1/account', { key: `ssk_${'0'.repeat(8)}_${'0'.repeat(48)}` }), 'GET', '/v1/account', 401, 'invalid_api_key');
    const wrongSecret = KEY.slice(0, -4) + (KEY.endsWith('0000') ? '1111' : '0000'); err(await v1('GET', '/v1/account', { key: wrongSecret }), 'GET', '/v1/account', 401, 'invalid_api_key');
    assert.equal((await v1('GET', '/v1/account', { key: null, headers: { authorization: `Basic ${Buffer.from('a:b').toString('base64')}` } })).status, 401);
    assert.equal((await fetch(`${h.baseUrl}/v1/account?api_key=${KEY}`)).status, 401, 'keys in the query string are not accepted');
    const unk = await v1('GET', '/v1/nope', { key: null }); assert.equal(unk.status, 401); conforms('Error', R.ErrorBody, unk.body, 'unauth unknown path');
    // documented: body-parser errors precede authentication, but still carry a request id and use the one error format
    err(await v1('POST', '/v1/quotes', { key: null, raw: '{ broken' }), 'POST', '/v1/quotes', 400, 'invalid_json');
    err(await v1('POST', '/v1/quotes', { key: null, raw: JSON.stringify({ x: 'a'.repeat(120_000) }) }), 'POST', '/v1/quotes', 413, 'payload_too_large');
    // revoked / expired
    const mk = async (extra: Record<string, unknown> = {}) => (await h.call('POST', '/api/business/api-keys', { token: ownerTok, body: { name: 'tmp', scopes: ['account:read'], ...extra } })).body;
    const rev = await mk(); assert.equal((await v1('GET', '/v1/account', { key: rev.key })).status, 200);
    assert.ok([200, 204].includes((await h.call('DELETE', `/api/business/api-keys/${rev.data.id}`, { token: ownerTok })).status));
    err(await v1('GET', '/v1/account', { key: rev.key }), 'GET', '/v1/account', 401, 'api_key_revoked');
    const exp = await mk(); await h.prisma.apiKey.update({ where: { id: exp.data.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    err(await v1('GET', '/v1/account', { key: exp.key }), 'GET', '/v1/account', 401, 'api_key_expired');
  });

  it('authorization: scopes are enforced per endpoint; an inactive business is refused', async () => {
    const ro = (await h.call('POST', '/api/business/api-keys', { token: ownerTok, body: { name: 'read-only', scopes: ['deliveries:read'] } })).body.key;
    err(await v1('POST', '/v1/quotes', { key: ro, body: quoteBody }), 'POST', '/v1/quotes', 403, 'insufficient_scope');
    err(await create({}, idem()).then(() => v1('POST', '/v1/deliveries', { key: ro, body: deliveryBody(), headers: idem() })), 'POST', '/v1/deliveries', 403, 'insufficient_scope');
    err(await v1('GET', '/v1/account', { key: ro }), 'GET', '/v1/account', 403, 'insufficient_scope');
    err(await v1('GET', '/v1/webhook-endpoints', { key: ro }), 'GET', '/v1/webhook-endpoints', 403, 'insufficient_scope');
    assert.equal((await v1('GET', '/v1/deliveries', { key: ro })).status, 200);
    // every operation in the document lists insufficient_scope under 403
    for (const [p, item] of Object.entries<any>(doc.paths)) for (const [m, op] of Object.entries<any>(item)) assert.ok(op.responses['403']['x-codes'].includes('insufficient_scope'), `${m} ${p}`);
    const biz = await h.prisma.business.findFirstOrThrow({ where: { user: { email: 'merchant@swiftsend.test' } } });
    await h.prisma.business.update({ where: { id: biz.id }, data: { isDeleted: true } });
    try { err(await v1('GET', '/v1/account'), 'GET', '/v1/account', 403, 'account_inactive'); } finally { await h.prisma.business.update({ where: { id: biz.id }, data: { isDeleted: false } }); }
  });

  it('validation: invalid body, invalid JSON, oversized body, field-level details', async () => {
    const bad = await v1('POST', '/v1/deliveries', { body: { pickup: { address: 'x', lat: 999, lng: 3 }, dropoff: {}, package: {} }, headers: idem() });
    err(bad, 'POST', '/v1/deliveries', 400, 'invalid_request');
    assert.ok(Object.keys(bad.body.error.details).length >= 4); assert.ok('pickup.lat' in bad.body.error.details);
    err(await v1('POST', '/v1/quotes', { body: { pickup: { lat: 'x' } } }), 'POST', '/v1/quotes', 400, 'invalid_request');
    err(await v1('POST', '/v1/deliveries', { raw: '{ not json', headers: idem() }), 'POST', '/v1/deliveries', 400, 'invalid_json');
    err(await v1('POST', '/v1/quotes', { raw: JSON.stringify({ x: 'a'.repeat(120_000) }) }), 'POST', '/v1/quotes', 413, 'payload_too_large');
    err(await v1('POST', '/v1/deliveries', { body: deliveryBody({ package: { description: 'x', weight_kg: 500 } }), headers: idem() }), 'POST', '/v1/deliveries', 400, 'invalid_request');
    err(await v1('POST', '/v1/deliveries', { body: deliveryBody({ metadata: Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`k${i}`, 'v'])) }), headers: idem() }), 'POST', '/v1/deliveries', 400, 'invalid_request');
  });

  it('idempotency: required, length-checked, replay-safe, reuse with a different body is rejected; failures are not cached', async () => {
    err(await v1('POST', '/v1/deliveries', { body: deliveryBody() }), 'POST', '/v1/deliveries', 400, 'idempotency_key_required');
    err(await v1('POST', '/v1/deliveries', { body: deliveryBody(), headers: { 'idempotency-key': 'short' } }), 'POST', '/v1/deliveries', 400, 'invalid_idempotency_key');
    err(await v1('POST', '/v1/deliveries', { body: deliveryBody(), headers: { 'idempotency-key': 'k'.repeat(129) } }), 'POST', '/v1/deliveries', 400, 'invalid_idempotency_key');
    const key = `reuse-${crypto.randomUUID()}`;
    assert.equal((await v1('POST', '/v1/deliveries', { body: deliveryBody({ external_reference: `IDEM-${Date.now()}` }), headers: { 'idempotency-key': key } })).status, 201);
    err(await v1('POST', '/v1/deliveries', { body: deliveryBody({ package: { description: 'different', weight_kg: 2 } }), headers: { 'idempotency-key': key } }), 'POST', '/v1/deliveries', 422, 'idempotency_key_reused');
    // a rejected request does not burn the key: fix the request and retry with the same key
    const k2 = `retry-${crypto.randomUUID()}`;
    err(await v1('POST', '/v1/deliveries', { body: { pickup: {} }, headers: { 'idempotency-key': k2 } }), 'POST', '/v1/deliveries', 400, 'invalid_request');
    assert.equal((await v1('POST', '/v1/deliveries', { body: deliveryBody(), headers: { 'idempotency-key': k2 } })).status, 201);
    // keys are scoped to the business: the same key string is independent for another business's key (checked in the tenant tests of phase 2)
  });

  it('quotes: unknown, reused, mismatched and expired quotes; duplicate external references; unknown branch', async () => {
    err(await create({ quote_id: crypto.randomUUID() }), 'POST', '/v1/deliveries', 404, 'quote_not_found');
    err(await create({ branch_id: crypto.randomUUID() }), 'POST', '/v1/deliveries', 404, 'branch_not_found');
    const q = (await v1('POST', '/v1/quotes', { body: quoteBody })).body;
    assert.equal((await create({ quote_id: q.id })).status, 201);
    err(await create({ quote_id: q.id }), 'POST', '/v1/deliveries', 409, 'quote_already_used');
    const q2 = (await v1('POST', '/v1/quotes', { body: quoteBody })).body;
    err(await create({ quote_id: q2.id, package: { description: 'heavy', weight_kg: 40 } }), 'POST', '/v1/deliveries', 409, 'quote_mismatch');
    const q3 = (await v1('POST', '/v1/quotes', { body: quoteBody })).body;
    await h.prisma.deliveryQuote.update({ where: { id: q3.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    err(await create({ quote_id: q3.id }), 'POST', '/v1/deliveries', 410, 'quote_expired');
    const ref = `DUP-${Date.now()}`;
    assert.equal((await create({ external_reference: ref })).status, 201);
    const dup = await create({ external_reference: ref }); err(dup, 'POST', '/v1/deliveries', 409, 'duplicate_external_reference'); assert.ok(dup.body.error.details.deliveryId);
  });

  it('wallet: a business that cannot afford the fare gets 402 insufficient_funds and nothing is created', async () => {
    const owner2 = await h.login('merchant2@swiftsend.test');
    const key2 = (await h.call('POST', '/api/business/api-keys', { token: owner2.token, body: { name: 'poor', scopes: [...API_SCOPES] } })).body.key;
    const before = await h.prisma.delivery.count();
    const w = await h.prisma.wallet.findFirst({ where: { business: { user: { email: 'merchant2@swiftsend.test' } } } });
    if (w) await h.prisma.wallet.update({ where: { id: w.id }, data: { balanceNgn: 0 } });
    const r = await v1('POST', '/v1/deliveries', { key: key2, body: deliveryBody(), headers: idem() });
    err(r, 'POST', '/v1/deliveries', 402, 'insufficient_funds');
    assert.equal(await h.prisma.delivery.count(), before, 'no delivery is created for a failed payment');
  });

  it('tenancy: unknown ids and other businesses\' ids are indistinguishable 404s on every id route', async () => {
    const owner2 = await h.login('merchant2@swiftsend.test');
    const key2 = (await h.call('POST', '/api/business/api-keys', { token: owner2.token, body: { name: 'other tenant', scopes: [...API_SCOPES] } })).body.key;
    const mine = (await create()).body;
    const probes: Array<[string, string, string, unknown?]> = [['GET', '/v1/deliveries/{id}', `/v1/deliveries/${mine.id}`], ['GET', '/v1/deliveries/{id}/status', `/v1/deliveries/${mine.id}/status`], ['GET', '/v1/deliveries/{id}/tracking', `/v1/deliveries/${mine.id}/tracking`], ['POST', '/v1/deliveries/{id}/cancel', `/v1/deliveries/${mine.id}/cancel`, {}]];
    for (const [m, tpl, path, body] of probes) {
      const foreign = await v1(m, path, { key: key2, body }); err(foreign, m, tpl, 404, 'not_found');
      const missing = await v1(m, path.replace(mine.id, crypto.randomUUID()), { body }); err(missing, m, tpl, 404, 'not_found');
      assert.equal(foreign.body.error.message, missing.body.error.message, `${m} ${tpl}: foreign and missing look the same`);
    }
    assert.equal((await v1('GET', `/v1/deliveries/${mine.id}`)).status, 200, 'the owner still sees it');
    assert.equal((await v1('GET', '/v1/deliveries?limit=100', { key: key2 })).body.data.some((d: any) => d.id === mine.id), false);
  });

  it('rate limiting: 429 with Retry-After and the documented headers; unknown endpoints and wrong methods are 404 unknown_endpoint', async () => {
    const prev = process.env.MERCHANT_API_RATE_LIMIT; process.env.MERCHANT_API_RATE_LIMIT = '3';
    (rl.getRateLimitStore() as any).reset?.();
    try {
      for (let i = 0; i < 3; i++) { const r = await v1('GET', '/v1/account'); assert.equal(r.status, 200); assert.equal(r.headers.get('x-ratelimit-limit'), '3'); assert.equal(r.headers.get('x-ratelimit-remaining'), String(2 - i)); }
      const limited = await v1('GET', '/v1/account'); err(limited, 'GET', '/v1/account', 429, 'rate_limited');
      assert.ok(Number(limited.headers.get('retry-after')) >= 1); assert.equal(limited.headers.get('x-ratelimit-remaining'), '0');
    } finally { if (prev === undefined) delete process.env.MERCHANT_API_RATE_LIMIT; else process.env.MERCHANT_API_RATE_LIMIT = prev; (rl.getRateLimitStore() as any).reset?.(); }
    const nope = await v1('GET', '/v1/does-not-exist'); assert.equal(nope.status, 404); assert.equal(nope.body.error.code, 'unknown_endpoint'); conforms('Error', R.ErrorBody, nope.body, 'unknown');
    const wrong = await v1('DELETE', '/v1/account'); assert.equal(wrong.status, 404, 'a wrong method is reported like an unknown endpoint (documented, not 405)'); assert.equal(wrong.body.error.code, 'unknown_endpoint');
    assert.match(DESCRIPTION, /not 405/);
  });
});

// ---------------------------------------------------------------------------------------------
describe('Webhooks: management contracts and delivered payloads', () => {
  it('endpoint CRUD, secret handling, event history, replay and test events conform to the document', async () => {
    const rx = await receiver();
    try {
      const created = await v1('POST', '/v1/webhook-endpoints', { body: { url: rx.url, events: ['delivery.created', 'delivery.cancelled', 'webhook.test'], description: 'contract' } });
      ok(created, 'POST', '/v1/webhook-endpoints', 'WebhookEndpointCreated', R.WebhookEndpointCreated, 201);
      const ep = created.body; const secret = ep.secret;
      const list = await v1('GET', '/v1/webhook-endpoints'); ok(list, 'GET', '/v1/webhook-endpoints', 'WebhookEndpointList', R.WebhookEndpointList, 200);
      assert.equal(list.raw.includes(secret), false, 'the secret is shown once and never listed'); assert.ok(list.body.available_events.length >= 17);
      const up = await v1('PATCH', `/v1/webhook-endpoints/${ep.id}`, { body: { description: null, events: ['delivery.created'] } }); ok(up, 'PATCH', '/v1/webhook-endpoints/{id}', 'WebhookEndpoint', R.WebhookEndpoint, 200);
      assert.deepEqual(up.body.events, ['delivery.created']);
      await v1('PATCH', `/v1/webhook-endpoints/${ep.id}`, { body: { events: ['*'] } }).then((r) => assert.ok([200, 400].includes(r.status)));
      await v1('PATCH', `/v1/webhook-endpoints/${ep.id}`, { body: { events: ['delivery.created', 'delivery.cancelled', 'webhook.test'] } });

      // a delivery produces signed, schema-valid events
      await kit.onlyRiders([]);
      const d = (await create({ external_reference: `HOOK-${Date.now()}` })).body;
      await v1('POST', `/v1/deliveries/${d.id}/cancel`, { body: { reason: 'webhook contract' } });
      const tst = await v1('POST', `/v1/webhook-endpoints/${ep.id}/test`); ok(tst, 'POST', '/v1/webhook-endpoints/{id}/test', 'TestEventQueued', R.TestEventQueued, 202);
      await outbound.processWebhooksNow();
      const mine = rx.calls.filter((c) => c.json?.type === 'webhook.test' || c.json?.data?.delivery?.id === d.id);
      const types = mine.map((c) => c.json.type).sort(); assert.deepEqual(types, ['delivery.cancelled', 'delivery.created', 'webhook.test']);
      for (const c of mine) {
        conforms('WebhookEvent', R.WebhookEvent, c.json, `webhook ${c.json.type}`);
        assert.equal(verifyFn(secret, c.raw, String(c.headers['x-swiftsend-signature'])), true, 'the documented verification algorithm accepts a genuine delivery');
        assert.equal(verifyFn('whsec_wrong', c.raw, String(c.headers['x-swiftsend-signature'])), false);
        assert.equal(c.headers['x-swiftsend-event'], c.json.type); assert.equal(c.headers['x-swiftsend-event-id'], c.json.id); assert.equal(c.headers['x-swiftsend-delivery-attempt'], '1');
        assert.equal(c.headers['user-agent'], 'SwiftSend-Webhooks/1.0'); assert.match(String(c.headers['content-type']), /application\/json/);
        assert.equal(c.raw.includes('handover_code'), false, 'webhook payloads never carry the handover code');
      }
      const created_ = mine.find((c) => c.json.type === 'delivery.created')!.json; assert.equal(created_.data.previous_status, null); assert.equal(created_.data.delivery.external_reference, d.external_reference);
      assert.equal(mine.find((c) => c.json.type === 'delivery.cancelled')!.json.data.delivery.payment.status, 'refunded_to_merchant');

      const ev = await v1('GET', `/v1/webhook-events?limit=5&delivery_id=${d.id}`); ok(ev, 'GET', '/v1/webhook-events', 'WebhookEventList', R.WebhookEventList, 200);
      assert.ok(ev.body.data.length >= 2); assert.ok(ev.body.data.every((e: any) => e.delivery_id === d.id)); assert.equal(ev.body.data[0].deliveries[0].status, 'success');
      assert.ok(ev.body.data[0].deliveries[0].attempt_log.length >= 1);
      assert.ok((await v1('GET', '/v1/webhook-events?type=webhook.test')).body.data.every((e: any) => e.type === 'webhook.test'));
      err(await v1('GET', '/v1/webhook-events?limit=500'), 'GET', '/v1/webhook-events', 400, 'invalid_request');

      const before = rx.calls.length; const first = ev.body.data[0];
      const rp = await v1('POST', `/v1/webhook-events/${first.id}/replay`, { body: { endpoint_id: ep.id } }); ok(rp, 'POST', '/v1/webhook-events/{id}/replay', 'ReplayQueued', R.ReplayQueued, 202); assert.equal(rp.body.queued, 1);
      await outbound.processWebhooksNow();
      assert.equal(rx.calls.length, before + 1); assert.equal(rx.calls[rx.calls.length - 1].json.id, first.id, 'a replay carries the same event id');
      err(await v1('POST', `/v1/webhook-events/${crypto.randomUUID()}/replay`, { body: {} }), 'POST', '/v1/webhook-events/{id}/replay', 404, 'not_found');

      const rot = await v1('POST', `/v1/webhook-endpoints/${ep.id}/rotate-secret`); ok(rot, 'POST', '/v1/webhook-endpoints/{id}/rotate-secret', 'RotatedSecret', R.RotatedSecret, 200); assert.notEqual(rot.body.secret, secret);
      const del = await v1('DELETE', `/v1/webhook-endpoints/${ep.id}`); assert.equal(del.status, 204); assert.equal(del.raw, ''); ok(del, 'DELETE', '/v1/webhook-endpoints/{id}');
      err(await v1('DELETE', `/v1/webhook-endpoints/${ep.id}`), 'DELETE', '/v1/webhook-endpoints/{id}', 404, 'not_found');
      for (const [m, p] of [['PATCH', `/v1/webhook-endpoints/${ep.id}`], ['POST', `/v1/webhook-endpoints/${ep.id}/rotate-secret`], ['POST', `/v1/webhook-endpoints/${ep.id}/test`]] as const) err(await v1(m, p, { body: {} }), m, p.replace(ep.id, '{id}'), 404, 'not_found');
    } finally { await rx.close(); await h.prisma.webhookEndpoint.deleteMany({}); }
  });

  it('webhook registration errors and limits: unsafe URLs, unknown events, the 10-endpoint cap', async () => {
    for (const url of ['https://user:pw@example.com/hook', 'ftp://example.com/hook', 'not a url', 'http://169.254.169.254/latest']) {
      const r = await v1('POST', '/v1/webhook-endpoints', { body: { url } });
      if (r.status === 201) { await h.prisma.webhookEndpoint.deleteMany({}); assert.equal(url, 'http://169.254.169.254/latest', 'only the link-local URL may pass in the test environment, which allows private targets'); continue; }
      err(r, 'POST', '/v1/webhook-endpoints', 400, 'invalid_webhook_url');
    }
    err(await v1('POST', '/v1/webhook-endpoints', { body: { url: 'https://example.com/hook', events: ['delivery.exploded'] } }), 'POST', '/v1/webhook-endpoints', 400, 'invalid_events');
    err(await v1('POST', '/v1/webhook-endpoints', { body: {} }), 'POST', '/v1/webhook-endpoints', 400, 'invalid_request');
    const rx = await receiver();
    try {
      await h.prisma.webhookEndpoint.deleteMany({});
      for (let i = 0; i < 10; i++) assert.equal((await v1('POST', '/v1/webhook-endpoints', { body: { url: rx.url } })).status, 201);
      err(await v1('POST', '/v1/webhook-endpoints', { body: { url: rx.url } }), 'POST', '/v1/webhook-endpoints', 409, 'endpoint_limit');
    } finally { await rx.close(); await h.prisma.webhookEndpoint.deleteMany({}); }
  });
});

describe('Documented error codes are reachable or demonstrably present', () => {
  it('every error code in the document that this suite cannot trigger is listed here with the reason, so none is silently untested', () => {
    const triggered = new Set(['invalid_api_key', 'api_key_revoked', 'api_key_expired', 'insufficient_scope', 'account_inactive', 'invalid_request', 'invalid_json', 'payload_too_large', 'rate_limited', 'not_found',
      'idempotency_key_required', 'invalid_idempotency_key', 'insufficient_funds', 'quote_not_found', 'branch_not_found', 'quote_already_used', 'quote_mismatch', 'duplicate_external_reference', 'quote_expired',
      'idempotency_key_reused', 'invalid_state_transition', 'invalid_webhook_url', 'invalid_events', 'endpoint_limit']);
    const notTriggerable: Record<string, string> = {
      internal_error: 'unexpected server failure; produced by the generic error handler for any unhandled exception',
      idempotency_in_progress: 'needs two truly concurrent identical requests; covered by the idempotency unit tests of Phase 2',
      idempotency_conflict: 'race between two inserts of the same key; same as above',
      transition_not_permitted: 'the state machine allows a business to cancel wherever the lifecycle allows any cancel; the code exists for actor-restricted transitions',
    };
    const documented = new Set<string>();
    for (const item of Object.values<any>(doc.paths)) for (const op of Object.values<any>(item)) for (const r of Object.values<any>(op.responses)) for (const c of r['x-codes'] ?? []) documented.add(c);
    const untested = [...documented].filter((c) => !triggered.has(c) && !(c in notTriggerable));
    assert.deepEqual(untested, [], `documented codes with no test and no explanation: ${untested.join(', ')}`);
    for (const c of Object.keys(notTriggerable)) assert.ok(documented.has(c), `${c} should still be documented`);
  });
});
