// Shopify integration service. It is an ADAPTER LAYER: every delivery is created and cancelled through the merchant facade
// (modules/merchant/merchant.service), so the delivery engine's quote/price/wallet/state-machine/ownership rules apply unchanged and
// nothing here is a parallel state machine. Shopify state lives only in the Shopify* tables.
//
// Flow
//   install:   business owner -> startInstall() -> Shopify consent screen -> GET callback -> completeInstall() (HMAC + single-use state)
//   inbound:   Shopify webhook -> receiveWebhook(): verify HMAC over the RAW body FIRST, de-duplicate the webhook id, store, answer 200
//              -> processDueReceipts() (durable, retried, resumable): order paid -> delivery; order cancelled -> cancel through the engine
//   outbound:  SwiftSend status change -> outbox consumer enqueues a sync job (same transaction as the outbox claim) -> processDueSyncJobs()
//              pushes fulfilment/tracking/events to Shopify with pacing, bounded backoff and a persisted per-shop pause on 429.
// A failed or slow Shopify call can only ever affect Shopify* rows; it never changes a SwiftSend delivery.
import crypto from 'crypto';
import { Prisma } from '@prisma/client';
import { prisma, Tx } from '../../db/prisma';
import { recordAudit } from '../../audit/auditService';
import { AuditMeta, HttpError } from '../../http/errors';
import { encryptSecret } from '../../config/secretBox';
import { publicAppUrl } from '../../config/env';
import { loadAuthUser } from '../../auth/authContext';
import { InvalidTransitionError } from '../../domain/delivery/deliveryStateMachine';
import { cancelMerchantDelivery, createMerchantDelivery } from '../../modules/merchant/merchant.service';
import type { MerchantPrincipal } from '../../modules/merchant/apiKeys';
import { registerOutboxConsumer } from '../../modules/webhooks/outbound';
import { ACCEPTED_TOPICS, WEBHOOK_TOPICS, callbackUrl, shopBaseUrl, shopifyConfig, shopifyEnabled, webhookAddress } from './config';
import { normalizeShop } from './shopDomain';
import { verifyOAuthHmac, verifyWebhookHmac } from './hmac';
import { ShopifyApiError, ShopifyCredentials, exchangeAuthorizationCode, shopifyRequest } from './shopifyClient';
import { ShopifyMappingContext, STATUS_RANK, STATUS_TO_SHOPIFY, inLagos, mapOrder, shopifyOrderSchema } from './shopify.adapter';
import { LAGOS_ZONES } from '../../../constants/lagosZones';

const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const inSec = (s: number) => new Date(Date.now() + s * 1000);
const KICK = () => process.env.NODE_ENV !== 'test'; // in tests the workers are driven explicitly

export const RECEIPT_RETRY_S = [30, 120, 600, 1800, 7200]; // after failed attempt 1..5; the 6th failure is final
export const MAX_RECEIPT_ATTEMPTS = RECEIPT_RETRY_S.length + 1;
export const SYNC_RETRY_S = [30, 120, 600, 1800, 7200, 21600, 43200];
export const MAX_SYNC_ATTEMPTS = SYNC_RETRY_S.length + 1;
export const SYNC_MAX_AGE_MS = 48 * 3600_000;
export const INSTALL_STATE_TTL_MS = 30 * 60_000;
export const WEBHOOK_MAX_AGE_MS = 3 * 24 * 3600_000; // Shopify retries for 48 h; anything older than 3 days is a replay

type Conn = Awaited<ReturnType<typeof prisma.shopifyConnection.findFirstOrThrow>>;
export interface Actor { id: string | null; businessId?: string | null }

const notConfigured = () => new HttpError(503, 'shopify_not_configured', 'The Shopify integration is not configured on this server.');
const credsOf = (c: Conn): ShopifyCredentials => ({ shopDomain: c.shopDomain, accessTokenEnc: c.accessTokenEnc, apiVersion: c.apiVersion });
const audit = (db: Tx, e: { actorId: string | null; entity: string; id: string; action: string; newValues?: unknown; oldValues?: unknown; metadata?: unknown; meta?: Partial<AuditMeta> }) =>
  recordAudit(db, { actorId: e.actorId, entityName: e.entity, entityId: e.id, action: e.action, newValues: e.newValues, oldValues: e.oldValues, metadata: e.metadata, meta: e.meta });

// ---------------------------------------------------------------------------------------------
// Serialization (NEVER includes the token; counts are operational)
// ---------------------------------------------------------------------------------------------
export function serializeConnection(c: Conn, counts?: { receipts?: Record<string, number>; jobs?: Record<string, number> }) {
  const hooks = (c.webhookIds ?? {}) as Record<string, unknown>;
  return {
    id: c.id, businessId: c.businessId, shopDomain: c.shopDomain, status: c.status, mode: c.mode, shippingMatch: c.shippingMatch, syncEnabled: c.syncEnabled,
    pickup: { address: c.pickupAddress, lat: c.pickupLat, lng: c.pickupLng, zone: c.pickupZone, contactName: c.pickupContactName, contactPhone: c.pickupContactPhone },
    scopes: c.scopes, apiVersion: c.apiVersion, installedAt: c.installedAt, lastWebhookAt: c.lastWebhookAt, pausedUntil: c.pausedUntil && c.pausedUntil > new Date() ? c.pausedUntil : null,
    disconnectedAt: c.disconnectedAt, disconnectReason: c.disconnectReason,
    webhooks: { registered: WEBHOOK_TOPICS.filter((t) => hooks[t] != null), missing: WEBHOOK_TOPICS.filter((t) => hooks[t] == null) },
    hasCredentials: !!c.accessTokenEnc, // a boolean: the token itself is never exposed
    ...(counts ? { counts } : {}),
  };
}

export async function connectionCounts(connectionId: string) {
  // sequential on purpose: list endpoints call this per row, and a burst of parallel queries per request is needless load on the pool
  const r = await prisma.shopifyWebhookReceipt.groupBy({ by: ['status'], where: { connectionId }, _count: true });
  const j = await prisma.shopifySyncJob.groupBy({ by: ['status'], where: { link: { connectionId } }, _count: true });
  return { receipts: Object.fromEntries(r.map((x) => [x.status, x._count])), jobs: Object.fromEntries(j.map((x) => [x.status, x._count])) };
}

/** Counts for a page of connections, one connection at a time. */
export async function withCounts<T extends { id: string }>(rows: T[]): Promise<Array<{ row: T; counts: Awaited<ReturnType<typeof connectionCounts>> }>> {
  const out: Array<{ row: T; counts: Awaited<ReturnType<typeof connectionCounts>> }> = [];
  for (const row of rows) out.push({ row, counts: await connectionCounts(row.id) });
  return out;
}

// ---------------------------------------------------------------------------------------------
// Install (OAuth authorization-code grant)
// ---------------------------------------------------------------------------------------------
export async function startInstall(actor: { id: string; businessId: string }, shopInput: unknown, meta: Partial<AuditMeta>) {
  if (!shopifyEnabled()) throw notConfigured();
  const cfg = shopifyConfig();
  const shop = normalizeShop(shopInput);
  if (!shop) throw new HttpError(400, 'invalid_shop', 'Enter your shop domain, for example my-store.myshopify.com.');
  if (await prisma.shopifyConnection.findFirst({ where: { shopDomain: shop, status: 'ACTIVE', businessId: { not: actor.businessId } }, select: { id: true } })) {
    throw new HttpError(409, 'shop_already_connected', 'This shop is already connected to a SwiftSend business.'); // (does not say which)
  }
  const state = crypto.randomBytes(24).toString('hex');
  await prisma.$transaction(async (tx) => {
    await tx.shopifyInstallState.deleteMany({ where: { expiresAt: { lt: new Date() } } }); // opportunistic cleanup
    await tx.shopifyInstallState.create({ data: { stateHash: sha256(state), businessId: actor.businessId, userId: actor.id, shopDomain: shop, expiresAt: new Date(Date.now() + INSTALL_STATE_TTL_MS) } });
    await audit(tx, { actorId: actor.id, entity: 'ShopifyConnection', id: shop, action: 'SHOPIFY_INSTALL_STARTED', newValues: { shop }, meta });
  });
  const q = new URLSearchParams({ client_id: cfg.apiKey, scope: cfg.scopes, redirect_uri: callbackUrl(), state });
  return { authorizationUrl: `${shopBaseUrl(shop)}/admin/oauth/authorize?${q.toString()}`, expiresInSeconds: INSTALL_STATE_TTL_MS / 1000 };
}

export async function completeInstall(query: Record<string, string | string[] | undefined>, meta: Partial<AuditMeta>): Promise<{ redirectTo: string }> {
  if (!shopifyEnabled()) throw notConfigured();
  const cfg = shopifyConfig();
  // 1. the redirect must be signed by Shopify (query HMAC) BEFORE anything in it is trusted
  if (!verifyOAuthHmac(cfg.apiSecret, query)) throw new HttpError(401, 'invalid_signature', 'The request signature is invalid.');
  const shop = normalizeShop(query.shop); const code = query.code; const state = query.state;
  if (!shop || typeof code !== 'string' || !code || typeof state !== 'string' || !state) throw new HttpError(400, 'invalid_request', 'Missing or invalid parameters.');
  const ts = Number(query.timestamp);
  if (Number.isFinite(ts) && Math.abs(Date.now() / 1000 - ts) > INSTALL_STATE_TTL_MS / 1000) throw new HttpError(400, 'expired', 'This installation link has expired. Start again.');
  // 2. single-use state bound to the business that started the install and to this shop
  const claimed = await prisma.shopifyInstallState.updateMany({ where: { stateHash: sha256(state), usedAt: null, expiresAt: { gt: new Date() }, shopDomain: shop }, data: { usedAt: new Date() } });
  if (claimed.count !== 1) throw new HttpError(400, 'invalid_state', 'This installation request is invalid, expired or already used. Start again.');
  const st = await prisma.shopifyInstallState.findUniqueOrThrow({ where: { stateHash: sha256(state) } });

  let token: { accessToken: string; scope: string };
  try { token = await exchangeAuthorizationCode(shop, cfg.apiKey, cfg.apiSecret, code); }
  catch (e) { throw new HttpError(502, 'shopify_unavailable', e instanceof ShopifyApiError && e.kind === 'auth' ? 'Shopify did not accept the authorization.' : 'Shopify could not be reached. Try again.'); }

  let conn: Conn;
  try {
    conn = await prisma.$transaction(async (tx) => {
      const existing = await tx.shopifyConnection.findFirst({ where: { businessId: st.businessId, shopDomain: shop }, orderBy: { createdAt: 'desc' } });
      const data = { status: 'ACTIVE' as const, accessTokenEnc: encryptSecret(token.accessToken), scopes: token.scope.split(',').map((s) => s.trim()).filter(Boolean), apiVersion: cfg.apiVersion, installedAt: new Date(), disconnectedAt: null, disconnectReason: null, pausedUntil: null, webhookIds: Prisma.DbNull };
      const c = existing
        ? await tx.shopifyConnection.update({ where: { id: existing.id }, data })
        : await tx.shopifyConnection.create({ data: { businessId: st.businessId, shopDomain: shop, createdByUserId: st.userId, ...data } });
      await audit(tx, { actorId: st.userId, entity: 'ShopifyConnection', id: c.id, action: 'SHOPIFY_CONNECTED', newValues: { shop, scopes: data.scopes, reinstall: !!existing }, meta });
      return c;
    });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new HttpError(409, 'shop_already_connected', 'This shop is already connected to a SwiftSend business.');
    throw e;
  }
  await registerWebhooks(conn).catch((e) => console.error('[shopify] webhook registration', conn.id, (e as Error).message));
  return { redirectTo: `${publicAppUrl()}/#/developers?shopify=connected` };
}

export async function registerWebhooks(conn: Conn): Promise<string[]> {
  const ids: Record<string, number | string> = { ...((conn.webhookIds ?? {}) as Record<string, number | string>) };
  const failed: string[] = [];
  for (const topic of WEBHOOK_TOPICS) {
    try {
      const r = await shopifyRequest(credsOf(conn), 'POST', '/webhooks.json', { webhook: { topic, address: webhookAddress(), format: 'json' } });
      ids[topic] = r.json?.webhook?.id;
    } catch (e) {
      if (e instanceof ShopifyApiError && e.kind === 'validation') { // already subscribed (address taken): look it up instead of failing
        try { const l = await shopifyRequest(credsOf(conn), 'GET', `/webhooks.json?topic=${encodeURIComponent(topic)}`); const w = (l.json?.webhooks ?? []).find((x: any) => x.address === webhookAddress()); if (w) { ids[topic] = w.id; continue; } } catch { /* fall through */ }
      }
      failed.push(topic);
    }
  }
  await prisma.shopifyConnection.update({ where: { id: conn.id }, data: { webhookIds: ids as Prisma.InputJsonValue } });
  return failed;
}

async function unregisterWebhooks(conn: Conn) {
  for (const id of Object.values((conn.webhookIds ?? {}) as Record<string, number | string>)) {
    if (id == null) continue;
    try { await shopifyRequest(credsOf(conn), 'DELETE', `/webhooks/${id}.json`); } catch { /* best effort: Shopify drops them on uninstall anyway */ }
  }
}

// ---------------------------------------------------------------------------------------------
// Disconnect / revoke
// ---------------------------------------------------------------------------------------------
export async function disconnect(connectionId: string, actor: Actor, reason: string, meta: Partial<AuditMeta>, opts: { revoked?: boolean; businessId?: string } = {}) {
  const conn = await prisma.shopifyConnection.findFirst({ where: { id: connectionId, ...(opts.businessId ? { businessId: opts.businessId } : {}) } });
  if (!conn) throw new HttpError(404, 'not_found', 'Connection not found.');
  if (conn.status !== 'ACTIVE') return serializeConnection(conn);
  if (!opts.revoked) await unregisterWebhooks(conn); // needs the token, so before it is wiped
  const next = await prisma.$transaction(async (tx) => {
    const u = await tx.shopifyConnection.updateMany({ where: { id: conn.id, status: 'ACTIVE' }, data: { status: opts.revoked ? 'REVOKED' : 'DISCONNECTED', accessTokenEnc: null, webhookIds: Prisma.DbNull, disconnectedAt: new Date(), disconnectReason: reason.slice(0, 200) } });
    if (u.count === 1) {
      await tx.shopifySyncJob.updateMany({ where: { link: { connectionId: conn.id }, status: { in: ['PENDING', 'RETRY'] } }, data: { status: 'SKIPPED', lastError: 'connection ended' } });
      await audit(tx, { actorId: actor.id, entity: 'ShopifyConnection', id: conn.id, action: opts.revoked ? 'SHOPIFY_REVOKED' : 'SHOPIFY_DISCONNECTED', newValues: { shop: conn.shopDomain, reason }, metadata: actor.id ? undefined : { source: 'system' }, meta });
    }
    return tx.shopifyConnection.findUniqueOrThrow({ where: { id: conn.id } });
  });
  return serializeConnection(next);
}

// ---------------------------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------------------------
export interface SettingsPatch { mode?: 'SWIFTSEND_SHIPPING_ONLY' | 'ALL_PAID'; shippingMatch?: string; syncEnabled?: boolean; pickup?: { address?: string; lat?: number; lng?: number; zone?: string | null; contactName?: string | null; contactPhone?: string | null } }

export async function updateSettings(connectionId: string, businessId: string, actor: Actor, patch: SettingsPatch, meta: Partial<AuditMeta>) {
  const conn = await prisma.shopifyConnection.findFirst({ where: { id: connectionId, businessId } });
  if (!conn) throw new HttpError(404, 'not_found', 'Connection not found.');
  const data: Prisma.ShopifyConnectionUpdateInput = {};
  const p = patch.pickup;
  if (p) {
    const lat = p.lat ?? conn.pickupLat, lng = p.lng ?? conn.pickupLng;
    if ((p.lat !== undefined || p.lng !== undefined) && (lat == null || lng == null || !inLagos(lat, lng))) throw new HttpError(400, 'invalid_pickup', 'The pickup location must be inside the Lagos service area.');
    if (p.zone && !LAGOS_ZONES.some((z) => z.name === p.zone || z.id === p.zone)) throw new HttpError(400, 'invalid_pickup', 'Unknown pickup zone.');
    if (p.address !== undefined) data.pickupAddress = p.address; if (p.lat !== undefined) data.pickupLat = p.lat; if (p.lng !== undefined) data.pickupLng = p.lng;
    if (p.zone !== undefined) data.pickupZone = p.zone; if (p.contactName !== undefined) data.pickupContactName = p.contactName; if (p.contactPhone !== undefined) data.pickupContactPhone = p.contactPhone;
  }
  if (patch.mode) data.mode = patch.mode; if (patch.shippingMatch !== undefined) data.shippingMatch = patch.shippingMatch; if (patch.syncEnabled !== undefined) data.syncEnabled = patch.syncEnabled;
  if (!Object.keys(data).length) return serializeConnection(conn);
  const u = await prisma.$transaction(async (tx) => {
    const r = await tx.shopifyConnection.update({ where: { id: conn.id }, data });
    await audit(tx, { actorId: actor.id, entity: 'ShopifyConnection', id: conn.id, action: 'SHOPIFY_SETTINGS_CHANGED', newValues: { fields: Object.keys(data) }, meta });
    return r;
  });
  return serializeConnection(u);
}

// ---------------------------------------------------------------------------------------------
// Inbound webhooks: verify, de-duplicate, store, acknowledge
// ---------------------------------------------------------------------------------------------
export interface WebhookResult { status: number; body: Record<string, unknown> }
const h1 = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export async function receiveWebhook(raw: Buffer | undefined, headers: Record<string, string | string[] | undefined>): Promise<WebhookResult> {
  if (!shopifyEnabled()) return { status: 503, body: { error: 'shopify_not_configured' } };
  // 1. authenticity of the RAW body. Nothing below this line runs for a request Shopify did not sign.
  if (!verifyWebhookHmac(shopifyConfig().apiSecret, raw, headers['x-shopify-hmac-sha256'])) return { status: 401, body: { error: 'invalid_signature' } };

  const topic = h1(headers['x-shopify-topic']); const shop = normalizeShop(h1(headers['x-shopify-shop-domain'])); const webhookId = h1(headers['x-shopify-webhook-id']);
  if (!topic || !shop || !webhookId || webhookId.length > 100) return { status: 400, body: { error: 'invalid_headers' } };
  // 2. replay window (the HMAC does not cover headers or time; Shopify retries for 48 h)
  const trig = h1(headers['x-shopify-triggered-at']); const trigMs = trig ? Date.parse(trig) : NaN;
  if (Number.isFinite(trigMs) && (Date.now() - trigMs > WEBHOOK_MAX_AGE_MS || trigMs - Date.now() > 10 * 60_000)) return { status: 401, body: { error: 'stale_webhook' } };

  let payload: any; let malformed = false;
  try { payload = JSON.parse(raw!.toString('utf8')); } catch { malformed = true; }
  const conn = await prisma.shopifyConnection.findFirst({ where: { shopDomain: shop, status: 'ACTIVE' } });
  // defence in depth: the order's own status URL names its shop; a body replayed under another shop's header is refused
  const urlHost = (() => { try { return payload?.order_status_url ? new URL(String(payload.order_status_url)).host.toLowerCase() : null; } catch { return null; } })();
  const mismatch = !!urlHost && urlHost.endsWith('.myshopify.com') && urlHost !== shop;

  let status: 'RECEIVED' | 'IGNORED' = 'RECEIVED'; let summary: Record<string, unknown> | undefined;
  if (malformed) { status = 'IGNORED'; summary = { reason: 'malformed_json' }; }
  else if (!(ACCEPTED_TOPICS as readonly string[]).includes(topic)) { status = 'IGNORED'; summary = { reason: 'unsupported_topic' }; }
  else if (mismatch) { status = 'IGNORED'; summary = { reason: 'shop_mismatch' }; }
  else if (!conn && topic !== 'shop/redact' && topic !== 'customers/redact' && topic !== 'customers/data_request') { status = 'IGNORED'; summary = { reason: 'unknown_shop' }; }

  try {
    const r = await prisma.shopifyWebhookReceipt.create({
      data: {
        webhookId, eventId: h1(headers['x-shopify-event-id'])?.slice(0, 100), topic: topic.slice(0, 60), shopDomain: shop, connectionId: conn?.id, businessId: conn?.businessId, status,
        payload: status === 'RECEIVED' ? (payload as Prisma.InputJsonValue) : undefined, summary: summary as Prisma.InputJsonValue | undefined,
        shopifyOrderId: payload && payload.id != null ? String(payload.id).slice(0, 30) : undefined, triggeredAt: Number.isFinite(trigMs) ? new Date(trigMs) : undefined, processedAt: status === 'IGNORED' ? new Date() : undefined,
      },
    });
    if (conn) await prisma.shopifyConnection.update({ where: { id: conn.id }, data: { lastWebhookAt: new Date() } }).catch(() => {});
    if (status === 'RECEIVED' && KICK()) setImmediate(() => { processDueReceipts().catch((e) => console.error('[shopify] receipts', e)); });
    return { status: 200, body: { received: true, id: r.id } };
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') return { status: 200, body: { received: true, duplicate: true } }; // a retry or a replay of something already stored
    throw e;
  }
}

// ---------------------------------------------------------------------------------------------
// Receipt processing (durable, resumable)
// ---------------------------------------------------------------------------------------------
type Outcome = { status: 'DONE' | 'IGNORED' | 'NEEDS_ATTENTION'; summary?: Record<string, unknown>; error?: string } | { status: 'RETRY'; error: string; giveUpAs?: 'DEAD' | 'NEEDS_ATTENTION'; summary?: Record<string, unknown> };
type Receipt = Awaited<ReturnType<typeof prisma.shopifyWebhookReceipt.findFirstOrThrow>>;

export async function principalFor(conn: { id: string; businessId: string }): Promise<MerchantPrincipal> {
  const business = await prisma.business.findFirst({ where: { id: conn.businessId, isDeleted: false } });
  const owner = business ? await loadAuthUser(business.userId) : null;
  if (!business || !owner) throw new HttpError(403, 'account_inactive', 'The business account is not active.');
  const apiKeyId = `shopify:${conn.id}`; // integration identity recorded on deliveries/audit instead of an API key
  return { businessId: business.id, apiKeyId, scopes: ['deliveries:read', 'deliveries:write'], actor: { ...owner, businessId: business.id, apiKeyId } };
}

const ctxOf = (c: Conn): ShopifyMappingContext => ({ shopDomain: c.shopDomain, mode: c.mode, shippingMatch: c.shippingMatch, pickup: { address: c.pickupAddress, lat: c.pickupLat, lng: c.pickupLng, zone: c.pickupZone, contactName: c.pickupContactName, contactPhone: c.pickupContactPhone } });

async function handleOrderPaid(r: Receipt, meta: Partial<AuditMeta>): Promise<Outcome> {
  const conn = r.connectionId ? await prisma.shopifyConnection.findUnique({ where: { id: r.connectionId } }) : null;
  if (!conn || conn.status !== 'ACTIVE') return { status: 'IGNORED', summary: { reason: 'connection_inactive' } };
  const parsed = shopifyOrderSchema.safeParse(r.payload);
  if (!parsed.success) return { status: 'NEEDS_ATTENTION', error: 'invalid_order_payload', summary: { reason: 'invalid_order_payload', fields: parsed.error.issues.slice(0, 5).map((i) => i.path.join('.')) } };
  const order = parsed.data;
  const existingLink = await prisma.shopifyOrderLink.findUnique({ where: { connectionId_shopifyOrderId: { connectionId: conn.id, shopifyOrderId: order.id } } });
  if (existingLink) return { status: 'DONE', summary: { duplicate: true, orderName: order.name, deliveryId: existingLink.deliveryId } }; // e.g. orders/paid delivered twice with different webhook ids

  const m = mapOrder(order, ctxOf(conn));
  if (m.kind === 'ignore') return { status: 'IGNORED', summary: { reason: m.reason, orderName: order.name } };
  if (m.kind === 'fail') return { status: 'NEEDS_ATTENTION', error: m.code, summary: { reason: m.code, message: m.message, orderName: order.name } };

  const principal = await principalFor(conn);
  const ref = m.input.externalReference!;
  let delivery = await prisma.delivery.findFirst({ where: { businessId: conn.businessId, externalReference: ref }, select: { id: true, trackingNumber: true } });
  if (!delivery) { // not created yet (first attempt) -- when it exists we are RECOVERING from a crash between creating the delivery and linking it
    try { delivery = await createMerchantDelivery(principal, m.input, meta); }
    catch (e) {
      if (e instanceof HttpError) {
        if (e.code === 'DUPLICATE_EXTERNAL_REFERENCE') delivery = await prisma.delivery.findFirst({ where: { businessId: conn.businessId, externalReference: ref }, select: { id: true, trackingNumber: true } });
        else if (e.code === 'INSUFFICIENT_FUNDS') return { status: 'RETRY', error: 'insufficient_funds', giveUpAs: 'NEEDS_ATTENTION', summary: { reason: 'insufficient_funds', orderName: order.name } }; // top up the wallet, then it succeeds on a later attempt or via Retry
        else if (e.status < 500) return { status: 'NEEDS_ATTENTION', error: e.code.toLowerCase(), summary: { reason: e.code.toLowerCase(), orderName: order.name } };
      }
      if (!delivery) return { status: 'RETRY', error: (e as Error).message.slice(0, 200) };
    }
  }
  if (!delivery) return { status: 'RETRY', error: 'delivery not found after duplicate reference' };
  try {
    await prisma.$transaction(async (tx) => {
      await tx.shopifyOrderLink.create({ data: { connectionId: conn.id, businessId: conn.businessId, shopifyOrderId: order.id, orderName: order.name ?? null, deliveryId: delivery!.id } });
      await audit(tx, { actorId: null, entity: 'ShopifyOrderLink', id: delivery!.id, action: 'SHOPIFY_ORDER_INGESTED', newValues: { shop: conn.shopDomain, orderId: order.id, orderName: order.name, deliveryId: delivery!.id }, metadata: { integration: 'shopify', connectionId: conn.id, webhookId: r.webhookId }, meta });
    });
  } catch (e) { if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')) throw e; } // another worker linked it first: fine
  return { status: 'DONE', summary: { orderName: order.name, deliveryId: delivery.id, trackingNumber: delivery.trackingNumber } };
}

async function handleOrderCancelled(r: Receipt, meta: Partial<AuditMeta>): Promise<Outcome> {
  const conn = r.connectionId ? await prisma.shopifyConnection.findUnique({ where: { id: r.connectionId } }) : null;
  if (!conn || conn.status !== 'ACTIVE') return { status: 'IGNORED', summary: { reason: 'connection_inactive' } };
  const id = (r.payload as any)?.id; if (id == null) return { status: 'IGNORED', summary: { reason: 'no_order_id' } };
  const link = await prisma.shopifyOrderLink.findUnique({ where: { connectionId_shopifyOrderId: { connectionId: conn.id, shopifyOrderId: String(id) } } });
  if (!link) return { status: 'IGNORED', summary: { reason: 'not_a_swiftsend_order' } };
  const principal = await principalFor(conn);
  const record = (outcome: string) => prisma.$transaction(async (tx) => {
    await tx.shopifyOrderLink.update({ where: { id: link.id }, data: { cancelRequestedAt: new Date(), cancelOutcome: outcome } });
    await audit(tx, { actorId: null, entity: 'ShopifyOrderLink', id: link.deliveryId, action: outcome === 'APPLIED' ? 'SHOPIFY_CANCEL_APPLIED' : 'SHOPIFY_CANCEL_REJECTED', newValues: { shop: conn.shopDomain, orderId: link.shopifyOrderId, outcome }, metadata: { integration: 'shopify', connectionId: conn.id }, meta });
  });
  try {
    // SEMANTICS: a Shopify cancellation is a REQUEST to cancel the delivery through the normal engine rules. Before pickup it is accepted and the
    // fare is refunded to the business wallet by the engine's existing policy; after pickup the engine refuses and nothing changes.
    await cancelMerchantDelivery(principal, link.deliveryId, 'Cancelled in Shopify', meta);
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

async function handleUninstalled(r: Receipt, meta: Partial<AuditMeta>): Promise<Outcome> {
  if (!r.connectionId) return { status: 'IGNORED', summary: { reason: 'unknown_shop' } };
  await disconnect(r.connectionId, { id: null }, 'app uninstalled in Shopify', meta, { revoked: true });
  return { status: 'DONE', summary: { outcome: 'revoked' } };
}

const TERMINAL = ['DELIVERED', 'CANCELLED', 'FAILED', 'RETURNED'] as const;
async function handleCompliance(r: Receipt, meta: Partial<AuditMeta>): Promise<Outcome> {
  const p: any = r.payload ?? {};
  if (r.topic === 'customers/data_request') return { status: 'DONE', summary: { note: 'acknowledged; customer data is limited to delivery records the merchant can export' } };
  if (r.topic === 'customers/redact') {
    const ids: string[] = (Array.isArray(p.orders_to_redact) ? p.orders_to_redact : []).map(String).slice(0, 200);
    const conn = r.connectionId ? await prisma.shopifyConnection.findUnique({ where: { id: r.connectionId } }) : null;
    const links = conn ? await prisma.shopifyOrderLink.findMany({ where: { connectionId: conn.id, shopifyOrderId: { in: ids } } }) : [];
    let redacted = 0; let pending = 0;
    for (const l of links) {
      const d = await prisma.delivery.findUnique({ where: { id: l.deliveryId }, select: { status: true } });
      if (d && (TERMINAL as readonly string[]).includes(d.status)) {
        await prisma.delivery.update({ where: { id: l.deliveryId }, data: { dropoffReceiverName: 'Redacted', dropoffReceiverPhone: 'redacted', dropoffAddress: 'Redacted', dropoffLandmark: null, dropoffInstructions: null } });
        await audit(prisma, { actorId: null, entity: 'Delivery', id: l.deliveryId, action: 'SHOPIFY_CUSTOMER_REDACTED', metadata: { integration: 'shopify', connectionId: l.connectionId }, meta }); redacted++;
      } else pending++;
    }
    if (pending) return { status: 'NEEDS_ATTENTION', error: 'redaction_pending_active_deliveries', summary: { redacted, pending } };
    return { status: 'DONE', summary: { redacted } };
  }
  if (r.topic === 'shop/redact') {
    const shop = r.shopDomain;
    await prisma.shopifyWebhookReceipt.updateMany({ where: { shopDomain: shop, id: { not: r.id } }, data: { payload: Prisma.DbNull } });
    await prisma.shopifyConnection.updateMany({ where: { shopDomain: shop }, data: { accessTokenEnc: null, webhookIds: Prisma.DbNull } });
    return { status: 'DONE', summary: { note: 'stored payloads and credentials for this shop were erased' } };
  }
  return { status: 'IGNORED', summary: { reason: 'unsupported_topic' } };
}

async function handleReceipt(r: Receipt, meta: Partial<AuditMeta>): Promise<Outcome> {
  switch (r.topic) {
    case 'orders/paid': return handleOrderPaid(r, meta);
    case 'orders/cancelled': return handleOrderCancelled(r, meta);
    case 'app/uninstalled': return handleUninstalled(r, meta);
    case 'customers/data_request': case 'customers/redact': case 'shop/redact': return handleCompliance(r, meta);
    default: return { status: 'IGNORED', summary: { reason: 'unsupported_topic' } };
  }
}

export async function processDueReceipts(limit = 20): Promise<number> {
  const dueBy = new Date(Date.now() + 1000);
  const due = await prisma.shopifyWebhookReceipt.findMany({ where: { status: { in: ['RECEIVED', 'RETRY'] }, nextAttemptAt: { lte: dueBy } }, orderBy: { receivedAt: 'asc' }, take: limit });
  let done = 0;
  for (const r of due) {
    const claim = await prisma.shopifyWebhookReceipt.updateMany({ where: { id: r.id, status: r.status, attempts: r.attempts, nextAttemptAt: { lte: dueBy } }, data: { attempts: { increment: 1 }, nextAttemptAt: inSec(120) } }); // lease
    if (claim.count !== 1) continue;
    const attempt = r.attempts + 1;
    let out: Outcome;
    try { out = await handleReceipt({ ...r, attempts: attempt }, { requestId: `shopify:${r.webhookId}`.slice(0, 100) }); }
    catch (e) { out = { status: 'RETRY', error: ((e as Error).message ?? 'error').slice(0, 200) }; }
    if (out.status === 'RETRY') {
      const give = attempt >= MAX_RECEIPT_ATTEMPTS;
      await prisma.shopifyWebhookReceipt.update({ where: { id: r.id }, data: give ? { status: out.giveUpAs ?? 'DEAD', lastError: out.error, summary: (out.summary as Prisma.InputJsonValue) ?? undefined } : { status: 'RETRY', lastError: out.error, nextAttemptAt: inSec(RECEIPT_RETRY_S[attempt - 1] ?? 7200), summary: (out.summary as Prisma.InputJsonValue) ?? undefined } });
      continue;
    }
    const finished = out.status === 'DONE' || out.status === 'IGNORED';
    await prisma.shopifyWebhookReceipt.update({
      where: { id: r.id },
      data: { status: out.status, summary: (out.summary as Prisma.InputJsonValue) ?? undefined, lastError: out.status === 'NEEDS_ATTENTION' ? out.error : null, processedAt: new Date(), ...(finished ? { payload: Prisma.DbNull, deliveryId: (out.summary as any)?.deliveryId } : { deliveryId: (out.summary as any)?.deliveryId }) },
    });
    if (finished) done++;
  }
  return done;
}

export async function retryReceipt(receiptId: string, scope: { businessId?: string }, actor: Actor, meta: Partial<AuditMeta>) {
  const r = await prisma.shopifyWebhookReceipt.findFirst({ where: { id: receiptId, ...(scope.businessId ? { businessId: scope.businessId } : {}) } });
  if (!r) throw new HttpError(404, 'not_found', 'Not found.');
  if (!['NEEDS_ATTENTION', 'DEAD', 'RETRY'].includes(r.status)) throw new HttpError(409, 'not_retryable', 'Only items that need attention can be retried.');
  if (!r.payload) throw new HttpError(409, 'payload_no_longer_available', 'The original event is no longer stored; ask Shopify to resend it.');
  await prisma.$transaction(async (tx) => {
    const u = await tx.shopifyWebhookReceipt.updateMany({ where: { id: r.id, status: r.status }, data: { status: 'RECEIVED', attempts: 0, nextAttemptAt: new Date(), lastError: null } });
    if (u.count !== 1) throw new HttpError(409, 'state_changed', 'Changed by someone else; reload.');
    await audit(tx, { actorId: actor.id, entity: 'ShopifyWebhookReceipt', id: r.id, action: 'SHOPIFY_RECEIPT_RETRY', oldValues: { status: r.status, reason: r.lastError }, newValues: { topic: r.topic }, meta });
  });
  if (KICK()) setImmediate(() => { processDueReceipts().catch(() => {}); });
}

// ---------------------------------------------------------------------------------------------
// Outbound: SwiftSend status -> Shopify
// ---------------------------------------------------------------------------------------------
/** Runs inside the outbox fan-out transaction: the job is created atomically with the outbox claim, so a crash can never drop an update. */
export async function enqueueSyncFromOutbox(tx: Prisma.TransactionClient, o: { type: string; deliveryId: string | null; payload: any }): Promise<void> {
  if (o.type !== 'delivery.status_changed' || !o.deliveryId) return;
  const status = String(o.payload?.to ?? '').toLowerCase();
  if (!STATUS_TO_SHOPIFY[status]) return;
  const link = await tx.shopifyOrderLink.findUnique({ where: { deliveryId: o.deliveryId }, include: { connection: { select: { status: true, syncEnabled: true } } } });
  if (!link || link.connection.status !== 'ACTIVE' || !link.connection.syncEnabled) return;
  await tx.shopifySyncJob.createMany({ data: [{ linkId: link.id, targetStatus: status, dedupeKey: `${o.deliveryId}:${status}` }], skipDuplicates: true });
}
registerOutboxConsumer(enqueueSyncFromOutbox);

class Skip extends Error {}

async function ensureFulfillment(creds: ShopifyCredentials, link: { shopifyOrderId: string }, d: { trackingNumber: string; publicTrackingCode: string }): Promise<string> {
  const adopt = async (): Promise<string | null> => {
    const l = await shopifyRequest(creds, 'GET', `/orders/${link.shopifyOrderId}/fulfillments.json`);
    const f = (l.json?.fulfillments ?? []).find((x: any) => String(x.tracking_company ?? '').toLowerCase() === 'swiftsend' || (x.tracking_numbers ?? []).includes(d.trackingNumber));
    return f ? String(f.id) : null;
  };
  const fo = await shopifyRequest(creds, 'GET', `/orders/${link.shopifyOrderId}/fulfillment_orders.json`);
  const open = (fo.json?.fulfillment_orders ?? []).filter((x: any) => x.status === 'open' || x.status === 'in_progress');
  if (!open.length) { const a = await adopt(); if (a) return a; throw new Skip('order_not_fulfillable'); } // already fulfilled elsewhere / nothing left to fulfil
  try {
    const r = await shopifyRequest(creds, 'POST', '/fulfillments.json', {
      fulfillment: { line_items_by_fulfillment_order: open.map((x: any) => ({ fulfillment_order_id: x.id })), tracking_info: { number: d.trackingNumber, url: `${publicAppUrl()}/track/${d.publicTrackingCode}`, company: 'SwiftSend' }, notify_customer: true },
    });
    const id = r.json?.fulfillment?.id; if (id == null) throw new ShopifyApiError('validation', 'Shopify returned no fulfilment id');
    return String(id);
  } catch (e) {
    if (e instanceof ShopifyApiError && e.kind === 'validation') { const a = await adopt(); if (a) return a; }
    throw e;
  }
}

export async function processDueSyncJobs(limit = 20): Promise<number> {
  const dueBy = new Date(Date.now() + 1000);
  const due = await prisma.shopifySyncJob.findMany({ where: { status: { in: ['PENDING', 'RETRY'] }, nextAttemptAt: { lte: dueBy } }, orderBy: { createdAt: 'asc' }, take: limit, include: { link: { include: { connection: true } } } });
  let done = 0;
  const handledLinks = new Set<string>(); // one job per order per pass keeps updates in order
  for (const j of due) {
    if (handledLinks.has(j.linkId)) continue;
    handledLinks.add(j.linkId);
    const claim = await prisma.shopifySyncJob.updateMany({ where: { id: j.id, status: j.status, attempts: j.attempts, nextAttemptAt: { lte: dueBy } }, data: { attempts: { increment: 1 }, nextAttemptAt: inSec(120) } });
    if (claim.count !== 1) continue;
    const attempt = j.attempts + 1;
    // re-read: an earlier job in THIS pass may just have put the shop on a rate-limit pause (a stale row would let every job hit Shopify again)
    const conn = await prisma.shopifyConnection.findUniqueOrThrow({ where: { id: j.link.connectionId } });
    const finish = (status: 'DONE' | 'SKIPPED' | 'DEAD', msg?: string) => prisma.shopifySyncJob.update({ where: { id: j.id }, data: { status, lastError: msg ?? null, doneAt: new Date() } });
    try {
      if (conn.status !== 'ACTIVE' || !conn.syncEnabled) { await finish('SKIPPED', 'connection not active'); continue; }
      if (Date.now() - j.createdAt.getTime() > SYNC_MAX_AGE_MS) { await finish('DEAD', 'update expired before it could be delivered'); continue; }
      if (conn.pausedUntil && conn.pausedUntil > new Date()) { // shop is rate limited: wait it out WITHOUT burning an attempt
        await prisma.shopifySyncJob.update({ where: { id: j.id }, data: { attempts: j.attempts, nextAttemptAt: conn.pausedUntil, status: 'RETRY' } }); continue;
      }
      const rankNow = STATUS_RANK[j.targetStatus] ?? 0; const last = j.link.lastSyncedStatus ? STATUS_RANK[j.link.lastSyncedStatus] ?? 0 : 0;
      if (last >= rankNow && !(j.targetStatus === 'failed' && last < 4)) { await finish('SKIPPED', 'superseded by a later update'); continue; }
      const action = STATUS_TO_SHOPIFY[j.targetStatus]!;
      const d = await prisma.delivery.findUniqueOrThrow({ where: { id: j.link.deliveryId }, select: { trackingNumber: true, publicTrackingCode: true } });
      const creds = credsOf(conn);
      let fulfillmentId = j.link.shopifyFulfillmentId;
      if (!fulfillmentId) {
        if (action.kind === 'event' && j.targetStatus === 'failed') throw new Skip('failed_before_pickup'); // nothing was ever fulfilled on Shopify
        fulfillmentId = await ensureFulfillment(creds, j.link, d);
        await prisma.shopifyOrderLink.update({ where: { id: j.link.id }, data: { shopifyFulfillmentId: fulfillmentId } });
      }
      if (action.kind === 'event') await shopifyRequest(creds, 'POST', `/fulfillments/${fulfillmentId}/events.json`, { event: { status: action.status } });
      await prisma.shopifyOrderLink.update({ where: { id: j.link.id }, data: { lastSyncedStatus: j.targetStatus } });
      await finish('DONE'); done++;
    } catch (e) {
      if (e instanceof Skip) { await finish('SKIPPED', e.message); continue; }
      if (e instanceof ShopifyApiError) {
        if (e.kind === 'rate') {
          const until = inSec(e.retryAfterSec ?? 2);
          await prisma.shopifyConnection.update({ where: { id: conn.id }, data: { pausedUntil: until } }); // persisted: survives a restart and applies to every job of this shop
          await prisma.shopifySyncJob.update({ where: { id: j.id }, data: { attempts: j.attempts, status: 'RETRY', nextAttemptAt: until, lastError: 'rate limited' } }); continue;
        }
        if (e.kind === 'auth') { await disconnect(conn.id, { id: null }, 'Shopify rejected our credentials', { requestId: `shopify-sync:${j.id}` }, { revoked: true }).catch(() => {}); await finish('SKIPPED', 'credentials revoked'); continue; }
        if (e.kind === 'notfound') { await finish('SKIPPED', 'order or fulfilment no longer exists on Shopify'); continue; }
        if (e.kind === 'validation') { await finish('DEAD', e.message.slice(0, 300)); continue; }
      }
      const msg = ((e as Error).message ?? 'error').slice(0, 300);
      if (attempt >= MAX_SYNC_ATTEMPTS) await finish('DEAD', msg);
      else await prisma.shopifySyncJob.update({ where: { id: j.id }, data: { status: 'RETRY', lastError: msg, nextAttemptAt: inSec(SYNC_RETRY_S[attempt - 1] ?? 43200) } });
    }
  }
  return done;
}

export async function retrySyncJob(jobId: string, scope: { businessId?: string }, actor: Actor, meta: Partial<AuditMeta>) {
  const j = await prisma.shopifySyncJob.findFirst({ where: { id: jobId, link: { ...(scope.businessId ? { businessId: scope.businessId } : {}) } } });
  if (!j) throw new HttpError(404, 'not_found', 'Not found.');
  if (j.status !== 'DEAD') throw new HttpError(409, 'not_retryable', 'Only failed updates can be retried.');
  await prisma.$transaction(async (tx) => {
    await tx.shopifySyncJob.update({ where: { id: j.id }, data: { status: 'PENDING', attempts: 0, nextAttemptAt: new Date(), lastError: null, createdAt: new Date() } });
    await audit(tx, { actorId: actor.id, entity: 'ShopifySyncJob', id: j.id, action: 'SHOPIFY_SYNC_RETRY', oldValues: { status: j.status, error: j.lastError }, meta });
  });
}

/** Maintenance entry point (workers/maintenance.ts). */
export async function runShopifyMaintenance(): Promise<number> {
  if (!shopifyEnabled()) return 0;
  return (await processDueReceipts()) + (await processDueSyncJobs());
}
