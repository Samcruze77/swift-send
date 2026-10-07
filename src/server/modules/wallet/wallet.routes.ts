// /api/wallet  (authenticated; a wallet is only reachable through its owner's own session)
//   GET  /                  wallet:read:own
//   GET  /transactions      wallet:read:own  (paginated ledger)
//   POST /topup             wallet:topup:own  -> returns a provider checkout URL. Never credits anything itself:
//                           the balance changes only after the provider confirms (verify call / signed webhook).
import { Router, Response } from 'express';
import { z } from 'zod';
import { authenticateToken } from '../../auth/auth.middleware';
import { AuthenticatedRequest } from '../../auth/auth.types';
import { requirePermission } from '../../rbac/permissions';
import { asyncHandler, auditMeta } from '../../http/errors';
import { prisma } from '../../db/prisma';
import { hashRequest, readIdempotencyKey, runIdempotent } from '../../idempotency/idempotency';
import { getOrCreateWallet, getWalletView, initiateTopup, serializeWallet, walletOwnerFor } from './wallet.service';
import { serializePayment } from '../payments/payment.service';

export const walletRouter = Router();
walletRouter.use(asyncHandler(authenticateToken));

walletRouter.get('/', requirePermission('wallet:read:own'), asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  res.json({ success: true, data: await getWalletView(req.user!) });
}));

walletRouter.get('/transactions', requirePermission('wallet:read:own'), asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const q = z.object({ limit: z.coerce.number().int().min(1).max(100).default(30), cursor: z.string().optional(), type: z.string().optional() }).parse(req.query);
  const wallet = await getOrCreateWallet(prisma, walletOwnerFor(req.user!));
  const rows = await prisma.transaction.findMany({
    where: { walletId: wallet.id, ...(q.type ? { type: q.type as any } : {}) },
    orderBy: { createdAt: 'desc' }, take: q.limit + 1, ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
  });
  const page = rows.slice(0, q.limit);
  res.json({ success: true, data: serializeWallet(wallet, page).transactions, nextCursor: rows.length > q.limit ? page[page.length - 1].id : null });
}));

const topupSchema = z.object({
  amountNgn: z.coerce.number().positive(),
  gateway: z.enum(['PAYSTACK', 'FLUTTERWAVE']).default('PAYSTACK'),
});

walletRouter.post('/topup', requirePermission('wallet:topup:own'), asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const actor = req.user!;
  const body = topupSchema.parse(req.body);
  const key = readIdempotencyKey(req);
  const result = await runIdempotent(`user:${actor.id}`, key, hashRequest(req), async () => {
    const payment = await initiateTopup(actor, body, auditMeta(req));
    return {
      status: 200,
      body: { success: true, message: 'Complete the payment to fund your wallet.', data: await getWalletView(actor), payment: serializePayment(payment) },
    };
  });
  if (result.replayed) res.setHeader('Idempotent-Replay', 'true');
  res.status(result.status).json(result.body);
}));
