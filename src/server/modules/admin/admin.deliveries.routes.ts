// /api/admin  operations overview and delivery management (read side; actions reuse the delivery engine's own endpoints).
//   GET /me                    any admin role     who am I, role, permissions, which portal sections apply
//   GET /overview              any admin role     dashboard; each section is included only if the caller holds its permission
//   GET /deliveries            delivery:read:any  search / filter / cursor pagination across all deliveries
//   GET /deliveries/:id        delivery:read:any  full operational view (owner, rider, payment state, assignments, proofs metadata)
// Administrative ACTIONS on a delivery (assign, status change, OTP reset, refunds) are performed through the existing
// permission-gated, audited endpoints (/api/deliveries/:id/assign|status|otp/reset, /api/admin/payments/:ref/refund);
// this module adds no second code path that could bypass the state machine.
import { Router, Response } from 'express';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { AuthenticatedRequest } from '../../auth/auth.types';
import { hasPermission, permissionsFor, requirePermission } from '../../rbac/permissions';
import { asyncHandler, notFound } from '../../http/errors';
import { prisma } from '../../db/prisma';
import { getDelivery } from '../deliveries/delivery.service';
import { serializeDelivery } from '../deliveries/delivery.mapper';
import { safeError } from './adminAccess';

export const adminOverviewRouter = Router();

const DELIVERY_STATUSES = ['DRAFT', 'QUOTED', 'CONFIRMED', 'PAYMENT_PENDING', 'PAID', 'SEARCHING_FOR_RIDER', 'RIDER_ASSIGNED', 'RIDER_ACCEPTED', 'ARRIVED_AT_PICKUP', 'PICKED_UP', 'IN_TRANSIT', 'ARRIVED_AT_DESTINATION', 'DELIVERED', 'CANCELLED', 'FAILED', 'RETURN_REQUIRED', 'RETURNED', 'DISPUTED'] as const;
const ACTIVE = ['PAYMENT_PENDING', 'PAID', 'SEARCHING_FOR_RIDER', 'RIDER_ASSIGNED', 'RIDER_ACCEPTED', 'ARRIVED_AT_PICKUP', 'PICKED_UP', 'IN_TRANSIT', 'ARRIVED_AT_DESTINATION', 'RETURN_REQUIRED'] as const;
const staleSeconds = () => Number(process.env.RIDER_STALE_SECONDS) || 300;

adminOverviewRouter.get('/me', asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const u = req.user!;
  const perms = [...permissionsFor([u.role])];
  const has = (p: string) => perms.includes(p as any);
  res.json({
    success: true,
    data: {
      id: u.id, email: u.email, fullName: u.fullName, role: u.role, permissions: perms,
      sections: {
        dashboard: true,
        deliveries: has('delivery:read:any'),
        dispatch: has('dispatch:manage') || has('delivery:manage'),
        riders: has('rider:manage') || has('dispatch:manage'),
        customers: has('customer:manage'),
        businesses: has('business:manage') || has('customer:manage'),
        payments: has('payments:read'),
        communications: has('comms:view'),
        audit: has('audit:view'),
        admins: has('admins:manage'),
        integrations: has('integrations:manage'),
      },
    },
  });
}));

adminOverviewRouter.get('/overview', asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const role = req.user!.role;
  const can = (p: any) => hasPermission([role], p);
  const now = Date.now();
  const day = new Date(now - 24 * 3600_000);
  const week = new Date(now - 7 * 24 * 3600_000);
  const out: Record<string, unknown> = { generatedAt: new Date(now).toISOString() };

  if (can('delivery:read:any')) {
    const [byStatus, deliveredToday, failedToday, cancelledToday, recent] = await Promise.all([
      prisma.delivery.groupBy({ by: ['status'], where: { isDeleted: false, status: { in: ACTIVE as any } }, _count: true }),
      prisma.delivery.count({ where: { isDeleted: false, status: 'DELIVERED', deliveredAt: { gte: day } } }),
      prisma.delivery.count({ where: { isDeleted: false, status: 'FAILED', failedAt: { gte: day } } }),
      prisma.delivery.count({ where: { isDeleted: false, status: 'CANCELLED', cancelledAt: { gte: day } } }),
      prisma.deliveryMilestone.findMany({ orderBy: { recordedAt: 'desc' }, take: 20, include: { delivery: { select: { id: true, trackingNumber: true } } } }),
    ]);
    const counts = Object.fromEntries(byStatus.map((r) => [r.status, r._count]));
    out.deliveries = {
      active: Object.values(counts).reduce((a: number, b) => a + (b as number), 0),
      byStatus: counts,
      pendingPayment: counts.PAYMENT_PENDING ?? 0,
      searching: counts.SEARCHING_FOR_RIDER ?? 0,
      returning: counts.RETURN_REQUIRED ?? 0,
      last24h: { delivered: deliveredToday, failed: failedToday, cancelled: cancelledToday },
    };
    out.activity = recent.map((m) => ({ at: m.recordedAt, deliveryId: m.delivery.id, trackingNumber: m.delivery.trackingNumber, status: m.status, from: m.fromStatus, by: m.actorRole, note: m.note }));
  }

  if (can('rider:manage') || can('dispatch:manage')) {
    const staleBefore = new Date(now - staleSeconds() * 1000);
    const [byStatus, stale, pendingVerification] = await Promise.all([
      prisma.rider.groupBy({ by: ['status'], where: { isDeleted: false }, _count: true }),
      prisma.rider.count({ where: { isDeleted: false, status: { in: ['AVAILABLE_ONLINE', 'ON_DELIVERY'] }, OR: [{ lastSeenAt: null }, { lastSeenAt: { lt: staleBefore } }] } }),
      prisma.rider.count({ where: { isDeleted: false, isVerified: false, verificationStatus: { in: ['PENDING_SUBMISSION', 'UNDER_REVIEW'] } } }),
    ]);
    const c = Object.fromEntries(byStatus.map((r) => [r.status, r._count]));
    out.riders = { online: c.AVAILABLE_ONLINE ?? 0, onDelivery: c.ON_DELIVERY ?? 0, offline: c.OFFLINE ?? 0, other: (c.ON_BREAK ?? 0) + (c.EN_ROUTE_TO_STATION ?? 0) + (c.SUSPENDED ?? 0) + (c.DEACTIVATED ?? 0), unreachable: stale, awaitingVerification: pendingVerification };
  }

  if (can('payments:read')) {
    const [byStatus, successAgg, stalePending, refundIssues, disputedDeliveries] = await Promise.all([
      prisma.payment.groupBy({ by: ['status'], where: { createdAt: { gte: week } }, _count: true }),
      prisma.payment.aggregate({ where: { createdAt: { gte: week }, status: { in: ['SUCCESS', 'PARTIALLY_REFUNDED', 'REFUNDED'] } }, _sum: { amountNgn: true, refundedNgn: true } }),
      prisma.payment.count({ where: { status: { in: ['INITIALIZED', 'PENDING'] }, createdAt: { lt: new Date(now - 15 * 60_000) } } }),
      prisma.refund.count({ where: { OR: [{ status: 'FAILED' }, { status: 'PENDING', createdAt: { lt: new Date(now - 10 * 60_000) } }] } }),
      prisma.delivery.count({ where: { isDeleted: false, status: 'DISPUTED' } }),
    ]);
    out.payments = {
      window: 'last 7 days',
      byStatus: Object.fromEntries(byStatus.map((r) => [r.status, r._count])),
      // sums are over payments the PROVIDER confirmed (status SUCCESS/refunded states), never over initiated payments
      confirmedNgn: successAgg._sum.amountNgn?.toNumber() ?? 0, refundedNgn: successAgg._sum.refundedNgn?.toNumber() ?? 0,
      stalePending, refundIssues, disputedDeliveries,
    };
  }

  if (can('comms:view')) {
    const [byStatus, dead, oldest] = await Promise.all([
      prisma.outboundMessage.groupBy({ by: ['status'], where: { createdAt: { gte: day } }, _count: true }),
      prisma.outboundMessage.count({ where: { status: 'DEAD' } }),
      prisma.outboundMessage.findFirst({ where: { status: { in: ['PENDING', 'FAILED'] } }, orderBy: { nextAttemptAt: 'asc' }, select: { nextAttemptAt: true } }),
    ]);
    out.communications = { window: 'last 24 hours', byStatus: Object.fromEntries(byStatus.map((r) => [r.status, r._count])), deadTotal: dead, oldestQueuedDueAt: oldest?.nextAttemptAt ?? null };
  }
  res.json({ success: true, data: out });
}));

// ---------------------------------------------------------------------------------------------
const listQuery = z.object({
  q: z.string().trim().max(100).optional(),
  // comma separated canonical statuses; every value is validated so a bad filter is a 400, never a database error
  status: z.string().max(300).optional().refine((s) => !s || s.split(',').every((x) => (DELIVERY_STATUSES as readonly string[]).includes(x.trim())), 'Unknown delivery status'),
  paymentStatus: z.enum(['UNPAID', 'PENDING', 'HELD_IN_ESCROW', 'RELEASED_TO_RIDER', 'REFUND_PENDING', 'REFUNDED_TO_MERCHANT', 'FAILED']).optional(),
  source: z.enum(['WEB', 'MOBILE', 'API']).optional(),
  riderId: z.string().max(64).optional(), businessId: z.string().max(64).optional(), customerId: z.string().max(64).optional(),
  from: z.coerce.date().optional(), to: z.coerce.date().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30), cursor: z.string().max(64).optional(),
});

adminOverviewRouter.get('/deliveries', requirePermission('delivery:read:any'), asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const q = listQuery.parse(req.query);
  const statuses = q.status?.split(',').map((s) => s.trim()).filter(Boolean);
  const where: Prisma.DeliveryWhereInput = {
    isDeleted: false,
    ...(statuses?.length ? { status: { in: statuses as any } } : {}),
    ...(q.paymentStatus ? { paymentStatus: q.paymentStatus as any } : {}),
    ...(q.source ? { source: q.source } : {}),
    ...(q.riderId ? { riderId: q.riderId } : {}), ...(q.businessId ? { businessId: q.businessId } : {}), ...(q.customerId ? { customerId: q.customerId } : {}),
    ...(q.from || q.to ? { createdAt: { gte: q.from, lte: q.to } } : {}),
    ...(q.q ? { OR: [
      { trackingNumber: { contains: q.q, mode: 'insensitive' } }, { externalReference: { contains: q.q, mode: 'insensitive' } },
      { dropoffReceiverName: { contains: q.q, mode: 'insensitive' } }, { dropoffReceiverPhone: { contains: q.q } },
      { customer: { OR: [{ email: { contains: q.q, mode: 'insensitive' } }, { fullName: { contains: q.q, mode: 'insensitive' } }] } },
      { business: { businessName: { contains: q.q, mode: 'insensitive' } } },
      { rider: { OR: [{ riderCode: { contains: q.q, mode: 'insensitive' } }, { user: { fullName: { contains: q.q, mode: 'insensitive' } } }] } },
    ] } : {}),
  };
  const rows = await prisma.delivery.findMany({
    where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: q.limit + 1, ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
    include: { customer: { select: { id: true, fullName: true } }, business: { select: { id: true, businessName: true } }, rider: { select: { id: true, riderCode: true, user: { select: { fullName: true } } } } },
  });
  const page = rows.slice(0, q.limit);
  res.json({
    success: true,
    data: page.map((d) => ({
      id: d.id, trackingNumber: d.trackingNumber, status: d.status, paymentStatus: d.paymentStatus, source: d.source, externalReference: d.externalReference,
      createdAt: d.createdAt, pickupZone: d.pickupZoneName, dropoffZone: d.dropoffZoneName, isExpress: d.isExpress,
      customer: d.customer ? { id: d.customer.id, name: d.customer.fullName } : null,
      business: d.business ? { id: d.business.id, name: d.business.businessName } : null,
      rider: d.rider ? { id: d.rider.id, code: d.rider.riderCode, name: d.rider.user.fullName } : null,
    })),
    nextCursor: rows.length > q.limit ? page[page.length - 1].id : null,
  });
}));

adminOverviewRouter.get('/deliveries/:id', requirePermission('delivery:read:any'), asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const actor = req.user!;
  const d = await getDelivery(actor, req.params.id); // same scoped read the delivery API uses (admins: read:any)
  const view = serializeDelivery(d, actor);
  const full = await prisma.delivery.findUnique({
    where: { id: d.id },
    include: {
      customer: { select: { id: true, fullName: true, email: true, phoneNumber: true, isActive: true } },
      business: { select: { id: true, businessName: true, contactEmail: true, contactPhone: true } },
      rider: { select: { id: true, riderCode: true, status: true, lastSeenAt: true, lastLocationAt: true, plateNumber: true, user: { select: { fullName: true, phoneNumber: true, isActive: true } } } },
    },
  });
  if (!full) throw notFound('Delivery');
  const [history, assignments, proofs, disputes, payments] = await Promise.all([
    prisma.deliveryMilestone.findMany({ where: { deliveryId: d.id }, orderBy: { recordedAt: 'asc' }, select: { status: true, fromStatus: true, label: true, note: true, actorRole: true, recordedByUserId: true, recordedAt: true } }),
    prisma.dispatchAssignment.findMany({ where: { deliveryId: d.id }, orderBy: { offeredAt: 'asc' }, include: { rider: { select: { riderCode: true, user: { select: { fullName: true } } } } } }),
    prisma.proofOfDelivery.findMany({ where: { deliveryId: d.id }, orderBy: { createdAt: 'asc' }, select: { id: true, type: true, mimeType: true, sizeBytes: true, createdAt: true, latitude: true, longitude: true } }),
    prisma.dispute.findMany({ where: { deliveryId: d.id, isDeleted: false }, orderBy: { createdAt: 'desc' }, select: { id: true, reason: true, status: true, createdAt: true, resolvedAt: true } }),
    hasPermission([actor.role], 'payments:read') ? prisma.payment.findMany({ where: { deliveryId: d.id }, orderBy: { createdAt: 'asc' }, include: { refunds: true } }) : Promise.resolve(null),
  ]);
  const actorIds = [...new Set(history.map((h) => h.recordedByUserId).filter((x): x is string => !!x))];
  const actorNames = new Map((actorIds.length ? await prisma.user.findMany({ where: { id: { in: actorIds } }, select: { id: true, fullName: true } }) : []).map((u) => [u.id, u.fullName]));
  let messages: unknown = undefined;
  if (hasPermission([actor.role], 'comms:view')) {
    const m = await prisma.outboundMessage.findMany({ where: { data: { path: ['deliveryId'], equals: d.id } }, orderBy: { createdAt: 'desc' }, take: 30, select: { id: true, channel: true, template: true, status: true, attempts: true, createdAt: true, sentAt: true, lastError: true } });
    messages = m.map((x) => ({ ...x, lastError: safeError(x.lastError) }));
  }
  const p = (x: { amountNgn: any; refundedNgn: any }) => ({ amountNgn: x.amountNgn.toNumber(), refundedNgn: x.refundedNgn.toNumber() });
  res.json({
    success: true,
    data: {
      // the engine's own serialization (state machine view): status, allowedNextStatuses for THIS admin, milestones, pricing...
      // the owner's open checkout URL (it carries the provider access code) is not shown to administrators
      delivery: { ...view, deliveryOtp: undefined, payment: view.payment ? { ...view.payment, authorizationUrl: null } : null },
      owner: full.customer ? { type: 'CUSTOMER', id: full.customer.id, name: full.customer.fullName, email: full.customer.email, phone: full.customer.phoneNumber, accountActive: full.customer.isActive }
        : full.business ? { type: 'BUSINESS', id: full.business.id, name: full.business.businessName, email: full.business.contactEmail, phone: full.business.contactPhone } : null,
      rider: full.rider ? { id: full.rider.id, code: full.rider.riderCode, name: full.rider.user.fullName, phone: full.rider.user.phoneNumber, plate: full.rider.plateNumber, status: full.rider.status, accountActive: full.rider.user.isActive, lastSeenAt: full.rider.lastSeenAt, lastLocationAt: full.rider.lastLocationAt } : null,
      timestamps: { createdAt: full.createdAt, assignedAt: full.assignedAt, pickedUpAt: full.pickedUpAt, deliveredAt: full.deliveredAt, cancelledAt: full.cancelledAt, failedAt: full.failedAt, returnedAt: full.returnedAt, searchStartedAt: full.searchStartedAt },
      failureReason: full.failureReason, cancellationReason: full.cancellationReason, dispatchAttempts: full.dispatchAttempts,
      // ISO status history with the person (or system) behind each change: the audit-grade timeline
      history: history.map((h) => ({ status: h.status, from: h.fromStatus, label: h.label, note: h.note, byRole: h.actorRole, byName: h.recordedByUserId ? actorNames.get(h.recordedByUserId) ?? null : null, at: h.recordedAt })),
      assignments: assignments.map((a) => ({ id: a.id, attempt: a.attempt, riderName: a.rider.user.fullName, riderCode: a.rider.riderCode, status: a.status, strategy: a.strategy, offeredAt: a.offeredAt, respondedAt: a.respondedAt, endedAt: a.endedAt, reason: a.reason })),
      proofs, disputes,
      // payment records come from OUR ledger, which only changes on provider verification or a signed webhook
      payments: payments ? payments.map((x) => ({ reference: x.reference, provider: x.provider, status: x.status, ...p(x), channel: x.channel, verifiedAt: x.verifiedAt, paidAt: x.paidAt, failureReason: x.failureReason, refunds: x.refunds.map((r) => ({ reference: r.reference, status: r.status, amountNgn: r.amountNgn.toNumber(), reason: r.reason, createdAt: r.createdAt })) })) : null,
      paymentState: { paymentStatus: full.paymentStatus, gateway: full.paymentGateway },
      messages,
      actions: {
        // what THIS admin may attempt; the server re-checks on every call
        assign: hasPermission([actor.role], 'dispatch:manage'),
        resetOtp: hasPermission([actor.role], 'delivery:manage'),
        changeStatus: hasPermission([actor.role], 'delivery:manage') ? view.allowedNextStatuses : [],
        refund: hasPermission([actor.role], 'payments:manage'),
      },
    },
  });
}));
