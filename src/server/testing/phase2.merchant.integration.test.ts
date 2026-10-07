// Phase 2, stages 4-5: business management, public merchant API (/v1), outbound webhooks, adapter architecture.
// Real PostgreSQL, real HTTP; webhook receivers are real local HTTP servers.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { startHarness, Harness } from './harness';
import { makeKit, rnd } from './kit';
import { signWebhook, verifyWebhook } from '../integrations/webhookSignature';

let h: Harness;
let kit: ReturnType<typeof makeKit>;
let outbound: typeof import('../modules/webhooks/outbound');
let rl: typeof import('../modules/merchant/rateLimit');

const R = { babatunde: 'babatunde.lawal@swiftsend.test', tunde: 'tunde.adeyemi@swiftsend.test', emeka: 'emeka.okafor@swiftsend.test', chinedu: 'chinedu.eze@swiftsend.test' };

before(async () => {
  h = await startHarness();
  const { resetRateLimits } = await import('../auth/auth.middleware');
  kit = makeKit(h, resetRateLimits);
  outbound = await import('../modules/webhooks/outbound');
  rl = await import('../modules/merchant/rateLimit');
});
after(async () => { await h.stop(); });

// ------------------------------------------------------------------ helpers
const v1 = (key: string | undefined, method: string, url: string, body?: unknown, headers: Record<string, string> = {}) =>
  h.call(method, url, { token: key, body, headers });

const apiDelivery = (over: Record<string, any> = {}) => ({
  pickup: { address: '12 Admiralty Way, Lekki Phase 1', lat: 6.4474, lng: 3.4842, zone: 'Lekki Phase 1', contact_name: 'Aura Store', contact_phone: '+2348091112233' },
  dropoff: { address: '14 Adeola Odeku, Victoria Island', lat: 6.4281, lng: 3.4219, zone: 'Victoria Island (VI)', contact_name: 'Dr. Obi', contact_phone: '+2348031112222' },
  package: { description: 'Silk scarf', weight_kg: 1.2, fragile: true },
  external_reference: `ORD-${rnd()}`,
  ...over,
});
const idem = () => ({ 'Idempotency-Key': `idem-${rnd()}-${rnd()}` });

async function newKey(ownerToken: string, scopes?: string[], name = 'test key') {
  const r = await h.call('POST', '/api/business/api-keys', { token: ownerToken, body: { name, ...(scopes ? { scopes } : {}) } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return { key: r.body.key as string, id: r.body.data.id as string };
}

function receiver() {
  const calls: Array<{ headers: http.IncomingHttpHeaders; body: string; json: any }> = [];
  let respond: () => { status: number; headers?: Record<string, string> } = () => ({ status: 200 });
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      let json: any = null; try { json = JSON.parse(body); } catch { /* */ }
      calls.push({ headers: req.headers, body, json });
      const r = respond();
      res.writeHead(r.status, r.headers);
      res.end('ok');
    });
  });
  return new Promise<{ url: string; calls: typeof calls; respond: (f: typeof respond) => void; close: () => Promise<void> }>((resolve) =>
    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as any).port;
      resolve({ url: `http://127.0.0.1:${port}/hook`, calls, respond: (f) => { respond = f; }, close: () => new Promise<void>((r) => server.close(() => r())) });
    }));
}

const types = (calls: Array<{ json: any }>) => calls.map((c) => c.json?.type);

async function endpointFor(ownerToken: string, url: string, events?: string[]) {
  const r = await h.call('POST', '/api/business/webhooks', { token: ownerToken, body: { url, ...(events ? { events } : {}) } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return { id: r.body.data.id as string, secret: r.body.secret as string };
}

// =============================================================================================
describe('Business management', () => {
  it('profile: owner edits (audited before/after); staff cannot; unknown fields are ignored; tenants are isolated', async () => {
    const owner = await h.login('merchant@swiftsend.test');
    const staff = await h.login('staff@swiftsend.test');
    const other = await h.login('merchant2@swiftsend.test');
    const g = await h.call('GET', '/api/business', { token: owner.token });
    assert.equal(g.body.data.businessName, 'Aura Luxe Lagos');
    assert.equal(g.body.data.wallet.balanceNgn > 0, true);
    assert.equal((await h.call('GET', '/api/business', { token: staff.token })).status, 200, 'staff can view');
    assert.equal((await h.call('PATCH', '/api/business', { token: staff.token, body: { supportPhone: '+2348000000000' } })).status, 403);
    const p = await h.call('PATCH', '/api/business', { token: owner.token, body: { supportPhone: '+2348012345678', websiteUrl: 'https://aura.example.com', verificationStatus: 'REJECTED', creditLimitNgn: 999999, userId: 'x', isPostpaidAllowed: true } });
    assert.equal(p.status, 200, JSON.stringify(p.body));
    assert.equal(p.body.data.supportPhone, '+2348012345678');
    const row = await h.prisma.business.findFirstOrThrow({ where: { businessName: 'Aura Luxe Lagos' } });
    assert.equal(row.verificationStatus, 'APPROVED', 'mass assignment of verification ignored');
    assert.equal(row.isPostpaidAllowed, false);
    assert.equal(row.creditLimitNgn.toNumber(), 0);
    assert.equal((await h.call('PATCH', '/api/business', { token: owner.token, body: { websiteUrl: 'javascript:alert(1)' } })).status, 400);
    assert.equal((await h.call('GET', '/api/business', { token: other.token })).body.data.businessName, 'Sahel Gadgets');
    const sa = await h.login('ops@swiftsend.test');
    const log = (await h.call('GET', '/api/admin/audit-logs?action=BUSINESS_PROFILE_UPDATED&limit=5', { token: sa.token })).body.data[0];
    assert.equal(log.oldValues.supportPhone, null);
    assert.equal(log.newValues.supportPhone, '+2348012345678');
    // customers / riders have no business
    assert.equal((await h.call('GET', '/api/business', { token: (await h.login('customer@swiftsend.test')).token })).status, 403);
  });

  it('branches: owner manages them, staff can only view, other businesses never see them; branch drives sender details', async () => {
    const owner = await h.login('merchant@swiftsend.test');
    const staff = await h.login('staff@swiftsend.test');
    const other = await h.login('merchant2@swiftsend.test');
    const body = { name: 'Lekki Boutique', address: '5 Fola Osibo, Lekki', latitude: 6.4474, longitude: 3.4842, contactName: 'Branch Manager', contactPhone: '+2348055500011', zoneName: 'Lekki Phase 1' };
    const c = await h.call('POST', '/api/business/branches', { token: owner.token, body });
    assert.equal(c.status, 201);
    assert.equal(c.body.data.isDefault, true, 'first branch becomes the default');
    const second = await h.call('POST', '/api/business/branches', { token: owner.token, body: { ...body, name: 'Ikeja Warehouse', isDefault: true } });
    assert.equal(second.body.data.isDefault, true);
    const list = (await h.call('GET', '/api/business/branches', { token: staff.token })).body.data;
    assert.equal(list.length, 2);
    assert.equal(list.filter((b: any) => b.isDefault).length, 1, 'exactly one default branch');
    assert.equal((await h.call('POST', '/api/business/branches', { token: staff.token, body })).status, 403);
    assert.equal((await h.call('GET', '/api/business/branches', { token: other.token })).body.data.length, 0);
    assert.equal((await h.call('PATCH', `/api/business/branches/${c.body.data.id}`, { token: other.token, body: { name: 'hijack' } })).status, 404);
    assert.equal((await h.call('DELETE', `/api/business/branches/${c.body.data.id}`, { token: other.token })).status, 404);
    assert.equal((await h.call('POST', '/api/business/branches', { token: owner.token, body: { name: 'x' } })).status, 400);
    // delivery from a branch: sender details come from the branch; a foreign branch id is refused
    await kit.onlyRiders([R.babatunde]);
    const d = await h.call('POST', '/api/deliveries', { token: owner.token, body: { pickupAddress: body.address, pickupLat: 6.4474, pickupLng: 3.4842, dropoffAddress: '14 Adeola Odeku', dropoffLat: 6.4281, dropoffLng: 3.4219, dropoffReceiverName: 'Obi', dropoffReceiverPhone: '+2348031112222', description: 'Parcel', weightKg: 1, branchId: c.body.data.id } });
    assert.equal(d.status, 201, JSON.stringify(d.body));
    assert.equal(d.body.data.pickupSenderName, 'Branch Manager');
    const foreign = await h.call('POST', '/api/deliveries', { token: other.token, body: { pickupAddress: body.address, pickupLat: 6.4474, pickupLng: 3.4842, dropoffAddress: '14 Adeola Odeku', dropoffLat: 6.4281, dropoffLng: 3.4219, dropoffReceiverName: 'Obi', dropoffReceiverPhone: '+2348031112222', description: 'Parcel', weightKg: 1, branchId: c.body.data.id } });
    assert.equal(foreign.status, 404);
    // deactivate
    assert.equal((await h.call('DELETE', `/api/business/branches/${second.body.data.id}`, { token: owner.token })).status, 200);
    assert.equal((await h.call('GET', '/api/business/branches', { token: owner.token })).body.data.length, 1);
  });

  it('staff: owner creates and removes logins; staff cannot manage staff; removal revokes access at once', async () => {
    const owner = await h.login('merchant2@swiftsend.test');
    const email = `staff${rnd()}@example.com`;
    const mk = await h.call('POST', '/api/business/staff', { token: owner.token, body: { email, phoneNumber: `080${Math.floor(10000000 + Math.random() * 89999999)}`, fullName: 'New Staffer', password: 'Str0ng!Passw0rd' } });
    assert.equal(mk.status, 201, JSON.stringify(mk.body));
    const staff = await h.login(email, 'Str0ng!Passw0rd');
    assert.equal(staff.user.role, 'BUSINESS_STAFF');
    assert.equal(staff.user.businessName, 'Sahel Gadgets');
    assert.equal((await h.call('POST', '/api/business/staff', { token: staff.token, body: {} })).status, 403);
    assert.equal((await h.call('GET', '/api/business/staff', { token: staff.token })).status, 403);
    assert.equal((await h.call('GET', '/api/wallet', { token: staff.token })).status, 200, 'staff see the business wallet');
    assert.equal((await h.call('POST', '/api/wallet/topup', { token: staff.token, body: { amountNgn: 1000 } })).status, 403);
    assert.equal((await h.call('POST', '/api/business/api-keys', { token: staff.token, body: { name: 'sneaky' } })).status, 403);
    // another business owner cannot touch this staff member
    const aura = await h.login('merchant@swiftsend.test');
    assert.equal((await h.call('DELETE', `/api/business/staff/${staff.user.id}`, { token: aura.token })).status, 404);
    assert.ok((await h.call('GET', '/api/business/staff', { token: aura.token })).body.data.every((s: any) => s.email !== email));
    // owner removes: session dies immediately
    assert.equal((await h.call('DELETE', `/api/business/staff/${staff.user.id}`, { token: owner.token })).status, 200);
    assert.equal((await h.call('GET', '/api/business', { token: staff.token })).status, 401);
    // the owner cannot remove themself through this route
    const ownerRow = await h.prisma.user.findUniqueOrThrow({ where: { email: 'merchant2@swiftsend.test' } });
    assert.equal((await h.call('DELETE', `/api/business/staff/${ownerRow.id}`, { token: owner.token })).status, 404);
  });

  it('business workflow: create, search, details, cancel, payment status, transaction history, report', async () => {
    const owner = await h.login('merchant@swiftsend.test');
    await kit.onlyRiders([R.babatunde, R.tunde, R.emeka]);
    const a = (await kit.create(owner.token, { description: 'invoice bundle alpha', dropoffReceiverName: 'Alpha Receiver' })).body.data;
    const b = (await kit.create(owner.token, { description: 'invoice bundle beta' })).body.data;
    assert.equal(a.merchantName, 'Aura Luxe Lagos');
    assert.equal(a.paymentStatus, 'HELD_IN_ESCROW');
    const found = (await h.call('GET', '/api/deliveries?q=alpha', { token: owner.token })).body.data;
    assert.equal(found.length, 1);
    assert.equal(found[0].id, a.id);
    await kit.status(owner.token, b.id, 'CANCELLED', 'duplicate order');
    assert.equal((await h.call('GET', '/api/deliveries?status=CANCELLED', { token: owner.token })).body.data.some((d: any) => d.id === b.id), true);
    const det = await kit.get(owner.token, a.id);
    assert.equal(det.source, 'WEB');
    assert.match(det.deliveryOtp, /^\d{4}$/);
    const txs = (await h.call('GET', '/api/wallet/transactions?limit=10', { token: owner.token })).body.data;
    assert.ok(txs.some((t: any) => t.type === 'DELIVERY_HOLD'));
    assert.ok(txs.some((t: any) => t.narration.includes('refund') || t.type === 'REFUND'));
    const rep = (await h.call('GET', '/api/business/reports/summary', { token: owner.token })).body.data;
    assert.ok(rep.totalDeliveries >= 2);
    assert.ok(rep.byStatus.CANCELLED >= 1);
    assert.ok(rep.totalSpendNgn > 0);
    const staffRep = await h.call('GET', '/api/business/reports/summary', { token: (await h.login('staff@swiftsend.test')).token });
    assert.equal(staffRep.status, 200);
    assert.equal((await h.call('GET', '/api/business/reports/summary', { token: (await h.login('customer@swiftsend.test')).token })).status, 403);
  });
});

// =============================================================================================
describe('API credentials', () => {
  it('keys are shown once, stored only as a hash, scoped, revocable, and bound to one business', async () => {
    const owner = await h.login('merchant@swiftsend.test');
    const { key, id } = await newKey(owner.token, undefined, 'primary');
    assert.match(key, /^ssk_[0-9a-f]{8}_[0-9a-f]{48}$/);
    const row = await h.prisma.apiKey.findUniqueOrThrow({ where: { id } });
    assert.notEqual(row.keyHash, key);
    assert.equal(JSON.stringify(row).includes(key.split('_')[2]), false, 'secret is not stored anywhere');
    const list = (await h.call('GET', '/api/business/api-keys', { token: owner.token })).body;
    assert.equal(JSON.stringify(list).includes(key.split('_')[2]), false, 'listing never reveals the key');
    assert.equal(list.data.find((k: any) => k.id === id).prefix.startsWith('ssk_'), true);
    // works, then revoked -> 401
    assert.equal((await v1(key, 'GET', '/v1/account')).status, 200);
    assert.equal((await h.call('DELETE', `/api/business/api-keys/${id}`, { token: owner.token })).status, 200);
    const dead = await v1(key, 'GET', '/v1/account');
    assert.equal(dead.status, 401);
    assert.equal(dead.body.error.code, 'api_key_revoked');
    // other tenants cannot see or revoke it
    const other = await h.login('merchant2@swiftsend.test');
    assert.ok((await h.call('GET', '/api/business/api-keys', { token: other.token })).body.data.every((k: any) => k.id !== id));
    const k2 = await newKey(owner.token);
    assert.equal((await h.call('DELETE', `/api/business/api-keys/${k2.id}`, { token: other.token })).status, 404);
    assert.equal((await v1(k2.key, 'GET', '/v1/account')).status, 200, 'still valid');
  });

  it('authentication failures are uniform and structured; expired keys are refused', async () => {
    const owner = await h.login('merchant@swiftsend.test');
    const { key, id } = await newKey(owner.token);
    for (const bad of [undefined, 'garbage', 'ssk_00000000_' + 'a'.repeat(48), key.slice(0, -1) + (key.endsWith('0') ? '1' : '0')]) {
      const r = await v1(bad, 'GET', '/v1/account');
      assert.equal(r.status, 401, String(bad));
      assert.equal(r.body.error.type, 'authentication_error');
      assert.equal(r.body.error.code, 'invalid_api_key');
      assert.match(r.body.error.request_id, /^req_[0-9a-f]{20}$/);
      assert.equal(r.headers.get('x-request-id'), r.body.error.request_id);
    }
    // a normal session token is not an API key
    assert.equal((await v1(owner.token, 'GET', '/v1/account')).status, 401);
    await h.prisma.apiKey.update({ where: { id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    assert.equal((await v1(key, 'GET', '/v1/account')).body.error.code, 'api_key_expired');
    assert.equal((await h.call('POST', '/api/business/api-keys', { token: owner.token, body: { name: 'x', expiresAt: '2001-01-01' } })).status, 400);
    assert.equal((await h.call('POST', '/api/business/api-keys', { token: owner.token, body: { name: 'x', scopes: ['admin:everything'] } })).status, 400);
  });

  it('scopes are enforced per endpoint', async () => {
    const owner = await h.login('merchant@swiftsend.test');
    const ro = await newKey(owner.token, ['deliveries:read', 'account:read']);
    assert.equal((await v1(ro.key, 'GET', '/v1/deliveries')).status, 200);
    const w = await v1(ro.key, 'POST', '/v1/deliveries', apiDelivery(), idem());
    assert.equal(w.status, 403);
    assert.equal(w.body.error.code, 'insufficient_scope');
    assert.equal((await v1(ro.key, 'POST', '/v1/quotes', { pickup: { lat: 6.4, lng: 3.4 }, dropoff: { lat: 6.5, lng: 3.3 } })).status, 403);
    assert.equal((await v1(ro.key, 'GET', '/v1/webhook-endpoints')).status, 403);
    assert.equal((await v1(ro.key, 'GET', '/v1/webhook-events')).status, 403);
  });
});

// =============================================================================================
describe('Public API /v1', () => {
  let key: string;
  let otherKey: string;
  before(async () => {
    key = (await newKey((await h.login('merchant@swiftsend.test')).token, undefined, 'v1 tests')).key;
    otherKey = (await newKey((await h.login('merchant2@swiftsend.test')).token, undefined, 'other tenant')).key;
  });

  it('account and quote', async () => {
    const a = await v1(key, 'GET', '/v1/account');
    assert.equal(a.body.business_name, 'Aura Luxe Lagos');
    assert.equal(a.body.wallet.currency, 'NGN');
    const q = await v1(key, 'POST', '/v1/quotes', { pickup: { lat: 6.4474, lng: 3.4842, zone: 'Lekki Phase 1' }, dropoff: { lat: 6.4281, lng: 3.4219, zone: 'Victoria Island (VI)' }, weight_kg: 1.2 });
    assert.equal(q.status, 201);
    assert.ok(q.body.total > 0 && q.body.id && q.body.expires_at);
    const d = await v1(key, 'POST', '/v1/deliveries', { ...apiDelivery(), quote_id: q.body.id }, idem());
    assert.equal(d.status, 201, JSON.stringify(d.body));
    assert.equal(d.body.pricing.total, q.body.total, 'quote price honoured');
  });

  it('creating a delivery: idempotency is mandatory, replays return the same delivery, conflicting reuse is rejected', async () => {
    await kit.onlyRiders([R.babatunde, R.tunde, R.emeka, R.chinedu]);
    const body = apiDelivery();
    const missing = await v1(key, 'POST', '/v1/deliveries', body);
    assert.equal(missing.status, 400);
    assert.equal(missing.body.error.code, 'idempotency_key_required');
    const headers = idem();
    const one = await v1(key, 'POST', '/v1/deliveries', body, headers);
    assert.equal(one.status, 201, JSON.stringify(one.body));
    const two = await v1(key, 'POST', '/v1/deliveries', body, headers);
    assert.equal(two.status, 201);
    assert.equal(two.headers.get('idempotent-replayed'), 'true');
    assert.equal(two.body.id, one.body.id);
    assert.equal(await h.prisma.delivery.count({ where: { externalReference: body.external_reference } }), 1);
    const reuse = await v1(key, 'POST', '/v1/deliveries', apiDelivery({ package: { description: 'different', weight_kg: 3 } }), headers);
    assert.equal(reuse.status, 422);
    assert.equal(reuse.body.error.code, 'idempotency_key_reused');
    // concurrent duplicates with a fresh key: exactly one delivery, nobody charged twice
    const body2 = apiDelivery();
    const k = idem();
    const racers = await Promise.all([1, 2, 3, 4].map(() => v1(key, 'POST', '/v1/deliveries', body2, k)));
    assert.equal(racers.filter((r) => r.status === 201 && r.headers.get('idempotent-replayed') !== 'true').length, 1);
    assert.equal(await h.prisma.delivery.count({ where: { externalReference: body2.external_reference } }), 1);
    // same merchant order reference with a NEW idempotency key can never create a second delivery
    const dup = await v1(key, 'POST', '/v1/deliveries', body2, idem());
    assert.equal(dup.status, 409);
    assert.equal(dup.body.error.code, 'duplicate_external_reference');
    assert.ok(dup.body.error.details.deliveryId);
  });

  it('responses use the public shape: snake_case, handover code for the business only, no internal fields', async () => {
    await kit.onlyRiders([R.babatunde, R.tunde]);
    const r = await v1(key, 'POST', '/v1/deliveries', apiDelivery({ metadata: { shopify_order: '1001', note: 'gift' } }), idem());
    assert.equal(r.status, 201);
    const d = r.body;
    assert.equal(d.object, 'delivery');
    assert.equal(d.status, 'rider_assigned');
    assert.equal(d.source, 'api');
    assert.deepEqual(d.metadata, { shopify_order: '1001', note: 'gift' });
    assert.match(d.handover_code, /^\d{4}$/);
    assert.match(d.tracking_url, /\/track\/[0-9A-F]{8}$/);
    assert.equal(d.pricing.currency, 'NGN');
    assert.equal(d.rider.name.length > 0, true);
    const raw = JSON.stringify(d);
    for (const internal of ['riderId', 'otpVersion', 'businessId', 'customerId', 'passwordHash', 'apiKeyId', 'deliveryOtp', 'userId', 'keyHash']) assert.equal(raw.includes(internal), false, `leaks ${internal}`);
    const list = await v1(key, 'GET', '/v1/deliveries?limit=2');
    assert.equal(list.body.object, 'list');
    assert.equal(list.body.data.every((x: any) => x.handover_code === undefined), true, 'lists never include handover codes');
    const row = await h.prisma.delivery.findUniqueOrThrow({ where: { id: d.id } });
    assert.equal(row.source, 'API');
    assert.ok(row.apiKeyId);
  });

  it('validation errors are structured with field details', async () => {
    const r = await v1(key, 'POST', '/v1/deliveries', { pickup: { address: 'x' }, package: { weight_kg: -1 } }, idem());
    assert.equal(r.status, 400);
    assert.equal(r.body.error.type, 'invalid_request_error');
    assert.equal(r.body.error.code, 'invalid_request');
    assert.ok(Object.keys(r.body.error.details).length >= 3);
    assert.ok(r.body.error.request_id);
    const bad = await fetch(`${h.baseUrl}/v1/deliveries`, { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', ...idem() }, body: '{oops' });
    assert.equal(bad.status, 400);
    assert.equal(((await bad.json()) as any).error.code, 'invalid_json');
    const nf = await v1(key, 'GET', '/v1/nonexistent');
    assert.equal(nf.status, 404);
    assert.equal(nf.body.error.type, 'not_found_error');
    assert.equal((await v1(key, 'POST', '/v1/deliveries', apiDelivery({ metadata: Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`k${i}`, 'v'])) }), idem())).status, 400);
  });

  it('insufficient wallet funds returns 402', async () => {
    const poor = await kit.signup('BUSINESS_OWNER', { businessName: 'Broke Co' });
    const k = (await newKey(poor.token)).key;
    const r = await v1(k, 'POST', '/v1/deliveries', apiDelivery(), idem());
    assert.equal(r.status, 402);
    assert.equal(r.body.error.code, 'insufficient_funds');
    assert.equal(r.body.error.type, 'payment_error');
    assert.equal(await h.prisma.delivery.count({ where: { business: { businessName: 'Broke Co' } } }), 0);
  });

  it('read endpoints: status, tracking, listing filters; tenants cannot see each other\'s deliveries', async () => {
    await kit.onlyRiders([R.babatunde, R.tunde]);
    const ref = `ORD-${rnd()}`;
    const mine = (await v1(key, 'POST', '/v1/deliveries', apiDelivery({ external_reference: ref }), idem())).body;
    const st = await v1(key, 'GET', `/v1/deliveries/${mine.id}/status`);
    assert.equal(st.body.status, 'rider_assigned');
    assert.ok(st.body.history.length >= 6);
    const tr = await v1(key, 'GET', `/v1/deliveries/${mine.id}/tracking`);
    assert.equal(tr.status, 200);
    assert.equal(tr.body.live, false);
    assert.equal(tr.body.location, null);
    assert.equal((await v1(key, 'GET', `/v1/deliveries?external_reference=${ref}`)).body.data.length, 1);
    assert.equal((await v1(key, 'GET', `/v1/deliveries?status=rider_assigned&limit=100`)).body.data.every((d: any) => d.status === 'rider_assigned'), true);
    // other business: every route says 404, lists are empty of foreign data
    for (const p of [`/v1/deliveries/${mine.id}`, `/v1/deliveries/${mine.id}/status`, `/v1/deliveries/${mine.id}/tracking`, `/v1/deliveries/${mine.tracking_number}`]) {
      assert.equal((await v1(otherKey, 'GET', p)).status, 404, p);
    }
    assert.equal((await v1(otherKey, 'POST', `/v1/deliveries/${mine.id}/cancel`, {})).status, 404);
    assert.equal((await v1(otherKey, 'GET', `/v1/deliveries?external_reference=${ref}`)).body.data.length, 0);
    // a customer's (non-business) delivery is invisible to any business key
    const c = await h.login('customer@swiftsend.test');
    await kit.freeRiders();
    const cd = (await kit.create(c.token)).body.data;
    assert.equal((await v1(key, 'GET', `/v1/deliveries/${cd.id}`)).status, 404);
    // client-supplied tenant hints are ignored
    const hint = await v1(otherKey, 'GET', `/v1/deliveries/${mine.id}?business_id=${mine.id}`, undefined, { 'X-Business-Id': 'anything' });
    assert.equal(hint.status, 404);
  });

  it('cancel: allowed before pickup (refunds the business wallet), refused after; audited with request id and key', async () => {
    await kit.onlyRiders([R.babatunde, R.tunde]);
    const before = (await v1(key, 'GET', '/v1/account')).body.wallet;
    const d = (await v1(key, 'POST', '/v1/deliveries', apiDelivery(), idem())).body;
    const mid = (await v1(key, 'GET', '/v1/account')).body.wallet;
    assert.equal(mid.balance, before.balance - d.pricing.total);
    const c = await v1(key, 'POST', `/v1/deliveries/${d.id}/cancel`, { reason: 'customer changed mind' });
    assert.equal(c.status, 200);
    assert.equal(c.body.status, 'cancelled');
    assert.equal((await v1(key, 'GET', '/v1/account')).body.wallet.balance, before.balance);
    assert.equal((await v1(key, 'POST', `/v1/deliveries/${d.id}/cancel`, {})).status, 409, 'cancelled is final');
    // after pickup: refused
    const e = (await v1(key, 'POST', '/v1/deliveries', apiDelivery(), idem())).body;
    const rider = await h.prisma.delivery.findUniqueOrThrow({ where: { id: e.id } });
    const rt = await kit.riderToken(rider.riderId!);
    await kit.toInTransit(rt, e.id);
    const late = await v1(key, 'POST', `/v1/deliveries/${e.id}/cancel`, {});
    assert.equal(late.status, 409);
    assert.equal(late.body.error.code, 'invalid_state_transition');
    // audit trail
    const sa = await h.login('ops@swiftsend.test');
    const logs = (await h.call('GET', `/api/admin/audit-logs?entityId=${d.id}&limit=50`, { token: sa.token })).body.data as any[];
    const created = logs.find((l) => l.action === 'CREATE');
    assert.match(created.requestId, /^req_/);
    assert.ok(created.metadata.apiKeyId);
    assert.ok(logs.some((l) => l.action === 'STATUS_CHANGE' && l.newValues.status === 'CANCELLED' && l.metadata?.apiKeyId));
  });

  it('rate limiting is per key and reports its state; limits reset', async () => {
    const owner = await h.login('merchant@swiftsend.test');
    const a = (await newKey(owner.token, ['account:read'], 'rl a')).key;
    const b = (await newKey(owner.token, ['account:read'], 'rl b')).key;
    process.env.MERCHANT_API_RATE_LIMIT = '4';
    try {
      const codes: number[] = [];
      let last: any;
      for (let i = 0; i < 6; i++) { last = await v1(a, 'GET', '/v1/account'); codes.push(last.status); }
      assert.deepEqual(codes, [200, 200, 200, 200, 429, 429]);
      assert.equal(last.body.error.code, 'rate_limited');
      assert.equal(last.body.error.type, 'rate_limit_error');
      assert.ok(Number(last.headers.get('retry-after')) >= 1);
      assert.equal(last.headers.get('x-ratelimit-limit'), '4');
      assert.equal(last.headers.get('x-ratelimit-remaining'), '0');
      const ok = await v1(b, 'GET', '/v1/account');
      assert.equal(ok.status, 200, 'another key is unaffected');
      assert.equal(ok.headers.get('x-ratelimit-remaining'), '3');
    } finally { delete process.env.MERCHANT_API_RATE_LIMIT; (rl.getRateLimitStore() as any).reset?.(); }
  });
});

// =============================================================================================
describe('Outbound webhooks', () => {
  let ownerTok: string;
  let key: string;
  before(async () => {
    ownerTok = (await h.login('merchant@swiftsend.test')).token;
    key = (await newKey(ownerTok, undefined, 'webhook tests')).key;
    (rl.getRateLimitStore() as any).reset?.();
  });

  it('endpoint management: secret shown once and stored encrypted; URL safety (SSRF) enforced', async () => {
    const rx = await receiver();
    try {
      const mk = await h.call('POST', '/api/business/webhooks', { token: ownerTok, body: { url: rx.url } });
      assert.equal(mk.status, 201);
      assert.match(mk.body.secret, /^whsec_[0-9a-f]{48}$/);
      const row = await h.prisma.webhookEndpoint.findUniqueOrThrow({ where: { id: mk.body.data.id } });
      assert.notEqual(row.secretEnc, mk.body.secret);
      const { decryptSecret } = await import('../config/secretBox');
      assert.equal(decryptSecret(row.secretEnc), mk.body.secret);
      const list = (await h.call('GET', '/api/business/webhooks', { token: ownerTok })).body;
      assert.equal(JSON.stringify(list).includes(mk.body.secret), false);
      assert.equal((await h.call('POST', '/api/business/webhooks', { token: (await h.login('staff@swiftsend.test')).token, body: { url: rx.url } })).status, 403);
      assert.equal((await h.call('POST', '/api/business/webhooks', { token: ownerTok, body: { url: rx.url, events: ['not.an.event'] } })).status, 400);

      process.env.ALLOW_PRIVATE_WEBHOOK_TARGETS = 'false';
      try {
        for (const bad of ['http://127.0.0.1:9/hook', 'https://127.0.0.1/hook', 'https://localhost/hook', 'https://10.0.0.5/hook', 'https://192.168.1.10/hook', 'https://169.254.169.254/latest/meta-data', 'https://172.16.0.1/x', 'https://[::1]/x', 'https://100.64.0.1/x', 'ftp://example.com/x', 'file:///etc/passwd', 'https://user:pass@93.184.216.34/x', 'not a url', 'http://93.184.216.34/insecure']) {
          const r = await h.call('POST', '/api/business/webhooks', { token: ownerTok, body: { url: bad } });
          assert.equal(r.status, 400, `${bad} -> ${r.status}`);
          assert.equal(r.body.error, 'invalid_webhook_url');
        }
        assert.equal((await h.call('POST', '/api/business/webhooks', { token: ownerTok, body: { url: 'https://93.184.216.34/webhooks' } })).status, 201, 'a public https address is accepted');
      } finally { process.env.ALLOW_PRIVATE_WEBHOOK_TARGETS = 'true'; }
      const { isPrivateAddress } = outbound;
      for (const ip of ['10.1.2.3', '127.0.0.1', '169.254.169.254', '192.168.0.1', '172.20.1.1', '::1', 'fd00::1', 'fe80::1', '::ffff:10.0.0.1', '0.0.0.0', '224.0.0.1']) assert.equal(isPrivateAddress(ip), true, ip);
      for (const ip of ['93.184.216.34', '8.8.8.8', '2606:4700:4700::1111']) assert.equal(isPrivateAddress(ip), false, ip);
    } finally { await rx.close(); await h.prisma.webhookEndpoint.deleteMany({ where: { business: { businessName: 'Aura Luxe Lagos' } } }); }
  });

  it('delivers the full lifecycle with valid signatures, stable ids and no handover code', async () => {
    await h.prisma.webhookEndpoint.deleteMany({});
    const rx = await receiver();
    const ep = await endpointFor(ownerTok, rx.url);
    try {
      await kit.onlyRiders([R.babatunde, R.tunde]);
      const d = (await v1(key, 'POST', '/v1/deliveries', apiDelivery(), idem())).body;
      const rt = await kit.riderToken((await h.prisma.delivery.findUniqueOrThrow({ where: { id: d.id } })).riderId!);
      await kit.toInTransit(rt, d.id);
      await kit.status(rt, d.id, 'ARRIVED_AT_DESTINATION');
      await h.call('POST', `/api/deliveries/${d.id}/verify-otp`, { token: rt, body: { otp: d.handover_code } });
      await outbound.processWebhooksNow();
      const seq = types(rx.calls);
      for (const t of ['delivery.created', 'delivery.confirmed', 'delivery.paid', 'rider.assigned', 'rider.accepted', 'pickup.arrived', 'delivery.picked_up', 'delivery.in_transit', 'delivery.arrived', 'delivery.delivered']) assert.ok(seq.includes(t), `missing ${t} in ${seq.join(',')}`);
      assert.ok(seq.indexOf('delivery.created') < seq.indexOf('rider.assigned') && seq.indexOf('rider.accepted') < seq.indexOf('delivery.picked_up') && seq.indexOf('delivery.picked_up') < seq.indexOf('delivery.delivered'), 'order preserved');
      for (const c of rx.calls) {
        assert.ok(verifyWebhook(ep.secret, c.body, c.headers['x-swiftsend-signature'] as string), 'valid signature on every request');
        assert.equal(c.headers['x-swiftsend-event-id'], c.json.id);
        assert.equal(c.headers['x-swiftsend-event'], c.json.type);
        assert.match(c.json.id, /^evt_[0-9a-f]{24}$/);
        assert.equal(c.json.data.delivery.id, d.id);
        assert.equal(c.body.includes('handover_code'), false, 'handover codes never travel in webhooks');
      }
      const delivered = rx.calls.find((c) => c.json.type === 'delivery.delivered')!.json;
      assert.equal(delivered.data.status, 'delivered');
      assert.equal(delivered.data.previous_status, 'arrived_at_destination');
      assert.equal(new Set(rx.calls.map((c) => c.json.id)).size, rx.calls.length, 'one delivery per event');
      // signature / replay protection on the receiving side
      const c0 = rx.calls[0];
      const sig = c0.headers['x-swiftsend-signature'] as string;
      assert.equal(verifyWebhook(ep.secret, c0.body + ' ', sig), false, 'tampered body');
      assert.equal(verifyWebhook('whsec_wrong', c0.body, sig), false, 'wrong secret');
      const t = Number(/t=(\d+)/.exec(sig)![1]);
      assert.equal(verifyWebhook(ep.secret, c0.body, sig, 300, t + 3600), false, 'stale timestamp rejected (replay protection)');
      assert.equal(verifyWebhook(ep.secret, c0.body, sig, 300, t + 10), true);
    } finally { await rx.close(); }
  });

  it('cancel, failure and return events are emitted', async () => {
    await h.prisma.webhookEndpoint.deleteMany({});
    const rx = await receiver();
    await endpointFor(ownerTok, rx.url);
    try {
      await kit.onlyRiders([R.babatunde, R.tunde, R.emeka]);
      const a = (await v1(key, 'POST', '/v1/deliveries', apiDelivery(), idem())).body;
      await v1(key, 'POST', `/v1/deliveries/${a.id}/cancel`, {});
      const b = (await v1(key, 'POST', '/v1/deliveries', apiDelivery(), idem())).body;
      const rb = await kit.riderToken((await h.prisma.delivery.findUniqueOrThrow({ where: { id: b.id } })).riderId!);
      await h.call('POST', `/api/deliveries/${b.id}/accept`, { token: rb, body: {} });
      await kit.status(rb, b.id, 'ARRIVED_AT_PICKUP');
      await kit.status(rb, b.id, 'FAILED', 'sender absent');
      const c = (await v1(key, 'POST', '/v1/deliveries', apiDelivery(), idem())).body;
      const rc = await kit.riderToken((await h.prisma.delivery.findUniqueOrThrow({ where: { id: c.id } })).riderId!);
      await kit.toInTransit(rc, c.id);
      await kit.status(rc, c.id, 'ARRIVED_AT_DESTINATION');
      await kit.status(rc, c.id, 'RETURN_REQUIRED', 'refused');
      await kit.status(rc, c.id, 'RETURNED', 'back at sender');
      await outbound.processWebhooksNow();
      const seq = types(rx.calls);
      for (const t of ['delivery.cancelled', 'delivery.failed', 'delivery.return_required', 'delivery.returned']) assert.ok(seq.includes(t), `missing ${t}`);
      assert.equal(rx.calls.find((x) => x.json.type === 'delivery.cancelled')!.json.data.delivery.status, 'cancelled');
    } finally { await rx.close(); }
  });

  it('failed deliveries are retried with backoff, every attempt is recorded, exhausted ones go DEAD and can be replayed', async () => {
    await h.prisma.webhookEndpoint.deleteMany({});
    process.env.WEBHOOK_RETRY_SCHEDULE_SECONDS = '60,60'; // 3 attempts in total
    const rx = await receiver();
    const ep = await endpointFor(ownerTok, rx.url, ['delivery.created']);
    rx.respond(() => ({ status: 500 }));
    try {
      await kit.onlyRiders([R.babatunde]);
      const d = (await v1(key, 'POST', '/v1/deliveries', apiDelivery(), idem())).body;
      await outbound.processWebhooksNow();
      const wd = async () => h.prisma.webhookDelivery.findFirstOrThrow({ where: { endpointId: ep.id, event: { deliveryId: d.id } }, include: { attemptLogs: true } });
      let w = await wd();
      assert.equal(w.status, 'PENDING');
      assert.equal(w.attempts, 1);
      assert.equal(w.lastStatusCode, 500);
      assert.ok(w.nextAttemptAt.getTime() > Date.now() + 30_000, 'backoff scheduled');
      assert.equal(rx.calls.length, 1);
      await outbound.processWebhooksNow();
      assert.equal(rx.calls.length, 1, 'not retried before it is due');
      // time passes -> attempt 2 fails -> attempt 3 fails -> DEAD
      for (const expectAttempts of [2, 3]) {
        await h.prisma.webhookDelivery.update({ where: { id: w.id }, data: { nextAttemptAt: new Date(Date.now() - 1000) } });
        await outbound.processWebhooksNow();
        w = await wd();
        assert.equal(w.attempts, expectAttempts);
      }
      assert.equal(w.status, 'DEAD');
      assert.equal(w.attemptLogs.length, 3);
      assert.deepEqual(w.attemptLogs.map((a) => a.attemptNumber).sort(), [1, 2, 3]);
      assert.ok(w.attemptLogs.every((a) => a.statusCode === 500));
      await outbound.processWebhooksNow();
      assert.equal(rx.calls.length, 3, 'dead deliveries stop retrying');
      // the merchant sees the history and replays after fixing their server
      const hist = (await v1(key, 'GET', `/v1/webhook-events?delivery_id=${d.id}&type=delivery.created`)).body;
      assert.ok(hist.data?.length, JSON.stringify(hist));
      assert.equal(hist.data[0].deliveries[0].status, 'dead');
      assert.equal(hist.data[0].deliveries[0].attempt_log.length, 3);
      rx.respond(() => ({ status: 200 }));
      const rp = await v1(key, 'POST', `/v1/webhook-events/${hist.data[0].id}/replay`, {});
      assert.equal(rp.status, 202);
      assert.equal(rp.body.queued, 1);
      await outbound.processWebhooksNow();
      w = await wd();
      assert.equal(w.status, 'SUCCESS');
      assert.equal(rx.calls.length, 4);
      assert.equal(rx.calls[3].headers['x-swiftsend-event-id'], rx.calls[0].headers['x-swiftsend-event-id'], 'replay keeps the same event id so receivers can de-duplicate');
      assert.equal((await h.prisma.webhookEndpoint.findUniqueOrThrow({ where: { id: ep.id } })).consecutiveFailures, 0);
    } finally { delete process.env.WEBHOOK_RETRY_SCHEDULE_SECONDS; await rx.close(); }
  });

  it('processing is idempotent and safe under concurrency (one HTTP call per delivery, one event per change)', async () => {
    await h.prisma.webhookEndpoint.deleteMany({});
    const rx = await receiver();
    await endpointFor(ownerTok, rx.url, ['delivery.created']);
    try {
      await kit.onlyRiders([R.babatunde]);
      const d = (await v1(key, 'POST', '/v1/deliveries', apiDelivery(), idem())).body;
      await Promise.all([outbound.processWebhooksNow(), outbound.processWebhooksNow(), outbound.processWebhooksNow()]);
      await outbound.processWebhooksNow();
      assert.equal(rx.calls.filter((c) => c.json.data.delivery.id === d.id).length, 1);
      assert.equal(await h.prisma.webhookEvent.count({ where: { deliveryId: d.id, type: 'delivery.created' } }), 1);
      assert.equal(await h.prisma.outboxEvent.count({ where: { deliveryId: d.id, processedAt: null } }), 0);
    } finally { await rx.close(); }
  });

  it('endpoints receive only subscribed events; disabled endpoints receive nothing; redirects are not followed', async () => {
    await h.prisma.webhookEndpoint.deleteMany({});
    const all = await receiver(); const some = await receiver(); const off = await receiver();
    await endpointFor(ownerTok, all.url);
    await endpointFor(ownerTok, some.url, ['delivery.cancelled']);
    const offEp = await endpointFor(ownerTok, off.url);
    assert.equal((await h.call('PATCH', `/api/business/webhooks/${offEp.id}`, { token: ownerTok, body: { active: false } })).status, 200);
    try {
      await kit.onlyRiders([R.babatunde, R.tunde]);
      const d = (await v1(key, 'POST', '/v1/deliveries', apiDelivery(), idem())).body;
      await v1(key, 'POST', `/v1/deliveries/${d.id}/cancel`, {});
      await outbound.processWebhooksNow();
      assert.ok(all.calls.length >= 5);
      assert.deepEqual(types(some.calls), ['delivery.cancelled']);
      assert.equal(off.calls.length, 0);
      // redirect responses are failures (SSRF via redirect), and the redirect target is never contacted
      const trap = await receiver();
      const redir = await receiver();
      redir.respond(() => ({ status: 302, headers: { location: trap.url } }));
      await h.prisma.webhookEndpoint.deleteMany({});
      await endpointFor(ownerTok, redir.url, ['delivery.created']);
      await v1(key, 'POST', '/v1/deliveries', apiDelivery(), idem());
      await outbound.processWebhooksNow();
      assert.equal(redir.calls.length, 1);
      assert.equal(trap.calls.length, 0);
      assert.equal((await h.prisma.webhookDelivery.findFirstOrThrow({ orderBy: { createdAt: 'desc' } })).status, 'PENDING', '3xx counts as a failed attempt');
      await trap.close(); await redir.close();
    } finally { await all.close(); await some.close(); await off.close(); }
  });

  it('webhooks are tenant-isolated; customer deliveries emit none; test events work', async () => {
    await h.prisma.webhookEndpoint.deleteMany({});
    const mine = await receiver(); const theirs = await receiver();
    const other = await h.login('merchant2@swiftsend.test');
    const otherKey = (await newKey(other.token, undefined, 'iso')).key;
    const e1 = await endpointFor(ownerTok, mine.url);
    const e2 = await endpointFor(other.token, theirs.url);
    try {
      await kit.onlyRiders([R.babatunde, R.tunde, R.emeka]);
      const d = (await v1(key, 'POST', '/v1/deliveries', apiDelivery(), idem())).body;
      const c = await h.login('customer@swiftsend.test');
      const cd = (await kit.create(c.token)).body.data;
      await outbound.processWebhooksNow();
      assert.ok(mine.calls.length >= 4);
      assert.equal(theirs.calls.length, 0, 'another business hears nothing about this delivery');
      assert.ok(mine.calls.every((x) => x.json.data.delivery.id === d.id), 'and never about a customer delivery');
      assert.equal(mine.calls.some((x) => x.json.data.delivery.id === cd.id), false);
      // management routes cannot cross tenants
      assert.equal((await h.call('PATCH', `/api/business/webhooks/${e1.id}`, { token: other.token, body: { active: false } })).status, 404);
      assert.equal((await h.call('DELETE', `/api/business/webhooks/${e1.id}`, { token: other.token })).status, 404);
      assert.equal((await h.call('POST', `/api/business/webhooks/${e1.id}/rotate-secret`, { token: other.token })).status, 404);
      assert.equal((await v1(otherKey, 'DELETE', `/v1/webhook-endpoints/${e1.id}`)).status, 404);
      const evts = (await v1(otherKey, 'GET', '/v1/webhook-events')).body.data;
      assert.ok(evts.every((e: any) => e.delivery_id !== d.id));
      const evtOfMine = (await h.prisma.webhookEvent.findFirstOrThrow({ where: { deliveryId: d.id } })).id;
      assert.equal((await v1(otherKey, 'POST', `/v1/webhook-events/${evtOfMine}/replay`, {})).status, 404);
      // test event + secret rotation
      mine.calls.length = 0;
      assert.equal((await h.call('POST', `/api/business/webhooks/${e1.id}/test`, { token: ownerTok })).status, 202);
      await outbound.processWebhooksNow();
      assert.deepEqual(types(mine.calls), ['webhook.test']);
      const rot = await h.call('POST', `/api/business/webhooks/${e1.id}/rotate-secret`, { token: ownerTok });
      assert.notEqual(rot.body.secret, e1.secret);
      mine.calls.length = 0;
      await h.call('POST', `/api/business/webhooks/${e1.id}/test`, { token: ownerTok });
      await outbound.processWebhooksNow();
      assert.equal(verifyWebhook(rot.body.secret, mine.calls[0].body, mine.calls[0].headers['x-swiftsend-signature'] as string), true, 'new secret signs');
      assert.equal(verifyWebhook(e1.secret, mine.calls[0].body, mine.calls[0].headers['x-swiftsend-signature'] as string), false, 'old secret no longer valid');
      void e2;
    } finally { await mine.close(); await theirs.close(); }
  });

  it('webhooks are manageable through the API with the webhooks:manage scope', async () => {
    await h.prisma.webhookEndpoint.deleteMany({});
    const rx = await receiver();
    try {
      const mk = await v1(key, 'POST', '/v1/webhook-endpoints', { url: rx.url, events: ['delivery.delivered'] });
      assert.equal(mk.status, 201);
      assert.match(mk.body.secret, /^whsec_/);
      assert.deepEqual(mk.body.events, ['delivery.delivered']);
      const ls = await v1(key, 'GET', '/v1/webhook-endpoints');
      assert.equal(ls.body.data.length, 1);
      assert.equal(JSON.stringify(ls.body).includes(mk.body.secret), false);
      assert.equal((await v1(key, 'PATCH', `/v1/webhook-endpoints/${mk.body.id}`, { description: 'prod' })).body.description, 'prod');
      assert.equal((await v1(key, 'DELETE', `/v1/webhook-endpoints/${mk.body.id}`)).status, 204);
    } finally { await rx.close(); }
  });
});

// =============================================================================================
describe('E-commerce adapter architecture', () => {
  it('a custom-store adapter sits on top of the merchant facade: verified, mapped, idempotent', async () => {
    const { adapters } = await import('../integrations/adapters/EcommerceAdapter');
    await import('../integrations/adapters/customStore.adapter');
    const { ingestOrder } = await import('../integrations/adapters/ingest');
    const { authenticateApiKey } = await import('../modules/merchant/apiKeys');
    const adapter = adapters.get('custom')!;
    assert.ok(adapter);
    assert.deepEqual(adapters.list().includes('custom'), true);
    const key = (await newKey((await h.login('merchant@swiftsend.test')).token, undefined, 'adapter')).key;
    const principal = await authenticateApiKey(key);
    const secret = 'store-shared-secret';
    const order = { order_id: `STORE-${rnd()}`, express: true, pickup: { address: '12 Admiralty Way, Lekki', lat: 6.4474, lng: 3.4842, contact_name: 'Store', contact_phone: '+2348091112233' }, customer: { name: 'Ada Buyer', phone: '+2348031112222', address: '14 Adeola Odeku, VI', lat: 6.4281, lng: 3.4219 }, items: [{ name: 'Lamp', quantity: 2, weight_kg: 1.5 }, { name: 'Cable', quantity: 1 }] };
    const raw = Buffer.from(JSON.stringify(order));
    const req = (body = raw, sig = signWebhook(secret, raw.toString('utf8'))) => ({ headers: { 'x-swiftsend-signature': sig }, rawBody: body });
    await kit.onlyRiders([R.babatunde]);

    // pure mapping
    const mapped = adapter.toDeliveryRequest(adapter.parseOrder(order));
    assert.equal(mapped.externalReference, order.order_id);
    assert.equal(mapped.package.weightKg, 3.5);
    assert.equal(mapped.package.description, '2x Lamp, 1x Cable');
    assert.equal(mapped.dropoff.contactName, 'Ada Buyer');
    // authenticity
    await assert.rejects(() => ingestOrder(adapter, principal, { webhookSecret: secret }, req(raw, 't=1,v1=bad')), /signature/i);
    await assert.rejects(() => ingestOrder(adapter, principal, { webhookSecret: 'wrong' }, req()), /signature/i);
    assert.equal(await h.prisma.delivery.count({ where: { externalReference: order.order_id } }), 0, 'nothing created for unauthenticated input');
    // create through the facade as the key's business; the order id makes it idempotent
    const first = await ingestOrder(adapter, principal, { webhookSecret: secret }, req());
    assert.equal(first.duplicate, false);
    const row = await h.prisma.delivery.findUniqueOrThrow({ where: { id: first.deliveryId } });
    assert.equal(row.source, 'API');
    assert.equal(row.businessId, principal.businessId);
    assert.equal(row.isExpress, true);
    const second = await ingestOrder(adapter, principal, { webhookSecret: secret }, req());
    assert.equal(second.duplicate, true);
    assert.equal(second.deliveryId, first.deliveryId);
    assert.equal(await h.prisma.delivery.count({ where: { externalReference: order.order_id } }), 1);
    // events map back to the platform's vocabulary
    const env = { id: 'evt_1', type: 'delivery.delivered', created: new Date().toISOString(), data: { status: 'delivered', previous_status: 'arrived_at_destination', delivery: { external_reference: order.order_id, tracking_number: row.trackingNumber, tracking_url: 'https://x/track/1' } } };
    assert.deepEqual(adapter.toProviderUpdate(env), { externalReference: order.order_id, state: 'delivered', message: 'delivery.delivered', trackingNumber: row.trackingNumber, trackingUrl: 'https://x/track/1' });
    assert.equal(adapter.toProviderUpdate({ ...env, data: { ...env.data, status: 'searching_for_rider' } }), null);
  });

  it('the core engine knows nothing about any e-commerce platform or adapter', () => {
    const root = path.resolve('src/server');
    const core = ['modules/deliveries', 'modules/dispatch', 'modules/payments', 'modules/wallet', 'domain'];
    const offenders: string[] = [];
    const scan = (dir: string) => {
      for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, f.name);
        if (f.isDirectory()) scan(p);
        else if (/\.ts$/.test(f.name) && !/\.test\.ts$/.test(f.name)) {
          const src = fs.readFileSync(p, 'utf8');
          if (/shopify|woocommerce|woo_commerce|integrations\/adapters|EcommerceAdapter/i.test(src)) offenders.push(path.relative(root, p));
        }
      }
    };
    core.forEach((c) => scan(path.join(root, c)));
    assert.deepEqual(offenders, [], `core engine references an adapter/platform: ${offenders.join(', ')}`);
    // and no platform-specific adapters exist yet (generic API + webhooks first)
    const adaptersDir = fs.readdirSync(path.join(root, 'integrations/adapters')).join(' ');
    assert.equal(/shopify|woocommerce/i.test(adaptersDir), false);
  });
});
