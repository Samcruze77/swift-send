// Customer "receive package" support: phone verification (SMS code), packages addressed to a verified phone number
// ("Incoming"), and the rider's live trail in tracking. Real PostgreSQL, real HTTP; through the same shared ApiClient the app uses.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness, Harness } from './harness';
import { makeKit } from './kit';
import { ApiClient, ApiError } from '../../../packages/shared/src/client';
import type { Tokens } from '../../../packages/shared/src/types';

let h: Harness;
let kit: ReturnType<typeof makeKit>;
let resetLimits: () => void;
let resetLocationThrottle: (includeHistory?: boolean) => void;
let nationalPhone: (p: string | null | undefined) => string;

const R = { babatunde: 'babatunde.lawal@swiftsend.test', tunde: 'tunde.adeyemi@swiftsend.test' };
// customer2 (seeded, phone +2348099900011, already verified) is the receiver in these tests
const RECEIVER_PHONE_LOCAL = '0809 990 0011';

before(async () => {
  process.env.QUIET_COMMS = '1';
  h = await startHarness();
  const auth = await import('../auth/auth.middleware');
  resetLimits = auth.resetRateLimits;
  kit = makeKit(h, resetLimits);
  ({ resetLocationThrottle } = await import('../realtime/locationService'));
  ({ nationalPhone } = await import('../modules/deliveries/delivery.service'));
});
after(async () => { await h.stop(); });

const clientFor = (tokens: Tokens) => { let t: Tokens | null = tokens; return new ApiClient({ baseUrl: h.baseUrl, tokens: { get: async () => t, set: async (x) => { t = x; }, clear: async () => { t = null; } } }); };
const asClient = async (email: string) => { const l = await h.login(email); return clientFor({ accessToken: l.token, refreshToken: l.refreshToken }); };
async function newCustomer(phoneNumber: string) {
  const s = await kit.signup('CUSTOMER', { phoneNumber });
  const row = await h.prisma.user.findFirstOrThrow({ where: { email: s.email } });
  return { ...s, api: clientFor({ accessToken: s.token, refreshToken: '' }), id: row.id };
}
const codeOf = (r: { verificationPreview?: { otpCode: string } }) => r.verificationPreview!.otpCode;
const wrongCode = (c: string) => String((Number(c) + 1) % 1_000_000).padStart(6, '0');

/** A paid delivery from the seeded customer to RECEIVER_PHONE_LOCAL, assigned to a rider. */
async function sendToReceiver() {
  const sender = await h.login('customer@swiftsend.test');
  await kit.onlyRiders([R.babatunde, R.tunde]);
  await kit.topup(sender.token, 30_000);
  const created = await kit.create(sender.token, { dropoffReceiverName: 'Tobi Alade', dropoffReceiverPhone: RECEIVER_PHONE_LOCAL });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const d = created.body.data;
  return { sender, d, rt: await kit.riderToken(d.riderId) };
}

// ---------------------------------------------------------------------------------------------
describe('phone number normalisation (Nigerian formats)', () => {
  it('maps every common way of writing a number to the same national number', () => {
    for (const v of ['+2348099900011', '2348099900011', '08099900011', '0809 990 0011', '+234 (809) 990-0011', '8099900011']) assert.equal(nationalPhone(v), '8099900011', v);
    for (const v of ['', null, undefined, '123', 'abc']) assert.equal(nationalPhone(v as any), '', String(v));
  });
});

describe('phone verification by SMS code', () => {
  it('sends a code, rejects a wrong one, accepts the right one, and the account becomes verified', async () => {
    const u = await newCustomer('08031110001');
    assert.equal((await u.api.me()).isPhoneVerified, false);
    resetLimits();
    const sent = await u.api.sendPhoneCode();
    assert.match(sent.message, /Code sent to/);
    assert.equal(sent.message.includes('08031110001'), false, 'the number is masked in the response');
    const code = codeOf(sent);
    await assert.rejects(u.api.verifyPhone(wrongCode(code)), (e: unknown) => e instanceof ApiError && e.status === 400 && e.code === 'INVALID_CODE');
    await assert.rejects(u.api.verifyPhone('12ab'), (e: unknown) => e instanceof ApiError && e.status === 400);
    assert.equal((await u.api.verifyPhone(code)).message, 'Phone number verified.');
    assert.equal((await u.api.me()).isPhoneVerified, true);
    const stored = await h.prisma.phoneVerificationCode.findFirstOrThrow({ where: { userId: u.id } });
    assert.notEqual(stored.codeHash, code, 'only a hash of the code is stored');
    assert.ok(stored.usedAt);
    assert.equal((await u.api.sendPhoneCode()).alreadyVerified, true);
  });

  it('locks a code after 5 wrong attempts (even the right code then fails)', async () => {
    const u = await newCustomer('08031110002');
    resetLimits();
    const code = codeOf(await u.api.sendPhoneCode());
    for (let i = 0; i < 5; i++) { resetLimits(); await assert.rejects(u.api.verifyPhone(wrongCode(code)), (e: unknown) => e instanceof ApiError && e.status === 400); }
    resetLimits();
    await assert.rejects(u.api.verifyPhone(code), (e: unknown) => e instanceof ApiError && e.status === 400);
    assert.equal((await u.api.me()).isPhoneVerified, false);
  });

  it('a code only counts for the number it was sent to', async () => {
    const u = await newCustomer('08031110003');
    resetLimits();
    const code = codeOf(await u.api.sendPhoneCode());
    await h.prisma.user.update({ where: { id: u.id }, data: { phoneNumber: '08031110099' } });
    resetLimits();
    await assert.rejects(u.api.verifyPhone(code), (e: unknown) => e instanceof ApiError && e.status === 400);
    assert.equal((await u.api.me()).isPhoneVerified, false);
  });

  it('requires a signed-in account', async () => {
    assert.equal((await h.call('POST', '/api/auth/phone/send-code', { body: {} })).status, 401);
    assert.equal((await h.call('POST', '/api/auth/phone/verify', { body: { code: '123456' } })).status, 401);
  });
});

describe('incoming packages (addressed to my verified phone number)', () => {
  it('an unverified customer is told to verify first; riders, businesses and anonymous callers cannot use it', async () => {
    const u = await newCustomer('08031110004');
    await assert.rejects(u.api.incoming(), (e: unknown) => e instanceof ApiError && e.status === 403 && e.code === 'PHONE_NOT_VERIFIED');
    assert.equal((await h.call('GET', '/api/deliveries/incoming')).status, 401);
    for (const email of [R.tunde, 'merchant@swiftsend.test']) assert.equal((await h.call('GET', '/api/deliveries/incoming', { token: (await h.login(email)).token })).status, 403, email);
  });

  it('a package sent to my number (written in another format) shows up for me only, with the sender name and no code before pickup', async () => {
    const { sender, d } = await sendToReceiver();
    const receiver = await asClient('customer2@swiftsend.test');
    const mine = await receiver.incoming();
    const item = mine.find((x) => x.id === d.id);
    assert.ok(item, 'the receiver sees the package');
    assert.equal(item!.from, 'Chioma Obi', 'the sender is shown by the pickup contact name they booked with');
    assert.equal(item!.deliveryOtp, null, 'no handover code before pickup');
    assert.equal(item!.receiverName, 'Tobi Alade');
    assert.equal(JSON.stringify(item).includes('payment'), false);
    // the sender does not see their own sends as "incoming", and an unrelated verified customer sees nothing of it
    const senderApi = clientFor({ accessToken: sender.token, refreshToken: sender.refreshToken });
    assert.equal((await senderApi.incoming()).some((x) => x.id === d.id), false);
    const other = await newCustomer('08031110005');
    await h.prisma.user.update({ where: { id: other.id }, data: { isPhoneVerified: true } });
    assert.equal((await other.api.incoming()).some((x) => x.id === d.id), false);
    await assert.rejects(other.api.incomingDelivery(d.id), (e: unknown) => e instanceof ApiError && e.status === 404, 'another customer gets a plain 404');
  });

  it('after pickup the receiver gets the handover code and live tracking with the rider and the trail', async () => {
    const { sender, d, rt } = await sendToReceiver();
    await kit.toInTransit(rt, d.id);
    resetLocationThrottle(true); // history is sampled every 5 s; clear that window so each test ping is recorded
    for (const [lat, lng] of [[6.445, 3.47], [6.44, 3.455], [6.435, 3.44]]) {
      const r = await h.call('POST', '/api/rider/location', { token: rt, body: { lat, lng, speedKmh: 25, heading: 270 } });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      resetLocationThrottle(true); // history is sampled every 5 s; clear that window so each test ping is recorded
    }
    const receiver = await asClient('customer2@swiftsend.test');
    const det = await receiver.incomingDelivery(d.id);
    const senderView = (await h.call('GET', `/api/deliveries/${d.id}`, { token: sender.token })).body.data;
    assert.equal(det.deliveryOtp, senderView.deliveryOtp, 'the receiver sees the same handover code as the sender');
    assert.match(det.deliveryOtp!, /^\d{4,6}$/);
    assert.equal(det.tracking.live, true);
    assert.ok(det.tracking.rider && det.tracking.rider.name && det.tracking.rider.plate);
    assert.ok(det.tracking.location, 'current rider position');
    assert.ok((det.tracking.path ?? []).length >= 3, `trail has the pings (got ${(det.tracking.path ?? []).length})`);
    const p = det.tracking.path!;
    assert.deepEqual([p[p.length - 1].lat, p[p.length - 1].lng], [6.435, 3.44], 'trail is oldest-first, newest last');
    assert.ok(det.tracking.history.length >= 3, 'status timeline');
    // the sender's tracking carries the same trail
    const senderTracking = (await h.call('GET', `/api/deliveries/${d.id}/tracking`, { token: sender.token })).body.data;
    assert.ok(senderTracking.path.length >= 3);
    // once delivered, the code disappears and the trail is no longer served
    const dd = await h.prisma.delivery.findUniqueOrThrow({ where: { id: d.id } });
    const { deriveOtp } = await import('../modules/deliveries/otp');
    assert.equal((await kit.status(rt, d.id, 'ARRIVED_AT_DESTINATION')).status, 200);
    assert.equal((await h.call('POST', `/api/deliveries/${d.id}/verify-otp`, { token: rt, body: { otp: deriveOtp(dd.id, dd.otpVersion) } })).status, 200);
    const after = await receiver.incomingDelivery(d.id);
    assert.equal(after.status, 'DELIVERED');
    assert.equal(after.deliveryOtp, null);
    assert.deepEqual(after.tracking.path, []);
  });
});
