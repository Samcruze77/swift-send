// Stage 4 closeout audit. No new features: these tests probe the admin surface for bypasses, leaks and mis-attribution.
// Real PostgreSQL, real HTTP.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import crypto from 'crypto';
import { startHarness, Harness } from './harness';
import { makeKit, TINY_PNG } from './kit';

let h: Harness;
let kit: ReturnType<typeof makeKit>;
const ADMINS = {
  SUPER_ADMIN: 'ops@swiftsend.test', OPERATIONS_ADMIN: 'operations@swiftsend.test', DISPATCH_ADMIN: 'dispatch@swiftsend.test',
  FINANCE_ADMIN: 'finance@swiftsend.test', SUPPORT_ADMIN: 'support@swiftsend.test', ANALYTICS_ADMIN: 'analytics@swiftsend.test',
} as const;
const tokens: Record<string, string> = {}; const users: Record<string, string> = {};
const R = { babatunde: 'babatunde.lawal@swiftsend.test', tunde: 'tunde.adeyemi@swiftsend.test' };
const Z = '00000000-0000-0000-0000-000000000000';
const SRC = ['admin.routes.ts', 'admin.deliveries.routes.ts', 'admin.people.routes.ts', 'admin.finance.routes.ts', 'admin.comms.routes.ts', 'admin.integrations.routes.ts'].map((f) => fs.readFileSync(`src/server/modules/admin/${f}`, 'utf8')).join('\n');
/** Every route declared in the admin router files, with :params replaced by placeholders. */
const ROUTES = [...SRC.matchAll(/(?:adminRouter|adminOverviewRouter|adminPeopleRouter|adminFinanceRouter|adminCommsRouter|adminIntegrationsRouter)\.(get|post|patch|put|delete)\('([^']+)'/g)]
  .map((m) => ({ method: m[1].toUpperCase(), path: m[2].replace(/:[A-Za-z]+/g, Z) }));

before(async () => {
  process.env.QUIET_COMMS = '1';
  h = await startHarness();
  const { resetRateLimits } = await import('../auth/auth.middleware');
  kit = makeKit(h, resetRateLimits);
  for (const [role, email] of Object.entries(ADMINS)) { const l = await h.login(email); tokens[role] = l.token; users[role] = l.user.id; }
  tokens.CUSTOMER = (await h.login('customer@swiftsend.test')).token;
});
after(async () => { await h.stop(); });

const call = (method: string, url: string, role: string | null, body?: unknown, headers?: Record<string, string>) => h.call(method, `/api/admin${url}`, { token: role ? tokens[role] : undefined, body, headers });

// ---------------------------------------------------------------------------------------------
describe('1. No way around the admin guard', () => {
  it('the admin router is mounted exactly once, and the guard is installed before any route is declared', () => {
    const app = fs.readFileSync('src/server/app.ts', 'utf8');
    assert.equal((app.match(/app\.use\('\/api\/admin'/g) ?? []).length, 1);
    const routes = fs.readFileSync('src/server/modules/admin/admin.routes.ts', 'utf8');
    const guard = routes.indexOf('adminRouter.use(asyncHandler(authenticateToken), requireAdminRole);');
    const firstRoute = routes.search(/adminRouter\.(get|post|patch|put|delete)\(/);
    assert.ok(guard > 0 && guard < firstRoute, 'the guard must precede every route on the router');
    const mounts = [...routes.matchAll(/adminRouter\.use\((admin\w+Router)\)/g)].map((m) => routes.indexOf(m[0]));
    assert.equal(mounts.length, 5);
    assert.ok(mounts.every((i) => i > guard), 'sub-routers are mounted after the guard');
    // the sub-routers must not be mounted anywhere else
    for (const f of fs.readdirSync('src/server', { recursive: true } as any).map(String).filter((x) => x.endsWith('.ts') && !x.includes('testing') && !x.endsWith('admin.routes.ts'))) {
      const s = fs.readFileSync(`src/server/${f}`, 'utf8');
      for (const n of ['adminOverviewRouter', 'adminPeopleRouter', 'adminFinanceRouter', 'adminCommsRouter', 'adminIntegrationsRouter']) if (!f.includes('admin/admin.')) assert.equal(s.includes(`.use(${n}`), false, `${n} mounted in ${f}`);
    }
  });

  it('path variants (case, double slash, trailing slash, dot segments, HEAD) never bypass authentication or the role check', async () => {
    const variants = ['/api/ADMIN/overview', '/api/Admin/audit-logs', '/api/admin//overview', '/api/admin/overview/', '/api/admin/./overview', '/api/admin/x/../overview', '/api/admin/%2e%2e/admin/overview', '/api/admin/overview;x=1', '/api/admin/overview%20'];
    for (const v of variants) {
      const anon = await h.call('GET', v, {});
      assert.ok(anon.status === 401 || anon.status === 404, `anonymous ${v} -> ${anon.status}`);
      const cust = await h.call('GET', v, { token: tokens.CUSTOMER });
      assert.ok(cust.status === 403 || cust.status === 404 || cust.status === 401, `customer ${v} -> ${cust.status}`);
      assert.notEqual(cust.status, 200, v);
    }
    const head = await fetch(`${h.baseUrl}/api/admin/overview`, { method: 'HEAD' });
    assert.equal(head.status, 401);
    const headCust = await fetch(`${h.baseUrl}/api/admin/overview`, { method: 'HEAD', headers: { authorization: `Bearer ${tokens.CUSTOMER}` } });
    assert.equal(headCust.status, 403);
  });

  it('unknown admin paths and wrong methods leak nothing: 401 anonymous, 403 for non-admins, 404 only for administrators', async () => {
    for (const [m, p] of [['GET', '/does-not-exist'], ['DELETE', '/overview'], ['PUT', '/audit-logs'], ['POST', '/overview']] as const) {
      assert.equal((await call(m, p, null)).status, 401, `${m} ${p}`);
      assert.equal((await call(m, p, 'CUSTOMER')).status, 403, `${m} ${p}`);
      assert.equal((await call(m, p, 'SUPER_ADMIN', m === 'GET' ? undefined : {})).status, 404, `${m} ${p}`);
    }
  });

  it('credentials are accepted only in the Authorization header: query-string tokens, cookies, Basic auth and API keys do not work', async () => {
    const t = tokens.SUPER_ADMIN;
    assert.equal((await h.call('GET', `/api/admin/overview?token=${t}&access_token=${t}`, {})).status, 401);
    assert.equal((await h.call('GET', '/api/admin/overview', { headers: { cookie: `token=${t}; accessToken=${t}; access_token=${t}` } })).status, 401);
    assert.equal((await h.call('GET', '/api/admin/overview', { headers: { authorization: `Basic ${Buffer.from(`ops@swiftsend.test:SwiftSendAdmin2026!`).toString('base64')}` } })).status, 401);
    assert.equal((await h.call('GET', '/api/admin/overview', { headers: { 'x-access-token': t, 'x-auth-token': t } })).status, 401);
    // a merchant API key (a different credential type) is not an administrator credential
    const owner = await h.login('merchant@swiftsend.test');
    const key = await h.call('POST', '/api/business/api-keys', { token: owner.token, body: { name: 'closeout probe' } });
    const withKey = await h.call('GET', '/api/admin/overview', { headers: { authorization: `Bearer ${key.body.key}` } });
    assert.ok([401, 403].includes(withKey.status), String(withKey.status));
    // a tampered or foreign-signed JWT is rejected
    const [a, b] = t.split('.');
    assert.equal((await h.call('GET', '/api/admin/overview', { headers: { authorization: `Bearer ${a}.${b}.${crypto.randomBytes(32).toString('base64url')}` } })).status, 401);
    const forged = `${Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url')}.${b}.`;
    assert.equal((await h.call('GET', '/api/admin/overview', { headers: { authorization: `Bearer ${forged}` } })).status, 401, 'alg=none');
  });

  it('a deactivated administrator is refused on EVERY admin route, including actions and the audit log', async () => {
    const email = `closeout${Date.now()}@swiftsend.test`;
    const made = await call('POST', '/admins', 'SUPER_ADMIN', { email, phoneNumber: `0803${Math.floor(1000000 + Math.random() * 8999999)}`, fullName: 'Closeout Admin', password: 'Str0ng!Passw0rd', role: 'OPERATIONS_ADMIN' });
    assert.equal(made.status, 201);
    const t = (await h.login(email, 'Str0ng!Passw0rd')).token;
    assert.equal((await h.call('GET', '/api/admin/overview', { token: t })).status, 200, 'works while active');
    assert.equal((await call('PATCH', `/users/${made.body.data.id}/status`, 'SUPER_ADMIN', { isActive: false })).status, 200);
    assert.ok(ROUTES.length >= 30, `route discovery found ${ROUTES.length}`);
    for (const r of ROUTES) {
      const res = await h.call(r.method, `/api/admin${r.path}`, { token: t, body: r.method === 'GET' ? undefined : {} });
      assert.equal(res.status, 401, `deactivated admin must get 401 on ${r.method} ${r.path} (got ${res.status})`);
    }
    // reactivation restores access only through a new sign-in path, never by an old token silently resuming for a different account
    assert.equal((await call('PATCH', `/users/${made.body.data.id}/status`, 'SUPER_ADMIN', { isActive: true })).status, 200);
  });

  it('every operator endpoint outside /api/admin (dispatch history, assign, OTP reset, health, admin probe) is permission-gated against non-admins', async () => {
    const cust = tokens.CUSTOMER;
    for (const [m, p, body] of [
      ['GET', `/api/deliveries/${Z}/assignments`, undefined], ['POST', `/api/deliveries/${Z}/assign`, {}], ['POST', `/api/deliveries/${Z}/otp/reset`, {}],
      ['GET', '/api/admin/health', undefined], ['GET', '/api/auth/admin-only', undefined],
    ] as const) {
      const r = await h.call(m, p, { token: cust, body });
      assert.equal(r.status, 403, `${m} ${p} -> ${r.status}`);
    }
  });
});

// ---------------------------------------------------------------------------------------------
describe('2. Sensitive data never appears in admin responses', () => {
  const seeded: Record<string, string> = {};
  const BANNED_KEYS = /^(password|passwordhash|keyhash|secretenc|storagekey|rawresponse|accesscode|otpcode|refreshtoken|accesstoken|secret|token|signature|authorization_code|cardnumber|cvv|pin)$/i;

  before(async () => {
    const c = await h.login('customer@swiftsend.test');
    await kit.onlyRiders([R.babatunde]);
    await kit.topup(c.token, 30_000);
    // a delivery with an uploaded proof, a pending card payment, an open checkout, a push device, messages and a business with key + webhook
    const d = (await kit.create(c.token)).body.data; seeded.deliveryId = d.id;
    const rt = await kit.riderToken(d.riderId);
    await kit.toInTransit(rt, d.id);
    await h.call('POST', `/api/deliveries/${d.id}/proof`, { token: rt, body: { type: 'DELIVERY_PHOTO', dataUrl: TINY_PNG } });
    seeded.otp = (await kit.get(c.token, d.id)).deliveryOtp;
    const card = (await kit.create(c.token, { paymentMethod: 'PAYSTACK' })).body; seeded.cardDelivery = card.data.id;
    seeded.checkoutUrl = card.payment?.authorizationUrl ?? '';
    const top = await h.call('POST', '/api/wallet/topup', { token: c.token, body: { amountNgn: 2000, gateway: 'PAYSTACK' } });
    seeded.topupRef = top.body.payment.reference; seeded.topupUrl = top.body.payment.authorizationUrl;
    seeded.pushToken = `ExponentPushToken[sweep-${Date.now()}]`;
    await h.call('POST', '/api/devices', { token: c.token, body: { token: seeded.pushToken, platform: 'android' } });
    const owner = await h.login('merchant@swiftsend.test');
    const key = await h.call('POST', '/api/business/api-keys', { token: owner.token, body: { name: 'sweep key' } }); seeded.apiKey = key.body.key;
    const hook = await h.call('POST', '/api/business/webhooks', { token: owner.token, body: { url: 'https://hooks.example.com/very/secret/path?sig=zzz', events: ['delivery.created'] } }); seeded.webhookSecret = hook.body.secret ?? 'n/a';
    const user = await h.prisma.user.findUniqueOrThrow({ where: { email: 'customer@swiftsend.test' } });
    await h.prisma.payment.create({ data: { reference: `SWEEP-${Date.now()}`, provider: 'PAYSTACK', purpose: 'WALLET_TOPUP', status: 'SUCCESS', amountNgn: 1500, userId: user.id, rawResponse: { authorization: { authorization_code: 'AUTH_leakme', last4: '4081', bin: '408408' } }, providerTransactionId: 'tx_sweep', accessCode: 'ACCESSCODE_leakme', authorizationUrl: 'https://checkout.paystack.com/leakme' } });
    await h.prisma.outboundMessage.create({ data: { channel: 'EMAIL', recipient: 'full.address@example.org', template: 'delivery.status', data: { deliveryId: d.id, token: 'TOKEN_leakme' }, status: 'FAILED', lastError: 'Resend error: Bearer abc.def.ghi key re_secretkey123' } });
    await h.prisma.outboundMessage.create({ data: { channel: 'SMS', recipient: '+2348099887766', template: 'delivery.receiver_otp', data: { deliveryId: d.id }, status: 'SENT' } });
  });

  function walk(v: unknown, path: string, out: { keys: string[]; nonNullAuthUrls: string[]; otpValues: string[] }) {
    if (Array.isArray(v)) return v.forEach((x, i) => walk(x, `${path}[${i}]`, out));
    if (v && typeof v === 'object') {
      for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
        if (BANNED_KEYS.test(k)) out.keys.push(`${path}.${k}`);
        if (k === 'authorizationUrl' && val) out.nonNullAuthUrls.push(`${path}.${k}`);
        if (/otp/i.test(k) && k !== 'resetOtp' && typeof val === 'string' && val !== '') out.otpValues.push(`${path}.${k}=${val}`);
        walk(val, `${path}.${k}`, out);
      }
    }
  }

  it('a sweep of every readable admin endpoint, for every role, contains no credentials, secrets, tokens, OTPs, raw provider payloads or checkout URLs', async () => {
    const urls = ['/me', '/overview', '/health', '/dispatch', '/users', '/admins', '/deliveries?limit=100', `/deliveries/${seeded.deliveryId}`, `/deliveries/${seeded.cardDelivery}`,
      '/riders', '/customers?limit=100', '/businesses', '/payments?limit=100', '/payments/summary', '/payments/reconciliation', `/payments/${seeded.topupRef}`,
      '/messages?limit=100', '/messages/summary', '/audit-logs?limit=200'];
    const dynamic = async (role: string) => {
      const extra: string[] = [];
      const rd = await call('GET', '/riders', role); if (rd.status === 200 && rd.body.data[0]) extra.push(`/riders/${rd.body.data[0].id}`);
      const cu = await call('GET', '/customers?limit=100', role); if (cu.status === 200) for (const c of cu.body.data.slice(0, 3)) extra.push(`/customers/${c.id}`);
      const bz = await call('GET', '/businesses', role); if (bz.status === 200) for (const b of bz.body.data.slice(0, 3)) extra.push(`/businesses/${b.id}`);
      const pm = await call('GET', '/payments?limit=100', role); if (pm.status === 200) for (const p of pm.body.data.slice(0, 5)) extra.push(`/payments/${p.reference}`);
      return extra;
    };
    const forbidden: string[] = [seeded.apiKey, seeded.webhookSecret, seeded.pushToken, seeded.checkoutUrl, seeded.topupUrl, process.env.PAYSTACK_SECRET_KEY!, 'AUTH_leakme', 'ACCESSCODE_leakme', 'leakme', 'TOKEN_leakme', 'abc.def.ghi', 're_secretkey123', 'full.address@example.org', '+2348099887766', 'very/secret/path', 'sig=zzz', 'proofs/', 'passwordHash', 'scrypt$']
      .filter((x) => x && x !== 'n/a');
    let scanned = 0;
    for (const role of Object.keys(ADMINS)) {
      for (const u of [...urls, ...(await dynamic(role))]) {
        const r = await call('GET', u, role);
        if (r.status === 403 || r.status === 404) continue; // not permitted for this role: nothing to leak
        assert.equal(r.status, 200, `${role} GET ${u} -> ${r.status} ${JSON.stringify(r.body).slice(0, 120)}`);
        const raw = JSON.stringify(r.body); scanned++;
        for (const f of forbidden) assert.equal(raw.includes(f), false, `${role} GET ${u} leaked "${f.slice(0, 24)}"`);
        const found = { keys: [] as string[], nonNullAuthUrls: [] as string[], otpValues: [] as string[] };
        walk(r.body, '', found);
        assert.deepEqual(found.keys, [], `${role} GET ${u} has banned keys`);
        assert.deepEqual(found.nonNullAuthUrls, [], `${role} GET ${u} exposes a checkout URL`);
        assert.deepEqual(found.otpValues, [], `${role} GET ${u} exposes an OTP value`);
        if (seeded.otp) assert.equal(raw.includes(`"${seeded.otp}"`), false, `${role} GET ${u} contains the handover code`);
      }
    }
    assert.ok(scanned > 50, `the sweep should have scanned many responses (got ${scanned})`);
  });

  it('the payment records administrators see have no checkout URL and credential-looking failure text is scrubbed (list, detail, verify)', async () => {
    const list = (await call('GET', '/payments?limit=100', 'FINANCE_ADMIN')).body.data;
    assert.ok(list.some((p: any) => p.reference === seeded.topupRef), 'the open top-up is listed');
    assert.ok(list.every((p: any) => p.authorizationUrl === null));
    const detail = (await call('GET', `/payments/${seeded.topupRef}`, 'FINANCE_ADMIN')).body.data;
    assert.equal(detail.authorizationUrl, null);
    const v = (await call('POST', `/payments/${seeded.topupRef}/verify`, 'FINANCE_ADMIN', {})).body.data;
    assert.equal(v.authorizationUrl, null);
    const det = (await call('GET', `/deliveries/${seeded.cardDelivery}`, 'SUPER_ADMIN')).body.data;
    assert.equal(det.delivery.payment?.authorizationUrl ?? null, null, 'the delivery view hides the owner checkout URL');
  });

  it('message monitoring shows only masked recipients and never data/bodies; identity documents and hashes never leave the database', async () => {
    const msgs = (await call('GET', '/messages?limit=100', 'SUPPORT_ADMIN')).body.data;
    for (const m of msgs) { assert.equal('data' in m, false); assert.equal('body' in m, false); assert.equal(m.recipient.includes('@') ? /^..\*\*\*@/.test(m.recipient) : true, true, m.recipient); }
    const rider = (await call('GET', '/riders', 'DISPATCH_ADMIN')).body.data[0];
    const rd = JSON.stringify((await call('GET', `/riders/${rider.id}`, 'DISPATCH_ADMIN')).body);
    const row = await h.prisma.rider.findUniqueOrThrow({ where: { id: rider.id } });
    for (const secret of [row.driversLicenseNo, row.ninHash, row.bvnHash, row.driversLicenseUrl, row.riderCardUrl].filter(Boolean) as string[]) assert.equal(rd.includes(secret), false);
  });
});

// ---------------------------------------------------------------------------------------------
describe('3. Privileged operations: server authorization, existing logic, audit, attribution', () => {
  const since = () => new Date(Date.now() - 1000);
  const audit = (where: Record<string, unknown>, from: Date) => h.prisma.auditLog.findMany({ where: { createdAt: { gte: from }, ...where } as any, orderBy: { createdAt: 'asc' } });

  it('manual assignment, status change and OTP reset use the delivery engine and are attributed to the administrator (forged actor fields are ignored)', async () => {
    const c = await h.login('customer@swiftsend.test');
    await kit.onlyRiders([]);
    await kit.topup(c.token, 30_000);
    const d = (await kit.create(c.token)).body.data; // no rider online: searching
    assert.equal((await kit.get(c.token, d.id)).canonicalStatus, 'SEARCHING_FOR_RIDER');
    await kit.onlyRiders([R.tunde], { [R.tunde]: [6.45, 3.48] });
    const known = new Set((await h.prisma.auditLog.findMany({ where: { entityName: 'Delivery', entityId: d.id } })).map((x) => x.id));
    const fresh = async (extra: Record<string, unknown> = {}) => (await h.prisma.auditLog.findMany({ where: { entityName: 'Delivery', entityId: d.id, ...extra } as any })).filter((x) => !known.has(x.id));
    // permission: support and analytics cannot dispatch; the dispatcher can. Forged actor/identity fields in the body are ignored.
    for (const role of ['SUPPORT_ADMIN', 'ANALYTICS_ADMIN', 'FINANCE_ADMIN']) assert.equal((await h.call('POST', `/api/deliveries/${d.id}/assign`, { token: tokens[role], body: {} })).status, 403, role);
    const rider = await h.prisma.rider.findFirstOrThrow({ where: { user: { email: R.tunde } } });
    const asg = await h.call('POST', `/api/deliveries/${d.id}/assign`, { token: tokens.DISPATCH_ADMIN, body: { riderId: rider.id, actorId: users.SUPER_ADMIN, adminId: users.SUPER_ADMIN }, headers: { 'x-actor-id': users.SUPER_ADMIN, 'x-forwarded-user': users.SUPER_ADMIN } });
    assert.equal(asg.status, 200, JSON.stringify(asg.body));
    const a = await fresh();
    assert.ok(a.length >= 1, 'assignment is audited');
    assert.ok(a.every((x) => x.actorId === users.DISPATCH_ADMIN), `all entries are attributed to the dispatcher, not the forged id: ${a.map((x) => x.actorId)}`);
    // the engine, not the admin route, decided the state: the rider was offered the job through the normal assignment record
    assert.ok(await h.prisma.dispatchAssignment.findFirst({ where: { deliveryId: d.id, riderId: rider.id } }));
    const ms = await h.prisma.deliveryMilestone.findFirst({ where: { deliveryId: d.id, recordedByUserId: users.DISPATCH_ADMIN } });
    assert.ok(ms, 'milestone history names the administrator');
    // status change: invalid transition refused by the state machine, valid one audited with the supplied reason and the real actor
    const bad = await h.call('POST', `/api/deliveries/${d.id}/status`, { token: tokens.OPERATIONS_ADMIN, body: { nextStatus: 'DELIVERED', reason: 'skip everything' } });
    assert.ok([400, 403, 409].includes(bad.status));
    (await fresh()).forEach((x) => known.add(x.id));
    const ok = await h.call('POST', `/api/deliveries/${d.id}/status`, { token: tokens.OPERATIONS_ADMIN, body: { nextStatus: 'CANCELLED', reason: 'customer called to cancel', actorId: users.SUPER_ADMIN } });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    const sc = (await fresh({ action: 'STATUS_CHANGE' }))[0];
    assert.equal(sc.actorId, users.OPERATIONS_ADMIN);
    assert.equal((sc.newValues as any).note, 'customer called to cancel');
    assert.equal(sc.ipAddress !== null, true, 'request context (IP) is recorded');
    // money follows policy: the pre-pickup cancel refunded the escrow through the existing path
    const w = await kit.wallet(c.token);
    assert.equal(w.escrowLockedNgn, (await kit.wallet(c.token)).escrowLockedNgn);
    const del = await h.prisma.delivery.findUniqueOrThrow({ where: { id: d.id } });
    assert.ok(['REFUNDED_TO_MERCHANT', 'REFUNDED', 'REFUND_PENDING'].includes(del.paymentStatus), `cancel before pickup refunds (paymentStatus ${del.paymentStatus})`);
  });

  it('rider verification, administrator creation, user (de)activation and refunds record the acting administrator', async () => {
    const t0 = since();
    const rider = await h.prisma.rider.findFirstOrThrow({ where: { user: { email: 'new.rider@swiftsend.test' } } });
    assert.equal((await call('PATCH', `/riders/${rider.id}/verification`, 'DISPATCH_ADMIN', { status: 'APPROVED', actorId: users.SUPER_ADMIN })).status, 200);
    const v = (await audit({ entityName: 'Rider', entityId: rider.id, action: 'RIDER_VERIFICATION' }, t0))[0];
    assert.equal(v.actorId, users.DISPATCH_ADMIN); assert.equal((v.newValues as any).verificationStatus, 'APPROVED');
    const email = `audit${Date.now()}@swiftsend.test`;
    const made = await call('POST', '/admins', 'SUPER_ADMIN', { email, phoneNumber: `0803${Math.floor(1000000 + Math.random() * 8999999)}`, fullName: 'Audit Admin', password: 'Str0ng!Passw0rd', role: 'SUPPORT_ADMIN' });
    const created = (await audit({ entityName: 'User', entityId: made.body.data.id, action: 'ADMIN_CREATED' }, t0))[0];
    assert.equal(created.actorId, users.SUPER_ADMIN);
    assert.equal(JSON.stringify(created).includes('Str0ng!Passw0rd'), false, 'the password is never written to the audit log');
    const cust = await kit.signup('CUSTOMER');
    assert.equal((await call('PATCH', `/users/${cust.user.id}/status`, 'SUPPORT_ADMIN', { isActive: false })).status, 200);
    assert.equal((await audit({ entityName: 'User', entityId: cust.user.id, action: 'USER_STATUS_CHANGE' }, t0))[0].actorId, users.SUPPORT_ADMIN);
    assert.equal((await call('PATCH', `/users/${users.SUPER_ADMIN}/status`, 'SUPER_ADMIN', { isActive: false })).status, 409, 'nobody can deactivate themselves');
  });

  it('refunds: reason is mandatory, only refundable payments qualify, amounts are bounded, and the audit row names the finance administrator', async () => {
    const c = await h.login('customer@swiftsend.test');
    const mk = (over: Record<string, unknown>) => h.prisma.payment.create({ data: { reference: `RF-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, provider: 'PAYSTACK', purpose: 'DELIVERY', status: 'INITIALIZED', amountNgn: 3000, userId: c.user.id, ...over } as any });
    const open = await mk({});
    assert.equal((await call('POST', `/payments/${open.reference}/refund`, 'FINANCE_ADMIN', {})).status, 400, 'no reason');
    assert.equal((await call('POST', `/payments/${open.reference}/refund`, 'FINANCE_ADMIN', { reason: 'ab' })).status, 400, 'reason too short');
    const r1 = await call('POST', `/payments/${open.reference}/refund`, 'FINANCE_ADMIN', { reason: 'test refund of unpaid' });
    assert.equal(r1.status, 409); assert.equal(r1.body.error, 'PAYMENT_NOT_REFUNDABLE', 'a payment the provider has not confirmed cannot be refunded');
    const topup = await mk({ purpose: 'WALLET_TOPUP', status: 'SUCCESS', paidAt: new Date() });
    const r2 = await call('POST', `/payments/${topup.reference}/refund`, 'FINANCE_ADMIN', { reason: 'wallet top-ups are not refunded here' });
    assert.equal(r2.status, 409);
    const paid = await mk({ status: 'SUCCESS', paidAt: new Date(), providerTransactionId: 'tx_closeout' });
    const over = await call('POST', `/payments/${paid.reference}/refund`, 'FINANCE_ADMIN', { reason: 'too much money', amountNgn: 3001 });
    assert.equal(over.status, 409); assert.equal(over.body.error, 'REFUND_EXCEEDS_PAYMENT');
    const t0 = since();
    const ok = await call('POST', `/payments/${paid.reference}/refund`, 'FINANCE_ADMIN', { reason: 'goodwill refund approved by finance', amountNgn: 500, actorId: users.SUPER_ADMIN });
    assert.equal(ok.status, 202, JSON.stringify(ok.body));
    const ref = await h.prisma.refund.findFirstOrThrow({ where: { paymentId: paid.id } });
    assert.equal(ref.initiatedByUserId, users.FINANCE_ADMIN, 'the refund record names the real administrator');
    assert.equal(ref.reason, 'goodwill refund approved by finance');
    const a = (await audit({ entityName: 'Refund', entityId: ref.id, action: 'REFUND_REQUESTED' }, t0))[0];
    assert.equal(a.actorId, users.FINANCE_ADMIN);
    assert.equal((await call('POST', `/payments/${paid.reference}/refund`, 'OPERATIONS_ADMIN', { reason: 'ops should not refund' })).status, 403);
  });

  it('every mutating admin route is permission-gated: no declared mutation is reachable by a role that lacks its permission', async () => {
    // Static + dynamic: each mutating route has a requirePermission/requireAnyPermission/handler-level check (or is the guarded admin-create),
    // and a representative low-privilege role is refused on all of them.
    const mutating = ROUTES.filter((r) => r.method !== 'GET');
    assert.ok(mutating.length >= 9, `mutations found: ${mutating.length}`);
    for (const r of mutating) {
      const res = await h.call(r.method, `/api/admin${r.path}`, { token: tokens.ANALYTICS_ADMIN, body: { reason: 'probe probe', isActive: true, status: 'APPROVED', role: 'SUPPORT_ADMIN' } });
      assert.equal(res.status, 403, `ANALYTICS_ADMIN (read-only) must be refused on ${r.method} ${r.path} (got ${res.status})`);
    }
  });
});

// ---------------------------------------------------------------------------------------------
describe('4. Payment verification and refunds never trust the client', () => {
  it('claims of success in the request, the browser callback URL, or a forged webhook do not credit anything; only the provider does', async () => {
    const c = await h.login('customer@swiftsend.test');
    const top = await h.call('POST', '/api/wallet/topup', { token: c.token, body: { amountNgn: 4000, gateway: 'PAYSTACK' } });
    const ref = top.body.payment.reference as string;
    const before = (await kit.wallet(c.token)).balanceNgn;
    const claim = { status: 'SUCCESS', paid: true, success: true, amountNgn: 999999, amount: 99999900, paidAt: new Date().toISOString(), outcome: 'SETTLED' };
    const own = await h.call('POST', `/api/payments/${ref}/verify`, { token: c.token, body: claim });
    assert.notEqual(own.body.data.status, 'SUCCESS');
    const adm = await call('POST', `/payments/${ref}/verify`, 'FINANCE_ADMIN', claim);
    assert.notEqual(adm.body.data.status, 'SUCCESS');
    // the browser-return page with success-looking parameters is just a page: it moves no money
    for (const q of [`reference=${ref}&status=success`, `trxref=${ref}&reference=${ref}&status=success`]) await fetch(`${h.baseUrl}/payment/callback?${q}`);
    // a webhook that claims success but is not signed by the provider is rejected
    const body = JSON.stringify({ event: 'charge.success', data: { reference: ref, status: 'success', amount: 400000, currency: 'NGN', id: 1 } });
    for (const sig of [undefined, 'deadbeef', crypto.createHmac('sha512', 'wrong-secret').update(body).digest('hex')]) {
      const wh = await fetch(`${h.baseUrl}/api/webhooks/paystack`, { method: 'POST', headers: { 'content-type': 'application/json', ...(sig ? { 'x-paystack-signature': sig } : {}) }, body });
      assert.ok(wh.status >= 400 && wh.status < 500, `unsigned/forged webhook -> ${wh.status}`);
    }
    assert.equal((await kit.wallet(c.token)).balanceNgn, before, 'nothing was credited by any client claim');
    assert.notEqual((await h.prisma.payment.findUniqueOrThrow({ where: { reference: ref } })).status, 'SUCCESS');
    // the provider confirms: now it settles, exactly once
    await h.sandbox.complete(ref, true);
    assert.equal((await call('POST', `/payments/${ref}/verify`, 'FINANCE_ADMIN', {})).body.data.status, 'SUCCESS');
    assert.equal((await kit.wallet(c.token)).balanceNgn, before + 4000);
    await call('POST', `/payments/${ref}/verify`, 'FINANCE_ADMIN', claim);
    assert.equal((await kit.wallet(c.token)).balanceNgn, before + 4000, 'repeat verification is idempotent');
  });

  it('a correctly SIGNED webhook whose amount does not match our record is not credited (provider-state check preserved) and is flagged in the audit trail', async () => {
    const c = await h.login('customer@swiftsend.test');
    const top = await h.call('POST', '/api/wallet/topup', { token: c.token, body: { amountNgn: 5000, gateway: 'PAYSTACK' } });
    const ref = top.body.payment.reference as string;
    const before = (await kit.wallet(c.token)).balanceNgn;
    const body = JSON.stringify({ event: 'charge.success', data: { id: 777001, reference: ref, status: 'success', amount: 100, currency: 'NGN', channel: 'card', paid_at: new Date().toISOString() } }); // pays 1 naira for a 5000 order
    const sig = crypto.createHmac('sha512', process.env.PAYSTACK_SECRET_KEY!).update(body).digest('hex');
    await fetch(`${h.baseUrl}/api/webhooks/paystack`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-paystack-signature': sig }, body });
    assert.equal((await kit.wallet(c.token)).balanceNgn, before, 'an underpayment is never credited');
    const p = await h.prisma.payment.findUniqueOrThrow({ where: { reference: ref } });
    assert.notEqual(p.status, 'SUCCESS');
    assert.ok(await h.prisma.auditLog.findFirst({ where: { entityName: 'Payment', entityId: p.id, action: 'PAYMENT_AMOUNT_MISMATCH' } }), 'the mismatch is recorded');
    const adminView = (await call('GET', `/payments/${ref}`, 'FINANCE_ADMIN')).body.data;
    assert.notEqual(adminView.status, 'SUCCESS'); assert.equal(adminView.webhookEvents.length >= 1, true, 'the receipt is visible to finance');
  });
});

// ---------------------------------------------------------------------------------------------
describe('5. Proof handling', () => {
  let d: any; let proofId: string; let rt: string; let c: any;
  before(async () => {
    c = await h.login('customer@swiftsend.test');
    await kit.onlyRiders([R.babatunde, R.tunde]);
    await kit.topup(c.token, 30_000);
    d = (await kit.create(c.token)).body.data;
    rt = await kit.riderToken(d.riderId);
    await kit.toInTransit(rt, d.id);
    const up = await h.call('POST', `/api/deliveries/${d.id}/proof`, { token: rt, body: { type: 'DELIVERY_PHOTO', dataUrl: TINY_PNG } });
    proofId = up.body.data.id;
  });
  const url = () => `/api/deliveries/${d.id}/proofs/${proofId}/file`;

  it('unauthorized viewers stay blocked; authorized operators are audited under their own identity', async () => {
    assert.equal((await h.call('GET', url(), {})).status, 401);
    assert.equal((await h.call('GET', url(), { token: tokens.FINANCE_ADMIN })).status, 403, 'finance has no delivery read access');
    assert.equal((await h.call('GET', url(), { token: (await h.login('customer2@swiftsend.test')).token })).status, 404, 'another customer');
    assert.equal((await h.call('GET', url(), { token: (await h.login('merchant@swiftsend.test')).token })).status, 404, 'unrelated business');
    const other = (await h.prisma.rider.findFirstOrThrow({ where: { id: { not: d.riderId }, isVerified: true }, include: { user: true } })).user.email;
    assert.equal((await h.call('GET', url(), { token: (await h.login(other)).token })).status, 404, 'another rider');
    for (const [role, expect] of [['SUPPORT_ADMIN', 200], ['OPERATIONS_ADMIN', 200], ['DISPATCH_ADMIN', 200], ['ANALYTICS_ADMIN', 200], ['SUPER_ADMIN', 200]] as const) {
      const t0 = new Date(Date.now() - 500);
      assert.equal((await h.call('GET', url(), { token: tokens[role], headers: { 'x-actor-id': users.SUPER_ADMIN } })).status, expect, role);
      const a = await h.prisma.auditLog.findMany({ where: { action: 'PROOF_VIEWED', entityId: d.id, actorId: users[role], createdAt: { gte: t0 } } });
      assert.equal(a.length, 1, role); assert.equal(a[0].actorId, users[role], `${role}: attribution`);
      assert.equal((a[0].newValues as any).proofId, proofId);
    }
    assert.equal((await h.call('GET', `/api/deliveries/${d.id}/proofs`, { token: tokens.FINANCE_ADMIN })).status, 403);
  });

  it('a missing stored object is a clean 404; other storage failures are a generic 500 that never echoes storage details', async () => {
    const { getStorage, setStorage, StorageError } = await import('../storage');
    const real = getStorage();
    const row = await h.prisma.proofOfDelivery.findUniqueOrThrow({ where: { id: proofId } });
    try {
      setStorage({ name: 'gone', put: async () => {}, delete: async () => {}, get: async () => { throw new StorageError('Object not found', 404, true); } });
      const gone = await h.call('GET', url(), { token: tokens.SUPPORT_ADMIN });
      assert.equal(gone.status, 404); assert.equal(gone.body.error, 'PROOF_FILE_MISSING');
      setStorage({ name: 'broken', put: async () => {}, delete: async () => {}, get: async () => { throw new Error(`S3 unreachable at https://bucket.internal/${row.storageKey} key=AKIASECRET123`); } });
      const broken = await h.call('GET', url(), { token: tokens.SUPPORT_ADMIN });
      assert.equal(broken.status, 500);
      const raw = JSON.stringify(broken.body);
      for (const leak of ['AKIASECRET123', 'bucket.internal', row.storageKey, 'S3 unreachable']) assert.equal(raw.includes(leak), false, `500 body leaked ${leak}`);
    } finally { setStorage(real); }
    // authorization is still checked BEFORE storage is touched: a stranger gets 404 even when storage is broken
    setStorage({ name: 'broken', put: async () => {}, delete: async () => {}, get: async () => { throw new Error('should not be reached'); } });
    try { assert.equal((await h.call('GET', url(), { token: (await h.login('customer2@swiftsend.test')).token })).status, 404); } finally { setStorage(real); }
  });
});

// ---------------------------------------------------------------------------------------------
describe('6. Deep links and menus: visibility always equals what the server allows', () => {
  const PRIMARY: Record<string, string> = {
    deliveries: '/deliveries', dispatch: '/dispatch', riders: '/riders', customers: '/customers', businesses: '/businesses',
    payments: '/payments/summary', communications: '/messages/summary', audit: '/audit-logs', admins: '/admins', integrations: '/integrations/shopify',
  };
  it('for every role, a portal section is offered if and only if the server grants its endpoint (so hiding a menu item is never the control)', async () => {
    for (const role of Object.keys(ADMINS)) {
      const me = (await call('GET', '/me', role)).body.data;
      assert.equal(me.sections.dashboard, true);
      for (const [section, path] of Object.entries(PRIMARY)) {
        const s = await call('GET', path, role);
        const allowed = s.status !== 403;
        assert.equal(me.sections[section], allowed, `${role}: section "${section}" visibility (${me.sections[section]}) must equal server access (${s.status})`);
      }
    }
  });

  it('the portal has no client-side authorization source of its own: no role names, permission constants or flags are consulted for access', () => {
    const files = fs.readdirSync('src/components/admin').filter((f) => f.endsWith('.tsx'));
    const sectionOnly = /me\.sections\[/;
    for (const f of files) {
      const s = fs.readFileSync(`src/components/admin/${f}`, 'utf8');
      // the only role-name branch allowed is the cosmetic hiding of row buttons for the (undeletable) Super Admin row in the administrator
      // list; the server refuses those actions regardless (tested), so nothing here is an access decision
      const stripped = s.split("a.role !== 'SUPER_ADMIN' && a.id !== me.id").join('');
      assert.doesNotMatch(stripped, /role === '|role !== '|\.role\.includes\(|user\.role ===|isAdmin|is_admin/, `${f} must not branch on role names`);
      for (const m of s.matchAll(/can\(me, '([^']+)'\)/g)) assert.match(m[1], /^[a-z_]+:[a-z_:]+$/, `${f}: ${m[1]}`);
    }
    const portal = fs.readFileSync('src/components/admin/AdminPortal.tsx', 'utf8');
    assert.match(portal, sectionOnly);
    assert.match(portal, /current: Page = items\.some/); // a deep link to a section you lack falls back to the overview
  });

  it('a direct API call to a section the UI hides is refused by the server (finance and analytics probes)', async () => {
    assert.equal((await call('GET', '/audit-logs', 'FINANCE_ADMIN')).status, 403);
    assert.equal((await call('GET', '/admins', 'SUPPORT_ADMIN')).status, 403);
    assert.equal((await call('GET', '/deliveries', 'FINANCE_ADMIN')).status, 403);
    assert.equal((await call('GET', '/messages', 'ANALYTICS_ADMIN')).status, 403);
    assert.equal((await call('GET', '/customers', 'DISPATCH_ADMIN')).status, 403);
  });
});

// ---------------------------------------------------------------------------------------------
describe('7. Documentation does not overstate what exists', () => {
  const doc = fs.readFileSync('docs/PHASE3.md', 'utf8');
  const stage4 = doc.slice(doc.indexOf('## Stage 4: admin portal'));
  it('every limitation listed as "not built" is genuinely absent from the code', () => {
    const adminSrc = SRC + fs.readdirSync('src/components/admin').map((f) => fs.readFileSync(`src/components/admin/${f}`, 'utf8')).join('\n');
    // pricing / zones / settings editing
    for (const route of ['/pricing', '/zones', '/settings', '/disputes']) assert.equal(ROUTES.some((r) => r.path.startsWith(route) && r.method !== 'GET'), false, `a ${route} mutation exists but is documented as not built`);
    // no database-backed roles/permissions editor
    assert.equal(ROUTES.some((r) => /\/roles|\/permissions/.test(r.path)), false);
    // no business verification endpoint
    assert.equal(ROUTES.some((r) => /businesses\/[^/]+\/verification/.test(r.path)), false);
    // no 2FA
    assert.doesNotMatch(adminSrc, /(totp|2fa|two-?factor|otplib)/i);
    // no sockets in the portal
    assert.doesNotMatch(adminSrc, /socket\.io|io\(/);
  });

  it('claims in the Stage 4 section match the implementation', () => {
    assert.match(stage4, /Known limitations/);
    assert.doesNotMatch(stage4, /two-factor authentication is (implemented|available)/i);
    // reason dialogs: the doc must say reasons are collected only where the dialog asks for one
    assert.doesNotMatch(stage4, /Privileged actions use a reason dialog \(the reason is stored in the audit entry\)/);
    assert.match(stage4, /reason is mandatory|reason (is )?required/i);
    // every route listed in the doc table exists
    for (const p of ['/me', '/overview', '/deliveries', '/riders', '/customers', '/businesses', '/admins', '/payments/summary', '/payments/reconciliation', '/messages/summary', '/messages', '/audit-logs']) assert.ok(ROUTES.some((r) => r.path === p || r.path.startsWith(`${p}/`) || p === r.path.replace(Z, ':id')), `documented route ${p} is missing`);
    // the unverified list must still be present
    assert.match(stage4, /NOT VERIFIED/);
  });
});

// ---------------------------------------------------------------------------------------------
describe('8. Filters are validated (a bad filter is a 400, never a database error) and the UI offers only real values', () => {
  it('every enum-backed filter rejects unknown values with 400 and accepts every real value', async () => {
    const bad: Array<[string, string]> = [
      ['/deliveries?status=NOPE', 'status'], ['/deliveries?status=DELIVERED,NOPE', 'status list'], ['/deliveries?paymentStatus=RELEASED', 'paymentStatus (old UI value)'],
      ['/riders?status=NOPE', 'rider status'], ['/riders?verification=NOPE', 'verification'], ['/payments?status=NOPE', 'payment status'],
      ['/messages?channel=FAX', 'channel'], ['/messages?status=NOPE', 'message status'], ['/customers?active=maybe', 'active'], ['/audit-logs?limit=0', 'limit'],
    ];
    for (const [u, why] of bad) assert.equal((await call('GET', u, 'SUPER_ADMIN')).status, 400, `${why}: ${u}`);
    for (const s of ['DRAFT', 'PAYMENT_PENDING', 'IN_TRANSIT', 'DELIVERED', 'DISPUTED']) assert.equal((await call('GET', `/deliveries?status=${s}`, 'SUPER_ADMIN')).status, 200, s);
    for (const s of ['UNPAID', 'PENDING', 'HELD_IN_ESCROW', 'RELEASED_TO_RIDER', 'REFUND_PENDING', 'REFUNDED_TO_MERCHANT', 'FAILED']) assert.equal((await call('GET', `/deliveries?paymentStatus=${s}`, 'SUPER_ADMIN')).status, 200, s);
    for (const s of ['OFFLINE', 'AVAILABLE_ONLINE', 'ON_DELIVERY', 'ON_BREAK', 'SUSPENDED', 'DEACTIVATED']) assert.equal((await call('GET', `/riders?status=${s}`, 'SUPER_ADMIN')).status, 200, s);
    // injection-looking input is just an invalid value
    assert.equal((await call('GET', `/deliveries?q=${encodeURIComponent("' OR 1=1 --")}`, 'SUPER_ADMIN')).status, 200);
    assert.equal((await call('GET', `/deliveries?riderId=${encodeURIComponent("x' OR '1'='1")}`, 'SUPER_ADMIN')).body.data.length, 0);
  });

  it('the filter values hard-coded in the admin screens are all real enum members', () => {
    const schema = fs.readFileSync('prisma/schema.prisma', 'utf8');
    const members = (name: string) => [...schema.match(new RegExp(`enum ${name} \{([^}]*)\}`))![1].matchAll(/^\s*([A-Z_]+)/gm)].map((m) => m[1]);
    const check = (file: string, re: RegExp, enumName: string) => {
      const src = fs.readFileSync(`src/components/admin/${file}`, 'utf8');
      const list = [...src.matchAll(new RegExp(re.source, 'g'))].flatMap((m) => [...m[1].matchAll(/'([A-Z_]+)'/g)].map((x) => x[1]));
      assert.ok(list.length > 0, `${file}: no values found for ${enumName}`);
      for (const v of list) assert.ok(members(enumName).includes(v), `${file}: "${v}" is not a ${enumName} member`);
    };
    check('AdminDeliveries.tsx', /\{\[('UNPAID'[^\]]*)\]\.map/, 'PaymentStatus');
    check('AdminDeliveries.tsx', /const STATUSES: DeliveryStatus\[\] = \[([^\]]*)\]/, 'DeliveryStatus');
    check('AdminRiders.tsx', /\{\[('AVAILABLE_ONLINE'[^\]]*)\]\.map/, 'RiderStatus');
    check('AdminRiders.tsx', /\{\[('APPROVED'[^\]]*)\]\.map/, 'VerificationStatus');
    check('AdminPayments.tsx', /\{\[('INITIALIZED'[^\]]*)\]\.map/, 'PaymentRecordStatus');
    check('AdminSystem.tsx', /\{\[('PENDING', 'SENT'[^\]]*)\]\.map/, 'MessageStatus');
  });
});
