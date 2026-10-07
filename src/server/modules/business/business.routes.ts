// /api/business  (authenticated; every query is bound to the caller's own businessId, never to a client-supplied id)
//   GET   /                         business:read:own           profile, wallet summary, counts
//   PATCH /                         business:profile:manage     owner edits the profile (audited with before/after)
//   GET   /branches                 business:read:own
//   POST  /branches                 business:branches:manage
//   PATCH /branches/:id             business:branches:manage
//   DELETE /branches/:id            business:branches:manage    (deactivates)
//   GET   /staff                    business:staff:manage
//   POST  /staff                    business:staff:manage       owner creates a staff login
//   DELETE /staff/:userId           business:staff:manage       owner removes a staff login
//   GET   /reports/summary          business:read:own           delivery + spend summary (foundation for reports)
// API keys and webhooks live in modules/merchant (/api/business/api-keys, /api/business/webhooks).
import { Router, Response } from 'express';
import { z } from 'zod';
import { Prisma } from '@prisma/client';
import { authenticateToken } from '../../auth/auth.middleware';
import { AuthenticatedRequest } from '../../auth/auth.types';
import { requirePermission } from '../../rbac/permissions';
import { asyncHandler, auditMeta, HttpError, notFound } from '../../http/errors';
import { prisma } from '../../db/prisma';
import { recordAudit } from '../../audit/auditService';
import { securityService } from '../../auth/security.service';
import { AuthValidator } from '../../auth/auth.validation';
import { getOrCreateWallet } from '../wallet/wallet.service';

export const businessRouter = Router();
businessRouter.use(asyncHandler(authenticateToken));

function bizId(req: AuthenticatedRequest): string {
  if (!req.user!.businessId) throw new HttpError(403, 'NO_BUSINESS', 'This account is not linked to a business.');
  return req.user!.businessId;
}

const serializeBusiness = (b: any) => ({
  id: b.id, businessName: b.businessName, businessType: b.businessType, contactEmail: b.contactEmail, contactPhone: b.contactPhone,
  supportPhone: b.supportPhone, websiteUrl: b.websiteUrl, registeredAddress: b.registeredAddress, city: b.city, state: b.state,
  rcNumber: b.rcNumber, verificationStatus: b.verificationStatus, createdAt: b.createdAt,
});

businessRouter.get('/', requirePermission('business:read:own'), asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const id = bizId(req);
  const business = await prisma.business.findUniqueOrThrow({ where: { id } });
  const wallet = await getOrCreateWallet(prisma, { businessId: id });
  const [active, total, branches, staff] = await Promise.all([
    prisma.delivery.count({ where: { businessId: id, status: { in: ['PAYMENT_PENDING', 'SEARCHING_FOR_RIDER', 'RIDER_ASSIGNED', 'RIDER_ACCEPTED', 'ARRIVED_AT_PICKUP', 'PICKED_UP', 'IN_TRANSIT', 'ARRIVED_AT_DESTINATION'] } } }),
    prisma.delivery.count({ where: { businessId: id } }),
    prisma.businessBranch.count({ where: { businessId: id, isActive: true } }),
    prisma.businessMember.count({ where: { businessId: id } }),
  ]);
  res.json({ success: true, data: { ...serializeBusiness(business), wallet: { balanceNgn: wallet.balanceNgn.toNumber(), escrowLockedNgn: wallet.escrowLockedNgn.toNumber() }, counts: { activeDeliveries: active, totalDeliveries: total, branches, staff } } });
}));

const profileSchema = z.object({
  businessName: z.string().trim().min(2).max(120).optional(),
  contactEmail: z.string().email().optional(),
  contactPhone: z.string().trim().min(7).max(30).optional(),
  supportPhone: z.string().trim().max(30).nullable().optional(),
  websiteUrl: z.string().url().max(200).refine((u) => /^https?:\/\//i.test(u), 'Website must be http(s).').nullable().optional(),
  registeredAddress: z.string().trim().min(3).max(300).optional(),
  rcNumber: z.string().trim().max(40).nullable().optional(),
});

businessRouter.patch('/', requirePermission('business:profile:manage'), asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const id = bizId(req);
  const patch = profileSchema.parse(req.body); // unknown keys (verificationStatus, creditLimit, userId...) are dropped
  const updated = await prisma.$transaction(async (tx) => {
    const before = await tx.business.findUniqueOrThrow({ where: { id } });
    const after = await tx.business.update({ where: { id }, data: { ...patch, updatedBy: req.user!.id } });
    await recordAudit(tx, { actorId: req.user!.id, entityName: 'Business', entityId: id, action: 'BUSINESS_PROFILE_UPDATED', oldValues: serializeBusiness(before), newValues: serializeBusiness(after), meta: auditMeta(req) });
    return after;
  });
  res.json({ success: true, data: serializeBusiness(updated) });
}));

// ---------------------------------------------------------------------------
// Branches
// ---------------------------------------------------------------------------
const branchSchema = z.object({
  name: z.string().trim().min(2).max(80),
  address: z.string().trim().min(3).max(300),
  zoneName: z.string().trim().max(100).optional(),
  landmark: z.string().trim().max(200).optional(),
  latitude: z.coerce.number().min(-90).max(90),
  longitude: z.coerce.number().min(-180).max(180),
  contactName: z.string().trim().min(2).max(120),
  contactPhone: z.string().trim().min(7).max(30),
  notes: z.string().trim().max(300).optional(),
  isDefault: z.boolean().optional(),
});

businessRouter.get('/branches', requirePermission('business:read:own'), asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const rows = await prisma.businessBranch.findMany({ where: { businessId: bizId(req), isActive: true }, orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }] });
  res.json({ success: true, data: rows });
}));

businessRouter.post('/branches', requirePermission('business:branches:manage'), asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const businessId = bizId(req);
  const body = branchSchema.parse(req.body);
  const row = await prisma.$transaction(async (tx) => {
    const first = (await tx.businessBranch.count({ where: { businessId, isActive: true } })) === 0;
    const makeDefault = body.isDefault || first;
    if (makeDefault) await tx.businessBranch.updateMany({ where: { businessId }, data: { isDefault: false } });
    const b = await tx.businessBranch.create({ data: { ...body, businessId, isDefault: makeDefault } });
    await recordAudit(tx, { actorId: req.user!.id, entityName: 'BusinessBranch', entityId: b.id, action: 'BRANCH_CREATED', newValues: { name: b.name }, meta: auditMeta(req) });
    return b;
  });
  res.status(201).json({ success: true, data: row });
}));

businessRouter.patch('/branches/:id', requirePermission('business:branches:manage'), asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const businessId = bizId(req);
  const body = branchSchema.partial().parse(req.body);
  const existing = await prisma.businessBranch.findFirst({ where: { id: req.params.id, businessId, isActive: true } });
  if (!existing) throw notFound('Branch');
  const row = await prisma.$transaction(async (tx) => {
    if (body.isDefault) await tx.businessBranch.updateMany({ where: { businessId }, data: { isDefault: false } });
    const b = await tx.businessBranch.update({ where: { id: existing.id }, data: body });
    await recordAudit(tx, { actorId: req.user!.id, entityName: 'BusinessBranch', entityId: b.id, action: 'BRANCH_UPDATED', oldValues: existing, newValues: b, meta: auditMeta(req) });
    return b;
  });
  res.json({ success: true, data: row });
}));

businessRouter.delete('/branches/:id', requirePermission('business:branches:manage'), asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const businessId = bizId(req);
  const existing = await prisma.businessBranch.findFirst({ where: { id: req.params.id, businessId, isActive: true } });
  if (!existing) throw notFound('Branch');
  await prisma.$transaction(async (tx) => {
    await tx.businessBranch.update({ where: { id: existing.id }, data: { isActive: false, isDefault: false } });
    await recordAudit(tx, { actorId: req.user!.id, entityName: 'BusinessBranch', entityId: existing.id, action: 'BRANCH_DEACTIVATED', meta: auditMeta(req) });
  });
  res.json({ success: true });
}));

// ---------------------------------------------------------------------------
// Staff accounts
// ---------------------------------------------------------------------------
const staffSchema = z.object({ email: z.string().email(), phoneNumber: z.string().min(7), fullName: z.string().trim().min(2).max(120), password: z.string() });

businessRouter.get('/staff', requirePermission('business:staff:manage'), asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const rows = await prisma.businessMember.findMany({ where: { businessId: bizId(req) }, include: { user: { select: { id: true, email: true, fullName: true, phoneNumber: true, isActive: true, role: true, lastLoginAt: true } } }, orderBy: { createdAt: 'asc' } });
  res.json({ success: true, data: rows.map((m) => ({ ...m.user, memberRole: m.role })) });
}));

businessRouter.post('/staff', requirePermission('business:staff:manage'), asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const businessId = bizId(req);
  const body = staffSchema.parse(req.body);
  const pw = AuthValidator.validatePasswordStrength(body.password);
  if (!pw.strong) throw new HttpError(400, 'WEAK_PASSWORD', pw.message ?? 'Password too weak.');
  const phone = AuthValidator.normalizeAndValidateNigerianPhone(body.phoneNumber);
  if (!phone.valid) throw new HttpError(400, 'INVALID_PHONE', 'Invalid Nigerian phone number.');
  const email = body.email.toLowerCase();
  if (await prisma.user.findFirst({ where: { OR: [{ email }, { phoneNumber: phone.normalizedPhone }] } })) throw new HttpError(409, 'ALREADY_EXISTS', 'An account with this email or phone already exists.');
  const user = await prisma.$transaction(async (tx) => {
    const u = await tx.user.create({ data: { email, phoneNumber: phone.normalizedPhone!, fullName: body.fullName, role: 'BUSINESS_STAFF', passwordHash: securityService.hashPassword(body.password), createdBy: req.user!.id } });
    await tx.businessMember.create({ data: { businessId, userId: u.id, role: 'STAFF' } });
    await recordAudit(tx, { actorId: req.user!.id, entityName: 'User', entityId: u.id, action: 'BUSINESS_STAFF_CREATED', newValues: { businessId, email }, meta: auditMeta(req) });
    return u;
  });
  res.status(201).json({ success: true, data: { id: user.id, email: user.email, fullName: user.fullName } });
}));

businessRouter.delete('/staff/:userId', requirePermission('business:staff:manage'), asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const businessId = bizId(req);
  const member = await prisma.businessMember.findFirst({ where: { businessId, userId: req.params.userId, role: 'STAFF' } });
  if (!member) throw notFound('Staff member'); // other businesses' users are indistinguishable from nonexistent ones
  await prisma.$transaction(async (tx) => {
    await tx.businessMember.delete({ where: { id: member.id } });
    await tx.user.update({ where: { id: member.userId }, data: { isActive: false } });
    await tx.refreshToken.updateMany({ where: { userId: member.userId, isRevoked: false }, data: { isRevoked: true, revokedAt: new Date(), revokedReason: 'STAFF_REMOVED' } });
    await recordAudit(tx, { actorId: req.user!.id, entityName: 'User', entityId: member.userId, action: 'BUSINESS_STAFF_REMOVED', meta: auditMeta(req) });
  });
  res.json({ success: true });
}));

// ---------------------------------------------------------------------------
// Reports (foundation)
// ---------------------------------------------------------------------------
businessRouter.get('/reports/summary', requirePermission('business:read:own'), asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const id = bizId(req);
  const q = z.object({ from: z.coerce.date().optional(), to: z.coerce.date().optional() }).parse(req.query);
  const where: Prisma.DeliveryWhereInput = { businessId: id, createdAt: { gte: q.from ?? new Date(Date.now() - 30 * 86_400_000), lte: q.to } };
  const [byStatus, spend, delivered] = await Promise.all([
    prisma.delivery.groupBy({ by: ['status'], where, _count: { _all: true } }),
    prisma.delivery.aggregate({ where: { ...where, status: { notIn: ['CANCELLED', 'DRAFT', 'FAILED'] } }, _sum: { totalFareNgn: true } }),
    prisma.delivery.findMany({ where: { ...where, status: 'DELIVERED', deliveredAt: { not: null } }, select: { createdAt: true, deliveredAt: true }, take: 1000 }),
  ]);
  const mins = delivered.map((d) => (d.deliveredAt!.getTime() - d.createdAt.getTime()) / 60000);
  res.json({
    success: true,
    data: {
      period: { from: where.createdAt && (where.createdAt as any).gte, to: q.to ?? null },
      totalDeliveries: byStatus.reduce((s, r) => s + r._count._all, 0),
      byStatus: Object.fromEntries(byStatus.map((r) => [r.status, r._count._all])),
      totalSpendNgn: spend._sum.totalFareNgn?.toNumber() ?? 0,
      averageDeliveryMinutes: mins.length ? Math.round(mins.reduce((a, b) => a + b, 0) / mins.length) : 0,
    },
  });
}));
