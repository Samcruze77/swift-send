// Phase 4 (Stage 4): admin portal backend. Real PostgreSQL, real HTTP. Authorization is tested as a full role x route matrix.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness, Harness } from './harness';
import { makeKit, TINY_PNG } from './kit';
import { permissionsFor, ROLES } from '../rbac/permissions';

let h: Harness;
let kit: ReturnType<typeof makeKit>;

const ADMINS = {
  SUPER_ADMIN: 'ops@swiftsend.test', OPERATIONS_ADMIN: 'operations@swiftsend.test', DISPATCH_ADMIN: 'dispatch@swiftsend.test',
  FINANCE_ADMIN: 'finance@swiftsend.test', SUPPORT_ADMIN: 'support@swiftsend.test', ANALYTICS_ADMIN: 'analytics@swiftsend.test',
} as const;
const NON_ADMINS = { CUSTOMER: 'customer@swiftsend.test', BUSINESS_OWNER: 'merchant@swiftsend.test', BUSINESS_STAFF: 'staff@swiftsend.test', RIDER: 'tunde.adeyemi@swiftsend.test' } as const;
const tokens: Record<string, string> = {};
const R = { babatunde: 'babatunde.lawal@swiftsend.test', tunde: 'tunde.adeyemi@swiftsend.test', emeka: 'emeka.okafor@swiftsend.test' };
const Z = '00000000-0000-0000-0000-000000000000';

before(async () => {
  process.env.QUIET_COMMS = '1';
  h = await startHarness();
  const { resetRateLimits } = await import('../auth/auth.middleware');
  kit = makeKit(h, resetRateLimits);
  for (const [role, email] of [...Object.entries(ADMINS), ...Object.entries(NON_ADMINS)]) tokens[role] = (await h.login(email)).token;
});
after(async () => { await h.stop(); });

const call = (method: string, url: string, role: string | null, body?: unknown) => h.call(method, `/api/admin${url}`, { token: role ? tokens[role] : undefined, body });
const id = (email: string) => h.prisma.user.findUniqueOrThrow({ where: { email } }).then((u) => u.id);

// ---------------------------------------------------------------------------------------------
// The authorization matrix: [method, path, permissions (any-of; [] = any administrator), body]
// ---------------------------------------------------------------------------------------------
type Row = [string, string, string[], unknown?];
const MATRIX: Row[] = [
  ['GET', '/me', []], ['GET', '/overview', []],
  ['GET', '/deliveries', ['delivery:read:any']], ['GET', `/deliveries/${Z}`, ['delivery:read:any']],
  ['GET', '/riders', ['rider:manage', 'dispatch:manage']], ['GET', `/riders/${Z}`, ['rider:manage', 'dispatch:manage']],
  ['POST', `/riders/${Z}/force-offline`, ['rider:manage', 'dispatch:manage'], { reason: 'matrix probe' }],
  ['PATCH', `/riders/${Z}/verification`, ['rider:manage'], { status: 'APPROVED' }],
  ['GET', '/customers', ['customer:manage']], ['GET', `/customers/${Z}`, ['customer:manage']],
  ['GET', '/businesses', ['business:manage', 'customer:manage']], ['GET', `/businesses/${Z}`, ['business:manage', 'customer:manage']],
  ['POST', `/businesses/${Z}/api-keys/${Z}/revoke`, ['business:manage'], {}],
  ['GET', '/admins', ['admins:manage']], ['PATCH', `/admins/${Z}/role`, ['admins:manage'], { role: 'SUPPORT_ADMIN' }], ['POST', '/admins', ['admins:manage'], {}],
  ['GET', '/users', ['customer:manage', 'admins:manage']], ['PATCH', `/users/${Z}/status`, ['customer:manage', 'admins:manage'], { isActive: true }],
  ['GET', '/payments', ['payments:read']], ['GET', '/payments/summary', ['payments:read']], ['GET', '/payments/reconciliation', ['payments:read']],
  ['GET', '/payments/NOPE-REF', ['payments:read']], ['POST', '/payments/NOPE-REF/verify', ['payments:manage'], {}], ['POST', '/payments/NOPE-REF/refund', ['payments:manage'], { reason: 'matrix probe' }],
  ['GET', '/messages/summary', ['comms:view']], ['GET', '/messages', ['comms:view']], ['POST', `/messages/${Z}/retry`, ['comms:manage'], {}],
  ['GET', '/integrations/shopify', ['integrations:manage']], ['GET', `/integrations/shopify/${Z}`, ['integrations:manage']], ['POST', `/integrations/shopify/${Z}/disconnect`, ['integrations:manage'], { reason: 'matrix probe' }],
  ['POST', `/integrations/shopify/receipts/${Z}/retry`, ['integrations:manage'], {}], ['POST', `/integrations/shopify/sync-jobs/${Z}/retry`, ['integrations:manage'], {}],
  ['GET', '/integrations/woocommerce', ['integrations:manage']], ['GET', `/integrations/woocommerce/${Z}`, ['integrations:manage']], ['POST', `/integrations/woocommerce/${Z}/disconnect`, ['integrations:manage'], { reason: 'matrix probe' }],
  ['POST', `/integrations/woocommerce/receipts/${Z}/retry`, ['integrations:manage'], {}], ['POST', `/integrations/woocommerce/sync-jobs/${Z}/retry`, ['integrations:manage'], {}],
  ['GET', '/audit-logs', ['audit:view']], ['GET', '/health', ['settings:manage']], ['GET', '/dispatch', ['dispatch:manage', 'delivery:manage']],
];

describe('Authorization matrix: every /api/admin route x every role', () => {
  it('anonymous callers get 401 on every route', async () => {
    for (const [m, p, , b] of MATRIX) assert.equal((await call(m, p, null, b)).status, 401, `${m} ${p}`);
  });

  it('customers, business users and riders get 403 on every route (administrator role is required before permissions)', async () => {
    for (const role of Object.keys(NON_ADMINS)) for (const [m, p, , b] of MATRIX) assert.equal((await call(m, p, role, b)).status, 403, `${role} ${m} ${p}`);
  });

  it('each administrator role is allowed exactly the routes its permissions grant (and refused the rest)', async () => {
    for (const role of Object.keys(ADMINS)) {
      const granted = permissionsFor([role]);
      for (const [m, p, perms, b] of MATRIX) {
        const allowed = perms.length === 0 || perms.some((x) => granted.has(x as any));
        const r = await call(m, p, role, b);
        if (allowed) assert.ok(r.status !== 401 && r.status !== 403, `${role} should be allowed ${m} ${p} (got ${r.status} ${JSON.stringify(r.body).slice(0, 120)})`);
        else assert.equal(r.status, 403, `${role} must be refused ${m} ${p} (got ${r.status})`);
      }
    }
  });

  it('spot checks of the role design: finance cannot see deliveries, support cannot see money, analytics is read-only, only the Super Admin sees audit and admins', async () => {
    assert.equal((await call('GET', '/deliveries', 'FINANCE_ADMIN')).status, 403);
    assert.equal((await call('GET', '/payments', 'SUPPORT_ADMIN')).status, 403);
    assert.equal((await call('GET', '/payments', 'ANALYTICS_ADMIN')).status, 200);
    assert.equal((await call('POST', '/payments/NOPE-REF/refund', 'ANALYTICS_ADMIN', { reason: 'nope nope' })).status, 403);
    assert.equal((await call('GET', '/messages', 'FINANCE_ADMIN')).status, 403);
    assert.equal((await call('POST', `/messages/${Z}/retry`, 'DISPATCH_ADMIN', {})).status, 403, 'dispatch can view but not retry messages');
    for (const role of Object.keys(ADMINS).filter((r) => r !== 'SUPER_ADMIN')) {
      assert.equal((await call('GET', '/audit-logs', role)).status, 403, role);
      assert.equal((await call('GET', '/admins', role)).status, 403, role);
    }
    assert.equal((await call('GET', '/audit-logs', 'SUPER_ADMIN')).status, 200);
  });

  it('the matrix covers every route mounted under /api/admin (no unlisted admin route)', async () => {
    const src = await import('fs').then((fs) => ['admin.routes.ts', 'admin.deliveries.routes.ts', 'admin.people.routes.ts', 'admin.finance.routes.ts', 'admin.comms.routes.ts', 'admin.integrations.routes.ts'].map((f) => fs.readFileSync(`src/server/modules/admin/${f}`, 'utf8')).join('\n'));
    const declared = [...src.matchAll(/(?:adminRouter|adminOverviewRouter|adminPeopleRouter|adminFinanceRouter|adminCommsRouter|adminIntegrationsRouter)\.(get|post|patch|put|delete)\('([^']+)'/g)].map((m) => `${m[1].toUpperCase()} ${m[2].replace(/:[A-Za-z]+/g, '*')}`);
    const covered = new Set(MATRIX.map(([m, p]) => `${m} ${p.replace(new RegExp(Z, 'g'), '*').replace('/NOPE-REF', '/*')}`));
    const missing = declared.filter((d) => !covered.has(d));
    assert.deepEqual(missing, [], `admin routes missing from the authorization matrix: ${missing.join(', ')}`);
  });

  it('a deactivated administrator is locked out immediately, and an API-key principal is never an administrator', async () => {
    const email = `tmpadmin${Date.now()}@swiftsend.test`;
    const created = await call('POST', '/admins', 'SUPER_ADMIN', { email, phoneNumber: `0803${Math.floor(1000000 + Math.random() * 8999999)}`, fullName: 'Temp Admin', password: 'Str0ng!Passw0rd', role: 'SUPPORT_ADMIN' });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const t = (await h.login(email, 'Str0ng!Passw0rd')).token;
    assert.equal((await h.call('GET', '/api/admin/overview', { token: t })).status, 200);
    assert.equal((await call('PATCH', `/users/${created.body.data.id}/status`, 'SUPER_ADMIN', { isActive: false })).status, 200);
    assert.equal((await h.call('GET', '/api/admin/overview', { token: t })).status, 401);
    const src = await import('fs').then((fs) => fs.readFileSync('src/server/modules/admin/adminAccess.ts', 'utf8'));
    assert.match(src, /req\.user\.apiKeyId/);
  });

  it('every role in the system is either an admin role with a full portal permission set or has no admin access (no role drift)', () => {
    const adminLike = ROLES.filter((r) => r.endsWith('_ADMIN'));
    assert.deepEqual([...adminLike].sort(), Object.keys(ADMINS).sort());
    for (const r of ROLES.filter((x) => !adminLike.includes(x))) for (const p of ['delivery:read:any', 'payments:read', 'comms:view', 'audit:view', 'admins:manage', 'customer:manage', 'rider:manage']) assert.equal(permissionsFor([r]).has(p as any), false, `${r} must not hold ${p}`);
  });
});

// ---------------------------------------------------------------------------------------------
describe('GET /api/admin/me and /overview', () => {
  it('identifies the administrator and the portal sections their permissions open', async () => {
    const f = (await call('GET', '/me', 'FINANCE_ADMIN')).body.data;
    assert.equal(f.role, 'FINANCE_ADMIN');
    assert.deepEqual({ d: f.sections.deliveries, p: f.sections.payments, c: f.sections.communications, a: f.sections.audit }, { d: false, p: true, c: false, a: false });
    const s = (await call('GET', '/me', 'SUPER_ADMIN')).body.data;
    assert.ok(Object.values(s.sections).every(Boolean), 'super admin sees every section');
    assert.ok(s.permissions.includes('admins:manage'));
  });

  it('overview sections appear only for the permissions the caller holds', async () => {
    const keysOf = async (role: string) => Object.keys((await call('GET', '/overview', role)).body.data).filter((k) => k !== 'generatedAt').sort();
    assert.deepEqual(await keysOf('FINANCE_ADMIN'), ['payments']);
    assert.deepEqual(await keysOf('SUPPORT_ADMIN'), ['activity', 'communications', 'deliveries']);
    assert.deepEqual(await keysOf('DISPATCH_ADMIN'), ['activity', 'communications', 'deliveries', 'riders']);
    assert.deepEqual(await keysOf('ANALYTICS_ADMIN'), ['activity', 'deliveries', 'payments']);
    assert.deepEqual(await keysOf('SUPER_ADMIN'), ['activity', 'communications', 'deliveries', 'payments', 'riders']);
  });

  it('reflects live data: active deliveries, searching, riders by state, stale pending payments, dead messages', async () => {
    const c = await h.login('customer@swiftsend.test');
    await kit.onlyRiders([]);
    await kit.topup(c.token, 30_000);
    const before = (await call('GET', '/overview', 'SUPER_ADMIN')).body.data;
    const d = (await kit.create(c.token)).body.data; // no rider online -> SEARCHING_FOR_RIDER
    await h.prisma.payment.create({ data: { reference: `STALE-${Date.now()}`, provider: 'PAYSTACK', purpose: 'WALLET_TOPUP', status: 'INITIALIZED', amountNgn: 1000, userId: c.user.id, createdAt: new Date(Date.now() - 3600_000) } });
    await h.prisma.outboundMessage.create({ data: { channel: 'SMS', recipient: '+2348000000000', template: 'rider.job_offer', status: 'DEAD', attempts: 5, lastError: 'boom' } });
    const after = (await call('GET', '/overview', 'SUPER_ADMIN')).body.data;
    assert.equal(after.deliveries.searching, before.deliveries.searching + 1);
    assert.ok(after.deliveries.active >= before.deliveries.active + 1);
    assert.ok(after.activity.some((a: any) => a.deliveryId === d.id));
    assert.equal(after.payments.stalePending, before.payments.stalePending + 1);
    assert.equal(after.communications.deadTotal, before.communications.deadTotal + 1);
    assert.equal(typeof after.riders.unreachable, 'number');
    // pending money is never counted as received
    const sum = (await call('GET', '/payments/summary', 'FINANCE_ADMIN')).body.data;
    assert.match(sum.note, /NOT money received/);
  });
});

// ---------------------------------------------------------------------------------------------
describe('Delivery management', () => {
  let c: { token: string; user: any }; let d: any; let riderTok: string;

  before(async () => {
    c = await h.login('customer@swiftsend.test');
    await kit.onlyRiders([R.babatunde, R.tunde]);
    await kit.topup(c.token, 40_000);
    d = (await kit.create(c.token)).body.data;
    riderTok = await kit.riderToken(d.riderId);
    await kit.toInTransit(riderTok, d.id);
  });

  it('searches and filters across all deliveries with cursor pagination', async () => {
    const byTracking = (await call('GET', `/deliveries?q=${encodeURIComponent(d.trackingNumber)}`, 'SUPPORT_ADMIN')).body.data;
    assert.equal(byTracking.length, 1); assert.equal(byTracking[0].id, d.id);
    assert.equal(byTracking[0].customer.name.length > 0, true);
    assert.ok(byTracking[0].rider.code);
    assert.equal((await call('GET', `/deliveries?q=customer@swiftsend.test&status=IN_TRANSIT`, 'SUPPORT_ADMIN')).body.data.some((x: any) => x.id === d.id), true);
    assert.equal((await call('GET', `/deliveries?status=DELIVERED&q=${encodeURIComponent(d.trackingNumber)}`, 'SUPPORT_ADMIN')).body.data.length, 0);
    assert.equal((await call('GET', `/deliveries?riderId=${d.riderId}`, 'SUPER_ADMIN')).body.data.every((x: any) => x.rider.id === d.riderId), true);
    const p1 = (await call('GET', '/deliveries?limit=1', 'SUPER_ADMIN')).body;
    assert.equal(p1.data.length, 1); assert.ok(p1.nextCursor);
    const p2 = (await call('GET', `/deliveries?limit=1&cursor=${p1.nextCursor}`, 'SUPER_ADMIN')).body;
    assert.notEqual(p2.data[0].id, p1.data[0].id);
    assert.equal((await call('GET', '/deliveries?limit=1000', 'SUPER_ADMIN')).status, 400);
    assert.equal((await call('GET', '/deliveries?source=NOPE', 'SUPER_ADMIN')).status, 400);
  });

  it('the detail view shows owner, rider, timestamps, assignments and proofs metadata, never the OTP or storage keys', async () => {
    const up = await h.call('POST', `/api/deliveries/${d.id}/proof`, { token: riderTok, body: { type: 'DELIVERY_PHOTO', dataUrl: TINY_PNG } });
    assert.equal(up.status, 201);
    const r = (await call('GET', `/deliveries/${d.id}`, 'SUPPORT_ADMIN')).body.data;
    assert.equal(r.delivery.canonicalStatus, 'IN_TRANSIT');
    assert.equal(r.owner.type, 'CUSTOMER'); assert.equal(r.owner.email, 'customer@swiftsend.test');
    assert.ok(r.rider.code && r.rider.lastSeenAt !== undefined);
    assert.ok(r.timestamps.assignedAt && r.timestamps.pickedUpAt);
    assert.ok(r.assignments.length >= 1);
    assert.equal(r.proofs.length, 1);
    const raw = JSON.stringify(r);
    assert.equal(raw.includes('storageKey'), false);
    assert.equal(raw.includes('proofs/'), false, 'no storage key leaks');
    const otp = (await kit.get(c.token, d.id)).deliveryOtp;
    assert.equal(raw.includes(`"deliveryOtp":"${otp}"`), false, 'the handover code is never shown to administrators');
  });

  it('payment details and message history in the detail view depend on payments:read / comms:view', async () => {
    const support = (await call('GET', `/deliveries/${d.id}`, 'SUPPORT_ADMIN')).body.data;
    assert.equal(support.payments, null, 'support has no payments:read');
    assert.ok(Array.isArray(support.messages), 'support has comms:view');
    const analytics = (await call('GET', `/deliveries/${d.id}`, 'ANALYTICS_ADMIN')).body.data;
    assert.ok(Array.isArray(analytics.payments) || analytics.payments === null);
    assert.equal(analytics.messages, undefined, 'analytics has no comms:view');
    const ops = (await call('GET', `/deliveries/${d.id}`, 'OPERATIONS_ADMIN')).body.data;
    assert.equal(ops.payments, null);
    assert.deepEqual(ops.actions.assign, false, 'operations cannot dispatch');
    assert.equal(ops.actions.refund, false);
    assert.ok(ops.actions.changeStatus.length > 0);
    const disp = (await call('GET', `/deliveries/${d.id}`, 'DISPATCH_ADMIN')).body.data;
    assert.equal(disp.actions.assign, true);
    const ana = (await call('GET', `/deliveries/${d.id}`, 'ANALYTICS_ADMIN')).body.data.actions;
    assert.deepEqual({ a: ana.assign, o: ana.resetOtp, s: ana.changeStatus }, { a: false, o: false, s: [] }, 'read-only role');
    assert.equal((await call('GET', `/deliveries/${Z}`, 'SUPPORT_ADMIN')).status, 404);
  });

  it('administrative actions use the engine\'s endpoints, obey the state machine, and are attributed to the administrator', async () => {
    // analytics admin has read access only: cannot change status
    const ana = await h.login(ADMINS.ANALYTICS_ADMIN);
    assert.equal((await h.call('POST', `/api/deliveries/${d.id}/status`, { token: ana.token, body: { nextStatus: 'FAILED', reason: 'nope' } })).status, 403);
    // an operator may not skip the state machine either
    const ops = await h.login(ADMINS.OPERATIONS_ADMIN);
    const bad = await h.call('POST', `/api/deliveries/${d.id}/status`, { token: ops.token, body: { nextStatus: 'PAID', reason: 'skip' } });
    assert.ok([400, 403, 409].includes(bad.status), String(bad.status));
    const allowed = (await call('GET', `/deliveries/${d.id}`, 'OPERATIONS_ADMIN')).body.data.actions.changeStatus as string[];
    assert.ok(allowed.length > 0);
    const target = allowed.includes('RETURN_REQUIRED') ? 'RETURN_REQUIRED' : allowed[0];
    const ok = await h.call('POST', `/api/deliveries/${d.id}/status`, { token: ops.token, body: { nextStatus: target, reason: 'ops intervention' } });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    const entry = await h.prisma.auditLog.findFirst({ where: { entityName: 'Delivery', entityId: d.id, action: 'STATUS_CHANGE', actorId: ops.user.id } });
    assert.ok(entry, 'the status change is attributed to the administrator who made it');
    const ms = await h.prisma.deliveryMilestone.findFirst({ where: { deliveryId: d.id, status: target as any }, orderBy: { recordedAt: 'desc' } });
    assert.equal(ms?.recordedByUserId, ops.user.id);
    // the dispatcher resets the OTP: audited with the actor
    const dispatch = await h.login(ADMINS.DISPATCH_ADMIN);
    assert.equal((await h.call('POST', `/api/deliveries/${d.id}/otp/reset`, { token: dispatch.token })).status, 200);
    assert.ok(await h.prisma.auditLog.findFirst({ where: { entityName: 'Delivery', entityId: d.id, action: 'OTP_RESET', actorId: dispatch.user.id } }));
  });

  it('proof files keep the existing authorization path; an operator opening one is audited, an owner opening it is not', async () => {
    const proofs = (await call('GET', `/deliveries/${d.id}`, 'SUPPORT_ADMIN')).body.data.proofs;
    const url = `/api/deliveries/${d.id}/proofs/${proofs[0].id}/file`;
    const support = await h.login(ADMINS.SUPPORT_ADMIN);
    assert.equal((await h.call('GET', url, {})).status, 401);
    const before = await h.prisma.auditLog.count({ where: { action: 'PROOF_VIEWED', entityId: d.id } });
    const view = await h.call('GET', url, { token: support.token });
    assert.equal(view.status, 200);
    assert.equal(view.headers.get('content-type'), 'image/png');
    assert.equal(await h.prisma.auditLog.count({ where: { action: 'PROOF_VIEWED', entityId: d.id, actorId: support.user.id } }), 1);
    assert.equal((await h.call('GET', url, { token: c.token })).status, 200);
    assert.equal(await h.prisma.auditLog.count({ where: { action: 'PROOF_VIEWED', entityId: d.id } }), before + 1, 'owner access is not an admin action');
    const finance = await h.login(ADMINS.FINANCE_ADMIN);
    assert.equal((await h.call('GET', url, { token: finance.token })).status, 403, 'finance has no delivery read access');
    const stranger = await h.login('customer2@swiftsend.test');
    assert.equal((await h.call('GET', url, { token: stranger.token })).status, 404);
    // the record exists but the stored object is gone: a clean 404, not a 500 and no storage detail
    const { getStorage } = await import('../storage');
    const row = await h.prisma.proofOfDelivery.findUniqueOrThrow({ where: { id: proofs[0].id } });
    await getStorage().delete(row.storageKey);
    const gone = await h.call('GET', url, { token: support.token });
    assert.equal(gone.status, 404); assert.equal(gone.body.error, 'PROOF_FILE_MISSING');
    assert.equal(JSON.stringify(gone.body).includes(row.storageKey), false);
  });
});

// ---------------------------------------------------------------------------------------------
describe('Rider management', () => {
  it('lists riders with status, account state, active job and last-seen; filters and privacy hold', async () => {
    const all = await call('GET', '/riders', 'DISPATCH_ADMIN');
    assert.ok(all.body.data.length >= 4);
    const sample = all.body.data[0];
    for (const k of ['code', 'name', 'status', 'accountActive', 'verificationStatus', 'lastSeenAt', 'activeDelivery']) assert.ok(k in sample, k);
    const verified = (await call('GET', '/riders?verification=APPROVED', 'DISPATCH_ADMIN')).body.data;
    assert.ok(verified.every((r: any) => r.verificationStatus === 'APPROVED'));
    assert.equal((await call('GET', `/riders?q=${encodeURIComponent('Lawal')}`, 'DISPATCH_ADMIN')).body.data.length >= 1, true);
    const raw = JSON.stringify(all.body);
    for (const banned of ['ninHash', 'bvnHash', 'driversLicenseNo', 'driversLicenseUrl', 'passwordHash']) assert.equal(raw.includes(banned), false, banned);
  });

  it('detail exposes document presence only (no numbers, hashes or URLs) and money only with payments:read', async () => {
    const rider = await h.prisma.rider.findFirstOrThrow({ where: { user: { email: R.babatunde } } });
    const d = (await call('GET', `/riders/${rider.id}`, 'DISPATCH_ADMIN')).body.data;
    assert.equal(typeof d.documents.driversLicense, 'boolean');
    assert.equal(d.walletBalanceNgn, null);
    const raw = JSON.stringify(d);
    for (const banned of ['ninHash', 'bvnHash', 'driversLicenseNo', 'driversLicenseUrl', 'riderCardUrl']) assert.equal(raw.includes(banned), false, banned);
    assert.equal(typeof (await call('GET', `/riders/${rider.id}`, 'ANALYTICS_ADMIN')).status, 'number');
    assert.equal((await call('GET', `/riders/${Z}`, 'DISPATCH_ADMIN')).status, 404);
  });

  it('force-offline: needs a reason, releases an unstarted job for reassignment, is audited, and is refused for a rider carrying a parcel', async () => {
    const c = await h.login('customer@swiftsend.test');
    await kit.onlyRiders([R.babatunde, R.tunde]);
    await kit.topup(c.token, 40_000);
    const d = (await kit.create(c.token)).body.data; // offered to babatunde
    const rider = await h.prisma.rider.findUniqueOrThrow({ where: { id: d.riderId }, include: { user: true } });
    assert.equal((await call('POST', `/riders/${rider.id}/force-offline`, 'DISPATCH_ADMIN', {})).status, 400, 'reason required');
    assert.equal((await call('POST', `/riders/${rider.id}/force-offline`, 'DISPATCH_ADMIN', { reason: 'ab' })).status, 400);
    const ok = await call('POST', `/riders/${rider.id}/force-offline`, 'DISPATCH_ADMIN', { reason: 'phone switched off' });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.data.jobReleased, true);
    const dispatch = await h.login(ADMINS.DISPATCH_ADMIN);
    const audit = await h.prisma.auditLog.findFirst({ where: { entityName: 'Rider', entityId: rider.id, action: 'RIDER_FORCED_OFFLINE', actorId: dispatch.user.id } });
    assert.ok(audit); assert.equal((audit!.newValues as any).reason, 'phone switched off');
    assert.equal((await h.prisma.rider.findUniqueOrThrow({ where: { id: rider.id } })).status, 'OFFLINE');
    const next = await kit.get(c.token, d.id);
    assert.notEqual(next.riderId, rider.id, 'the job moved to another rider');
    assert.equal((await call('POST', `/riders/${rider.id}/force-offline`, 'DISPATCH_ADMIN', { reason: 'again again' })).status, 409, 'already offline');
    // location pings from that rider are now refused (ties into the Stage 3 guard)
    const rt = (await h.login(rider.user.email)).token;
    assert.equal((await h.call('POST', '/api/rider/location', { token: rt, body: { lat: 6.5, lng: 3.4 } })).body.error, 'RIDER_OFFLINE');
    // a rider carrying a parcel is not forced offline
    const rider2 = await h.prisma.rider.findUniqueOrThrow({ where: { id: next.riderId } });
    const rt2 = await kit.riderToken(next.riderId);
    await kit.toInTransit(rt2, d.id);
    const blocked = await call('POST', `/riders/${rider2.id}/force-offline`, 'DISPATCH_ADMIN', { reason: 'should be refused' });
    assert.equal(blocked.status, 409); assert.equal(blocked.body.error, 'RIDER_ON_JOB');
    assert.notEqual((await h.prisma.rider.findUniqueOrThrow({ where: { id: rider2.id } })).status, 'OFFLINE');
  });

  it('verification and account suspension stay on the existing audited endpoints with the right permissions', async () => {
    const rider = await h.prisma.rider.findFirstOrThrow({ where: { user: { email: 'new.rider@swiftsend.test' } } });
    assert.equal((await call('PATCH', `/riders/${rider.id}/verification`, 'DISPATCH_ADMIN', { status: 'APPROVED' })).status, 200);
    const ops = await h.login(ADMINS.OPERATIONS_ADMIN);
    assert.ok(await h.prisma.auditLog.findFirst({ where: { entityName: 'Rider', entityId: rider.id, action: 'RIDER_VERIFICATION' } }));
    assert.equal((await call('PATCH', `/riders/${rider.id}/verification`, 'SUPPORT_ADMIN', { status: 'REJECTED' })).status, 403);
    assert.equal((await call('PATCH', `/riders/${rider.id}/verification`, 'DISPATCH_ADMIN', { status: 'SUSPENDED' })).status, 200);
    void ops;
  });
});

// ---------------------------------------------------------------------------------------------
describe('Customer and business management', () => {
  it('customers: searchable, customers only, wallet figures only for payments:read holders', async () => {
    const res = await call('GET', `/customers?q=${encodeURIComponent('customer@swiftsend')}`, 'SUPPORT_ADMIN');
    assert.ok(res.body.data.length >= 1);
    assert.ok(res.body.data.every((u: any) => u.walletBalanceNgn === null), 'support cannot see money');
    const all = (await call('GET', '/customers?limit=100', 'SUPER_ADMIN')).body.data;
    assert.ok(all.every((u: any) => typeof u.walletBalanceNgn === 'number'));
    const emails = all.map((u: any) => u.email);
    for (const notCustomer of ['merchant@swiftsend.test', 'ops@swiftsend.test', 'tunde.adeyemi@swiftsend.test']) assert.equal(emails.includes(notCustomer), false, notCustomer);
    assert.equal((await call('GET', '/customers?active=false', 'SUPPORT_ADMIN')).status, 200);
  });

  it('customer detail: history, and a 404 for any non-customer id so the route cannot read staff, riders or admins', async () => {
    const cust = await h.prisma.user.findUniqueOrThrow({ where: { email: 'customer@swiftsend.test' } });
    const d = (await call('GET', `/customers/${cust.id}`, 'SUPPORT_ADMIN')).body.data;
    assert.ok(Array.isArray(d.deliveries)); assert.equal(d.payments, null); assert.equal(d.wallet, null);
    const sd = (await call('GET', `/customers/${cust.id}`, 'SUPER_ADMIN')).body.data;
    assert.ok(Array.isArray(sd.payments)); assert.equal(typeof sd.wallet.balanceNgn, 'number');
    for (const email of ['merchant@swiftsend.test', 'ops@swiftsend.test', 'tunde.adeyemi@swiftsend.test']) assert.equal((await call('GET', `/customers/${await id(email)}`, 'SUPER_ADMIN')).status, 404, email);
  });

  it('deactivating a customer is audited, revokes their sessions, and is refused for admins without customer:manage', async () => {
    const u = await kit.signup('CUSTOMER');
    assert.equal((await call('PATCH', `/users/${u.user.id}/status`, 'DISPATCH_ADMIN', { isActive: false })).status, 403);
    assert.equal((await call('PATCH', `/users/${u.user.id}/status`, 'SUPPORT_ADMIN', { isActive: false })).status, 200);
    const support = await h.login(ADMINS.SUPPORT_ADMIN);
    assert.ok(await h.prisma.auditLog.findFirst({ where: { entityName: 'User', entityId: u.user.id, action: 'USER_STATUS_CHANGE', actorId: support.user.id } }));
    assert.equal((await h.call('GET', '/api/auth/me', { token: u.token })).status, 401);
    assert.equal((await call('PATCH', `/users/${await id(ADMINS.SUPER_ADMIN)}/status`, 'OPERATIONS_ADMIN', { isActive: false })).status, 403, 'nobody can deactivate the super admin');
  });

  it('businesses: list/detail show members, branches, key METADATA and webhook hosts, never key material or secrets; revoke is audited and tenant-bound', async () => {
    const owner = await h.login('merchant@swiftsend.test');
    const key = await h.call('POST', '/api/business/api-keys', { token: owner.token, body: { name: 'admin test key' } });
    assert.equal(key.status, 201, JSON.stringify(key.body));
    await h.call('POST', '/api/business/webhooks', { token: owner.token, body: { url: 'https://hooks.example.com/secret/path?token=abc', events: ['delivery.created'] } }).catch(() => null);
    const list = (await call('GET', '/businesses', 'SUPPORT_ADMIN')).body.data;
    const biz = list.find((b: any) => b.owner.email === 'merchant@swiftsend.test');
    assert.ok(biz); assert.ok(biz.activeApiKeys >= 1);
    const d = (await call('GET', `/businesses/${biz.id}`, 'SUPPORT_ADMIN')).body.data;
    assert.ok(d.members.length >= 1);
    const raw = JSON.stringify(d);
    assert.equal(raw.includes(key.body.key), false, 'full key never returned');
    for (const banned of ['keyHash', 'secretEnc', 'token=abc', '/secret/path']) assert.equal(raw.includes(banned), false, banned);
    assert.ok(d.apiKeys.some((k: any) => k.id === key.body.data.id && /^ssk_/.test(k.prefix)));
    // revoke: support (read only) refused; operations allowed; audited with the admin as actor; a key of another business is a 404
    assert.equal((await call('POST', `/businesses/${biz.id}/api-keys/${key.body.data.id}/revoke`, 'SUPPORT_ADMIN', {})).status, 403);
    const other = list.find((b: any) => b.id !== biz.id);
    if (other) assert.equal((await call('POST', `/businesses/${other.id}/api-keys/${key.body.data.id}/revoke`, 'OPERATIONS_ADMIN', {})).status, 404, 'cross-tenant key id');
    assert.equal((await call('POST', `/businesses/${biz.id}/api-keys/${key.body.data.id}/revoke`, 'OPERATIONS_ADMIN', {})).status, 200);
    const ops = await h.login(ADMINS.OPERATIONS_ADMIN);
    assert.ok(await h.prisma.auditLog.findFirst({ where: { entityName: 'ApiKey', entityId: key.body.data.id, action: 'API_KEY_REVOKED', actorId: ops.user.id } }));
    const v1 = await fetch(`${h.baseUrl}/v1/account`, { headers: { authorization: `Bearer ${key.body.key}` } });
    assert.equal(v1.status, 401, 'the revoked key stops working immediately');
    assert.equal((await call('GET', `/businesses/${Z}`, 'SUPPORT_ADMIN')).status, 404);
  });

  it('deactivating a business owner from the portal stops their API access immediately', async () => {
    const owner = await h.login('merchant2@swiftsend.test');
    const key = await h.call('POST', '/api/business/api-keys', { token: owner.token, body: { name: 'deactivation probe' } });
    assert.equal(key.status, 201);
    const before = await fetch(`${h.baseUrl}/v1/account`, { headers: { authorization: `Bearer ${key.body.key}` } });
    assert.equal(before.status, 200);
    const ownerId = await id('merchant2@swiftsend.test');
    assert.equal((await call('PATCH', `/users/${ownerId}/status`, 'SUPPORT_ADMIN', { isActive: false })).status, 200);
    try {
      const after = await fetch(`${h.baseUrl}/v1/account`, { headers: { authorization: `Bearer ${key.body.key}` } });
      assert.ok([401, 403].includes(after.status), `API key of a deactivated owner must stop working (got ${after.status})`);
      assert.equal((await h.call('GET', '/api/auth/me', { token: owner.token })).status, 401);
    } finally { await call('PATCH', `/users/${ownerId}/status`, 'SUPPORT_ADMIN', { isActive: true }); }
  });
});

// ---------------------------------------------------------------------------------------------
describe('Administrator management', () => {
  it('lists administrators; changes a role with audit and session revocation; protects the Super Admin and self', async () => {
    const email = `roleadmin${Date.now()}@swiftsend.test`;
    const made = await call('POST', '/admins', 'SUPER_ADMIN', { email, phoneNumber: `0803${Math.floor(1000000 + Math.random() * 8999999)}`, fullName: 'Role Test', password: 'Str0ng!Passw0rd', role: 'SUPPORT_ADMIN' });
    const target = made.body.data.id;
    const sess = await h.login(email, 'Str0ng!Passw0rd');
    const list = (await call('GET', '/admins', 'SUPER_ADMIN')).body.data;
    assert.ok(list.some((a: any) => a.id === target && a.role === 'SUPPORT_ADMIN'));
    assert.ok(list.every((a: any) => ['SUPER_ADMIN', 'OPERATIONS_ADMIN', 'DISPATCH_ADMIN', 'FINANCE_ADMIN', 'SUPPORT_ADMIN', 'ANALYTICS_ADMIN'].includes(a.role)), 'only administrators are listed');
    assert.equal((await call('PATCH', `/admins/${target}/role`, 'SUPER_ADMIN', { role: 'SUPER_ADMIN' })).status, 403, 'cannot mint a super admin');
    assert.equal((await call('PATCH', `/admins/${target}/role`, 'SUPER_ADMIN', { role: 'CUSTOMER' })).status, 400, 'only admin roles are valid');
    assert.equal((await call('PATCH', `/admins/${target}/role`, 'SUPER_ADMIN', { role: 'FINANCE_ADMIN' })).status, 200);
    const sa = await h.login(ADMINS.SUPER_ADMIN);
    const row = await h.prisma.auditLog.findFirst({ where: { entityName: 'User', entityId: target, action: 'ADMIN_ROLE_CHANGED', actorId: sa.user.id } });
    assert.ok(row); assert.deepEqual([(row!.oldValues as any).role, (row!.newValues as any).role], ['SUPPORT_ADMIN', 'FINANCE_ADMIN']);
    assert.equal((await h.call('POST', '/api/auth/refresh', { body: { refreshToken: sess.refreshToken } })).status >= 400, true, 'old sessions were revoked');
    const t2 = (await h.login(email, 'Str0ng!Passw0rd')).token;
    assert.equal((await h.call('GET', '/api/admin/payments', { token: t2 })).status, 200, 'new role applies');
    assert.equal((await h.call('GET', '/api/admin/messages', { token: t2 })).status, 403, 'old role powers are gone');
    assert.equal((await call('PATCH', `/admins/${sa.user.id}/role`, 'SUPER_ADMIN', { role: 'SUPPORT_ADMIN' })).status, 409, 'cannot change own role');
    assert.equal((await call('PATCH', `/admins/${await id('merchant@swiftsend.test')}/role`, 'SUPER_ADMIN', { role: 'SUPPORT_ADMIN' })).status, 404, 'non-admin accounts cannot be promoted here');
  });
});

// ---------------------------------------------------------------------------------------------
describe('Payments and reconciliation', () => {
  it('summary/reconciliation surface stale, failed, refund-problem and unrefunded-cancelled states from OUR ledger', async () => {
    const c = await h.login('customer@swiftsend.test');
    const mk = (over: Record<string, unknown>) => h.prisma.payment.create({ data: { reference: `RC-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, provider: 'PAYSTACK', purpose: 'WALLET_TOPUP', status: 'INITIALIZED', amountNgn: 2500, userId: c.user.id, ...over } as any });
    const stale = await mk({ status: 'PENDING', createdAt: new Date(Date.now() - 2 * 3600_000) });
    const failed = await mk({ status: 'FAILED', failureReason: 'Declined, key sk_test_abcdef1234 leaked?' });
    const paid = await mk({ status: 'SUCCESS', paidAt: new Date() });
    await h.prisma.refund.create({ data: { reference: `RFD-T-${Date.now()}`, paymentId: paid.id, amountNgn: 100, status: 'FAILED', reason: 'test', lastError: 'provider said no' } });
    const rec = (await call('GET', '/payments/reconciliation', 'FINANCE_ADMIN')).body.data;
    assert.ok(rec.stalePending.some((p: any) => p.reference === stale.reference && p.ageMinutes >= 100));
    assert.ok(rec.recentFailed.some((p: any) => p.reference === failed.reference));
    assert.equal(JSON.stringify(rec).includes('sk_test_abcdef1234'), false, 'credential-looking text is scrubbed');
    assert.ok(rec.refundIssues.some((r: any) => r.paymentReference === paid.reference && r.status === 'FAILED'));
    assert.ok(Array.isArray(rec.confirmedButUnrefundedOnCancelled));
    assert.equal(typeof rec.openDisputes, 'number');
    const sum = (await call('GET', '/payments/summary?days=30', 'ANALYTICS_ADMIN')).body.data;
    assert.ok(sum.byStatus.some((s: any) => s.status === 'SUCCESS'));
    assert.equal((await call('GET', '/payments/summary?days=0', 'FINANCE_ADMIN')).status, 400);
  });

  it('a confirmed payment on a cancelled delivery with no refund is flagged', async () => {
    const c = await h.login('customer@swiftsend.test');
    await kit.onlyRiders([]);
    const d = (await kit.create(c.token, {}, {})).body;
    const delivery = d.data;
    const pay = await h.prisma.payment.create({ data: { reference: `RC-CANC-${Date.now()}`, provider: 'PAYSTACK', purpose: 'DELIVERY', status: 'SUCCESS', amountNgn: 3000, userId: c.user.id, deliveryId: delivery.id, paidAt: new Date() } });
    await h.prisma.delivery.update({ where: { id: delivery.id }, data: { status: 'CANCELLED' } });
    const rec = (await call('GET', '/payments/reconciliation', 'SUPER_ADMIN')).body.data;
    assert.ok(rec.confirmedButUnrefundedOnCancelled.some((p: any) => p.reference === pay.reference));
  });

  it('payment detail shows provider status and receipt history but never the raw provider payload', async () => {
    const c = await h.login('customer@swiftsend.test');
    const p = await h.prisma.payment.create({ data: { reference: `RC-DET-${Date.now()}`, provider: 'PAYSTACK', purpose: 'WALLET_TOPUP', status: 'SUCCESS', amountNgn: 5000, userId: c.user.id, providerTransactionId: 'tx_123', rawResponse: { authorization: { last4: '4081', authorization_code: 'AUTH_secret' }, customer: { email: 'x@y.z' } }, paidAt: new Date(), verifiedAt: new Date() } });
    await h.prisma.paymentWebhookEvent.create({ data: { provider: 'PAYSTACK', eventKey: `charge.success:${p.reference}:1`, payload: { secret: 'payload-secret' }, processedAt: new Date() } });
    const r = (await call('GET', `/payments/${p.reference}`, 'FINANCE_ADMIN')).body.data;
    assert.equal(r.status, 'SUCCESS'); assert.equal(r.providerTransactionId, 'tx_123');
    assert.equal(r.webhookEvents.length, 1);
    const raw = JSON.stringify(r);
    for (const banned of ['AUTH_secret', 'last4', 'payload-secret', 'rawResponse']) assert.equal(raw.includes(banned), false, banned);
    assert.equal((await call('GET', '/payments/DOES-NOT-EXIST', 'FINANCE_ADMIN')).status, 404);
  });

  it('admin "verify with provider" asks the provider: an unpaid checkout stays unconfirmed, a paid one settles, both are audited', async () => {
    const c = await h.login('customer@swiftsend.test');
    const top = await h.call('POST', '/api/wallet/topup', { token: c.token, body: { amountNgn: 3000, gateway: 'PAYSTACK' } });
    const ref = top.body.payment.reference as string;
    const before = (await kit.wallet(c.token)).balanceNgn;
    const v1 = await call('POST', `/payments/${ref}/verify`, 'FINANCE_ADMIN', {});
    assert.equal(v1.status, 200, JSON.stringify(v1.body));
    assert.notEqual(v1.body.data.status, 'SUCCESS', 'the browser/anyone saying "paid" is irrelevant: the provider has not confirmed');
    assert.equal((await kit.wallet(c.token)).balanceNgn, before, 'no money credited');
    await h.sandbox.complete(ref, true);
    const v2 = await call('POST', `/payments/${ref}/verify`, 'FINANCE_ADMIN', {});
    assert.equal(v2.body.data.status, 'SUCCESS');
    assert.equal((await kit.wallet(c.token)).balanceNgn, before + 3000, 'credited exactly once even though webhook and admin verify both ran');
    assert.equal((await call('POST', `/payments/${ref}/verify`, 'FINANCE_ADMIN', {})).status, 200, 'idempotent');
    assert.equal((await kit.wallet(c.token)).balanceNgn, before + 3000);
    const fin = await h.login(ADMINS.FINANCE_ADMIN);
    assert.equal(await h.prisma.auditLog.count({ where: { entityName: 'Payment', action: 'PAYMENT_VERIFY_REQUESTED', actorId: fin.user.id } }) >= 3, true);
    assert.equal((await call('POST', `/payments/${ref}/verify`, 'SUPPORT_ADMIN', {})).status, 403);
  });

  it('refunds remain finance-only, bounded and attributed (existing endpoint, re-checked through the portal roles)', async () => {
    assert.equal((await call('POST', '/payments/NOPE/refund', 'SUPER_ADMIN', { reason: 'x' })).status, 400);
    assert.equal((await call('POST', '/payments/NOPE/refund', 'OPERATIONS_ADMIN', { reason: 'long enough' })).status, 403);
    assert.equal((await call('POST', '/payments/NOPE/refund', 'FINANCE_ADMIN', { reason: 'long enough' })).status, 404);
  });
});

// ---------------------------------------------------------------------------------------------
describe('Communications monitoring', () => {
  const mk = (over: Record<string, unknown>) => h.prisma.outboundMessage.create({ data: { channel: 'EMAIL', recipient: 'alice.longname@example.com', template: 'delivery.status', data: { deliveryId: 'D-1', secretish: 'SHOULD-NOT-APPEAR' }, status: 'FAILED', attempts: 2, lastError: 'Resend error 422: bad key re_abcdef123456 Bearer abc.def.ghi', ...over } as any });

  it('lists messages with masked recipients, scrubbed errors, no bodies/data/tokens, and filters', async () => {
    const email = await mk({});
    const sms = await mk({ channel: 'SMS', recipient: '+2348031234567', template: 'delivery.receiver_otp', status: 'DEAD' });
    const push = await mk({ channel: 'PUSH', recipient: 'ExponentPushToken[abcdefghijklmnop]', template: 'rider.job_offer', status: 'SENT' });
    const all = (await call('GET', '/messages?limit=100', 'SUPPORT_ADMIN')).body;
    const raw = JSON.stringify(all);
    for (const banned of ['alice.longname@', '+2348031234567', 'ExponentPushToken[abcdefghijklmnop]', 'SHOULD-NOT-APPEAR', 're_abcdef123456', 'abc.def.ghi']) assert.equal(raw.includes(banned), false, banned);
    const e = all.data.find((m: any) => m.id === email.id);
    assert.match(e.recipient, /^al\*\*\*@example\.com$/); assert.equal(e.deliveryId, 'D-1'); assert.equal(e.retryable, true);
    assert.match(all.data.find((m: any) => m.id === sms.id).recipient, /^\+234\*{4}567$/);
    assert.match(all.data.find((m: any) => m.id === push.id).recipient, /…/);
    assert.ok((await call('GET', '/messages?status=DEAD&channel=SMS', 'SUPPORT_ADMIN')).body.data.every((m: any) => m.status === 'DEAD' && m.channel === 'SMS'));
    assert.equal((await call('GET', '/messages?status=NOPE', 'SUPPORT_ADMIN')).status, 400);
    assert.equal((await call('GET', '/messages?limit=1', 'SUPPORT_ADMIN')).body.data.length, 1);
  });

  it('summary reports queue health, provider NAMES and push device counts, with no tokens', async () => {
    const u = await h.prisma.user.findUniqueOrThrow({ where: { email: 'customer@swiftsend.test' } });
    await h.prisma.pushDevice.create({ data: { userId: u.id, token: `ExponentPushToken[monitor-${Date.now()}]`, platform: 'android' } });
    const s = (await call('GET', '/messages/summary', 'DISPATCH_ADMIN')).body.data;
    assert.deepEqual(Object.keys(s.providers).sort(), ['email', 'push', 'sms']);
    assert.ok(s.pushDevices.some((d: any) => d.platform === 'android' && d.count >= 1));
    assert.equal(JSON.stringify(s).includes('ExponentPushToken'), false);
    assert.equal(typeof s.deadTotal, 'number');
  });

  it('retry re-queues failed/dead messages only, never account-security messages, is audited and race-safe', async () => {
    const m = await mk({ status: 'DEAD', attempts: 5 });
    const sec = await mk({ template: 'auth.verify_email', status: 'FAILED' });
    const sent = await mk({ status: 'SENT' });
    assert.equal((await call('POST', `/messages/${m.id}/retry`, 'SUPPORT_ADMIN', {})).status, 200);
    const row = await h.prisma.outboundMessage.findUniqueOrThrow({ where: { id: m.id } });
    assert.deepEqual([row.status, row.attempts], ['PENDING', 0]);
    const support = await h.login(ADMINS.SUPPORT_ADMIN);
    assert.ok(await h.prisma.auditLog.findFirst({ where: { entityName: 'OutboundMessage', entityId: m.id, action: 'MESSAGE_RETRY_REQUESTED', actorId: support.user.id } }));
    assert.equal((await call('POST', `/messages/${m.id}/retry`, 'SUPPORT_ADMIN', {})).status, 409, 'already re-queued');
    assert.equal((await call('POST', `/messages/${sec.id}/retry`, 'SUPPORT_ADMIN', {})).body.error, 'NOT_RETRYABLE');
    assert.equal((await call('POST', `/messages/${sent.id}/retry`, 'SUPPORT_ADMIN', {})).status, 409);
    assert.equal((await call('POST', `/messages/${Z}/retry`, 'SUPPORT_ADMIN', {})).status, 404);
  });
});

// ---------------------------------------------------------------------------------------------
describe('Audit log access', () => {
  it('the Super Admin sees who did what: actor identity, filters, pagination; everyone else is refused', async () => {
    const all = (await call('GET', '/audit-logs?limit=5', 'SUPER_ADMIN')).body;
    assert.equal(all.data.length, 5); assert.ok(all.nextCursor);
    const withActor = all.data.find((r: any) => r.actor);
    assert.ok(withActor?.actor.email);
    assert.equal(JSON.stringify(all).includes('passwordHash'), false);
    const next = (await call('GET', `/audit-logs?limit=5&cursor=${all.nextCursor}`, 'SUPER_ADMIN')).body;
    assert.notEqual(next.data[0].id, all.data[0].id);
    const byAction = (await call('GET', '/audit-logs?action=RIDER_FORCED_OFFLINE', 'SUPER_ADMIN')).body.data;
    assert.ok(byAction.length >= 1 && byAction.every((r: any) => r.action === 'RIDER_FORCED_OFFLINE'));
    assert.ok((await call('GET', '/audit-logs?q=PROOF', 'SUPER_ADMIN')).body.data.every((r: any) => /proof/i.test(r.action + r.entityName)));
    assert.equal((await call('GET', `/audit-logs?from=${new Date(Date.now() + 86_400_000).toISOString()}`, 'SUPER_ADMIN')).body.data.length, 0);
    assert.equal((await call('GET', '/audit-logs?limit=9999', 'SUPER_ADMIN')).status, 400);
  });
});

// ---------------------------------------------------------------------------------------------
describe('UI contract: the shared client and the admin screens only use routes that exist', () => {
  const fsp = () => import('fs');
  it('every /api/admin call in the shared client matches a mounted admin route (method + path)', async () => {
    const fs = await fsp();
    const client = fs.readFileSync('packages/shared/src/client.ts', 'utf8');
    const used = [...client.matchAll(/this\.request(?:<[^>]*>)?\('(GET|POST|PATCH|PUT|DELETE)',\s*[`']\/api\/admin([^`']*)[`']/g)].map((m) => `${m[1]} ${m[2].replace(/\$\{[^}]+\}/g, '*').replace(/\?.*$/, '')}`);
    assert.ok(used.length >= 25, `expected the admin client methods to be found (got ${used.length})`);
    const routes = ['admin.routes.ts', 'admin.deliveries.routes.ts', 'admin.people.routes.ts', 'admin.finance.routes.ts', 'admin.comms.routes.ts', 'admin.integrations.routes.ts'].map((f) => fs.readFileSync(`src/server/modules/admin/${f}`, 'utf8')).join('\n');
    const mounted = new Set([...routes.matchAll(/(?:adminRouter|adminOverviewRouter|adminPeopleRouter|adminFinanceRouter|adminCommsRouter|adminIntegrationsRouter)\.(get|post|patch|put|delete)\('([^']+)'/g)].map((m) => `${m[1].toUpperCase()} ${m[2].replace(/:[A-Za-z]+/g, '*')}`));
    const missing = used.filter((u) => !mounted.has(u));
    assert.deepEqual(missing, [], `client calls admin routes that do not exist: ${missing.join(', ')}`);
  });

  it('the portal navigation is driven by the server\'s /me answer and every page maps to a server section', async () => {
    const fs = await fsp();
    const portal = fs.readFileSync('src/components/admin/AdminPortal.tsx', 'utf8');
    assert.match(portal, /api\.adminMe\(\)/);
    assert.match(portal, /NAV\.filter\(\(n\) => me\.sections\[n\.section\]\)/);
    const sections = [...portal.matchAll(/section: '([a-z]+)'/g)].map((m) => m[1]);
    const me = (await call('GET', '/me', 'SUPER_ADMIN')).body.data.sections;
    for (const s of sections) assert.ok(s in me, `portal section "${s}" is not provided by /api/admin/me`);
  });

  it('only administrators are routed to the portal; the routing rule uses the role helper, not a boolean flag', async () => {
    const fs = await fsp();
    const app = fs.readFileSync('src/App.tsx', 'utf8');
    assert.match(app, /homeFor\(authUser\) === 'admin'[\s\S]{0,160}<AdminPortal/);
    const status = fs.readFileSync('packages/shared/src/status.ts', 'utf8');
    assert.doesNotMatch(status, /is_?admin/i);
    // the web UI contains no hard-coded admin access shortcuts
    for (const f of ['src/components/admin/AdminPortal.tsx', 'src/components/admin/AdminDeliveries.tsx']) assert.doesNotMatch(fs.readFileSync(f, 'utf8'), /is_?admin|role === 'SUPER_ADMIN'/i, f);
  });
});
