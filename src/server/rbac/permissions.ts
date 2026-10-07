// Permission-based RBAC. Authorization is checked against permissions, never a boolean is_admin.
// This is the code-level seed of the roles/permissions/user_roles tables (see docs/ARCHITECTURE.md);
// once those tables exist, the same `hasPermission` contract is backed by the database.
import type { NextFunction, Response } from 'express';
import type { AuthenticatedRequest } from '../auth/auth.types';

export const PERMISSIONS = [
  'delivery:create', 'delivery:read:own', 'delivery:read:any', 'delivery:cancel:own', 'delivery:update_status:assigned',
  'delivery:manage', 'dispatch:manage', 'rider:manage', 'rider:self', 'customer:manage',
  'business:read:own', 'business:manage', 'business:staff:manage', 'business:api_keys:manage', 'business:webhooks:manage',
  'pricing:manage', 'zones:manage', 'payments:read', 'payments:read:own', 'payments:manage', 'business:profile:manage', 'business:branches:manage', 'delivery:rate:own', 'wallet:read:own', 'wallet:topup:own', 'commissions:manage',
  'settlements:manage', 'payouts:manage', 'integrations:manage', 'disputes:manage', 'support:manage',
  'analytics:view', 'settings:manage', 'audit:view', 'admins:manage', 'roles:manage',
  'comms:view', 'comms:manage', 'business:integrations:manage',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

export const ROLES = [
  'SUPER_ADMIN', 'OPERATIONS_ADMIN', 'DISPATCH_ADMIN', 'FINANCE_ADMIN', 'SUPPORT_ADMIN', 'ANALYTICS_ADMIN',
  'BUSINESS_OWNER', 'BUSINESS_STAFF', 'RIDER', 'CUSTOMER',
] as const;
export type Role = (typeof ROLES)[number];

/** '*' = every permission (Super Admin only). */
const ROLE_PERMISSIONS: Record<Role, readonly Permission[] | '*'> = {
  SUPER_ADMIN: '*',
  OPERATIONS_ADMIN: ['delivery:read:any', 'delivery:manage', 'rider:manage', 'customer:manage', 'business:manage', 'zones:manage', 'disputes:manage', 'analytics:view', 'comms:view', 'comms:manage', 'integrations:manage'],
  DISPATCH_ADMIN: ['delivery:read:any', 'delivery:manage', 'dispatch:manage', 'rider:manage', 'comms:view'],
  FINANCE_ADMIN: ['payments:read', 'payments:manage', 'commissions:manage', 'settlements:manage', 'payouts:manage', 'pricing:manage', 'analytics:view'],
  SUPPORT_ADMIN: ['delivery:read:any', 'customer:manage', 'support:manage', 'disputes:manage', 'comms:view', 'comms:manage'],
  ANALYTICS_ADMIN: ['analytics:view', 'delivery:read:any', 'payments:read'],
  BUSINESS_OWNER: ['delivery:create', 'delivery:read:own', 'delivery:cancel:own', 'business:read:own', 'business:staff:manage', 'business:api_keys:manage', 'business:webhooks:manage', 'business:profile:manage', 'business:branches:manage', 'business:integrations:manage', 'wallet:read:own', 'wallet:topup:own', 'payments:read:own', 'delivery:rate:own'],
  BUSINESS_STAFF: ['delivery:create', 'delivery:read:own', 'delivery:cancel:own', 'business:read:own', 'wallet:read:own', 'payments:read:own', 'delivery:rate:own'],
  RIDER: ['rider:self', 'delivery:update_status:assigned', 'delivery:read:own', 'wallet:read:own'],
  CUSTOMER: ['delivery:create', 'delivery:read:own', 'delivery:cancel:own', 'delivery:rate:own', 'wallet:read:own', 'wallet:topup:own', 'payments:read:own'],
};

/** Maps roles from the original AI Studio auth module onto the canonical role set. */
const LEGACY_ROLE_MAP: Record<string, Role> = {
  MERCHANT: 'BUSINESS_STAFF',
  MERCHANT_USER: 'BUSINESS_STAFF',
  DISPATCH_CONTROLLER: 'DISPATCH_ADMIN',
  FINANCE_OFFICER: 'FINANCE_ADMIN',
  COMPLIANCE_OFFICER: 'SUPPORT_ADMIN',
};

export function normalizeRole(role: string): Role | undefined {
  if ((ROLES as readonly string[]).includes(role)) return role as Role;
  return LEGACY_ROLE_MAP[role];
}

export function permissionsFor(roles: readonly string[]): Set<Permission> {
  const out = new Set<Permission>();
  for (const raw of roles) {
    const role = normalizeRole(raw);
    if (!role) continue;
    const grant = ROLE_PERMISSIONS[role];
    for (const p of grant === '*' ? PERMISSIONS : grant) out.add(p);
  }
  return out;
}

export function hasPermission(roles: readonly string[], permission: Permission): boolean {
  return permissionsFor(roles).has(permission);
}

/** Express guard: requires every listed permission. Always enforced server-side. */
export function requirePermission(...required: Permission[]) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ success: false, error: 'UNAUTHORIZED', message: 'Authentication required.' });
      return;
    }
    const granted = permissionsFor([req.user.role]);
    const missing = required.filter(p => !granted.has(p));
    if (missing.length) {
      res.status(403).json({ success: false, error: 'FORBIDDEN', message: 'Missing required permission.', missing });
      return;
    }
    next();
  };
}

/** Express guard: requires at least one of the listed permissions. */
export function requireAnyPermission(...anyOf: Permission[]) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ success: false, error: 'UNAUTHORIZED', message: 'Authentication required.' });
      return;
    }
    const granted = permissionsFor([req.user.role]);
    if (!anyOf.some(p => granted.has(p))) {
      res.status(403).json({ success: false, error: 'FORBIDDEN', message: 'Missing required permission.', anyOf });
      return;
    }
    next();
  };
}
