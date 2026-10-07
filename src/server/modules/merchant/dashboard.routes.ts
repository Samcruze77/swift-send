// /api/business/api-keys, /webhooks, /webhook-events  (session-authenticated: the business owner manages credentials
// from the web portal; the same webhook operations are also available to API keys via /v1 with the webhooks:manage scope)
//   API keys:  business:api_keys:manage (owner)      Webhooks: business:webhooks:manage (owner)
import { Router, Response } from 'express';
import { z } from 'zod';
import { authenticateToken } from '../../auth/auth.middleware';
import { AuthenticatedRequest } from '../../auth/auth.types';
import { requirePermission } from '../../rbac/permissions';
import { asyncHandler, auditMeta, HttpError } from '../../http/errors';
import { prisma } from '../../db/prisma';
import { API_SCOPES, createApiKey, revokeApiKey, serializeApiKey, ApiScope } from './apiKeys';
import { MERCHANT_EVENTS, createEndpoint, deleteEndpoint, listEvents, replayEvent, rotateSecret, sendTestEvent, serializeEndpoint, updateEndpoint } from '../webhooks/outbound';

export const merchantDashboardRouter = Router();
merchantDashboardRouter.use(asyncHandler(authenticateToken));

const biz = (req: AuthenticatedRequest) => {
  if (!req.user!.businessId) throw new HttpError(403, 'NO_BUSINESS', 'This account is not linked to a business.');
  return req.user!.businessId;
};

// ---- API keys ----------------------------------------------------------------------------------
const KEYS = requirePermission('business:api_keys:manage');

merchantDashboardRouter.get('/api-keys', KEYS, asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const rows = await prisma.apiKey.findMany({ where: { businessId: biz(req) }, orderBy: { createdAt: 'desc' } });
  res.json({ success: true, data: rows.map(serializeApiKey), availableScopes: API_SCOPES });
}));

merchantDashboardRouter.post('/api-keys', KEYS, asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const body = z.object({
    name: z.string().trim().min(2).max(80),
    scopes: z.array(z.enum(API_SCOPES)).min(1).default([...API_SCOPES]),
    expiresAt: z.coerce.date().refine((d) => d.getTime() > Date.now(), 'expiry must be in the future').optional(),
  }).parse(req.body);
  const businessId = biz(req);
  if ((await prisma.apiKey.count({ where: { businessId, revokedAt: null } })) >= 20) throw new HttpError(409, 'KEY_LIMIT', 'At most 20 active API keys per business.');
  const { row, key } = await createApiKey(businessId, req.user!.id, { name: body.name, scopes: body.scopes as ApiScope[], expiresAt: body.expiresAt }, auditMeta(req));
  res.status(201).json({ success: true, data: serializeApiKey(row), key, notice: 'Store this key now: it cannot be shown again.' });
}));

merchantDashboardRouter.delete('/api-keys/:id', KEYS, asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  await revokeApiKey(biz(req), req.params.id, req.user!.id, auditMeta(req));
  res.json({ success: true });
}));

// ---- Webhooks ----------------------------------------------------------------------------------
const HOOKS = requirePermission('business:webhooks:manage');
const epCreate = z.object({ url: z.string().max(500), events: z.array(z.string()).max(30).optional(), description: z.string().trim().max(200).optional() });
const epPatch = z.object({ url: z.string().max(500).optional(), events: z.array(z.string()).max(30).optional(), description: z.string().trim().max(200).nullable().optional(), active: z.boolean().optional() });

merchantDashboardRouter.get('/webhooks', HOOKS, asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const rows = await prisma.webhookEndpoint.findMany({ where: { businessId: biz(req) }, orderBy: { createdAt: 'asc' } });
  res.json({ success: true, data: rows.map(serializeEndpoint), availableEvents: MERCHANT_EVENTS });
}));

merchantDashboardRouter.post('/webhooks', HOOKS, asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const { endpoint, secret } = await createEndpoint(biz(req), req.user!.id, epCreate.parse(req.body), auditMeta(req));
  res.status(201).json({ success: true, data: serializeEndpoint(endpoint), secret, notice: 'Store this signing secret now: it cannot be shown again.' });
}));

merchantDashboardRouter.patch('/webhooks/:id', HOOKS, asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  res.json({ success: true, data: serializeEndpoint(await updateEndpoint(biz(req), req.params.id, req.user!.id, epPatch.parse(req.body), auditMeta(req))) });
}));

merchantDashboardRouter.delete('/webhooks/:id', HOOKS, asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  await deleteEndpoint(biz(req), req.params.id, req.user!.id, auditMeta(req));
  res.json({ success: true });
}));

merchantDashboardRouter.post('/webhooks/:id/rotate-secret', HOOKS, asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  res.json({ success: true, secret: await rotateSecret(biz(req), req.params.id, req.user!.id, auditMeta(req)) });
}));

merchantDashboardRouter.post('/webhooks/:id/test', HOOKS, asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  res.status(202).json({ success: true, eventId: await sendTestEvent(biz(req), req.params.id) });
}));

merchantDashboardRouter.get('/webhook-events', HOOKS, asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const q = z.object({ limit: z.coerce.number().int().min(1).max(100).default(25), cursor: z.string().optional(), deliveryId: z.string().optional(), type: z.string().optional() }).parse(req.query);
  const out = await listEvents(biz(req), q);
  res.json({ success: true, data: out.data, nextCursor: out.nextCursor });
}));

merchantDashboardRouter.post('/webhook-events/:id/replay', HOOKS, asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const { endpointId } = z.object({ endpointId: z.string().optional() }).parse(req.body ?? {});
  res.status(202).json({ success: true, queued: await replayEvent(biz(req), req.params.id, endpointId, req.user!.id, auditMeta(req)) });
}));
