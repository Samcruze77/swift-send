// Wallet ledger. The only code that changes a balance. Every movement:
//   - is an atomic, guarded UPDATE (a debit cannot overdraw even under concurrency),
//   - writes an immutable Transaction row with a unique reference (a retry cannot double-apply),
//   - writes an AuditLog row in the same database transaction.
// Callers must run these inside prisma.$transaction so the ledger and the business change commit together.
import { Payment, Prisma, PaymentGateway, TransactionType } from '@prisma/client';
import crypto from 'crypto';
import { prisma, Tx } from '../../db/prisma';
import { recordAudit } from '../../audit/auditService';
import { HttpError, AuditMeta } from '../../http/errors';
import type { Actor } from '../deliveries/access';
import { initiatePayment, registerPurposeHandler } from '../payments/payment.service';

const D = (n: Prisma.Decimal.Value) => new Prisma.Decimal(n);

export type WalletOwner = { userId: string } | { businessId: string };

export function walletOwnerFor(actor: Actor): WalletOwner {
  if ((actor.role === 'BUSINESS_OWNER' || actor.role === 'BUSINESS_STAFF')) {
    if (!actor.businessId) throw new HttpError(403, 'NO_BUSINESS', 'This account is not linked to a business.');
    return { businessId: actor.businessId };
  }
  return { userId: actor.id };
}

export async function getOrCreateWallet(db: Tx, owner: WalletOwner) {
  const existing = await db.wallet.findFirst({ where: owner, });
  if (existing) return existing;
  try {
    return await db.wallet.create({ data: owner });
  } catch {
    return db.wallet.findFirstOrThrow({ where: owner }); // lost a creation race
  }
}

export const newReference = (prefix: string) => `${prefix}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;

interface Entry {
  walletId: string;
  type: TransactionType;
  amount: Prisma.Decimal; // signed: negative = money leaves the spendable balance
  balanceAfter: Prisma.Decimal;
  reference: string;
  narration: string;
  gateway?: PaymentGateway;
  deliveryId?: string | null;
  actorId?: string | null;
  meta?: Partial<AuditMeta>;
  idempotencyKey?: string | null;
  status?: 'SUCCESS' | 'PENDING';
  externalReference?: string | null;
  gatewayResponse?: Prisma.InputJsonValue;
}

async function writeEntry(db: Tx, e: Entry) {
  const tx = await db.transaction.create({
    data: {
      walletId: e.walletId,
      deliveryId: e.deliveryId ?? null,
      amountNgn: e.amount,
      netAmountNgn: e.amount,
      balanceBeforeNgn: e.balanceAfter.minus(e.amount),
      balanceAfterNgn: e.balanceAfter,
      type: e.type,
      status: e.status ?? 'SUCCESS',
      gateway: e.gateway ?? 'WALLET_NGN',
      reference: e.reference,
      externalReference: e.externalReference ?? null,
      idempotencyKey: e.idempotencyKey ?? null,
      narration: e.narration,
      gatewayResponse: e.gatewayResponse,
      initiatedByUserId: e.actorId ?? null,
      ipAddress: e.meta?.ipAddress ?? null,
      settledAt: e.status === 'PENDING' ? null : new Date(),
    },
  });
  await recordAudit(db, {
    actorId: e.actorId,
    entityName: 'Transaction',
    entityId: tx.id,
    action: e.type,
    newValues: { walletId: e.walletId, amountNgn: e.amount.toString(), reference: e.reference, deliveryId: e.deliveryId },
    meta: e.meta,
  });
  return tx;
}

/** Move funds from spendable balance into escrow for a delivery. Fails with 402 if funds are insufficient. */
export async function holdEscrow(db: Tx, walletId: string, amountNgn: number, ctx: { deliveryId: string; trackingNumber: string; gateway: PaymentGateway; actorId: string; meta?: Partial<AuditMeta> }) {
  const amount = D(amountNgn);
  const res = await db.wallet.updateMany({
    where: { id: walletId, status: 'ACTIVE', balanceNgn: { gte: amount } },
    data: { balanceNgn: { decrement: amount }, escrowLockedNgn: { increment: amount }, ledgerVersion: { increment: 1 } },
  });
  if (res.count !== 1) throw new HttpError(402, 'INSUFFICIENT_FUNDS', 'Wallet balance is too low (or the wallet is not active). Please top up and try again.');
  const w = await db.wallet.findUniqueOrThrow({ where: { id: walletId } });
  return writeEntry(db, {
    walletId,
    type: 'ESCROW_HOLD',
    amount: amount.negated(),
    balanceAfter: w.balanceNgn,
    reference: `HOLD-${ctx.deliveryId}`,
    narration: `Escrow hold for order ${ctx.trackingNumber}`,
    gateway: ctx.gateway,
    deliveryId: ctx.deliveryId,
    actorId: ctx.actorId,
    meta: ctx.meta,
  });
}

/** Escrow back to the payer's spendable balance (cancelled / failed / returned). */
export async function refundEscrow(db: Tx, walletId: string, amountNgn: number, ctx: { deliveryId: string; trackingNumber: string; actorId?: string | null; meta?: Partial<AuditMeta>; reason: string }) {
  const amount = D(amountNgn);
  const res = await db.wallet.updateMany({
    where: { id: walletId, escrowLockedNgn: { gte: amount } },
    data: { escrowLockedNgn: { decrement: amount }, balanceNgn: { increment: amount }, ledgerVersion: { increment: 1 } },
  });
  if (res.count !== 1) throw new HttpError(409, 'ESCROW_INCONSISTENT', 'Escrow balance does not cover this refund.');
  const w = await db.wallet.findUniqueOrThrow({ where: { id: walletId } });
  return writeEntry(db, {
    walletId,
    type: 'REFUND',
    amount,
    balanceAfter: w.balanceNgn,
    reference: `RFD-${ctx.deliveryId}`,
    narration: `Escrow refund for order ${ctx.trackingNumber} (${ctx.reason})`,
    deliveryId: ctx.deliveryId,
    actorId: ctx.actorId,
    meta: ctx.meta,
  });
}

/** Escrow released: payer's lock is consumed and the rider's wallet is credited with their share. */
export async function releaseEscrowToRider(db: Tx, args: { payerWalletId: string; riderUserId: string; totalNgn: number; riderPayoutNgn: number; platformFeeNgn: number; deliveryId: string; trackingNumber: string; actorId?: string | null; meta?: Partial<AuditMeta> }) {
  const total = D(args.totalNgn);
  const payout = D(args.riderPayoutNgn);
  const res = await db.wallet.updateMany({
    where: { id: args.payerWalletId, escrowLockedNgn: { gte: total } },
    data: { escrowLockedNgn: { decrement: total }, lifetimeSpentNgn: { increment: total }, ledgerVersion: { increment: 1 } },
  });
  if (res.count !== 1) throw new HttpError(409, 'ESCROW_INCONSISTENT', 'Escrow balance does not cover this release.');
  const payer = await db.wallet.findUniqueOrThrow({ where: { id: args.payerWalletId } });
  await writeEntry(db, {
    walletId: args.payerWalletId,
    type: 'ESCROW_RELEASE',
    amount: total,
    balanceAfter: payer.balanceNgn, // spendable balance unchanged; escrow consumed
    reference: `REL-${args.deliveryId}`,
    narration: `Escrow released for delivered order ${args.trackingNumber}`,
    deliveryId: args.deliveryId,
    actorId: args.actorId,
    meta: args.meta,
    gatewayResponse: { riderPayoutNgn: args.riderPayoutNgn, platformFeeNgn: args.platformFeeNgn },
  });

  await creditRiderPayout(db, { riderUserId: args.riderUserId, payoutNgn: args.riderPayoutNgn, deliveryId: args.deliveryId, trackingNumber: args.trackingNumber, actorId: args.actorId, meta: args.meta });
}

/** Credits the rider's earnings wallet for a completed delivery (unique reference per delivery: cannot be paid twice). */
export async function creditRiderPayout(db: Tx, args: { riderUserId: string; payoutNgn: number; deliveryId: string; trackingNumber: string; actorId?: string | null; meta?: Partial<AuditMeta> }) {
  const payout = D(args.payoutNgn);
  const riderWallet = await getOrCreateWallet(db, { userId: args.riderUserId });
  await db.wallet.update({
    where: { id: riderWallet.id },
    data: { balanceNgn: { increment: payout }, lifetimeEarnedNgn: { increment: payout }, ledgerVersion: { increment: 1 } },
  });
  const after = await db.wallet.findUniqueOrThrow({ where: { id: riderWallet.id } });
  await writeEntry(db, {
    walletId: riderWallet.id, type: 'RIDER_PAYOUT', amount: payout, balanceAfter: after.balanceNgn, reference: `PAY-${args.deliveryId}`,
    narration: `Earnings for delivered order ${args.trackingNumber}`, deliveryId: args.deliveryId, actorId: args.actorId, meta: args.meta,
  });
}

/** Credits a wallet for a SUCCESSFUL top-up payment (called from the payment settlement transaction). */
async function creditTopup(tx: Tx, payment: Payment, meta?: Partial<AuditMeta>) {
  if (!payment.walletId) throw new Error('Top-up payment has no wallet');
  await tx.wallet.update({ where: { id: payment.walletId }, data: { balanceNgn: { increment: payment.amountNgn }, ledgerVersion: { increment: 1 } } });
  const w = await tx.wallet.findUniqueOrThrow({ where: { id: payment.walletId } });
  await writeEntry(tx, {
    walletId: w.id, type: 'WALLET_TOPUP', amount: payment.amountNgn, balanceAfter: w.balanceNgn, reference: payment.reference,
    narration: `Wallet top-up via ${payment.provider}`, gateway: payment.provider === 'FLUTTERWAVE' ? 'FLUTTERWAVE' : 'PAYSTACK',
    actorId: payment.userId, externalReference: payment.providerTransactionId, meta,
  });
}

registerPurposeHandler('WALLET_TOPUP', { onSuccess: async ({ tx, payment, meta }) => { await creditTopup(tx, payment, meta); } });

const MIN_TOPUP_NGN = 100;
const MAX_TOPUP_NGN = 5_000_000;

/**
 * Starts a top-up through the payment provider. Nothing is credited here: the wallet only changes when the
 * provider confirms the payment (verify call or signed webhook), see payment.service.
 */
export async function initiateTopup(actor: Actor, input: { amountNgn: number; gateway: 'PAYSTACK' | 'FLUTTERWAVE' }, meta: Partial<AuditMeta>) {
  if (!Number.isFinite(input.amountNgn) || input.amountNgn < MIN_TOPUP_NGN || input.amountNgn > MAX_TOPUP_NGN) {
    throw new HttpError(400, 'INVALID_AMOUNT', `Top-up must be between ₦${MIN_TOPUP_NGN} and ₦${MAX_TOPUP_NGN.toLocaleString()}.`);
  }
  const owner = walletOwnerFor(actor);
  const wallet = await getOrCreateWallet(prisma, owner);
  if (wallet.status !== 'ACTIVE') throw new HttpError(403, 'WALLET_NOT_ACTIVE', 'Wallet is not active.');
  return initiatePayment({
    userId: actor.id, businessId: 'businessId' in owner ? owner.businessId : null, purpose: 'WALLET_TOPUP',
    amountNgn: input.amountNgn, walletId: wallet.id, provider: input.gateway, meta,
  });
}

export async function getWalletView(actor: Actor) {
  const owner = walletOwnerFor(actor);
  const wallet = await getOrCreateWallet(prisma, owner);
  const txs = await prisma.transaction.findMany({
    where: { walletId: wallet.id },
    orderBy: { createdAt: 'desc' },
    take: 50,
  });
  return serializeWallet(wallet, txs);
}

const UI_TYPE: Record<string, string> = {
  WALLET_TOPUP: 'TOPUP',
  ESCROW_HOLD: 'DELIVERY_HOLD',
  ESCROW_RELEASE: 'ESCROW_RELEASE',
  PLATFORM_COMMISSION: 'COMMISSION_DEDUCTION',
  RIDER_PAYOUT: 'PAYOUT',
};

export function serializeWallet(
  wallet: { id: string; balanceNgn: Prisma.Decimal; escrowLockedNgn: Prisma.Decimal; currency: string; status: string },
  txs: Array<{ id: string; amountNgn: Prisma.Decimal; type: string; gateway: string; reference: string; status: string; narration: string; createdAt: Date }>,
) {
  return {
    id: wallet.id,
    balanceNgn: wallet.balanceNgn.toNumber(),
    escrowLockedNgn: wallet.escrowLockedNgn.toNumber(),
    currency: 'NGN' as const,
    status: wallet.status,
    transactions: txs.map((t) => ({
      id: t.id,
      amountNgn: t.amountNgn.toNumber(),
      type: UI_TYPE[t.type] ?? t.type,
      gateway: t.gateway,
      reference: t.reference,
      status: t.status === 'SUCCESS' || t.status === 'PENDING' ? t.status : 'FAILED',
      narration: t.narration,
      createdAt: t.createdAt.toISOString(),
    })),
  };
}
