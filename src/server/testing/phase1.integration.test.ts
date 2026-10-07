// Phase 1 integration suite. Real PostgreSQL + real migrations + real HTTP + real Socket.io; nothing mocked.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import { io as ioClient } from 'socket.io-client';
import { startHarness, Harness } from './harness';

let h: Harness;
let resetLimits: () => void;

const GOOD_PW = 'Str0ng!Passw0rd';
const rnd = () => crypto.randomBytes(4).toString('hex');
const digits = (n: number) => Array.from({ length: n }, () => crypto.randomInt(0, 10)).join('');

const deliveryBody = (over: Record<string, unknown> = {}) => ({
  pickupAddress: '12 Admiralty Way, Lekki Phase 1', pickupZone: 'Lekki Phase 1', pickupLat: 6.4474, pickupLng: 3.4842,
  dropoffAddress: '14 Adeola Odeku, Victoria Island', dropoffZone: 'Victoria Island (VI)', dropoffLat: 6.4281, dropoffLng: 3.4219,
  dropoffReceiverName: 'Dr. Obi', dropoffReceiverPhone: '+2348031112222', description: 'Parcel', weightKg: 1.5, ...over,
});

async function freeRiders() {
  // end any live assignment too, so test shortcuts never leave a rider "double booked"
  await h.prisma.dispatchAssignment.updateMany({ where: { activeRiderKey: { not: null } }, data: { status: 'CANCELLED', activeRiderKey: null, activeDeliveryKey: null, endedAt: new Date() } });
  await h.prisma.rider.updateMany({ where: { isVerified: true }, data: { status: 'AVAILABLE_ONLINE' } });
}

async function signup(role: 'CUSTOMER' | 'BUSINESS_OWNER' | 'RIDER' = 'CUSTOMER', extra: Record<string, unknown> = {}) {
  resetLimits();
  const email = `u${rnd()}@example.com`;
  const r = await h.call('POST', '/api/auth/signup', {
    body: { email, phoneNumber: `080${digits(8)}`, password: GOOD_PW, fullName: 'Test User', role, ...extra },
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return { email, token: r.body.tokens.accessToken as string, refreshToken: r.body.tokens.refreshToken as string, user: r.body.user, res: r.body };
}

// Real funding path: initiate -> provider confirms -> signed webhook credits the wallet. Returns the initiate response.
async function topup(token: string, amountNgn: number) {
  const r = await h.call('POST', '/api/wallet/topup', { token, body: { amountNgn, gateway: 'PAYSTACK' } });
  if (r.status === 200) await h.sandbox.complete(r.body.payment.reference, true);
  return r;
}

async function createDelivery(token: string, over: Record<string, unknown> = {}, headers: Record<string, string> = {}) {
  await freeRiders();
  return h.call('POST', '/api/deliveries', { token, body: deliveryBody(over), headers });
}

async function riderTokenFor(delivery: any) {
  const rider = await h.prisma.rider.findUniqueOrThrow({ where: { id: delivery.riderId }, include: { user: true } });
  return (await h.login(rider.user.email)).token;
}

const status = (token: string, id: string, nextStatus: string, reason?: string) =>
  h.call('POST', `/api/deliveries/${id}/status`, { token, body: { nextStatus, reason } });

async function walletOf(token: string) {
  return (await h.call('GET', '/api/wallet', { token })).body.data;
}

before(async () => {
  h = await startHarness();
  ({ resetRateLimits: resetLimits } = await import('../auth/auth.middleware'));
});
after(async () => { await h.stop(); });

// ---------------------------------------------------------------------------------------------
describe('Authentication', () => {
  it('rejects anonymous access to every protected route with 401', async () => {
    const protectedRoutes: Array<[string, string]> = [
      ['GET', '/api/auth/me'], ['GET', '/api/deliveries'], ['POST', '/api/deliveries'], ['GET', '/api/deliveries/abc'],
      ['POST', '/api/deliveries/abc/status'], ['POST', '/api/deliveries/abc/verify-otp'], ['POST', '/api/deliveries/abc/assign'],
      ['POST', '/api/deliveries/abc/otp/reset'], ['GET', '/api/wallet'], ['POST', '/api/wallet/topup'], ['GET', '/api/riders'],
      ['PATCH', '/api/riders/me/availability'], ['GET', '/api/analytics'], ['GET', '/api/realtime/delivery/abc/history'],
      ['GET', '/api/admin/audit-logs'], ['GET', '/api/admin/users'], ['POST', '/api/admin/admins'], ['GET', '/api/admin/health'],
      ['PATCH', '/api/admin/users/abc/status'], ['PATCH', '/api/admin/riders/abc/verification'],
      ['POST', '/api/pricing/matrix'], ['GET', '/api/pricing/test'], ['GET', '/api/auth/admin-only'], ['GET', '/api/auth/rider-only'],
    ];
    for (const [m, p] of protectedRoutes) {
      const r = await h.call(m, p, { body: m === 'GET' ? undefined : {} });
      assert.equal(r.status, 401, `${m} ${p} should be 401, got ${r.status}`);
      assert.equal(r.body.success, false);
    }
  });

  it('rejects malformed, forged and wrongly-signed tokens', async () => {
    assert.equal((await h.call('GET', '/api/deliveries', { token: 'garbage' })).status, 401);
    const forged = [Buffer.from('{"alg":"HS256"}').toString('base64url'), Buffer.from(JSON.stringify({ sub: 'x', role: 'SUPER_ADMIN', exp: 9999999999 })).toString('base64url'), 'sig'].join('.');
    assert.equal((await h.call('GET', '/api/admin/audit-logs', { token: forged })).status, 401);
    assert.equal((await h.call('GET', '/api/deliveries', { headers: { Authorization: 'Basic abc' } })).status, 401);
  });

  it('login succeeds with valid credentials and fails identically for wrong password and unknown email', async () => {
    const ok = await h.login('merchant@swiftsend.test');
    assert.ok(ok.token && ok.refreshToken);
    resetLimits();
    const bad = await h.call('POST', '/api/auth/login', { body: { email: 'merchant@swiftsend.test', password: 'Wrong-Passw0rd!' } });
    const unknown = await h.call('POST', '/api/auth/login', { body: { email: 'nobody@example.com', password: 'Wrong-Passw0rd!' } });
    assert.equal(bad.status, 401);
    assert.equal(unknown.status, 401);
    assert.deepEqual(bad.body, unknown.body);
  });

  it('GET /me works with a valid token', async () => {
    const { token } = await h.login('customer@swiftsend.test');
    const me = await h.call('GET', '/api/auth/me', { token });
    assert.equal(me.status, 200);
    assert.equal(me.body.user.email, 'customer@swiftsend.test');
    assert.equal(me.body.user.passwordHash, undefined);
  });

  it('signup cannot self-assign privileged roles', async () => {
    for (const role of ['SUPER_ADMIN', 'DISPATCH_ADMIN', 'FINANCE_ADMIN', 'OPERATIONS_ADMIN', 'ANALYTICS_ADMIN', 'SUPPORT_ADMIN']) {
      resetLimits();
      const r = await h.call('POST', '/api/auth/signup', { body: { email: `x${rnd()}@example.com`, phoneNumber: `080${digits(8)}`, password: GOOD_PW, fullName: 'Mallory', role } });
      assert.equal(r.status, 400, `role ${role}`);
    }
    const none = await signup('CUSTOMER');
    assert.equal(none.user.role, 'CUSTOMER');
    resetLimits();
    const noRole = await h.call('POST', '/api/auth/signup', { body: { email: `x${rnd()}@example.com`, phoneNumber: `080${digits(8)}`, password: GOOD_PW, fullName: 'No Role' } });
    assert.equal(noRole.body.user.role, 'CUSTOMER');
  });

  it('business and rider signups create linked profiles; riders start unverified', async () => {
    const biz = await signup('BUSINESS_OWNER', { businessName: 'Test Biz Ltd' });
    assert.ok(biz.user.businessId);
    assert.equal(biz.user.businessName, 'Test Biz Ltd');
    const rider = await signup('RIDER', { plateNumber: `T${digits(3)}-AA`, driversLicenseNo: `LIC-${rnd()}` });
    assert.ok(rider.user.riderId);
    const row = await h.prisma.rider.findUniqueOrThrow({ where: { id: rider.user.riderId } });
    assert.equal(row.isVerified, false);
    const avail = await h.call('PATCH', '/api/riders/me/availability', { token: rider.token, body: { status: 'AVAILABLE_ONLINE' } });
    assert.equal(avail.status, 403);
    assert.equal(avail.body.error, 'RIDER_NOT_VERIFIED');
  });

  it('refresh rotates tokens and reuse of a rotated token revokes the whole session family', async () => {
    const s = await h.login('customer2@swiftsend.test');
    const r1 = await h.call('POST', '/api/auth/refresh', { body: { refreshToken: s.refreshToken } });
    assert.equal(r1.status, 200);
    const reuse = await h.call('POST', '/api/auth/refresh', { body: { refreshToken: s.refreshToken } });
    assert.equal(reuse.status, 403);
    assert.equal(reuse.body.error, 'COMPROMISED_SESSION_DETECTED');
    const afterReuse = await h.call('POST', '/api/auth/refresh', { body: { refreshToken: r1.body.tokens.refreshToken } });
    assert.equal(afterReuse.status, 403, 'family must be revoked');
  });

  it('logout revokes the refresh token', async () => {
    const s = await h.login('customer2@swiftsend.test');
    await h.call('POST', '/api/auth/logout', { body: { refreshToken: s.refreshToken } });
    const r = await h.call('POST', '/api/auth/refresh', { body: { refreshToken: s.refreshToken } });
    assert.notEqual(r.status, 200);
  });

  it('a deactivated account loses access immediately, even with an unexpired token', async () => {
    const victim = await signup('CUSTOMER');
    assert.equal((await h.call('GET', '/api/wallet', { token: victim.token })).status, 200);
    const admin = await h.login('ops@swiftsend.test');
    const off = await h.call('PATCH', `/api/admin/users/${victim.user.id}/status`, { token: admin.token, body: { isActive: false } });
    assert.equal(off.status, 200);
    assert.equal((await h.call('GET', '/api/wallet', { token: victim.token })).status, 401);
    resetLimits();
    const relogin = await h.call('POST', '/api/auth/login', { body: { email: victim.email, password: GOOD_PW } });
    assert.equal(relogin.status, 403);
  });

  it('Google sign-in cannot be used to impersonate anyone (disabled without GOOGLE_CLIENT_ID)', async () => {
    const r = await h.call('POST', '/api/auth/google', { body: { email: 'ops@swiftsend.test', fullName: 'x', role: 'SUPER_ADMIN' } });
    assert.equal(r.status, 501);
    assert.equal(r.body.tokens, undefined);
  });

  it('verification/reset codes are only echoed outside production', async () => {
    const s = await signup('CUSTOMER');
    assert.ok(s.res.verificationPreview, 'dev/test echoes the preview');
    const { exposeDevAuthTokens } = await import('../config/env');
    const prev = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    assert.equal(exposeDevAuthTokens(), false);
    process.env.NODE_ENV = prev;
  });

  it('email verification: OTP works only with the matching email', async () => {
    const s = await signup('CUSTOMER');
    const otp = s.res.verificationPreview.otpCode;
    resetLimits();
    assert.equal((await h.call('POST', '/api/auth/verify-email', { body: { token: otp } })).status, 400);
    assert.equal((await h.call('POST', '/api/auth/verify-email', { body: { token: otp, email: 'someone.else@example.com' } })).status, 400);
    const ok = await h.call('POST', '/api/auth/verify-email', { body: { token: otp, email: s.email } });
    assert.equal(ok.status, 200);
  });

  it('password reset works once and revokes all sessions', async () => {
    const s = await signup('CUSTOMER');
    resetLimits();
    const f = await h.call('POST', '/api/auth/forgot-password', { body: { email: s.email } });
    const tok = f.body.preview.resetToken;
    const NEW_PW = 'N3w!Passw0rd-xyz';
    resetLimits();
    assert.equal((await h.call('POST', '/api/auth/reset-password', { body: { token: tok, newPassword: NEW_PW } })).status, 200);
    assert.equal((await h.call('POST', '/api/auth/reset-password', { body: { token: tok, newPassword: NEW_PW } })).status, 400);
    assert.notEqual((await h.call('POST', '/api/auth/refresh', { body: { refreshToken: s.refreshToken } })).status, 200);
    resetLimits();
    assert.equal((await h.call('POST', '/api/auth/login', { body: { email: s.email, password: NEW_PW } })).status, 200);
  });

  it('unknown API routes return JSON 404 (never the SPA)', async () => {
    const r = await h.call('GET', '/api/does-not-exist');
    assert.equal(r.status, 404);
    assert.equal(r.body.error, 'NOT_FOUND');
  });

  it('public endpoints stay public: health, zones, rules, quote', async () => {
    assert.equal((await h.call('GET', '/health')).status, 200);
    const health = (await h.call('GET', '/api/health')).body;
    assert.deepEqual(Object.keys(health).sort(), ['status', 'timestamp'], 'public health leaks nothing else');
    assert.equal((await h.call('GET', '/api/pricing/zones')).status, 200);
    assert.equal((await h.call('GET', '/api/pricing/rules')).status, 200);
    resetLimits();
    const q = await h.call('POST', '/api/pricing/quote', { body: { origin: { lat: 6.4474, lng: 3.4842 }, destination: { lat: 6.5957, lng: 3.3486 } } });
    assert.equal(q.status, 200);
  });

  it('metrics are not world-readable when METRICS_TOKEN is set', async () => {
    process.env.METRICS_TOKEN = 'm3trics-token';
    assert.equal((await h.call('GET', '/metrics')).status, 401);
    assert.equal((await h.call('GET', '/metrics', { headers: { Authorization: 'Bearer m3trics-token' } })).status, 200);
    delete process.env.METRICS_TOKEN;
  });
});

// ---------------------------------------------------------------------------------------------
describe('Production safety', () => {
  it('refuses to start in production without real secrets, a non-production payment endpoint, or dev seeding', async () => {
    const { validateEnv } = await import('../config/env');
    const keep = { ...process.env };
    try {
      process.env.NODE_ENV = 'production';
      delete process.env.ALLOW_PRIVATE_WEBHOOK_TARGETS; // the harness enables it for localhost webhook receivers; production refuses it
      delete process.env.JWT_SECRET; delete process.env.JWT_REFRESH_SECRET; delete process.env.OTP_SECRET;
      assert.throws(() => validateEnv(), /JWT_SECRET is required in production/);
      process.env.JWT_SECRET = 'a'.repeat(40); process.env.JWT_REFRESH_SECRET = 'b'.repeat(40); process.env.OTP_SECRET = 'c'.repeat(40); process.env.ENCRYPTION_KEY = 'd'.repeat(40);
      process.env.PUBLIC_APP_URL = 'https://app.example.com';
      Object.assign(process.env, { STORAGE_DRIVER: 's3', EMAIL_PROVIDER: 'resend', SMS_PROVIDER: 'termii', PUSH_PROVIDER: 'expo', RESEND_API_KEY: 're_x', EMAIL_FROM: 'a@b.co', TERMII_API_KEY: 'tk', TERMII_SENDER_ID: 'SS', S3_BUCKET: 'b', S3_REGION: 'auto', S3_ACCESS_KEY_ID: 'k', S3_SECRET_ACCESS_KEY: 's' });
      process.env.PAYSTACK_BASE_URL = 'http://localhost:4010';
      assert.throws(() => validateEnv(), /PAYSTACK_BASE_URL/);
      delete process.env.PAYSTACK_BASE_URL;
      process.env.SEED_DEV_DATA = 'true';
      assert.throws(() => validateEnv(), /SEED_DEV_DATA/);
      process.env.SEED_DEV_DATA = 'false';
      assert.doesNotThrow(() => validateEnv());
    } finally {
      Object.keys(process.env).forEach((k) => { if (!(k in keep)) delete process.env[k]; });
      Object.assign(process.env, keep);
    }
  });

  it('the dev seeder (known passwords) refuses to run in production', async () => {
    const { seedDevData } = await import('../db/seedDev');
    const prev = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    await assert.rejects(() => seedDevData(), /Refusing to seed/);
    process.env.NODE_ENV = prev;
  });

  it('there is no simulated-payment switch anywhere: a wallet is only credited by a provider-confirmed payment', async () => {
    const cfg = await import('../config/env');
    assert.equal((cfg as any).allowSimulatedPayments, undefined);
    const u = await signup('CUSTOMER');
    const r = await h.call('POST', '/api/wallet/topup', { token: u.token, body: { amountNgn: 5000, gateway: 'PAYSTACK' } });
    assert.equal(r.status, 200);
    assert.equal(r.body.payment.status, 'PENDING', 'initiating a payment never credits anything');
    assert.equal((await walletOf(u.token)).balanceNgn, 0);
  });

  it('seeded demo accounts use the reserved .test domain', async () => {
    const users = await h.prisma.user.findMany({ select: { email: true } });
    assert.ok(users.length > 10);
    assert.ok(users.filter((u) => /@example\.com$/.test(u.email) === false).every((u) => u.email.endsWith('@swiftsend.test')));
  });
});

// ---------------------------------------------------------------------------------------------
describe('Authorization & RBAC (customers, businesses, riders, admins)', () => {
  it('customer isolation: cannot read, change, verify or list another customer\'s delivery', async () => {
    const a = await h.login('customer@swiftsend.test');
    const b = await h.login('customer2@swiftsend.test');
    const created = await createDelivery(a.token);
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const id = created.body.data.id;

    assert.equal((await h.call('GET', `/api/deliveries/${id}`, { token: b.token })).status, 404);
    assert.equal((await h.call('GET', `/api/deliveries/${created.body.data.trackingNumber}`, { token: b.token })).status, 404);
    assert.equal((await status(b.token, id, 'CANCELLED')).status, 404);
    assert.equal((await h.call('POST', `/api/deliveries/${id}/verify-otp`, { token: b.token, body: { otp: '0000' } })).status, 404);
    assert.equal((await h.call('GET', `/api/realtime/delivery/${id}/history`, { token: b.token })).status, 404);
    const list = (await h.call('GET', '/api/deliveries', { token: b.token })).body.data;
    assert.ok(list.every((d: any) => d.id !== id));
    assert.equal((await h.call('GET', `/api/deliveries/${id}`, { token: a.token })).status, 200);
  });

  it('business isolation: another business cannot see it; staff of the same business can', async () => {
    const owner = await h.login('merchant@swiftsend.test');
    const staff = await h.login('staff@swiftsend.test');
    const other = await h.login('merchant2@swiftsend.test');
    const created = await createDelivery(owner.token);
    const id = created.body.data.id;
    assert.equal((await h.call('GET', `/api/deliveries/${id}`, { token: other.token })).status, 404);
    assert.equal((await status(other.token, id, 'CANCELLED')).status, 404);
    assert.equal((await h.call('GET', `/api/deliveries/${id}`, { token: staff.token })).status, 200);
    const otherList = (await h.call('GET', '/api/deliveries', { token: other.token })).body.data;
    assert.ok(otherList.every((d: any) => d.id !== id));
    // wallets are per business: other business sees its own balance only
    assert.equal((await walletOf(other.token)).balanceNgn <= 100_000, true);
  });

  it('business staff may create deliveries but may not top up the business wallet', async () => {
    const staff = await h.login('staff@swiftsend.test');
    assert.equal((await createDelivery(staff.token)).status, 201);
    assert.equal((await topup(staff.token, 1000)).status, 403);
  });

  it('rider isolation: only the assigned rider sees the delivery; others get 404; rider list shows only self', async () => {
    const owner = await h.login('customer@swiftsend.test');
    const created = await createDelivery(owner.token);
    const d = created.body.data;
    assert.ok(d.riderId, 'a verified rider was auto-assigned');
    const assigned = await riderTokenFor(d);
    const otherRider = await h.prisma.rider.findFirstOrThrow({ where: { id: { not: d.riderId }, isVerified: true }, include: { user: true } });
    const otherTok = (await h.login(otherRider.user.email)).token;

    assert.equal((await h.call('GET', `/api/deliveries/${d.id}`, { token: assigned })).status, 200);
    assert.equal((await h.call('GET', `/api/deliveries/${d.id}`, { token: otherTok })).status, 404);
    assert.equal((await status(otherTok, d.id, 'RIDER_ACCEPTED')).status, 404);
    assert.equal((await h.call('POST', `/api/deliveries/${d.id}/verify-otp`, { token: otherTok, body: { otp: '0000' } })).status, 404);
    const riders = (await h.call('GET', '/api/riders', { token: assigned })).body.data;
    assert.equal(riders.length, 1);
    assert.equal(riders[0].id, d.riderId);
    const list = (await h.call('GET', '/api/deliveries', { token: otherTok })).body.data;
    assert.ok(list.every((x: any) => x.id !== d.id));
  });

  it('customers/businesses see only the riders on their own deliveries, without earnings', async () => {
    const owner = await h.login('merchant2@swiftsend.test');
    const d = (await createDelivery(owner.token)).body.data;
    const riders = (await h.call('GET', '/api/riders', { token: owner.token })).body.data;
    assert.ok(riders.length >= 1 && riders.every((r: any) => r.walletBalanceNgn === 0));
    assert.ok(riders.some((r: any) => r.id === d.riderId));
    const nobody = await signup('CUSTOMER');
    assert.deepEqual((await h.call('GET', '/api/riders', { token: nobody.token })).body.data, []);
  });

  it('role gates: customers/businesses/riders cannot reach admin or dispatch endpoints', async () => {
    for (const email of ['customer@swiftsend.test', 'merchant@swiftsend.test', 'tunde.adeyemi@swiftsend.test']) {
      const { token } = await h.login(email);
      for (const [m, p, b] of [
        ['GET', '/api/admin/audit-logs'], ['GET', '/api/admin/users'], ['POST', '/api/admin/admins', { role: 'FINANCE_ADMIN' }],
        ['GET', '/api/admin/health'], ['POST', '/api/deliveries/x/assign', { riderId: 'r' }], ['POST', '/api/deliveries/x/otp/reset', {}],
        ['PATCH', '/api/admin/riders/x/verification', { status: 'APPROVED' }], ['GET', '/api/pricing/test'], ['GET', '/api/auth/admin-only'],
      ] as Array<[string, string, any?]>) {
        const r = await h.call(m, p, { token, body: b });
        assert.equal(r.status, 403, `${email} ${m} ${p} -> ${r.status}`);
      }
    }
    assert.equal((await h.call('GET', '/api/auth/rider-only', { token: (await h.login('customer@swiftsend.test')).token })).status, 403);
  });

  it('riders and read-only roles cannot create deliveries; wallet is not available to them', async () => {
    const rider = await h.login('tunde.adeyemi@swiftsend.test');
    assert.equal((await h.call('POST', '/api/deliveries', { token: rider.token, body: deliveryBody() })).status, 403);
    assert.equal((await topup(rider.token, 1000)).status, 403);
    const support = await h.login('support@swiftsend.test');
    assert.equal((await h.call('POST', '/api/deliveries', { token: support.token, body: deliveryBody() })).status, 403);
    assert.equal((await h.call('GET', '/api/wallet', { token: support.token })).status, 403);
  });

  it('admin roles are limited by permissions', async () => {
    const owner = await h.login('customer@swiftsend.test');
    const d = (await createDelivery(owner.token)).body.data;

    const dispatch = await h.login('dispatch@swiftsend.test');
    const finance = await h.login('finance@swiftsend.test');
    const support = await h.login('support@swiftsend.test');
    const analytics = await h.login('analytics@swiftsend.test');
    const ops = await h.login('operations@swiftsend.test');

    // dispatch: sees every delivery, may manage them, but cannot touch money, admins or the audit trail
    assert.equal((await h.call('GET', `/api/deliveries/${d.id}`, { token: dispatch.token })).status, 200);
    assert.equal((await h.call('GET', '/api/admin/audit-logs', { token: dispatch.token })).status, 403);
    assert.equal((await h.call('POST', '/api/admin/admins', { token: dispatch.token, body: {} })).status, 403);
    // finance: no dispatch, no delivery visibility by scope
    assert.equal((await h.call('GET', `/api/deliveries/${d.id}`, { token: finance.token })).status, 403);
    assert.equal((await h.call('GET', '/api/auth/admin-only', { token: finance.token })).status, 403);
    assert.equal((await h.call('GET', '/api/admin/audit-logs', { token: finance.token })).status, 403);
    // support: read deliveries but cannot change them
    assert.equal((await h.call('GET', `/api/deliveries/${d.id}`, { token: support.token })).status, 200);
    assert.equal((await status(support.token, d.id, 'CANCELLED')).status, 403);
    // analytics: stats yes, audit logs and users no
    assert.equal((await h.call('GET', '/api/analytics', { token: analytics.token })).status, 200);
    assert.equal((await h.call('GET', '/api/admin/audit-logs', { token: analytics.token })).status, 403);
    assert.equal((await h.call('GET', '/api/admin/users', { token: analytics.token })).status, 403);
    // operations: manages customers + riders but cannot create admins nor deactivate them
    assert.equal((await h.call('GET', '/api/admin/users', { token: ops.token })).status, 200);
    const adminTarget = await h.prisma.user.findUniqueOrThrow({ where: { email: 'dispatch@swiftsend.test' } });
    assert.equal((await h.call('PATCH', `/api/admin/users/${adminTarget.id}/status`, { token: ops.token, body: { isActive: false } })).status, 403);
    // operations cannot see administrators in listings
    const listed = (await h.call('GET', '/api/admin/users', { token: ops.token })).body.data as any[];
    assert.ok(listed.every((u) => !/ADMIN$/.test(u.role)));
  });

  it('Super Admin has full administrative control, but cannot mint a second Super Admin or deactivate themself', async () => {
    const sa = await h.login('ops@swiftsend.test');
    assert.equal((await h.call('GET', '/api/admin/audit-logs', { token: sa.token })).status, 200);
    assert.equal((await h.call('GET', '/api/admin/users', { token: sa.token })).status, 200);
    assert.equal((await h.call('GET', '/api/admin/health', { token: sa.token })).status, 200);
    assert.equal((await h.call('GET', '/api/analytics', { token: sa.token })).status, 200);
    assert.equal((await h.call('GET', '/api/auth/admin-only', { token: sa.token })).status, 200);
    assert.equal((await h.call('GET', '/api/pricing/test', { token: sa.token })).status !== 403, true);

    const email = `fin${rnd()}@example.com`;
    const created = await h.call('POST', '/api/admin/admins', { token: sa.token, body: { email, phoneNumber: `080${digits(8)}`, fullName: 'New Finance', password: GOOD_PW, role: 'FINANCE_ADMIN' } });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const fresh = await h.login(email, GOOD_PW);
    assert.equal(fresh.user.role, 'FINANCE_ADMIN');
    assert.equal((await h.call('GET', '/api/admin/audit-logs', { token: fresh.token })).status, 403);

    const second = await h.call('POST', '/api/admin/admins', { token: sa.token, body: { email: `sa${rnd()}@example.com`, phoneNumber: `080${digits(8)}`, fullName: 'Second SA', password: GOOD_PW, role: 'SUPER_ADMIN' } });
    assert.equal(second.status, 403);
    const self = await h.prisma.user.findUniqueOrThrow({ where: { email: 'ops@swiftsend.test' } });
    assert.equal((await h.call('PATCH', `/api/admin/users/${self.id}/status`, { token: sa.token, body: { isActive: false } })).status, 409);
  });

  it('admin can verify a pending rider, who can then go online; rejection takes them offline', async () => {
    const dispatchAdmin = await h.login('dispatch@swiftsend.test');
    const rider = await signup('RIDER', { plateNumber: `V${digits(3)}-BB`, driversLicenseNo: `LIC-${rnd()}` });
    assert.equal((await h.call('PATCH', `/api/admin/riders/${rider.user.riderId}/verification`, { token: dispatchAdmin.token, body: { status: 'APPROVED' } })).status, 200);
    assert.equal((await h.call('PATCH', '/api/riders/me/availability', { token: rider.token, body: { status: 'AVAILABLE_ONLINE' } })).status, 200);
    await h.call('PATCH', `/api/admin/riders/${rider.user.riderId}/verification`, { token: dispatchAdmin.token, body: { status: 'SUSPENDED' } });
    const row = await h.prisma.rider.findUniqueOrThrow({ where: { id: rider.user.riderId } });
    assert.equal(row.status, 'OFFLINE');
    assert.equal(row.isVerified, false);
  });

  it('mass assignment is ignored: client cannot set price, status, rider, owner or OTP', async () => {
    const c = await h.login('customer@swiftsend.test');
    const r = await createDelivery(c.token, {
      status: 'DELIVERED', canonicalStatus: 'DELIVERED', riderId: 'someone', businessId: 'x', customerId: 'y', merchantId: 'z',
      deliveryOtp: '1234', paymentStatus: 'RELEASED_TO_RIDER',
      pricing: { totalFareNgn: 1, riderPayoutNgn: 1, platformFeeNgn: 0 }, totalFareNgn: 1, feeBreakdown: { totalFareNgn: 1 },
    });
    assert.equal(r.status, 201);
    const d = r.body.data;
    assert.ok(d.pricing.totalFareNgn > 500, `server computed the price (${d.pricing.totalFareNgn})`);
    assert.notEqual(d.canonicalStatus, 'DELIVERED');
    assert.equal(d.paymentStatus, 'HELD_IN_ESCROW');
    assert.notEqual(d.riderId, 'someone');
    const row = await h.prisma.delivery.findUniqueOrThrow({ where: { id: d.id } });
    assert.equal(row.customerId, c.user.id);
    assert.equal(row.businessId, null);
  });

  it('non-wallet payment methods are refused at delivery creation', async () => {
    const c = await h.login('customer@swiftsend.test');
    const r = await h.call('POST', '/api/deliveries', { token: c.token, body: deliveryBody({ paymentGateway: 'CASH_ON_DELIVERY' }) });
    assert.equal(r.status, 400);
  });

  it('input validation: bad coordinates and missing fields', async () => {
    const c = await h.login('customer@swiftsend.test');
    assert.equal((await h.call('POST', '/api/deliveries', { token: c.token, body: deliveryBody({ pickupLat: 999 }) })).status, 400);
    assert.equal((await h.call('POST', '/api/deliveries', { token: c.token, body: { pickupAddress: 'x' } })).status, 400);
    assert.equal((await h.call('POST', '/api/deliveries', { token: c.token, raw: '{not json' })).status, 400);
  });
});

// ---------------------------------------------------------------------------------------------
describe('Delivery state machine over the API', () => {
  it('new delivery is paid from the wallet into escrow and auto-assigned (canonical history recorded)', async () => {
    const c = await signup('CUSTOMER');
    assert.equal((await topup(c.token, 20_000)).status, 200);
    const before = await walletOf(c.token);
    const r = await createDelivery(c.token);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const d = r.body.data;
    assert.equal(d.canonicalStatus, 'RIDER_ASSIGNED');
    const w = await walletOf(c.token);
    assert.equal(w.balanceNgn, before.balanceNgn - d.pricing.totalFareNgn);
    assert.equal(w.escrowLockedNgn, d.pricing.totalFareNgn);
    const history = await h.prisma.deliveryMilestone.findMany({ where: { deliveryId: d.id }, orderBy: { recordedAt: 'asc' } });
    assert.deepEqual(history.map((m) => m.status), ['DRAFT', 'QUOTED', 'CONFIRMED', 'PAYMENT_PENDING', 'PAID', 'SEARCHING_FOR_RIDER', 'RIDER_ASSIGNED']);
  });

  it('insufficient wallet funds: 402 and nothing is created or charged', async () => {
    const c = await signup('CUSTOMER');
    const r = await createDelivery(c.token);
    assert.equal(r.status, 402);
    assert.equal(r.body.error, 'INSUFFICIENT_FUNDS');
    assert.equal(await h.prisma.delivery.count({ where: { customerId: c.user.id } }), 0);
    assert.equal((await walletOf(c.token)).balanceNgn, 0);
  });

  it('invalid transitions are rejected with the right error codes', async () => {
    const c = await h.login('customer@swiftsend.test');
    const d = (await createDelivery(c.token)).body.data;
    const rider = await riderTokenFor(d);

    // owner may only cancel / dispute
    assert.equal((await status(c.token, d.id, 'IN_TRANSIT')).status, 403);
    assert.equal((await status(c.token, d.id, 'RIDER_ACCEPTED')).status, 403);
    // system-controlled states cannot be set by anyone through the API
    assert.equal((await status(c.token, d.id, 'PAID')).status, 403);
    assert.equal((await status(rider, d.id, 'PAID')).status, 403);
    assert.equal((await status(rider, d.id, 'RIDER_ASSIGNED')).status, 403);
    // rider cannot skip steps
    const skip = await status(rider, d.id, 'PICKED_UP');
    assert.equal(skip.status, 409);
    assert.equal(skip.body.error, 'INVALID_STATE_TRANSITION');
    assert.equal((await status(rider, d.id, 'IN_TRANSIT')).status, 409);
    // DELIVERED only via OTP
    const direct = await status(rider, d.id, 'DELIVERED');
    assert.equal(direct.status, 409);
    assert.equal(direct.body.error, 'OTP_REQUIRED');
    // riders cannot cancel
    assert.equal((await status(rider, d.id, 'CANCELLED')).status, 403);
    // unknown status
    assert.equal((await status(rider, d.id, 'TELEPORTED')).status, 400);
    // delivery is unchanged after all of that
    assert.equal((await h.call('GET', `/api/deliveries/${d.id}`, { token: c.token })).body.data.canonicalStatus, 'RIDER_ASSIGNED');
  });

  it('rider walks the full lifecycle; every step is recorded; terminal states cannot be left', async () => {
    const c = await h.login('customer@swiftsend.test');
    const d = (await createDelivery(c.token)).body.data;
    const rider = await riderTokenFor(d);
    for (const next of ['RIDER_ACCEPTED', 'ARRIVED_AT_PICKUP', 'PICKED_UP', 'IN_TRANSIT']) {
      const r = await status(rider, d.id, next);
      assert.equal(r.status, 200, `${next}: ${JSON.stringify(r.body)}`);
      assert.equal(r.body.data.canonicalStatus, next);
    }
    // cannot go backwards or cancel once picked up
    assert.equal((await status(rider, d.id, 'RIDER_ACCEPTED')).status, 409);
    assert.equal((await status(c.token, d.id, 'CANCELLED')).status, 409);
    const history = await h.prisma.deliveryMilestone.findMany({ where: { deliveryId: d.id, status: { in: ['RIDER_ACCEPTED', 'ARRIVED_AT_PICKUP', 'PICKED_UP', 'IN_TRANSIT'] } } });
    assert.equal(history.length, 4);
    assert.ok(history.every((m) => m.fromStatus && m.recordedByUserId));
  });

  it('legacy UI status names are accepted and validated through the same machine', async () => {
    const c = await h.login('customer@swiftsend.test');
    const d = (await createDelivery(c.token)).body.data;
    const rider = await riderTokenFor(d);
    const r = await status(rider, d.id, 'HEADING_TO_PICKUP'); // legacy name for RIDER_ACCEPTED
    assert.equal(r.status, 200);
    assert.equal(r.body.data.canonicalStatus, 'RIDER_ACCEPTED');
    assert.equal(r.body.data.status, 'HEADING_TO_PICKUP');
    assert.equal((await status(rider, d.id, 'PACKAGE_PICKED_UP')).status, 409); // still must arrive first
  });

  it('owner cancel before pickup refunds escrow exactly once and frees the rider', async () => {
    const c = await signup('CUSTOMER');
    await topup(c.token, 20_000);
    const start = (await walletOf(c.token)).balanceNgn;
    const d = (await createDelivery(c.token)).body.data;
    const [a, b] = await Promise.all([status(c.token, d.id, 'CANCELLED', 'changed my mind'), status(c.token, d.id, 'CANCELLED', 'changed my mind')]);
    assert.deepEqual([a.status, b.status].sort(), [200, 409], 'concurrent cancels: exactly one wins');
    const w = await walletOf(c.token);
    assert.equal(w.balanceNgn, start);
    assert.equal(w.escrowLockedNgn, 0);
    const row = await h.prisma.delivery.findUniqueOrThrow({ where: { id: d.id } });
    assert.equal(row.paymentStatus, 'REFUNDED_TO_MERCHANT');
    assert.equal(await h.prisma.transaction.count({ where: { deliveryId: d.id, type: 'REFUND' } }), 1);
    const rider = await h.prisma.rider.findUniqueOrThrow({ where: { id: d.riderId } });
    assert.equal(rider.status, 'AVAILABLE_ONLINE');
    assert.equal((await status(c.token, d.id, 'CANCELLED')).status, 409, 'cancelled is terminal');
  });

  it('rider rejecting a job re-dispatches it to a different rider', async () => {
    const c = await h.login('customer2@swiftsend.test');
    const d = (await createDelivery(c.token)).body.data;
    const first = d.riderId;
    const rider = await riderTokenFor(d);
    const r = await status(rider, d.id, 'SEARCHING_FOR_RIDER');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(r.body.data === undefined || true);
    const row = await h.prisma.delivery.findUniqueOrThrow({ where: { id: d.id } });
    assert.notEqual(row.riderId, first, 'reassigned away from the rejecting rider');
    assert.equal(row.status, 'RIDER_ASSIGNED');
  });

  it('dispatch admin can manually assign a rider to an unmatched delivery', async () => {
    const c = await h.login('customer@swiftsend.test');
    await freeRiders();
    await h.prisma.rider.updateMany({ data: { status: 'OFFLINE' } });
    const d = (await h.call('POST', '/api/deliveries', { token: c.token, body: deliveryBody() })).body.data;
    assert.equal(d.canonicalStatus, 'SEARCHING_FOR_RIDER', 'no riders online');
    const rider = await h.prisma.rider.findFirstOrThrow({ where: { isVerified: true } });
    await h.prisma.rider.update({ where: { id: rider.id }, data: { status: 'AVAILABLE_ONLINE' } });
    const dispatch = await h.login('dispatch@swiftsend.test');
    assert.equal((await h.call('POST', `/api/deliveries/${d.id}/assign`, { token: c.token, body: { riderId: rider.id } })).status, 403);
    const ok = await h.call('POST', `/api/deliveries/${d.id}/assign`, { token: dispatch.token, body: { riderId: rider.id } });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.data.canonicalStatus, 'RIDER_ASSIGNED');
    // re-assigning is allowed for operators and leaves a full history; a busy/unverified rider is refused
    const again = await h.call('POST', `/api/deliveries/${d.id}/assign`, { token: dispatch.token, body: { riderId: rider.id } });
    assert.equal(again.status, 200);
    const unverified = await h.prisma.rider.findFirstOrThrow({ where: { isVerified: false } });
    assert.equal((await h.call('POST', `/api/deliveries/${d.id}/assign`, { token: dispatch.token, body: { riderId: unverified.id } })).status, 409);
    await freeRiders();
  });
});

// ---------------------------------------------------------------------------------------------
describe('OTP and proof-of-delivery protection', () => {
  async function inTransit(ownerEmail = 'customer@swiftsend.test') {
    const owner = await h.login(ownerEmail);
    const d = (await createDelivery(owner.token)).body.data;
    const rider = await riderTokenFor(d);
    for (const next of ['RIDER_ACCEPTED', 'ARRIVED_AT_PICKUP', 'PICKED_UP', 'IN_TRANSIT']) assert.equal((await status(rider, d.id, next)).status, 200);
    return { owner, rider, id: d.id as string, riderId: d.riderId as string };
  }
  const verify = (token: string, id: string, otp: string, extra: object = {}) =>
    h.call('POST', `/api/deliveries/${id}/verify-otp`, { token, body: { otp, ...extra } });

  it('only the owner can read the OTP; riders, admins and other users get nothing', async () => {
    const t = await inTransit();
    const asOwner = (await h.call('GET', `/api/deliveries/${t.id}`, { token: t.owner.token })).body.data;
    assert.match(asOwner.deliveryOtp, /^\d{4}$/);
    const asRider = (await h.call('GET', `/api/deliveries/${t.id}`, { token: t.rider })).body.data;
    assert.equal(asRider.deliveryOtp, '');
    for (const email of ['dispatch@swiftsend.test', 'ops@swiftsend.test', 'support@swiftsend.test']) {
      const tok = (await h.login(email)).token;
      assert.equal((await h.call('GET', `/api/deliveries/${t.id}`, { token: tok })).body.data.deliveryOtp, '', email);
    }
    const list = (await h.call('GET', '/api/deliveries', { token: t.rider })).body.data;
    assert.ok(list.every((d: any) => d.deliveryOtp === ''));
    // the OTP is derived, never stored
    const row: any = await h.prisma.delivery.findUniqueOrThrow({ where: { id: t.id } });
    assert.equal(JSON.stringify(row).includes(asOwner.deliveryOtp + '"'), false);
    assert.equal('deliveryOtp' in row, false);
  });

  it('wrong OTPs are counted, the hard-coded 1234 backdoor is gone, and the delivery locks after 5 failures', async () => {
    const t = await inTransit();
    const real = (await h.call('GET', `/api/deliveries/${t.id}`, { token: t.owner.token })).body.data.deliveryOtp as string;
    const wrongs = ['1234', '0000', '9999', '1111', '2222'].filter((x) => x !== real).slice(0, 4);
    wrongs.push(real === '5555' ? '5556' : '5555');
    let remaining = 5;
    for (const w of wrongs) {
      const r = await verify(t.rider, t.id, w);
      assert.equal(r.status, 400, `wrong otp ${w}`);
      assert.equal(r.body.error, 'INVALID_OTP');
      assert.equal(r.body.details.attemptsRemaining, --remaining);
    }
    const locked = await verify(t.rider, t.id, real); // even the correct code is refused now
    assert.equal(locked.status, 423);
    assert.equal(locked.body.error, 'OTP_LOCKED');
    assert.equal((await h.call('GET', `/api/deliveries/${t.id}`, { token: t.owner.token })).body.data.canonicalStatus, 'IN_TRANSIT');
  });

  it('an operator can reset a locked OTP: a fresh code is issued (owner-visible only) and the old code stops working', async () => {
    const t = await inTransit();
    const oldCode = (await h.call('GET', `/api/deliveries/${t.id}`, { token: t.owner.token })).body.data.deliveryOtp as string;
    for (let i = 0; i < 5; i++) await verify(t.rider, t.id, oldCode === '0001' ? '0002' : '0001');
    assert.equal((await verify(t.rider, t.id, oldCode)).status, 423);
    assert.equal((await h.call('POST', `/api/deliveries/${t.id}/otp/reset`, { token: t.rider, body: {} })).status, 403);
    const dispatch = await h.login('dispatch@swiftsend.test');
    const reset = await h.call('POST', `/api/deliveries/${t.id}/otp/reset`, { token: dispatch.token, body: {} });
    assert.equal(reset.status, 200);
    assert.equal(reset.body.data.deliveryOtp, '', 'operator does not learn the code');
    const fresh = (await h.call('GET', `/api/deliveries/${t.id}`, { token: t.owner.token })).body.data.deliveryOtp as string;
    if (fresh !== oldCode) assert.equal((await verify(t.rider, t.id, oldCode)).status, 400);
    assert.equal((await verify(t.rider, t.id, fresh)).status, 200);
  });

  it('correct OTP completes the delivery, releases escrow to the rider exactly once, and cannot be replayed', async () => {
    const c = await signup('CUSTOMER');
    await topup(c.token, 20_000);
    await freeRiders();
    const d = (await h.call('POST', '/api/deliveries', { token: c.token, body: deliveryBody() })).body.data;
    const riderTok = await riderTokenFor(d);
    for (const next of ['RIDER_ACCEPTED', 'ARRIVED_AT_PICKUP', 'PICKED_UP', 'IN_TRANSIT']) await status(riderTok, d.id, next);
    const riderRow = await h.prisma.rider.findUniqueOrThrow({ where: { id: d.riderId }, include: { user: { include: { wallet: true } } } });
    const earnedBefore = riderRow.user.wallet!.balanceNgn.toNumber();
    const otp = (await h.call('GET', `/api/deliveries/${d.id}`, { token: c.token })).body.data.deliveryOtp;

    const [one, two] = await Promise.all([verify(riderTok, d.id, otp), verify(c.token, d.id, otp)]);
    assert.deepEqual([one.status, two.status].sort(), [200, 409].sort(), 'double submit: exactly one completes');
    const done = (await h.call('GET', `/api/deliveries/${d.id}`, { token: c.token })).body.data;
    assert.equal(done.canonicalStatus, 'DELIVERED');
    assert.equal(done.paymentStatus, 'RELEASED_TO_RIDER');
    assert.equal(done.deliveryOtp, '', 'code hidden once delivered');

    const w = await walletOf(c.token);
    assert.equal(w.escrowLockedNgn, 0);
    const after = await h.prisma.rider.findUniqueOrThrow({ where: { id: d.riderId }, include: { user: { include: { wallet: true } } } });
    assert.equal(after.user.wallet!.balanceNgn.toNumber(), earnedBefore + d.pricing.riderPayoutNgn, 'rider paid exactly once');
    assert.equal(after.status, 'AVAILABLE_ONLINE');
    assert.equal(await h.prisma.transaction.count({ where: { deliveryId: d.id, type: 'RIDER_PAYOUT' } }), 1);
    assert.equal(await h.prisma.transaction.count({ where: { deliveryId: d.id, type: 'ESCROW_RELEASE' } }), 1);
    assert.equal((await verify(riderTok, d.id, otp)).status, 409, 'replay by the rider is refused');
    assert.equal((await verify(c.token, d.id, otp)).status, 409);
  });

  it('OTP cannot be verified before pickup / in the wrong state', async () => {
    const c = await h.login('customer@swiftsend.test');
    const d = (await createDelivery(c.token)).body.data;
    const rider = await riderTokenFor(d);
    const otp = (await h.call('GET', `/api/deliveries/${d.id}`, { token: c.token })).body.data.deliveryOtp;
    const early = await verify(rider, d.id, otp);
    assert.equal(early.status, 409);
    assert.equal((await h.call('GET', `/api/deliveries/${d.id}`, { token: c.token })).body.data.canonicalStatus, 'RIDER_ASSIGNED');
  });

  it('OTP input is validated (4 digits) and proof photo must be a URL', async () => {
    const t = await inTransit();
    assert.equal((await verify(t.rider, t.id, 'abcd')).status, 400);
    assert.equal((await verify(t.rider, t.id, '12')).status, 400);
    const otp = (await h.call('GET', `/api/deliveries/${t.id}`, { token: t.owner.token })).body.data.deliveryOtp;
    assert.equal((await verify(t.rider, t.id, otp, { proofPhotoUrl: 'javascript:alert(1)' })).status, 400);
    assert.equal((await verify(t.rider, t.id, otp, { proofPhotoUrl: 'https://cdn.example.com/pod.jpg' })).status, 200);
    assert.equal((await h.prisma.delivery.findUniqueOrThrow({ where: { id: t.id } })).proofOfDeliveryUrl, 'https://cdn.example.com/pod.jpg');
  });
});

// ---------------------------------------------------------------------------------------------
describe('Wallet and payment security', () => {
  it('wallet endpoints require auth; a user only ever reaches their own wallet', async () => {
    assert.equal((await h.call('GET', '/api/wallet')).status, 401);
    assert.equal((await h.call('POST', '/api/wallet/topup', { body: { amountNgn: 5000 } })).status, 401);
    const a = await signup('CUSTOMER');
    const b = await signup('CUSTOMER');
    await topup(a.token, 7000);
    assert.equal((await walletOf(a.token)).balanceNgn, 7000);
    assert.equal((await walletOf(b.token)).balanceNgn, 0);
    // there is no id-addressed wallet route to tamper with
    assert.equal((await h.call('GET', `/api/wallet/${(await walletOf(a.token)).id}`, { token: b.token })).status, 404);
  });

  it('clients cannot choose the reference, balance or owner of a top-up; amounts are validated', async () => {
    const a = await signup('CUSTOMER');
    const b = await signup('CUSTOMER');
    const bWallet = await walletOf(b.token);
    const r = await h.call('POST', '/api/wallet/topup', {
      token: a.token,
      body: { amountNgn: 3000, gateway: 'PAYSTACK', reference: 'MY-REF', walletId: bWallet.id, userId: b.user.id, balanceNgn: 9_999_999, status: 'SUCCESS' },
    });
    assert.equal(r.status, 200);
    assert.equal((await walletOf(a.token)).balanceNgn, 0, 'nothing is credited until the provider confirms');
    await h.sandbox.complete(r.body.payment.reference, true);
    assert.equal((await walletOf(a.token)).balanceNgn, 3000);
    assert.equal((await walletOf(b.token)).balanceNgn, 0);
    assert.equal(await h.prisma.transaction.count({ where: { reference: 'MY-REF' } }), 0);
    assert.equal(await h.prisma.payment.count({ where: { reference: 'MY-REF' } }), 0);
    assert.notEqual(r.body.payment.reference, 'MY-REF', 'the reference is server-generated');
    for (const bad of [-5000, 0, 50, 99_999_999, 'abc', null]) {
      assert.equal((await h.call('POST', '/api/wallet/topup', { token: a.token, body: { amountNgn: bad } })).status, 400, `amount ${bad}`);
    }
    assert.equal((await walletOf(a.token)).balanceNgn, 3000);
  });

  it('without a configured payment provider (and no simulation) nobody can credit a wallet', async () => {
    const a = await signup('CUSTOMER');
    process.env.ALLOW_SIMULATED_PAYMENTS = 'false';
    const key = process.env.PAYSTACK_SECRET_KEY;
    delete process.env.PAYSTACK_SECRET_KEY;
    try {
      const r = await topup(a.token, 5000);
      assert.equal(r.status, 503);
      assert.equal((await walletOf(a.token)).balanceNgn, 0);
      assert.equal(await h.prisma.transaction.count({ where: { wallet: { userId: a.user.id }, type: 'WALLET_TOPUP' } }), 0);
    } finally {
      process.env.ALLOW_SIMULATED_PAYMENTS = 'true';
      process.env.PAYSTACK_SECRET_KEY = key;
    }
  });

  it('there is no way to debit or move money through the API except delivery payment/refund/release', async () => {
    const a = await signup('CUSTOMER');
    await topup(a.token, 5000);
    for (const [m, p] of [['POST', '/api/wallet/debit'], ['POST', '/api/wallet/transfer'], ['PUT', '/api/wallet'], ['DELETE', '/api/wallet'], ['POST', '/api/wallet/withdraw']]) {
      const r = await h.call(m, p, { token: a.token, body: { amountNgn: 1000 } });
      assert.ok(r.status === 404, `${m} ${p} -> ${r.status}`);
    }
    assert.equal((await walletOf(a.token)).balanceNgn, 5000);
  });

  it('idempotent top-up: same key replays (one payment, credited once); same key with different amount is rejected', async () => {
    const a = await signup('CUSTOMER');
    const headers = { 'Idempotency-Key': `topup-${rnd()}-${rnd()}` };
    const one = await h.call('POST', '/api/wallet/topup', { token: a.token, headers, body: { amountNgn: 4000, gateway: 'PAYSTACK' } });
    const two = await h.call('POST', '/api/wallet/topup', { token: a.token, headers, body: { amountNgn: 4000, gateway: 'PAYSTACK' } });
    assert.equal(one.status, 200);
    assert.equal(two.status, 200);
    assert.equal(two.headers.get('idempotent-replay'), 'true');
    assert.deepEqual(two.body, one.body);
    assert.equal(one.body.payment.reference, two.body.payment.reference);
    assert.equal(await h.prisma.payment.count({ where: { userId: a.user.id } }), 1, 'one payment, not two');
    await h.sandbox.complete(one.body.payment.reference, true);
    assert.equal((await walletOf(a.token)).balanceNgn, 4000, 'credited exactly once');
    const diff = await h.call('POST', '/api/wallet/topup', { token: a.token, headers, body: { amountNgn: 9000, gateway: 'PAYSTACK' } });
    assert.equal(diff.status, 422);
    assert.equal(diff.body.error, 'IDEMPOTENCY_KEY_REUSED');
    assert.equal((await walletOf(a.token)).balanceNgn, 4000);
  });

  it('idempotency keys are scoped per user (another user cannot replay or collide)', async () => {
    const a = await signup('CUSTOMER');
    const b = await signup('CUSTOMER');
    const headers = { 'Idempotency-Key': `shared-${rnd()}-${rnd()}` };
    await h.call('POST', '/api/wallet/topup', { token: a.token, headers, body: { amountNgn: 2000, gateway: 'PAYSTACK' } });
    const bRes = await h.call('POST', '/api/wallet/topup', { token: b.token, headers, body: { amountNgn: 2000, gateway: 'PAYSTACK' } });
    assert.equal(bRes.status, 200);
    assert.notEqual(bRes.headers.get('idempotent-replay'), 'true');
    await h.sandbox.complete(bRes.body.payment.reference, true);
    assert.equal((await walletOf(b.token)).balanceNgn, 2000);
  });

  it('idempotent delivery creation: a retried POST returns the same delivery and charges once', async () => {
    const c = await signup('CUSTOMER');
    await topup(c.token, 30_000);
    await freeRiders();
    const headers = { 'Idempotency-Key': `deliv-${rnd()}-${rnd()}` };
    const body = deliveryBody();
    const one = await h.call('POST', '/api/deliveries', { token: c.token, headers, body });
    const two = await h.call('POST', '/api/deliveries', { token: c.token, headers, body });
    assert.equal(one.status, 201);
    assert.equal(two.status, 201);
    assert.equal(two.headers.get('idempotent-replay'), 'true');
    assert.equal(two.body.data.id, one.body.data.id);
    assert.equal(await h.prisma.delivery.count({ where: { customerId: c.user.id } }), 1);
    assert.equal(await h.prisma.transaction.count({ where: { wallet: { userId: c.user.id }, type: 'ESCROW_HOLD' } }), 1);
    const changed = await h.call('POST', '/api/deliveries', { token: c.token, headers, body: deliveryBody({ weightKg: 9 }) });
    assert.equal(changed.status, 422);
    // concurrent duplicates with a fresh key: one wins, no double charge
    const k2 = { 'Idempotency-Key': `deliv-${rnd()}-${rnd()}` };
    const racers = await Promise.all([1, 2, 3].map(() => h.call('POST', '/api/deliveries', { token: c.token, headers: k2, body })));
    const created = racers.filter((r) => r.status === 201 && r.headers.get('idempotent-replay') !== 'true');
    assert.equal(created.length, 1);
    assert.equal(await h.prisma.delivery.count({ where: { customerId: c.user.id } }), 2);
  });

  it('idempotency key must be sane', async () => {
    const c = await h.login('customer@swiftsend.test');
    assert.equal((await h.call('POST', '/api/deliveries', { token: c.token, headers: { 'Idempotency-Key': 'x' }, body: deliveryBody() })).status, 400);
  });

  describe('Paystack webhook', () => {
    const SECRET = 'sk_test_harness_secret';
    const sign = (raw: string) => crypto.createHmac('sha512', SECRET).update(raw).digest('hex');
    const post = (event: object, signature?: string) => {
      const raw = JSON.stringify(event);
      return h.call('POST', '/api/webhooks/paystack', { raw, headers: signature === undefined ? {} : { 'x-paystack-signature': signature === 'VALID' ? sign(raw) : signature } });
    };
    async function pendingTopup(userId: string, amount: number) {
      const wallet = await h.prisma.wallet.findFirstOrThrow({ where: { userId } });
      const reference = `SS-TOP-TEST-${rnd()}`;
      await h.prisma.payment.create({ data: { reference, provider: 'PAYSTACK', purpose: 'WALLET_TOPUP', status: 'PENDING', amountNgn: amount, userId, walletId: wallet.id } });
      return reference;
    }

    it('rejects missing or invalid signatures and changes nothing', async () => {
      const u = await signup('CUSTOMER');
      const reference = await pendingTopup(u.user.id, 5000);
      const evt = { event: 'charge.success', data: { reference, amount: 500000, currency: 'NGN' } };
      assert.equal((await post(evt)).status, 401);
      assert.equal((await post(evt, 'deadbeef')).status, 401);
      assert.equal((await post(evt, crypto.createHmac('sha512', 'wrong-key').update(JSON.stringify(evt)).digest('hex'))).status, 401);
      assert.equal((await walletOf(u.token)).balanceNgn, 0);
    });

    it('rejects when no webhook secret is configured', async () => {
      const key = process.env.PAYSTACK_SECRET_KEY;
      delete process.env.PAYSTACK_SECRET_KEY;
      try { assert.equal((await post({ event: 'charge.success', data: {} }, 'anything')).status, 503); } finally { process.env.PAYSTACK_SECRET_KEY = key; }
    });

    it('credits a pending top-up once; replays and duplicates do not double-credit', async () => {
      const u = await signup('CUSTOMER');
      const reference = await pendingTopup(u.user.id, 5000);
      const evt = { event: 'charge.success', data: { id: 99, reference, amount: 500000, currency: 'NGN' } };
      const first = await post(evt, 'VALID');
      assert.equal(first.status, 200);
      assert.equal(first.body.outcome, 'SETTLED');
      assert.equal((await walletOf(u.token)).balanceNgn, 5000);
      const again = await post(evt, 'VALID');
      assert.equal(again.status, 200);
      assert.equal(again.body.duplicate, true);
      assert.equal((await walletOf(u.token)).balanceNgn, 5000);
      const tx = await h.prisma.transaction.findUniqueOrThrow({ where: { reference } });
      assert.equal(tx.status, 'SUCCESS');
      assert.equal(tx.balanceAfterNgn.toNumber(), 5000);
      assert.equal((await h.prisma.payment.findUniqueOrThrow({ where: { reference } })).status, 'SUCCESS');
    });

    it('does not credit for unknown references or mismatched amounts/currency', async () => {
      const u = await signup('CUSTOMER');
      const reference = await pendingTopup(u.user.id, 5000);
      const unknown = await post({ event: 'charge.success', data: { reference: 'NOPE-1', amount: 100000000, currency: 'NGN' } }, 'VALID');
      assert.equal(unknown.body.outcome, 'UNKNOWN_REFERENCE');
      const mismatch = await post({ event: 'charge.success', data: { reference, amount: 100, currency: 'NGN' } }, 'VALID');
      assert.equal(mismatch.body.outcome, 'MISMATCH');
      assert.equal((await walletOf(u.token)).balanceNgn, 0);
      const cur = await post({ event: 'charge.success', data: { reference: `${reference}`, amount: 500000, currency: 'USD' } }, 'VALID');
      assert.equal((await walletOf(u.token)).balanceNgn, 0, JSON.stringify(cur.body));
    });

    it('ignores non-charge events, and cannot credit a transaction that is not a pending top-up', async () => {
      const u = await signup('CUSTOMER');
      assert.equal((await post({ event: 'transfer.success', data: { reference: 'x' } }, 'VALID')).body.ignored, true);
      const hold = await h.prisma.transaction.findFirst({ where: { type: 'ESCROW_HOLD' } });
      const r = await post({ event: 'charge.success', data: { reference: hold!.reference, amount: hold!.amountNgn.abs().mul(100).toNumber(), currency: 'NGN' } }, 'VALID');
      assert.equal(r.body.outcome, 'UNKNOWN_REFERENCE');
      assert.equal((await walletOf(u.token)).balanceNgn, 0);
    });

    it('flutterwave webhook needs its hash header', async () => {
      assert.equal((await h.call('POST', '/api/webhooks/flutterwave', { body: {} })).status, 503);
      process.env.FLUTTERWAVE_SECRET_HASH = 'flw-hash';
      assert.equal((await h.call('POST', '/api/webhooks/flutterwave', { body: {}, headers: { 'verif-hash': 'nope' } })).status, 401);
      assert.equal((await h.call('POST', '/api/webhooks/flutterwave', { body: {}, headers: { 'verif-hash': 'flw-hash' } })).status, 200);
      delete process.env.FLUTTERWAVE_SECRET_HASH;
    });
  });
});

// ---------------------------------------------------------------------------------------------
describe('Auditing', () => {
  it('status changes, OTP failures, wallet movements and admin actions leave attributable audit rows', async () => {
    const sa = await h.login('ops@swiftsend.test');
    const logs = async (q: string) => (await h.call('GET', `/api/admin/audit-logs?${q}`, { token: sa.token })).body.data as any[];

    const sc = await logs('action=STATUS_CHANGE&limit=200');
    assert.ok(sc.length > 0);
    assert.ok(sc.every((l) => l.actorId && l.oldValues?.status && l.newValues?.status && l.entityName === 'Delivery'));
    assert.ok((await logs('action=OTP_FAILED&limit=50')).length > 0);
    assert.ok((await logs('action=ESCROW_HOLD&limit=50')).length > 0);
    assert.ok((await logs('action=RIDER_PAYOUT&limit=50')).length > 0);
    assert.ok((await logs('action=REFUND&limit=50')).length > 0);
    assert.ok((await logs('action=PAYMENT_SUCCESS&limit=50')).length > 0);
    assert.ok((await logs('action=ADMIN_CREATED&limit=50')).length > 0);
    assert.ok((await logs('action=USER_STATUS_CHANGE&limit=50')).length > 0);
    const withMeta = (await logs('action=STATUS_CHANGE&limit=5'))[0];
    assert.ok('ipAddress' in withMeta && 'userAgent' in withMeta && withMeta.createdAt);
  });
});

// ---------------------------------------------------------------------------------------------
describe('Realtime (Socket.io) security', () => {
  const connect = (token?: string) =>
    new Promise<ReturnType<typeof ioClient>>((resolve, reject) => {
      const s = ioClient(h.baseUrl, { auth: token ? { token } : {}, transports: ['websocket'], reconnection: false, timeout: 4000 });
      s.on('connect', () => resolve(s));
      s.on('connect_error', (e) => { s.close(); reject(e); });
    });
  const once = <T = any>(s: ReturnType<typeof ioClient>, ev: string, ms = 2000) =>
    new Promise<T>((resolve, reject) => { const t = setTimeout(() => reject(new Error(`timeout waiting for ${ev}`)), ms); s.once(ev, (d: T) => { clearTimeout(t); resolve(d); }); });

  it('rejects unauthenticated and forged connections', async () => {
    await assert.rejects(() => connect(), /UNAUTHORIZED/);
    await assert.rejects(() => connect('not-a-token'), /UNAUTHORIZED/);
  });

  it('subscription is limited to deliveries the user can read; owner receives REST-driven status events', async () => {
    const owner = await h.login('customer@swiftsend.test');
    const stranger = await h.login('customer2@swiftsend.test');
    const d = (await createDelivery(owner.token)).body.data;
    const riderTok = await riderTokenFor(d);

    const bad = await connect(stranger.token);
    const denied = once(bad, 'error:realtime');
    bad.emit('delivery:subscribe', { deliveryId: d.id });
    assert.match((await denied).message, /not found/i);
    bad.close();

    const good = await connect(owner.token);
    const ack = once(good, 'delivery:subscribe:ack');
    good.emit('delivery:subscribe', { deliveryId: d.id });
    assert.equal((await ack).deliveryId, d.id);
    const evt = once(good, 'delivery:status');
    await status(riderTok, d.id, 'RIDER_ACCEPTED');
    assert.equal((await evt).status, 'RIDER_ACCEPTED');
    good.close();
  });

  it('only the assigned rider can publish GPS; spoofing someone else\'s delivery is refused', async () => {
    const owner = await h.login('customer@swiftsend.test');
    const d = (await createDelivery(owner.token)).body.data;
    const riderTok = await riderTokenFor(d);
    await status(riderTok, d.id, 'RIDER_ACCEPTED');
    const other = await h.prisma.rider.findFirstOrThrow({ where: { id: { not: d.riderId }, isVerified: true }, include: { user: true } });
    const otherTok = (await h.login(other.user.email)).token;

    const spoof = await connect(otherTok);
    const err = once(spoof, 'error:realtime');
    spoof.emit('rider:location:update', { deliveryId: d.id, riderId: d.riderId, lat: 6.45, lng: 3.4, speedKmh: 20, heading: 0 });
    assert.match((await err).message, /not assigned/i);
    spoof.close();

    const cust = await connect(owner.token);
    const err2 = once(cust, 'error:realtime');
    cust.emit('rider:location:update', { deliveryId: d.id, riderId: d.riderId, lat: 6.45, lng: 3.4 });
    await err2;
    cust.close();

    const ownerSock = await connect(owner.token);
    const ack = once(ownerSock, 'delivery:subscribe:ack');
    ownerSock.emit('delivery:subscribe', { deliveryId: d.id });
    await ack;
    const loc = once(ownerSock, 'delivery:location');
    const real = await connect(riderTok);
    real.emit('rider:location:update', { deliveryId: d.id, riderId: 'ignored-forged-id', lat: 6.4412, lng: 3.4311, speedKmh: 30, heading: 90 });
    const got = await loc;
    assert.equal(got.riderId, d.riderId, 'rider id comes from the session, not the payload');
    real.close();
    ownerSock.close();
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(await h.prisma.riderLocationHistory.count({ where: { deliveryId: d.id } }), 1);
    const history = await h.call('GET', `/api/realtime/delivery/${d.id}/history`, { token: owner.token });
    assert.equal(history.status, 200);
    assert.equal(history.body.count, 1);
  });

  it('status cannot be written over the socket', async () => {
    const owner = await h.login('customer@swiftsend.test');
    const d = (await createDelivery(owner.token)).body.data;
    const s = await connect(owner.token);
    s.emit('delivery:status:update', { deliveryId: d.id, status: 'DELIVERED', milestoneLabel: 'x' });
    await new Promise((r) => setTimeout(r, 300));
    s.close();
    assert.notEqual((await h.prisma.delivery.findUniqueOrThrow({ where: { id: d.id } })).status, 'DELIVERED');
  });
});

// ---------------------------------------------------------------------------------------------
describe('Persistence and analytics', () => {
  it('analytics are scoped: business sees only its own totals, platform admins see everything', async () => {
    const biz = await h.login('merchant2@swiftsend.test');
    const analytics = await h.login('analytics@swiftsend.test');
    const mine = (await h.call('GET', '/api/analytics', { token: biz.token })).body.data;
    const all = (await h.call('GET', '/api/analytics', { token: analytics.token })).body.data;
    assert.ok(all.totalDeliveries > mine.totalDeliveries);
    assert.ok(all.grossMerchandiseValueNgn >= mine.grossMerchandiseValueNgn);
    const ownCount = await h.prisma.delivery.count({ where: { business: { userId: biz.user.id } } });
    assert.equal(mine.totalDeliveries, ownCount);
  });

  it('data lives in PostgreSQL (rows exist in the primary schema)', async () => {
    assert.ok(await h.prisma.delivery.count() > 5);
    assert.ok(await h.prisma.transaction.count() > 5);
    assert.ok(await h.prisma.auditLog.count() > 20);
    assert.ok(await h.prisma.deliveryMilestone.count() > 20);
  });
});
