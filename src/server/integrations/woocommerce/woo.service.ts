// WooCommerce integration service. Like the Shopify one it is an ADAPTER LAYER: every delivery is created and cancelled through the merchant
// facade (modules/merchant/merchant.service), so quote/price/wallet/state-machine/ownership rules apply unchanged and nothing here is a
// parallel state machine. WooCommerce state lives only in the Woo* tables.
//
// How WooCommerce differs from Shopify, and what that means here
//   * self-hosted, no central app: the merchant brings REST API keys (read/write). Keys AND a per-connection webhook secret are encrypted at rest.
//   * the store URL is merchant-chosen => SSRF guard on every call (siteUrl.ts + wooClient.ts).
//   * webhooks are routed by connection id in the URL and authenticated by that connection's own secret, so a signature for one store can never
//     be accepted for another, and unauthenticated traffic never creates a row.
//   * WooCommerce sends no event id stable across its retries and no timestamp header => de-duplicate on the body hash, refuse bodies whose
//     order was modified more than 3 days ago, and rely on order-level idempotency (external reference) for everything else.
//   * no fulfilment API => outbound is a tracking note (+ meta) at pickup and a delivered note + "completed" status at delivery.
// A failed or slow store can only ever affect Woo* rows; it never changes a SwiftSend delivery.
import crypto from 'crypto';
import { Prisma } from '@prisma/client';
import { prisma, Tx } from '../../db/prisma';
import { recordAudit } from '../../audit/auditService';
import { AuditMeta, HttpError } from '../../http/errors';
import { decryptSecret, encryptSecret } from '../../config/secretBox';
import { publicAppUrl } from '../../config/env';
import { loadAuthUser } from '../../auth/authContext';
import { InvalidTransitionError } from '../../domain/delivery/deliveryStateMachine';
import { cancelMerchantDelivery, createMerchantDelivery } from '../../modules/merchant/merchant.service';
import type { MerchantPrincipal } from '../../modules/merchant/apiKeys';
import { registerOutboxConsumer } from '../../modules/webhooks/outbound';
import { LAGOS_ZONES } from '../../../constants/lagosZones';
import { inLagos } from '../adapters/lagos';
import { ACCEPTED_TOPICS, WEBHOOK_TOPICS, webhookAddress } from './config';
import { newWebhookSecret, verifyWooSignature } from './hmac';
import { normalizeSiteUrl, siteKey } from './siteUrl';
import { WooApiError, WooCredentials, wooRequest } from './wooClient';
import { STATUS_RANK, STATUS_TO_WOO, WooMappingContext, classifyStatus, mapOrder, noteFor, wooOrderSchema } from './woo.adapter';

const sha256 = (s: string | Buffer) => crypto.createHash('sha256').update(s).digest('hex');
const inSec = (s: number) => new Date(Date.now() + s * 1000);
const KICK = () => process.env.NODE_ENV !== 'test'; // in tests the workers are driven explicitly

export const RECEIPT_RETRY_S = [30, 120, 600, 1800, 7200]; // after failed attempt 1..5; the 6th failure is final
export const MAX_RECEIPT_ATTEMPTS = RECEIPT_RETRY_S.length + 1;
export const SYNC_RETRY_S = [30, 120, 600, 1800, 7200, 21600, 43200];
export const MAX_SYNC_ATTEMPTS = SYNC_RETRY_S.length + 1;
export const SYNC_MAX_AGE_MS = 48 * 3600_000;
export const WEBHOOK_MAX_AGE_MS = 3 * 24 * 3600_000; // WooCommerce retries within hours; an order last modified longer ago than this is a replay

type Conn = Awaited<ReturnType<typeof prisma.wooConnection.findFirstOrThrow>>;
export interface Actor { id: string | null; businessId?: string | null }

const audit = (db: Tx, e: { actorId: string | null; entity: string; id: string; action: string; newValues?: unknown; oldValues?: unknown; metadata?: unknown; meta?: Partial<AuditMeta> }) =>
  recordAudit(db, { actorId: e.actorId, entityName: e.entity, entityId: e.id, action: e.action, newValues: e.newValues, oldValues: e.oldValues, metadata: e.metadata, meta: e.meta });
const credsOf = (c: Pick<Conn, 'siteUrl' | 'consumerKeyEnc' | 'consumerSecretEnc'>): WooCredentials => ({ siteUrl: c.siteUrl, consumerKeyEnc: c.consumerKeyEnc, consumerSecretEnc: c.consumerSecretEnc });
const keyOf = (siteUrl: string) => siteKey(siteUrl, sha256);

// ---------------------------------------------------------------------------------------------
// Serialization (NEVER includes keys, secrets or their encrypted forms; counts are operational)
// ---------------------------------------------------------------------------------------------
export function serializeConnection(c: Conn, counts?: { receipts?: Record<string, number>; jobs?: Record<string, number> }) {
  const hooks = (c.webhookIds ?? {}) as Record<string, unknown>;
  return {
    id: c.id, businessId: c.businessId, siteUrl: c.siteUrl, status: c.status, mode: c.mode, shippingMatch: c.shippingMatch, syncEnabled: c.syncEnabled,
    completeOnDelivery: c.completeOnDelivery, defaultWeightKg: c.defaultWeightKg,
    pickup: { address: c.pickupAddress, lat: c.pickupLat, lng: c.pickupLng, zone: c.pickupZone, contactName: c.pickupContactName, contactPhone: c.pickupContactPhone },
    installedAt: c.installedAt, lastWebhookAt: c.lastWebhookAt, lastVerifiedAt: c.lastVerifiedAt, pausedUntil: c.pausedUntil && c.pausedUntil > new Date() ? c.pausedUntil : null,
    disconnectedAt: c.disconnectedAt, disconnectReason: c.disconnectReason,
    webhooks: { registered: WEBHOOK_TOPICS.filter((t) => hooks[t] != null), missing: WEBHOOK_TOPICS.filter((t) => hooks[t] == null) },
    hasCredentials: !!c.consumerKeyEnc && !!c.consumerSecretEnc, // a boolean: no key or secret is ever exposed
    ...(counts ? { counts } : {}),
  };
}

export async function connectionCounts(connectionId: string) {
  // sequential on purpose: list endpoints call this per row
  const r = await prisma.wooWebhookReceipt.groupBy({ by: ['status'], where: { connectionId }, _count: true });
  const j = await prisma.wooSyncJob.groupBy({ by: ['status'], where: { link: { connectionId } }, _count: true });
  return { receipts: Object.fromEntries(r.map((x) => [x.status, x._count])), jobs: Object.fromEntries(j.map((x) => [x.status, x._count])) };
}

export async function withCounts<T extends { id: string }>(rows: T[]): Promise<Array<{ row: T; counts: Awaited<ReturnType<typeof connectionCounts>> }>> {
  const out: Array<{ row: T; counts: Awaited<ReturnType<typeof connectionCounts>> }> = [];
  for (const row of rows) out.push({ row, counts: await connectionCounts(row.id) });
  return out;
}

// ---------------------------------------------------------------------------------------------
// Connect (merchant pastes REST API keys; we verify them before storing anything)
// ---------------------------------------------------------------------------------------------
// Connect and verify make OUTBOUND requests to a merchant-chosen host (up to 20 s each), so they are rate limited per business to stop the
// dashboard being used as a request amplifier. In-memory like the auth limiter (a restart resets it; multi-instance sharing is Stage 8 territory).
export const OUTBOUND_ACTION_LIMIT = { max: 30, windowMs: 10 * 60_000 };
const outboundActions = new Map<string, number[]>();
export const resetOutboundActionLimiter = () => outboundActions.clear();
function limitOutboundActions(businessId: string) {
  const now = Date.now(); const recent = (outboundActions.get(businessId) ?? []).filter((t) => now - t < OUTBOUND_ACTION_LIMIT.windowMs);
  if (recent.length >= OUTBOUND_ACTION_LIMIT.max) throw new HttpError(429, 'too_many_requests', 'Too many store connection attempts. Try again in a few minutes.');
  recent.push(now); outboundActions.set(businessId, recent);
}

function connectError(e: unknown): HttpError {
  if (e instanceof WooApiError) {
    switch (e.kind) {
      case 'auth': return new HttpError(400, 'credentials_rejected', 'The store rejected these API keys. Check the consumer key and secret.');
      case 'forbidden': return new HttpError(400, 'key_lacks_permission', 'The store refused the request. The API key needs Read/Write permission and no security plugin may block it.');
      case 'blocked': return new HttpError(400, 'store_not_allowed', e.message);
      case 'network': return new HttpError(502, 'store_unreachable', 'The store could not be reached. Check the address and that the site is online.');
      case 'rate': return new HttpError(429, 'store_rate_limited', 'The store is rate limiting requests. Try again in a minute.');
      case 'notfound': case 'server': return new HttpError(502, 'store_api_unavailable', e.message);
      default: return new HttpError(400, 'store_rejected', e.message);
    }
  }
  return e as HttpError;
}

export async function connect(actor: { id: string; businessId: string }, input: { siteUrl: unknown; consumerKey: unknown; consumerSecret: unknown }, meta: Partial<AuditMeta>) {
  limitOutboundActions(actor.businessId);
  const site = normalizeSiteUrl(input.siteUrl);
  if (!site) throw new HttpError(400, 'invalid_site_url', 'Enter the https address of your store, for example https://shop.example.com.');
  const ck = typeof input.consumerKey === 'string' ? input.consumerKey.trim() : ''; const cs = typeof input.consumerSecret === 'string' ? input.consumerSecret.trim() : '';
  if (!/^ck_[A-Za-z0-9]{8,80}$/.test(ck) || !/^cs_[A-Za-z0-9]{8,80}$/.test(cs)) throw new HttpError(400, 'invalid_credentials_format', 'WooCommerce keys look like ck_… (consumer key) and cs_… (consumer secret).');
  if (await prisma.wooConnection.findFirst({ where: { siteUrl: site, status: 'ACTIVE', businessId: { not: actor.businessId } }, select: { id: true } })) {
    throw new HttpError(409, 'store_already_connected', 'This store is already connected to a SwiftSend business.'); // (does not say which)
  }
  const keys = { consumerKeyEnc: encryptSecret(ck), consumerSecretEnc: encryptSecret(cs) };
  // verify BEFORE anything is stored: a read proves the keys work and the REST API is reachable (this is also where the SSRF guard first applies)
  try { await wooRequest(credsOf({ siteUrl: site, ...keys }), 'GET', '/orders?per_page=1'); } catch (e) { throw connectError(e); }

  const webhookSecret = newWebhookSecret();
  let conn: Conn; let reinstall = false;
  try {
    conn = await prisma.$transaction(async (tx) => {
      const existing = await tx.wooConnection.findFirst({ where: { businessId: actor.businessId, siteUrl: site }, orderBy: { createdAt: 'desc' } });
      reinstall = !!existing;
      const data = { status: 'ACTIVE' as const, ...keys, webhookSecretEnc: encryptSecret(webhookSecret), installedAt: new Date(), disconnectedAt: null, disconnectReason: null, pausedUntil: null, webhookIds: Prisma.DbNull };
      const c = existing
        ? await tx.wooConnection.update({ where: { id: existing.id }, data })
        : await tx.wooConnection.create({ data: { businessId: actor.businessId, siteUrl: site, createdByUserId: actor.id, ...data } });
      await audit(tx, { actorId: actor.id, entity: 'WooConnection', id: c.id, action: 'WOO_CONNECTED', newValues: { site, reinstall: !!existing }, meta });
      return c;
    });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new HttpError(409, 'store_already_connected', 'This store is already connected to a SwiftSend business.');
    throw e;
  }
  const webhookError = await registerWebhooks(conn).then(() => null, (e) => connectError(e).message);
  return { connection: serializeConnection(await prisma.wooConnection.findUniqueOrThrow({ where: { id: conn.id } })), webhookError, reinstall };
}

/** Our webhooks on the store, found by delivery URL (robust to lost ids and to a reconnect that changed the secret). */
async function ownWebhooks(conn: Conn): Promise<Array<{ id: number; topic: string; status: string }>> {
  const r = await wooRequest(credsOf(conn), 'GET', '/webhooks?per_page=100&status=all');
  const url = webhookAddress(conn.id);
  return (Array.isArray(r.json) ? r.json : []).filter((w: any) => w?.delivery_url === url).map((w: any) => ({ id: w.id, topic: String(w.topic), status: String(w.status) }));
}

/** Removes any stale subscription of ours (an old secret would make its signatures fail), then creates one per topic with this connection's secret. */
export async function registerWebhooks(conn: Conn): Promise<void> {
  const secret = conn.webhookSecretEnc ? decryptSecret(conn.webhookSecretEnc) : null;
  if (!secret) throw new HttpError(409, 'no_webhook_secret', 'The connection has no webhook secret.');
  for (const w of await ownWebhooks(conn)) await wooRequest(credsOf(conn), 'DELETE', `/webhooks/${w.id}?force=true`).catch(() => {});
  const ids: Record<string, number> = {};
  for (const topic of WEBHOOK_TOPICS) {
    const r = await wooRequest(credsOf(conn), 'POST', '/webhooks', { name: `SwiftSend ${topic}`, topic, delivery_url: webhookAddress(conn.id), secret, status: 'active' });
    ids[topic] = r.json?.id;
  }
  await prisma.wooConnection.update({ where: { id: conn.id }, data: { webhookIds: ids as Prisma.InputJsonValue } });
}

async function unregisterWebhooks(conn: Conn) {
  try { for (const w of await ownWebhooks(conn)) await wooRequest(credsOf(conn), 'DELETE', `/webhooks/${w.id}?force=true`).catch(() => {}); } catch { /* best effort: the store may be gone or the keys revoked */ }
}

/** Health check + repair: re-activates webhooks the store disabled after failed deliveries and recreates missing ones. */
export async function verifyConnection(connectionId: string, actor: Actor, meta: Partial<AuditMeta>, opts: { businessId?: string } = {}) {
  const conn = await prisma.wooConnection.findFirst({ where: { id: connectionId, ...(opts.businessId ? { businessId: opts.businessId } : {}) } });
  if (!conn) throw new HttpError(404, 'not_found', 'Connection not found.');
  if (conn.status !== 'ACTIVE') throw new HttpError(409, 'not_active', 'Reconnect the store first.');
  limitOutboundActions(conn.businessId);
  const report: { webhooksReactivated: string[]; webhooksRecreated: string[] } = { webhooksReactivated: [], webhooksRecreated: [] };
  try {
    const have = await ownWebhooks(conn); const ids: Record<string, number> = {};
    for (const topic of WEBHOOK_TOPICS) {
      const w = have.find((x) => x.topic === topic);
      if (w && w.status === 'active') { ids[topic] = w.id; continue; }
      if (w) { await wooRequest(credsOf(conn), 'PUT', `/webhooks/${w.id}`, { status: 'active' }); ids[topic] = w.id; report.webhooksReactivated.push(topic); continue; }
      const secret = decryptSecret(conn.webhookSecretEnc!);
      const r = await wooRequest(credsOf(conn), 'POST', '/webhooks', { name: `SwiftSend ${topic}`, topic, delivery_url: webhookAddress(conn.id), secret, status: 'active' });
      ids[topic] = r.json?.id; report.webhooksRecreated.push(topic);
    }
    await prisma.$transaction(async (tx) => {
      await tx.wooConnection.update({ where: { id: conn.id }, data: { webhookIds: ids as Prisma.InputJsonValue, lastVerifiedAt: new Date() } });
      await audit(tx, { actorId: actor.id, entity: 'WooConnection', id: conn.id, action: 'WOO_VERIFIED', newValues: report, meta });
    });
  } catch (e) {
    if (e instanceof WooApiError && e.kind === 'auth') await disconnect(conn.id, { id: null }, 'The store rejected our API keys', meta, { revoked: true }).catch(() => {});
    throw connectError(e);
  }
  return { connection: serializeConnection(await prisma.wooConnection.findUniqueOrThrow({ where: { id: conn.id } })), ...report };
}

// ---------------------------------------------------------------------------------------------
// Disconnect / revoke
// ---------------------------------------------------------------------------------------------
export async function disconnect(connectionId: string, actor: Actor, reason: string, meta: Partial<AuditMeta>, opts: { revoked?: boolean; businessId?: string } = {}) {
  const conn = await prisma.wooConnection.findFirst({ where: { id: connectionId, ...(opts.businessId ? { businessId: opts.businessId } : {}) } });
  if (!conn) throw new HttpError(404, 'not_found', 'Connection not found.');
  if (conn.status !== 'ACTIVE') return serializeConnection(conn);
  if (!opts.revoked) await unregisterWebhooks(conn); // needs the keys, so before they are wiped
  const next = await prisma.$transaction(async (tx) => {
    const u = await tx.wooConnection.updateMany({ where: { id: conn.id, status: 'ACTIVE' }, data: { status: opts.revoked ? 'REVOKED' : 'DISCONNECTED', consumerKeyEnc: null, consumerSecretEnc: null, webhookSecretEnc: null, webhookIds: Prisma.DbNull, disconnectedAt: new Date(), disconnectReason: reason.slice(0, 200) } });
    if (u.count === 1) {
      await tx.wooSyncJob.updateMany({ where: { link: { connectionId: conn.id }, status: { in: ['PENDING', 'RETRY'] } }, data: { status: 'SKIPPED', lastError: 'connection ended' } });
      await audit(tx, { actorId: actor.id, entity: 'WooConnection', id: conn.id, action: opts.revoked ? 'WOO_REVOKED' : 'WOO_DISCONNECTED', newValues: { site: conn.siteUrl, reason }, metadata: actor.id ? undefined : { source: 'system' }, meta });
    }
    return tx.wooConnection.findUniqueOrThrow({ where: { id: conn.id } });
  });
  return serializeConnection(next);
}

// ---------------------------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------------------------
export interface SettingsPatch {
  mode?: 'SWIFTSEND_SHIPPING_ONLY' | 'ALL_PAID'; shippingMatch?: string; syncEnabled?: boolean; completeOnDelivery?: boolean; defaultWeightKg?: number;
  pickup?: { address?: string; lat?: number; lng?: number; zone?: string | null; contactName?: string | null; contactPhone?: string | null };
}

export async function updateSettings(connectionId: string, businessId: string, actor: Actor, patch: SettingsPatch, meta: Partial<AuditMeta>) {
  const conn = await prisma.wooConnection.findFirst({ where: { id: connectionId, businessId } });
  if (!conn) throw new HttpError(404, 'not_found', 'Connection not found.');
  const data: Prisma.WooConnectionUpdateInput = {};
  const p = patch.pickup;
  if (p) {
    const lat = p.lat ?? conn.pickupLat, lng = p.lng ?? conn.pickupLng;
    if ((p.lat !== undefined || p.lng !== undefined) && (lat == null || lng == null || !inLagos(lat, lng))) throw new HttpError(400, 'invalid_pickup', 'The pickup location must be inside the Lagos service area.');
    if (p.zone && !LAGOS_ZONES.some((z) => z.name === p.zone || z.id === p.zone)) throw new HttpError(400, 'invalid_pickup', 'Unknown pickup zone.');
    if (p.address !== undefined) data.pickupAddress = p.address; if (p.lat !== undefined) data.pickupLat = p.lat; if (p.lng !== undefined) data.pickupLng = p.lng;
    if (p.zone !== undefined) data.pickupZone = p.zone; if (p.contactName !== undefined) data.pickupContactName = p.contactName; if (p.contactPhone !== undefined) data.pickupContactPhone = p.contactPhone;
  }
  if (patch.mode) data.mode = patch.mode; if (patch.shippingMatch !== undefined) data.shippingMatch = patch.shippingMatch;
  if (patch.syncEnabled !== undefined) data.syncEnabled = patch.syncEnabled; if (patch.completeOnDelivery !== undefined) data.completeOnDelivery = patch.completeOnDelivery;
  if (patch.defaultWeightKg !== undefined) { if (!(patch.defaultWeightKg >= 0.1 && patch.defaultWeightKg <= 100)) throw new HttpError(400, 'invalid_weight', 'The default parcel weight must be between 0.1 and 100 kg.'); data.defaultWeightKg = patch.defaultWeightKg; }
  if (!Object.keys(data).length) return serializeConnection(conn);
  const u = await prisma.$transaction(async (tx) => {
    const r = await tx.wooConnection.update({ where: { id: conn.id }, data });
    await audit(tx, { actorId: actor.id, entity: 'WooConnection', id: conn.id, action: 'WOO_SETTINGS_CHANGED', newValues: { fields: Object.keys(data) }, meta });
    return r;
  });
  return serializeConnection(u);
}

// ---------------------------------------------------------------------------------------------
// Inbound webhooks: verify (per-connection secret), de-duplicate, store, acknowledge
// ---------------------------------------------------------------------------------------------
export interface WebhookResult { status: number; body: Record<string, unknown> }
const h1 = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function receiveWebhook(connectionId: string, raw: Buffer | undefined, headers: Record<string, string | string[] | undefined>): Promise<WebhookResult> {
  // 1. authenticity of the RAW body against THIS connection's secret. An unknown id, an inactive connection and a wrong signature are all the same 401,
  //    and nothing below runs (nothing is stored) for a request the store did not sign.
  const conn = UUID_RE.test(connectionId) ? await prisma.wooConnection.findFirst({ where: { id: connectionId, status: 'ACTIVE', webhookSecretEnc: { not: null } } }) : null;
  const secret = conn?.webhookSecretEnc ? decryptSecret(conn.webhookSecretEnc) : undefined;
  if (!conn || !verifyWooSignature(secret, raw, headers['x-wc-webhook-signature'])) return { status: 401, body: { error: 'invalid_signature' } };
  const body = raw!;
  await prisma.wooConnection.update({ where: { id: conn.id }, data: { lastWebhookAt: new Date() } }).catch(() => {});

  // WooCommerce pings a new webhook with a form-encoded "webhook_id=<n>" body (signed). Acknowledge it; it is not an event.
  if (/^webhook_id=\d+$/.test(body.toString('utf8').trim())) return { status: 200, body: { received: true, ping: true } };

  const topic = (h1(headers['x-wc-webhook-topic']) ?? '').slice(0, 60);
  if (!topic) return { status: 400, body: { error: 'invalid_headers' } };
  let payload: any; let malformed = false;
  try { payload = JSON.parse(body.toString('utf8')); } catch { malformed = true; }

  // 2. replay window: no timestamp header exists, so use the order's own modification time (UTC). A captured body older than the window is refused.
  const modified = typeof payload?.date_modified_gmt === 'string' ? Date.parse(`${payload.date_modified_gmt.replace(/Z$/, '')}Z`) : NaN;
  if (Number.isFinite(modified) && (Date.now() - modified > WEBHOOK_MAX_AGE_MS || modified - Date.now() > 10 * 60_000)) return { status: 401, body: { error: 'stale_webhook' } };

  let status: 'RECEIVED' | 'IGNORED' = 'RECEIVED'; let summary: Record<string, unknown> | undefined;
  if (malformed) { status = 'IGNORED'; summary = { reason: 'malformed_json' }; }
  else if (!ACCEPTED_TOPICS.includes(topic)) { status = 'IGNORED'; summary = { reason: 'unsupported_topic' }; }

  try {
    const r = await prisma.wooWebhookReceipt.create({
      data: {
        connectionId: conn.id, businessId: conn.businessId, dedupeKey: sha256(body), wcDeliveryId: h1(headers['x-wc-webhook-delivery-id'])?.slice(0, 100), topic, status,
        payload: status === 'RECEIVED' ? (payload as Prisma.InputJsonValue) : undefined, summary: summary as Prisma.InputJsonValue | undefined,
        wooOrderId: payload && typeof payload === 'object' && payload.id != null ? String(payload.id).slice(0, 30) : undefined, processedAt: status === 'IGNORED' ? new Date() : undefined,
      },
    });
    if (status === 'RECEIVED' && KICK()) setImmediate(() => { processDueReceipts().catch((e) => console.error('[woocommerce] receipts', e)); });
    return { status: 200, body: { received: true, id: r.id } };
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') return { status: 200, body: { received: true, duplicate: true } }; // a retry or a replay of an identical body
    throw e;
  }
}

// ---------------------------------------------------------------------------------------------
// Receipt processing (durable, resumable)
// ---------------------------------------------------------------------------------------------
type Outcome = { status: 'DONE' | 'IGNORED' | 'NEEDS_ATTENTION'; summary?: Record<string, unknown>; error?: string } | { status: 'RETRY'; error: string; giveUpAs?: 'DEAD' | 'NEEDS_ATTENTION'; summary?: Record<string, unknown> };
type Receipt = Awaited<ReturnType<typeof prisma.wooWebhookReceipt.findFirstOrThrow>>;

export async function principalFor(conn: { id: string; businessId: string }): Promise<MerchantPrincipal> {
  const business = await prisma.business.findFirst({ where: { id: conn.businessId, isDeleted: false } });
  const owner = business ? await loadAuthUser(business.userId) : null;
  if (!business || !owner) throw new HttpError(403, 'account_inactive', 'The business account is not active.');
  const apiKeyId = `woocommerce:${conn.id}`; // integration identity recorded on deliveries/audit instead of an API key
  return { businessId: business.id, apiKeyId, scopes: ['deliveries:read', 'deliveries:write'], actor: { ...owner, businessId: business.id, apiKeyId } };
}

const ctxOf = (c: Conn): WooMappingContext => ({
  siteUrl: c.siteUrl, siteKey: keyOf(c.siteUrl), mode: c.mode, shippingMatch: c.shippingMatch, defaultWeightKg: c.defaultWeightKg,
  pickup: { address: c.pickupAddress, lat: c.pickupLat, lng: c.pickupLng, zone: c.pickupZone, contactName: c.pickupContactName, contactPhone: c.pickupContactPhone },
});

const TERMINAL = ['DELIVERED', 'CANCELLED', 'FAILED', 'RETURNED'];

async function handleOrderEvent(r: Receipt, meta: Partial<AuditMeta>): Promise<Outcome> {
  const conn = await prisma.wooConnection.findUnique({ where: { id: r.connectionId } });
  if (!conn || conn.status !== 'ACTIVE') return { status: 'IGNORED', summary: { reason: 'connection_inactive' } };
  const parsed = wooOrderSchema.safeParse(r.payload);
  if (!parsed.success) return { status: 'NEEDS_ATTENTION', error: 'invalid_order_payload', summary: { reason: 'invalid_order_payload', fields: parsed.error.issues.slice(0, 5).map((i) => i.path.join('.')) } };
  const order = parsed.data;
  const link = await prisma.wooOrderLink.findUnique({ where: { connectionId_wooOrderId: { connectionId: conn.id, wooOrderId: order.id } } });
  const kind = classifyStatus(order.status);

  if (kind === 'cancelled') return link ? cancelThroughEngine(conn, link, meta) : { status: 'IGNORED', summary: { reason: 'not_a_swiftsend_order', orderNumber: order.number } };
  if (kind === 'refunded') {
    // A store refund NEVER triggers a SwiftSend refund or cancellation by itself. If a delivery is still live, a person decides.
    if (!link) return { status: 'IGNORED', summary: { reason: 'refunded', orderNumber: order.number } };
    const d = await prisma.delivery.findUnique({ where: { id: link.deliveryId }, select: { status: true } });
    if (d && !TERMINAL.includes(d.status)) return { status: 'NEEDS_ATTENTION', error: 'order_refunded_in_store', summary: { reason: 'order_refunded_in_store', deliveryStatus: d.status.toLowerCase(), deliveryId: link.deliveryId } };
    return { status: 'DONE', summary: { linked: true, deliveryId: link.deliveryId } };
  }
  if (link) return { status: 'DONE', summary: { duplicate: true, orderNumber: order.number, deliveryId: link.deliveryId } }; // later updates (including our own "completed") are not new work
  if (kind === 'completed') return { status: 'IGNORED', summary: { reason: 'already_fulfilled', orderNumber: order.number } };

  const m = mapOrder(order, ctxOf(conn));
  if (m.kind === 'ignore') return { status: 'IGNORED', summary: { reason: m.reason, orderNumber: order.number } };
  if (m.kind === 'fail') return { status: 'NEEDS_ATTENTION', error: m.code, summary: { reason: m.code, message: m.message, orderNumber: order.number } };

  const principal = await principalFor(conn);
  const ref = m.input.externalReference!;
  let delivery = await prisma.delivery.findFirst({ where: { businessId: conn.businessId, externalReference: ref }, select: { id: true, trackingNumber: true } });
  if (!delivery) { // not created yet (first attempt); when it exists we are RECOVERING from a crash between creating the delivery and linking it
    try { delivery = await createMerchantDelivery(principal, m.input, meta); }
    catch (e) {
      if (e instanceof HttpError) {
        if (e.code === 'DUPLICATE_EXTERNAL_REFERENCE') delivery = await prisma.delivery.findFirst({ where: { businessId: conn.businessId, externalReference: ref }, select: { id: true, trackingNumber: true } });
        else if (e.code === 'INSUFFICIENT_FUNDS') return { status: 'RETRY', error: 'insufficient_funds', giveUpAs: 'NEEDS_ATTENTION', summary: { reason: 'insufficient_funds', orderNumber: order.number } };
        else if (e.status < 500) return { status: 'NEEDS_ATTENTION', error: e.code.toLowerCase(), summary: { reason: e.code.toLowerCase(), orderNumber: order.number } };
      }
      if (!delivery) return { status: 'RETRY', error: (e as Error).message.slice(0, 200) };
    }
  }
  if (!delivery) return { status: 'RETRY', error: 'delivery not found after duplicate reference' };
  try {
    await prisma.$transaction(async (tx) => {
      await tx.wooOrderLink.create({ data: { connectionId: conn.id, businessId: conn.businessId, wooOrderId: order.id, orderNumber: m.orderNumber, deliveryId: delivery!.id } });
      await audit(tx, { actorId: null, entity: 'WooOrderLink', id: delivery!.id, action: 'WOO_ORDER_INGESTED', newValues: { site: conn.siteUrl, orderId: order.id, orderNumber: m.orderNumber, deliveryId: delivery!.id }, metadata: { integration: 'woocommerce', connectionId: conn.id, receiptId: r.id }, meta });
    });
  } catch (e) { if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')) throw e; } // another worker linked it first: fine
  return { status: 'DONE', summary: { orderNumber: m.orderNumber, deliveryId: delivery.id, trackingNumber: delivery.trackingNumber } };
}

async function cancelThroughEngine(conn: Conn, link: { id: string; deliveryId: string; wooOrderId: string }, meta: Partial<AuditMeta>): Promise<Outcome> {
  const principal = await principalFor(conn);
  const record = (outcome: string) => prisma.$transaction(async (tx) => {
    await tx.wooOrderLink.update({ where: { id: link.id }, data: { cancelRequestedAt: new Date(), cancelOutcome: outcome } });
    await audit(tx, { actorId: null, entity: 'WooOrderLink', id: link.deliveryId, action: outcome === 'APPLIED' ? 'WOO_CANCEL_APPLIED' : 'WOO_CANCEL_REJECTED', newValues: { site: conn.siteUrl, orderId: link.wooOrderId, outcome }, metadata: { integration: 'woocommerce', connectionId: conn.id }, meta });
  });
  try {
    // SEMANTICS: a store cancellation is a REQUEST to cancel the delivery through the normal engine rules. Before pickup it is accepted and the fare is
    // refunded to the business wallet by the engine's existing policy; after pickup the engine refuses and nothing changes.
    await cancelMerchantDelivery(principal, link.deliveryId, 'Cancelled in WooCommerce', meta);
    await record('APPLIED');
    return { status: 'DONE', summary: { outcome: 'APPLIED', deliveryId: link.deliveryId } };
  } catch (e) {
    const d = await prisma.delivery.findUnique({ where: { id: link.deliveryId }, select: { status: true } });
    if (d?.status === 'CANCELLED') { await record('APPLIED'); return { status: 'DONE', summary: { outcome: 'APPLIED', alreadyCancelled: true, deliveryId: link.deliveryId } }; }
    if (e instanceof InvalidTransitionError || (e instanceof HttpError && e.status === 409)) {
      await record('REJECTED_NOT_CANCELLABLE');
      return { status: 'NEEDS_ATTENTION', error: 'cancel_not_applicable', summary: { outcome: 'REJECTED_NOT_CANCELLABLE', deliveryStatus: d?.status?.toLowerCase(), deliveryId: link.deliveryId } };
    }
    return { status: 'RETRY', error: (e as Error).message.slice(0, 200) };
  }
}

async function handleReceipt(r: Receipt, meta: Partial<AuditMeta>): Promise<Outcome> {
  if ((ACCEPTED_TOPICS as readonly string[]).includes(r.topic)) return handleOrderEvent(r, meta);
  return { status: 'IGNORED', summary: { reason: 'unsupported_topic' } };
}

export async function processDueReceipts(limit = 20): Promise<number> {
  const dueBy = new Date(Date.now() + 1000);
  const due = await prisma.wooWebhookReceipt.findMany({ where: { status: { in: ['RECEIVED', 'RETRY'] }, nextAttemptAt: { lte: dueBy } }, orderBy: { receivedAt: 'asc' }, take: limit });
  let done = 0;
  for (const r of due) {
    const claim = await prisma.wooWebhookReceipt.updateMany({ where: { id: r.id, status: r.status, attempts: r.attempts, nextAttemptAt: { lte: dueBy } }, data: { attempts: { increment: 1 }, nextAttemptAt: inSec(120) } }); // lease
    if (claim.count !== 1) continue;
    const attempt = r.attempts + 1;
    let out: Outcome;
    try { out = await handleReceipt({ ...r, attempts: attempt }, { requestId: `woocommerce:${r.id}`.slice(0, 100) }); }
    catch (e) { out = { status: 'RETRY', error: ((e as Error).message ?? 'error').slice(0, 200) }; }
    if (out.status === 'RETRY') {
      const give = attempt >= MAX_RECEIPT_ATTEMPTS;
      await prisma.wooWebhookReceipt.update({ where: { id: r.id }, data: give ? { status: out.giveUpAs ?? 'DEAD', lastError: out.error, summary: (out.summary as Prisma.InputJsonValue) ?? undefined } : { status: 'RETRY', lastError: out.error, nextAttemptAt: inSec(RECEIPT_RETRY_S[attempt - 1] ?? 7200), summary: (out.summary as Prisma.InputJsonValue) ?? undefined } });
      continue;
    }
    const finished = out.status === 'DONE' || out.status === 'IGNORED';
    await prisma.wooWebhookReceipt.update({
      where: { id: r.id },
      data: { status: out.status, summary: (out.summary as Prisma.InputJsonValue) ?? undefined, lastError: out.status === 'NEEDS_ATTENTION' ? out.error : null, processedAt: new Date(), ...(finished ? { payload: Prisma.DbNull } : {}), deliveryId: (out.summary as any)?.deliveryId },
    });
    if (finished) done++;
  }
  return done;
}

export async function retryReceipt(receiptId: string, scope: { businessId?: string }, actor: Actor, meta: Partial<AuditMeta>) {
  const r = await prisma.wooWebhookReceipt.findFirst({ where: { id: receiptId, ...(scope.businessId ? { businessId: scope.businessId } : {}) } });
  if (!r) throw new HttpError(404, 'not_found', 'Not found.');
  if (!['NEEDS_ATTENTION', 'DEAD', 'RETRY'].includes(r.status)) throw new HttpError(409, 'not_retryable', 'Only items that need attention can be retried.');
  if (!r.payload) throw new HttpError(409, 'payload_no_longer_available', 'The original event is no longer stored; edit the order in the store to send it again.');
  await prisma.$transaction(async (tx) => {
    const u = await tx.wooWebhookReceipt.updateMany({ where: { id: r.id, status: r.status }, data: { status: 'RECEIVED', attempts: 0, nextAttemptAt: new Date(), lastError: null } });
    if (u.count !== 1) throw new HttpError(409, 'state_changed', 'Changed by someone else; reload.');
    await audit(tx, { actorId: actor.id, entity: 'WooWebhookReceipt', id: r.id, action: 'WOO_RECEIPT_RETRY', oldValues: { status: r.status, reason: r.lastError }, newValues: { topic: r.topic }, meta });
  });
  if (KICK()) setImmediate(() => { processDueReceipts().catch(() => {}); });
}

// ---------------------------------------------------------------------------------------------
// Outbound: SwiftSend status -> WooCommerce
// ---------------------------------------------------------------------------------------------
/** Runs inside the outbox fan-out transaction: the job is created atomically with the outbox claim, so a crash can never drop an update. */
export async function enqueueSyncFromOutbox(tx: Prisma.TransactionClient, o: { type: string; deliveryId: string | null; payload: any }): Promise<void> {
  if (o.type !== 'delivery.status_changed' || !o.deliveryId) return;
  const status = String(o.payload?.to ?? '').toLowerCase();
  if (!STATUS_TO_WOO[status]) return;
  const link = await tx.wooOrderLink.findUnique({ where: { deliveryId: o.deliveryId }, include: { connection: { select: { status: true, syncEnabled: true } } } });
  if (!link || link.connection.status !== 'ACTIVE' || !link.connection.syncEnabled) return;
  await tx.wooSyncJob.createMany({ data: [{ linkId: link.id, targetStatus: status, dedupeKey: `${o.deliveryId}:${status}` }], skipDuplicates: true });
}
registerOutboxConsumer(enqueueSyncFromOutbox);

class Skip extends Error {}

/** Performs one status push. Every step is safe to repeat: notes carry fixed text that is checked before adding, meta/status updates are idempotent. */
async function pushToStore(conn: Conn, link: { wooOrderId: string; lastSyncedStatus: string | null }, target: string, d: { trackingNumber: string; publicTrackingCode: string }) {
  const action = STATUS_TO_WOO[target]!;
  const creds = credsOf(conn);
  if (action === 'failed' && !link.lastSyncedStatus) throw new Skip('failed_before_pickup'); // the store was never told about this delivery
  const order = (await wooRequest(creds, 'GET', `/orders/${link.wooOrderId}`)).json;
  const st = String(order?.status ?? '').toLowerCase();
  if (['cancelled', 'refunded', 'trash', 'failed'].includes(st)) throw new Skip('order_not_active'); // the merchant already closed this order in the store

  const trackingUrl = `${publicAppUrl()}/track/${d.publicTrackingCode}`;
  if (action === 'dispatched') {
    await wooRequest(creds, 'PUT', `/orders/${link.wooOrderId}`, { meta_data: [{ key: '_swiftsend_tracking_number', value: d.trackingNumber }, { key: '_swiftsend_tracking_url', value: trackingUrl }] });
  }
  const note = noteFor(action, d.trackingNumber, trackingUrl);
  const notes = (await wooRequest(creds, 'GET', `/orders/${link.wooOrderId}/notes?per_page=100`)).json;
  const exists = Array.isArray(notes) && notes.some((n: any) => typeof n?.note === 'string' && n.note.includes(note.text));
  if (!exists) await wooRequest(creds, 'POST', `/orders/${link.wooOrderId}/notes`, { note: note.text, customer_note: note.customer });
  if (action === 'delivered' && conn.completeOnDelivery && st === 'processing') await wooRequest(creds, 'PUT', `/orders/${link.wooOrderId}`, { status: 'completed' });
}

export async function processDueSyncJobs(limit = 20): Promise<number> {
  const dueBy = new Date(Date.now() + 1000);
  const due = await prisma.wooSyncJob.findMany({ where: { status: { in: ['PENDING', 'RETRY'] }, nextAttemptAt: { lte: dueBy } }, orderBy: { createdAt: 'asc' }, take: limit, include: { link: { include: { connection: true } } } });
  let done = 0;
  const handledLinks = new Set<string>(); // one job per order per pass keeps updates in order
  for (const j of due) {
    if (handledLinks.has(j.linkId)) continue;
    handledLinks.add(j.linkId);
    const claim = await prisma.wooSyncJob.updateMany({ where: { id: j.id, status: j.status, attempts: j.attempts, nextAttemptAt: { lte: dueBy } }, data: { attempts: { increment: 1 }, nextAttemptAt: inSec(120) } });
    if (claim.count !== 1) continue;
    const attempt = j.attempts + 1;
    // re-read: an earlier job in THIS pass may just have put the store on a rate-limit pause
    const conn = await prisma.wooConnection.findUniqueOrThrow({ where: { id: j.link.connectionId } });
    const finish = (status: 'DONE' | 'SKIPPED' | 'DEAD', msg?: string) => prisma.wooSyncJob.update({ where: { id: j.id }, data: { status, lastError: msg ?? null, doneAt: new Date() } });
    try {
      if (conn.status !== 'ACTIVE' || !conn.syncEnabled) { await finish('SKIPPED', 'connection not active'); continue; }
      if (Date.now() - j.createdAt.getTime() > SYNC_MAX_AGE_MS) { await finish('DEAD', 'update expired before it could be delivered'); continue; }
      if (conn.pausedUntil && conn.pausedUntil > new Date()) { // store is rate limiting: wait it out WITHOUT burning an attempt
        await prisma.wooSyncJob.update({ where: { id: j.id }, data: { attempts: j.attempts, nextAttemptAt: conn.pausedUntil, status: 'RETRY' } }); continue;
      }
      const rankNow = STATUS_RANK[j.targetStatus] ?? 0; const last = j.link.lastSyncedStatus ? STATUS_RANK[j.link.lastSyncedStatus] ?? 0 : 0;
      if (last >= rankNow && !(j.targetStatus === 'failed' && last < 4)) { await finish('SKIPPED', 'superseded by a later update'); continue; }
      const d = await prisma.delivery.findUniqueOrThrow({ where: { id: j.link.deliveryId }, select: { trackingNumber: true, publicTrackingCode: true } });
      await pushToStore(conn, j.link, j.targetStatus, d);
      await prisma.wooOrderLink.update({ where: { id: j.link.id }, data: { lastSyncedStatus: j.targetStatus } });
      await finish('DONE'); done++;
    } catch (e) {
      if (e instanceof Skip) { await finish('SKIPPED', e.message); continue; }
      if (e instanceof WooApiError) {
        if (e.kind === 'rate') {
          const until = inSec(e.retryAfterSec ?? 30);
          await prisma.wooConnection.update({ where: { id: conn.id }, data: { pausedUntil: until } }); // persisted: survives a restart and applies to every job of this store
          await prisma.wooSyncJob.update({ where: { id: j.id }, data: { attempts: j.attempts, status: 'RETRY', nextAttemptAt: until, lastError: 'rate limited' } }); continue;
        }
        if (e.kind === 'auth') { await disconnect(conn.id, { id: null }, 'The store rejected our API keys', { requestId: `woocommerce-sync:${j.id}` }, { revoked: true }).catch(() => {}); await finish('SKIPPED', 'credentials revoked'); continue; }
        if (e.kind === 'notfound') { await finish('SKIPPED', 'order no longer exists in the store'); continue; }
        if (e.kind === 'validation' || e.kind === 'blocked') { await finish('DEAD', e.message.slice(0, 300)); continue; }
      }
      const msg = ((e as Error).message ?? 'error').slice(0, 300);
      if (attempt >= MAX_SYNC_ATTEMPTS) await finish('DEAD', msg);
      else await prisma.wooSyncJob.update({ where: { id: j.id }, data: { status: 'RETRY', lastError: msg, nextAttemptAt: inSec(SYNC_RETRY_S[attempt - 1] ?? 43200) } });
    }
  }
  return done;
}

export async function retrySyncJob(jobId: string, scope: { businessId?: string }, actor: Actor, meta: Partial<AuditMeta>) {
  const j = await prisma.wooSyncJob.findFirst({ where: { id: jobId, link: { ...(scope.businessId ? { businessId: scope.businessId } : {}) } } });
  if (!j) throw new HttpError(404, 'not_found', 'Not found.');
  if (j.status !== 'DEAD') throw new HttpError(409, 'not_retryable', 'Only failed updates can be retried.');
  await prisma.$transaction(async (tx) => {
    await tx.wooSyncJob.update({ where: { id: j.id }, data: { status: 'PENDING', attempts: 0, nextAttemptAt: new Date(), lastError: null, createdAt: new Date() } });
    await audit(tx, { actorId: actor.id, entity: 'WooSyncJob', id: j.id, action: 'WOO_SYNC_RETRY', oldValues: { status: j.status, error: j.lastError }, meta });
  });
}

/** Maintenance entry point (workers/maintenance.ts). */
export async function runWooMaintenance(): Promise<number> {
  return (await processDueReceipts()) + (await processDueSyncJobs());
}
