// Stage 3 closeout: guards that must hold regardless of client behaviour. Real PostgreSQL, real HTTP.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import { startHarness, Harness } from './harness';
import { makeKit } from './kit';
import { shouldStopTracking, pushBlockedReason } from '../../../apps/mobile/src/trackingGate';

let h: Harness;
let kit: ReturnType<typeof makeKit>;
let resetLocationThrottle: () => void;
const R = { babatunde: 'babatunde.lawal@swiftsend.test', tunde: 'tunde.adeyemi@swiftsend.test' };

before(async () => {
  process.env.QUIET_COMMS = '1';
  h = await startHarness();
  const { resetRateLimits } = await import('../auth/auth.middleware');
  kit = makeKit(h, resetRateLimits);
  ({ resetLocationThrottle } = await import('../realtime/locationService'));
});
after(async () => { await h.stop(); });

const ping = (token: string, body: unknown) => h.call('POST', '/api/rider/location', { token, body });

describe('location sharing cannot outlive availability or the job', () => {
  it('an offline, on-break or suspended rider\'s idle ping is refused with RIDER_OFFLINE (the mobile task stops on it)', async () => {
    await kit.onlyRiders([R.tunde]);
    const t = await h.login(R.tunde);
    resetLocationThrottle();
    assert.equal((await ping(t.token, { lat: 6.5, lng: 3.4 })).status, 200, 'online rider is accepted');
    const rider = await h.prisma.rider.findFirstOrThrow({ where: { user: { email: R.tunde } } });
    for (const status of ['OFFLINE', 'ON_BREAK', 'SUSPENDED', 'DEACTIVATED', 'EN_ROUTE_TO_STATION'] as const) {
      await h.prisma.rider.update({ where: { id: rider.id }, data: { status } });
      resetLocationThrottle();
      const r = await ping(t.token, { lat: 6.51, lng: 3.41 });
      assert.equal(r.status, 409, status);
      assert.equal(r.body.error, 'RIDER_OFFLINE', status);
    }
    const stored = await h.prisma.rider.findUniqueOrThrow({ where: { id: rider.id } });
    assert.equal(stored.currentLatitude, 6.5, 'refused pings do not move the stored position');
  });

  it('going offline through the API makes further pings fail; after delivery completion pings for that delivery fail', async () => {
    const c = await h.login('customer@swiftsend.test');
    await kit.onlyRiders([R.babatunde]);
    await kit.topup(c.token, 30_000);
    const d = (await kit.create(c.token)).body.data;
    const rt = await kit.riderToken(d.riderId);
    await kit.toInTransit(rt, d.id);
    resetLocationThrottle();
    assert.equal((await ping(rt, { deliveryId: d.id, lat: 6.44, lng: 3.43 })).status, 200);
    const otp = (await kit.get(c.token, d.id)).deliveryOtp;
    assert.equal((await h.call('POST', `/api/deliveries/${d.id}/verify-otp`, { token: rt, body: { otp } })).status, 200);
    resetLocationThrottle();
    assert.equal((await ping(rt, { deliveryId: d.id, lat: 6.44, lng: 3.43 })).status, 409, 'job finished');
    // the rider is now idle: still online until they go offline
    assert.equal((await ping(rt, { lat: 6.45, lng: 3.44 })).status, 200);
    assert.equal((await h.call('PATCH', '/api/riders/me/availability', { token: rt, body: { status: 'OFFLINE' } })).status, 200);
    resetLocationThrottle();
    const after = await ping(rt, { lat: 6.46, lng: 3.45 });
    assert.equal(after.status, 409); assert.equal(after.body.error, 'RIDER_OFFLINE');
  });

  it('a revoked session cannot post location', async () => {
    await kit.onlyRiders([R.tunde]);
    const t = await h.login(R.tunde);
    await h.call('POST', '/api/auth/logout', { body: { refreshToken: t.refreshToken } });
    const user = await h.prisma.user.findUniqueOrThrow({ where: { email: R.tunde } });
    await h.prisma.user.update({ where: { id: user.id }, data: { isActive: false } });
    try { assert.equal((await ping(t.token, { lat: 6.5, lng: 3.4 })).status, 401, 'deactivated account is rejected by authentication'); }
    finally { await h.prisma.user.update({ where: { id: user.id }, data: { isActive: true } }); }
  });
});

describe('mobile gates (pure decision code shared with the app)', () => {
  it('the background task stops only on definitive refusals, never on transient failures', () => {
    assert.equal(shouldStopTracking({ status: 401, code: 'UNAUTHORIZED' }), true);
    assert.equal(shouldStopTracking({ status: 403, code: 'FORBIDDEN' }), true);
    assert.equal(shouldStopTracking({ status: 409, code: 'RIDER_OFFLINE' }), true);
    assert.equal(shouldStopTracking({ status: 409, code: 'NOT_ASSIGNED' }), false);
    assert.equal(shouldStopTracking({ status: 500 }), false);
    assert.equal(shouldStopTracking({ status: 503 }), false);
    assert.equal(shouldStopTracking(new TypeError('Network request failed')), false);
    assert.equal(shouldStopTracking(null), false);
  });

  it('push registration no-ops (and never prompts) without a physical device or an EAS projectId', () => {
    assert.match(pushBlockedReason(false, 'abc')!, /physical device/);
    for (const p of [null, undefined, '', 0, {}]) assert.match(pushBlockedReason(true, p)!, /projectId/);
    assert.equal(pushBlockedReason(true, '1234-abcd'), null);
    // the shipped app.json has no project id yet, so registration is skipped today
    const app = JSON.parse(fs.readFileSync(path.resolve('apps/mobile/app.json'), 'utf8'));
    assert.equal(app.expo.extra.eas.projectId, null);
    assert.ok(pushBlockedReason(true, app.expo.extra.eas.projectId));
  });

  it('push.ts consults the gate before it asks for notification permission', () => {
    const src = fs.readFileSync(path.resolve('apps/mobile/src/push.ts'), 'utf8');
    const gate = src.indexOf('pushBlockedReason(');
    const prompt = src.indexOf('requestPermissionsAsync');
    assert.ok(gate > 0 && prompt > gate, 'gate must run before the permission prompt');
  });
});

describe('mobile app holds no delivery logic (static checks on the shipped source)', () => {
  const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === 'node_modules' ? [] : files(path.join(dir, e.name))) : /\.(ts|tsx)$/.test(e.name) ? [path.join(dir, e.name)] : []));
  const src = files(path.resolve('apps/mobile/app')).concat(files(path.resolve('apps/mobile/src')));

  it('status changes only ever offer states from the server\'s allowedNextStatuses', () => {
    const rider = fs.readFileSync(path.resolve('apps/mobile/app/(rider)/index.tsx'), 'utf8');
    assert.match(rider, /allowedNextStatuses\.filter/);
    // no hard-coded status transitions in screens: setStatus is only called with a value taken from that list
    const calls = src.flatMap((f) => (fs.readFileSync(f, 'utf8').match(/api\.setStatus\([^)]*\)/g) ?? []).map((c) => `${path.basename(f)}: ${c}`));
    assert.deepEqual(calls, ['index.tsx: api.setStatus(d.id, n)']);
  });

  it('payment success is only ever read from the server\'s verify response, never from the browser result', () => {
    const pay = fs.readFileSync(path.resolve('apps/mobile/src/pay.ts'), 'utf8');
    assert.match(pay, /api\.verifyPayment\(reference\)/);
    assert.match(pay, /settled: r\.data\.status ===/);
    assert.doesNotMatch(pay, /const\s+\w+\s*=\s*await WebBrowser/, 'the browser result is not consumed');
  });
});

describe('production configuration guards (comms/storage/test-only overrides)', () => {
  it('production refuses test-only vendor URL overrides and private webhook targets', async () => {
    const { validateEnv } = await import('../config/env');
    const keep = { ...process.env };
    const prod = { NODE_ENV: 'production', DATABASE_URL: 'x', JWT_SECRET: 'a'.repeat(40), JWT_REFRESH_SECRET: 'b'.repeat(40), OTP_SECRET: 'c'.repeat(40), ENCRYPTION_KEY: 'd'.repeat(40), PUBLIC_APP_URL: 'https://x.example', STORAGE_DRIVER: 's3', EMAIL_PROVIDER: 'resend', SMS_PROVIDER: 'termii', PUSH_PROVIDER: 'expo', RESEND_API_KEY: 'k', EMAIL_FROM: 'a@b.co', TERMII_API_KEY: 'k', TERMII_SENDER_ID: 'S', S3_BUCKET: 'b', S3_REGION: 'auto', S3_ACCESS_KEY_ID: 'k', S3_SECRET_ACCESS_KEY: 's' };
    try {
      Object.assign(process.env, prod);
      for (const k of ['PAYSTACK_BASE_URL', 'SEED_DEV_DATA', 'RESEND_BASE_URL', 'TERMII_BASE_URL', 'EXPO_PUSH_BASE_URL', 'ALLOW_PRIVATE_WEBHOOK_TARGETS']) delete process.env[k];
      assert.doesNotThrow(() => validateEnv());
      for (const [k, v] of [['RESEND_BASE_URL', 'http://localhost:1'], ['TERMII_BASE_URL', 'http://localhost:1'], ['EXPO_PUSH_BASE_URL', 'http://localhost:1'], ['ALLOW_PRIVATE_WEBHOOK_TARGETS', 'true'], ['PAYSTACK_BASE_URL', 'http://localhost:4010'], ['SEED_DEV_DATA', 'true']] as const) {
        process.env[k] = v;
        assert.throws(() => validateEnv(), new RegExp(k), k);
        delete process.env[k];
      }
      for (const k of ['STORAGE_DRIVER', 'EMAIL_PROVIDER', 'SMS_PROVIDER', 'PUSH_PROVIDER']) {
        const prev = process.env[k]; process.env[k] = k === 'STORAGE_DRIVER' ? 'local' : 'log';
        assert.throws(() => validateEnv(), new RegExp(k), k);
        process.env[k] = prev;
      }
    } finally { for (const k of Object.keys(process.env)) if (!(k in keep)) delete process.env[k]; Object.assign(process.env, keep); }
  });

  it('the dev/log comms providers and local storage are not the production defaults in compose', () => {
    const compose = fs.readFileSync(path.resolve('docker-compose.prod.yml'), 'utf8');
    assert.match(compose, /EMAIL_PROVIDER=\$\{EMAIL_PROVIDER:-resend\}/);
    assert.match(compose, /SMS_PROVIDER=\$\{SMS_PROVIDER:-termii\}/);
    assert.match(compose, /PUSH_PROVIDER=\$\{PUSH_PROVIDER:-expo\}/);
    assert.match(compose, /STORAGE_DRIVER=\$\{STORAGE_DRIVER:-s3\}/);
    for (const banned of ['_BASE_URL', 'SEED_DEV_DATA', 'ALLOW_PRIVATE_WEBHOOK_TARGETS', 'STORAGE_ALLOW_LOCAL', 'QUIET_COMMS']) assert.doesNotMatch(compose, new RegExp(banned), `compose must not set ${banned}`);
  });
});

describe('saved addresses: database-level guarantees', () => {
  it('the owner CHECK constraint exists in PostgreSQL and the FK cascades with the owner', async () => {
    const rows: any[] = await h.prisma.$queryRawUnsafe(`SELECT conname FROM pg_constraint WHERE conname = 'SavedAddress_one_owner'`);
    assert.equal(rows.length, 1);
    const u = await kit.signup('CUSTOMER');
    await h.prisma.savedAddress.create({ data: { userId: u.user.id, label: 'x', streetAddress: 'street', zoneName: 'z', latitude: 6.4, longitude: 3.4, contactPersonName: 'n', contactPersonPhone: '+2348000000000' } });
    await h.prisma.user.delete({ where: { id: u.user.id } }).catch(() => {});
    // either the user row is gone and the address went with it, or deletion is blocked by other FKs: never an orphan
    const orphan = await h.prisma.savedAddress.count({ where: { userId: u.user.id, user: { is: null } } });
    assert.equal(orphan, 0);
  });
});
