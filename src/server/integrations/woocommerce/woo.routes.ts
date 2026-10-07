// WooCommerce HTTP surface.
//
// PROVIDER-FACING (called by the merchant's store; authenticated by the per-connection webhook secret, not by a SwiftSend session):
//   POST /api/integrations/woocommerce/webhooks/:connectionId   raw body; X-WC-Webhook-Signature verified BEFORE parsing; answers fast, processing is async
//
// BUSINESS DASHBOARD (session-authenticated; the business is always the caller's own, never taken from the request):
//   GET    /api/business/integrations/woocommerce                          connections + counts (never any key or secret)
//   POST   /api/business/integrations/woocommerce/connect                  { siteUrl, consumerKey, consumerSecret } -> verified, stored encrypted   business:integrations:manage
//   PATCH  /api/business/integrations/woocommerce/:id                      pickup, order mode, shipping match, default weight, sync flags         business:integrations:manage
//   POST   /api/business/integrations/woocommerce/:id/verify               health check + re-activate/recreate webhooks                           business:integrations:manage
//   POST   /api/business/integrations/woocommerce/:id/disconnect                                                                                  business:integrations:manage
//   GET    /api/business/integrations/woocommerce/:id/orders               webhook receipts (no payloads)
//   POST   /api/business/integrations/woocommerce/:id/orders/:rid/retry    re-run an item that needs attention                                    business:integrations:manage
//   GET    /api/business/integrations/woocommerce/:id/sync-jobs            status pushes to the store
//   POST   /api/business/integrations/woocommerce/:id/sync-jobs/:jid/retry                                                                        business:integrations:manage
// None of these are part of the public /v1 contract (see docs/OPENAPI.md).
import express, { Request, Response, Router } from 'express';
import { z } from 'zod';
import { authenticateToken } from '../../auth/auth.middleware';
import { AuthenticatedRequest } from '../../auth/auth.types';
import { requirePermission } from '../../rbac/permissions';
import { asyncHandler, auditMeta, HttpError, notFound } from '../../http/errors';
import { prisma } from '../../db/prisma';
import { connect, disconnect, receiveWebhook, retryReceipt, retrySyncJob, serializeConnection, updateSettings, verifyConnection, withCounts } from './woo.service';

// ---------------------------------------------------------------------------------------------
// Provider-facing
// ---------------------------------------------------------------------------------------------
export const wooProviderRouter = Router();

// express.raw: the body must stay byte-exact for the HMAC, and a malformed body must reach OUR handler (after the signature check), not the parser.
wooProviderRouter.post('/webhooks/:connectionId', express.raw({ type: () => true, limit: '1mb' }), asyncHandler(async (req: Request, res: Response) => {
  const raw = Buffer.isBuffer(req.body) ? req.body : undefined;
  const r = await receiveWebhook(req.params.connectionId, raw, req.headers);
  res.status(r.status).json(r.body);
}));

// ---------------------------------------------------------------------------------------------
// Business dashboard
// ---------------------------------------------------------------------------------------------
export const wooBusinessRouter = Router();
wooBusinessRouter.use(asyncHandler(authenticateToken));

const bizOf = (req: AuthenticatedRequest) => { const b = req.user!.businessId; if (!b) throw new HttpError(403, 'FORBIDDEN', 'This account is not linked to a business.'); return b; };
const own = async (req: AuthenticatedRequest) => {
  const c = await prisma.wooConnection.findFirst({ where: { id: req.params.id, businessId: bizOf(req) } }); // another business's connection is a plain 404
  if (!c) throw notFound('WooCommerce connection');
  return c;
};
const MANAGE = requirePermission('business:integrations:manage');

wooBusinessRouter.get('/', requirePermission('business:read:own'), asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const rows = await prisma.wooConnection.findMany({ where: { businessId: bizOf(req) }, orderBy: { createdAt: 'desc' } });
  res.json({ success: true, data: { connections: (await withCounts(rows)).map(({ row, counts }) => serializeConnection(row, counts)) } });
}));

wooBusinessRouter.post('/connect', MANAGE, asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const b = z.object({ siteUrl: z.string().max(200), consumerKey: z.string().max(120), consumerSecret: z.string().max(120) }).strict().parse(req.body);
  const r = await connect({ id: req.user!.id, businessId: bizOf(req) }, b, auditMeta(req));
  res.json({ success: true, data: r });
}));

const settingsSchema = z.object({
  mode: z.enum(['SWIFTSEND_SHIPPING_ONLY', 'ALL_PAID']).optional(),
  shippingMatch: z.string().trim().min(1).max(60).optional(),
  syncEnabled: z.boolean().optional(),
  completeOnDelivery: z.boolean().optional(),
  defaultWeightKg: z.number().min(0.1).max(100).optional(),
  pickup: z.object({ address: z.string().trim().min(3).max(300).optional(), lat: z.number().min(-90).max(90).optional(), lng: z.number().min(-180).max(180).optional(), zone: z.string().max(100).nullable().optional(), contactName: z.string().trim().max(120).nullable().optional(), contactPhone: z.string().trim().max(30).nullable().optional() }).strict().optional(),
}).strict();

wooBusinessRouter.patch('/:id', MANAGE, asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const c = await own(req);
  res.json({ success: true, data: await updateSettings(c.id, c.businessId, { id: req.user!.id }, settingsSchema.parse(req.body), auditMeta(req)) });
}));

wooBusinessRouter.post('/:id/verify', MANAGE, asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const c = await own(req);
  res.json({ success: true, data: await verifyConnection(c.id, { id: req.user!.id }, auditMeta(req), { businessId: c.businessId }) });
}));

wooBusinessRouter.post('/:id/disconnect', MANAGE, asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const c = await own(req);
  const { reason } = z.object({ reason: z.string().trim().max(200).optional() }).parse(req.body ?? {});
  res.json({ success: true, data: await disconnect(c.id, { id: req.user!.id }, reason || 'disconnected by the business', auditMeta(req), { businessId: c.businessId }) });
}));

const page = z.object({ limit: z.coerce.number().int().min(1).max(100).default(30), cursor: z.string().max(64).optional(), status: z.string().max(20).optional() });

export const serializeReceipt = (r: { id: string; topic: string; status: string; wooOrderId: string | null; deliveryId: string | null; attempts: number; lastError: string | null; summary: unknown; receivedAt: Date; processedAt: Date | null; payload: unknown }) => ({
  id: r.id, topic: r.topic, status: r.status, wooOrderId: r.wooOrderId, deliveryId: r.deliveryId, attempts: r.attempts, error: r.lastError, summary: r.summary, receivedAt: r.receivedAt, processedAt: r.processedAt,
  canRetry: ['NEEDS_ATTENTION', 'DEAD', 'RETRY'].includes(r.status) && !!r.payload, // the payload itself is never returned
});

wooBusinessRouter.get('/:id/orders', asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const c = await own(req); const q = page.parse(req.query);
  const rows = await prisma.wooWebhookReceipt.findMany({ where: { connectionId: c.id, ...(q.status ? { status: q.status as any } : {}) }, orderBy: [{ receivedAt: 'desc' }, { id: 'desc' }], take: q.limit + 1, ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}) });
  const p = rows.slice(0, q.limit);
  res.json({ success: true, data: p.map(serializeReceipt), nextCursor: rows.length > q.limit ? p[p.length - 1].id : null });
}));

wooBusinessRouter.post('/:id/orders/:rid/retry', MANAGE, asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const c = await own(req);
  await retryReceipt(req.params.rid, { businessId: c.businessId }, { id: req.user!.id }, auditMeta(req));
  res.status(202).json({ success: true });
}));

wooBusinessRouter.get('/:id/sync-jobs', asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const c = await own(req); const q = page.parse(req.query);
  const rows = await prisma.wooSyncJob.findMany({ where: { link: { connectionId: c.id }, ...(q.status ? { status: q.status as any } : {}) }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: q.limit + 1, ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}), include: { link: { select: { wooOrderId: true, orderNumber: true, deliveryId: true } } } });
  const p = rows.slice(0, q.limit);
  res.json({ success: true, data: p.map((j) => ({ id: j.id, status: j.status, targetStatus: j.targetStatus, attempts: j.attempts, nextAttemptAt: j.nextAttemptAt, error: j.lastError, createdAt: j.createdAt, doneAt: j.doneAt, order: { id: j.link.wooOrderId, name: j.link.orderNumber }, deliveryId: j.link.deliveryId, canRetry: j.status === 'DEAD' })), nextCursor: rows.length > q.limit ? p[p.length - 1].id : null });
}));

wooBusinessRouter.post('/:id/sync-jobs/:jid/retry', MANAGE, asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const c = await own(req);
  await retrySyncJob(req.params.jid, { businessId: c.businessId }, { id: req.user!.id }, auditMeta(req));
  res.status(202).json({ success: true });
}));
