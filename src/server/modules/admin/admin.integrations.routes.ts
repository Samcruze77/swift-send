// /api/admin  integrations monitoring and privileged actions (Shopify, then WooCommerce further below). All routes need `integrations:manage`.
//   GET  /integrations/shopify                           connections across businesses with health counts
//   GET  /integrations/shopify/:id                       one connection + recent webhook receipts + failing status pushes
//   POST /integrations/shopify/:id/disconnect            reason required; audited under the administrator; wipes the stored token
//   POST /integrations/shopify/receipts/:rid/retry       re-run an order/cancellation that needs attention
//   POST /integrations/shopify/sync-jobs/:jid/retry      re-send a failed status push
// What is never returned: access tokens (even encrypted), the app secret, webhook payloads (order/customer data).
import { Router, Response } from 'express';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { AuthenticatedRequest } from '../../auth/auth.types';
import { requirePermission } from '../../rbac/permissions';
import { asyncHandler, auditMeta, notFound } from '../../http/errors';
import { prisma } from '../../db/prisma';
import { connectionCounts, withCounts, disconnect, retryReceipt, retrySyncJob, serializeConnection } from '../../integrations/shopify/shopify.service';
import { serializeReceipt } from '../../integrations/shopify/shopify.routes';
import { shopifyEnabled } from '../../integrations/shopify/config';
import { connectionCounts as wooConnectionCounts, disconnect as wooDisconnect, retryReceipt as wooRetryReceipt, retrySyncJob as wooRetrySyncJob, serializeConnection as wooSerializeConnection, withCounts as wooWithCounts } from '../../integrations/woocommerce/woo.service';
import { serializeReceipt as wooSerializeReceipt } from '../../integrations/woocommerce/woo.routes';

export const adminIntegrationsRouter = Router();
const MANAGE = requirePermission('integrations:manage');

adminIntegrationsRouter.get('/integrations/shopify', MANAGE, asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const q = z.object({ status: z.enum(['ACTIVE', 'REVOKED', 'DISCONNECTED']).optional(), q: z.string().trim().max(100).optional(), limit: z.coerce.number().int().min(1).max(100).default(30), cursor: z.string().max(64).optional() }).parse(req.query);
  const where: Prisma.ShopifyConnectionWhereInput = { ...(q.status ? { status: q.status } : {}), ...(q.q ? { OR: [{ shopDomain: { contains: q.q, mode: 'insensitive' } }, { business: { businessName: { contains: q.q, mode: 'insensitive' } } }] } : {}) };
  const rows = await prisma.shopifyConnection.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: q.limit + 1, ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}), include: { business: { select: { id: true, businessName: true } } } });
  const p = rows.slice(0, q.limit);
  res.json({ success: true, enabled: shopifyEnabled(), data: (await withCounts(p)).map(({ row, counts }) => ({ ...serializeConnection(row, counts), business: row.business })), nextCursor: rows.length > q.limit ? p[p.length - 1].id : null });
}));

adminIntegrationsRouter.get('/integrations/shopify/:id', MANAGE, asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const c = await prisma.shopifyConnection.findUnique({ where: { id: req.params.id }, include: { business: { select: { id: true, businessName: true } } } });
  if (!c) throw notFound('Shopify connection');
  const [receipts, jobs] = await Promise.all([
    prisma.shopifyWebhookReceipt.findMany({ where: { connectionId: c.id }, orderBy: { receivedAt: 'desc' }, take: 30 }),
    prisma.shopifySyncJob.findMany({ where: { link: { connectionId: c.id }, status: { in: ['DEAD', 'RETRY'] } }, orderBy: { createdAt: 'desc' }, take: 30, include: { link: { select: { orderName: true, shopifyOrderId: true, deliveryId: true } } } }),
  ]);
  res.json({
    success: true,
    data: {
      ...serializeConnection(c, await connectionCounts(c.id)), business: c.business,
      receipts: receipts.map(serializeReceipt),
      failingSyncJobs: jobs.map((j) => ({ id: j.id, status: j.status, targetStatus: j.targetStatus, attempts: j.attempts, nextAttemptAt: j.nextAttemptAt, error: j.lastError, order: { id: j.link.shopifyOrderId, name: j.link.orderName }, deliveryId: j.link.deliveryId })),
    },
  });
}));

adminIntegrationsRouter.post('/integrations/shopify/:id/disconnect', MANAGE, asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const { reason } = z.object({ reason: z.string().trim().min(3).max(200) }).parse(req.body);
  res.json({ success: true, data: await disconnect(req.params.id, { id: req.user!.id }, `by administrator: ${reason}`, auditMeta(req)) });
}));

adminIntegrationsRouter.post('/integrations/shopify/receipts/:rid/retry', MANAGE, asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  await retryReceipt(req.params.rid, {}, { id: req.user!.id }, auditMeta(req));
  res.status(202).json({ success: true });
}));

adminIntegrationsRouter.post('/integrations/shopify/sync-jobs/:jid/retry', MANAGE, asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  await retrySyncJob(req.params.jid, {}, { id: req.user!.id }, auditMeta(req));
  res.status(202).json({ success: true });
}));

// ---------------------------------------------------------------------------------------------
// WooCommerce (same shape as Shopify; never returns API keys, the webhook secret or order payloads)
//   GET  /integrations/woocommerce                         connections across businesses with health counts
//   GET  /integrations/woocommerce/:id                     one connection + recent webhook receipts + failing status pushes
//   POST /integrations/woocommerce/:id/disconnect          reason required; audited under the administrator; wipes the stored keys and secret
//   POST /integrations/woocommerce/receipts/:rid/retry     re-run an order/cancellation that needs attention
//   POST /integrations/woocommerce/sync-jobs/:jid/retry    re-send a failed status push
// ---------------------------------------------------------------------------------------------
adminIntegrationsRouter.get('/integrations/woocommerce', MANAGE, asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const q = z.object({ status: z.enum(['ACTIVE', 'REVOKED', 'DISCONNECTED']).optional(), q: z.string().trim().max(100).optional(), limit: z.coerce.number().int().min(1).max(100).default(30), cursor: z.string().max(64).optional() }).parse(req.query);
  const where: Prisma.WooConnectionWhereInput = { ...(q.status ? { status: q.status } : {}), ...(q.q ? { OR: [{ siteUrl: { contains: q.q, mode: 'insensitive' } }, { business: { businessName: { contains: q.q, mode: 'insensitive' } } }] } : {}) };
  const rows = await prisma.wooConnection.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: q.limit + 1, ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}), include: { business: { select: { id: true, businessName: true } } } });
  const p = rows.slice(0, q.limit);
  res.json({ success: true, data: (await wooWithCounts(p)).map(({ row, counts }) => ({ ...wooSerializeConnection(row, counts), business: row.business })), nextCursor: rows.length > q.limit ? p[p.length - 1].id : null });
}));

adminIntegrationsRouter.get('/integrations/woocommerce/:id', MANAGE, asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const c = await prisma.wooConnection.findUnique({ where: { id: req.params.id }, include: { business: { select: { id: true, businessName: true } } } });
  if (!c) throw notFound('WooCommerce connection');
  const [receipts, jobs] = await Promise.all([
    prisma.wooWebhookReceipt.findMany({ where: { connectionId: c.id }, orderBy: { receivedAt: 'desc' }, take: 30 }),
    prisma.wooSyncJob.findMany({ where: { link: { connectionId: c.id }, status: { in: ['DEAD', 'RETRY'] } }, orderBy: { createdAt: 'desc' }, take: 30, include: { link: { select: { orderNumber: true, wooOrderId: true, deliveryId: true } } } }),
  ]);
  res.json({
    success: true,
    data: {
      ...wooSerializeConnection(c, await wooConnectionCounts(c.id)), business: c.business,
      receipts: receipts.map(wooSerializeReceipt),
      failingSyncJobs: jobs.map((j) => ({ id: j.id, status: j.status, targetStatus: j.targetStatus, attempts: j.attempts, nextAttemptAt: j.nextAttemptAt, error: j.lastError, order: { id: j.link.wooOrderId, name: j.link.orderNumber }, deliveryId: j.link.deliveryId })),
    },
  });
}));

adminIntegrationsRouter.post('/integrations/woocommerce/:id/disconnect', MANAGE, asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const { reason } = z.object({ reason: z.string().trim().min(3).max(200) }).parse(req.body);
  res.json({ success: true, data: await wooDisconnect(req.params.id, { id: req.user!.id }, `by administrator: ${reason}`, auditMeta(req)) });
}));

adminIntegrationsRouter.post('/integrations/woocommerce/receipts/:rid/retry', MANAGE, asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  await wooRetryReceipt(req.params.rid, {}, { id: req.user!.id }, auditMeta(req));
  res.status(202).json({ success: true });
}));

adminIntegrationsRouter.post('/integrations/woocommerce/sync-jobs/:jid/retry', MANAGE, asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  await wooRetrySyncJob(req.params.jid, {}, { id: req.user!.id }, auditMeta(req));
  res.status(202).json({ success: true });
}));
