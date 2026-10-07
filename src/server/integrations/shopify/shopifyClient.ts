// Minimal Shopify Admin REST client. Rules it enforces for EVERY call:
//   * the host is always https://<validated *.myshopify.com> (shopBaseUrl); redirects are never followed (a redirect could carry our token elsewhere)
//   * the access token is decrypted only here, only for the duration of the call, and is never logged or put into an error message
//   * per-shop pacing keeps us below Shopify's REST leaky bucket (about 2 requests/second per shop for standard stores); the response header
//     X-Shopify-Shop-Api-Call-Limit slows us further as the bucket fills; HTTP 429 is reported with the server's Retry-After so the caller can
//     persist a pause for that shop (no retry storm)
//   * every failure is classified so callers can decide: retry later, stop forever, or treat the credentials as revoked
// Implemented from Shopify's documentation; NOT yet exercised against a real Shopify store.
import { decryptSecret } from '../../config/secretBox';
import { shopBaseUrl } from './config';

export type ShopifyErrorKind = 'auth' | 'rate' | 'notfound' | 'validation' | 'server' | 'network';

export class ShopifyApiError extends Error {
  constructor(public kind: ShopifyErrorKind, message: string, public status?: number, public retryAfterSec?: number) {
    super(message);
    this.name = 'ShopifyApiError';
  }
  get retryable() { return this.kind === 'rate' || this.kind === 'server' || this.kind === 'network'; }
}

export interface ShopifyCredentials { shopDomain: string; accessTokenEnc: string | null; apiVersion: string }
export interface ShopifyResponse<T = any> { status: number; json: T; headers: Headers }

const TIMEOUT_MS = 10_000;
const minInterval = () => Number(process.env.SHOPIFY_MIN_INTERVAL_MS ?? 500); // 2 requests/second per shop
const nextSlot = new Map<string, number>(); // shop -> earliest time of the next call (process-local pacing; persisted pauses live in the DB)

async function pace(shop: string) {
  const now = Date.now();
  const at = Math.max(now, nextSlot.get(shop) ?? 0);
  nextSlot.set(shop, at + minInterval());
  if (at > now) await new Promise((r) => setTimeout(r, at - now));
}

/** Test helper. */
export const resetShopifyPacing = () => nextSlot.clear();

export async function shopifyRequest<T = any>(c: ShopifyCredentials, method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<ShopifyResponse<T>> {
  if (!c.accessTokenEnc) throw new ShopifyApiError('auth', 'No access token (connection disconnected or revoked).');
  const url = `${shopBaseUrl(c.shopDomain)}/admin/api/${c.apiVersion}${path}`;
  await pace(c.shopDomain);
  let res: Response;
  try {
    res = await fetch(url, {
      method, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { 'X-Shopify-Access-Token': decryptSecret(c.accessTokenEnc), 'Content-Type': 'application/json', Accept: 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (e) { throw new ShopifyApiError('network', `Shopify unreachable: ${(e as Error).name}`); }

  // slow down as the bucket fills (header looks like "32/40")
  const lim = /^(\d+)\/(\d+)$/.exec(res.headers.get('x-shopify-shop-api-call-limit') ?? '');
  if (lim && Number(lim[1]) >= Number(lim[2]) - 4) nextSlot.set(c.shopDomain, Date.now() + 2000);

  let json: any = null;
  try { json = await res.json(); } catch { /* empty or non-JSON */ }
  if (res.status >= 200 && res.status < 300) return { status: res.status, json, headers: res.headers };

  const detail = typeof json?.errors === 'string' ? json.errors : json?.errors ? JSON.stringify(json.errors) : '';
  const safe = detail.slice(0, 300);
  if (res.status === 429) {
    const ra = Number(res.headers.get('retry-after'));
    nextSlot.set(c.shopDomain, Date.now() + (Number.isFinite(ra) && ra > 0 ? ra * 1000 : 2000));
    throw new ShopifyApiError('rate', 'Shopify rate limit', 429, Number.isFinite(ra) && ra > 0 ? ra : 2);
  }
  if (res.status === 401 || res.status === 402 || res.status === 403) throw new ShopifyApiError('auth', `Shopify rejected the credentials (${res.status})`, res.status);
  if (res.status === 404) throw new ShopifyApiError('notfound', 'Not found on Shopify', 404);
  if (res.status >= 300 && res.status < 400) throw new ShopifyApiError('server', `Unexpected redirect from Shopify (${res.status})`, res.status);
  if (res.status >= 500) throw new ShopifyApiError('server', `Shopify server error (${res.status})`, res.status);
  throw new ShopifyApiError('validation', `Shopify refused the request (${res.status}) ${safe}`.trim(), res.status);
}

/** OAuth code exchange (no access token yet; authenticated by the app's client id/secret). */
export async function exchangeAuthorizationCode(shop: string, clientId: string, clientSecret: string, code: string): Promise<{ accessToken: string; scope: string }> {
  let res: Response;
  try {
    res = await fetch(`${shopBaseUrl(shop)}/admin/oauth/access_token`, {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ client_id: clientId, client_secret: clientSecret, code }),
    });
  } catch (e) { throw new ShopifyApiError('network', `Shopify unreachable: ${(e as Error).name}`); }
  let json: any = null; try { json = await res.json(); } catch { /* */ }
  if (!res.ok || typeof json?.access_token !== 'string') throw new ShopifyApiError(res.status >= 500 ? 'server' : 'auth', `Shopify did not grant a token (${res.status})`, res.status);
  return { accessToken: json.access_token, scope: String(json.scope ?? '') };
}
