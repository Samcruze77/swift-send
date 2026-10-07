// Phase 2, stages 2-3: delivery engine + dispatch. Real PostgreSQL, real HTTP.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness, Harness } from './harness';
import { makeKit, deliveryBody, TINY_PNG } from './kit';
import { NearestAvailableStrategy, setDispatchStrategy, getDispatchStrategy } from '../modules/dispatch/strategy';

let h: Harness;
let kit: ReturnType<typeof makeKit>;

const R = {
  tunde: 'tunde.adeyemi@swiftsend.test', emeka: 'emeka.okafor@swiftsend.test',
  babatunde: 'babatunde.lawal@swiftsend.test', chinedu: 'chinedu.eze@swiftsend.test',
};
const ALL = Object.values(R);

before(async () => {
  h = await startHarness();
  const { resetRateLimits } = await import('../auth/auth.middleware');
  kit = makeKit(h, resetRateLimits);
});
after(async () => { await h.stop(); });

const riderIdOf = async (email: string) => (await h.prisma.rider.findFirstOrThrow({ where: { user: { email } } })).id;
const live = (deliveryId: string) => h.prisma.dispatchAssignment.findFirst({ where: { activeDeliveryKey: deliveryId } });
const history = (deliveryId: string) => h.prisma.dispatchAssignment.findMany({ where: { deliveryId }, orderBy: { attempt: 'asc' } });
const nameOf = async (riderId: string) => (await h.prisma.rider.findUniqueOrThrow({ where: { id: riderId }, include: { user: true } })).user.email;

// ---------------------------------------------------------------------------------------------
describe('Dispatch strategy (pure)', () => {
  const req = { deliveryId: 'd', pickupLat: 6.45, pickupLng: 3.48, dropoffLat: 6.43, dropoffLng: 3.42, weightKg: 1, isExpress: false };
  it('ranks nearest first, deterministically, with ties broken by rating, acceptance, id', () => {
    const s = new NearestAvailableStrategy(40);
    const cands = [
      { riderId: 'b', rating: 4.5, acceptanceRate: 90, lat: 6.45, lng: 3.48, lastSeenAt: null },
      { riderId: 'a', rating: 4.5, acceptanceRate: 90, lat: 6.45, lng: 3.48, lastSeenAt: null },
      { riderId: 'far', rating: 5, acceptanceRate: 100, lat: 6.6, lng: 3.35, lastSeenAt: null },
      { riderId: 'top', rating: 4.9, acceptanceRate: 90, lat: 6.45, lng: 3.48, lastSeenAt: null },
      { riderId: 'noloc', rating: 5, acceptanceRate: 100, lat: null, lng: null, lastSeenAt: null },
      { riderId: 'toofar', rating: 5, acceptanceRate: 100, lat: 7.4, lng: 3.9, lastSeenAt: null },
    ];
    const out = s.rank(req, cands).map((r) => r.riderId);
    assert.deepEqual(out, ['top', 'a', 'b', 'far', 'noloc']);
    assert.deepEqual(s.rank(req, [...cands].reverse()).map((r) => r.riderId), out, 'input order does not matter');
  });
});

describe('Dispatch: finding and offering riders', () => {
  it('offers the job to the nearest eligible rider and records the assignment', async () => {
    const c = await h.login('customer@swiftsend.test');
    await kit.onlyRiders(ALL);
    const d = (await kit.create(c.token)).body.data; // pickup is in Lekki -> Babatunde is the nearest
    assert.equal(await nameOf(d.riderId), R.babatunde);
    const a = (await live(d.id))!;
    assert.equal(a.status, 'OFFERED');
    assert.equal(a.attempt, 1);
    assert.equal(a.strategy, 'nearest-available-v1');
    assert.ok(a.score != null && a.score < 3);
    assert.ok(a.expiresAt.getTime() > Date.now());
    // a pickup in Ikeja goes to Emeka (Ikeja), not to the already-busy Babatunde
    const d2 = (await kit.create(c.token, { pickupAddress: 'Ikeja City Mall', pickupZone: 'Ikeja (GRA / Alausa / Allen)', pickupLat: 6.5957, pickupLng: 3.3486 })).body.data;
    assert.equal(await nameOf(d2.riderId), R.emeka);
  });

  it('only eligible riders are offered jobs: online, verified, active, not busy, recently seen', async () => {
    const c = await h.login('customer@swiftsend.test');
    await kit.onlyRiders([R.tunde, R.emeka, R.chinedu, R.babatunde]);
    // babatunde is nearest but ineligible in turn: unverified / suspended user / stale / offline
    const bId = await riderIdOf(R.babatunde);
    const bUser = (await h.prisma.rider.findUniqueOrThrow({ where: { id: bId } })).userId;
    const cases: Array<[string, () => Promise<void>, () => Promise<void>]> = [
      ['unverified', () => h.prisma.rider.update({ where: { id: bId }, data: { isVerified: false } }).then(() => {}), () => h.prisma.rider.update({ where: { id: bId }, data: { isVerified: true } }).then(() => {})],
      ['deactivated account', () => h.prisma.user.update({ where: { id: bUser }, data: { isActive: false } }).then(() => {}), () => h.prisma.user.update({ where: { id: bUser }, data: { isActive: true } }).then(() => {})],
      ['stale (no signal for 10 minutes)', () => h.prisma.rider.update({ where: { id: bId }, data: { lastSeenAt: new Date(Date.now() - 600_000) } }).then(() => {}), () => h.prisma.rider.update({ where: { id: bId }, data: { lastSeenAt: new Date() } }).then(() => {})],
      ['offline', () => h.prisma.rider.update({ where: { id: bId }, data: { status: 'OFFLINE' } }).then(() => {}), () => h.prisma.rider.update({ where: { id: bId }, data: { status: 'AVAILABLE_ONLINE' } }).then(() => {})],
    ];
    for (const [label, on, off] of cases) {
      await on();
      const d = (await kit.create(c.token)).body.data;
      assert.ok(d.riderId, `${label}: someone else gets it`);
      assert.notEqual(d.riderId, bId, `${label}: nearest-but-ineligible rider skipped`);
      await off();
      await kit.status(c.token, d.id, 'CANCELLED');
      await kit.onlyRiders([R.tunde, R.emeka, R.chinedu, R.babatunde]);
    }
  });

  it('a rider with a live job is never offered a second one', async () => {
    const c = await h.login('customer@swiftsend.test');
    await kit.onlyRiders([R.babatunde]);
    const one = (await kit.create(c.token)).body.data;
    assert.ok(one.riderId);
    // force the rider back to "available" to simulate a status bug; the live-assignment guard must still protect
    await h.prisma.rider.update({ where: { id: one.riderId }, data: { status: 'AVAILABLE_ONLINE' } });
    const two = (await kit.create(c.token)).body.data;
    assert.equal(two.canonicalStatus, 'SEARCHING_FOR_RIDER');
    assert.equal(two.riderId, undefined);
  });

  it('rider receives the job as an offer with a deadline, then it moves to their active jobs once accepted', async () => {
    const c = await h.login('customer@swiftsend.test');
    await kit.onlyRiders([R.chinedu]);
    const d = (await kit.create(c.token)).body.data;
    const rt = await kit.riderToken(d.riderId);
    const jobs = (await h.call('GET', '/api/rider/jobs', { token: rt })).body;
    assert.equal(jobs.offers.length, 1);
    assert.equal(jobs.active.length, 0);
    assert.equal(jobs.offers[0].id, d.id);
    assert.ok(jobs.offers[0].assignment.expiresAt);
    assert.equal(jobs.offers[0].pricing.totalFareNgn, 0, 'riders see their payout, not the customer price');
    assert.ok(jobs.offers[0].pricing.riderPayoutNgn > 0);
    assert.equal(jobs.offers[0].deliveryOtp, '');
    assert.equal((await h.call('POST', `/api/deliveries/${d.id}/accept`, { token: rt, body: {} })).status, 200);
    const after = (await h.call('GET', '/api/rider/jobs', { token: rt })).body;
    assert.equal(after.offers.length, 0);
    assert.equal(after.active.length, 1);
    assert.equal((await live(d.id))!.status, 'ACCEPTED');
    // other users cannot accept it for the rider
    assert.equal((await h.call('POST', `/api/deliveries/${d.id}/accept`, { token: c.token, body: {} })).status, 403);
  });
});

describe('Dispatch: accept, reject, expiry and reassignment', () => {
  it('rejecting offers the job to the next rider; a rider who declined is never offered it again; exhaustion keeps it searching until someone comes online', async () => {
    const c = await h.login('customer@swiftsend.test');
    await kit.onlyRiders([R.babatunde, R.tunde], { [R.babatunde]: [6.4474, 3.4842], [R.tunde]: [6.4281, 3.4219] });
    const d = (await kit.create(c.token)).body.data;
    const first = d.riderId;
    assert.equal(await nameOf(first), R.babatunde);
    const r1 = await h.call('POST', `/api/deliveries/${d.id}/reject`, { token: await kit.riderToken(first), body: { reason: 'too far' } });
    assert.equal(r1.status, 200, JSON.stringify(r1.body));
    const second = (await h.prisma.delivery.findUniqueOrThrow({ where: { id: d.id } })).riderId!;
    assert.equal(await nameOf(second), R.tunde);
    assert.equal((await h.prisma.rider.findUniqueOrThrow({ where: { id: first } })).status, 'AVAILABLE_ONLINE', 'rejecting rider is free again');
    // second also declines -> nobody left (first already declined) -> back to searching
    await h.call('POST', `/api/deliveries/${d.id}/reject`, { token: await kit.riderToken(second), body: {} });
    const cur = await h.prisma.delivery.findUniqueOrThrow({ where: { id: d.id } });
    assert.equal(cur.status, 'SEARCHING_FOR_RIDER');
    assert.equal(cur.riderId, null);
    assert.equal(await live(d.id), null);
    const hist = await history(d.id);
    assert.deepEqual(hist.map((a) => a.status), ['REJECTED', 'REJECTED']);
    // a fresh rider comes online -> the waiting job is picked up on the next dispatch pass
    await h.prisma.rider.updateMany({ where: { user: { email: R.emeka } }, data: { status: 'AVAILABLE_ONLINE', lastSeenAt: new Date() } });
    const { retrySearching } = await import('../modules/dispatch/dispatch.service');
    assert.ok((await retrySearching()) >= 1);
    const now = await h.prisma.delivery.findUniqueOrThrow({ where: { id: d.id } });
    assert.equal(now.status, 'RIDER_ASSIGNED');
    assert.equal(await nameOf(now.riderId!), R.emeka);
    assert.equal((await history(d.id)).length, 3);
  });

  it('an unanswered offer expires and is reassigned; a late accept is refused', async () => {
    const c = await h.login('customer@swiftsend.test');
    await kit.onlyRiders([R.babatunde, R.tunde]);
    const d = (await kit.create(c.token)).body.data;
    const slow = d.riderId;
    await h.prisma.dispatchAssignment.updateMany({ where: { deliveryId: d.id, activeDeliveryKey: d.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    const late = await h.call('POST', `/api/deliveries/${d.id}/accept`, { token: await kit.riderToken(slow), body: {} });
    assert.equal(late.status, 409);
    assert.equal(late.body.error, 'OFFER_EXPIRED');
    const { expireStaleOffers } = await import('../modules/dispatch/dispatch.service');
    assert.equal(await expireStaleOffers(), 1);
    const cur = await h.prisma.delivery.findUniqueOrThrow({ where: { id: d.id } });
    assert.equal(cur.status, 'RIDER_ASSIGNED');
    assert.notEqual(cur.riderId, slow);
    assert.deepEqual((await history(d.id)).map((a) => a.status), ['EXPIRED', 'OFFERED']);
    assert.equal(await expireStaleOffers(), 0, 'idempotent');
  });

  it('a rider who goes offline before pickup releases the job for reassignment; mid-delivery they cannot', async () => {
    const c = await h.login('customer@swiftsend.test');
    await kit.onlyRiders([R.babatunde, R.tunde]);
    const d = (await kit.create(c.token)).body.data;
    const first = d.riderId;
    const rt = await kit.riderToken(first);
    await h.call('POST', `/api/deliveries/${d.id}/accept`, { token: rt, body: {} });
    const off = await h.call('PATCH', '/api/riders/me/availability', { token: rt, body: { status: 'OFFLINE' } });
    assert.equal(off.status, 200);
    assert.equal(off.body.data.releasedJob, true);
    const cur = await h.prisma.delivery.findUniqueOrThrow({ where: { id: d.id } });
    assert.equal(cur.status, 'RIDER_ASSIGNED');
    assert.notEqual(cur.riderId, first);
    assert.equal((await h.prisma.rider.findUniqueOrThrow({ where: { id: first } })).status, 'OFFLINE');
    assert.deepEqual((await history(d.id)).map((a) => a.status), ['REVOKED', 'OFFERED']);

    // new rider carries the package -> cannot go offline
    const rt2 = await kit.riderToken(cur.riderId!);
    await kit.toInTransit(rt2, d.id);
    const blocked = await h.call('PATCH', '/api/riders/me/availability', { token: rt2, body: { status: 'OFFLINE' } });
    assert.equal(blocked.status, 409);
    assert.equal(blocked.body.error, 'RIDER_BUSY');
  });

  it('a rider who goes silent before pickup is detected and the job is reassigned', async () => {
    const c = await h.login('customer@swiftsend.test');
    await kit.onlyRiders([R.babatunde, R.tunde]);
    const d = (await kit.create(c.token)).body.data;
    const first = d.riderId;
    await h.call('POST', `/api/deliveries/${d.id}/accept`, { token: await kit.riderToken(first), body: {} });
    await h.prisma.rider.update({ where: { id: first }, data: { lastSeenAt: new Date(Date.now() - 20 * 60_000) } });
    const { reassignUnreachableRiders } = await import('../modules/dispatch/dispatch.service');
    assert.equal(await reassignUnreachableRiders(), 1);
    const cur = await h.prisma.delivery.findUniqueOrThrow({ where: { id: d.id } });
    assert.notEqual(cur.riderId, first);
    assert.equal((await h.prisma.rider.findUniqueOrThrow({ where: { id: first } })).status, 'OFFLINE');
    assert.equal((await history(d.id))[0].status, 'REVOKED');
  });

  it('suspending a rider (admin) releases their un-picked job', async () => {
    const c = await h.login('customer@swiftsend.test');
    await kit.onlyRiders([R.babatunde, R.tunde]);
    const d = (await kit.create(c.token)).body.data;
    const first = d.riderId;
    const ops = await h.login('operations@swiftsend.test');
    assert.equal((await h.call('PATCH', `/api/admin/riders/${first}/verification`, { token: ops.token, body: { status: 'SUSPENDED' } })).status, 200);
    const cur = await h.prisma.delivery.findUniqueOrThrow({ where: { id: d.id } });
    assert.notEqual(cur.riderId, first);
    assert.equal(cur.status, 'RIDER_ASSIGNED');
    await h.prisma.rider.update({ where: { id: first }, data: { isVerified: true, verificationStatus: 'APPROVED' } });
  });

  it('operators can reassign (to a chosen rider or automatically); history is complete and operator-only', async () => {
    const c = await h.login('customer@swiftsend.test');
    await kit.onlyRiders([R.babatunde, R.tunde, R.emeka]);
    const d = (await kit.create(c.token)).body.data;
    const dispatch = await h.login('dispatch@swiftsend.test');
    const emeka = await riderIdOf(R.emeka);
    const r = await h.call('POST', `/api/deliveries/${d.id}/assign`, { token: dispatch.token, body: { riderId: emeka } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.riderId, emeka);
    const auto = await h.call('POST', `/api/deliveries/${d.id}/assign`, { token: dispatch.token, body: {} });
    assert.equal(auto.status, 200);
    assert.notEqual(auto.body.data.riderId, emeka, 'the revoked rider is not auto-selected again');
    const hist = (await h.call('GET', `/api/deliveries/${d.id}/assignments`, { token: dispatch.token })).body.data;
    assert.deepEqual(hist.map((a: any) => a.status), ['REVOKED', 'REVOKED', 'OFFERED']);
    assert.deepEqual(hist.map((a: any) => a.strategy), ['nearest-available-v1', 'manual', 'nearest-available-v1']);
    assert.equal((await h.call('GET', `/api/deliveries/${d.id}/assignments`, { token: c.token })).status, 403);
    assert.equal((await h.call('GET', `/api/deliveries/${d.id}/assignments`, { token: await kit.riderToken(auto.body.data.riderId) })).status, 403);
    const q = await h.call('GET', '/api/admin/dispatch', { token: dispatch.token });
    assert.equal(q.status, 200);
    assert.ok(q.body.data.riders.busy >= 1);
    assert.equal((await h.call('GET', '/api/admin/dispatch', { token: c.token })).status, 403);
  });

  it('terminal outcomes close the assignment and free the rider', async () => {
    const c = await h.login('customer@swiftsend.test');
    await kit.onlyRiders([R.babatunde]);
    const d = (await kit.create(c.token)).body.data;
    const rt = await kit.riderToken(d.riderId);
    await kit.toInTransit(rt, d.id);
    const otp = (await kit.get(c.token, d.id)).deliveryOtp;
    assert.equal((await h.call('POST', `/api/deliveries/${d.id}/verify-otp`, { token: rt, body: { otp } })).status, 200);
    assert.equal(await live(d.id), null);
    assert.equal((await history(d.id))[0].status, 'COMPLETED');
    const rider = await h.prisma.rider.findUniqueOrThrow({ where: { id: d.riderId } });
    assert.equal(rider.status, 'AVAILABLE_ONLINE');
    assert.ok(rider.completedTrips >= 1);
    // and the same rider can immediately take the next job
    const next = (await kit.create(c.token)).body.data;
    assert.equal(next.riderId, d.riderId);
  });
});

describe('Dispatch: database-level guarantees and concurrency', () => {
  it('the database refuses a second live assignment for one delivery, or a second live job for one rider', async () => {
    const c = await h.login('customer@swiftsend.test');
    await kit.onlyRiders([R.babatunde, R.tunde]);
    const d = (await kit.create(c.token)).body.data;
    const other = await riderIdOf(R.tunde);
    // second live assignment on the same delivery
    await assert.rejects(() => h.prisma.dispatchAssignment.create({ data: { deliveryId: d.id, riderId: other, attempt: 9, strategy: 'x', expiresAt: new Date(Date.now() + 60_000), activeDeliveryKey: d.id, activeRiderKey: other } }), /Unique constraint/);
    // the same rider holding a second job
    const d2 = (await kit.create(c.token)).body.data;
    assert.ok(d2.riderId && d2.riderId !== d.riderId);
    await assert.rejects(() => h.prisma.dispatchAssignment.create({ data: { deliveryId: d2.id, riderId: d.riderId, attempt: 9, strategy: 'x', expiresAt: new Date(Date.now() + 60_000), activeDeliveryKey: `${d2.id}-x`, activeRiderKey: d.riderId } }), /Unique constraint/);
    // ended assignments do not block (keys are NULL)
    await h.prisma.dispatchAssignment.create({ data: { deliveryId: d.id, riderId: other, attempt: 10, strategy: 'x', status: 'EXPIRED', expiresAt: new Date(), activeDeliveryKey: null, activeRiderKey: null } });
  });

  it('simultaneous orders never double-book a rider or give a delivery two riders', async () => {
    const owner = await h.login('merchant@swiftsend.test');
    await kit.onlyRiders([R.babatunde, R.tunde]);
    const results = await Promise.all(Array.from({ length: 8 }, (_, i) => h.call('POST', '/api/deliveries', { token: owner.token, body: deliveryBody({ description: `burst ${i}` }) })));
    assert.ok(results.every((r) => r.status === 201), JSON.stringify(results.map((r) => r.status)));
    const ids = results.map((r) => r.body.data.id);
    const rows = await h.prisma.delivery.findMany({ where: { id: { in: ids } } });
    assert.equal(rows.filter((r) => r.status === 'RIDER_ASSIGNED').length, 2, 'exactly the two available riders got jobs');
    assert.equal(rows.filter((r) => r.status === 'SEARCHING_FOR_RIDER').length, 6);
    const liveAssignments = await h.prisma.dispatchAssignment.findMany({ where: { deliveryId: { in: ids }, activeRiderKey: { not: null } } });
    assert.equal(liveAssignments.length, 2);
    assert.equal(new Set(liveAssignments.map((a) => a.riderId)).size, 2);
    assert.equal(new Set(liveAssignments.map((a) => a.deliveryId)).size, 2);
    for (const r of rows.filter((x) => x.riderId)) assert.equal(liveAssignments.filter((a) => a.deliveryId === r.id).length, 1);
    // when riders come online the whole queue is served, one job per rider
    await kit.onlyRiders(ALL);
    const { retrySearching } = await import('../modules/dispatch/dispatch.service');
    await Promise.all([retrySearching(), retrySearching()]); // two workers racing
    const live2 = await h.prisma.dispatchAssignment.findMany({ where: { deliveryId: { in: ids }, activeRiderKey: { not: null } } });
    assert.equal(new Set(live2.map((a) => a.riderId)).size, live2.length, 'no rider holds two live jobs');
    assert.equal(new Set(live2.map((a) => a.deliveryId)).size, live2.length, 'no delivery has two live riders');
    assert.equal(live2.length, 4);
  });

  it('the dispatch strategy is pluggable without touching the engine', async () => {
    const prev = getDispatchStrategy();
    setDispatchStrategy({ name: 'highest-rating', rank: (_r, cands) => [...cands].sort((a, b) => b.rating - a.rating).map((c) => ({ riderId: c.riderId, score: -c.rating })) });
    try {
      const c = await h.login('customer@swiftsend.test');
      await kit.onlyRiders(ALL);
      const best = await h.prisma.rider.findFirstOrThrow({ where: { user: { email: { in: ALL } } }, orderBy: { rating: 'desc' } });
      const d = (await kit.create(c.token)).body.data;
      assert.equal(d.riderId, best.id);
      assert.equal((await live(d.id))!.strategy, 'highest-rating');
    } finally { setDispatchStrategy(prev); }
  });
});

describe('Delivery lifecycle, failure and return', () => {
  it('quotes lock the price, belong to their requester, expire, and are single-use', async () => {
    const c = await h.login('customer@swiftsend.test');
    const other = await h.login('customer2@swiftsend.test');
    await kit.freeRiders();
    const q = await h.call('POST', '/api/quotes', { token: c.token, body: { pickupLat: 6.4474, pickupLng: 3.4842, pickupZone: 'Lekki Phase 1', dropoffLat: 6.4281, dropoffLng: 3.4219, dropoffZone: 'Victoria Island (VI)', weightKg: 1.5, isExpress: true } });
    assert.equal(q.status, 201);
    const quote = q.body.data;
    assert.ok(quote.pricing.totalFareNgn > 0);
    const body = deliveryBody({ isExpress: true, quoteId: quote.quoteId });
    // another user's quote id is not usable
    assert.equal((await h.call('POST', '/api/deliveries', { token: other.token, body })).status, 404);
    // quote is for a different trip/weight -> refused
    assert.equal((await h.call('POST', '/api/deliveries', { token: c.token, body: deliveryBody({ isExpress: true, weightKg: 9, quoteId: quote.quoteId }) })).status, 409);
    assert.equal((await h.call('POST', '/api/deliveries', { token: c.token, body: deliveryBody({ isExpress: false, quoteId: quote.quoteId }) })).status, 409);
    // locked price is charged even if the tariff changes between quote and order
    await h.prisma.deliveryQuote.update({ where: { id: quote.quoteId }, data: { pricing: { ...quote.pricing, totalFareNgn: 1234, riderPayoutNgn: 1000, platformFeeNgn: 234 }, totalFareNgn: 1234 } });
    const ok = await h.call('POST', '/api/deliveries', { token: c.token, body });
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    assert.equal(ok.body.data.pricing.totalFareNgn, 1234);
    // single use
    const again = await h.call('POST', '/api/deliveries', { token: c.token, body });
    assert.equal(again.status, 409);
    assert.equal(again.body.error, 'QUOTE_ALREADY_USED');
    // expiry
    const q2 = (await h.call('POST', '/api/quotes', { token: c.token, body: { pickupLat: 6.4474, pickupLng: 3.4842, pickupZone: 'Lekki Phase 1', dropoffLat: 6.4281, dropoffLng: 3.4219, dropoffZone: 'Victoria Island (VI)', weightKg: 1.5 } })).body.data;
    await h.prisma.deliveryQuote.update({ where: { id: q2.quoteId }, data: { expiresAt: new Date(Date.now() - 1000) } });
    const exp = await h.call('POST', '/api/deliveries', { token: c.token, body: deliveryBody({ quoteId: q2.quoteId }) });
    assert.equal(exp.status, 410);
    assert.equal((await h.call('POST', '/api/quotes', { body: {} })).status, 401);
    assert.equal((await h.call('POST', '/api/quotes', { token: await kit.riderToken(await riderIdOf(R.tunde)), body: { pickupLat: 1, pickupLng: 1, dropoffLat: 2, dropoffLng: 2 } })).status, 403);
  });

  it('full lifecycle keeps a status-history record for every step with its actor', async () => {
    const c = await h.login('customer@swiftsend.test');
    await kit.onlyRiders([R.babatunde]);
    const d = (await kit.create(c.token)).body.data;
    const rt = await kit.riderToken(d.riderId);
    await kit.toInTransit(rt, d.id);
    assert.equal((await kit.status(rt, d.id, 'ARRIVED_AT_DESTINATION')).status, 200);
    const otp = (await kit.get(c.token, d.id)).deliveryOtp;
    assert.equal((await h.call('POST', `/api/deliveries/${d.id}/verify-otp`, { token: rt, body: { otp } })).status, 200);
    const hist = await h.prisma.deliveryMilestone.findMany({ where: { deliveryId: d.id }, orderBy: { recordedAt: 'asc' } });
    assert.deepEqual(hist.map((m) => m.status), ['DRAFT', 'QUOTED', 'CONFIRMED', 'PAYMENT_PENDING', 'PAID', 'SEARCHING_FOR_RIDER', 'RIDER_ASSIGNED', 'RIDER_ACCEPTED', 'ARRIVED_AT_PICKUP', 'PICKED_UP', 'IN_TRANSIT', 'ARRIVED_AT_DESTINATION', 'DELIVERED']);
    assert.ok(hist.slice(1).every((m) => m.fromStatus), 'every step records where it came from');
    assert.equal(hist.find((m) => m.status === 'PICKED_UP')!.actorRole, 'RIDER');
    assert.equal(hist.find((m) => m.status === 'QUOTED')!.actorRole, 'CUSTOMER');
    assert.ok(hist.find((m) => m.status === 'PICKED_UP')!.recordedByUserId);
    const outbox = await h.prisma.outboxEvent.findMany({ where: { deliveryId: d.id } });
    assert.ok(outbox.length >= 12, 'durable outbox event per change');
  });

  it('failure before pickup refunds in full and frees the rider', async () => {
    const c = await kit.signup('CUSTOMER');
    await kit.topup(c.token, 10_000);
    await kit.onlyRiders([R.babatunde]);
    const d = (await kit.create(c.token)).body.data;
    const rt = await kit.riderToken(d.riderId);
    await h.call('POST', `/api/deliveries/${d.id}/accept`, { token: rt, body: {} });
    await kit.status(rt, d.id, 'ARRIVED_AT_PICKUP');
    assert.equal((await kit.status(c.token, d.id, 'FAILED', 'nope')).status, 403, 'owners cannot declare failure');
    assert.equal((await kit.status(rt, d.id, 'FAILED')).status, 400, 'a reason is required');
    const f = await kit.status(rt, d.id, 'FAILED', 'sender not at pickup point');
    assert.equal(f.status, 200, JSON.stringify(f.body));
    const row = await h.prisma.delivery.findUniqueOrThrow({ where: { id: d.id } });
    assert.equal(row.status, 'FAILED');
    assert.equal(row.failureReason, 'sender not at pickup point');
    assert.equal(row.paymentStatus, 'REFUNDED_TO_MERCHANT');
    const w = await kit.wallet(c.token);
    assert.equal(w.balanceNgn, 10_000);
    assert.equal(w.escrowLockedNgn, 0);
    assert.equal((await h.prisma.rider.findUniqueOrThrow({ where: { id: d.riderId } })).status, 'AVAILABLE_ONLINE');
    assert.equal(await live(d.id), null);
  });

  it('failure after pickup holds the funds and runs the return workflow: only RETURNED pays the rider', async () => {
    const c = await kit.signup('CUSTOMER');
    await kit.topup(c.token, 10_000);
    await kit.onlyRiders([R.babatunde]);
    const d = (await kit.create(c.token)).body.data;
    const rt = await kit.riderToken(d.riderId);
    await kit.toInTransit(rt, d.id);
    assert.equal((await kit.status(rt, d.id, 'ARRIVED_AT_DESTINATION')).status, 200);
    assert.equal((await kit.status(rt, d.id, 'RETURN_REQUIRED')).status, 400, 'reason required');
    // recipient refuses the parcel: rider reports it and starts the return
    assert.equal((await kit.status(rt, d.id, 'RETURN_REQUIRED', 'recipient refused the parcel')).status, 200);
    let row = await h.prisma.delivery.findUniqueOrThrow({ where: { id: d.id } });
    assert.equal(row.paymentStatus, 'HELD_IN_ESCROW', 'money stays held while the parcel is out');
    assert.equal((await h.prisma.rider.findUniqueOrThrow({ where: { id: d.riderId } })).status, 'ON_DELIVERY', 'rider still has the parcel');
    assert.notEqual(await live(d.id), null);
    assert.equal((await kit.status(c.token, d.id, 'CANCELLED')).status, 409, 'cannot cancel once the parcel is out');
    assert.equal((await kit.status(c.token, d.id, 'RETURNED')).status, 403);
    assert.equal((await h.call('POST', `/api/deliveries/${d.id}/verify-otp`, { token: rt, body: { otp: '0000' } })).status, 409);
    const wBefore = (await h.prisma.wallet.findFirst({ where: { user: { rider: { id: d.riderId } } } }))!.balanceNgn.toNumber();
    assert.equal((await kit.status(rt, d.id, 'RETURNED', 'handed back to sender')).status, 200);
    row = await h.prisma.delivery.findUniqueOrThrow({ where: { id: d.id } });
    assert.equal(row.status, 'RETURNED');
    assert.equal(row.paymentStatus, 'RELEASED_TO_RIDER');
    assert.ok(row.returnedAt);
    const wAfter = (await h.prisma.wallet.findFirst({ where: { user: { rider: { id: d.riderId } } } }))!.balanceNgn.toNumber();
    assert.equal(wAfter - wBefore, d.pricing.riderPayoutNgn);
    assert.equal((await kit.wallet(c.token)).escrowLockedNgn, 0);
    assert.equal((await h.prisma.rider.findUniqueOrThrow({ where: { id: d.riderId } })).status, 'AVAILABLE_ONLINE');
    assert.equal(await live(d.id), null);
    assert.equal((await kit.status(c.token, d.id, 'CANCELLED')).status, 409, 'RETURNED is final apart from disputes');
  });

  it('failed delivery in transit is routed into the return flow by an operator', async () => {
    const c = await kit.signup('CUSTOMER');
    await kit.topup(c.token, 10_000);
    await kit.onlyRiders([R.tunde]);
    const d = (await kit.create(c.token)).body.data;
    const rt = await kit.riderToken(d.riderId);
    await kit.toInTransit(rt, d.id);
    assert.equal((await kit.status(rt, d.id, 'FAILED', 'recipient unreachable after 3 calls')).status, 200);
    assert.equal((await h.prisma.delivery.findUniqueOrThrow({ where: { id: d.id } })).paymentStatus, 'HELD_IN_ESCROW');
    const ops = await h.login('dispatch@swiftsend.test');
    assert.equal((await kit.status(ops.token, d.id, 'RETURN_REQUIRED', 'return to sender')).status, 200);
    assert.equal((await kit.status(rt, d.id, 'RETURNED', 'returned')).status, 200);
    assert.equal((await h.prisma.delivery.findUniqueOrThrow({ where: { id: d.id } })).paymentStatus, 'RELEASED_TO_RIDER');
  });

  it('deliveries that find no rider fail after the search timeout and are refunded', async () => {
    const c = await kit.signup('CUSTOMER');
    await kit.topup(c.token, 10_000);
    await kit.onlyRiders([]);
    const d = (await kit.create(c.token)).body.data;
    assert.equal(d.canonicalStatus, 'SEARCHING_FOR_RIDER');
    await h.prisma.delivery.update({ where: { id: d.id }, data: { searchStartedAt: new Date(Date.now() - 2 * 3_600_000) } });
    const { failSearchTimeouts } = await import('../modules/deliveries/delivery.service');
    assert.ok((await failSearchTimeouts()) >= 1);
    const row = await h.prisma.delivery.findUniqueOrThrow({ where: { id: d.id } });
    assert.equal(row.status, 'FAILED');
    assert.equal(row.failureReason, 'no rider available');
    assert.equal((await kit.wallet(c.token)).balanceNgn, 10_000);
  });

  it('maintenance runs every task and is safe to repeat', async () => {
    const { runMaintenanceOnce } = await import('../workers/maintenance');
    const a = await runMaintenanceOnce();
    const b = await runMaintenanceOnce();
    for (const k of ['expiredOffers', 'unreachableRiders', 'searchingRetried', 'unpaidExpired', 'searchTimeouts', 'refundsProcessed']) {
      assert.equal(typeof a[k], 'number', `${k}: ${a[k]}`);
      assert.equal(typeof b[k], 'number');
    }
  });
});

describe('Proof of delivery, ratings and receipts', () => {
  async function activeJob(ownerToken: string) {
    await kit.onlyRiders([R.babatunde, R.tunde]);
    const d = (await kit.create(ownerToken)).body.data;
    const rt = await kit.riderToken(d.riderId);
    assert.equal((await h.call('POST', `/api/deliveries/${d.id}/accept`, { token: rt, body: {} })).status, 200);
    return { d, rt };
  }

  it('the assigned rider uploads proof; content is sniffed, size-limited and access-controlled', async () => {
    const c = await h.login('customer@swiftsend.test');
    const stranger = await h.login('customer2@swiftsend.test');
    const { d, rt } = await activeJob(c.token);
    const otherRider = (await h.prisma.rider.findFirstOrThrow({ where: { id: { not: d.riderId }, user: { email: { in: ALL } } } })).id;
    const up = await h.call('POST', `/api/deliveries/${d.id}/proof`, { token: rt, body: { type: 'PICKUP_PHOTO', dataUrl: TINY_PNG, lat: 6.45, lng: 3.48 } });
    assert.equal(up.status, 201, JSON.stringify(up.body));
    // not the rider / not allowed roles
    assert.equal((await h.call('POST', `/api/deliveries/${d.id}/proof`, { token: await kit.riderToken(otherRider), body: { type: 'DELIVERY_PHOTO', dataUrl: TINY_PNG } })).status, 404);
    assert.equal((await h.call('POST', `/api/deliveries/${d.id}/proof`, { token: c.token, body: { type: 'DELIVERY_PHOTO', dataUrl: TINY_PNG } })).status, 403);
    // declared image type but not an image
    const fake = 'data:image/jpeg;base64,' + Buffer.from('<html><script>alert(1)</script></html>').toString('base64');
    const bad = await h.call('POST', `/api/deliveries/${d.id}/proof`, { token: rt, body: { type: 'DELIVERY_PHOTO', dataUrl: fake } });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.error, 'INVALID_IMAGE');
    assert.equal((await h.call('POST', `/api/deliveries/${d.id}/proof`, { token: rt, body: { type: 'DELIVERY_PHOTO', dataUrl: 'data:text/html;base64,PGI+' } })).status, 400);
    const big = 'data:image/png;base64,' + Buffer.concat([Buffer.from(TINY_PNG.split(',')[1], 'base64'), Buffer.alloc(2.5 * 1024 * 1024)]).toString('base64');
    assert.equal((await h.call('POST', `/api/deliveries/${d.id}/proof`, { token: rt, body: { type: 'DELIVERY_PHOTO', dataUrl: big } })).status, 413);
    // owner can see and download; strangers cannot
    const list = (await h.call('GET', `/api/deliveries/${d.id}/proofs`, { token: c.token })).body.data;
    assert.equal(list.length, 1);
    const file = await fetch(`${h.baseUrl}/api/deliveries/${d.id}/proofs/${list[0].id}/file`, { headers: { Authorization: `Bearer ${c.token}` } });
    assert.equal(file.status, 200);
    assert.equal(file.headers.get('content-type'), 'image/png');
    assert.equal(file.headers.get('x-content-type-options'), 'nosniff');
    assert.equal((await file.arrayBuffer()).byteLength, Buffer.from(TINY_PNG.split(',')[1], 'base64').length);
    assert.equal((await h.call('GET', `/api/deliveries/${d.id}/proofs`, { token: stranger.token })).status, 404);
    assert.equal((await h.call('GET', `/api/deliveries/${d.id}/proofs/${list[0].id}/file`, { token: stranger.token })).status, 404);
    assert.equal((await h.call('GET', `/api/deliveries/${d.id}/proofs/${list[0].id}/file`)).status, 401);
    // storage keys are server-generated: nothing in the response reveals or accepts a path
    const row = await h.prisma.proofOfDelivery.findFirstOrThrow({ where: { deliveryId: d.id } });
    assert.match(row.storageKey, /^proofs\/[0-9a-f-]+\/[0-9a-f-]+\.png$/);
    // after the job ends, no more uploads
    await kit.status(c.token, d.id, 'CANCELLED');
    assert.equal((await h.call('POST', `/api/deliveries/${d.id}/proof`, { token: rt, body: { type: 'DELIVERY_PHOTO', dataUrl: TINY_PNG } })).status === 409, true, 'no uploads after the job ended');
  });

  it('after delivery the owner can rate once; rating updates the rider; others cannot rate', async () => {
    const c = await kit.signup('CUSTOMER');
    const other = await kit.signup('CUSTOMER');
    await kit.topup(c.token, 10_000);
    const { d, rt } = await activeJob(c.token);
    assert.equal((await h.call('POST', `/api/deliveries/${d.id}/rating`, { token: c.token, body: { rating: 5 } })).status, 409, 'not delivered yet');
    await kit.status(rt, d.id, 'ARRIVED_AT_PICKUP'); await kit.status(rt, d.id, 'PICKED_UP'); await kit.status(rt, d.id, 'IN_TRANSIT');
    const otp = (await kit.get(c.token, d.id)).deliveryOtp;
    await h.call('POST', `/api/deliveries/${d.id}/verify-otp`, { token: rt, body: { otp } });
    assert.equal((await h.call('POST', `/api/deliveries/${d.id}/rating`, { token: other.token, body: { rating: 1 } })).status, 404);
    assert.equal((await h.call('POST', `/api/deliveries/${d.id}/rating`, { token: rt, body: { rating: 5 } })).status, 403);
    assert.equal((await h.call('POST', `/api/deliveries/${d.id}/rating`, { token: c.token, body: { rating: 6 } })).status, 400);
    const ok = await h.call('POST', `/api/deliveries/${d.id}/rating`, { token: c.token, body: { rating: 4, comment: 'Careful and quick', tags: ['Punctual'] } });
    assert.equal(ok.status, 201);
    const twice = await h.call('POST', `/api/deliveries/${d.id}/rating`, { token: c.token, body: { rating: 1 } });
    assert.equal(twice.status, 409);
    assert.equal(twice.body.error, 'ALREADY_RATED');
    const got = (await h.call('GET', `/api/deliveries/${d.id}/rating`, { token: c.token })).body.data;
    assert.equal(got.rating, 4);
    const rider = await h.prisma.rider.findUniqueOrThrow({ where: { id: d.riderId } });
    assert.equal(rider.rating, 4, 'rider rating is the average of their reviews');
  });

  it('receipts show the fare, payment reference and refund state to the payer only', async () => {
    const c = await kit.signup('CUSTOMER');
    const other = await kit.signup('CUSTOMER');
    await kit.topup(c.token, 10_000);
    await kit.onlyRiders([R.tunde]);
    const d = (await kit.create(c.token)).body.data;
    const r = await h.call('GET', `/api/deliveries/${d.id}/receipt`, { token: c.token });
    assert.equal(r.status, 200);
    assert.equal(r.body.data.charges.totalNgn, d.pricing.totalFareNgn);
    assert.equal(r.body.data.payment.method, 'WALLET_NGN');
    assert.match(r.body.data.payment.reference, /^HOLD-/);
    assert.equal(r.body.data.billedTo.type, 'CUSTOMER');
    assert.equal((await h.call('GET', `/api/deliveries/${d.id}/receipt`, { token: other.token })).status, 404);
    assert.equal((await h.call('GET', `/api/deliveries/${d.id}/receipt`, { token: await kit.riderToken(d.riderId) })).status, 403);
    assert.equal((await h.call('GET', `/api/deliveries/${d.id}/receipt`)).status, 401);
  });

  it('history supports status filtering, search and pagination, scoped to the caller', async () => {
    const c = await kit.signup('CUSTOMER');
    await kit.topup(c.token, 50_000);
    await kit.onlyRiders([R.babatunde, R.tunde, R.emeka, R.chinedu]);
    const made: any[] = [];
    for (let i = 0; i < 5; i++) made.push((await kit.create(c.token, { description: `order number ${i}`, dropoffReceiverName: i === 3 ? 'Zainab Special' : 'Plain Receiver' })).body.data);
    await kit.status(c.token, made[0].id, 'CANCELLED');
    const list = (q: string) => h.call('GET', `/api/deliveries?${q}`, { token: c.token });
    assert.equal((await list('')).body.data.length, 5);
    assert.equal((await list('status=CANCELLED')).body.data.length, 1);
    assert.equal((await list('status=CANCELLED,RIDER_ASSIGNED')).body.data.length, 4);
    assert.equal((await list('status=PENDING_ASSIGNMENT')).body.data.length, 1, 'legacy UI status names filter correctly');
    assert.equal((await list('q=zainab')).body.data.length, 1);
    assert.equal((await list(`q=${made[2].trackingNumber}`)).body.data[0].id, made[2].id);
    assert.equal((await list('from=2999-01-01')).body.data.length, 0);
    const p1 = (await list('limit=2')).body;
    assert.equal(p1.data.length, 2);
    assert.ok(p1.nextCursor);
    const p2 = (await list(`limit=2&cursor=${p1.nextCursor}`)).body;
    assert.equal(p2.data.length, 2);
    assert.ok(!p1.data.some((x: any) => p2.data.some((y: any) => y.id === x.id)), 'pages do not overlap');
    const p3 = (await list(`limit=2&cursor=${p2.nextCursor}`)).body;
    assert.equal(p3.data.length, 1);
    assert.equal(p3.nextCursor, null);
    assert.equal((await h.call('GET', '/api/deliveries?limit=1000', { token: c.token })).status, 400);
    const other = await kit.signup('CUSTOMER');
    assert.equal((await h.call('GET', `/api/deliveries?q=order`, { token: other.token })).body.data.length, 0, 'search never crosses owners');
  });
});
