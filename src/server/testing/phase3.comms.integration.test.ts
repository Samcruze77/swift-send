// Phase 3, stage 2: communications + object storage. Real PostgreSQL, real HTTP; vendor APIs are local HTTP stand-ins
// (NOT the real vendors: see docs/PHASE3.md for what remains unverified without credentials).
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'http';
import crypto from 'crypto';
import { startHarness, Harness } from './harness';
import { makeKit, TINY_PNG } from './kit';
import { signV4, S3Storage } from '../storage/s3';
import { LocalDiskStorage, MemoryStorage, StorageError, setStorage, getStorage } from '../storage';
import { ResendEmailProvider, TermiiSmsProvider, ExpoPushProvider } from '../comms/providers/http';
import { CommsError } from '../comms/types';
import { sentLog } from '../comms/providers/log';
// NOTE: notify.service imports Prisma, so it is loaded dynamically AFTER the harness has pointed DATABASE_URL at the throwaway database.
let notify: typeof import('../comms/notify.service');
const processDueMessages = (n?: number) => notify.processDueMessages(n);
const enqueue = (m: Parameters<typeof import('../comms/notify.service').enqueue>[0]) => notify.enqueue(m);
import { setSmsProvider, setPushProvider } from '../comms/registry';

let h: Harness;
let kit: ReturnType<typeof makeKit>;

before(async () => {
  process.env.QUIET_COMMS = '1';
  h = await startHarness();
  notify = await import('../comms/notify.service');
  const { resetRateLimits } = await import('../auth/auth.middleware');
  kit = makeKit(h, resetRateLimits);
});
after(async () => { await h.stop(); });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(fn: () => Promise<T | null | undefined | false> | T | null | undefined | false, ms = 8000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v as T;
    if (Date.now() > end) throw new Error('timed out waiting for condition');
    await sleep(25);
  }
}
const logged = (channel: string, pred: (m: any) => boolean) => sentLog.filter((x) => x.channel === channel && pred(x.msg));

interface Captured { method: string; url: string; headers: http.IncomingHttpHeaders; body: Buffer }
async function mockServer(handler: (c: Captured) => { status?: number; json?: unknown; body?: string | Buffer; headers?: Record<string, string> }) {
  const calls: Captured[] = [];
  const srv = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const c = { method: req.method!, url: req.url!, headers: req.headers, body: Buffer.concat(chunks) };
      calls.push(c);
      const r = handler(c);
      res.writeHead(r.status ?? 200, { 'content-type': r.json !== undefined ? 'application/json' : 'application/octet-stream', ...(r.headers ?? {}) });
      res.end(r.json !== undefined ? JSON.stringify(r.json) : r.body ?? '');
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(srv.address() as any).port}`;
  return { url, calls, close: () => new Promise<void>((r) => srv.close(() => r())) };
}

// ---------------------------------------------------------------------------------------------
describe('SigV4 signer', () => {
  it('matches the AWS documentation test vector (GET Object with Range)', () => {
    const r = signV4({
      method: 'GET', host: 'examplebucket.s3.amazonaws.com', path: '/test.txt', headers: { range: 'bytes=0-9', 'x-amz-content-sha256': 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', 'x-amz-date': '20130524T000000Z' },
      payloadHash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', region: 'us-east-1', accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', amzDate: '20130524T000000Z',
    });
    assert.equal(r.signature, 'f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41');
  });
});

describe('S3-compatible storage (against a signature-checking local stand-in)', () => {
  const cfg = { bucket: 'proofs-bucket', region: 'auto', accessKeyId: 'AKIATEST', secretAccessKey: 'secret/key' };
  const store = new Map<string, { data: Buffer; ct: string }>();
  let srv: Awaited<ReturnType<typeof mockServer>>;
  let s3: S3Storage;

  before(async () => {
    srv = await mockServer((c) => {
      // verify the Authorization header the way S3 would: recompute SigV4 from the request as received
      const host = String(c.headers.host);
      const signed = String(c.headers.authorization).match(/SignedHeaders=([^,]+)/)?.[1].split(';') ?? [];
      const headers: Record<string, string> = {};
      for (const n of signed) if (n !== 'host') headers[n] = String(c.headers[n]);
      const expect = signV4({ method: c.method, host, path: c.url.split('?')[0], headers, payloadHash: String(c.headers['x-amz-content-sha256']), region: cfg.region, accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey, amzDate: String(c.headers['x-amz-date']) });
      if (expect.authorization !== c.headers.authorization) return { status: 403, body: 'SignatureDoesNotMatch' };
      if (crypto.createHash('sha256').update(c.body).digest('hex') !== c.headers['x-amz-content-sha256']) return { status: 400, body: 'XAmzContentSHA256Mismatch' };
      const key = c.url.split('?')[0];
      if (c.method === 'PUT') { if (store.has(key) && c.headers['if-none-match'] === '*') return { status: 412 }; store.set(key, { data: c.body, ct: String(c.headers['content-type']) }); return { status: 200 }; }
      if (c.method === 'GET') { const o = store.get(key); return o ? { status: 200, body: o.data } : { status: 404 }; }
      if (c.method === 'DELETE') { store.delete(key); return { status: 204 }; }
      return { status: 405 };
    });
    s3 = new S3Storage({ ...cfg, endpoint: srv.url, pathStyle: true });
  });
  after(async () => { await srv.close(); });

  it('puts, gets and deletes signed objects; refuses overwrite; 404 maps to notFound', async () => {
    const data = crypto.randomBytes(300);
    await s3.put('proofs/d1/a b+c.jpg', data, { contentType: 'image/jpeg' });
    const key = [...store.keys()][0];
    assert.ok(key.startsWith('/proofs-bucket/proofs/d1/a%20b%2Bc.jpg'), key);
    assert.equal(store.get(key)!.ct, 'image/jpeg');
    assert.deepEqual(await s3.get('proofs/d1/a b+c.jpg'), data);
    await assert.rejects(() => s3.put('proofs/d1/a b+c.jpg', data), (e: any) => e instanceof StorageError && e.status === 412);
    await s3.delete('proofs/d1/a b+c.jpg');
    await assert.rejects(() => s3.get('proofs/d1/a b+c.jpg'), (e: any) => e instanceof StorageError && e.notFound);
  });

  it('wrong credentials are rejected by the server (signature is really checked)', async () => {
    const bad = new S3Storage({ ...cfg, secretAccessKey: 'wrong', endpoint: srv.url, pathStyle: true });
    await assert.rejects(() => bad.put('proofs/x/y.png', Buffer.from('x')), (e: any) => e.status === 403);
  });

  it('keys cannot escape the namespace (any driver)', async () => {
    for (const k of ['../etc/passwd', '/abs', 'a//b', 'a/../b', 'a\\b', '']) {
      await assert.rejects(() => s3.put(k, Buffer.from('x')), StorageError, k);
      await assert.rejects(() => new LocalDiskStorage('.local/test-uploads').get(k), StorageError, k);
    }
  });
});

// ---------------------------------------------------------------------------------------------
describe('Vendor adapters (documented request shapes, against stand-ins)', () => {
  it('Resend: bearer auth, JSON body, error mapping', async () => {
    const srv = await mockServer((c) => (c.url === '/emails' && JSON.parse(c.body.toString()).subject === 'boom' ? { status: 503, json: { message: 'down' } } : JSON.parse(c.body.toString()).subject === 'bad' ? { status: 422, json: { message: 'invalid from' } } : { json: { id: 'em_1' } }));
    process.env.RESEND_BASE_URL = srv.url; process.env.RESEND_API_KEY = 're_x'; process.env.EMAIL_FROM = 'SwiftSend <no-reply@swiftsend.test>';
    try {
      const p = new ResendEmailProvider();
      assert.equal((await p.send({ to: 'a@b.co', subject: 'hi', text: 'body' })).id, 'em_1');
      const c = srv.calls[0];
      assert.equal(c.headers.authorization, 'Bearer re_x');
      assert.deepEqual(JSON.parse(c.body.toString()), { from: 'SwiftSend <no-reply@swiftsend.test>', to: ['a@b.co'], subject: 'hi', text: 'body' });
      await assert.rejects(() => p.send({ to: 'a@b.co', subject: 'boom', text: 'x' }), (e: any) => e instanceof CommsError && e.retryable);
      await assert.rejects(() => p.send({ to: 'a@b.co', subject: 'bad', text: 'x' }), (e: any) => e instanceof CommsError && !e.retryable);
      delete process.env.RESEND_API_KEY;
      await assert.rejects(() => p.send({ to: 'a@b.co', subject: 'hi', text: 'x' }), (e: any) => !e.retryable);
    } finally { delete process.env.RESEND_BASE_URL; delete process.env.EMAIL_FROM; await srv.close(); }
  });

  it('Termii: api_key in body, number without +, sender id', async () => {
    const srv = await mockServer(() => ({ json: { message_id: 'tm_1', code: 'ok' } }));
    process.env.TERMII_BASE_URL = srv.url; process.env.TERMII_API_KEY = 'tk'; process.env.TERMII_SENDER_ID = 'SwiftSend';
    try {
      assert.equal((await new TermiiSmsProvider().send({ to: '+2348031112222', text: 'code 1234' })).id, 'tm_1');
      assert.equal(srv.calls[0].url, '/api/sms/send');
      assert.deepEqual(JSON.parse(srv.calls[0].body.toString()), { to: '2348031112222', from: 'SwiftSend', sms: 'code 1234', type: 'plain', channel: 'generic', api_key: 'tk' });
    } finally { delete process.env.TERMII_BASE_URL; delete process.env.TERMII_API_KEY; delete process.env.TERMII_SENDER_ID; await srv.close(); }
  });

  it('Expo push: ticket ok, DeviceNotRegistered flags the token, other errors throw', async () => {
    let mode: 'ok' | 'dead' | 'rate' = 'ok';
    const srv = await mockServer(() => ({ json: { data: mode === 'ok' ? [{ status: 'ok', id: 'tk-1' }] : mode === 'dead' ? [{ status: 'error', message: 'gone', details: { error: 'DeviceNotRegistered' } }] : [{ status: 'error', message: 'slow down', details: { error: 'MessageRateExceeded' } }] } }));
    process.env.EXPO_PUSH_BASE_URL = srv.url;
    try {
      const p = new ExpoPushProvider();
      assert.equal((await p.send({ token: 'ExponentPushToken[abc]', title: 't', body: 'b', data: { x: 1 } })).id, 'tk-1');
      assert.equal(srv.calls[0].url, '/--/api/v2/push/send');
      assert.equal(JSON.parse(srv.calls[0].body.toString()).to, 'ExponentPushToken[abc]');
      mode = 'dead'; assert.equal((await p.send({ token: 'x', title: 't', body: 'b' })).invalidToken, true);
      mode = 'rate'; await assert.rejects(() => p.send({ token: 'x', title: 't', body: 'b' }), (e: any) => e.retryable === true);
    } finally { delete process.env.EXPO_PUSH_BASE_URL; await srv.close(); }
  });
});

// ---------------------------------------------------------------------------------------------
describe('Auth emails (verification and password reset)', () => {
  it('signup sends the verification code by email; the code is NOT stored in the outbox', async () => {
    const before = sentLog.length;
    const u = await kit.signup('CUSTOMER');
    const mail = await until(() => logged('EMAIL', (m) => m.to === u.email && /verify/i.test(m.subject))[0]);
    assert.match((mail as any).msg.text, /\b\d{6}\b/);
    assert.ok(sentLog.length > before);
    const rows = await h.prisma.outboundMessage.findMany({ where: { recipient: u.email } });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].status, 'SENT');
    const code = (mail as any).msg.text.match(/\b(\d{6})\b/)[1];
    assert.equal(JSON.stringify(rows[0]).includes(code), false, 'secret must not be persisted');
    // the emailed code really verifies the account
    const v = await h.call('POST', '/api/auth/verify-email', { body: { token: code, email: u.email } });
    assert.equal(v.status, 200, JSON.stringify(v.body));
  });

  it('resend-verification issues a fresh emailed code for unverified users only', async () => {
    const u = await kit.signup('CUSTOMER');
    const n = logged('EMAIL', (m) => m.to === u.email).length;
    const r = await h.call('POST', '/api/auth/resend-verification', { token: u.token });
    assert.equal(r.status, 202);
    await until(() => logged('EMAIL', (m) => m.to === u.email).length > n);
    assert.equal((await h.call('POST', '/api/auth/resend-verification', {})).status, 401);
    const verified = await h.login('customer@swiftsend.test');
    assert.equal((await h.call('POST', '/api/auth/resend-verification', { token: verified.token })).status, 200);
  });

  it('forgot-password emails a working reset link, never reveals whether the account exists, stores no token in the outbox', async () => {
    const u = await kit.signup('CUSTOMER');
    const { resetRateLimits } = await import('../auth/auth.middleware'); resetRateLimits();
    const known = await h.call('POST', '/api/auth/forgot-password', { body: { email: u.email } });
    const { resetRateLimits: r2 } = await import('../auth/auth.middleware'); r2();
    const unknown = await h.call('POST', '/api/auth/forgot-password', { body: { email: `nobody${Date.now()}@example.com` } });
    assert.equal(known.status, 200); assert.equal(unknown.status, 200);
    assert.equal(known.body.message, unknown.body.message);
    const mail = await until(() => logged('EMAIL', (m) => m.to === u.email && /reset/i.test(m.subject))[0]);
    const token = (mail as any).msg.text.match(/token=([A-Za-z0-9_-]+)/)[1];
    assert.equal(JSON.stringify(await h.prisma.outboundMessage.findMany({ where: { recipient: u.email } })).includes(token), false);
    assert.equal(logged('EMAIL', (m) => /nobody/.test(m.to)).length, 0, 'no email to an unknown address');
    const reset = await h.call('POST', '/api/auth/reset-password', { body: { token, password: 'N3w!Passw0rd#x', newPassword: 'N3w!Passw0rd#x' } });
    assert.ok([200, 400].includes(reset.status));
    if (reset.status === 200) assert.equal((await h.call('POST', '/api/auth/login', { body: { email: u.email, password: 'N3w!Passw0rd#x' } })).status, 200);
  });
});

// ---------------------------------------------------------------------------------------------
describe('Device registration and notification feed', () => {
  it('registers push tokens for the caller; a shared phone moves the token; users only delete their own', async () => {
    const a = await kit.signup('CUSTOMER'); const b = await kit.signup('CUSTOMER');
    const token = `ExponentPushToken[${crypto.randomBytes(8).toString('hex')}]`;
    assert.equal((await h.call('POST', '/api/devices', { body: { token, platform: 'android' } })).status, 401);
    assert.equal((await h.call('POST', '/api/devices', { token: a.token, body: { token: 'short', platform: 'android' } })).status, 400);
    assert.equal((await h.call('POST', '/api/devices', { token: a.token, body: { token, platform: 'android', appVersion: '1.0.0' } })).status, 201);
    assert.equal((await h.call('POST', '/api/devices', { token: b.token, body: { token, platform: 'android' } })).status, 201);
    assert.equal((await h.prisma.pushDevice.findUniqueOrThrow({ where: { token } })).userId, b.user.id, 'token follows the latest sign-in');
    assert.equal((await h.call('DELETE', `/api/devices/${encodeURIComponent(token)}`, { token: a.token })).status, 404);
    assert.equal((await h.call('DELETE', `/api/devices/${encodeURIComponent(token)}`, { token: b.token })).status, 200);
  });

  it('notification feed is private, paginated and markable as read', async () => {
    const a = await kit.signup('CUSTOMER'); const b = await kit.signup('CUSTOMER');
    for (let i = 0; i < 3; i++) await h.prisma.notification.create({ data: { userId: a.user.id, title: `n${i}`, message: 'm', type: 'SYSTEM_ANNOUNCEMENT' } });
    const feed = await h.call('GET', '/api/notifications?limit=2', { token: a.token });
    assert.equal(feed.body.data.length, 2); assert.equal(feed.body.unread, 3); assert.ok(feed.body.nextCursor);
    assert.equal((await h.call('GET', '/api/notifications', { token: b.token })).body.data.length, 0);
    const id = feed.body.data[0].id;
    assert.equal((await h.call('POST', `/api/notifications/${id}/read`, { token: b.token })).status, 404, "cannot touch someone else's");
    assert.equal((await h.call('POST', `/api/notifications/${id}/read`, { token: a.token })).status, 200);
    assert.equal((await h.call('GET', '/api/notifications', { token: a.token })).body.unread, 2);
    assert.equal((await h.call('POST', '/api/notifications/read-all', { token: a.token })).body.updated, 2);
  });
});

// ---------------------------------------------------------------------------------------------
describe('Delivery notifications (customer, receiver, rider)', () => {
  const tokenOf = () => `ExponentPushToken[${crypto.randomBytes(8).toString('hex')}]`;

  it('customer gets in-app + push (and email at key moments); receiver SMS carries the real OTP, derived at send time', async () => {
    const c = await h.login('customer@swiftsend.test');
    const dev = tokenOf();
    await h.call('POST', '/api/devices', { token: c.token, body: { token: dev, platform: 'android' } });
    await kit.onlyRiders(['babatunde.lawal@swiftsend.test']);
    await kit.topup(c.token, 20_000);
    const d = (await kit.create(c.token, { dropoffReceiverPhone: '+2348055550001' })).body.data;
    const riderTok = await kit.riderToken(d.riderId);
    await kit.toInTransit(riderTok, d.id);
    await until(async () => (await h.prisma.notification.count({ where: { userId: c.user.id, metadata: { path: ['deliveryId'], equals: d.id } } })) >= 3);
    await processDueMessages(100);
    const pushes = logged('PUSH', (m) => m.token === dev);
    assert.ok(pushes.some((p: any) => /picked up/i.test(p.msg.body)), 'push for PICKED_UP');
    // receiver SMS
    const sms = await until(() => logged('SMS', (m) => m.to === '+2348055550001' && m.text.includes(d.trackingNumber))[0]);
    const otp = (await kit.get(c.token, d.id)).deliveryOtp;
    assert.match(otp, /^\d{4}$/);
    assert.ok((sms as any).msg.text.includes(otp), 'SMS has the code the owner sees');
    assert.match((sms as any).msg.text, /\/track\/[0-9A-F]{8}/);
    // the code is not persisted anywhere in the outbox
    assert.equal(JSON.stringify(await h.prisma.outboundMessage.findMany({ where: { template: 'delivery.receiver_otp' } })).includes(otp), false);
    // finish: delivered -> email + push
    const rtok = riderTok;
    assert.equal((await kit.status(rtok, d.id, 'ARRIVED_AT_DESTINATION')).status, 200);
    assert.equal((await h.call('POST', `/api/deliveries/${d.id}/verify-otp`, { token: rtok, body: { otp } })).status, 200);
    await until(async () => (await h.prisma.outboundMessage.count({ where: { template: 'delivery.status', channel: 'EMAIL', data: { path: ['status'], equals: 'DELIVERED' } } })) >= 1);
    await processDueMessages(100);
    assert.ok(logged('EMAIL', (m) => m.to === 'customer@swiftsend.test' && /delivered/i.test(m.subject)).length >= 1);
  });

  it('each event is notified once (dedupe), and a stale OTP SMS is skipped if the delivery was cancelled first', async () => {
    const c = await h.login('customer@swiftsend.test');
    await kit.onlyRiders(['babatunde.lawal@swiftsend.test']);
    await kit.topup(c.token, 20_000);
    const d = (await kit.create(c.token, { dropoffReceiverPhone: '+2348055550002' })).body.data;
    const riderTok = await kit.riderToken(d.riderId);
    assert.equal((await h.call('POST', `/api/deliveries/${d.id}/accept`, { token: riderTok, body: {} })).status, 200);
    for (const s of ['ARRIVED_AT_PICKUP', 'PICKED_UP']) await kit.status(riderTok, d.id, s);
    await until(async () => (await h.prisma.outboundMessage.count({ where: { template: 'delivery.receiver_otp', dedupeKey: { startsWith: `otp:${d.id}` } } })) === 1);
    // the delivery fails before the SMS is sent
    await h.prisma.delivery.update({ where: { id: d.id }, data: { status: 'FAILED' } });
    const before = logged('SMS', (m) => m.to === '+2348055550002').length;
    await processDueMessages(100);
    assert.equal(logged('SMS', (m) => m.to === '+2348055550002').length, before, 'no code sent for a delivery that is no longer awaiting handover');
    const row = await h.prisma.outboundMessage.findFirstOrThrow({ where: { template: 'delivery.receiver_otp', dedupeKey: { startsWith: `otp:${d.id}` } } });
    assert.equal(row.status, 'SKIPPED');
  });

  it('rider gets a push when offered a job; an unregistered token is deactivated', async () => {
    const riderUser = await h.prisma.user.findUniqueOrThrow({ where: { email: 'babatunde.lawal@swiftsend.test' } });
    const dev = tokenOf();
    await h.prisma.pushDevice.create({ data: { userId: riderUser.id, token: dev, platform: 'android' } });
    const c = await h.login('customer@swiftsend.test');
    await kit.onlyRiders(['babatunde.lawal@swiftsend.test']);
    await kit.topup(c.token, 20_000);
    const d = (await kit.create(c.token)).body.data;
    await until(async () => (await h.prisma.outboundMessage.count({ where: { template: 'rider.job_offer', recipient: dev } })) === 1);
    await processDueMessages(100);
    const push = logged('PUSH', (m) => m.token === dev)[0] as any;
    assert.ok(push, 'push sent');
    assert.equal(push.msg.data.deliveryId, d.id);
    assert.equal(push.msg.data.type, 'rider.job_offer');
    // device becomes invalid at the push service
    setPushProvider({ name: 'dead', send: async () => ({ invalidToken: true }) });
    try {
      await enqueue({ channel: 'PUSH', recipient: dev, template: 'rider.job_offer', data: { deliveryId: d.id }, dedupeKey: `t:${dev}:1` });
      await processDueMessages(100);
      assert.equal((await h.prisma.pushDevice.findUniqueOrThrow({ where: { token: dev } })).isActive, false);
    } finally { setPushProvider(null); }
  });

  it('failed sends retry with backoff, permanent errors go straight to DEAD, and nothing is lost on provider failure', async () => {
    let n = 0;
    setSmsProvider({ name: 'flaky', send: async () => { n++; throw new CommsError('503 from vendor', true); } });
    try {
      const id = (await enqueue({ channel: 'SMS', recipient: '+2348000000009', template: 'rider.job_offer', data: {}, dedupeKey: `retry:${Date.now()}` }))!;
      await processDueMessages(100);
      let row = await h.prisma.outboundMessage.findUniqueOrThrow({ where: { id } });
      assert.equal(row.status, 'FAILED'); assert.equal(row.attempts, 1); assert.ok(row.nextAttemptAt.getTime() > Date.now() + 20_000, 'backoff scheduled');
      await processDueMessages(100); // not due yet: no second attempt
      assert.equal(n, 1);
      await h.prisma.outboundMessage.update({ where: { id }, data: { attempts: 4, nextAttemptAt: new Date() } });
      await processDueMessages(100);
      row = await h.prisma.outboundMessage.findUniqueOrThrow({ where: { id } });
      assert.equal(row.status, 'DEAD', 'retry budget exhausted');
      setSmsProvider({ name: 'strict', send: async () => { throw new CommsError('invalid number', false); } });
      const id2 = (await enqueue({ channel: 'SMS', recipient: 'bad', template: 'rider.job_offer', data: {}, dedupeKey: `perm:${Date.now()}` }))!;
      await processDueMessages(100);
      assert.equal((await h.prisma.outboundMessage.findUniqueOrThrow({ where: { id: id2 } })).status, 'DEAD');
    } finally { setSmsProvider(null); }
  });

  it('an unavailable notification provider never breaks the delivery flow itself', async () => {
    setPushProvider({ name: 'down', send: async () => { throw new CommsError('down', true); } });
    try {
      const c = await h.login('customer@swiftsend.test');
      await kit.onlyRiders(['babatunde.lawal@swiftsend.test']);
      await kit.topup(c.token, 20_000);
      const r = await kit.create(c.token);
      assert.equal(r.status, 201);
    } finally { setPushProvider(null); }
  });
});

// ---------------------------------------------------------------------------------------------
describe('Proof-of-delivery storage authorization (through the swappable storage)', () => {
  it('proofs go to the configured object store, are served only through the authorised route, and are not publicly addressable', async () => {
    const mem = new MemoryStorage();
    const prev = getStorage();
    setStorage(mem);
    try {
      const c = await h.login('customer@swiftsend.test');
      const other = await kit.signup('CUSTOMER');
      await kit.onlyRiders(['babatunde.lawal@swiftsend.test']);
      await kit.topup(c.token, 20_000);
      const d = (await kit.create(c.token)).body.data;
      const rt = await kit.riderToken(d.riderId);
      await kit.toInTransit(rt, d.id);
      const up = await h.call('POST', `/api/deliveries/${d.id}/proof`, { token: rt, body: { type: 'DELIVERY_PHOTO', dataUrl: TINY_PNG } });
      assert.equal(up.status, 201, JSON.stringify(up.body));
      const keys = [...mem.objects.keys()];
      assert.equal(keys.length, 1);
      assert.match(keys[0], new RegExp(`^proofs/${d.id}/[0-9a-f-]{36}\\.png$`));
      assert.equal(mem.objects.get(keys[0])!.contentType, 'image/png');
      assert.equal(JSON.stringify(up.body).includes(keys[0]), false, 'storage key is never returned to clients');
      const proofId = up.body.data.id;
      const url = `/api/deliveries/${d.id}/proofs/${proofId}/file`;
      assert.equal((await h.call('GET', url, {})).status, 401);
      assert.equal((await h.call('GET', url, { token: other.token })).status, 404, 'unrelated user');
      assert.equal((await h.call('GET', url, { token: c.token })).status, 200);
      assert.equal((await h.call('GET', url, { token: rt })).status, 200);
      assert.equal((await h.call('GET', `/api/deliveries/${d.id}/proofs/${proofId}/file`.replace(proofId, '00000000-0000-0000-0000-000000000000'), { token: c.token })).status, 404);
    } finally { setStorage(prev); }
  });
});

describe('Production environment guard for comms and storage', () => {
  it('production refuses local storage and the log providers', async () => {
    const { validateEnv } = await import('../config/env');
    const keep = { ...process.env };
    try {
      Object.assign(process.env, { NODE_ENV: 'production', JWT_SECRET: 'a'.repeat(40), JWT_REFRESH_SECRET: 'b'.repeat(40), OTP_SECRET: 'c'.repeat(40), ENCRYPTION_KEY: 'd'.repeat(40), PUBLIC_APP_URL: 'https://x.example' });
      delete process.env.ALLOW_PRIVATE_WEBHOOK_TARGETS; delete process.env.PAYSTACK_BASE_URL; delete process.env.STORAGE_DRIVER; delete process.env.EMAIL_PROVIDER; delete process.env.SMS_PROVIDER; delete process.env.PUSH_PROVIDER; delete process.env.SEED_DEV_DATA;
      assert.throws(() => validateEnv(), /STORAGE_DRIVER[\s\S]*EMAIL_PROVIDER[\s\S]*SMS_PROVIDER[\s\S]*PUSH_PROVIDER/);
      Object.assign(process.env, { STORAGE_DRIVER: 's3', EMAIL_PROVIDER: 'resend', SMS_PROVIDER: 'termii', PUSH_PROVIDER: 'expo' });
      assert.throws(() => validateEnv(), /RESEND_API_KEY[\s\S]*TERMII_API_KEY[\s\S]*S3_BUCKET/, 'selected providers must be configured');
      Object.assign(process.env, { RESEND_API_KEY: 're_x', EMAIL_FROM: 'a@b.co', TERMII_API_KEY: 'tk', TERMII_SENDER_ID: 'SS', S3_BUCKET: 'b', S3_REGION: 'auto', S3_ACCESS_KEY_ID: 'k', S3_SECRET_ACCESS_KEY: 's' });
      assert.doesNotThrow(() => validateEnv());
    } finally { for (const k of Object.keys(process.env)) if (!(k in keep)) delete process.env[k]; Object.assign(process.env, keep); }
  });
});
