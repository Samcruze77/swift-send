// /api/admin  riders, customers, businesses and administrators.
//   GET   /riders                       rider:manage | dispatch:manage
//   GET   /riders/:id                   rider:manage | dispatch:manage
//   POST  /riders/:id/force-offline     rider:manage | dispatch:manage   (audited; releases a not-yet-picked-up job)
//   GET   /customers                    customer:manage                  wallet balance only with payments:read
//   GET   /customers/:id                customer:manage
//   GET   /businesses                   business:manage | customer:manage
//   GET   /businesses/:id               business:manage | customer:manage
//   POST  /businesses/:id/api-keys/:keyId/revoke   business:manage       (audited)
//   GET   /admins                       admins:manage
//   PATCH /admins/:id/role              admins:manage                    (audited; revokes sessions; never SUPER_ADMIN)
// Account (de)activation and rider verification stay on the existing audited endpoints in admin.routes.ts.
import { Router, Response } from 'express';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { AuthenticatedRequest } from '../../auth/auth.types';
import { hasPermission, requireAnyPermission, requirePermission } from '../../rbac/permissions';
import { asyncHandler, auditMeta, HttpError, notFound } from '../../http/errors';
import { prisma } from '../../db/prisma';
import { recordAudit } from '../../audit/auditService';
import { handleRiderUnavailable } from '../dispatch/dispatch.service';
import { revokeApiKey, serializeApiKey } from '../merchant/apiKeys';
import { ADMIN_ROLES, isAdminRole } from './adminAccess';

export const adminPeopleRouter = Router();

const page = z.object({ limit: z.coerce.number().int().min(1).max(100).default(30), cursor: z.string().max(64).optional(), q: z.string().trim().max(100).optional() });
const ACTIVE_JOB = ['RIDER_ASSIGNED', 'RIDER_ACCEPTED', 'ARRIVED_AT_PICKUP', 'PICKED_UP', 'IN_TRANSIT', 'ARRIVED_AT_DESTINATION', 'RETURN_REQUIRED'] as const;
const dec = (v: { toNumber(): number } | null | undefined) => (v ? v.toNumber() : 0);

// ---------------------------------------------------------------------------------------------
// Riders
// ---------------------------------------------------------------------------------------------
const riderGate = requireAnyPermission('rider:manage', 'dispatch:manage');

adminPeopleRouter.get('/riders', riderGate, asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const q = page.extend({ status: z.enum(['OFFLINE', 'AVAILABLE_ONLINE', 'ON_DELIVERY', 'ON_BREAK', 'EN_ROUTE_TO_STATION', 'SUSPENDED', 'DEACTIVATED']).optional(), verification: z.enum(['UNVERIFIED', 'PENDING_SUBMISSION', 'UNDER_REVIEW', 'APPROVED', 'REJECTED', 'SUSPENDED']).optional(), onJob: z.enum(['true', 'false']).optional() }).parse(req.query);
  const where: Prisma.RiderWhereInput = {
    isDeleted: false,
    ...(q.status ? { status: q.status as any } : {}), ...(q.verification ? { verificationStatus: q.verification as any } : {}),
    ...(q.onJob === 'true' ? { status: 'ON_DELIVERY' } : {}),
    ...(q.q ? { OR: [{ riderCode: { contains: q.q, mode: 'insensitive' } }, { plateNumber: { contains: q.q, mode: 'insensitive' } }, { user: { OR: [{ fullName: { contains: q.q, mode: 'insensitive' } }, { email: { contains: q.q, mode: 'insensitive' } }, { phoneNumber: { contains: q.q } }] } }] } : {}),
  };
  const rows = await prisma.rider.findMany({
    where, orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }], take: q.limit + 1, ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
    include: { user: { select: { fullName: true, email: true, phoneNumber: true, isActive: true } }, deliveries: { where: { isDeleted: false, status: { in: ACTIVE_JOB as any } }, select: { id: true, trackingNumber: true, status: true }, take: 1 } },
  });
  const pageRows = rows.slice(0, q.limit);
  res.json({
    success: true,
    data: pageRows.map((r) => ({
      id: r.id, userId: r.userId, code: r.riderCode, name: r.user.fullName, email: r.user.email, phone: r.user.phoneNumber, accountActive: r.user.isActive,
      status: r.status, verificationStatus: r.verificationStatus, isVerified: r.isVerified, vehicle: r.vehicleType, plate: r.plateNumber, rating: r.rating, totalTrips: r.totalTrips,
      lastSeenAt: r.lastSeenAt, lastLocationAt: r.lastLocationAt, location: r.currentLatitude != null && r.currentLongitude != null ? { lat: r.currentLatitude, lng: r.currentLongitude } : null,
      activeDelivery: r.deliveries[0] ?? null,
    })),
    nextCursor: rows.length > q.limit ? pageRows[pageRows.length - 1].id : null,
  });
}));

adminPeopleRouter.get('/riders/:id', riderGate, asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const r = await prisma.rider.findFirst({
    where: { id: req.params.id, isDeleted: false },
    include: { user: { select: { id: true, fullName: true, email: true, phoneNumber: true, isActive: true, lastLoginAt: true, createdAt: true } } },
  });
  if (!r) throw notFound('Rider');
  const [recent, offers, earnings] = await Promise.all([
    prisma.delivery.findMany({ where: { riderId: r.id, isDeleted: false }, orderBy: { createdAt: 'desc' }, take: 20, select: { id: true, trackingNumber: true, status: true, createdAt: true, pickupZoneName: true, dropoffZoneName: true } }),
    prisma.dispatchAssignment.findMany({ where: { riderId: r.id }, orderBy: { offeredAt: 'desc' }, take: 20, select: { id: true, deliveryId: true, status: true, offeredAt: true, respondedAt: true, reason: true, delivery: { select: { trackingNumber: true } } } }),
    hasPermission([req.user!.role], 'payments:read') ? prisma.wallet.findUnique({ where: { userId: r.userId }, select: { balanceNgn: true } }) : Promise.resolve(null),
  ]);
  res.json({
    success: true,
    data: {
      id: r.id, code: r.riderCode, account: { userId: r.user.id, name: r.user.fullName, email: r.user.email, phone: r.user.phoneNumber, active: r.user.isActive, lastLoginAt: r.user.lastLoginAt, createdAt: r.user.createdAt },
      status: r.status, verificationStatus: r.verificationStatus, isVerified: r.isVerified, verifiedAt: r.verifiedAt,
      vehicle: { type: r.vehicleType, model: r.vehicleMakeModel, plate: r.plateNumber, color: r.vehicleColor, year: r.vehicleYear },
      // document presence only: no identity numbers, hashes or document URLs are returned
      documents: { driversLicense: !!r.driversLicenseUrl, licenseExpiry: r.driversLicenseExpiry, riderCard: !!r.riderCardUrl, insurance: !!r.insurancePolicyNo, insuranceExpiry: r.insuranceExpiry },
      performance: { rating: r.rating, totalTrips: r.totalTrips, completedTrips: r.completedTrips, cancelledTrips: r.cancelledTrips, acceptanceRate: r.acceptanceRate, onTimeRate: r.onTimeRate },
      telemetry: { lastSeenAt: r.lastSeenAt, lastLocationAt: r.lastLocationAt, location: r.currentLatitude != null && r.currentLongitude != null ? { lat: r.currentLatitude, lng: r.currentLongitude } : null, battery: r.batteryLevel },
      walletBalanceNgn: earnings ? dec(earnings.balanceNgn) : null,
      recentDeliveries: recent, recentOffers: offers.map((o) => ({ id: o.id, deliveryId: o.deliveryId, trackingNumber: o.delivery.trackingNumber, status: o.status, offeredAt: o.offeredAt, respondedAt: o.respondedAt, reason: o.reason })),
    },
  });
}));

adminPeopleRouter.post('/riders/:id/force-offline', riderGate, asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const { reason } = z.object({ reason: z.string().trim().min(3).max(200) }).parse(req.body);
  const r = await prisma.rider.findFirst({ where: { id: req.params.id, isDeleted: false } });
  if (!r) throw notFound('Rider');
  if (r.status === 'OFFLINE') throw new HttpError(409, 'ALREADY_OFFLINE', 'The rider is already offline.');
  // the dispatch service decides what is safe: a not-yet-picked-up job is released for reassignment; a rider who is carrying a
  // parcel is NOT forced offline (the delivery must be resolved first), so no state is changed in that case
  const result = await handleRiderUnavailable(r.id, `forced offline by operator: ${reason}`, auditMeta(req));
  if (result.blocked) throw new HttpError(409, 'RIDER_ON_JOB', 'This rider is carrying a parcel. Resolve the delivery (reassign, fail or complete it) before taking the rider offline.');
  await prisma.$transaction(async (tx) => {
    await recordAudit(tx, { actorId: req.user!.id, entityName: 'Rider', entityId: r.id, action: 'RIDER_FORCED_OFFLINE', oldValues: { status: r.status }, newValues: { status: 'OFFLINE', reason, jobReleased: result.reassigned }, meta: auditMeta(req) });
  });
  res.json({ success: true, data: { id: r.id, status: 'OFFLINE', jobReleased: result.reassigned } });
}));

// ---------------------------------------------------------------------------------------------
// Customers
// ---------------------------------------------------------------------------------------------
adminPeopleRouter.get('/customers', requirePermission('customer:manage'), asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const q = page.extend({ active: z.enum(['true', 'false']).optional() }).parse(req.query);
  const where: Prisma.UserWhereInput = {
    isDeleted: false, role: 'CUSTOMER',
    ...(q.active ? { isActive: q.active === 'true' } : {}),
    ...(q.q ? { OR: [{ fullName: { contains: q.q, mode: 'insensitive' } }, { email: { contains: q.q, mode: 'insensitive' } }, { phoneNumber: { contains: q.q } }] } : {}),
  };
  const showMoney = hasPermission([req.user!.role], 'payments:read');
  const rows = await prisma.user.findMany({
    where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: q.limit + 1, ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
    select: { id: true, fullName: true, email: true, phoneNumber: true, isActive: true, isEmailVerified: true, createdAt: true, lastLoginAt: true, _count: { select: { customerDeliveries: true } }, ...(showMoney ? { wallet: { select: { balanceNgn: true } } } : {}) },
  });
  const p = rows.slice(0, q.limit);
  res.json({
    success: true,
    data: p.map((u: any) => ({ id: u.id, name: u.fullName, email: u.email, phone: u.phoneNumber, active: u.isActive, emailVerified: u.isEmailVerified, createdAt: u.createdAt, lastLoginAt: u.lastLoginAt, deliveryCount: u._count.customerDeliveries, walletBalanceNgn: showMoney ? dec(u.wallet?.balanceNgn) : null })),
    nextCursor: rows.length > q.limit ? p[p.length - 1].id : null,
  });
}));

adminPeopleRouter.get('/customers/:id', requirePermission('customer:manage'), asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const u = await prisma.user.findFirst({ where: { id: req.params.id, isDeleted: false, role: 'CUSTOMER' }, select: { id: true, fullName: true, email: true, phoneNumber: true, isActive: true, isEmailVerified: true, createdAt: true, lastLoginAt: true } });
  if (!u) throw notFound('Customer'); // a non-customer id is a 404 here, so this route cannot be used to read staff, riders or admins
  const showMoney = hasPermission([req.user!.role], 'payments:read');
  const [deliveries, payments, wallet, addresses] = await Promise.all([
    prisma.delivery.findMany({ where: { customerId: u.id, isDeleted: false }, orderBy: { createdAt: 'desc' }, take: 20, select: { id: true, trackingNumber: true, status: true, paymentStatus: true, createdAt: true, dropoffZoneName: true } }),
    showMoney ? prisma.payment.findMany({ where: { userId: u.id }, orderBy: { createdAt: 'desc' }, take: 20, select: { reference: true, purpose: true, status: true, amountNgn: true, refundedNgn: true, createdAt: true } }) : Promise.resolve(null),
    showMoney ? prisma.wallet.findUnique({ where: { userId: u.id }, select: { balanceNgn: true, escrowLockedNgn: true } }) : Promise.resolve(null),
    prisma.savedAddress.count({ where: { userId: u.id, isDeleted: false } }),
  ]);
  res.json({
    success: true,
    data: {
      id: u.id, name: u.fullName, email: u.email, phone: u.phoneNumber, active: u.isActive, emailVerified: u.isEmailVerified, createdAt: u.createdAt, lastLoginAt: u.lastLoginAt, savedAddresses: addresses,
      wallet: wallet ? { balanceNgn: dec(wallet.balanceNgn), escrowLockedNgn: dec(wallet.escrowLockedNgn) } : null,
      deliveries, payments: payments ? payments.map((p) => ({ ...p, amountNgn: dec(p.amountNgn), refundedNgn: dec(p.refundedNgn) })) : null,
    },
  });
}));

// ---------------------------------------------------------------------------------------------
// Businesses
// ---------------------------------------------------------------------------------------------
const bizGate = requireAnyPermission('business:manage', 'customer:manage');

adminPeopleRouter.get('/businesses', bizGate, asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const q = page.parse(req.query);
  const where: Prisma.BusinessWhereInput = {
    isDeleted: false,
    ...(q.q ? { OR: [{ businessName: { contains: q.q, mode: 'insensitive' } }, { contactEmail: { contains: q.q, mode: 'insensitive' } }, { contactPhone: { contains: q.q } }] } : {}),
  };
  const rows = await prisma.business.findMany({
    where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: q.limit + 1, ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
    include: { user: { select: { id: true, fullName: true, email: true, isActive: true } }, _count: { select: { members: true, deliveries: true, branches: true } } },
  });
  const p = rows.slice(0, q.limit);
  const ids = p.map((b) => b.id);
  const [keys, hooks] = await Promise.all([
    prisma.apiKey.groupBy({ by: ['businessId'], where: { businessId: { in: ids }, revokedAt: null }, _count: true }),
    prisma.webhookEndpoint.groupBy({ by: ['businessId'], where: { businessId: { in: ids }, isActive: true }, _count: true }),
  ]);
  const k = new Map(keys.map((x) => [x.businessId, x._count])); const w = new Map(hooks.map((x) => [x.businessId, x._count]));
  res.json({
    success: true,
    data: p.map((b) => ({ id: b.id, name: b.businessName, type: b.businessType, email: b.contactEmail, phone: b.contactPhone, verificationStatus: b.verificationStatus, owner: { id: b.user.id, name: b.user.fullName, email: b.user.email, active: b.user.isActive }, members: b._count.members, branches: b._count.branches, deliveries: b._count.deliveries, activeApiKeys: k.get(b.id) ?? 0, activeWebhooks: w.get(b.id) ?? 0, createdAt: b.createdAt })),
    nextCursor: rows.length > q.limit ? p[p.length - 1].id : null,
  });
}));

adminPeopleRouter.get('/businesses/:id', bizGate, asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const b = await prisma.business.findFirst({
    where: { id: req.params.id, isDeleted: false },
    include: {
      user: { select: { id: true, fullName: true, email: true, isActive: true } },
      members: { include: { user: { select: { id: true, fullName: true, email: true, role: true, isActive: true } } } },
      branches: { select: { id: true, name: true, isActive: true } },
      apiKeys: { orderBy: { createdAt: 'desc' } },
      webhookEndpoints: { select: { id: true, url: true, isActive: true, consecutiveFailures: true, lastSuccessAt: true, disabledReason: true, events: true } },
    },
  });
  if (!b) throw notFound('Business');
  const showMoney = hasPermission([req.user!.role], 'payments:read');
  const [recent, wallet] = await Promise.all([
    prisma.delivery.findMany({ where: { businessId: b.id, isDeleted: false }, orderBy: { createdAt: 'desc' }, take: 20, select: { id: true, trackingNumber: true, status: true, paymentStatus: true, source: true, createdAt: true } }),
    showMoney ? prisma.wallet.findUnique({ where: { businessId: b.id }, select: { balanceNgn: true, escrowLockedNgn: true } }) : Promise.resolve(null),
  ]);
  res.json({
    success: true,
    data: {
      id: b.id, name: b.businessName, type: b.businessType, email: b.contactEmail, phone: b.contactPhone, city: b.city, rcNumber: b.rcNumber, verificationStatus: b.verificationStatus, createdAt: b.createdAt,
      owner: b.user, members: b.members.map((m) => ({ userId: m.user.id, name: m.user.fullName, email: m.user.email, memberRole: m.role, role: m.user.role, active: m.user.isActive })),
      branches: b.branches,
      // key METADATA only (prefix, scopes, usage): the key material is stored hashed and can never be shown
      apiKeys: b.apiKeys.map(serializeApiKey),
      webhooks: b.webhookEndpoints.map((w) => ({ id: w.id, host: (() => { try { return new URL(w.url).host; } catch { return 'invalid'; } })(), active: w.isActive, consecutiveFailures: w.consecutiveFailures, lastSuccessAt: w.lastSuccessAt, disabledReason: w.disabledReason, events: w.events })),
      wallet: wallet ? { balanceNgn: dec(wallet.balanceNgn), escrowLockedNgn: dec(wallet.escrowLockedNgn) } : null,
      recentDeliveries: recent,
    },
  });
}));

adminPeopleRouter.post('/businesses/:id/api-keys/:keyId/revoke', requirePermission('business:manage'), asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const biz = await prisma.business.findFirst({ where: { id: req.params.id, isDeleted: false }, select: { id: true } });
  if (!biz) throw notFound('Business');
  await revokeApiKey(biz.id, req.params.keyId, req.user!.id, { ...auditMeta(req) }); // 404 when the key belongs to another business; audited with this admin as actor
  res.json({ success: true });
}));

// ---------------------------------------------------------------------------------------------
// Administrators
// ---------------------------------------------------------------------------------------------
adminPeopleRouter.get('/admins', requirePermission('admins:manage'), asyncHandler(async (_req: AuthenticatedRequest, res: Response) => {
  const rows = await prisma.user.findMany({
    where: { isDeleted: false, role: { in: ADMIN_ROLES as unknown as any[] } }, orderBy: { createdAt: 'asc' },
    select: { id: true, fullName: true, email: true, phoneNumber: true, role: true, isActive: true, lastLoginAt: true, createdAt: true },
  });
  res.json({ success: true, data: rows });
}));

adminPeopleRouter.patch('/admins/:id/role', requirePermission('admins:manage'), asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const { role } = z.object({ role: z.enum(ADMIN_ROLES) }).parse(req.body);
  const actor = req.user!;
  if (role === 'SUPER_ADMIN') throw new HttpError(403, 'FORBIDDEN', 'There is exactly one Super Admin; it cannot be granted.');
  const target = await prisma.user.findFirst({ where: { id: req.params.id, isDeleted: false }, select: { id: true, role: true } });
  if (!target || !isAdminRole(target.role)) throw notFound('Administrator'); // only administrator accounts can be re-roled here
  if (target.id === actor.id) throw new HttpError(409, 'CANNOT_MODIFY_SELF', 'You cannot change your own role.');
  if (target.role === 'SUPER_ADMIN') throw new HttpError(403, 'FORBIDDEN', 'The Super Admin role cannot be changed.');
  if (target.role === role) return void res.json({ success: true, data: { id: target.id, role } });
  await prisma.$transaction(async (tx) => {
    await tx.user.update({ where: { id: target.id }, data: { role, updatedBy: actor.id } });
    // sessions end so the new role applies on the next sign-in everywhere
    await tx.refreshToken.updateMany({ where: { userId: target.id, isRevoked: false }, data: { isRevoked: true, revokedAt: new Date(), revokedReason: 'ROLE_CHANGED' } });
    await recordAudit(tx, { actorId: actor.id, entityName: 'User', entityId: target.id, action: 'ADMIN_ROLE_CHANGED', oldValues: { role: target.role }, newValues: { role }, meta: auditMeta(req) });
  });
  res.json({ success: true, data: { id: target.id, role } });
}));
