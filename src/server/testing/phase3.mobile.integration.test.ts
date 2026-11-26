// Phase 3, stage 3 (backend): rider location service (REST + socket), saved addresses, and the API contract the mobile
// app depends on, exercised through the SAME shared ApiClient the app uses. Real PostgreSQL, real HTTP, real sockets.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { io as ioClient } from 'socket.io-client';
import { startHarness, Harness } from './harness';
import { makeKit, deliveryBody, TINY_PNG } from './kit';
import { ApiClient, ApiError } from '../../../packages/shared/src/client';
import type { Tokens } from '../../../packages/shared/src/types';

let h: Harness;
let kit: ReturnType<typeof makeKit>;
let resetLocationThrottle: () => void;
const sockets: Array<ReturnType<typeof ioClient>> = [];

const R = { babatunde: 'babatunde.lawal@swiftsend.test', tunde: 'tunde.adeyemi@swiftsend.test', emeka: 'emeka.okafor@swiftsend.test' };

before(async () => {
  process.env.QUIET_COMMS = '1';
  h = await startHarness();
  const { resetRateLimits } = await import('../auth/auth.middleware');
  kit = makeKit(h, resetRateLimits);
  ({ resetLocationThrottle } = await import('../realtime/locationService'));
});
after(async () => { sockets.forEach((s) => s.close()); await h.stop(); });

const connect = (token: string) => new Promise<ReturnType<typeof ioClient>>((resolve, reject) => {
  const s = ioClient(h.baseUrl, { auth: { token }, transports: ['websocket'], reconnection: false, timeout: 4000 });
  sockets.push(s); s.on('connect', () => resolve(s)); s.on('connect_error', reject);
});
const once = <T = any>(s: ReturnType<typeof ioClient>, ev: string, ms = 3000) => new Promise<T>((res, rej) => { const t = setTimeout(() => rej(new Error(`timeout waiting for ${ev}`)), ms); s.once(ev, (d: T) => { clearTimeout(t); res(d); }); });
const ping = (token: string, body: unknown) => h.call('POST', '/api/rider/location', { token, body });

async function liveJob(emails = [R.babatunde, R.tunde]) {
  const c = await h.login('customer@swiftsend.test');
  await kit.onlyRiders(emails);
  await kit.topup(c.token, 30_000);
  const d = (await kit.create(c.token)).body.data;
  const rt = await kit.riderToken(d.riderId);
  return { c, d, rt };
}

// ---------------------------------------------------------------------------------------------
describe('POST /api/rider/location (shared location service)', () => {
  it('requires a rider session; other roles and anonymous callers are refused', async () => {
    const c = await h.login('customer@swiftsend.test');
    const m = await h.login('merchant@swiftsend.test');
    const ops = await h.login('ops@swiftsend.test');
    const body = { lat: 6.45, lng: 3.48 };
    assert.equal((await h.call('POST', '/api/rider/location', { body })).status, 401);
    for (const t of [c.token, m.token, ops.token]) assert.equal((await ping(t, body)).status, 403);
  });

  it('validates coordinates and numeric fields', async () => {
    const r = await h.login(R.babatunde);
    resetLocationThrottle();
    for (const bad of [{}, { lat: 999, lng: 3 }, { lat: 6, lng: -181 }, { lat: '6.4', lng: 3.4 }, { lat: 6.4, lng: 3.4, speedKmh: -5 }, { lat: 6.4, lng: 3.4, batteryLevel: 400 }, { lat: null, lng: 3 }]) {
      assert.equal((await ping(r.token, bad)).status, 400, JSON.stringify(bad));
    }
  });

  it('an idle rider can refresh their own position (dispatch needs it) but nothing is broadcast', async () => {
    await kit.onlyRiders([R.tunde]);
    const r = await h.login(R.tunde);
    resetLocationThrottle();
    const res = await ping(r.token, { lat: 6.5244, lng: 3.3792, speedKmh: 0, batteryLevel: 80 });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual({ accepted: res.body.accepted, deliveryId: res.body.deliveryId, broadcast: res.body.broadcast }, { accepted: true, deliveryId: null, broadcast: false });
    const rider = await h.prisma.rider.findFirstOrThrow({ where: { user: { email: R.tunde } } });
    assert.equal(rider.currentLatitude, 6.5244);
    assert.equal(rider.currentLongitude, 3.3792);
    assert.ok(rider.lastLocationAt && Date.now() - rider.lastLocationAt.getTime() < 10_000);
  });

  it('a rider cannot publish for a delivery they do not hold live; offered-but-unaccepted and other riders\' jobs are refused', async () => {
    const { d, rt } = await liveJob();
    resetLocationThrottle();
    // offered, not accepted yet
    const early = await ping(rt, { deliveryId: d.id, lat: 6.44, lng: 3.43 });
    assert.equal(early.status, 409);
    assert.match(early.body.message, /not assigned to an active delivery/i);
    await kit.toInTransit(rt, d.id);
    // another rider with the same id
    const other = await h.login(d.riderId && (await h.prisma.rider.findFirstOrThrow({ where: { id: { not: d.riderId }, isVerified: true }, include: { user: true } })).user.email);
    resetLocationThrottle();
    assert.equal((await ping(other.token, { deliveryId: d.id, lat: 6.44, lng: 3.43 })).status, 409);
    // unknown delivery id
    assert.equal((await ping(rt, { deliveryId: '00000000-0000-0000-0000-000000000000', lat: 6.44, lng: 3.43 })).status, 409);
  });

  it('a live job: accepted ping is broadcast to delivery subscribers over the socket, stored, throttled, and uses the session rider id', async () => {
    const { c, d, rt } = await liveJob();
    await kit.toInTransit(rt, d.id);
    resetLocationThrottle();
    const cs = await connect(c.token);
    const ack = once(cs, 'delivery:subscribe:ack');
    cs.emit('delivery:subscribe', { deliveryId: d.id });
    await ack;
    const heard = once(cs, 'delivery:location');
    const res = await ping(rt, { lat: 6.4412, lng: 3.4311, speedKmh: 30, heading: 90, riderId: 'forged', batteryLevel: 55 });
    assert.equal(res.status, 200);
    assert.deepEqual({ accepted: res.body.accepted, deliveryId: res.body.deliveryId, broadcast: res.body.broadcast }, { accepted: true, deliveryId: d.id, broadcast: true });
    const evt = await heard;
    assert.equal(evt.riderId, d.riderId, 'rider id comes from the session, not the payload');
    assert.equal(evt.lat, 6.4412);
    assert.ok(evt.seq > 0);
    // customer REST tracking sees it
    const t = await h.call('GET', `/api/deliveries/${d.id}/tracking`, { token: c.token });
    assert.equal(t.body.data.location.lat, 6.4412);
    // throttle: an immediate second ping is acknowledged but not accepted
    const second = await ping(rt, { lat: 6.4413, lng: 3.4312 });
    assert.equal(second.status, 202);
    assert.equal(second.body.accepted, false);
    assert.equal(second.body.reason, 'throttled');
    // history is sampled: one row so far, and the next accepted ping inside the sampling window adds none
    assert.equal(await h.prisma.riderLocationHistory.count({ where: { deliveryId: d.id } }), 1);
    resetLocationThrottle();
    assert.equal((await ping(rt, { deliveryId: d.id, lat: 6.4414, lng: 3.4313 })).status, 200);
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(await h.prisma.riderLocationHistory.count({ where: { deliveryId: d.id } }), 1, 'sampled');
    assert.equal((await h.prisma.rider.findUniqueOrThrow({ where: { id: d.riderId } })).currentLatitude, 6.4414, 'latest position always current');
  });

  it('the socket path and the REST path share the same rules (same refusal, same message)', async () => {
    const { d, rt } = await liveJob();
    resetLocationThrottle();
    const riderUser = await h.login((await h.prisma.rider.findUniqueOrThrow({ where: { id: d.riderId }, include: { user: true } })).user.email);
    const rs = await connect(riderUser.token);
    const refused = once(rs, 'error:realtime');
    rs.emit('rider:location:update', { deliveryId: d.id, lat: 6.44, lng: 3.43 }); // offered, not accepted
    const viaSocket = (await refused).message;
    const viaRest = (await ping(rt, { deliveryId: d.id, lat: 6.44, lng: 3.43 })).body.message;
    assert.equal(viaSocket, viaRest);
    const bad = once(rs, 'error:realtime');
    rs.emit('rider:location:update', { deliveryId: d.id, lat: 999, lng: 3.43 });
    assert.equal((await bad).message, 'Invalid coordinates.');
  });

  it('no location can be published after the delivery is completed', async () => {
    const { c, d, rt } = await liveJob();
    await kit.toInTransit(rt, d.id);
    const otp = (await kit.get(c.token, d.id)).deliveryOtp;
    assert.equal((await h.call('POST', `/api/deliveries/${d.id}/verify-otp`, { token: rt, body: { otp } })).status, 200);
    resetLocationThrottle();
    assert.equal((await ping(rt, { deliveryId: d.id, lat: 6.44, lng: 3.43 })).status, 409);
  });
});

// ---------------------------------------------------------------------------------------------
describe('/api/addresses (saved addresses)', () => {
  const addr = (over: Record<string, unknown> = {}) => ({ label: 'Home', streetAddress: '12 Admiralty Way, Lekki', latitude: 6.4474, longitude: 3.4842, contactPersonName: 'Ada', contactPersonPhone: '+2348031112222', ...over });

  it('requires authentication; riders and admins without delivery:create are refused', async () => {
    assert.equal((await h.call('GET', '/api/addresses')).status, 401);
    const rider = await h.login(R.babatunde);
    assert.equal((await h.call('GET', '/api/addresses', { token: rider.token })).status, 403);
  });

  it('customers create, list, read, update and delete their own addresses; zone is resolved server-side', async () => {
    const c = await kit.signup('CUSTOMER');
    const made = await h.call('POST', '/api/addresses', { token: c.token, body: addr({ label: 'Home', isDefaultDropoff: true }) });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const id = made.body.data.id;
    assert.ok(made.body.data.zoneName, 'zone resolved from coordinates');
    assert.equal(made.body.data.addressType, 'RESIDENTIAL');
    assert.equal((await h.call('GET', `/api/addresses/${id}`, { token: c.token })).body.data.label, 'Home');
    const upd = await h.call('PUT', `/api/addresses/${id}`, { token: c.token, body: { label: 'Mum\'s place', landmark: 'Blue gate' } });
    assert.equal(upd.status, 200);
    assert.equal(upd.body.data.label, "Mum's place");
    assert.equal(upd.body.data.streetAddress, '12 Admiralty Way, Lekki', 'partial update keeps other fields');
    assert.equal((await h.call('GET', '/api/addresses', { token: c.token })).body.data.length, 1);
    assert.equal((await h.call('DELETE', `/api/addresses/${id}`, { token: c.token })).status, 200);
    assert.equal((await h.call('GET', `/api/addresses/${id}`, { token: c.token })).status, 404);
    assert.equal((await h.call('GET', '/api/addresses', { token: c.token })).body.data.length, 0);
    const row = await h.prisma.savedAddress.findUniqueOrThrow({ where: { id } });
    assert.equal(row.isDeleted, true, 'soft delete');
    assert.ok(await h.prisma.auditLog.findFirst({ where: { entityName: 'SavedAddress', entityId: id, action: 'ADDRESS_DELETED' } }), 'audited');
  });

  it('ownership: another user (or business) can never read, change or delete it; unknown ids are 404 not 403', async () => {
    const a = await kit.signup('CUSTOMER'); const b = await kit.signup('CUSTOMER');
    const id = (await h.call('POST', '/api/addresses', { token: a.token, body: addr() })).body.data.id;
    assert.equal((await h.call('GET', `/api/addresses/${id}`, { token: b.token })).status, 404);
    assert.equal((await h.call('PUT', `/api/addresses/${id}`, { token: b.token, body: { label: 'x' } })).status, 404);
    assert.equal((await h.call('DELETE', `/api/addresses/${id}`, { token: b.token })).status, 404);
    assert.equal((await h.call('GET', '/api/addresses', { token: b.token })).body.data.length, 0);
    const biz = await h.login('merchant@swiftsend.test');
    assert.equal((await h.call('GET', `/api/addresses/${id}`, { token: biz.token })).status, 404);
    assert.equal((await h.prisma.savedAddress.findUniqueOrThrow({ where: { id } })).label, 'Home');
  });

  it('mass assignment is rejected: owner ids and unknown fields cannot be set', async () => {
    const a = await kit.signup('CUSTOMER'); const b = await kit.signup('CUSTOMER');
    for (const extra of [{ userId: b.user.id }, { businessId: 'x' }, { isDeleted: true }, { createdBy: 'x' }]) {
      assert.equal((await h.call('POST', '/api/addresses', { token: a.token, body: addr(extra) })).status, 400, JSON.stringify(extra));
    }
    const id = (await h.call('POST', '/api/addresses', { token: a.token, body: addr() })).body.data.id;
    assert.equal((await h.call('PUT', `/api/addresses/${id}`, { token: a.token, body: { userId: b.user.id } })).status, 400);
    assert.equal((await h.prisma.savedAddress.findUniqueOrThrow({ where: { id } })).userId, a.user.id);
  });

  it('validates input and enforces a per-owner limit', async () => {
    const a = await kit.signup('CUSTOMER');
    for (const bad of [{ label: '' }, { latitude: 91 }, { longitude: 'x' }, { contactPersonPhone: 'abc' }, { streetAddress: 'ab' }, { addressType: 'NOPE' }]) {
      assert.equal((await h.call('POST', '/api/addresses', { token: a.token, body: addr(bad) })).status, 400, JSON.stringify(bad));
    }
    for (let i = 0; i < 30; i++) await h.prisma.savedAddress.create({ data: { userId: a.user.id, label: `a${i}`, streetAddress: 'street', zoneName: 'z', latitude: 6.4, longitude: 3.4, contactPersonName: 'n', contactPersonPhone: '+2348000000000' } });
    const over = await h.call('POST', '/api/addresses', { token: a.token, body: addr() });
    assert.equal(over.status, 409); assert.equal(over.body.error, 'ADDRESS_LIMIT');
  });

  it('default pickup / drop-off flags are exclusive per owner', async () => {
    const a = await kit.signup('CUSTOMER'); const b = await kit.signup('CUSTOMER');
    const mk = async (token: string, over: Record<string, unknown>) => (await h.call('POST', '/api/addresses', { token, body: addr(over) })).body.data.id as string;
    const bOwn = await mk(b.token, { isDefaultPickup: true });
    const one = await mk(a.token, { label: 'one', isDefaultPickup: true });
    const two = await mk(a.token, { label: 'two', isDefaultPickup: true });
    const get = async (id: string, token = a.token) => (await h.call('GET', `/api/addresses/${id}`, { token })).body.data;
    assert.equal((await get(one)).isDefaultPickup, false);
    assert.equal((await get(two)).isDefaultPickup, true);
    await h.call('PUT', `/api/addresses/${one}`, { token: a.token, body: { isDefaultPickup: true } });
    assert.equal((await get(one)).isDefaultPickup, true);
    assert.equal((await get(two)).isDefaultPickup, false);
    assert.equal((await get(bOwn, b.token)).isDefaultPickup, true, "another user's default is untouched");
  });

  it('business addresses are shared by members; only the owner may change them; customers never see them', async () => {
    const owner = await h.login('merchant@swiftsend.test');
    const staff = await h.login('staff@swiftsend.test');
    const made = await h.call('POST', '/api/addresses', { token: owner.token, body: addr({ label: 'Main warehouse', addressType: 'WAREHOUSE' }) });
    assert.equal(made.status, 201);
    const id = made.body.data.id;
    assert.equal((await h.call('GET', `/api/addresses/${id}`, { token: staff.token })).status, 200, 'staff can read and use');
    assert.equal((await h.call('POST', '/api/addresses', { token: staff.token, body: addr() })).status, 403);
    assert.equal((await h.call('PUT', `/api/addresses/${id}`, { token: staff.token, body: { label: 'x' } })).status, 403);
    assert.equal((await h.call('DELETE', `/api/addresses/${id}`, { token: staff.token })).status, 403);
    const other = await h.login('merchant2@swiftsend.test');
    assert.equal((await h.call('GET', `/api/addresses/${id}`, { token: other.token })).status, 404, 'tenant isolation');
    const cust = await h.login('customer@swiftsend.test');
    assert.equal((await h.call('GET', `/api/addresses/${id}`, { token: cust.token })).status, 404);
    const row = await h.prisma.savedAddress.findUniqueOrThrow({ where: { id } });
    assert.ok(row.businessId && !row.userId);
  });

  it('the database enforces exactly one owner', async () => {
    const u = await kit.signup('CUSTOMER');
    const base = { label: 'x', streetAddress: 'street', zoneName: 'z', latitude: 6.4, longitude: 3.4, contactPersonName: 'n', contactPersonPhone: '+2348000000000' };
    await assert.rejects(() => h.prisma.savedAddress.create({ data: { ...base } as any }), 'no owner');
    const biz = await h.prisma.business.findFirstOrThrow();
    await assert.rejects(() => h.prisma.savedAddress.create({ data: { ...base, userId: u.user.id, businessId: biz.id } }), 'two owners');
  });
});

// ---------------------------------------------------------------------------------------------
describe('Mobile API contract (through the shared ApiClient the app uses)', () => {
  const mkClient = () => {
    let tokens: Tokens | null = null;
    let expired = 0;
    const api = new ApiClient({ baseUrl: h.baseUrl, tokens: { get: () => tokens, set: (t) => { tokens = t; }, clear: () => { tokens = null; } }, onSessionExpired: () => { expired++; } });
    return { api, get tokens() { return tokens; }, set tokens(t) { tokens = t; }, get expired() { return expired; } };
  };

  it('session: login, refresh-on-401 (single flight), logout revokes, expired refresh signals the app', async () => {
    const { resetRateLimits } = await import('../auth/auth.middleware'); resetRateLimits();
    const c = mkClient();
    const r = await c.api.login('customer@swiftsend.test', 'SwiftSend2026!');
    assert.equal(r.user.role, 'CUSTOMER');
    assert.ok(r.user.permissions.includes('delivery:create'));
    const oldRefresh = c.tokens!.refreshToken;
    c.tokens = { ...c.tokens!, accessToken: 'garbage' };
    const [a, b] = await Promise.all([c.api.me(), c.api.wallet()]); // two concurrent 401s share one refresh
    assert.equal(a.email, 'customer@swiftsend.test'); assert.ok(b);
    assert.notEqual(c.tokens!.refreshToken, oldRefresh, 'refresh token rotated');
    assert.equal(c.expired, 0);
    // the old refresh token is single-use
    assert.ok([401, 403].includes((await h.call('POST', '/api/auth/refresh', { body: { refreshToken: oldRefresh } })).status), 'rotated refresh token is refused (reuse)');
    await c.api.logout();
    assert.equal(c.tokens, null);
    // dead refresh token: the app is told to sign out
    c.tokens = { accessToken: 'garbage', refreshToken: 'dead' };
    await assert.rejects(() => c.api.me(), (e: any) => e instanceof ApiError && e.status === 401);
    assert.equal(c.expired, 1);
  });

  it('refresh stays single-flight with an ASYNC token store (like phone secure storage) and a late 401 does not sign the user out', async () => {
    // Regression (Android emulator): three polls expired together; the store read was awaited before the in-flight
    // refresh was recorded, so two refreshes raced, the second got 409 (refresh token already used) and the app signed out.
    const { resetRateLimits } = await import('../auth/auth.middleware'); resetRateLimits();
    let tokens: Tokens | null = null; let expired = 0; let refreshCalls = 0;
    const slow = <T>(v: T) => new Promise<T>((r) => setTimeout(() => r(v), 15));
    const counting = (url: string, init?: RequestInit) => { if (url.endsWith('/api/auth/refresh')) refreshCalls++; return fetch(url, init); };
    const api = new ApiClient({ baseUrl: h.baseUrl, fetchImpl: counting as any, tokens: { get: () => slow(tokens), set: async (t) => { await slow(null); tokens = t; }, clear: async () => { tokens = null; } }, onSessionExpired: () => { expired++; } });
    await api.login('customer@swiftsend.test', 'SwiftSend2026!');
    tokens = { ...tokens!, accessToken: 'garbage' };
    const out = await Promise.all([api.me(), api.wallet(), api.notifications({ limit: 1 })]);
    assert.equal(out[0].email, 'customer@swiftsend.test');
    assert.equal(refreshCalls, 1, 'three concurrent 401s -> exactly one refresh');
    assert.equal(expired, 0);
    assert.ok(tokens);
    // A request that left with an older access token and got its 401 after the refresh finished reuses the new tokens
    // instead of spending the (now rotated) refresh token again.
    const now = tokens!;
    const reused = await (api as any).refreshTokens('an-older-access-token');
    assert.equal(reused.accessToken, now.accessToken);
    assert.equal(refreshCalls, 1, 'no second refresh');
  });

  it('customer + rider journey: create, offer, accept, GPS, proof, OTP, receipt, rating, devices, notifications', async () => {
    const { resetRateLimits } = await import('../auth/auth.middleware'); resetRateLimits();
    await kit.onlyRiders([R.babatunde]);
    const cust = mkClient();
    await cust.api.login('customer@swiftsend.test', 'SwiftSend2026!');
    await kit.topup(cust.tokens!.accessToken, 30_000);

    const created = await cust.api.createDelivery({ ...deliveryBody(), paymentMethod: 'WALLET' } as any);
    const id = created.data.id;
    assert.ok(id);

    const rider = mkClient();
    await rider.api.login(R.babatunde, 'SwiftSend2026!');
    const jobs = await rider.api.riderJobs();
    assert.ok(jobs.offers.some((o) => o.id === id), 'rider sees the offer');
    const offer = jobs.offers.find((o) => o.id === id)!;
    assert.ok(offer.assignment && new Date(offer.assignment.expiresAt).getTime() > Date.now(), 'offer carries an expiry for the countdown');
    assert.equal(offer.deliveryOtp, '', 'rider never receives the OTP');
    assert.equal((await rider.api.acceptJob(id)).canonicalStatus, 'RIDER_ACCEPTED');

    // the client cannot skip states: DELIVERED directly is refused by the server's state machine
    await assert.rejects(() => rider.api.setStatus(id, 'DELIVERED'), (e: any) => e.status === 409 || e.status === 400);
    await assert.rejects(() => rider.api.setStatus(id, 'IN_TRANSIT'), (e: any) => e.status === 409 || e.status === 400);
    for (const s of ['ARRIVED_AT_PICKUP', 'PICKED_UP', 'IN_TRANSIT']) assert.equal((await rider.api.setStatus(id, s)).canonicalStatus, s);

    resetLocationThrottle();
    const gps = await rider.api.sendLocation({ lat: 6.44, lng: 3.43, speedKmh: 25, batteryLevel: 70 });
    assert.equal(gps.accepted, true); assert.equal(gps.deliveryId, id);
    const track = await cust.api.tracking(id);
    assert.equal(track.location?.lat, 6.44);
    assert.ok(track.rider?.name);

    const proof = await rider.api.uploadProof(id, { type: 'DELIVERY_PHOTO', dataUrl: TINY_PNG, lat: 6.44, lng: 3.43 });
    assert.ok(proof.id);
    assert.equal((await rider.api.listProofs(id)).length, 1);
    const blob = await cust.api.proofBlob(id, proof.id);
    assert.ok(blob.size > 0);

    const otp = (await cust.api.getDelivery(id)).deliveryOtp;
    await assert.rejects(() => rider.api.verifyOtp(id, otp === '0000' ? '1111' : '0000'), (e: any) => e.status === 400 && e.code === 'INVALID_OTP');
    assert.equal((await rider.api.verifyOtp(id, otp)).canonicalStatus, 'DELIVERED');

    const receipt = await cust.api.receipt(id);
    assert.ok(receipt);
    const rating = await cust.api.rate(id, 5, 'Fast', ['FAST']);
    assert.equal(rating.rating, 5);
    assert.equal((await cust.api.getRating(id))?.rating, 5);
    assert.ok((await rider.api.riderEarnings()).completedCount >= 1);

    // devices + notifications
    const token = 'ExponentPushToken[contract-test-token]';
    await cust.api.registerDevice(token, 'android', '1.0.0');
    assert.ok(await h.prisma.pushDevice.findUnique({ where: { token } }));
    const feed = await cust.api.notifications({ limit: 20 });
    assert.ok(feed.data.length > 0 && feed.unread > 0, 'status changes created in-app notifications');
    await cust.api.markAllNotificationsRead();
    assert.equal((await cust.api.notifications()).unread, 0);
    await cust.api.unregisterDevice(token);
    assert.equal(await h.prisma.pushDevice.findUnique({ where: { token } }), null);
  });

  it('saved addresses and zones work through the client', async () => {
    const { resetRateLimits } = await import('../auth/auth.middleware'); resetRateLimits();
    const cust = mkClient();
    await cust.api.login('customer2@swiftsend.test', 'SwiftSend2026!');
    assert.ok((await cust.api.zones()).length > 5);
    const a = await cust.api.createAddress({ label: 'Office', streetAddress: '1 Marina', latitude: 6.45, longitude: 3.39, contactPersonName: 'Bayo', contactPersonPhone: '+2348090000000', isDefaultPickup: true });
    assert.equal((await cust.api.addresses()).some((x) => x.id === a.id), true);
    assert.equal((await cust.api.updateAddress(a.id, { label: 'HQ' })).label, 'HQ');
    await cust.api.deleteAddress(a.id);
    await assert.rejects(() => cust.api.updateAddress(a.id, { label: 'x' }), (e: any) => e.status === 404);
  });

  it('role isolation holds for mobile users: a rider cannot use customer-only or other riders\' endpoints', async () => {
    const { resetRateLimits } = await import('../auth/auth.middleware'); resetRateLimits();
    const rider = mkClient(); await rider.api.login(R.emeka, 'SwiftSend2026!');
    const cust = mkClient(); await cust.api.login('customer@swiftsend.test', 'SwiftSend2026!');
    await assert.rejects(() => rider.api.createDelivery({ ...deliveryBody() } as any), (e: any) => e.status === 403);
    await assert.rejects(() => cust.api.riderJobs(), (e: any) => e.status === 403);
    await assert.rejects(() => cust.api.sendLocation({ lat: 6.4, lng: 3.4 }), (e: any) => e.status === 403);
    await assert.rejects(() => cust.api.setAvailability('AVAILABLE_ONLINE'), (e: any) => e.status === 403);
  });
});
