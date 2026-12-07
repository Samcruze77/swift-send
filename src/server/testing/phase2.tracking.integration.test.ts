// Phase 2, stage 3: live tracking. Real PostgreSQL, real HTTP, real Socket.io clients.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { io as ioClient } from 'socket.io-client';
import { startHarness, Harness } from './harness';
import { makeKit } from './kit';

let h: Harness;
let kit: ReturnType<typeof makeKit>;
const sockets: Array<ReturnType<typeof ioClient>> = [];

before(async () => {
  h = await startHarness();
  const { resetRateLimits } = await import('../auth/auth.middleware');
  kit = makeKit(h, resetRateLimits);
});
after(async () => { sockets.forEach((s) => s.close()); await h.stop(); });

const R = { babatunde: 'babatunde.lawal@swiftsend.test', tunde: 'tunde.adeyemi@swiftsend.test', emeka: 'emeka.okafor@swiftsend.test' };

const connect = (token: string) =>
  new Promise<ReturnType<typeof ioClient>>((resolve, reject) => {
    const s = ioClient(h.baseUrl, { auth: { token }, transports: ['websocket'], reconnection: false, timeout: 4000 });
    sockets.push(s);
    s.on('connect', () => resolve(s));
    s.on('connect_error', (e) => reject(e));
  });
const once = <T = any>(s: ReturnType<typeof ioClient>, ev: string, ms = 2500) =>
  new Promise<T>((resolve, reject) => { const t = setTimeout(() => reject(new Error(`timeout waiting for ${ev}`)), ms); s.once(ev, (d: T) => { clearTimeout(t); resolve(d); }); });
const silent = async (s: ReturnType<typeof ioClient>, ev: string, ms = 500) => {
  let got: any = null;
  const fn = (d: any) => { got = d; };
  s.on(ev, fn);
  await new Promise((r) => setTimeout(r, ms));
  s.off(ev, fn);
  return got === null;
};
const subscribe = async (s: ReturnType<typeof ioClient>, deliveryId: string) => {
  const ack = once(s, 'delivery:subscribe:ack');
  s.emit('delivery:subscribe', { deliveryId });
  return ack;
};

async function liveJob(ownerToken = '') {
  const owner = ownerToken || (await h.login('customer@swiftsend.test')).token;
  await kit.onlyRiders([R.babatunde, R.tunde]);
  const d = (await kit.create(owner)).body.data;
  const rt = await kit.riderToken(d.riderId);
  return { owner, d, rt };
}

describe('Tracking over REST', () => {
  it('only people entitled to a delivery can read its tracking', async () => {
    const { owner, d, rt } = await liveJob();
    const staffOwner = await h.login('merchant@swiftsend.test');
    const stranger = await h.login('customer2@swiftsend.test');
    const otherBiz = await h.login('merchant2@swiftsend.test');
    const dispatch = await h.login('dispatch@swiftsend.test');
    const finance = await h.login('finance@swiftsend.test');
    const t = (token?: string) => h.call('GET', `/api/deliveries/${d.id}/tracking`, { token });
    assert.equal((await t()).status, 401);
    assert.equal((await t(stranger.token)).status, 404);
    assert.equal((await t(otherBiz.token)).status, 404);
    assert.equal((await t(finance.token)).status, 403, 'roles without delivery read access');
    assert.equal((await t(staffOwner.token)).status, 404, 'a different business owner is a stranger to this customer delivery');
    for (const tok of [owner, rt, dispatch.token]) assert.equal((await t(tok)).status, 200);
    // and for a business delivery, its staff can track it
    const biz = await h.login('merchant@swiftsend.test');
    const staff = await h.login('staff@swiftsend.test');
    await kit.onlyRiders([R.babatunde, R.tunde]);
    const bd = (await kit.create(biz.token)).body.data;
    assert.equal((await h.call('GET', `/api/deliveries/${bd.id}/tracking`, { token: staff.token })).status, 200);
    assert.equal((await h.call('GET', `/api/deliveries/${bd.id}/tracking`, { token: otherBiz.token })).status, 404);
    assert.equal((await h.call('GET', `/api/deliveries/${bd.id}/tracking`, { token: owner })).status, 404);
  });

  it('a rider\'s position is exposed only while the job is live', async () => {
    const { owner, d, rt } = await liveJob();
    await h.prisma.rider.update({ where: { id: d.riderId }, data: { currentLatitude: 6.44, currentLongitude: 3.43, lastLocationAt: new Date() } });
    const track = async () => (await h.call('GET', `/api/deliveries/${d.id}/tracking`, { token: owner })).body.data;
    let t = await track();
    assert.equal(t.status, 'RIDER_ASSIGNED');
    assert.equal(t.live, false);
    assert.equal(t.location, null, 'offered but not accepted: no position shared');
    assert.ok(t.rider.name, 'rider identity is visible to the customer once assigned');
    await kit.toInTransit(rt, d.id);
    t = await track();
    assert.equal(t.live, true);
    assert.equal(t.location.lat, 6.44);
    assert.ok(t.etaMinutes >= 2);
    assert.equal(t.history.at(-1).status, 'IN_TRANSIT');
    const otp = (await kit.get(owner, d.id)).deliveryOtp;
    await h.call('POST', `/api/deliveries/${d.id}/verify-otp`, { token: rt, body: { otp } });
    t = await track();
    assert.equal(t.status, 'DELIVERED');
    assert.equal(t.location, null, 'no position after completion');
  });

  it('public recipient link shows minimal data and an approximate position only when the parcel is on its way', async () => {
    const { owner, d, rt } = await liveJob();
    const row = await h.prisma.delivery.findUniqueOrThrow({ where: { id: d.id } });
    const pub = (code = row.publicTrackingCode) => h.call('GET', `/api/track/${code}`);
    let r = await pub();
    assert.equal(r.status, 200);
    const raw = JSON.stringify(r.body);
    for (const secret of [d.deliveryOtp, row.dropoffReceiverPhone, row.pickupSenderPhone, d.id, row.dropoffAddress, 'totalFare', 'merchant']) assert.equal(raw.includes(secret) && secret.length > 0, false, `public tracking must not leak ${secret}`);
    assert.equal(r.body.data.location, null);
    assert.match(r.body.data.rider.firstName, /^\w+$/);
    await h.prisma.rider.update({ where: { id: d.riderId }, data: { currentLatitude: 6.441234, currentLongitude: 3.431234 } });
    await kit.toInTransit(rt, d.id);
    r = await pub();
    assert.deepEqual(r.body.data.location, { lat: 6.441, lng: 3.431 }, 'rounded to ~100m');
    assert.equal(r.body.data.locationStale, false, 'a position just reported is fresh; only the flag is exposed, not its time');
    assert.equal((await pub('ZZZZZZZZ')).status, 404);
    assert.equal((await pub('00000000')).status, 404);
    assert.equal((await pub('abc')).status, 404);
    void owner;
  });
});

describe('Tracking over sockets', () => {
  it('delivery rooms admit only people entitled to the delivery', async () => {
    const { owner, d, rt } = await liveJob();
    const stranger = await h.login('customer2@swiftsend.test');
    const otherBiz = await h.login('merchant2@swiftsend.test');
    const otherRider = await h.login(R.emeka);
    const dispatch = await h.login('dispatch@swiftsend.test');

    for (const [who, tok] of [['stranger', stranger.token], ['other business', otherBiz.token], ['other rider', otherRider.token]] as const) {
      const s = await connect(tok);
      const err = once(s, 'error:realtime');
      s.emit('delivery:subscribe', { deliveryId: d.id });
      assert.match((await err).message, /not found/i, who);
    }
    for (const tok of [owner, rt, dispatch.token]) {
      const s = await connect(tok);
      assert.equal((await subscribe(s, d.id)).deliveryId, d.id);
    }
  });

  it('rider location reaches the customer, and business staff, only while live; nobody else hears it', async () => {
    const biz = await h.login('merchant@swiftsend.test');
    const staff = await h.login('staff@swiftsend.test');
    const stranger = await h.login('customer2@swiftsend.test');
    await kit.onlyRiders([R.babatunde, R.tunde]);
    const d = (await kit.create(biz.token)).body.data;
    const rt = await kit.riderToken(d.riderId);

    const staffSock = await connect(staff.token);
    const bizSock = await connect(biz.token);
    const strangerSock = await connect(stranger.token);
    assert.equal((await subscribe(staffSock, d.id)).latestTelemetry, null);
    await subscribe(bizSock, d.id);
    strangerSock.emit('delivery:subscribe', { deliveryId: d.id }); // refused; stays out of the room

    const riderSock = await connect(rt);
    // offered but not yet accepted: the rider cannot publish location for it
    const early = once(riderSock, 'error:realtime');
    riderSock.emit('rider:location:update', { deliveryId: d.id, lat: 6.44, lng: 3.43, speedKmh: 20, heading: 10 });
    assert.match((await early).message, /not assigned to an active delivery/i);
    await h.call('POST', `/api/deliveries/${d.id}/accept`, { token: rt, body: {} });

    const heard = once(staffSock, 'delivery:location');
    const eta = once(staffSock, 'delivery:eta');
    riderSock.emit('rider:location:update', { deliveryId: d.id, riderId: 'forged', lat: 6.4412, lng: 3.4311, speedKmh: 30, heading: 90 });
    const loc = await heard;
    assert.equal(loc.riderId, d.riderId, 'rider id comes from the session');
    assert.equal(loc.lat, 6.4412);
    assert.ok((await eta).etaMinutes >= 2);
    assert.ok(await silent(strangerSock, 'delivery:location', 300), 'a stranger hears nothing');

    // late joiner gets the latest position only because the job is live
    const late = await connect(biz.token);
    const snap = await subscribe(late, d.id);
    assert.equal(snap.latestTelemetry.lat, 6.4412);

    // job finishes: publishing is refused again and snapshots no longer contain a position
    await new Promise((r) => setTimeout(r, 600));
    await kit.status(rt, d.id, 'ARRIVED_AT_PICKUP'); await kit.status(rt, d.id, 'PICKED_UP'); await kit.status(rt, d.id, 'IN_TRANSIT');
    const otp = (await kit.get(biz.token, d.id)).deliveryOtp;
    await h.call('POST', `/api/deliveries/${d.id}/verify-otp`, { token: rt, body: { otp } });
    await new Promise((r) => setTimeout(r, 600));
    const refused = once(riderSock, 'error:realtime');
    riderSock.emit('rider:location:update', { deliveryId: d.id, lat: 6.5, lng: 3.5 });
    assert.match((await refused).message, /not assigned/i);
    const after = await connect(biz.token);
    assert.equal((await subscribe(after, d.id)).latestTelemetry, null);
  });

  it('only the rider on the job can publish; customers and other riders are refused', async () => {
    const { owner, d, rt } = await liveJob();
    await h.call('POST', `/api/deliveries/${d.id}/accept`, { token: rt, body: {} });
    const other = await h.login(R.emeka);
    for (const tok of [owner, other.token]) {
      const s = await connect(tok);
      const err = once(s, 'error:realtime');
      s.emit('rider:location:update', { deliveryId: d.id, lat: 6.44, lng: 3.43 });
      await err;
    }
    const rs = await connect(rt);
    const bad = once(rs, 'error:realtime');
    rs.emit('rider:location:update', { deliveryId: d.id, lat: 999, lng: 3.43 });
    assert.match((await bad).message, /invalid coordinates/i);
  });

  it('status changes reach the customer, the business, the rider and operators, and no one else', async () => {
    const customer = await h.login('customer@swiftsend.test');
    const stranger = await h.login('customer2@swiftsend.test');
    const otherBiz = await h.login('merchant2@swiftsend.test');
    const dispatch = await h.login('dispatch@swiftsend.test');
    await kit.onlyRiders([R.babatunde, R.tunde]);
    const custSock = await connect(customer.token);
    const strangerSock = await connect(stranger.token);
    const otherBizSock = await connect(otherBiz.token);
    const opsSock = await connect(dispatch.token);
    const created = h.call('POST', '/api/deliveries', { token: customer.token, body: (await import('./kit')).deliveryBody() });
    const [c1, o1] = await Promise.all([once(custSock, 'delivery:status'), once(opsSock, 'delivery:status')]);
    const d = (await created).body.data;
    assert.ok(c1.status && o1.status);
    const rt = await kit.riderToken(d.riderId);
    const riderSock = await connect(rt);
    const mine = once(custSock, 'delivery:status');
    const riders = once(riderSock, 'delivery:status');
    await h.call('POST', `/api/deliveries/${d.id}/accept`, { token: rt, body: {} });
    assert.equal((await mine).status, 'RIDER_ACCEPTED');
    assert.equal((await riders).status, 'RIDER_ACCEPTED');
    assert.ok(await silent(strangerSock, 'delivery:status'));
    assert.ok(await silent(otherBizSock, 'delivery:status'));

    // business members hear about their business's deliveries without subscribing individually
    const biz = await h.login('merchant@swiftsend.test');
    const staff = await h.login('staff@swiftsend.test');
    await kit.onlyRiders([R.emeka]);
    const staffSock = await connect(staff.token);
    const staffHeard = once(staffSock, 'delivery:status');
    await kit.create(biz.token);
    assert.ok((await staffHeard).deliveryId);
    assert.ok(await silent(otherBizSock, 'delivery:status'));
    assert.ok(await silent(custSock, 'delivery:status'), 'customers never hear about someone else\'s business');
  });

  it('riders are pushed job offers in real time (and only their own)', async () => {
    const customer = await h.login('customer@swiftsend.test');
    await kit.onlyRiders([R.babatunde]);
    const babatunde = await h.login(R.babatunde);
    const tunde = await h.login(R.tunde);
    const sock = await connect(babatunde.token);
    const other = await connect(tunde.token);
    const offer = once(sock, 'job:offer');
    const d = (await kit.create(customer.token)).body.data;
    const o = await offer;
    assert.equal(o.deliveryId, d.id);
    assert.ok(new Date(o.expiresAt).getTime() > Date.now());
    assert.ok(await silent(other, 'job:offer'));
  });

  it('location history is sampled and persisted; the latest position is always current', async () => {
    const { owner, d, rt } = await liveJob();
    await h.call('POST', `/api/deliveries/${d.id}/accept`, { token: rt, body: {} });
    const rs = await connect(rt);
    rs.emit('rider:location:update', { deliveryId: d.id, lat: 6.4401, lng: 3.4301, speedKmh: 20, heading: 0 });
    await new Promise((r) => setTimeout(r, 700));
    rs.emit('rider:location:update', { deliveryId: d.id, lat: 6.4402, lng: 3.4302, speedKmh: 20, heading: 0 });
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(await h.prisma.riderLocationHistory.count({ where: { deliveryId: d.id } }), 1, 'second ping inside the sampling window is not a new history row');
    const rider = await h.prisma.rider.findUniqueOrThrow({ where: { id: d.riderId } });
    assert.equal(rider.currentLatitude, 6.4402, 'current position still updated');
    assert.ok(rider.lastLocationAt && rider.lastSeenAt);
    const hist = await h.call('GET', `/api/realtime/delivery/${d.id}/history`, { token: owner });
    assert.equal(hist.body.count, 1);
    assert.equal((await h.call('GET', `/api/realtime/delivery/${d.id}/history`, { token: (await h.login('customer2@swiftsend.test')).token })).status, 404);
  });

  it('unauthenticated sockets are rejected and sockets cannot change delivery status', async () => {
    await assert.rejects(() => new Promise((res, rej) => {
      const s = ioClient(h.baseUrl, { transports: ['websocket'], reconnection: false, timeout: 3000 });
      s.on('connect', () => res(null)); s.on('connect_error', (e) => rej(e));
    }), /UNAUTHORIZED/);
    const { owner, d, rt } = await liveJob();
    const s = await connect(owner);
    s.emit('delivery:status:update', { deliveryId: d.id, status: 'DELIVERED' });
    const r = await connect(rt);
    r.emit('delivery:status:update', { deliveryId: d.id, status: 'DELIVERED' });
    await new Promise((x) => setTimeout(x, 300));
    assert.equal((await h.prisma.delivery.findUniqueOrThrow({ where: { id: d.id } })).status, 'RIDER_ASSIGNED');
  });
});
