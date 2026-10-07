// Shopify HTTP surface.
//
// PROVIDER-FACING (called by Shopify / the shop owner's browser; authenticated by Shopify's signatures, not by a SwiftSend session):
//   POST /api/integrations/shopify/webhooks   raw body; X-Shopify-Hmac-Sha256 verified BEFORE parsing; always answers fast, processing is async
//   GET  /api/integrations/shopify/callback   OAuth redirect; signed query (hmac) + single-use state bound to the business that started it
//
// BUSINESS DASHBOARD (session-authenticated; the business is always the caller's own, never taken from the request):
//   GET    /api/business/integrations/shopify                          connections + counts (never any credential)
//   POST   /api/business/integrations/shopify/connect                  start the install -> { authorizationUrl }       business:integrations:manage
//   PATCH  /api/business/integrations/shopify/:id                      pickup location, order mode, shipping match, sync  business:integrations:manage
//   POST   /api/business/integrations/shopify/:id/disconnect                                                            business:integrations:manage
//   GET    /api/business/integrations/shopify/:id/orders               webhook receipts (no payloads)
//   POST   /api/business/integrations/shopify/:id/orders/:rid/retry    re-run an item that needs attention             business:integrations:manage
//   GET    /api/business/integrations/shopify/:id/sync-jobs            status pushes to Shopify
//   POST   /api/business/integrations/shopify/:id/sync-jobs/:jid/retry                                                  business:integrations:manage
// None of these are part of the public /v1 contract (see docs/OPENAPI.md).
import express, { Request, Response, Router } from 'express';
import { z } from 'zod';
import { authenticateToken } from '../../auth/auth.middleware';
import { AuthenticatedRequest } from '../../auth/auth.types';
import { requirePermission } from '../../rbac/permissions';
import { asyncHandler, auditMeta, HttpError, notFound } from '../../http/errors';
import { prisma } from '../../db/prisma';
import { publicAppUrl } from '../../config/env';
import { completeInstall, disconnect, processDueReceipts, receiveWebhook, retryReceipt, retrySyncJob, serializeConnection, startInstall, updateSettings, withCounts } from './shopify.service';
import { shopifyEnabled } from './config';

// ---------------------------------------------------------------------------------------------
// Provider-facing
// ---------------------------------------------------------------------------------------------
export const shopifyProviderRouter = Router();

// express.raw: the body must stay byte-exact for the HMAC, and a malformed JSON body must reach OUR handler (after the signature check), not the parser.
shopifyProviderRouter.post('/webhooks', express.raw({ type: () => true, limit: '1mb' }), asyncHandler(async (req: Request, res: Response) => {
  const raw = Buffer.isBuffer(req.body) ? req.body : undefined;
  const r = await receiveWebhook(raw, req.headers);
  res.status(r.status).json(r.body);
}));

shopifyProviderRouter.get('/callback', asyncHandler(async (req: Request, res: Response) => {
  try {
    const { redirectTo } = await completeInstall(req.query as Record<string, string | string[] | undefined>, auditMeta(req as any));
    res.redirect(302, redirectTo);
  } catch (e) {
    // an unsigned request gets a plain 401; every other failure sends the shop owner's browser back to the dashboard with a reason code
    if (e instanceof HttpError && e.status !== 401 && e.status !== 503) return void res.redirect(302, `${publicAppUrl()}/#/developers?shopify=error&reason=${encodeURIComponent(e.code)}`);
    throw e;
  }
}));

// ---------------------------------------------------------------------------------------------
// Business dashboard
// ---------------------------------------------------------------------------------------------
export const shopifyBusinessRouter = Router();
shopifyBusinessRouter.use(asyncHandler(authenticateToken));

const bizOf = (req: AuthenticatedRequest) => { const b = req.user!.businessId; if (!b) throw new HttpError(403, 'FORBIDDEN', 'This account is not linked to a business.'); return b; };
const own = async (req: AuthenticatedRequest) => {
  const c = await prisma.shopifyConnection.findFirst({ where: { id: req.params.id, businessId: bizOf(req) } }); // another business's connection is a plain 404
  if (!c) throw notFound('Shopify connection');
  return c;
};
const MANAGE = requirePermission('business:integrations:manage');

shopifyBusinessRouter.get('/', requirePermission('business:read:own'), asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const rows = await prisma.shopifyConnection.findMany({ where: { businessId: bizOf(req) }, orderBy: { createdAt: 'desc' } });
  res.json({ success: true, data: { enabled: shopifyEnabled(), connections: (await withCounts(rows)).map(({ row, counts }) => serializeConnection(row, counts)) } });
}));

shopifyBusinessRouter.post('/connect', MANAGE, asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const { shop } = z.object({ shop: z.string().min(3).max(200) }).parse(req.body);
  res.json({ success: true, data: await startInstall({ id: req.user!.id, businessId: bizOf(req) }, shop, auditMeta(req)) });
}));

const settingsSchema = z.object({
  mode: z.enum(['SWIFTSEND_SHIPPING_ONLY', 'ALL_PAID']).optional(),
  shippingMatch: z.string().trim().min(1).max(60).optional(),
  syncEnabled: z.boolean().optional(),
  pickup: z.object({ address: z.string().trim().min(3).max(300).optional(), lat: z.number().min(-90).max(90).optional(), lng: z.number().min(-180).max(180).optional(), zone: z.string().max(100).nullable().optional(), contactName: z.string().trim().max(120).nullable().optional(), contactPhone: z.string().trim().max(30).nullable().optional() }).strict().optional(),
}).strict();

shopifyBusinessRouter.patch('/:id', MANAGE, asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const c = await own(req);
  res.json({ success: true, data: await updateSettings(c.id, c.businessId, { id: req.user!.id }, settingsSchema.parse(req.body), auditMeta(req)) });
}));

shopifyBusinessRouter.post('/:id/disconnect', MANAGE, asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const c = await own(req);
  const { reason } = z.object({ reason: z.string().trim().max(200).optional() }).parse(req.body ?? {});
  res.json({ success: true, data: await disconnect(c.id, { id: req.user!.id }, reason || 'disconnected by the business', auditMeta(req), { businessId: c.businessId }) });
}));

const page = z.object({ limit: z.coerce.number().int().min(1).max(100).default(30), cursor: z.string().max(64).optional(), status: z.string().max(20).optional() });

export const serializeReceipt = (r: { id: string; topic: string; status: string; shopifyOrderId: string | null; deliveryId: string | null; attempts: number; lastError: string | null; summary: unknown; receivedAt: Date; processedAt: Date | null; payload: unknown }) => ({
  id: r.id, topic: r.topic, status: r.status, shopifyOrderId: r.shopifyOrderId, deliveryId: r.deliveryId, attempts: r.attempts, error: r.lastError, summary: r.summary, receivedAt: r.receivedAt, processedAt: r.processedAt,
  canRetry: ['NEEDS_ATTENTION', 'DEAD', 'RETRY'].includes(r.status) && !!r.payload, // the payload itself is never returned
});

shopifyBusinessRouter.get('/:id/orders', asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const c = await own(req); const q = page.parse(req.query);
  const rows = await prisma.shopifyWebhookReceipt.findMany({ where: { connectionId: c.id, ...(q.status ? { status: q.status as any } : {}) }, orderBy: [{ receivedAt: 'desc' }, { id: 'desc' }], take: q.limit + 1, ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}) });
  const p = rows.slice(0, q.limit);
  res.json({ success: true, data: p.map(serializeReceipt), nextCursor: rows.length > q.limit ? p[p.length - 1].id : null });
}));

shopifyBusinessRouter.post('/:id/orders/:rid/retry', MANAGE, asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const c = await own(req);
  await retryReceipt(req.params.rid, { businessId: c.businessId }, { id: req.user!.id }, auditMeta(req));
  res.status(202).json({ success: true });
}));

shopifyBusinessRouter.get('/:id/sync-jobs', asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const c = await own(req); const q = page.parse(req.query);
  const rows = await prisma.shopifySyncJob.findMany({ where: { link: { connectionId: c.id }, ...(q.status ? { status: q.status as any } : {}) }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: q.limit + 1, ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}), include: { link: { select: { shopifyOrderId: true, orderName: true, deliveryId: true } } } });
  const p = rows.slice(0, q.limit);
  res.json({ success: true, data: p.map((j) => ({ id: j.id, status: j.status, targetStatus: j.targetStatus, attempts: j.attempts, nextAttemptAt: j.nextAttemptAt, error: j.lastError, createdAt: j.createdAt, doneAt: j.doneAt, order: { id: j.link.shopifyOrderId, name: j.link.orderName }, deliveryId: j.link.deliveryId, canRetry: j.status === 'DEAD' })), nextCursor: rows.length > q.limit ? p[p.length - 1].id : null });
}));

shopifyBusinessRouter.post('/:id/sync-jobs/:jid/retry', MANAGE, asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const c = await own(req);
  await retrySyncJob(req.params.jid, { businessId: c.businessId }, { id: req.user!.id }, auditMeta(req));
  res.status(202).json({ success: true });
}));

void processDueReceipts;
