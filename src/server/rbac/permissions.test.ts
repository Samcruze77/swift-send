import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hasPermission, permissionsFor, PERMISSIONS, normalizeRole } from './permissions';

test('super admin has every permission', () => {
  assert.equal(permissionsFor(['SUPER_ADMIN']).size, PERMISSIONS.length);
});

test('only super admin can manage admins/roles or view audit logs', () => {
  for (const r of ['OPERATIONS_ADMIN', 'DISPATCH_ADMIN', 'FINANCE_ADMIN', 'SUPPORT_ADMIN', 'ANALYTICS_ADMIN', 'BUSINESS_OWNER', 'RIDER', 'CUSTOMER']) {
    assert.equal(hasPermission([r], 'admins:manage'), false, r);
    assert.equal(hasPermission([r], 'roles:manage'), false, r);
    assert.equal(hasPermission([r], 'audit:view'), false, r);
  }
});

test('admin roles are scoped to their function', () => {
  assert.equal(hasPermission(['FINANCE_ADMIN'], 'payouts:manage'), true);
  assert.equal(hasPermission(['FINANCE_ADMIN'], 'dispatch:manage'), false);
  assert.equal(hasPermission(['DISPATCH_ADMIN'], 'payouts:manage'), false);
  assert.equal(hasPermission(['SUPPORT_ADMIN'], 'pricing:manage'), false);
});

test('customers, riders and businesses cannot read every delivery', () => {
  for (const r of ['CUSTOMER', 'RIDER', 'BUSINESS_OWNER']) assert.equal(hasPermission([r], 'delivery:read:any'), false, r);
});

test('legacy roles map to canonical roles; unknown roles get nothing', () => {
  assert.equal(normalizeRole('DISPATCH_CONTROLLER'), 'DISPATCH_ADMIN');
  assert.equal(normalizeRole('MERCHANT_USER'), 'BUSINESS_STAFF');
  assert.equal(permissionsFor(['HACKER']).size, 0);
});

test('multiple roles union their permissions', () => {
  assert.equal(hasPermission(['FINANCE_ADMIN', 'DISPATCH_ADMIN'], 'dispatch:manage'), true);
});

test('wallet permissions: owners can fund, staff and riders can only view, admins hold neither', () => {
  assert.equal(hasPermission(['CUSTOMER'], 'wallet:topup:own'), true);
  assert.equal(hasPermission(['BUSINESS_OWNER'], 'wallet:topup:own'), true);
  assert.equal(hasPermission(['BUSINESS_STAFF'], 'wallet:topup:own'), false);
  assert.equal(hasPermission(['BUSINESS_STAFF'], 'wallet:read:own'), true);
  assert.equal(hasPermission(['RIDER'], 'wallet:topup:own'), false);
  assert.equal(hasPermission(['RIDER'], 'wallet:read:own'), true);
  for (const r of ['DISPATCH_ADMIN', 'SUPPORT_ADMIN', 'ANALYTICS_ADMIN', 'OPERATIONS_ADMIN']) assert.equal(hasPermission([r], 'wallet:topup:own'), false, r);
});

test('requireAnyPermission / requirePermission answer 401 without a user and 403 without the permission', async () => {
  const { requireAnyPermission, requirePermission } = await import('./permissions');
  const mkRes = () => { const r: any = { code: 0, status(c: number) { r.code = c; return r; }, json() { return r; } }; return r; };
  const run = (mw: any, user?: any) => { const res = mkRes(); let nexted = false; mw({ user }, res, () => { nexted = true; }); return { code: res.code, nexted }; };
  assert.deepEqual(run(requireAnyPermission('audit:view')), { code: 401, nexted: false });
  assert.deepEqual(run(requireAnyPermission('audit:view'), { role: 'CUSTOMER' }), { code: 403, nexted: false });
  assert.deepEqual(run(requireAnyPermission('audit:view', 'delivery:read:own'), { role: 'CUSTOMER' }), { code: 0, nexted: true });
  assert.deepEqual(run(requirePermission('audit:view', 'admins:manage'), { role: 'SUPER_ADMIN' }), { code: 0, nexted: true });
  assert.deepEqual(run(requirePermission('audit:view', 'admins:manage'), { role: 'FINANCE_ADMIN' }), { code: 403, nexted: false });
});
