// /api/admin  (authenticated + administrative role + permission-gated; nothing here relies on an is_admin flag)
//   Every route first requires an ADMIN role (requireAdminRole), then its own permission. Customers, riders, business users and
//   API keys get 403 on all of /api/admin. More routes: admin.deliveries / people / finance / comms .routes.ts (mounted at the bottom).
//   GET   /audit-logs                  audit:view                (Super Admin only by role matrix)
//   GET   /users                       customer:manage | admins:manage
//   POST  /admins                      admins:manage             (Super Admin only; cannot mint another SUPER_ADMIN)
//   PATCH /users/:id/status            customer:manage (non-admin targets) | admins:manage (admin targets)
//   PATCH /riders/:id/verification     rider:manage
//   GET   /health                      settings:manage           (detailed infrastructure health)
import { Router, Response } from 'express';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { authenticateToken } from '../../auth/auth.middleware';
import { AuthenticatedRequest } from '../../auth/auth.types';
import { securityService } from '../../auth/security.service';
import { AuthValidator } from '../../auth/auth.validation';
import { hasPermission, requireAnyPermission, requirePermission, ROLES } from '../../rbac/permissions';
import { asyncHandler, auditMeta, HttpError, notFound } from '../../http/errors';
import { prisma } from '../../db/prisma';
import { recordAudit } from '../../audit/auditService';
import { getDetailedHealthStatus } from '../../monitoring/metrics';
import { handleRiderUnavailable } from '../dispatch/dispatch.service';
import { adminRefund, serializePayment } from '../payments/payment.service';
import { ADMIN_ROLES, adminPaymentView, isAdminRole, requireAdminRole, scrubAuditValue } from './adminAccess';
import { adminOverviewRouter } from './admin.deliveries.routes';
import { adminPeopleRouter } from './admin.people.routes';
import { adminFinanceRouter } from './admin.finance.routes';
import { adminCommsRouter } from './admin.comms.routes';
import { adminIntegrationsRouter } from './admin.integrations.routes';

export const adminRouter = Router();
adminRouter.use(asyncHandler(authenticateToken), requireAdminRole);

adminRouter.get('/health', requirePermission('settings:manage'), asyncHandler(async (_req: AuthenticatedRequest, res: Response) => {
  res.json(await getDetailedHealthStatus());
}));

adminRouter.get('/audit-logs', requirePermission('audit:view'), asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const q = z.object({
    entityName: z.string().max(60).optional(), entityId: z.string().max(80).optional(), actorId: z.string().max(64).optional(), action: z.string().max(80).optional(),
    q: z.string().trim().max(80).optional(), from: z.coerce.date().optional(), to: z.coerce.date().optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50), cursor: z.string().max(64).optional(),
  }).parse(req.query);
  const rows = await prisma.auditLog.findMany({
    where: {
      entityName: q.entityName, entityId: q.entityId, actorId: q.actorId, action: q.action,
      ...(q.q ? { OR: [{ action: { contains: q.q, mode: 'insensitive' } }, { entityName: { contains: q.q, mode: 'insensitive' } }, { entityId: { contains: q.q } }] } : {}),
      ...(q.from || q.to ? { createdAt: { gte: q.from, lte: q.to } } : {}),
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: q.limit + 1, ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
    include: { actor: { select: { id: true, fullName: true, email: true, role: true } } },
  });
  const page = rows.slice(0, q.limit);
  res.json({ success: true, count: page.length, data: page.map((r) => ({ ...r, oldValues: scrubAuditValue(r.oldValues), newValues: scrubAuditValue(r.newValues), metadata: scrubAuditValue(r.metadata) })), nextCursor: rows.length > q.limit ? page[page.length - 1].id : null });
}));

const userSelect = { id: true, email: true, phoneNumber: true, fullName: true, role: true, isActive: true, isEmailVerified: true, createdAt: true, lastLoginAt: true } satisfies Prisma.UserSelect;

adminRouter.get('/users', requireAnyPermission('customer:manage', 'admins:manage'), asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const actor = req.user!;
  const { role } = z.object({ role: z.enum(ROLES as unknown as [string, ...string[]]).optional() }).parse(req.query);
  // Support/operations admins manage end users; only holders of admins:manage can list administrators.
  const canSeeAdmins = hasPermission([actor.role], 'admins:manage');
  const where: Prisma.UserWhereInput = {
    isDeleted: false,
    ...(role ? { role: role as any } : {}),
    ...(canSeeAdmins ? {} : { role: { notIn: ADMIN_ROLES as unknown as any[] } }),
  };
  const users = await prisma.user.findMany({ where, select: userSelect, orderBy: { createdAt: 'desc' }, take: 200 });
  res.json({ success: true, count: users.length, data: users });
}));

const createAdminSchema = z.object({
  email: z.string().email(),
  phoneNumber: z.string().min(7),
  fullName: z.string().trim().min(2).max(120),
  password: z.string(),
  role: z.enum(ADMIN_ROLES),
});

adminRouter.post('/admins', requirePermission('admins:manage'), asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const body = createAdminSchema.parse(req.body);
  if (body.role === 'SUPER_ADMIN') throw new HttpError(403, 'FORBIDDEN', 'There is exactly one Super Admin; create it with the bootstrap script.');
  const pw = AuthValidator.validatePasswordStrength(body.password);
  if (!pw.strong) throw new HttpError(400, 'WEAK_PASSWORD', pw.message ?? 'Password too weak.');
  const phone = AuthValidator.normalizeAndValidateNigerianPhone(body.phoneNumber);
  if (!phone.valid) throw new HttpError(400, 'INVALID_PHONE', 'Invalid Nigerian phone number.');
  const email = body.email.toLowerCase();
  if (await prisma.user.findFirst({ where: { OR: [{ email }, { phoneNumber: phone.normalizedPhone }] } })) {
    throw new HttpError(409, 'ALREADY_EXISTS', 'An account with this email or phone already exists.');
  }
  const user = await prisma.$transaction(async (tx) => {
    const u = await tx.user.create({
      data: {
        email, phoneNumber: phone.normalizedPhone!, fullName: body.fullName, role: body.role,
        passwordHash: securityService.hashPassword(body.password), isEmailVerified: true, createdBy: req.user!.id,
      },
      select: userSelect,
    });
    await recordAudit(tx, { actorId: req.user!.id, entityName: 'User', entityId: u.id, action: 'ADMIN_CREATED', newValues: { email, role: body.role }, meta: auditMeta(req) });
    return u;
  });
  res.status(201).json({ success: true, data: user });
}));

adminRouter.patch('/users/:id/status', requireAnyPermission('customer:manage', 'admins:manage'), asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const actor = req.user!;
  const { isActive } = z.object({ isActive: z.boolean() }).parse(req.body);
  const target = await prisma.user.findFirst({ where: { id: req.params.id, isDeleted: false }, select: { id: true, role: true, isActive: true } });
  if (!target) throw notFound('User');
  if (target.id === actor.id) throw new HttpError(409, 'CANNOT_MODIFY_SELF', 'You cannot change your own account status.');
  if (target.role === 'SUPER_ADMIN') throw new HttpError(403, 'FORBIDDEN', 'The Super Admin account cannot be deactivated.');
  const needed = isAdminRole(target.role) ? 'admins:manage' : 'customer:manage';
  if (!hasPermission([actor.role], needed)) throw new HttpError(403, 'FORBIDDEN', 'Missing required permission.', { missing: [needed] });

  await prisma.$transaction(async (tx) => {
    await tx.user.update({ where: { id: target.id }, data: { isActive, updatedBy: actor.id } });
    if (!isActive) {
      await tx.refreshToken.updateMany({ where: { userId: target.id, isRevoked: false }, data: { isRevoked: true, revokedAt: new Date(), revokedReason: 'ACCOUNT_DEACTIVATED' } });
    }
    await recordAudit(tx, { actorId: actor.id, entityName: 'User', entityId: target.id, action: 'USER_STATUS_CHANGE', oldValues: { isActive: target.isActive }, newValues: { isActive }, meta: auditMeta(req) });
  });
  if (!isActive) {
    const rider = await prisma.rider.findUnique({ where: { userId: target.id } });
    if (rider) await handleRiderUnavailable(rider.id, 'account deactivated', auditMeta(req));
  }
  res.json({ success: true, data: { id: target.id, isActive } });
}));

adminRouter.patch('/riders/:id/verification', requirePermission('rider:manage'), asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const { status } = z.object({ status: z.enum(['APPROVED', 'REJECTED', 'SUSPENDED']) }).parse(req.body);
  const rider = await prisma.rider.findFirst({ where: { id: req.params.id, isDeleted: false } });
  if (!rider) throw notFound('Rider');
  await prisma.$transaction(async (tx) => {
    await tx.rider.update({
      where: { id: rider.id },
      data: { verificationStatus: status, isVerified: status === 'APPROVED', verifiedAt: status === 'APPROVED' ? new Date() : null, ...(status === 'APPROVED' ? {} : { status: 'OFFLINE' }) },
    });
    await recordAudit(tx, { actorId: req.user!.id, entityName: 'Rider', entityId: rider.id, action: 'RIDER_VERIFICATION', oldValues: { verificationStatus: rider.verificationStatus }, newValues: { verificationStatus: status }, meta: auditMeta(req) });
  });
  if (status !== 'APPROVED') await handleRiderUnavailable(rider.id, `verification ${status.toLowerCase()}`, auditMeta(req));
  res.json({ success: true, data: { id: rider.id, verificationStatus: status } });
}));

// ---------------------------------------------------------------------------------------------
// Operations: dispatch overview and payments
// ---------------------------------------------------------------------------------------------
adminRouter.get('/dispatch', requireAnyPermission('dispatch:manage', 'delivery:manage'), asyncHandler(async (_req: AuthenticatedRequest, res: Response) => {
  const [searching, offered, online, busy, offline] = await Promise.all([
    prisma.delivery.findMany({ where: { status: 'SEARCHING_FOR_RIDER' }, orderBy: { searchStartedAt: 'asc' }, take: 50, select: { id: true, trackingNumber: true, pickupZoneName: true, dropoffZoneName: true, searchStartedAt: true, dispatchAttempts: true } }),
    prisma.dispatchAssignment.findMany({ where: { status: 'OFFERED', activeDeliveryKey: { not: null } }, orderBy: { expiresAt: 'asc' }, take: 50, include: { rider: { include: { user: { select: { fullName: true } } } }, delivery: { select: { trackingNumber: true } } } }),
    prisma.rider.count({ where: { status: 'AVAILABLE_ONLINE', isDeleted: false } }),
    prisma.rider.count({ where: { status: 'ON_DELIVERY', isDeleted: false } }),
    prisma.rider.count({ where: { status: 'OFFLINE', isDeleted: false } }),
  ]);
  res.json({
    success: true,
    data: {
      searching, riders: { online, busy, offline },
      offered: offered.map((a) => ({ assignmentId: a.id, deliveryId: a.deliveryId, trackingNumber: a.delivery.trackingNumber, riderId: a.riderId, riderName: a.rider.user.fullName, expiresAt: a.expiresAt, attempt: a.attempt })),
    },
  });
}));

adminRouter.get('/payments', requirePermission('payments:read'), asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const q = z.object({ limit: z.coerce.number().int().min(1).max(100).default(50), status: z.enum(['INITIALIZED', 'PENDING', 'SUCCESS', 'FAILED', 'ABANDONED', 'REFUNDED', 'PARTIALLY_REFUNDED']).optional(), deliveryId: z.string().max(64).optional() }).parse(req.query);
  const rows = await prisma.payment.findMany({ where: { ...(q.status ? { status: q.status as any } : {}), ...(q.deliveryId ? { deliveryId: q.deliveryId } : {}) }, orderBy: { createdAt: 'desc' }, take: q.limit, include: { refunds: true } });
  res.json({ success: true, count: rows.length, data: rows.map((r) => adminPaymentView(serializePayment(r))) });
}));

adminRouter.post('/payments/:reference/refund', requirePermission('payments:manage'), asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const b = z.object({ amountNgn: z.coerce.number().positive().optional(), reason: z.string().trim().min(3).max(200) }).parse(req.body);
  const refund = await adminRefund(req.params.reference, b.amountNgn, b.reason, req.user!.id, auditMeta(req));
  res.status(202).json({ success: true, data: { reference: refund.reference, status: refund.status, amountNgn: refund.amountNgn.toNumber() } });
}));

// Overview, delivery/rider/customer/business management, reconciliation and communications monitoring.
adminRouter.use(adminOverviewRouter);
adminRouter.use(adminPeopleRouter);
adminRouter.use(adminFinanceRouter);
adminRouter.use(adminCommsRouter);
adminRouter.use(adminIntegrationsRouter);
