// Delivery domain service. Independent of any UI and of any store platform: the web app, the mobile app and the
// public /v1 merchant API (and whatever integrations are built on that API) all call these functions with an Actor.
//
// Invariants enforced here (never in route handlers or UI code):
//   * every status change goes through transitions.applyTransition (state machine + history + outbox)
//   * money moves only via wallet.service / payment.service, inside the same DB transaction as the status change
//   * visibility is always filtered by deliveryScope(actor); ids supplied by clients are never trusted
//   * prices are always computed server-side (optionally locked by a quote)
import { Prisma, DeliverySource, PackageCategory } from '@prisma/client';
import { z } from 'zod';
import crypto from 'crypto';
import { prisma, Tx } from '../../db/prisma';
import { recordAudit } from '../../audit/auditService';
import { HttpError, AuditMeta, notFound, forbidden } from '../../http/errors';
import { AfterCommit, runAfterCommit } from '../../domain/events';
import { DeliveryStatus, normalizeLegacyStatus, TransitionActor } from '../../domain/delivery/deliveryStateMachine';
import { calculateDeliveryFare } from '../../../services/pricingEngine';
import { Actor, deliveryScope, isOwnerOf, transitionActorFor } from './access';
import { deliveryInclude } from './delivery.mapper';
import { MAX_OTP_ATTEMPTS, deriveOtp, otpMatches } from './otp';
import { resolveZone } from './zones';
import { Ctx, DeliveryRow, applyTransition } from './transitions';
import { creditRiderPayout, getOrCreateWallet, holdEscrow, refundEscrow, releaseEscrowToRider, walletOwnerFor } from '../wallet/wallet.service';
import { initiatePayment, processDueRefunds, registerPurposeHandler, requestRefund } from '../payments/payment.service';
import { closeAssignmentForDelivery, endLiveAssignment, offerToBestRider, unassign } from '../dispatch/dispatch.service';
import { MAX_PROOF_BYTES, getStorage, newProofKey, sniffImage } from './proofStorage';
import { StorageError } from '../../storage';

// ---------------------------------------------------------------------------
// Input validation. Unknown keys are dropped, so clients cannot set price, status, rider, owner or OTP.
// Legacy UI field names (recipientName, packageDescription, packageWeightKg) are accepted as aliases.
// ---------------------------------------------------------------------------
const CATEGORIES = ['DOCUMENTS', 'ELECTRONICS', 'FOOD_PERISHABLE', 'FASHION_APPAREL', 'HEALTHCARE_PHARMA', 'HEAVY_PARCEL', 'LUXURY_VALUABLES', 'GENERAL_MERCHANDISE'] as const;
const text = (max: number) => z.string().trim().max(max);

export const createDeliverySchema = z.object({
  pickupAddress: text(300).min(3),
  pickupZone: text(100).optional(),
  pickupZoneId: text(100).optional(),
  pickupLandmark: text(200).optional(),
  pickupLat: z.coerce.number().min(-90).max(90),
  pickupLng: z.coerce.number().min(-180).max(180),
  pickupSenderName: text(120).optional(),
  pickupSenderPhone: text(30).optional(),
  dropoffAddress: text(300).min(3),
  dropoffZone: text(100).optional(),
  dropoffZoneId: text(100).optional(),
  dropoffLandmark: text(200).optional(),
  dropoffLat: z.coerce.number().min(-90).max(90),
  dropoffLng: z.coerce.number().min(-180).max(180),
  dropoffReceiverName: text(120).optional(),
  recipientName: text(120).optional(),
  dropoffReceiverPhone: text(30).optional(),
  recipientPhone: text(30).optional(),
  category: z.enum(CATEGORIES).catch('GENERAL_MERCHANDISE').optional(),
  description: text(500).optional(),
  packageDescription: text(500).optional(),
  weightKg: z.coerce.number().positive().max(100).optional(),
  packageWeightKg: z.coerce.number().positive().max(100).optional(),
  isFragile: z.boolean().optional(),
  isExpress: z.boolean().optional(),
  paymentGateway: z.string().optional(),
  paymentMethod: z.enum(['WALLET', 'PAYSTACK']).optional(),
  quoteId: z.string().uuid().optional(),
  branchId: z.string().uuid().optional(),
});

export type PaymentMethod = 'WALLET' | 'PAYSTACK';

export interface CreateDeliveryInput {
  pickupAddress: string; pickupZoneHint?: string; pickupLandmark?: string; pickupLat: number; pickupLng: number;
  pickupSenderName?: string; pickupSenderPhone?: string;
  dropoffAddress: string; dropoffZoneHint?: string; dropoffLandmark?: string; dropoffLat: number; dropoffLng: number;
  dropoffReceiverName: string; dropoffReceiverPhone: string;
  category: PackageCategory; description: string; weightKg: number; isFragile: boolean; isExpress: boolean;
  paymentMethod: PaymentMethod;
  quoteId?: string;
  branchId?: string;
  source?: DeliverySource;
  externalReference?: string;
  metadata?: Record<string, unknown>;
}

export function parseCreateDelivery(body: unknown): CreateDeliveryInput {
  const p = createDeliverySchema.parse(body);
  if (p.paymentGateway && !['WALLET_NGN', 'PAYSTACK'].includes(p.paymentGateway)) {
    throw new HttpError(400, 'PAYMENT_METHOD_NOT_SUPPORTED', 'Pay from your SwiftSend wallet or by card (PAYSTACK).');
  }
  const details: Record<string, string> = {};
  const receiverName = p.dropoffReceiverName ?? p.recipientName;
  const receiverPhone = p.dropoffReceiverPhone ?? p.recipientPhone;
  const description = p.description ?? p.packageDescription;
  const weightKg = p.weightKg ?? p.packageWeightKg;
  if (!receiverName) details.dropoffReceiverName = 'Receiver name is required.';
  if (!receiverPhone) details.dropoffReceiverPhone = 'Receiver phone is required.';
  if (!description) details.description = 'Package description is required.';
  if (weightKg == null) details.weightKg = 'Package weight is required.';
  if (Object.keys(details).length) throw new HttpError(400, 'VALIDATION_ERROR', 'Invalid request.', details);
  return {
    pickupAddress: p.pickupAddress, pickupZoneHint: p.pickupZoneId ?? p.pickupZone, pickupLandmark: p.pickupLandmark,
    pickupLat: p.pickupLat, pickupLng: p.pickupLng, pickupSenderName: p.pickupSenderName, pickupSenderPhone: p.pickupSenderPhone,
    dropoffAddress: p.dropoffAddress, dropoffZoneHint: p.dropoffZoneId ?? p.dropoffZone, dropoffLandmark: p.dropoffLandmark,
    dropoffLat: p.dropoffLat, dropoffLng: p.dropoffLng,
    dropoffReceiverName: receiverName!, dropoffReceiverPhone: receiverPhone!,
    category: (p.category ?? 'GENERAL_MERCHANDISE') as PackageCategory, description: description!, weightKg: weightKg!,
    isFragile: p.isFragile ?? false, isExpress: p.isExpress ?? false,
    paymentMethod: p.paymentMethod ?? (p.paymentGateway === 'PAYSTACK' ? 'PAYSTACK' : 'WALLET'),
    quoteId: p.quoteId, branchId: p.branchId, source: 'WEB',
  };
}

export const quoteSchema = z.object({
  pickupLat: z.coerce.number().min(-90).max(90),
  pickupLng: z.coerce.number().min(-180).max(180),
  pickupZone: text(100).optional(), pickupZoneId: text(100).optional(),
  dropoffLat: z.coerce.number().min(-90).max(90),
  dropoffLng: z.coerce.number().min(-180).max(180),
  dropoffZone: text(100).optional(), dropoffZoneId: text(100).optional(),
  weightKg: z.coerce.number().positive().max(100).optional(),
  packageWeightKg: z.coerce.number().positive().max(100).optional(),
  isExpress: z.boolean().optional(),
});

export interface QuoteInput { pickupLat: number; pickupLng: number; pickupZoneHint?: string; dropoffLat: number; dropoffLng: number; dropoffZoneHint?: string; weightKg: number; isExpress: boolean }

export function parseQuote(body: unknown): QuoteInput {
  const q = quoteSchema.parse(body);
  return {
    pickupLat: q.pickupLat, pickupLng: q.pickupLng, pickupZoneHint: q.pickupZoneId ?? q.pickupZone,
    dropoffLat: q.dropoffLat, dropoffLng: q.dropoffLng, dropoffZoneHint: q.dropoffZoneId ?? q.dropoffZone,
    weightKg: q.weightKg ?? q.packageWeightKg ?? 1, isExpress: q.isExpress ?? false,
  };
}

function price(i: QuoteInput) {
  const pickupZone = resolveZone(i.pickupZoneHint, i.pickupLat, i.pickupLng);
  const dropoffZone = resolveZone(i.dropoffZoneHint, i.dropoffLat, i.dropoffLng);
  const fare = calculateDeliveryFare({ pickupZoneId: pickupZone.id, dropoffZoneId: dropoffZone.id, weightKg: i.weightKg, isExpress: i.isExpress });
  return { pickupZone, dropoffZone, fare };
}

const QUOTE_TTL_MS = 15 * 60 * 1000;

export async function createQuote(actor: Actor, input: QuoteInput) {
  const isBusiness = actor.role === 'BUSINESS_OWNER' || actor.role === 'BUSINESS_STAFF';
  if (isBusiness && !actor.businessId) throw forbidden('This account is not linked to a business.');
  const { pickupZone, dropoffZone, fare } = price(input);
  const quote = await prisma.deliveryQuote.create({
    data: {
      userId: actor.id, businessId: isBusiness ? actor.businessId : null,
      request: { ...input, pickupZoneId: pickupZone.id, dropoffZoneId: dropoffZone.id } as Prisma.InputJsonValue,
      pricing: fare as unknown as Prisma.InputJsonValue, totalFareNgn: fare.totalFareNgn, expiresAt: new Date(Date.now() + QUOTE_TTL_MS),
    },
  });
  return { quote, fare, pickupZone, dropoffZone };
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------
export interface ListFilters { status?: string[]; q?: string; from?: Date; to?: Date; source?: DeliverySource; externalReference?: string; limit?: number; cursor?: string }

export const listFiltersSchema = z.object({
  status: z.string().optional().transform((s) => (s ? s.split(',').map((x) => x.trim()).filter(Boolean) : undefined)),
  q: z.string().trim().max(100).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  source: z.enum(['WEB', 'MOBILE', 'API']).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().max(64).optional(),
});

export async function listDeliveries(actor: Actor, f: ListFilters = {}) {
  const limit = f.limit ?? 50;
  const statuses = f.status?.map((s) => normalizeLegacyStatus(s)).filter(Boolean) as DeliveryStatus[] | undefined;
  const where: Prisma.DeliveryWhereInput = {
    AND: [
      deliveryScope(actor),
      ...(statuses?.length ? [{ status: { in: statuses } }] : []),
      ...(f.source ? [{ source: f.source }] : []),
      ...(f.externalReference ? [{ externalReference: f.externalReference }] : []),
      ...(f.from || f.to ? [{ createdAt: { gte: f.from, lte: f.to } }] : []),
      ...(f.q ? [{ OR: [
        { trackingNumber: { contains: f.q, mode: 'insensitive' as const } },
        { externalReference: { contains: f.q, mode: 'insensitive' as const } },
        { dropoffReceiverName: { contains: f.q, mode: 'insensitive' as const } },
        { dropoffAddress: { contains: f.q, mode: 'insensitive' as const } },
        { pickupAddress: { contains: f.q, mode: 'insensitive' as const } },
        { description: { contains: f.q, mode: 'insensitive' as const } },
      ] }] : []),
    ],
  };
  const rows = await prisma.delivery.findMany({
    where, include: deliveryInclude, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: limit + 1,
    ...(f.cursor ? { cursor: { id: f.cursor }, skip: 1 } : {}),
  });
  const page = rows.slice(0, limit);
  return { rows: page, nextCursor: rows.length > limit ? page[page.length - 1].id : null };
}

export async function getDelivery(actor: Actor, idOrTracking: string) {
  const d = await prisma.delivery.findFirst({
    where: { AND: [{ OR: [{ id: idOrTracking }, { trackingNumber: idOrTracking }] }, deliveryScope(actor)] },
    include: deliveryInclude,
  });
  if (!d) throw notFound('Delivery');
  return d;
}

async function findScoped(db: Tx, actor: Actor, idOrTracking: string) {
  const d = await db.delivery.findFirst({
    where: { AND: [{ OR: [{ id: idOrTracking }, { trackingNumber: idOrTracking }] }, deliveryScope(actor)] },
  });
  if (!d) throw notFound('Delivery'); // 404 (not 403) so ids of other tenants cannot be probed
  return d;
}

const reload = (id: string) => prisma.delivery.findUniqueOrThrow({ where: { id }, include: deliveryInclude });

// ---------------------------------------------------------------------------
// Money + dispatch hand-off
// ---------------------------------------------------------------------------
/** PAID -> SEARCHING_FOR_RIDER -> (offer to best rider). Always runs inside the transaction that marked it paid. */
async function startDispatch(ctx: Ctx, paid: DeliveryRow): Promise<DeliveryRow> {
  const sys: Ctx = { ...ctx, kind: 'SYSTEM', actor: null, audit: false, note: undefined };
  const searching = await applyTransition(sys, paid, 'SEARCHING_FOR_RIDER');
  return offerToBestRider(sys, searching);
}

async function payerWalletId(tx: Tx, d: DeliveryRow): Promise<string> {
  return (await getOrCreateWallet(tx, d.businessId ? { businessId: d.businessId } : { userId: d.customerId! })).id;
}

async function refundDelivery(ctx: Ctx, d: DeliveryRow, why: string) {
  const total = d.totalFareNgn.toNumber();
  if (d.paymentGateway === 'PAYSTACK') {
    const payment = await ctx.tx.payment.findFirst({ where: { deliveryId: d.id, purpose: 'DELIVERY', status: 'SUCCESS' } });
    if (!payment) throw new HttpError(409, 'PAYMENT_NOT_FOUND', 'No successful payment found to refund.');
    await requestRefund(ctx.tx, payment, total, `delivery ${why.toLowerCase()}`, `RFD-${d.id}`, ctx.actor?.id, ctx.meta);
    await ctx.tx.delivery.update({ where: { id: d.id }, data: { paymentStatus: 'REFUND_PENDING' } });
    ctx.after.push(() => { void processDueRefunds().catch((e) => console.error('[refund]', e)); });
  } else {
    await refundEscrow(ctx.tx, await payerWalletId(ctx.tx, d), total, { deliveryId: d.id, trackingNumber: d.trackingNumber, actorId: ctx.actor?.id, meta: ctx.meta, reason: why.toLowerCase() });
    await ctx.tx.delivery.update({ where: { id: d.id }, data: { paymentStatus: 'REFUNDED_TO_MERCHANT' } });
  }
}

async function releaseDelivery(ctx: Ctx, d: DeliveryRow) {
  const rider = await ctx.tx.rider.findUniqueOrThrow({ where: { id: d.riderId! } });
  if (d.paymentGateway === 'PAYSTACK') {
    // Card payment: the platform already holds the money; pay the rider's share into their earnings wallet.
    await creditRiderPayout(ctx.tx, { riderUserId: rider.userId, payoutNgn: d.riderPayoutNgn.toNumber(), deliveryId: d.id, trackingNumber: d.trackingNumber, actorId: ctx.actor?.id, meta: ctx.meta });
  } else {
    await releaseEscrowToRider(ctx.tx, {
      payerWalletId: await payerWalletId(ctx.tx, d), riderUserId: rider.userId, totalNgn: d.totalFareNgn.toNumber(),
      riderPayoutNgn: d.riderPayoutNgn.toNumber(), platformFeeNgn: d.platformFeeNgn.toNumber(),
      deliveryId: d.id, trackingNumber: d.trackingNumber, actorId: ctx.actor?.id, meta: ctx.meta,
    });
  }
  await ctx.tx.delivery.update({ where: { id: d.id }, data: { paymentStatus: 'RELEASED_TO_RIDER' } });
}

/**
 * Money and rider bookkeeping that must accompany a status change.
 *   CANCELLED                       -> refund
 *   FAILED before pickup            -> refund      (rider never had the goods)
 *   FAILED after pickup             -> funds stay held; the return workflow (RETURN_REQUIRED -> RETURNED) settles it
 *   DELIVERED / RETURNED            -> pay the rider (refund if somehow no rider)
 */
async function settle(ctx: Ctx, d: DeliveryRow, to: DeliveryStatus) {
  if (d.paymentStatus === 'HELD_IN_ESCROW') {
    const prePickup = d.pickedUpAt == null;
    if (to === 'CANCELLED' || (to === 'FAILED' && prePickup) || ((to === 'DELIVERED' || to === 'RETURNED') && !d.riderId)) await refundDelivery(ctx, d, to);
    else if (to === 'DELIVERED' || to === 'RETURNED') await releaseDelivery(ctx, d);
  }
  if (to === 'DELIVERED' || to === 'RETURNED') await closeAssignmentForDelivery(ctx.tx, d, 'COMPLETED');
  else if (to === 'CANCELLED' || (to === 'FAILED' && d.pickedUpAt == null)) await closeAssignmentForDelivery(ctx.tx, d, 'CANCELLED');
}

// A card payment confirmed by the provider turns a PAYMENT_PENDING delivery into a paid, dispatched one.
registerPurposeHandler('DELIVERY', {
  async onSuccess({ tx, payment, after, meta }) {
    const d = payment.deliveryId ? await tx.delivery.findUnique({ where: { id: payment.deliveryId } }) : null;
    if (!d || d.status !== 'PAYMENT_PENDING') return { refundReason: 'delivery is no longer awaiting payment' };
    if (!d.totalFareNgn.equals(payment.amountNgn)) return { refundReason: 'paid amount does not match the delivery fare' };
    const ctx: Ctx = { tx, after, kind: 'SYSTEM', actor: null, meta, audit: true, note: `Paid by card (${payment.reference})` };
    const paid = await applyTransition(ctx, d, 'PAID', { paymentStatus: 'HELD_IN_ESCROW', paymentGateway: 'PAYSTACK', paymentReference: payment.reference });
    await startDispatch(ctx, paid);
  },
});

// ---------------------------------------------------------------------------
// Create / confirm / pay
// ---------------------------------------------------------------------------
export async function createDelivery(actor: Actor, input: CreateDeliveryInput, meta: Partial<AuditMeta>) {
  const kind = transitionActorFor(actor);
  const isBusiness = actor.role === 'BUSINESS_OWNER' || actor.role === 'BUSINESS_STAFF';
  if (!kind || (kind !== 'CUSTOMER' && kind !== 'BUSINESS')) throw forbidden('Only customers and business accounts can create deliveries.');
  if (isBusiness && !actor.businessId) throw forbidden('This account is not linked to a business.');
  const method = input.paymentMethod;
  const walletOwner = method === 'WALLET' ? walletOwnerFor(actor) : null;

  const pickupZone = resolveZone(input.pickupZoneHint, input.pickupLat, input.pickupLng);
  const dropoffZone = resolveZone(input.dropoffZoneHint, input.dropoffLat, input.dropoffLng);
  let fare = calculateDeliveryFare({ pickupZoneId: pickupZone.id, dropoffZoneId: dropoffZone.id, weightKg: input.weightKg, isExpress: input.isExpress });

  // Price lock: a quote guarantees its price for 15 minutes, but only for the trip it was issued for.
  let quote: Awaited<ReturnType<typeof prisma.deliveryQuote.findUnique>> = null;
  if (input.quoteId) {
    quote = await prisma.deliveryQuote.findFirst({ where: { id: input.quoteId, userId: actor.id, businessId: isBusiness ? actor.businessId : null } });
    if (!quote) throw new HttpError(404, 'QUOTE_NOT_FOUND', 'Quote not found.');
    if (quote.usedAt) throw new HttpError(409, 'QUOTE_ALREADY_USED', 'This quote was already used.');
    if (quote.expiresAt < new Date()) throw new HttpError(410, 'QUOTE_EXPIRED', 'This quote has expired. Request a new one.');
    const qr = quote.request as any;
    if (qr.pickupZoneId !== pickupZone.id || qr.dropoffZoneId !== dropoffZone.id || Number(qr.weightKg) !== input.weightKg || !!qr.isExpress !== input.isExpress) {
      throw new HttpError(409, 'QUOTE_MISMATCH', 'This quote was issued for a different trip, weight or service level.');
    }
    fare = quote.pricing as any;
  }

  const profile = isBusiness
    ? await prisma.business.findUniqueOrThrow({ where: { id: actor.businessId! } })
    : await prisma.user.findUniqueOrThrow({ where: { id: actor.id } });
  const branch = input.branchId && isBusiness ? await prisma.businessBranch.findFirst({ where: { id: input.branchId, businessId: actor.businessId!, isActive: true } }) : null;
  if (input.branchId && !branch) throw new HttpError(404, 'BRANCH_NOT_FOUND', 'Branch not found.');
  const senderName = input.pickupSenderName || branch?.contactName || ('businessName' in profile ? profile.businessName : profile.fullName);
  const senderPhone = input.pickupSenderPhone || branch?.contactPhone || ('contactPhone' in profile ? profile.contactPhone : profile.phoneNumber);

  const after: AfterCommit = [];
  let id = '';
  for (let attempt = 0; ; attempt++) {
    try {
      id = await prisma.$transaction(async (tx) => {
        const wallet = walletOwner ? await getOrCreateWallet(tx, walletOwner) : null;
        const d0 = await tx.delivery.create({
          data: {
            trackingNumber: `SWF-LOS-${new Date().getFullYear()}-${crypto.randomInt(10000, 100000)}`,
            publicTrackingCode: crypto.randomBytes(4).toString('hex').toUpperCase(),
            businessId: isBusiness ? actor.businessId : null,
            customerId: isBusiness ? null : actor.id,
            pickupAddress: input.pickupAddress, pickupZoneName: pickupZone.name, pickupLandmark: input.pickupLandmark,
            pickupLatitude: input.pickupLat, pickupLongitude: input.pickupLng,
            pickupSenderName: senderName, pickupSenderPhone: senderPhone,
            dropoffAddress: input.dropoffAddress, dropoffZoneName: dropoffZone.name, dropoffLandmark: input.dropoffLandmark,
            dropoffLatitude: input.dropoffLat, dropoffLongitude: input.dropoffLng,
            dropoffReceiverName: input.dropoffReceiverName, dropoffReceiverPhone: input.dropoffReceiverPhone,
            category: input.category, description: input.description, weightKg: input.weightKg,
            isFragile: input.isFragile, isExpress: input.isExpress,
            distanceKm: fare.distanceKm, estimatedMinutes: fare.estimatedMinutes, crossesBridge: fare.crossesBridge,
            baseFareNgn: fare.baseFareNgn, distanceFareNgn: fare.distanceFareNgn, weightSurchargeNgn: fare.weightSurchargeNgn,
            bridgeTollNgn: fare.bridgeTollSurchargeNgn, expressSurchargeNgn: fare.expressSurchargeNgn, surgeMultiplier: fare.surgeMultiplier,
            totalFareNgn: fare.totalFareNgn, riderPayoutNgn: fare.riderPayoutNgn, platformFeeNgn: fare.platformFeeNgn,
            paymentGateway: method === 'WALLET' ? 'WALLET_NGN' : 'PAYSTACK', status: 'DRAFT', createdBy: actor.id, requestIpAddress: meta.ipAddress ?? null,
            source: input.source ?? 'WEB', externalReference: input.externalReference ?? null,
            metadata: (input.metadata as Prisma.InputJsonValue | undefined) ?? undefined, apiKeyId: actor.apiKeyId ?? null,
            branchId: branch?.id ?? null, quoteId: quote?.id ?? null,
          },
        });
        await tx.deliveryMilestone.create({ data: { deliveryId: d0.id, status: 'DRAFT', label: 'Draft created', actorRole: actor.role, recordedByUserId: actor.id } });
        await tx.outboxEvent.create({
          data: { type: 'delivery.created', deliveryId: d0.id, businessId: d0.businessId, payload: { at: new Date().toISOString(), trackingNumber: d0.trackingNumber, externalReference: d0.externalReference } },
        });

        const own: Ctx = { tx, after, kind, actor, meta };
        let d = await applyTransition(own, d0, 'QUOTED');
        d = await applyTransition(own, d, 'CONFIRMED');
        d = await applyTransition(own, d, 'PAYMENT_PENDING', { paymentStatus: 'PENDING' });

        if (quote) {
          const used = await tx.deliveryQuote.updateMany({ where: { id: quote.id, usedAt: null }, data: { usedAt: new Date(), deliveryId: d.id } });
          if (used.count !== 1) throw new HttpError(409, 'QUOTE_ALREADY_USED', 'This quote was already used.');
        }

        if (wallet) {
          const sys: Ctx = { tx, after, kind: 'SYSTEM', actor: null, meta };
          await holdEscrow(tx, wallet.id, fare.totalFareNgn, { deliveryId: d.id, trackingNumber: d.trackingNumber, gateway: 'WALLET_NGN', actorId: actor.id, meta });
          d = await applyTransition(sys, d, 'PAID', { paymentStatus: 'HELD_IN_ESCROW', paymentReference: `HOLD-${d.id}` });
          d = await startDispatch(sys, d);
        }
        await recordAudit(tx, { actorId: actor.id, entityName: 'Delivery', entityId: d.id, action: 'CREATE', newValues: { trackingNumber: d.trackingNumber, totalFareNgn: fare.totalFareNgn, status: d.status, method, source: d.source }, meta, metadata: actor.apiKeyId ? { apiKeyId: actor.apiKeyId } : undefined });
        return d.id;
      }, { timeout: 20_000, maxWait: 10_000 });
      break;
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        const target = String(e.meta?.target);
        if (target.includes('externalReference')) {
          const existing = input.externalReference ? await prisma.delivery.findFirst({ where: { businessId: actor.businessId, externalReference: input.externalReference }, select: { id: true } }) : null;
          throw new HttpError(409, 'DUPLICATE_EXTERNAL_REFERENCE', 'A delivery with this external reference already exists.', { deliveryId: existing?.id });
        }
        if (target.includes('trackingNumber') && attempt < 4) { after.length = 0; continue; } // 1-in-90k tracking-number collision: retry
      }
      throw e;
    }
  }
  runAfterCommit(after);

  let payment: Awaited<ReturnType<typeof initiatePayment>> | undefined;
  let paymentError: string | undefined;
  if (method === 'PAYSTACK') {
    try {
      payment = await initiatePayment({ userId: actor.id, businessId: isBusiness ? actor.businessId : null, purpose: 'DELIVERY', amountNgn: fare.totalFareNgn, deliveryId: id, meta });
    } catch (e) {
      paymentError = e instanceof HttpError ? e.code : 'GATEWAY_ERROR'; // the delivery stays PAYMENT_PENDING; POST /:id/pay retries
    }
  }
  return { delivery: await reload(id), payment, paymentError };
}

/** Pays (or retries paying) a PAYMENT_PENDING delivery, from the wallet or by card. */
export async function payDelivery(actor: Actor, idOrTracking: string, method: PaymentMethod, meta: Partial<AuditMeta>) {
  const d = await findScoped(prisma, actor, idOrTracking);
  if (!isOwnerOf(actor, d)) throw forbidden('Only the owner can pay for a delivery.');
  if (d.status !== 'PAYMENT_PENDING') throw new HttpError(409, 'NOT_AWAITING_PAYMENT', `Delivery is ${d.status}, not awaiting payment.`);
  const kind = transitionActorFor(actor)!;

  if (method === 'WALLET') {
    const after: AfterCommit = [];
    await prisma.$transaction(async (tx) => {
      const fresh = await tx.delivery.findUniqueOrThrow({ where: { id: d.id } });
      if (fresh.status !== 'PAYMENT_PENDING') throw new HttpError(409, 'NOT_AWAITING_PAYMENT', 'Delivery is no longer awaiting payment.');
      const wallet = await getOrCreateWallet(tx, walletOwnerFor(actor));
      const sys: Ctx = { tx, after, kind: 'SYSTEM', actor: null, meta };
      await holdEscrow(tx, wallet.id, fresh.totalFareNgn.toNumber(), { deliveryId: fresh.id, trackingNumber: fresh.trackingNumber, gateway: 'WALLET_NGN', actorId: actor.id, meta });
      const paid = await applyTransition({ ...sys, audit: true }, fresh, 'PAID', { paymentStatus: 'HELD_IN_ESCROW', paymentGateway: 'WALLET_NGN', paymentReference: `HOLD-${fresh.id}` });
      await startDispatch(sys, paid);
    }, { timeout: 20_000 });
    runAfterCommit(after);
    return { delivery: await reload(d.id), payment: undefined };
  }

  void kind;
  const open = await prisma.payment.findFirst({ where: { deliveryId: d.id, purpose: 'DELIVERY', status: { in: ['INITIALIZED', 'PENDING'] }, authorizationUrl: { not: null } }, orderBy: { createdAt: 'desc' } });
  const payment = open ?? await initiatePayment({ userId: actor.id, businessId: d.businessId, purpose: 'DELIVERY', amountNgn: d.totalFareNgn.toNumber(), deliveryId: d.id, meta });
  await prisma.delivery.update({ where: { id: d.id }, data: { paymentGateway: 'PAYSTACK' } });
  return { delivery: await reload(d.id), payment };
}

// ---------------------------------------------------------------------------
// Status changes by actors (cancel, rider steps, failure / return)
// ---------------------------------------------------------------------------
const SYSTEM_ONLY: DeliveryStatus[] = ['DRAFT', 'QUOTED', 'CONFIRMED', 'PAYMENT_PENDING', 'PAID', 'RIDER_ASSIGNED'];
const NEEDS_REASON: DeliveryStatus[] = ['FAILED', 'RETURN_REQUIRED'];

export async function changeStatus(actor: Actor, idOrTracking: string, nextRaw: string, opts: { reason?: string }, meta: Partial<AuditMeta>) {
  const next = normalizeLegacyStatus(nextRaw);
  if (!next) throw new HttpError(400, 'INVALID_STATUS', `Unknown delivery status "${nextRaw}".`);
  const kind = transitionActorFor(actor);
  if (!kind) throw forbidden('Your role cannot change delivery status.');
  if (next === 'RIDER_ACCEPTED' && kind === 'RIDER') return respondToOffer(actor, idOrTracking, 'accept', undefined, meta);
  if (NEEDS_REASON.includes(next) && (opts.reason ?? '').trim().length < 3) throw new HttpError(400, 'REASON_REQUIRED', `A reason is required to mark a delivery ${next}.`);

  const after: AfterCommit = [];
  const id = await prisma.$transaction(async (tx) => {
    const d = await findScoped(tx, actor, idOrTracking);
    const from = d.status as DeliveryStatus;

    if (SYSTEM_ONLY.includes(next)) throw forbidden('This status is set by the system (use dispatch assignment for riders).');
    if (next === 'DELIVERED' && !(from === 'DISPUTED' && kind === 'ADMIN')) {
      throw new HttpError(409, 'OTP_REQUIRED', 'A delivery can only be completed by verifying the recipient OTP.');
    }
    if ((kind === 'CUSTOMER' || kind === 'BUSINESS') && next !== 'CANCELLED' && next !== 'DISPUTED') throw forbidden('You can only cancel or dispute your own deliveries.');
    if (kind === 'RIDER' && d.riderId !== actor.riderId) throw notFound('Delivery');

    const ctx: Ctx = { tx, after, kind, actor, meta, note: opts.reason, audit: true };

    // Rider declines / withdraws (or an operator pulls the job): free the rider, keep history, try the next rider.
    if (next === 'SEARCHING_FOR_RIDER') {
      await unassign(ctx, d, from === 'RIDER_ASSIGNED' ? 'REJECTED' : 'REVOKED', opts.reason ?? (kind === 'RIDER' ? 'rider declined' : 'unassigned by operator'));
      return d.id;
    }

    const extra: Prisma.DeliveryUncheckedUpdateManyInput = {};
    if (next === 'CANCELLED') Object.assign(extra, { cancellationReason: opts.reason ?? null, cancelledByUserId: actor.id });
    if (NEEDS_REASON.includes(next)) Object.assign(extra, { failureReason: opts.reason!.trim() });

    const cur = await applyTransition(ctx, d, next, extra);
    await settle(ctx, cur, next);
    return d.id;
  }, { timeout: 20_000 });
  runAfterCommit(after);
  return reload(id);
}

/** Cancel on behalf of the paying owner (used by the merchant API; same rules as the web app: pre-pickup only, refunded). */
export const cancelByMerchant = (actor: Actor, idOrTracking: string, reason: string | undefined, meta: Partial<AuditMeta>) =>
  changeStatus(actor, idOrTracking, 'CANCELLED', { reason }, meta);

/** Rider accepts or rejects the job currently offered to them. */
export async function respondToOffer(actor: Actor, idOrTracking: string, action: 'accept' | 'reject', reason: string | undefined, meta: Partial<AuditMeta>) {
  if (actor.role !== 'RIDER' || !actor.riderId) throw forbidden('Only riders can respond to job offers.');
  const after: AfterCommit = [];
  const id = await prisma.$transaction(async (tx) => {
    const d = await findScoped(tx, actor, idOrTracking);
    if (d.status !== 'RIDER_ASSIGNED') throw new HttpError(409, 'INVALID_STATE_TRANSITION', `Delivery is ${d.status}; there is no pending offer to ${action}.`, { from: d.status });
    const offer = await tx.dispatchAssignment.findFirst({ where: { deliveryId: d.id, riderId: actor.riderId, status: 'OFFERED', activeDeliveryKey: d.id } });
    if (!offer) throw new HttpError(409, 'NO_ACTIVE_OFFER', 'This job is no longer offered to you.');
    if (offer.expiresAt < new Date()) throw new HttpError(409, 'OFFER_EXPIRED', 'This offer has expired.');
    const ctx: Ctx = { tx, after, kind: 'RIDER', actor, meta, audit: true, note: reason };
    if (action === 'accept') {
      const c = await tx.dispatchAssignment.updateMany({ where: { id: offer.id, status: 'OFFERED' }, data: { status: 'ACCEPTED', respondedAt: new Date() } });
      if (c.count !== 1) throw new HttpError(409, 'NO_ACTIVE_OFFER', 'This job is no longer offered to you.');
      await applyTransition(ctx, d, 'RIDER_ACCEPTED');
    } else {
      await endLiveAssignment(tx, d.id, 'REJECTED', reason ?? 'rider declined');
      await unassign(ctx, d, 'REJECTED', reason ?? 'rider declined', { alreadyEnded: true });
    }
    return d.id;
  }, { timeout: 20_000 });
  runAfterCommit(after);
  return reload(id);
}

export async function verifyOtp(actor: Actor, idOrTracking: string, otp: string, proofPhotoUrl: string | undefined, meta: Partial<AuditMeta>) {
  const kind = transitionActorFor(actor);
  if (!kind) throw forbidden('Your role cannot complete deliveries.');
  const d = await findScoped(prisma, actor, idOrTracking);
  if (d.status !== 'IN_TRANSIT' && d.status !== 'ARRIVED_AT_DESTINATION') {
    throw new HttpError(409, 'INVALID_STATE_TRANSITION', `OTP can only be verified while the delivery is in transit (current: ${d.status}).`, { from: d.status, to: 'DELIVERED' });
  }
  if (d.deliveryAttempts >= MAX_OTP_ATTEMPTS) {
    throw new HttpError(423, 'OTP_LOCKED', 'Too many incorrect codes. Contact SwiftSend support to unlock this delivery.');
  }

  if (!otpMatches(d.id, d.otpVersion, otp)) {
    const bumped = await prisma.delivery.updateMany({ where: { id: d.id, deliveryAttempts: { lt: MAX_OTP_ATTEMPTS } }, data: { deliveryAttempts: { increment: 1 } } });
    const attempts = d.deliveryAttempts + (bumped.count ? 1 : 0);
    await recordAudit(prisma, { actorId: actor.id, entityName: 'Delivery', entityId: d.id, action: attempts >= MAX_OTP_ATTEMPTS ? 'OTP_LOCKED' : 'OTP_FAILED', meta });
    throw new HttpError(400, 'INVALID_OTP', 'Invalid delivery verification OTP PIN.', { attemptsRemaining: Math.max(0, MAX_OTP_ATTEMPTS - attempts) });
  }

  const after: AfterCommit = [];
  await prisma.$transaction(async (tx) => {
    const base: Ctx = { tx, after, kind: 'SYSTEM', actor, meta, note: `OTP verified by ${actor.role}` };
    let cur = await tx.delivery.findUniqueOrThrow({ where: { id: d.id } });
    if (cur.status === 'IN_TRANSIT') cur = await applyTransition({ ...base, note: 'Arrival confirmed by OTP handover' }, cur, 'ARRIVED_AT_DESTINATION');
    cur = await applyTransition({ ...base, audit: true }, cur, 'DELIVERED', { deliveryAttempts: 0, proofOfDeliveryUrl: proofPhotoUrl ?? undefined });
    await settle(base, cur, 'DELIVERED');
  }, { timeout: 20_000 });
  runAfterCommit(after);
  return reload(d.id);
}

// ---------------------------------------------------------------------------
// Operator actions
// ---------------------------------------------------------------------------
/** Dispatch operator: assign a specific rider, or re-run automatic dispatch, for a delivery that needs a rider. */
export async function adminAssign(actor: Actor, idOrTracking: string, riderId: string | undefined, meta: Partial<AuditMeta>) {
  const after: AfterCommit = [];
  const id = await prisma.$transaction(async (tx) => {
    let d = await findScoped(tx, actor, idOrTracking);
    const ctx: Ctx = { tx, after, kind: 'ADMIN', actor, meta, audit: true, note: riderId ? 'Manual dispatch' : 'Operator re-dispatch' };
    if (['RIDER_ASSIGNED', 'RIDER_ACCEPTED', 'ARRIVED_AT_PICKUP'].includes(d.status)) {
      d = await unassign(ctx, d, 'REVOKED', 'reassigned by operator', { redispatch: false });
    }
    if (d.status !== 'SEARCHING_FOR_RIDER') throw new HttpError(409, 'INVALID_STATE_TRANSITION', `Delivery is ${d.status}; it cannot be (re)assigned.`, { from: d.status, to: 'RIDER_ASSIGNED' });
    if (!riderId) {
      const out = await offerToBestRider(ctx, d);
      if (out.status !== 'RIDER_ASSIGNED') throw new HttpError(409, 'NO_RIDER_AVAILABLE', 'No eligible rider is available right now.');
      return d.id;
    }
    const rider = await tx.rider.findFirst({ where: { id: riderId, isVerified: true, isDeleted: false, user: { isActive: true } } });
    if (!rider) throw new HttpError(409, 'RIDER_UNAVAILABLE', 'Rider is not available (offline, busy or unverified).');
    const claim = await tx.rider.updateMany({ where: { id: riderId, status: 'AVAILABLE_ONLINE' }, data: { status: 'ON_DELIVERY' } });
    if (claim.count !== 1) throw new HttpError(409, 'RIDER_UNAVAILABLE', 'Rider is not available (offline, busy or unverified).');
    const attempts = await tx.dispatchAssignment.count({ where: { deliveryId: d.id } });
    const created = await tx.dispatchAssignment.createMany({
      data: [{ deliveryId: d.id, riderId, attempt: attempts + 1, strategy: 'manual', expiresAt: new Date(Date.now() + 90_000), activeDeliveryKey: d.id, activeRiderKey: riderId }],
      skipDuplicates: true,
    });
    if (created.count !== 1) throw new HttpError(409, 'RIDER_UNAVAILABLE', 'Rider already holds a live assignment.');
    await applyTransition(ctx, d, 'RIDER_ASSIGNED', { riderId, dispatchAttempts: { increment: 1 } });
    return d.id;
  }, { timeout: 20_000 });
  runAfterCommit(after);
  return reload(id);
}

/** Admin: invalidate the current OTP and clear the lockout. The new code is visible to the owner only. */
export async function resetOtp(actor: Actor, idOrTracking: string, meta: Partial<AuditMeta>) {
  const id = await prisma.$transaction(async (tx) => {
    const d = await findScoped(tx, actor, idOrTracking);
    await tx.delivery.update({ where: { id: d.id }, data: { otpVersion: { increment: 1 }, deliveryAttempts: 0 } });
    await recordAudit(tx, { actorId: actor.id, entityName: 'Delivery', entityId: d.id, action: 'OTP_RESET', meta });
    return d.id;
  });
  return reload(id);
}

// ---------------------------------------------------------------------------
// Proof of delivery
// ---------------------------------------------------------------------------
const LIVE_STATUSES = ['RIDER_ACCEPTED', 'ARRIVED_AT_PICKUP', 'PICKED_UP', 'IN_TRANSIT', 'ARRIVED_AT_DESTINATION'];

export const proofSchema = z.object({
  type: z.enum(['PICKUP_PHOTO', 'DELIVERY_PHOTO', 'SIGNATURE']),
  dataUrl: z.string().max(3_200_000),
  lat: z.coerce.number().min(-90).max(90).optional(),
  lng: z.coerce.number().min(-180).max(180).optional(),
});

export async function addProof(actor: Actor, idOrTracking: string, body: z.infer<typeof proofSchema>, meta: Partial<AuditMeta>) {
  if (actor.role !== 'RIDER' || !actor.riderId) throw forbidden('Only the assigned rider can upload proof.');
  const d = await findScoped(prisma, actor, idOrTracking);
  if (!LIVE_STATUSES.includes(d.status)) throw new HttpError(409, 'INVALID_STATE', 'Proof can only be uploaded while the job is active.');
  const m = /^data:image\/(?:jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(body.dataUrl);
  if (!m) throw new HttpError(400, 'INVALID_IMAGE', 'Proof must be a base64 data URL of a JPEG, PNG or WebP image.');
  const buf = Buffer.from(m[1], 'base64');
  if (buf.length === 0 || buf.length > MAX_PROOF_BYTES) throw new HttpError(413, 'IMAGE_TOO_LARGE', `Image must be under ${MAX_PROOF_BYTES / 1024 / 1024} MB.`);
  const kind = sniffImage(buf);
  if (!kind) throw new HttpError(400, 'INVALID_IMAGE', 'File content is not a supported image.'); // declared type is never trusted
  if ((await prisma.proofOfDelivery.count({ where: { deliveryId: d.id } })) >= 8) throw new HttpError(409, 'TOO_MANY_PROOFS', 'Proof limit reached for this delivery.');

  const key = newProofKey(d.id, kind.ext);
  await getStorage().put(key, buf, { contentType: kind.mime });
  const proof = await prisma.$transaction(async (tx) => {
    const p = await tx.proofOfDelivery.create({ data: { deliveryId: d.id, type: body.type, storageKey: key, mimeType: kind.mime, sizeBytes: buf.length, capturedByUserId: actor.id, latitude: body.lat, longitude: body.lng } });
    await recordAudit(tx, { actorId: actor.id, entityName: 'ProofOfDelivery', entityId: p.id, action: 'PROOF_UPLOADED', newValues: { deliveryId: d.id, type: body.type, sizeBytes: buf.length }, meta });
    return p;
  });
  return proof;
}

export async function listProofs(actor: Actor, idOrTracking: string) {
  const d = await findScoped(prisma, actor, idOrTracking);
  return prisma.proofOfDelivery.findMany({ where: { deliveryId: d.id }, orderBy: { createdAt: 'asc' } });
}

export async function readProofFile(actor: Actor, idOrTracking: string, proofId: string) {
  const d = await findScoped(prisma, actor, idOrTracking);
  const p = await prisma.proofOfDelivery.findFirst({ where: { id: proofId, deliveryId: d.id } });
  if (!p) throw notFound('Proof');
  try { return { buffer: await getStorage().get(p.storageKey), mime: p.mimeType }; }
  catch (e) {
    // the record exists but the object is gone (lost volume, deleted bucket object): a clear 404, never a 500 or a storage detail
    if (e instanceof StorageError && e.notFound) throw new HttpError(404, 'PROOF_FILE_MISSING', 'This proof file is no longer available.');
    throw e;
  }
}

// ---------------------------------------------------------------------------
// Ratings, receipts, tracking
// ---------------------------------------------------------------------------
export const ratingSchema = z.object({ rating: z.coerce.number().int().min(1).max(5), comment: z.string().trim().max(500).optional(), tags: z.array(z.string().trim().max(30)).max(6).optional() });

export async function rateDelivery(actor: Actor, idOrTracking: string, body: z.infer<typeof ratingSchema>, meta: Partial<AuditMeta>) {
  const d = await findScoped(prisma, actor, idOrTracking);
  if (!isOwnerOf(actor, d)) throw forbidden('Only the person or business that ordered can rate this delivery.');
  if (d.status !== 'DELIVERED') throw new HttpError(409, 'NOT_DELIVERED', 'You can rate a delivery once it has been delivered.');
  if (!d.riderId) throw new HttpError(409, 'NO_RIDER', 'This delivery has no rider to rate.');
  const rider = await prisma.rider.findUniqueOrThrow({ where: { id: d.riderId } });
  const reviewType = d.businessId ? 'BUSINESS_TO_RIDER' : 'CUSTOMER_TO_RIDER';
  try {
    return await prisma.$transaction(async (tx) => {
      const review = await tx.review.create({ data: { deliveryId: d.id, reviewerId: actor.id, revieweeId: rider.userId, reviewType, rating: body.rating, comment: body.comment, tags: body.tags ?? [] } });
      const agg = await tx.review.aggregate({ where: { revieweeId: rider.userId, isDeleted: false }, _avg: { rating: true } });
      await tx.rider.update({ where: { id: rider.id }, data: { rating: Math.round((agg._avg.rating ?? body.rating) * 100) / 100 } });
      await recordAudit(tx, { actorId: actor.id, entityName: 'Review', entityId: review.id, action: 'DELIVERY_RATED', newValues: { deliveryId: d.id, rating: body.rating }, meta });
      return review;
    });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new HttpError(409, 'ALREADY_RATED', 'You already rated this delivery.');
    throw e;
  }
}

export async function getRating(actor: Actor, idOrTracking: string) {
  const d = await findScoped(prisma, actor, idOrTracking);
  return prisma.review.findFirst({ where: { deliveryId: d.id, reviewerId: { not: undefined }, reviewType: d.businessId ? 'BUSINESS_TO_RIDER' : 'CUSTOMER_TO_RIDER' } });
}

export async function getReceipt(actor: Actor, idOrTracking: string) {
  const d = await prisma.delivery.findFirst({
    where: { AND: [{ OR: [{ id: idOrTracking }, { trackingNumber: idOrTracking }] }, deliveryScope(actor)] },
    include: { business: true, customer: true, payments: { where: { purpose: 'DELIVERY' }, orderBy: { createdAt: 'desc' } }, rider: { include: { user: true } } },
  });
  if (!d) throw notFound('Delivery');
  const paid = d.payments.find((p) => p.status === 'SUCCESS' || p.status === 'REFUNDED' || p.status === 'PARTIALLY_REFUNDED');
  const holdTx = d.paymentGateway === 'WALLET_NGN' ? await prisma.transaction.findFirst({ where: { deliveryId: d.id, type: 'ESCROW_HOLD' } }) : null;
  const num = (x: Prisma.Decimal) => x.toNumber();
  return {
    receiptNumber: `RCT-${d.trackingNumber}`, issuedAt: new Date().toISOString(), trackingNumber: d.trackingNumber,
    billedTo: d.business ? { type: 'BUSINESS', name: d.business.businessName } : { type: 'CUSTOMER', name: d.customer?.fullName },
    route: { pickup: d.pickupAddress, dropoff: d.dropoffAddress, distanceKm: d.distanceKm },
    status: d.status, deliveredAt: d.deliveredAt?.toISOString() ?? null,
    charges: {
      baseFareNgn: num(d.baseFareNgn), distanceFareNgn: num(d.distanceFareNgn), weightSurchargeNgn: num(d.weightSurchargeNgn),
      bridgeTollNgn: num(d.bridgeTollNgn), expressSurchargeNgn: num(d.expressSurchargeNgn), surgeMultiplier: d.surgeMultiplier, totalNgn: num(d.totalFareNgn),
    },
    payment: {
      method: d.paymentGateway, status: d.paymentStatus, reference: paid?.reference ?? holdTx?.reference ?? d.paymentReference ?? null,
      providerTransactionId: paid?.providerTransactionId ?? null, paidAt: (paid?.paidAt ?? holdTx?.createdAt)?.toISOString() ?? null,
      refundedNgn: paid ? num(paid.refundedNgn) : d.paymentStatus === 'REFUNDED_TO_MERCHANT' ? num(d.totalFareNgn) : 0,
    },
  };
}

export async function getTracking(actor: Actor, idOrTracking: string) {
  return trackingFor(await getDelivery(actor, idOrTracking));
}

const TRAIL_POINTS = 300;
/** The rider's recorded trail for this delivery (oldest first), for drawing the route travelled on a map. Only while live. */
async function trailFor(deliveryId: string) {
  const pts = await prisma.riderLocationHistory.findMany({ where: { deliveryId }, orderBy: { recordedAt: 'desc' }, take: TRAIL_POINTS, select: { latitude: true, longitude: true, recordedAt: true } });
  return pts.reverse().map((p) => ({ lat: p.latitude, lng: p.longitude, at: p.recordedAt.toISOString() }));
}

/** Tracking view shared by the paying customer and the verified receiver. Never includes payment or account data. */
async function trackingFor(d: Awaited<ReturnType<typeof getDelivery>>) {
  const live = LIVE_STATUSES.includes(d.status);
  const rider = d.rider && ['RIDER_ASSIGNED', ...LIVE_STATUSES].includes(d.status) ? d.rider : null;
  const showLoc = live && rider && rider.currentLatitude != null && rider.currentLongitude != null;
  const remainingKm = showLoc
    ? (await import('../../../services/pricingEngine')).calculateHaversineDistanceKm(rider!.currentLatitude!, rider!.currentLongitude!, d.dropoffLatitude, d.dropoffLongitude)
    : null;
  return {
    deliveryId: d.id, trackingNumber: d.trackingNumber, status: d.status, live,
    rider: rider ? { name: rider.user.fullName, phone: rider.user.phoneNumber, plate: rider.plateNumber, vehicle: rider.vehicleMakeModel, rating: rider.rating } : null,
    location: showLoc ? { lat: rider!.currentLatitude, lng: rider!.currentLongitude, heading: rider!.currentHeading, speedKmh: rider!.currentSpeedKmh, updatedAt: rider!.lastLocationAt?.toISOString() ?? null } : null,
    etaMinutes: remainingKm != null ? Math.max(2, Math.round((remainingKm / Math.max(15, rider!.currentSpeedKmh || 22)) * 60)) : d.estimatedMinutes,
    pickup: { lat: d.pickupLatitude, lng: d.pickupLongitude, address: d.pickupAddress },
    dropoff: { lat: d.dropoffLatitude, lng: d.dropoffLongitude, address: d.dropoffAddress },
    history: d.milestones.map((m) => ({ status: m.status, label: m.label, at: m.recordedAt.toISOString() })),
    path: live ? await trailFor(d.id) : [],
  };
}

// ---------------------------------------------------------------------------
// Incoming packages: deliveries other people (or businesses) are sending TO this customer.
// Matched on the receiver phone number, and only for an account that has PROVEN it owns that number (SMS code);
// otherwise anyone could register with someone else's number and watch their parcels or read their delivery code.
// ---------------------------------------------------------------------------
/** Nigerian national number (10 digits) from +234…, 234…, 0… or bare formats; '' when it is not a phone number. */
export function nationalPhone(raw: string | null | undefined): string {
  let digits = (raw ?? '').replace(/\D/g, '');
  if (digits.startsWith('234')) digits = digits.slice(3);
  else if (digits.startsWith('0')) digits = digits.slice(1);
  return digits.length >= 9 ? digits : '';
}

const HANDOVER_STATUSES = ['PICKED_UP', 'IN_TRANSIT', 'ARRIVED_AT_DESTINATION'];

async function incomingScope(actor: Actor, list = true): Promise<{ mine: string; ids: string[] }> {
  const u = await prisma.user.findUnique({ where: { id: actor.id }, select: { phoneNumber: true, isPhoneVerified: true } });
  if (!u?.isPhoneVerified) throw new HttpError(403, 'PHONE_NOT_VERIFIED', 'Verify your phone number to see packages addressed to you.');
  const mine = nationalPhone(u.phoneNumber);
  if (!mine) throw new HttpError(403, 'PHONE_NOT_VERIFIED', 'Verify your phone number to see packages addressed to you.');
  // Receiver numbers are stored as typed ("0809 990 0011", "+234-809…"), so the database compares DIGITS only; the exact
  // national-number check then happens in code. (A full scan of receiver phones: fine at current volume; add a stored
  // normalised column with an index if this becomes hot.)
  if (!list) return { mine, ids: [] };
  const rows = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "Delivery"
    WHERE regexp_replace("dropoffReceiverPhone", '[^0-9]', '', 'g') LIKE ${'%' + mine}
      AND "status" <> 'PAYMENT_PENDING'
      AND ("customerId" IS NULL OR "customerId" <> ${actor.id})
    ORDER BY "createdAt" DESC
    LIMIT 50`;
  return { mine, ids: rows.map((r) => r.id) };
}

function incomingView(d: Awaited<ReturnType<typeof getDelivery>>) {
  const from = d.business?.businessName ?? (d.pickupSenderName || d.customer?.fullName?.split(' ')[0] || 'Sender');
  return {
    id: d.id, trackingNumber: d.trackingNumber, status: d.status, createdAt: d.createdAt.toISOString(),
    from, pickupZone: d.pickupZoneName ?? null, dropoffAddress: d.dropoffAddress, receiverName: d.dropoffReceiverName,
    // the receiver is the person who hands this code to the rider, so they see it once the parcel is on its way
    deliveryOtp: HANDOVER_STATUSES.includes(d.status) ? deriveOtp(d.id, d.otpVersion) : null,
  };
}

export async function listIncoming(actor: Actor) {
  const { mine, ids } = await incomingScope(actor);
  if (!ids.length) return [];
  const rows = await prisma.delivery.findMany({ where: { id: { in: ids } }, include: deliveryInclude, orderBy: { createdAt: 'desc' } });
  return rows.filter((d) => nationalPhone(d.dropoffReceiverPhone) === mine).map(incomingView);
}

export async function getIncoming(actor: Actor, id: string) {
  const { mine } = await incomingScope(actor, false);
  const d = await prisma.delivery.findFirst({ where: { OR: [{ id }, { trackingNumber: id }] }, include: deliveryInclude });
  // same rules as the list, checked in code; 404 (never "exists but not yours") so other people's ids cannot be probed
  if (!d || d.status === 'PAYMENT_PENDING' || d.customerId === actor.id || nationalPhone(d.dropoffReceiverPhone) !== mine) throw notFound('Delivery');
  const t = await trackingFor(d);
  return { ...incomingView(d), tracking: { ...t, rider: t.rider ? { name: t.rider.name, plate: t.rider.plate, vehicle: t.rider.vehicle, phone: t.rider.phone } : null } };
}

// ---------------------------------------------------------------------------
// Maintenance (called by the worker timer and directly by tests)
// ---------------------------------------------------------------------------
/** Deliveries nobody paid for within the window are cancelled (a late payment is auto-refunded). */
export async function expireUnpaidDeliveries(maxAgeMs = (Number(process.env.UNPAID_DELIVERY_TTL_MINUTES) || 30) * 60_000, limit = 25): Promise<number> {
  const stale = await prisma.delivery.findMany({ where: { status: 'PAYMENT_PENDING', updatedAt: { lt: new Date(Date.now() - maxAgeMs) } }, take: limit });
  let n = 0;
  for (const s of stale) {
    const after: AfterCommit = [];
    try {
      await prisma.$transaction(async (tx) => {
        const d = await tx.delivery.findUniqueOrThrow({ where: { id: s.id } });
        if (d.status !== 'PAYMENT_PENDING') return;
        await applyTransition({ tx, after, kind: 'SYSTEM', actor: null, note: 'Payment not completed in time', audit: true }, d, 'CANCELLED', { cancellationReason: 'payment timeout' });
        n++;
      });
      runAfterCommit(after);
    } catch (e) { console.error('[delivery] expireUnpaid', e); }
  }
  return n;
}

/** Deliveries that found no rider for too long fail and are refunded. */
export async function failSearchTimeouts(maxAgeMs = (Number(process.env.SEARCH_TIMEOUT_MINUTES) || 30) * 60_000, limit = 25): Promise<number> {
  const stale = await prisma.delivery.findMany({ where: { status: 'SEARCHING_FOR_RIDER', searchStartedAt: { lt: new Date(Date.now() - maxAgeMs) } }, take: limit });
  let n = 0;
  for (const s of stale) {
    const after: AfterCommit = [];
    try {
      await prisma.$transaction(async (tx) => {
        const d = await tx.delivery.findUniqueOrThrow({ where: { id: s.id } });
        if (d.status !== 'SEARCHING_FOR_RIDER') return;
        const ctx: Ctx = { tx, after, kind: 'SYSTEM', actor: null, note: 'No rider available', audit: true };
        const failed = await applyTransition(ctx, d, 'FAILED', { failureReason: 'no rider available' });
        await settle(ctx, failed, 'FAILED');
        n++;
      }, { timeout: 20_000 });
      runAfterCommit(after);
    } catch (e) { console.error('[delivery] failSearchTimeouts', e); }
  }
  return n;
}

export type { TransitionActor };
