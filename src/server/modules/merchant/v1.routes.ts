// Public Merchant API, version 1.   Base path: /v1      Auth: Authorization: Bearer ssk_<prefix>_<secret>
//
//   GET    /v1/account
//   POST   /v1/quotes                       scope quotes:write
//   POST   /v1/deliveries                   scope deliveries:write   (Idempotency-Key REQUIRED)
//   GET    /v1/deliveries                   scope deliveries:read    ?status= &external_reference= &limit= &cursor=
//   GET    /v1/deliveries/:id               deliveries:read          (includes handover_code for the recipient)
//   GET    /v1/deliveries/:id/status        deliveries:read
//   GET    /v1/deliveries/:id/tracking      deliveries:read
//   POST   /v1/deliveries/:id/cancel        deliveries:write
//   GET|POST /v1/webhook-endpoints, PATCH|DELETE /v1/webhook-endpoints/:id, POST .../:id/rotate-secret, .../:id/test
//   GET    /v1/webhook-events, POST /v1/webhook-events/:id/replay      scope webhooks:manage
//
// Properties: every request gets a request id (X-Request-Id, also in error bodies and the audit log); errors are
// structured { error: { type, code, message, request_id, details? } }; per-key rate limits with X-RateLimit-* headers;
// the tenant is always the API key's business, never a client-supplied id; unknown or foreign ids return 404.
import crypto from 'crypto';
import express, { NextFunction, Request, Response, Router } from 'express';
import { ZodError } from 'zod';
import { HttpError, auditMeta } from '../../http/errors';
import { InvalidTransitionError } from '../../domain/delivery/deliveryStateMachine';
import { hashRequest, readIdempotencyKey, runIdempotent } from '../../idempotency/idempotency';
import { v1CancelBody, v1ListDeliveriesQuery, v1ReplayBody, v1WebhookEndpointCreate, v1WebhookEndpointPatch, v1WebhookEventsQuery } from './v1.schemas';
import { authenticateApiKey, MerchantPrincipal } from './apiKeys';
import { getRateLimitStore, merchantRateLimit } from './rateLimit';
import { publicDelivery, publicStatus, publicTracking } from './publicDelivery';
import {
  cancelMerchantDelivery, createMerchantDelivery, getMerchantDelivery, getMerchantTracking, listMerchantDeliveries, merchantAccount,
  merchantQuote, parseMerchantDelivery,
} from './merchant.service';
import { createEndpoint, deleteEndpoint, listEvents, replayEvent, rotateSecret, sendTestEvent, serializeEndpoint, updateEndpoint, MERCHANT_EVENTS } from '../webhooks/outbound';
import { prisma } from '../../db/prisma';

type MReq = Request & { merchant?: MerchantPrincipal; requestId?: string };

export const v1Router = Router();

// The request id is assigned FIRST so that every response, including body-parser failures (malformed JSON, oversized body), carries it.
v1Router.use((req: MReq, res, next) => {
  req.requestId = `req_${crypto.randomBytes(10).toString('hex')}`;
  req.headers['x-request-id'] = req.requestId; // picked up by auditMeta()
  res.setHeader('X-Request-Id', req.requestId);
  res.setHeader('Cache-Control', 'no-store');
  next();
});

// own body parser so malformed JSON is reported in the v1 error format (these errors precede authentication)
v1Router.use(express.json({ limit: '100kb' }));

const bearer = (req: Request) => {
  const h = req.headers.authorization;
  return h && /^Bearer\s+/i.test(h) ? h.replace(/^Bearer\s+/i, '') : undefined;
};

v1Router.use(async (req: MReq, res, next) => {
  try {
    // pre-auth limiter per IP so key guessing is throttled too
    const ipHit = await getRateLimitStore().hit(`v1ip:${req.ip}`, 600, 60_000);
    if (!ipHit.allowed) throw new HttpError(429, 'rate_limited', 'Too many requests.');
    req.merchant = await authenticateApiKey(bearer(req), req.ip);
    const limit = merchantRateLimit();
    const hit = await getRateLimitStore().hit(`v1key:${req.merchant.apiKeyId}`, limit, 60_000);
    res.setHeader('X-RateLimit-Limit', String(hit.limit));
    res.setHeader('X-RateLimit-Remaining', String(hit.remaining));
    res.setHeader('X-RateLimit-Reset', String(Math.ceil(hit.resetAt / 1000)));
    if (!hit.allowed) {
      res.setHeader('Retry-After', String(Math.max(1, Math.ceil((hit.resetAt - Date.now()) / 1000))));
      throw new HttpError(429, 'rate_limited', 'Rate limit exceeded. Retry after the time in Retry-After.');
    }
    next();
  } catch (e) { next(e); }
});

const wrap = (fn: (req: MReq, res: Response) => Promise<unknown>) => (req: MReq, res: Response, next: NextFunction) => { fn(req, res).catch(next); };
const scope = (s: string) => (req: MReq, _res: Response, next: NextFunction) => {
  if (!req.merchant!.scopes.includes(s)) return next(new HttpError(403, 'insufficient_scope', `This API key lacks the "${s}" scope.`));
  next();
};
const mctx = (req: MReq) => ({ p: req.merchant!, meta: auditMeta(req) });

// ---------------------------------------------------------------------------------------------
v1Router.get('/account', scope('account:read'), wrap(async (req, res) => { res.json(await merchantAccount(req.merchant!)); }));

v1Router.post('/quotes', scope('quotes:write'), wrap(async (req, res) => { res.status(201).json(await merchantQuote(req.merchant!, req.body)); }));

v1Router.post('/deliveries', scope('deliveries:write'), wrap(async (req, res) => {
  const { p, meta } = mctx(req);
  const input = parseMerchantDelivery(req.body);
  const key = readIdempotencyKey(req, true); // required for the public API
  const result = await runIdempotent(`business:${p.businessId}`, key, hashRequest(req), async () => {
    const d = await createMerchantDelivery(p, input, meta);
    return { status: 201, body: publicDelivery(d, { includeHandoverCode: true }) };
  });
  if (result.replayed) res.setHeader('Idempotent-Replayed', 'true');
  res.status(result.status).json(result.body);
}));

v1Router.get('/deliveries', scope('deliveries:read'), wrap(async (req, res) => {
  const q = v1ListDeliveriesQuery.parse(req.query);
  const { rows, nextCursor } = await listMerchantDeliveries(req.merchant!, { ...q, status: q.status?.map((s) => s.toUpperCase()), externalReference: q.external_reference });
  res.json({ object: 'list', data: rows.map((d) => publicDelivery(d)), has_more: nextCursor != null, next_cursor: nextCursor });
}));

v1Router.get('/deliveries/:id', scope('deliveries:read'), wrap(async (req, res) => {
  res.json(publicDelivery(await getMerchantDelivery(req.merchant!, req.params.id), { includeHandoverCode: true }));
}));

v1Router.get('/deliveries/:id/status', scope('deliveries:read'), wrap(async (req, res) => {
  const d = await getMerchantDelivery(req.merchant!, req.params.id);
  res.json({ object: 'delivery_status', id: d.id, status: publicStatus(d.status), payment_status: d.paymentStatus.toLowerCase(), updated_at: d.updatedAt.toISOString(), history: d.milestones.map((m) => ({ status: publicStatus(m.status), label: m.label, at: m.recordedAt.toISOString() })) });
}));

v1Router.get('/deliveries/:id/tracking', scope('deliveries:read'), wrap(async (req, res) => {
  res.json(publicTracking(await getMerchantTracking(req.merchant!, req.params.id)));
}));

v1Router.post('/deliveries/:id/cancel', scope('deliveries:write'), wrap(async (req, res) => {
  const { p, meta } = mctx(req);
  const { reason } = v1CancelBody.parse(req.body ?? {});
  const d = await cancelMerchantDelivery(p, req.params.id, reason, meta);
  res.json(publicDelivery(d));
}));

// ---- webhook endpoints & event history ---------------------------------------------------------

v1Router.get('/webhook-endpoints', scope('webhooks:manage'), wrap(async (req, res) => {
  const rows = await prisma.webhookEndpoint.findMany({ where: { businessId: req.merchant!.businessId }, orderBy: { createdAt: 'asc' } });
  res.json({ object: 'list', data: rows.map(serializeEndpoint), available_events: MERCHANT_EVENTS });
}));
v1Router.post('/webhook-endpoints', scope('webhooks:manage'), wrap(async (req, res) => {
  const { p, meta } = mctx(req);
  const { endpoint, secret } = await createEndpoint(p.businessId, null, v1WebhookEndpointCreate.parse(req.body), { ...meta });
  res.status(201).json({ ...serializeEndpoint(endpoint), secret }); // secret is shown once
}));
v1Router.patch('/webhook-endpoints/:id', scope('webhooks:manage'), wrap(async (req, res) => {
  const { p, meta } = mctx(req);
  res.json(serializeEndpoint(await updateEndpoint(p.businessId, req.params.id, null, v1WebhookEndpointPatch.parse(req.body), meta)));
}));
v1Router.delete('/webhook-endpoints/:id', scope('webhooks:manage'), wrap(async (req, res) => {
  const { p, meta } = mctx(req);
  await deleteEndpoint(p.businessId, req.params.id, null, meta);
  res.status(204).end();
}));
v1Router.post('/webhook-endpoints/:id/rotate-secret', scope('webhooks:manage'), wrap(async (req, res) => {
  const { p, meta } = mctx(req);
  res.json({ secret: await rotateSecret(p.businessId, req.params.id, null, meta) });
}));
v1Router.post('/webhook-endpoints/:id/test', scope('webhooks:manage'), wrap(async (req, res) => {
  res.status(202).json({ event_id: await sendTestEvent(req.merchant!.businessId, req.params.id) });
}));
v1Router.get('/webhook-events', scope('webhooks:manage'), wrap(async (req, res) => {
  const q = v1WebhookEventsQuery.parse(req.query);
  const out = await listEvents(req.merchant!.businessId, { limit: q.limit, cursor: q.cursor, deliveryId: q.delivery_id, type: q.type });
  res.json({ object: 'list', data: out.data, has_more: out.nextCursor != null, next_cursor: out.nextCursor });
}));
v1Router.post('/webhook-events/:id/replay', scope('webhooks:manage'), wrap(async (req, res) => {
  const { p, meta } = mctx(req);
  const { endpoint_id } = v1ReplayBody.parse(req.body ?? {});
  res.status(202).json({ queued: await replayEvent(p.businessId, req.params.id, endpoint_id, null, meta) });
}));

// ---- not found + structured errors -------------------------------------------------------------
v1Router.use((req: MReq, _res, next) => next(new HttpError(404, 'unknown_endpoint', 'Unknown API endpoint.')));

const TYPES: Record<number, string> = { 400: 'invalid_request_error', 401: 'authentication_error', 402: 'payment_error', 403: 'permission_error', 404: 'not_found_error', 409: 'conflict_error', 410: 'gone_error', 413: 'invalid_request_error', 422: 'idempotency_error', 423: 'locked_error', 429: 'rate_limit_error' };

v1Router.use((err: any, req: MReq, res: Response, _next: NextFunction) => {
  const request_id = req.requestId;
  let status = 500, code = 'internal_error', message = 'Unexpected server error.', details: unknown;
  if (err instanceof HttpError) { status = err.status; code = err.code.toLowerCase(); message = err.message; details = err.details; }
  else if (err instanceof ZodError) { status = 400; code = 'invalid_request'; message = 'The request body or query is invalid.'; details = Object.fromEntries(err.issues.map((i) => [i.path.join('.') || '_', i.message])); }
  else if (err instanceof InvalidTransitionError) { status = err.reason === 'ACTOR_NOT_ALLOWED' ? 403 : 409; code = err.reason === 'ACTOR_NOT_ALLOWED' ? 'transition_not_permitted' : 'invalid_state_transition'; message = err.message; details = { from: err.from.toLowerCase(), to: err.to.toLowerCase() }; }
  else if (err?.type === 'entity.parse.failed') { status = 400; code = 'invalid_json'; message = 'Request body is not valid JSON.'; }
  else if (err?.type === 'entity.too.large') { status = 413; code = 'payload_too_large'; message = 'Request body is too large.'; }
  else console.error('[v1]', request_id, err);
  res.status(status).json({ error: { type: status >= 500 ? 'api_error' : (TYPES[status] ?? 'invalid_request_error'), code, message, request_id, ...(details !== undefined ? { details } : {}) } });
});
