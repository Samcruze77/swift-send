// Admin access control helpers.
//
// Two independent server-side checks protect every /api/admin route:
//   1. requireAdminRole      the caller's role must be an administrative role (customers, riders, business users and API
//                            keys are refused with 403 no matter what permissions they might hold),
//   2. requirePermission(..) the specific permission for that route (permissions come from the role matrix in rbac/).
// The UI hides what would be refused, but never decides anything.
import type { NextFunction, Response } from 'express';
import type { AuthenticatedRequest } from '../../auth/auth.types';

export const ADMIN_ROLES = ['OPERATIONS_ADMIN', 'DISPATCH_ADMIN', 'FINANCE_ADMIN', 'SUPPORT_ADMIN', 'ANALYTICS_ADMIN', 'SUPER_ADMIN'] as const;
export type AdminRole = (typeof ADMIN_ROLES)[number];
export const isAdminRole = (r: string): r is AdminRole => (ADMIN_ROLES as readonly string[]).includes(r);

export function requireAdminRole(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  if (!req.user) { res.status(401).json({ success: false, error: 'UNAUTHORIZED', message: 'Authentication required.' }); return; }
  // an API key principal acts as a business owner and is never an administrator
  if (!isAdminRole(req.user.role) || req.user.apiKeyId) { res.status(403).json({ success: false, error: 'FORBIDDEN', message: 'Administrator access required.' }); return; }
  next();
}

// ---- masking: monitoring screens never show full contact details or push tokens ---------------------------------
export function maskRecipient(channel: string, value: string): string {
  if (channel === 'EMAIL') {
    const [local, domain] = value.split('@');
    return domain ? `${local.slice(0, 2)}***@${domain}` : '***';
  }
  if (channel === 'SMS') return value.length > 4 ? `${value.slice(0, 4)}****${value.slice(-3)}` : '****';
  return value.length > 12 ? `${value.slice(0, 8)}…${value.slice(-4)}` : '…'; // push token
}

/** Provider error text is shortened and scrubbed of anything that looks like a credential before it reaches a screen. */
export function safeError(e: string | null | undefined): string | null {
  if (!e) return null;
  return e.replace(/(bearer\s+)[A-Za-z0-9._-]+/gi, '$1***').replace(/\b(re_|sk_|pk_|tk_|ssk_)[A-Za-z0-9_]+/g, '$1***').slice(0, 200);
}

/**
 * Payment as shown to administrators: the checkout URL (which carries the provider's access code) and raw provider failure text are
 * never included. Administrators read ledger state; they do not need, and must not be able to reuse, a customer's open checkout.
 */
export function adminPaymentView<T extends { authorizationUrl: string | null; failureReason: string | null }>(p: T): T {
  return { ...p, authorizationUrl: null, failureReason: safeError(p.failureReason) };
}

/**
 * Audit values are shown to administrators, so URLs inside them are reduced to scheme + host (webhook URLs routinely carry secrets in
 * the path or query string). Applied when reading, so it also covers entries written before the write-side fix.
 */
export function scrubAuditValue(v: unknown): unknown {
  if (typeof v === 'string') {
    if (!/^https?:\/\//i.test(v)) return v;
    try { return `${new URL(v).origin}/…`; } catch { return '[url]'; }
  }
  if (Array.isArray(v)) return v.map(scrubAuditValue);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, scrubAuditValue(x)]));
  return v;
}
