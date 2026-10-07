// /api/riders  (authenticated)
//   GET   /                      scoped: admins with rider:manage see the fleet; a rider sees self;
//                                customers/businesses see only riders on their own active deliveries (no earnings)
//   PATCH /me/availability       rider:self   go online / offline (offline releases a not-yet-picked-up job for reassignment)
// /api/rider  (rider workspace, rider:self)
//   GET /me, /jobs, /earnings    profile + stats, current offers & active jobs, earnings
//   POST /heartbeat              presence signal for polling clients
//   POST /location              mobile/background GPS ping (shared location service)
import { Router, Response } from 'express';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { authenticateToken } from '../../auth/auth.middleware';
import { AuthenticatedRequest } from '../../auth/auth.types';
import { hasPermission, requirePermission } from '../../rbac/permissions';
import { asyncHandler, auditMeta, HttpError } from '../../http/errors';
import { prisma } from '../../db/prisma';
import { recordAudit } from '../../audit/auditService';
import { deliveryScope } from '../deliveries/access';
import { deliveryInclude, serializeDelivery } from '../deliveries/delivery.mapper';
import { submitRiderLocation } from '../../realtime/locationService';
import { handleRiderUnavailable, retrySearching } from '../dispatch/dispatch.service';

export const riderRouter = Router();
riderRouter.use(asyncHandler(authenticateToken));

const riderInclude = { user: { include: { wallet: true } } } satisfies Prisma.RiderInclude;
const ACTIVE = ['RIDER_ASSIGNED', 'RIDER_ACCEPTED', 'ARRIVED_AT_PICKUP', 'PICKED_UP', 'IN_TRANSIT', 'ARRIVED_AT_DESTINATION'] as const;

riderRouter.get('/', asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const actor = req.user!;
  const fleetAdmin = hasPermission([actor.role], 'rider:manage');
  let where: Prisma.RiderWhereInput;
  if (fleetAdmin) where = { isDeleted: false };
  else if (actor.role === 'RIDER') where = actor.riderId ? { id: actor.riderId } : { id: { in: [] } };
  else if (hasPermission([actor.role], 'delivery:read:own')) {
    where = { isDeleted: false, deliveries: { some: { AND: [deliveryScope(actor), { status: { in: [...ACTIVE] } }] } } };
  } else throw new HttpError(403, 'FORBIDDEN', 'You do not have permission to view riders.');

  const riders = await prisma.rider.findMany({ where, include: riderInclude, orderBy: { createdAt: 'asc' }, take: 500 });
  const active = await prisma.delivery.findMany({
    where: { riderId: { in: riders.map((r) => r.id) }, status: { in: [...ACTIVE] } },
    select: { id: true, riderId: true },
  });
  const activeBy = new Map(active.map((a) => [a.riderId!, a.id]));

  res.json({
    success: true,
    count: riders.length,
    data: riders.map((r) => ({
      id: r.id,
      name: r.user.fullName,
      phone: r.user.phoneNumber,
      plateNumber: r.plateNumber,
      vehicleType: r.vehicleMakeModel,
      status: r.status === 'ON_BREAK' ? 'BREAK' : r.status,
      rating: r.rating,
      totalTrips: r.totalTrips,
      acceptanceRate: r.acceptanceRate,
      isVerified: r.isVerified,
      currentZone: '',
      lat: r.currentLatitude ?? 0,
      lng: r.currentLongitude ?? 0,
      speedKmh: r.currentSpeedKmh ?? 0,
      batteryLevel: r.batteryLevel ?? 100,
      avatarUrl: r.user.avatarUrl ?? '',
      // Earnings are visible only to the rider themself and fleet administrators.
      walletBalanceNgn: fleetAdmin || r.id === actor.riderId ? (r.user.wallet?.balanceNgn.toNumber() ?? 0) : 0,
      activeDeliveryId: activeBy.get(r.id),
    })),
  });
}));

riderRouter.patch('/me/availability', requirePermission('rider:self'), asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const { status } = z.object({ status: z.enum(['AVAILABLE_ONLINE', 'OFFLINE']) }).parse(req.body);
  const riderId = req.user!.riderId;
  if (!riderId) throw new HttpError(403, 'NO_RIDER_PROFILE', 'This account has no rider profile.');
  const rider = await prisma.rider.findUniqueOrThrow({ where: { id: riderId } });
  if (!rider.isVerified) throw new HttpError(403, 'RIDER_NOT_VERIFIED', 'Your documents are still under review.');

  if (status === 'OFFLINE') {
    // Going offline with an unfinished pre-pickup job releases it for reassignment; mid-delivery you cannot leave.
    const r = await handleRiderUnavailable(riderId, 'rider went offline', auditMeta(req));
    if (r.blocked) throw new HttpError(409, 'RIDER_BUSY', 'Finish your current delivery first.');
    await prisma.rider.update({ where: { id: riderId }, data: { status: 'OFFLINE', lastSeenAt: new Date() } });
    return void res.json({ success: true, data: { status: 'OFFLINE', releasedJob: r.reassigned } });
  }

  const updated = await prisma.rider.updateMany({ where: { id: riderId, status: { not: 'ON_DELIVERY' } }, data: { status: 'AVAILABLE_ONLINE', lastSeenAt: new Date() } });
  if (updated.count !== 1 && rider.status === 'ON_DELIVERY') throw new HttpError(409, 'RIDER_BUSY', 'You already have a job.');
  await prisma.$transaction(async (tx) => recordAudit(tx, { actorId: req.user!.id, entityName: 'Rider', entityId: riderId, action: 'RIDER_ONLINE', meta: auditMeta(req) }));
  void retrySearching(5).catch(() => {}); // a newly available rider can pick up jobs that were waiting
  res.json({ success: true, data: { status: 'AVAILABLE_ONLINE' } });
}));

// ---------------------------------------------------------------------------
// Rider workspace
// ---------------------------------------------------------------------------
export const riderWorkRouter = Router();
riderWorkRouter.use(asyncHandler(authenticateToken), requirePermission('rider:self'));

async function riderOf(req: AuthenticatedRequest) {
  if (!req.user!.riderId) throw new HttpError(403, 'NO_RIDER_PROFILE', 'This account has no rider profile.');
  return prisma.rider.findUniqueOrThrow({ where: { id: req.user!.riderId }, include: { user: { include: { wallet: true } } } });
}

async function earningsFor(userId: string) {
  const wallet = await prisma.wallet.findFirst({ where: { userId } });
  const day = new Date(); day.setHours(0, 0, 0, 0);
  const week = new Date(day.getTime() - 6 * 86_400_000);
  const where = { walletId: wallet?.id ?? '-', type: 'RIDER_PAYOUT' as const };
  const [today, thisWeek, count, recent] = await Promise.all([
    prisma.transaction.aggregate({ where: { ...where, createdAt: { gte: day } }, _sum: { amountNgn: true }, _count: true }),
    prisma.transaction.aggregate({ where: { ...where, createdAt: { gte: week } }, _sum: { amountNgn: true }, _count: true }),
    prisma.transaction.count({ where }),
    prisma.transaction.findMany({ where, orderBy: { createdAt: 'desc' }, take: 20, include: { delivery: { select: { id: true, trackingNumber: true, dropoffAddress: true } } } }),
  ]);
  return {
    balanceNgn: wallet?.balanceNgn.toNumber() ?? 0,
    lifetimeEarnedNgn: wallet?.lifetimeEarnedNgn.toNumber() ?? 0,
    todayNgn: today._sum.amountNgn?.toNumber() ?? 0, todayCount: today._count,
    weekNgn: thisWeek._sum.amountNgn?.toNumber() ?? 0, weekCount: thisWeek._count,
    completedCount: count,
    recent: recent.map((t) => ({ id: t.id, amountNgn: t.amountNgn.toNumber(), at: t.createdAt.toISOString(), deliveryId: t.delivery?.id ?? null, trackingNumber: t.delivery?.trackingNumber ?? null, dropoff: t.delivery?.dropoffAddress ?? null })),
  };
}

riderWorkRouter.get('/me', asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const r = await riderOf(req);
  await prisma.rider.update({ where: { id: r.id }, data: { lastSeenAt: new Date() } });
  res.json({
    success: true,
    data: {
      id: r.id, riderCode: r.riderCode, name: r.user.fullName, phone: r.user.phoneNumber, status: r.status, isVerified: r.isVerified,
      verificationStatus: r.verificationStatus, plateNumber: r.plateNumber, vehicle: r.vehicleMakeModel, rating: r.rating,
      totalTrips: r.totalTrips, completedTrips: r.completedTrips, acceptanceRate: r.acceptanceRate,
      earnings: await earningsFor(r.userId),
    },
  });
}));

riderWorkRouter.get('/jobs', asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const r = await riderOf(req);
  await prisma.rider.update({ where: { id: r.id }, data: { lastSeenAt: new Date() } }); // polling doubles as presence
  const rows = await prisma.delivery.findMany({ where: { riderId: r.id, status: { in: [...ACTIVE] }, isDeleted: false, assignments: { some: { riderId: r.id, activeRiderKey: { not: null } } } }, include: deliveryInclude, orderBy: { assignedAt: 'asc' } });
  const data = rows.map((d) => serializeDelivery(d, req.user!));
  res.json({
    success: true, serverTime: new Date().toISOString(), riderStatus: r.status,
    offers: data.filter((d) => d.canonicalStatus === 'RIDER_ASSIGNED'),
    active: data.filter((d) => d.canonicalStatus !== 'RIDER_ASSIGNED'),
  });
}));

riderWorkRouter.get('/earnings', asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  res.json({ success: true, data: await earningsFor((await riderOf(req)).userId) });
}));

riderWorkRouter.post('/heartbeat', asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  await prisma.rider.update({ where: { id: (await riderOf(req)).id }, data: { lastSeenAt: new Date() } });
  res.json({ success: true });
}));

// POST /api/rider/location  (rider:self) mobile/background location ping. All rules are in the shared location service,
// the same code the Socket.io handler uses. With no deliveryId it targets the rider's live delivery, or just refreshes
// the rider's own position when idle (so dispatch can find them).
const locationSchema = z.object({
  deliveryId: z.string().min(1).max(64).optional(),
  lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180),
  speedKmh: z.number().min(0).max(300).optional(), heading: z.number().min(-360).max(360).optional(),
  accuracyMeters: z.number().min(0).max(100000).optional(), batteryLevel: z.number().min(0).max(100).optional(),
});
riderWorkRouter.post('/location', asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const body = locationSchema.parse(req.body);
  const r = await submitRiderLocation(req.user!, body, { allowIdle: true });
  res.status(r.accepted ? 200 : 202).json({ success: true, ...r });
}));
