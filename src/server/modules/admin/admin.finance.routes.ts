// /api/admin  payments: reconciliation and provider verification (the list + refund endpoints live in admin.routes.ts).
//   GET  /payments/summary          payments:read   counts/sums over PROVIDER-CONFIRMED records
//   GET  /payments/reconciliation   payments:read   things that need a human: stale pending, failed, refund problems, mismatches, disputes
//   GET  /payments/:reference       payments:read   one payment with refunds and webhook receipt history (no raw provider payload)
//   POST /payments/:reference/verify payments:manage asks the PROVIDER again and applies the result through the normal settlement path
// Nothing here reads a browser redirect or invents a figure: every number is an aggregate of Payment/Refund rows, which only
// change on provider verification or a signature-verified provider webhook.
import { Router, Response } from 'express';
import { z } from 'zod';
import { AuthenticatedRequest } from '../../auth/auth.types';
import { requirePermission } from '../../rbac/permissions';
import { asyncHandler, auditMeta, notFound } from '../../http/errors';
import { prisma } from '../../db/prisma';
import { recordAudit } from '../../audit/auditService';
import { serializePayment, verifyPayment } from '../payments/payment.service';
import { adminPaymentView, safeError } from './adminAccess';

export const adminFinanceRouter = Router();
const n = (v: { toNumber(): number } | null | undefined) => (v ? v.toNumber() : 0);
const ageMin = (d: Date) => Math.round((Date.now() - d.getTime()) / 60000);

adminFinanceRouter.get('/payments/summary', requirePermission('payments:read'), asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const { days } = z.object({ days: z.coerce.number().int().min(1).max(90).default(7) }).parse(req.query);
  const since = new Date(Date.now() - days * 86_400_000);
  const [byStatus, byProvider, refunds] = await Promise.all([
    prisma.payment.groupBy({ by: ['status'], where: { createdAt: { gte: since } }, _count: true, _sum: { amountNgn: true, refundedNgn: true } }),
    prisma.payment.groupBy({ by: ['provider', 'status'], where: { createdAt: { gte: since } }, _count: true }),
    prisma.refund.groupBy({ by: ['status'], where: { createdAt: { gte: since } }, _count: true, _sum: { amountNgn: true } }),
  ]);
  res.json({
    success: true,
    data: {
      windowDays: days,
      byStatus: byStatus.map((r) => ({ status: r.status, count: r._count, amountNgn: n(r._sum.amountNgn), refundedNgn: n(r._sum.refundedNgn) })),
      byProvider: byProvider.map((r) => ({ provider: r.provider, status: r.status, count: r._count })),
      refunds: refunds.map((r) => ({ status: r.status, count: r._count, amountNgn: n(r._sum.amountNgn) })),
      note: 'Amounts are totals of payment records by their provider-confirmed status. INITIALIZED/PENDING amounts are NOT money received.',
    },
  });
}));

adminFinanceRouter.get('/payments/reconciliation', requirePermission('payments:read'), asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const now = Date.now();
  const [stalePending, recentFailed, refundIssues, cancelledButHeld, disputed, openDisputes] = await Promise.all([
    prisma.payment.findMany({ where: { status: { in: ['INITIALIZED', 'PENDING'] }, createdAt: { lt: new Date(now - 15 * 60_000) } }, orderBy: { createdAt: 'asc' }, take: 50, include: { delivery: { select: { trackingNumber: true, status: true } } } }),
    prisma.payment.findMany({ where: { status: { in: ['FAILED', 'ABANDONED'] }, createdAt: { gte: new Date(now - 7 * 86_400_000) } }, orderBy: { createdAt: 'desc' }, take: 50, include: { delivery: { select: { trackingNumber: true, status: true } } } }),
    prisma.refund.findMany({ where: { OR: [{ status: 'FAILED' }, { status: 'PENDING', createdAt: { lt: new Date(now - 10 * 60_000) } }] }, orderBy: { createdAt: 'asc' }, take: 50, include: { payment: { select: { reference: true, provider: true, amountNgn: true } } } }),
    // money the provider confirmed for a delivery that was cancelled/failed before pickup, with no (complete) refund recorded
    prisma.payment.findMany({
      where: { purpose: 'DELIVERY', status: 'SUCCESS', delivery: { status: { in: ['CANCELLED', 'FAILED'] } }, refunds: { none: { status: { in: ['PENDING', 'SUCCESS'] } } } },
      orderBy: { paidAt: 'asc' }, take: 50, include: { delivery: { select: { trackingNumber: true, status: true, pickedUpAt: true } } },
    }),
    prisma.delivery.findMany({ where: { isDeleted: false, status: 'DISPUTED' }, orderBy: { updatedAt: 'desc' }, take: 50, select: { id: true, trackingNumber: true, paymentStatus: true, updatedAt: true } }),
    prisma.dispute.count({ where: { isDeleted: false, status: 'OPEN' } }),
  ]);
  const pay = (p: any) => ({ reference: p.reference, provider: p.provider, purpose: p.purpose, status: p.status, amountNgn: n(p.amountNgn), ageMinutes: ageMin(p.createdAt), failureReason: safeError(p.failureReason), trackingNumber: p.delivery?.trackingNumber ?? null, deliveryStatus: p.delivery?.status ?? null });
  res.json({
    success: true,
    data: {
      stalePending: stalePending.map(pay),
      recentFailed: recentFailed.map(pay),
      refundIssues: refundIssues.map((r) => ({ reference: r.reference, paymentReference: r.payment.reference, provider: r.payment.provider, status: r.status, amountNgn: n(r.amountNgn), reason: r.reason, attempts: r.attempts, ageMinutes: ageMin(r.createdAt), failureReason: safeError(r.lastError) })),
      confirmedButUnrefundedOnCancelled: cancelledButHeld.map((p) => ({ ...pay(p), pickedUp: !!p.delivery?.pickedUpAt })),
      disputedDeliveries: disputed, openDisputes,
    },
  });
}));

adminFinanceRouter.get('/payments/:reference', requirePermission('payments:read'), asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const p = await prisma.payment.findUnique({ where: { reference: req.params.reference }, include: { refunds: true, user: { select: { id: true, fullName: true, email: true } }, delivery: { select: { id: true, trackingNumber: true, status: true, paymentStatus: true } } } });
  if (!p) throw notFound('Payment');
  const events = await prisma.paymentWebhookEvent.findMany({ where: { provider: p.provider, eventKey: { contains: p.reference } }, orderBy: { createdAt: 'asc' }, select: { eventKey: true, processedAt: true, createdAt: true } });
  res.json({
    success: true,
    data: {
      ...adminPaymentView(serializePayment(p)), providerTransactionId: p.providerTransactionId, verifiedAt: p.verifiedAt, initiatedAt: p.initiatedAt,
      payer: { id: p.user.id, name: p.user.fullName, email: p.user.email }, delivery: p.delivery,
      webhookEvents: events, // receipt history only; the raw provider payload is intentionally not exposed
    },
  });
}));

adminFinanceRouter.post('/payments/:reference/verify', requirePermission('payments:manage'), asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const p = await prisma.payment.findUnique({ where: { reference: req.params.reference } });
  if (!p) throw notFound('Payment');
  const before = p.status;
  const { payment, outcome } = await verifyPayment(p.reference, auditMeta(req)); // the provider is asked; our ledger changes only on its answer
  await prisma.$transaction((tx) => recordAudit(tx, { actorId: req.user!.id, entityName: 'Payment', entityId: p.id, action: 'PAYMENT_VERIFY_REQUESTED', oldValues: { status: before }, newValues: { status: payment.status, outcome }, meta: auditMeta(req) }));
  res.json({ success: true, outcome, data: adminPaymentView(serializePayment(payment)) });
}));
