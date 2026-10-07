// /api/realtime  (authenticated)
//   GET /delivery/:id/history   breadcrumb trail; only for deliveries the caller may read
import { Router, Response } from 'express';
import { authenticateToken } from '../auth/auth.middleware';
import { AuthenticatedRequest } from '../auth/auth.types';
import { requireAnyPermission } from '../rbac/permissions';
import { asyncHandler, notFound } from '../http/errors';
import { getDelivery } from '../modules/deliveries/delivery.service';
import { fetchLocationHistory } from './locationStore';

export const realtimeRouter = Router();
realtimeRouter.use(asyncHandler(authenticateToken));

realtimeRouter.get('/delivery/:id/history', requireAnyPermission('delivery:read:own', 'delivery:read:any'), asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const delivery = await getDelivery(req.user!, req.params.id); // 404 unless the caller can read it
  if (!delivery) throw notFound('Delivery');
  const limit = Math.min(parseInt(req.query.limit as string, 10) || 50, 500);
  const history = await fetchLocationHistory(delivery.id, limit);
  res.json({ deliveryId: delivery.id, count: history.length, history });
}));
