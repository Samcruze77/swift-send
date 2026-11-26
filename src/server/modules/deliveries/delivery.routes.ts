// /api/deliveries and /api/quotes  (all routes authenticated; permissions + ownership enforced server-side)
//   POST /api/quotes              delivery:create   price lock for 15 minutes
//   GET    /                      read:own | read:any   (scoped, filterable, paginated)
//   POST   /                      delivery:create       (idempotent via Idempotency-Key; pays from wallet or returns a card checkout URL)
//   GET    /:id                   read scope
//   POST   /:id/pay               delivery:create       pay / retry payment for a PAYMENT_PENDING delivery
//   POST   /:id/status            update_status:assigned | cancel:own | manage; the state machine decides
//   POST   /:id/accept|reject     rider answers a job offer
//   POST   /:id/verify-otp        owner, assigned rider, or operator
//   POST   /:id/proof             assigned rider uploads a photo/signature
//   GET    /:id/proofs[/:pid/file] read scope
//   POST   /:id/rating, GET /:id/rating     delivery:rate:own
//   GET    /:id/receipt, /:id/tracking      read scope
//   GET    /:id/assignments       delivery:manage       full dispatch history
//   POST   /:id/assign            dispatch:manage       manual assign / re-dispatch
//   POST   /:id/otp/reset         delivery:manage
import { Router, Response } from 'express';
import { z } from 'zod';
import { authenticateToken } from '../../auth/auth.middleware';
import { AuthenticatedRequest } from '../../auth/auth.types';
import { hasPermission, requireAnyPermission, requirePermission } from '../../rbac/permissions';
import { recordAudit } from '../../audit/auditService';
import { asyncHandler, auditMeta, HttpError } from '../../http/errors';
import { prisma } from '../../db/prisma';
import { hashRequest, readIdempotencyKey, runIdempotent } from '../../idempotency/idempotency';
import { serializeDelivery } from './delivery.mapper';
import {
  adminAssign, addProof, changeStatus, createDelivery, createQuote, getDelivery, getIncoming, getReceipt, getRating, getTracking, listDeliveries, listIncoming,
  listFiltersSchema, listProofs, parseCreateDelivery, parseQuote, payDelivery, proofSchema, rateDelivery, ratingSchema, readProofFile,
  resetOtp, respondToOffer, verifyOtp,
} from './delivery.service';
import { serializePayment } from '../payments/payment.service';
import { findScopedId } from './access.queries';

export const quoteRouter = Router();
quoteRouter.use(asyncHandler(authenticateToken));
quoteRouter.post('/', requirePermission('delivery:create'), asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const { quote, fare, pickupZone, dropoffZone } = await createQuote(req.user!, parseQuote(req.body));
  res.status(201).json({ success: true, data: { quoteId: quote.id, expiresAt: quote.expiresAt.toISOString(), pricing: fare, pickupZone: pickupZone.name, dropoffZone: dropoffZone.name } });
}));

export const deliveryRouter = Router();
deliveryRouter.use(asyncHandler(authenticateToken));

const READ = ['delivery:read:own', 'delivery:read:any'] as const;

deliveryRouter.get('/', requireAnyPermission(...READ), asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const { rows, nextCursor } = await listDeliveries(req.user!, listFiltersSchema.parse(req.query));
  res.json({ success: true, count: rows.length, data: rows.map((d) => serializeDelivery(d, req.user!)), nextCursor });
}));

deliveryRouter.post('/', requirePermission('delivery:create'), asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const actor = req.user!;
  const input = parseCreateDelivery(req.body);
  const key = readIdempotencyKey(req);
  const result = await runIdempotent(`user:${actor.id}`, key, hashRequest(req), async () => {
    const out = await createDelivery(actor, input, auditMeta(req));
    return { status: 201, body: { success: true, data: serializeDelivery(out.delivery, actor), payment: out.payment ? serializePayment(out.payment) : null, paymentError: out.paymentError ?? null } };
  });
  if (result.replayed) res.setHeader('Idempotent-Replay', 'true');
  res.status(result.status).json(result.body);
}));

// Packages other people are sending TO the signed-in customer (verified phone number match). Declared before '/:id'.
const customerOnly = (req: AuthenticatedRequest) => { if (req.user!.role !== 'CUSTOMER') throw new HttpError(403, 'FORBIDDEN', 'Incoming packages are for customer accounts.'); };
deliveryRouter.get('/incoming', requireAnyPermission(...READ), asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  customerOnly(req);
  res.json({ success: true, data: await listIncoming(req.user!) });
}));
deliveryRouter.get('/incoming/:id', requireAnyPermission(...READ), asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  customerOnly(req);
  res.json({ success: true, data: await getIncoming(req.user!, req.params.id) });
}));

deliveryRouter.get('/:id', requireAnyPermission(...READ), asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  res.json({ success: true, data: serializeDelivery(await getDelivery(req.user!, req.params.id), req.user!) });
}));

deliveryRouter.post('/:id/pay', requirePermission('delivery:create'), asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const { method } = z.object({ method: z.enum(['WALLET', 'PAYSTACK']) }).parse(req.body);
  const out = await payDelivery(req.user!, req.params.id, method, auditMeta(req));
  res.json({ success: true, data: serializeDelivery(out.delivery, req.user!), payment: out.payment ? serializePayment(out.payment) : null });
}));

const statusSchema = z.object({ nextStatus: z.string().min(3).max(40), reason: z.string().trim().max(300).optional() });
deliveryRouter.post(
  '/:id/status',
  requireAnyPermission('delivery:update_status:assigned', 'delivery:cancel:own', 'delivery:manage'),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const body = statusSchema.parse(req.body);
    const d = await changeStatus(req.user!, req.params.id, body.nextStatus, { reason: body.reason }, auditMeta(req));
    res.json({ success: true, data: serializeDelivery(d, req.user!) });
  }),
);

for (const action of ['accept', 'reject'] as const) {
  deliveryRouter.post(`/:id/${action}`, requirePermission('delivery:update_status:assigned'), asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const { reason } = z.object({ reason: z.string().trim().max(200).optional() }).parse(req.body ?? {});
    const d = await respondToOffer(req.user!, req.params.id, action, reason, auditMeta(req));
    res.json({ success: true, data: serializeDelivery(d, req.user!) });
  }));
}

const otpSchema = z.object({ otp: z.string().regex(/^\d{4}$/, 'OTP must be 4 digits.'), proofPhotoUrl: z.string().url().max(500).refine((u) => /^https?:\/\//i.test(u), 'Proof photo must be an http(s) URL.').optional() });
deliveryRouter.post(
  '/:id/verify-otp',
  requireAnyPermission('delivery:update_status:assigned', 'delivery:read:own', 'delivery:manage'),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const body = otpSchema.parse(req.body);
    const d = await verifyOtp(req.user!, req.params.id, body.otp, body.proofPhotoUrl, auditMeta(req));
    res.json({ success: true, message: 'Delivery verified successfully and funds released to courier', data: serializeDelivery(d, req.user!) });
  }),
);

deliveryRouter.post('/:id/proof', requirePermission('delivery:update_status:assigned'), asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const p = await addProof(req.user!, req.params.id, proofSchema.parse(req.body), auditMeta(req));
  res.status(201).json({ success: true, data: { id: p.id, type: p.type, createdAt: p.createdAt } });
}));

deliveryRouter.get('/:id/proofs', requireAnyPermission(...READ), asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const proofs = await listProofs(req.user!, req.params.id);
  res.json({ success: true, data: proofs.map((p) => ({ id: p.id, type: p.type, mimeType: p.mimeType, sizeBytes: p.sizeBytes, createdAt: p.createdAt, latitude: p.latitude, longitude: p.longitude })) });
}));

deliveryRouter.get('/:id/proofs/:proofId/file', requireAnyPermission(...READ), asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const f = await readProofFile(req.user!, req.params.id, req.params.proofId);
  // proof photos are personal data: when an operator (not the owner or the rider) opens one, it is attributed to them
  if (hasPermission([req.user!.role], 'delivery:read:any')) {
    await prisma.$transaction((tx) => recordAudit(tx, { actorId: req.user!.id, entityName: 'Delivery', entityId: req.params.id, action: 'PROOF_VIEWED', newValues: { proofId: req.params.proofId }, meta: auditMeta(req) }));
  }
  res.setHeader('Content-Type', f.mime);
  res.setHeader('Cache-Control', 'private, max-age=300');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.send(f.buffer);
}));

deliveryRouter.post('/:id/rating', requirePermission('delivery:rate:own'), asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const r = await rateDelivery(req.user!, req.params.id, ratingSchema.parse(req.body), auditMeta(req));
  res.status(201).json({ success: true, data: { rating: r.rating, comment: r.comment, tags: r.tags, createdAt: r.createdAt } });
}));

deliveryRouter.get('/:id/rating', requireAnyPermission(...READ), asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const r = await getRating(req.user!, req.params.id);
  res.json({ success: true, data: r ? { rating: r.rating, comment: r.comment, tags: r.tags, createdAt: r.createdAt } : null });
}));

deliveryRouter.get('/:id/receipt', requireAnyPermission(...READ), asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  if (req.user!.role === 'RIDER') throw new HttpError(403, 'FORBIDDEN', 'Receipts are for the paying customer or business.');
  res.json({ success: true, data: await getReceipt(req.user!, req.params.id) });
}));

deliveryRouter.get('/:id/tracking', requireAnyPermission(...READ), asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  res.json({ success: true, data: await getTracking(req.user!, req.params.id) });
}));

deliveryRouter.get('/:id/assignments', requirePermission('delivery:manage'), asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const id = await findScopedId(req.user!, req.params.id);
  const rows = await prisma.dispatchAssignment.findMany({ where: { deliveryId: id }, orderBy: { offeredAt: 'asc' }, include: { rider: { include: { user: { select: { fullName: true } } } } } });
  res.json({ success: true, data: rows.map((a) => ({ id: a.id, attempt: a.attempt, riderId: a.riderId, riderName: a.rider.user.fullName, status: a.status, strategy: a.strategy, score: a.score, offeredAt: a.offeredAt, expiresAt: a.expiresAt, respondedAt: a.respondedAt, endedAt: a.endedAt, reason: a.reason })) });
}));

deliveryRouter.post('/:id/assign', requirePermission('dispatch:manage'), asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const { riderId } = z.object({ riderId: z.string().min(1).optional() }).parse(req.body ?? {});
  const d = await adminAssign(req.user!, req.params.id, riderId, auditMeta(req));
  res.json({ success: true, data: serializeDelivery(d, req.user!) });
}));

deliveryRouter.post('/:id/otp/reset', requirePermission('delivery:manage'), asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const d = await resetOtp(req.user!, req.params.id, auditMeta(req));
  res.json({ success: true, data: serializeDelivery(d, req.user!) });
}));
