// Merchant API keys.  Format:  ssk_<prefix:8 hex>_<secret:48 hex>
//   * only a SHA-256 hash of the whole key is stored; the key is shown exactly once at creation
//   * the prefix is a public lookup handle (also shown in lists so keys can be recognised and revoked)
//   * a key is bound to exactly one business: every request authenticated with it acts as that business, nothing else
import crypto from 'crypto';
import { prisma } from '../../db/prisma';
import { recordAudit } from '../../audit/auditService';
import { AuditMeta, HttpError, notFound } from '../../http/errors';
import { loadAuthUser } from '../../auth/authContext';
import type { AuthenticatedUser } from '../../auth/auth.types';

export const API_SCOPES = ['deliveries:read', 'deliveries:write', 'quotes:write', 'webhooks:manage', 'account:read'] as const;
export type ApiScope = (typeof API_SCOPES)[number];

const KEY_RE = /^ssk_([0-9a-f]{8})_([0-9a-f]{48})$/;
const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

export async function createApiKey(businessId: string, createdByUserId: string, input: { name: string; scopes: ApiScope[]; expiresAt?: Date }, meta?: Partial<AuditMeta>) {
  const prefix = crypto.randomBytes(4).toString('hex');
  const key = `ssk_${prefix}_${crypto.randomBytes(24).toString('hex')}`;
  const row = await prisma.$transaction(async (tx) => {
    const r = await tx.apiKey.create({ data: { businessId, name: input.name, prefix, keyHash: sha256(key), scopes: input.scopes, expiresAt: input.expiresAt ?? null, createdByUserId } });
    await recordAudit(tx, { actorId: createdByUserId, entityName: 'ApiKey', entityId: r.id, action: 'API_KEY_CREATED', newValues: { businessId, name: input.name, scopes: input.scopes, prefix }, meta });
    return r;
  });
  return { row, key }; // `key` is returned to the caller once and never retrievable again
}

export const serializeApiKey = (k: { id: string; name: string; prefix: string; scopes: string[]; lastUsedAt: Date | null; expiresAt: Date | null; revokedAt: Date | null; createdAt: Date }) => ({
  id: k.id, name: k.name, prefix: `ssk_${k.prefix}_…`, scopes: k.scopes, lastUsedAt: k.lastUsedAt, expiresAt: k.expiresAt, revokedAt: k.revokedAt, createdAt: k.createdAt,
});

export async function revokeApiKey(businessId: string, id: string, actorId: string, meta?: Partial<AuditMeta>) {
  const k = await prisma.apiKey.findFirst({ where: { id, businessId } });
  if (!k) throw notFound('API key');
  if (k.revokedAt) return;
  await prisma.$transaction(async (tx) => {
    await tx.apiKey.update({ where: { id }, data: { revokedAt: new Date() } });
    await recordAudit(tx, { actorId, entityName: 'ApiKey', entityId: id, action: 'API_KEY_REVOKED', meta });
  });
}

export interface MerchantPrincipal {
  businessId: string;
  apiKeyId: string;
  scopes: string[];
  /** The business owner, used as the acting identity so the delivery engine applies the exact same rules/scoping. */
  actor: AuthenticatedUser;
}

/** Authenticates a presented key. Always does equal work for unknown vs wrong keys. */
export async function authenticateApiKey(presented: string | undefined, ip?: string): Promise<MerchantPrincipal> {
  const bad = () => new HttpError(401, 'invalid_api_key', 'Invalid or missing API key.');
  if (!presented) throw bad();
  const m = KEY_RE.exec(presented.trim());
  const row = m ? await prisma.apiKey.findUnique({ where: { prefix: m[1] } }) : null;
  const expected = row?.keyHash ?? sha256('no-such-key');
  const ok = crypto.timingSafeEqual(Buffer.from(sha256(presented.trim())), Buffer.from(expected));
  if (!m || !row || !ok) throw bad();
  if (row.revokedAt) throw new HttpError(401, 'api_key_revoked', 'This API key has been revoked.');
  if (row.expiresAt && row.expiresAt < new Date()) throw new HttpError(401, 'api_key_expired', 'This API key has expired.');

  const business = await prisma.business.findFirst({ where: { id: row.businessId, isDeleted: false } });
  const owner = business ? await loadAuthUser(business.userId) : null;
  if (!business || !owner) throw new HttpError(403, 'account_inactive', 'The business account is not active.');

  // lastUsedAt is bookkeeping only; update at most once a minute per key
  if (!row.lastUsedAt || Date.now() - row.lastUsedAt.getTime() > 60_000) {
    prisma.apiKey.update({ where: { id: row.id }, data: { lastUsedAt: new Date(), lastUsedIp: ip ?? null } }).catch(() => {});
  }
  return { businessId: row.businessId, apiKeyId: row.id, scopes: row.scopes, actor: { ...owner, businessId: row.businessId, apiKeyId: row.id } };
}
