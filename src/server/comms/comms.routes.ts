// Authenticated device registration (push) and the in-app notification feed. Everything is scoped to the caller.
//   POST   /api/devices                    register/refresh this device's push token (token moves to the caller if it changes hands)
//   DELETE /api/devices/:token             unregister (call on sign-out)
//   GET    /api/notifications              own feed (cursor), unread count
//   POST   /api/notifications/:id/read     mark one read
//   POST   /api/notifications/read-all
import { Router, Response } from 'express';
import { z } from 'zod';
import { authenticateToken } from '../auth/auth.middleware';
import { AuthenticatedRequest } from '../auth/auth.types';
import { asyncHandler, notFound } from '../http/errors';
import { prisma } from '../db/prisma';

export const deviceRouter = Router();
deviceRouter.use(asyncHandler(authenticateToken));

const registerSchema = z.object({ token: z.string().min(10).max(300), platform: z.enum(['android', 'ios', 'web']), appVersion: z.string().max(40).optional() });

deviceRouter.post('/', asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const b = registerSchema.parse(req.body);
  const d = await prisma.pushDevice.upsert({
    where: { token: b.token },
    create: { userId: req.user!.id, token: b.token, platform: b.platform, appVersion: b.appVersion },
    // a token belongs to the last account that registered it on that device, so a shared phone never pings the previous user
    update: { userId: req.user!.id, platform: b.platform, appVersion: b.appVersion, isActive: true, lastSeenAt: new Date() },
  });
  res.status(201).json({ success: true, data: { id: d.id } });
}));

deviceRouter.delete('/:token', asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const r = await prisma.pushDevice.deleteMany({ where: { token: req.params.token, userId: req.user!.id } });
  if (r.count === 0) throw notFound('Device');
  res.json({ success: true });
}));

export const notificationRouter = Router();
notificationRouter.use(asyncHandler(authenticateToken));

notificationRouter.get('/', asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const q = z.object({ limit: z.coerce.number().int().min(1).max(100).default(30), cursor: z.string().optional() }).parse(req.query);
  const where = { userId: req.user!.id, isDeleted: false };
  const rows = await prisma.notification.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: q.limit + 1, ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}) });
  const page = rows.slice(0, q.limit);
  res.json({
    success: true,
    data: page.map((n) => ({ id: n.id, title: n.title, message: n.message, type: n.type, isRead: n.isRead, createdAt: n.createdAt.toISOString(), metadata: n.metadata })),
    unread: await prisma.notification.count({ where: { ...where, isRead: false } }),
    nextCursor: rows.length > q.limit ? page[page.length - 1].id : null,
  });
}));

notificationRouter.post('/read-all', asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const r = await prisma.notification.updateMany({ where: { userId: req.user!.id, isRead: false }, data: { isRead: true, readAt: new Date() } });
  res.json({ success: true, updated: r.count });
}));

notificationRouter.post('/:id/read', asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const r = await prisma.notification.updateMany({ where: { id: req.params.id, userId: req.user!.id }, data: { isRead: true, readAt: new Date() } });
  if (r.count === 0) throw notFound('Notification');
  res.json({ success: true });
}));
