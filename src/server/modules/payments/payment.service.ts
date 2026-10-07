// Payment service: provider-agnostic payment lifecycle, refunds and webhook processing.
//
// Invariants
//  * Money is only "received" after the provider confirms it (verify API call or signature-verified webhook),
//    and only when reference, amount and currency match what we asked for.
//  * Settlement is a compare-and-set on Payment.status inside one DB transaction together with its effect
//    (wallet credit, or marking the delivery paid and dispatching it), so a payment can never be applied twice,
//    no matter how many webhooks / verify calls / retries race.
//  * Every state change writes an AuditLog row in the same transaction.
//  * Provider network calls never happen inside a database transaction.
import { Payment, Prisma, PaymentPurpose } from '@prisma/client';
import crypto from 'crypto';
import { prisma, Tx } from '../../db/prisma';
import { recordAudit } from '../../audit/auditService';
import { AuditMeta, HttpError } from '../../http/errors';
import { AfterCommit, runAfterCommit } from '../../domain/events';
import { publicAppUrl } from '../../config/env';
import { NormalizedWebhookEvent, PaymentProvider, ProviderError, VerifyResult, getProvider } from './provider';
import './paystack.provider';
import './flutterwave.provider';

const D = (n: Prisma.Decimal.Value) => new Prisma.Decimal(n);
const toKobo = (d: Prisma.Decimal) => d.mul(100).toDecimalPlaces(0).toNumber();

// ---------------------------------------------------------------------------------------------
// Purpose handlers: what a successful payment DOES. Registered by the wallet and delivery modules.
// ---------------------------------------------------------------------------------------------
export interface PurposeContext { tx: Tx; payment: Payment; after: AfterCommit; meta?: Partial<AuditMeta> }
export interface PurposeHandler {
  /** Return a reason to auto-refund the payment (e.g. the delivery was cancelled while the customer was paying). */
  onSuccess(ctx: PurposeContext): Promise<{ refundReason?: string } | void>;
}
const handlers = new Map<PaymentPurpose, PurposeHandler>();
export const registerPurposeHandler = (purpose: PaymentPurpose, h: PurposeHandler) => { handlers.set(purpose, h); };

// ---------------------------------------------------------------------------------------------
// Provider access
// ---------------------------------------------------------------------------------------------
export function resolveProvider(name = 'PAYSTACK'): PaymentProvider {
  const p = getProvider(name);
  if (!p) throw new HttpError(501, 'PROVIDER_NOT_AVAILABLE', `Payment provider ${name} is not available.`);
  if (!p.isConfigured()) throw new HttpError(503, 'PAYMENTS_NOT_CONFIGURED', 'This payment method is not available right now.');
  return p;
}

const newReference = (purpose: PaymentPurpose) =>
  `SS-${purpose === 'DELIVERY' ? 'DLV' : 'TOP'}-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;

// ---------------------------------------------------------------------------------------------
// Initiate
// ---------------------------------------------------------------------------------------------
export interface InitiateInput {
  userId: string;
  businessId?: string | null;
  purpose: PaymentPurpose;
  amountNgn: number;
  deliveryId?: string;
  walletId?: string;
  provider?: string;
  meta?: Partial<AuditMeta>;
}

export async function initiatePayment(i: InitiateInput): Promise<Payment> {
  const provider = resolveProvider(i.provider ?? 'PAYSTACK');
  const user = await prisma.user.findUniqueOrThrow({ where: { id: i.userId } });
  const amount = D(i.amountNgn).toDecimalPlaces(2);
  if (amount.lte(0)) throw new HttpError(400, 'INVALID_AMOUNT', 'Amount must be positive.');
  const reference = newReference(i.purpose);

  const payment = await prisma.$transaction(async (tx) => {
    const p = await tx.payment.create({
      data: {
        reference, provider: provider.name, purpose: i.purpose, amountNgn: amount, userId: i.userId,
        businessId: i.businessId ?? null, deliveryId: i.deliveryId ?? null, walletId: i.walletId ?? null,
      },
    });
    await recordAudit(tx, { actorId: i.userId, entityName: 'Payment', entityId: p.id, action: 'PAYMENT_INITIATED', newValues: { reference, purpose: i.purpose, amountNgn: amount.toString(), deliveryId: i.deliveryId }, meta: i.meta });
    return p;
  });

  try {
    const r = await provider.initialize({
      reference, amountKobo: toKobo(amount), currency: 'NGN', email: user.email,
      callbackUrl: `${publicAppUrl()}/payment/callback`,
      metadata: { purpose: i.purpose, deliveryId: i.deliveryId, paymentId: payment.id },
    });
    return await prisma.payment.update({ where: { id: payment.id }, data: { status: 'PENDING', authorizationUrl: r.authorizationUrl, accessCode: r.accessCode } });
  } catch (e) {
    await prisma.$transaction(async (tx) => {
      await tx.payment.update({ where: { id: payment.id }, data: { status: 'FAILED', failureReason: `initialize failed: ${(e as Error).message}` } });
      await recordAudit(tx, { actorId: i.userId, entityName: 'Payment', entityId: payment.id, action: 'PAYMENT_INIT_FAILED', metadata: { error: (e as Error).message } });
    });
    throw new HttpError(502, 'GATEWAY_ERROR', 'Could not start the payment. Please try again.');
  }
}

// ---------------------------------------------------------------------------------------------
// Settlement
// ---------------------------------------------------------------------------------------------
export type SettleOutcome = 'SETTLED' | 'ALREADY_SETTLED' | 'MISMATCH' | 'FAILED_RECORDED' | 'STILL_PENDING' | 'UNKNOWN_REFERENCE';

interface ProviderFacts {
  status: VerifyResult['status'];
  amountKobo?: number;
  currency?: string;
  providerTransactionId?: string;
  channel?: string;
  paidAt?: Date;
  failureReason?: string;
  raw: unknown;
}

async function settleSuccess(paymentId: string, f: ProviderFacts, source: 'webhook' | 'verify', meta?: Partial<AuditMeta>): Promise<SettleOutcome> {
  const after: AfterCommit = [];
  let refundReason: string | undefined;
  let settledPayment: Payment | undefined;

  const outcome = await prisma.$transaction(async (tx) => {
    const claimed = await tx.payment.updateMany({
      where: { id: paymentId, status: { in: ['INITIALIZED', 'PENDING', 'FAILED', 'ABANDONED'] } },
      data: {
        status: 'SUCCESS', paidAt: f.paidAt ?? new Date(), verifiedAt: new Date(), providerTransactionId: f.providerTransactionId,
        channel: f.channel, failureReason: null, rawResponse: f.raw as Prisma.InputJsonValue,
      },
    });
    if (claimed.count !== 1) return 'ALREADY_SETTLED' as const;
    const payment = await tx.payment.findUniqueOrThrow({ where: { id: paymentId } });
    settledPayment = payment;
    await recordAudit(tx, { actorId: payment.userId, entityName: 'Payment', entityId: payment.id, action: 'PAYMENT_SUCCESS', newValues: { reference: payment.reference, amountNgn: payment.amountNgn.toString(), source, providerTransactionId: f.providerTransactionId }, meta });
    const handler = handlers.get(payment.purpose);
    if (!handler) throw new Error(`No handler registered for payment purpose ${payment.purpose}`);
    const result = await handler.onSuccess({ tx, payment, after, meta });
    if (result && result.refundReason) {
      refundReason = result.refundReason;
      await requestRefund(tx, payment, payment.amountNgn, result.refundReason, `RFD-LATE-${payment.id}`, null, meta);
    }
    return 'SETTLED' as const;
  }, { timeout: 20_000, maxWait: 10_000 });

  runAfterCommit(after);
  if (outcome === 'SETTLED' && refundReason) void processDueRefunds().catch(() => {});
  void settledPayment;
  return outcome;
}

async function markFailed(paymentId: string, status: 'FAILED' | 'ABANDONED', reason: string | undefined, source: string): Promise<SettleOutcome> {
  const r = await prisma.$transaction(async (tx) => {
    const c = await tx.payment.updateMany({ where: { id: paymentId, status: { in: ['INITIALIZED', 'PENDING'] } }, data: { status, failureReason: reason ?? status, verifiedAt: new Date() } });
    if (c.count === 1) await recordAudit(tx, { entityName: 'Payment', entityId: paymentId, action: status === 'FAILED' ? 'PAYMENT_FAILED' : 'PAYMENT_ABANDONED', newValues: { reason, source } });
    return c.count;
  });
  return r === 1 ? 'FAILED_RECORDED' : 'ALREADY_SETTLED';
}

/** Applies facts reported by the provider (verify API or webhook) to a local payment. */
async function applyProviderFacts(payment: Payment, f: ProviderFacts, source: 'webhook' | 'verify', meta?: Partial<AuditMeta>): Promise<SettleOutcome> {
  if (f.status === 'SUCCESS') {
    const expected = toKobo(payment.amountNgn);
    if (f.amountKobo !== expected || (f.currency ?? 'NGN') !== payment.currency) {
      await prisma.$transaction(async (tx) => {
        await tx.payment.updateMany({ where: { id: payment.id, status: { in: ['INITIALIZED', 'PENDING'] } }, data: { status: 'FAILED', failureReason: 'AMOUNT_OR_CURRENCY_MISMATCH' } });
        await recordAudit(tx, { entityName: 'Payment', entityId: payment.id, action: 'PAYMENT_AMOUNT_MISMATCH', metadata: { expectedKobo: expected, gotKobo: f.amountKobo, currency: f.currency, source } });
      });
      return 'MISMATCH';
    }
    return settleSuccess(payment.id, f, source, meta);
  }
  // A verify call before the customer has finished checkout reports "abandoned"; that is not a failure yet.
  if (f.status === 'ABANDONED' && source === 'verify') return 'STILL_PENDING';
  if (f.status === 'FAILED' || f.status === 'ABANDONED') return markFailed(payment.id, f.status, f.failureReason, source);
  return 'STILL_PENDING';
}

/**
 * Server-side verification: asks the provider for the truth. This is what the browser's
 * "I've paid" callback triggers; the browser's own claim is ignored entirely.
 */
export async function verifyPayment(reference: string, meta?: Partial<AuditMeta>): Promise<{ payment: Payment; outcome: SettleOutcome }> {
  const payment = await prisma.payment.findUnique({ where: { reference } });
  if (!payment) throw new HttpError(404, 'NOT_FOUND', 'Payment not found.');
  if (payment.status === 'SUCCESS' || payment.status === 'REFUNDED' || payment.status === 'PARTIALLY_REFUNDED') {
    return { payment, outcome: 'ALREADY_SETTLED' };
  }
  const provider = resolveProvider(payment.provider);
  let v: VerifyResult;
  try {
    v = await provider.verify(reference);
  } catch (e) {
    if (e instanceof ProviderError && e.statusCode === 404) return { payment, outcome: 'STILL_PENDING' }; // customer never reached the checkout
    throw new HttpError(502, 'GATEWAY_ERROR', 'Could not confirm the payment with the provider. Please retry shortly.');
  }
  if (v.reference && v.reference !== reference) throw new HttpError(502, 'GATEWAY_MISMATCH', 'Provider returned a different reference.');
  const outcome = await applyProviderFacts(payment, v, 'verify', meta);
  return { payment: await prisma.payment.findUniqueOrThrow({ where: { reference } }), outcome };
}

// ---------------------------------------------------------------------------------------------
// Webhooks
// ---------------------------------------------------------------------------------------------
export interface WebhookResult { httpStatus: number; body: Record<string, unknown> }

export async function handleProviderWebhook(providerName: string, rawBody: Buffer | undefined, headers: Record<string, string | string[] | undefined>, parsedBody: any): Promise<WebhookResult> {
  const provider = getProvider(providerName);
  if (!provider) return { httpStatus: 404, body: { success: false, error: 'UNKNOWN_PROVIDER' } };
  if (!provider.webhookConfigured()) return { httpStatus: 503, body: { success: false, error: 'WEBHOOK_NOT_CONFIGURED' } };
  if (!rawBody || !provider.verifyWebhookSignature(rawBody, headers)) return { httpStatus: 401, body: { success: false, error: 'INVALID_SIGNATURE' } };

  const ev: NormalizedWebhookEvent = provider.parseWebhook(parsedBody);
  if (ev.type === 'ignored') return { httpStatus: 200, body: { received: true, ignored: true } };

  try {
    await prisma.paymentWebhookEvent.create({ data: { provider: provider.name, eventKey: ev.eventKey, payload: parsedBody as Prisma.InputJsonValue } });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') return { httpStatus: 200, body: { received: true, duplicate: true } };
    throw e;
  }

  let outcome: string;
  if (ev.type === 'payment.succeeded' || ev.type === 'payment.failed') {
    const payment = ev.reference ? await prisma.payment.findUnique({ where: { reference: ev.reference } }) : null;
    if (!payment || payment.provider !== provider.name) outcome = 'UNKNOWN_REFERENCE';
    else outcome = await applyProviderFacts(payment, {
      status: ev.type === 'payment.succeeded' ? 'SUCCESS' : 'FAILED', amountKobo: ev.amountKobo, currency: ev.currency,
      providerTransactionId: ev.providerTransactionId, channel: ev.channel, paidAt: ev.paidAt, failureReason: ev.failureReason, raw: ev.raw,
    }, 'webhook');
  } else {
    outcome = await handleRefundEvent(ev);
  }
  await prisma.paymentWebhookEvent.updateMany({ where: { provider: provider.name, eventKey: ev.eventKey }, data: { processedAt: new Date() } });
  return { httpStatus: 200, body: { received: true, outcome } };
}

async function handleRefundEvent(ev: NormalizedWebhookEvent): Promise<string> {
  const payment = ev.reference ? await prisma.payment.findUnique({ where: { reference: ev.reference } }) : null;
  if (!payment) return 'UNKNOWN_REFERENCE';
  const refund = await prisma.refund.findFirst({
    where: { paymentId: payment.id, status: 'PENDING', ...(ev.providerRefundId ? { OR: [{ providerRefundId: ev.providerRefundId }, { providerRefundId: null }] } : {}) },
    orderBy: { createdAt: 'asc' },
  });
  if (!refund) return 'NO_PENDING_REFUND';
  if (ev.type === 'refund.processed') return (await finalizeRefund(refund.id, ev.providerRefundId, ev.raw)) ? 'REFUNDED' : 'ALREADY_SETTLED';
  await failRefund(refund.id, ev.failureReason ?? 'refund failed', ev.raw);
  return 'REFUND_FAILED';
}

// ---------------------------------------------------------------------------------------------
// Refunds
// ---------------------------------------------------------------------------------------------
/**
 * Records the intent to refund (inside the caller's transaction, so e.g. "cancel delivery" and "request refund"
 * commit together). The actual provider call happens afterwards in processDueRefunds().
 * The reference is deterministic per cause, so asking twice returns the same refund.
 */
export async function requestRefund(tx: Tx, payment: Payment, amountNgn: Prisma.Decimal.Value, reason: string, refundReference: string, initiatedByUserId?: string | null, meta?: Partial<AuditMeta>) {
  const existing = await tx.refund.findUnique({ where: { reference: refundReference } });
  if (existing) return existing;
  const amount = D(amountNgn).toDecimalPlaces(2);
  const pending = await tx.refund.aggregate({ where: { paymentId: payment.id, status: { in: ['PENDING', 'SUCCESS'] } }, _sum: { amountNgn: true } });
  const committed = pending._sum.amountNgn ?? D(0);
  if (payment.status !== 'SUCCESS' && payment.status !== 'PARTIALLY_REFUNDED') throw new HttpError(409, 'PAYMENT_NOT_REFUNDABLE', 'Only a successful payment can be refunded.');
  if (amount.lte(0) || committed.plus(amount).gt(payment.amountNgn)) throw new HttpError(409, 'REFUND_EXCEEDS_PAYMENT', 'Refund amount exceeds the refundable balance.');
  const r = await tx.refund.create({ data: { nextAttemptAt: new Date(), reference: refundReference, paymentId: payment.id, amountNgn: amount, reason, initiatedByUserId: initiatedByUserId ?? null } });
  await recordAudit(tx, { actorId: initiatedByUserId, entityName: 'Refund', entityId: r.id, action: 'REFUND_REQUESTED', newValues: { paymentId: payment.id, amountNgn: amount.toString(), reason, reference: refundReference }, meta });
  return r;
}

async function finalizeRefund(refundId: string, providerRefundId: string | undefined, raw: unknown): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const c = await tx.refund.updateMany({ where: { id: refundId, status: 'PENDING' }, data: { status: 'SUCCESS', processedAt: new Date(), providerRefundId: providerRefundId ?? undefined, rawResponse: raw as Prisma.InputJsonValue } });
    if (c.count !== 1) return false;
    const refund = await tx.refund.findUniqueOrThrow({ where: { id: refundId } });
    const payment = await tx.payment.findUniqueOrThrow({ where: { id: refund.paymentId } });
    const refunded = payment.refundedNgn.plus(refund.amountNgn);
    await tx.payment.update({ where: { id: payment.id }, data: { refundedNgn: refunded, status: refunded.gte(payment.amountNgn) ? 'REFUNDED' : 'PARTIALLY_REFUNDED' } });
    if (payment.deliveryId && refunded.gte(payment.amountNgn)) {
      await tx.delivery.updateMany({ where: { id: payment.deliveryId, paymentStatus: { in: ['REFUND_PENDING', 'HELD_IN_ESCROW'] } }, data: { paymentStatus: 'REFUNDED_TO_MERCHANT' } });
    }
    await recordAudit(tx, { actorId: refund.initiatedByUserId, entityName: 'Refund', entityId: refund.id, action: 'REFUND_SUCCESS', newValues: { paymentId: payment.id, amountNgn: refund.amountNgn.toString(), providerRefundId } });
    return true;
  });
}

async function failRefund(refundId: string, reason: string, raw: unknown) {
  await prisma.$transaction(async (tx) => {
    const c = await tx.refund.updateMany({ where: { id: refundId, status: 'PENDING' }, data: { status: 'FAILED', lastError: reason, rawResponse: raw as Prisma.InputJsonValue } });
    if (c.count === 1) await recordAudit(tx, { entityName: 'Refund', entityId: refundId, action: 'REFUND_FAILED', metadata: { reason } });
  });
}

const backoffMs = (attempts: number) => Math.min(30_000 * 2 ** attempts, 3_600_000);
const MAX_REFUND_ATTEMPTS = 6;

/** Sends due refund requests to the provider. Safe to call from a timer, from tests, or from several instances. */
export async function processDueRefunds(limit = 10): Promise<number> {
  const dueBy = () => new Date(Date.now() + 1000); // grace: rows stamped moments ago must not be skipped by clock rounding
  const due = await prisma.refund.findMany({ where: { status: 'PENDING', providerRefundId: null, nextAttemptAt: { lte: dueBy() } }, orderBy: { createdAt: 'asc' }, take: limit, include: { payment: true } });
  let processed = 0;
  for (const r of due) {
    // claim: push nextAttemptAt out (lease) so a concurrent worker skips it
    const claim = await prisma.refund.updateMany({ where: { id: r.id, status: 'PENDING', providerRefundId: null, nextAttemptAt: { lte: dueBy() } }, data: { attempts: { increment: 1 }, nextAttemptAt: new Date(Date.now() + 60_000) } });
    if (claim.count !== 1) continue;
    const provider = getProvider(r.payment.provider);
    if (!provider || !provider.isConfigured()) { await prisma.refund.update({ where: { id: r.id }, data: { lastError: 'provider not configured', nextAttemptAt: new Date(Date.now() + backoffMs(r.attempts + 1)) } }); continue; }
    try {
      const res = await provider.refund({ paymentReference: r.payment.reference, refundReference: r.reference, amountKobo: toKobo(r.amountNgn), reason: r.reason });
      if (res.status === 'SUCCESS') await finalizeRefund(r.id, res.providerRefundId, res.raw);
      else if (res.status === 'PENDING') await prisma.refund.update({ where: { id: r.id }, data: { providerRefundId: res.providerRefundId ?? `pending-${r.id}`, rawResponse: res.raw as Prisma.InputJsonValue } });
      else await failRefund(r.id, res.failureReason ?? 'provider rejected refund', res.raw);
      processed++;
    } catch (e) {
      const retryable = !(e instanceof ProviderError) || e.retryable;
      if (!retryable || r.attempts + 1 >= MAX_REFUND_ATTEMPTS) await failRefund(r.id, (e as Error).message, null);
      else await prisma.refund.update({ where: { id: r.id }, data: { lastError: (e as Error).message, nextAttemptAt: new Date(Date.now() + backoffMs(r.attempts + 1)) } });
    }
  }
  return processed;
}

/** Admin-initiated refund of a successful payment (delivery payments). */
export async function adminRefund(reference: string, amountNgn: number | undefined, reason: string, actorId: string, meta: Partial<AuditMeta>) {
  const payment = await prisma.payment.findUnique({ where: { reference } });
  if (!payment) throw new HttpError(404, 'NOT_FOUND', 'Payment not found.');
  if (payment.purpose !== 'DELIVERY') throw new HttpError(409, 'PAYMENT_NOT_REFUNDABLE', 'Only delivery payments can be refunded from here.');
  const amount = amountNgn ?? payment.amountNgn.minus(payment.refundedNgn).toNumber();
  const refund = await prisma.$transaction(async (tx) => {
    const n = await tx.refund.count({ where: { paymentId: payment.id } });
    const r = await requestRefund(tx, payment, amount, reason, `RFD-ADM-${payment.id}-${n + 1}`, actorId, meta);
    if (payment.deliveryId) await tx.delivery.updateMany({ where: { id: payment.deliveryId, paymentStatus: 'HELD_IN_ESCROW' }, data: { paymentStatus: 'REFUND_PENDING' } });
    return r;
  });
  await processDueRefunds().catch(() => {});
  return prisma.refund.findUniqueOrThrow({ where: { id: refund.id } });
}

// ---------------------------------------------------------------------------------------------
// Read models
// ---------------------------------------------------------------------------------------------
export function serializePayment(p: Payment & { refunds?: Array<{ reference: string; status: string; amountNgn: Prisma.Decimal; reason: string; createdAt: Date; processedAt: Date | null }> }) {
  const open = p.status === 'INITIALIZED' || p.status === 'PENDING';
  return {
    reference: p.reference, provider: p.provider, purpose: p.purpose, status: p.status,
    amountNgn: p.amountNgn.toNumber(), currency: p.currency, deliveryId: p.deliveryId, channel: p.channel,
    authorizationUrl: open ? p.authorizationUrl : null, failureReason: p.failureReason,
    refundedNgn: p.refundedNgn.toNumber(), createdAt: p.createdAt.toISOString(), paidAt: p.paidAt?.toISOString() ?? null,
    refunds: p.refunds?.map((r) => ({ reference: r.reference, status: r.status, amountNgn: r.amountNgn.toNumber(), reason: r.reason, createdAt: r.createdAt.toISOString(), processedAt: r.processedAt?.toISOString() ?? null })),
  };
}
