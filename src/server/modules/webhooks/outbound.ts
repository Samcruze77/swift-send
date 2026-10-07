// Outbound merchant webhooks.
//
//   delivery engine --(same DB transaction)--> OutboxEvent --fanout--> WebhookEvent (merchant-visible history)
//                                                                 \--> WebhookDelivery per subscribed endpoint --> HTTP POST
//
//  * Durable: events are written to the outbox inside the transaction that changed the delivery, so a crash cannot
//    lose them; fan-out is exactly-once (claim + create in one transaction, WebhookEvent.outboxId is unique).
//  * Signed: every request carries X-SwiftSend-Signature "t=<unix>,v1=<HMAC-SHA256(secret, t.body)>" (see
//    integrations/webhookSignature.ts). Receivers must reject stale timestamps (replay protection) and de-duplicate by
//    the stable event id (X-SwiftSend-Event-Id / payload.id): delivery is at-least-once.
//  * Reliable: failed attempts are retried with backoff, every attempt is recorded, exhausted deliveries become DEAD and
//    can be replayed. Endpoints that keep failing are disabled.
//  * Safe: endpoint URLs are validated against SSRF (https only in production, no private / loopback / link-local
//    addresses), redirects are not followed, secrets are stored encrypted.
import crypto from 'crypto';
import dns from 'dns/promises';
import net from 'net';
import { Prisma } from '@prisma/client';
import { prisma } from '../../db/prisma';
import { recordAudit } from '../../audit/auditService';
import { AuditMeta, HttpError, notFound } from '../../http/errors';
import { isProduction } from '../../config/env';
import { decryptSecret, encryptSecret } from '../../config/secretBox';
import { SIGNATURE_HEADER, signWebhook } from '../../integrations/webhookSignature';
import { deliveryInclude } from '../deliveries/delivery.mapper';
import { publicDelivery } from '../merchant/publicDelivery';
import { domainEvents } from '../../domain/events';

export const API_VERSION = '2026-10-01';

export const MERCHANT_EVENTS = [
  'delivery.created', 'delivery.confirmed', 'delivery.paid', 'rider.assigned', 'rider.unassigned', 'rider.accepted', 'pickup.arrived',
  'delivery.picked_up', 'delivery.in_transit', 'delivery.arrived', 'delivery.delivered', 'delivery.cancelled', 'delivery.failed',
  'delivery.return_required', 'delivery.returned', 'delivery.disputed', 'webhook.test',
] as const;
export type MerchantEvent = (typeof MERCHANT_EVENTS)[number];

const STATUS_EVENT: Record<string, MerchantEvent | undefined> = {
  CONFIRMED: 'delivery.confirmed', PAID: 'delivery.paid', RIDER_ASSIGNED: 'rider.assigned', RIDER_ACCEPTED: 'rider.accepted',
  ARRIVED_AT_PICKUP: 'pickup.arrived', PICKED_UP: 'delivery.picked_up', IN_TRANSIT: 'delivery.in_transit',
  ARRIVED_AT_DESTINATION: 'delivery.arrived', DELIVERED: 'delivery.delivered', CANCELLED: 'delivery.cancelled', FAILED: 'delivery.failed',
  RETURN_REQUIRED: 'delivery.return_required', RETURNED: 'delivery.returned', DISPUTED: 'delivery.disputed',
};

function eventTypeFor(o: { type: string; payload: any }): MerchantEvent | null {
  if (o.type === 'delivery.created') return 'delivery.created';
  if (o.type !== 'delivery.status_changed') return null;
  if (o.payload.to === 'SEARCHING_FOR_RIDER' && ['RIDER_ASSIGNED', 'RIDER_ACCEPTED', 'ARRIVED_AT_PICKUP'].includes(o.payload.from)) return 'rider.unassigned';
  return STATUS_EVENT[o.payload.to] ?? null;
}

// ---------------------------------------------------------------------------------------------
// SSRF protection
// ---------------------------------------------------------------------------------------------
export function isPrivateAddress(ip: string): boolean {
  if (ip.startsWith('::ffff:')) return isPrivateAddress(ip.slice(7));
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) || a >= 224;
  }
  if (net.isIPv6(ip)) {
    const l = ip.toLowerCase();
    return l === '::1' || l === '::' || l.startsWith('fc') || l.startsWith('fd') || l.startsWith('fe8') || l.startsWith('fe9') || l.startsWith('fea') || l.startsWith('feb');
  }
  return true;
}

export const allowPrivateTargets = () => !isProduction() && process.env.ALLOW_PRIVATE_WEBHOOK_TARGETS === 'true';

export async function assertSafeWebhookUrl(raw: string): Promise<URL> {
  let u: URL;
  try { u = new URL(raw); } catch { throw new HttpError(400, 'invalid_webhook_url', 'Webhook URL is not a valid URL.'); }
  if (u.username || u.password) throw new HttpError(400, 'invalid_webhook_url', 'Webhook URL must not contain credentials.');
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && allowPrivateTargets())) throw new HttpError(400, 'invalid_webhook_url', 'Webhook URL must use https.');
  if (allowPrivateTargets()) return u;
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const addrs = net.isIP(host) ? [host] : (await dns.lookup(host, { all: true }).catch(() => [])).map((a) => a.address);
  if (addrs.length === 0) throw new HttpError(400, 'invalid_webhook_url', 'Webhook host could not be resolved.');
  if (addrs.some(isPrivateAddress)) throw new HttpError(400, 'invalid_webhook_url', 'Webhook URL must point to a public address.');
  return u;
}

// ---------------------------------------------------------------------------------------------
// Endpoint management
// ---------------------------------------------------------------------------------------------
const MAX_ENDPOINTS = 10;
const newSecret = () => `whsec_${crypto.randomBytes(24).toString('hex')}`;

function validateEvents(events: string[] | undefined): string[] {
  const list = (events ?? []).filter((e) => e !== '*');
  const bad = list.filter((e) => !(MERCHANT_EVENTS as readonly string[]).includes(e));
  if (bad.length) throw new HttpError(400, 'invalid_events', `Unknown event type(s): ${bad.join(', ')}`);
  return list; // [] = all events
}

export const serializeEndpoint = (e: { id: string; url: string; description: string | null; events: string[]; isActive: boolean; disabledReason: string | null; consecutiveFailures: number; lastSuccessAt: Date | null; createdAt: Date }) => ({
  id: e.id, url: e.url, description: e.description, events: e.events.length ? e.events : ['*'], active: e.isActive,
  disabled_reason: e.disabledReason, consecutive_failures: e.consecutiveFailures, last_success_at: e.lastSuccessAt, created_at: e.createdAt,
});

const hostOf = (u: string) => { try { return new URL(u).host; } catch { return 'invalid'; } };

export async function createEndpoint(businessId: string, actorId: string | null, input: { url: string; events?: string[]; description?: string }, meta?: Partial<AuditMeta>) {
  await assertSafeWebhookUrl(input.url);
  const events = validateEvents(input.events);
  if ((await prisma.webhookEndpoint.count({ where: { businessId } })) >= MAX_ENDPOINTS) throw new HttpError(409, 'endpoint_limit', `At most ${MAX_ENDPOINTS} webhook endpoints per business.`);
  const secret = newSecret();
  const row = await prisma.$transaction(async (tx) => {
    const e = await tx.webhookEndpoint.create({ data: { businessId, url: input.url, events, description: input.description, secretEnc: encryptSecret(secret) } });
    await recordAudit(tx, { actorId, entityName: 'WebhookEndpoint', entityId: e.id, action: 'WEBHOOK_ENDPOINT_CREATED', newValues: { businessId, host: hostOf(input.url), events }, meta }); // host only: webhook URLs may carry secrets
    return e;
  });
  return { endpoint: row, secret }; // the signing secret is shown once, here
}

export async function updateEndpoint(businessId: string, id: string, actorId: string | null, patch: { url?: string; events?: string[]; description?: string | null; active?: boolean }, meta?: Partial<AuditMeta>) {
  const e = await prisma.webhookEndpoint.findFirst({ where: { id, businessId } });
  if (!e) throw notFound('Webhook endpoint');
  if (patch.url) await assertSafeWebhookUrl(patch.url);
  const data: Prisma.WebhookEndpointUpdateInput = {};
  if (patch.url) data.url = patch.url;
  if (patch.events) data.events = validateEvents(patch.events);
  if (patch.description !== undefined) data.description = patch.description;
  if (patch.active !== undefined) { data.isActive = patch.active; data.disabledAt = patch.active ? null : new Date(); data.disabledReason = patch.active ? null : 'disabled by merchant'; if (patch.active) data.consecutiveFailures = 0; }
  return prisma.$transaction(async (tx) => {
    const u = await tx.webhookEndpoint.update({ where: { id }, data });
    await recordAudit(tx, { actorId, entityName: 'WebhookEndpoint', entityId: id, action: 'WEBHOOK_ENDPOINT_UPDATED', newValues: { ...patch, ...(patch.url ? { url: undefined, host: hostOf(patch.url) } : {}) }, meta });
    return u;
  });
}

export async function deleteEndpoint(businessId: string, id: string, actorId: string | null, meta?: Partial<AuditMeta>) {
  const e = await prisma.webhookEndpoint.findFirst({ where: { id, businessId } });
  if (!e) throw notFound('Webhook endpoint');
  await prisma.$transaction(async (tx) => {
    await tx.webhookEndpoint.delete({ where: { id } });
    await recordAudit(tx, { actorId, entityName: 'WebhookEndpoint', entityId: id, action: 'WEBHOOK_ENDPOINT_DELETED', meta });
  });
}

export async function rotateSecret(businessId: string, id: string, actorId: string | null, meta?: Partial<AuditMeta>) {
  const e = await prisma.webhookEndpoint.findFirst({ where: { id, businessId } });
  if (!e) throw notFound('Webhook endpoint');
  const secret = newSecret();
  await prisma.$transaction(async (tx) => {
    await tx.webhookEndpoint.update({ where: { id }, data: { secretEnc: encryptSecret(secret) } });
    await recordAudit(tx, { actorId, entityName: 'WebhookEndpoint', entityId: id, action: 'WEBHOOK_SECRET_ROTATED', meta });
  });
  return secret;
}

/** Queues a synthetic event to one endpoint so merchants can test their receiver and signature check. */
export async function sendTestEvent(businessId: string, id: string) {
  const e = await prisma.webhookEndpoint.findFirst({ where: { id, businessId } });
  if (!e) throw notFound('Webhook endpoint');
  const evtId = `evt_${crypto.randomBytes(12).toString('hex')}`;
  const payload = { id: evtId, object: 'event', api_version: API_VERSION, created: new Date().toISOString(), type: 'webhook.test', data: { message: 'This is a test event from SwiftSend.' } };
  await prisma.$transaction(async (tx) => {
    await tx.webhookEvent.create({ data: { id: evtId, businessId, type: 'webhook.test', payload } });
    await tx.webhookDelivery.create({ data: { eventId: evtId, endpointId: id, businessId, nextAttemptAt: new Date() } });
  });
  schedule();
  return evtId;
}

// ---------------------------------------------------------------------------------------------
// Fan-out (outbox -> events -> per-endpoint deliveries)
// ---------------------------------------------------------------------------------------------
/**
 * Other durable consumers of the transactional outbox (for example the Shopify status sync) register here. They run INSIDE the fan-out
 * transaction, right after the row is claimed, so what they write is atomic with "this event has been processed": no event can be lost
 * between the claim and the consumer. They must only do small, idempotent writes (use createMany skipDuplicates, never a plain insert that can fail).
 */
export type OutboxRow = { id: string; type: string; deliveryId: string | null; businessId: string | null; payload: any };
type OutboxConsumer = (tx: Prisma.TransactionClient, row: OutboxRow) => Promise<void>;
const outboxConsumers: OutboxConsumer[] = [];
export const registerOutboxConsumer = (c: OutboxConsumer) => { if (!outboxConsumers.includes(c)) outboxConsumers.push(c); };

export async function fanoutOutbox(limit = 100): Promise<number> {
  const rows = await prisma.outboxEvent.findMany({ where: { processedAt: null }, orderBy: { createdAt: 'asc' }, take: limit });
  let made = 0;
  for (const o of rows) {
    try {
      await prisma.$transaction(async (tx) => {
        const claimed = await tx.outboxEvent.updateMany({ where: { id: o.id, processedAt: null }, data: { processedAt: new Date() } });
        if (claimed.count !== 1) return; // another worker has it
        for (const consume of outboxConsumers) await consume(tx, o as OutboxRow);
        const type = eventTypeFor(o);
        if (!type || !o.businessId || !o.deliveryId) return;
        const d = await tx.delivery.findUnique({ where: { id: o.deliveryId }, include: deliveryInclude });
        if (!d) return;
        const endpoints = (await tx.webhookEndpoint.findMany({ where: { businessId: o.businessId, isActive: true } })).filter((e) => e.createdAt <= o.createdAt && (e.events.length === 0 || e.events.includes(type)));
        const evtId = `evt_${crypto.randomBytes(12).toString('hex')}`;
        const p = o.payload as any;
        const payload = {
          id: evtId, object: 'event', api_version: API_VERSION, created: p.at ?? o.createdAt.toISOString(), type,
          data: { delivery: publicDelivery(d), status: type === 'delivery.created' ? 'draft' : String(p.to ?? '').toLowerCase(), previous_status: p.from ? String(p.from).toLowerCase() : null },
        };
        await tx.webhookEvent.create({ data: { id: evtId, businessId: o.businessId, type, deliveryId: o.deliveryId, payload: payload as Prisma.InputJsonValue, outboxId: o.id, createdAt: new Date(p.at ?? Date.now()) } });
        for (const e of endpoints) await tx.webhookDelivery.create({ data: { eventId: evtId, endpointId: e.id, businessId: o.businessId, nextAttemptAt: new Date() } });
        made++;
      });
    } catch (e) { console.error('[webhooks] fanout failed', e); }
  }
  return made;
}

// ---------------------------------------------------------------------------------------------
// Delivery with retries
// ---------------------------------------------------------------------------------------------
const DEFAULT_SCHEDULE_S = [10, 60, 300, 1800, 7200, 21600]; // after failed attempt 1..6; the 7th failure is final
const schedule_s = () => (process.env.WEBHOOK_RETRY_SCHEDULE_SECONDS ? process.env.WEBHOOK_RETRY_SCHEDULE_SECONDS.split(',').map(Number) : DEFAULT_SCHEDULE_S);
const MAX_ATTEMPTS = () => schedule_s().length + 1;
const DISABLE_AFTER_FAILURES = 25;
const TIMEOUT_MS = 8000;

export async function deliverDueWebhooks(limit = 25): Promise<number> {
  const now = new Date(Date.now() + 1000); // small grace so rows stamped moments ago are never skipped by clock rounding
  const due = await prisma.webhookDelivery.findMany({
    where: { status: 'PENDING', nextAttemptAt: { lte: now }, endpoint: { isActive: true } },
    orderBy: { nextAttemptAt: 'asc' }, take: limit, include: { event: true, endpoint: true },
  });
  let sent = 0;
  const attempt = async (d: (typeof due)[number]) => {
    // claim with compare-and-set on `attempts`; the lease pushes nextAttemptAt out so no other worker repeats it
    const claim = await prisma.webhookDelivery.updateMany({
      where: { id: d.id, status: 'PENDING', attempts: d.attempts, nextAttemptAt: { lte: now } },
      data: { attempts: { increment: 1 }, nextAttemptAt: new Date(Date.now() + 60_000) },
    });
    if (claim.count !== 1) return;
    const attemptNo = d.attempts + 1;
    const body = JSON.stringify(d.event.payload);
    const started = Date.now();
    let statusCode: number | null = null;
    let error: string | null = null;
    let snippet: string | null = null;
    try {
      const url = await assertSafeWebhookUrl(d.endpoint.url); // re-checked on every attempt (DNS may change)
      const res = await fetch(url, {
        method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: {
          'content-type': 'application/json', 'user-agent': 'SwiftSend-Webhooks/1.0',
          [SIGNATURE_HEADER]: signWebhook(decryptSecret(d.endpoint.secretEnc), body),
          'x-swiftsend-event': d.event.type, 'x-swiftsend-event-id': d.event.id, 'x-swiftsend-delivery-attempt': String(attemptNo),
        },
        body,
      });
      statusCode = res.status;
      snippet = (await res.text().catch(() => '')).slice(0, 300);
    } catch (e) {
      error = (e as Error).message.slice(0, 300);
    }
    const ok = statusCode != null && statusCode >= 200 && statusCode < 300;
    const durationMs = Date.now() - started;
    await prisma.$transaction(async (tx) => {
      await tx.webhookAttempt.create({ data: { deliveryId: d.id, attemptNumber: attemptNo, statusCode, durationMs, error, responseSnippet: snippet } });
      if (ok) {
        await tx.webhookDelivery.update({ where: { id: d.id }, data: { status: 'SUCCESS', deliveredAt: new Date(), lastStatusCode: statusCode, lastError: null, lastAttemptAt: new Date() } });
        await tx.webhookEndpoint.update({ where: { id: d.endpointId }, data: { lastSuccessAt: new Date(), consecutiveFailures: 0 } });
        return;
      }
      const dead = attemptNo >= MAX_ATTEMPTS();
      await tx.webhookDelivery.update({
        where: { id: d.id },
        data: { status: dead ? 'DEAD' : 'PENDING', lastStatusCode: statusCode, lastError: error ?? `HTTP ${statusCode}`, lastAttemptAt: new Date(), nextAttemptAt: dead ? new Date() : new Date(Date.now() + (schedule_s()[attemptNo - 1] ?? 21600) * 1000) },
      });
      const ep = await tx.webhookEndpoint.update({ where: { id: d.endpointId }, data: { consecutiveFailures: { increment: 1 } } });
      if (ep.isActive && ep.consecutiveFailures >= DISABLE_AFTER_FAILURES) {
        await tx.webhookEndpoint.update({ where: { id: d.endpointId }, data: { isActive: false, disabledAt: new Date(), disabledReason: `disabled after ${DISABLE_AFTER_FAILURES} consecutive failures` } });
        await recordAudit(tx, { entityName: 'WebhookEndpoint', entityId: d.endpointId, action: 'WEBHOOK_ENDPOINT_AUTO_DISABLED' });
      }
    });
    sent++;
  };
  // Events of one endpoint are sent strictly in order (they are sorted by due time); different endpoints in parallel.
  const byEndpoint = new Map<string, typeof due>();
  for (const d of due) byEndpoint.set(d.endpointId, [...(byEndpoint.get(d.endpointId) ?? []), d]);
  await Promise.all([...byEndpoint.values()].map(async (list) => { for (const d of list) await attempt(d); }));
  return sent;
}

/** Re-sends an event (all its endpoints, or one) with a fresh retry budget. History of earlier attempts is kept. */
export async function replayEvent(businessId: string, eventId: string, endpointId?: string, actorId?: string | null, meta?: Partial<AuditMeta>) {
  const event = await prisma.webhookEvent.findFirst({ where: { id: eventId, businessId } });
  if (!event) throw notFound('Webhook event');
  const r = await prisma.webhookDelivery.updateMany({
    where: { eventId, businessId, ...(endpointId ? { endpointId } : {}), endpoint: { isActive: true } },
    data: { status: 'PENDING', attempts: 0, nextAttemptAt: new Date(), lastError: null },
  });
  await prisma.$transaction((tx) => recordAudit(tx, { actorId, entityName: 'WebhookEvent', entityId: eventId, action: 'WEBHOOK_EVENT_REPLAYED', newValues: { endpointId, count: r.count }, meta }));
  schedule();
  return r.count;
}

export async function listEvents(businessId: string, q: { limit: number; cursor?: string; deliveryId?: string; type?: string }) {
  const rows = await prisma.webhookEvent.findMany({
    where: { businessId, ...(q.deliveryId ? { deliveryId: q.deliveryId } : {}), ...(q.type ? { type: q.type } : {}) },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: q.limit + 1, ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
    include: { deliveries: { include: { attemptLogs: { orderBy: { attemptNumber: 'asc' } } } } },
  });
  const page = rows.slice(0, q.limit);
  return {
    data: page.map((e) => ({
      id: e.id, type: e.type, delivery_id: e.deliveryId, created_at: e.createdAt.toISOString(), payload: e.payload,
      deliveries: e.deliveries.map((d) => ({
        id: d.id, endpoint_id: d.endpointId, status: d.status.toLowerCase(), attempts: d.attempts, last_status_code: d.lastStatusCode, last_error: d.lastError, delivered_at: d.deliveredAt?.toISOString() ?? null,
        attempt_log: d.attemptLogs.map((a) => ({ attempt: a.attemptNumber, status_code: a.statusCode, duration_ms: a.durationMs, error: a.error, at: a.createdAt.toISOString() })),
      })),
    })),
    nextCursor: rows.length > q.limit ? page[page.length - 1].id : null,
  };
}

// ---------------------------------------------------------------------------------------------
// Scheduling
// ---------------------------------------------------------------------------------------------
let pending: NodeJS.Timeout | null = null;
let running = false;

/** Debounced "process now": status changes trigger delivery within milliseconds instead of waiting for the next tick. */
function schedule() {
  if (pending || process.env.NODE_ENV === 'test') return; // tests drive processing explicitly via processWebhooksNow()
  pending = setTimeout(async () => {
    pending = null;
    if (running) return;
    running = true;
    try { await processWebhooksNow(); } catch (e) { console.error('[webhooks]', e); } finally { running = false; }
  }, 30);
  pending.unref();
}

/** Fans out and delivers until there is nothing left to do (bounded), so a burst is drained in one pass. */
export async function processWebhooksNow() {
  let events = 0, deliveries = 0;
  for (let round = 0; round < 25; round++) {
    const e = await fanoutOutbox(200);
    const d = await deliverDueWebhooks(100);
    events += e; deliveries += d;
    if (e === 0 && d === 0) break;
  }
  return { events, deliveries };
}

export function startWebhookDispatcher() {
  domainEvents.subscribe('delivery.status_changed', () => schedule());
}
