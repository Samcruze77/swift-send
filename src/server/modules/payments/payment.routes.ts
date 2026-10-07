// /api/payments  (authenticated; users only ever see their own payments, business members their business's)
//   GET  /                       payments:read:own | payments:read
//   GET  /:reference             same scope
//   POST /:reference/verify      same scope. Asks the PROVIDER whether it was paid; the caller's claim is irrelevant.
import { Router, Response } from 'express';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { authenticateToken } from '../../auth/auth.middleware';
import { AuthenticatedRequest } from '../../auth/auth.types';
import { hasPermission, requireAnyPermission } from '../../rbac/permissions';
import { asyncHandler, auditMeta, notFound } from '../../http/errors';
import { prisma } from '../../db/prisma';
import { serializePayment, verifyPayment } from './payment.service';

export const paymentRouter = Router();
paymentRouter.use(asyncHandler(authenticateToken));
paymentRouter.use(requireAnyPermission('payments:read:own', 'payments:read'));

export function paymentScope(actor: NonNullable<AuthenticatedRequest['user']>): Prisma.PaymentWhereInput {
  if (hasPermission([actor.role], 'payments:read')) return {};
  return actor.businessId ? { OR: [{ userId: actor.id }, { businessId: actor.businessId }] } : { userId: actor.id };
}

paymentRouter.get('/', asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const q = z.object({ limit: z.coerce.number().int().min(1).max(100).default(30), cursor: z.string().optional(), status: z.string().optional(), purpose: z.enum(['WALLET_TOPUP', 'DELIVERY']).optional() }).parse(req.query);
  const rows = await prisma.payment.findMany({
    where: { AND: [paymentScope(req.user!), { ...(q.status ? { status: q.status as any } : {}), ...(q.purpose ? { purpose: q.purpose } : {}) }] },
    orderBy: { createdAt: 'desc' }, take: q.limit + 1, ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
  });
  const page = rows.slice(0, q.limit);
  res.json({ success: true, data: page.map(serializePayment), nextCursor: rows.length > q.limit ? page[page.length - 1].id : null });
}));

paymentRouter.get('/:reference', asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const p = await prisma.payment.findFirst({ where: { AND: [{ reference: req.params.reference }, paymentScope(req.user!)] }, include: { refunds: true } });
  if (!p) throw notFound('Payment');
  res.json({ success: true, data: serializePayment(p) });
}));

paymentRouter.post('/:reference/verify', asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const own = await prisma.payment.findFirst({ where: { AND: [{ reference: req.params.reference }, paymentScope(req.user!)] } });
  if (!own) throw notFound('Payment');
  const { payment, outcome } = await verifyPayment(own.reference, auditMeta(req));
  res.json({ success: true, outcome, data: serializePayment(payment) });
}));
