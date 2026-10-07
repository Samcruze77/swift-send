// GET /api/analytics  (authenticated)
// Platform-wide for analytics:view administrators; everyone else gets figures for their own deliveries only.
import { Router, Response } from 'express';
import { authenticateToken } from '../../auth/auth.middleware';
import { AuthenticatedRequest } from '../../auth/auth.types';
import { hasPermission, requireAnyPermission } from '../../rbac/permissions';
import { asyncHandler } from '../../http/errors';
import { prisma } from '../../db/prisma';
import { deliveryScope } from '../deliveries/access';

export const analyticsRouter = Router();
analyticsRouter.use(asyncHandler(authenticateToken));

analyticsRouter.get('/', requireAnyPermission('analytics:view', 'delivery:read:own'), asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const actor = req.user!;
  const scope = hasPermission([actor.role], 'analytics:view') ? { isDeleted: false } : deliveryScope(actor);
  const startOfDay = new Date();
  startOfDay.setHours(0, 0, 0, 0);

  const [total, today, gmv, delivered, zones, activeRiders] = await Promise.all([
    prisma.delivery.count({ where: scope }),
    prisma.delivery.count({ where: { AND: [scope, { createdAt: { gte: startOfDay } }] } }),
    prisma.delivery.aggregate({ where: { AND: [scope, { status: { notIn: ['CANCELLED', 'DRAFT'] } }] }, _sum: { totalFareNgn: true } }),
    prisma.delivery.findMany({
      where: { AND: [scope, { status: 'DELIVERED', deliveredAt: { not: null } }] },
      select: { createdAt: true, deliveredAt: true, estimatedMinutes: true },
      take: 500,
      orderBy: { deliveredAt: 'desc' },
    }),
    prisma.delivery.groupBy({ by: ['dropoffZoneName'], where: scope, _count: { _all: true }, orderBy: { _count: { dropoffZoneName: 'desc' } }, take: 6 }),
    hasPermission([actor.role], 'analytics:view')
      ? prisma.rider.count({ where: { status: { in: ['AVAILABLE_ONLINE', 'ON_DELIVERY'] }, isDeleted: false } })
      : prisma.rider.count({ where: { deliveries: { some: { AND: [scope, { status: { in: ['RIDER_ASSIGNED', 'RIDER_ACCEPTED', 'ARRIVED_AT_PICKUP', 'PICKED_UP', 'IN_TRANSIT', 'ARRIVED_AT_DESTINATION'] } }] } } } }),
  ]);

  const minutes = delivered.map((d) => (d.deliveredAt!.getTime() - d.createdAt.getTime()) / 60000);
  const avg = minutes.length ? Math.round(minutes.reduce((a, b) => a + b, 0) / minutes.length) : 0;
  const onTime = delivered.length ? delivered.filter((d, i) => minutes[i] <= d.estimatedMinutes * 1.25).length / delivered.length : 0;
  const zoneTotal = zones.reduce((s, z) => s + z._count._all, 0) || 1;

  res.json({
    success: true,
    data: {
      activeRidersCount: activeRiders,
      deliveriesToday: today,
      totalDeliveries: total,
      grossMerchandiseValueNgn: gmv._sum.totalFareNgn?.toNumber() ?? 0,
      averageDeliveryMinutes: avg,
      onTimeSlaRate: Math.round(onTime * 1000) / 10,
      zoneDistribution: zones.map((z) => ({ zone: z.dropoffZoneName ?? 'Unknown', count: z._count._all, percent: Math.round((z._count._all / zoneTotal) * 100) })),
    },
  });
}));
