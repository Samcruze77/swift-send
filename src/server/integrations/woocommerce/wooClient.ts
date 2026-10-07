// Minimal WooCommerce REST client (wc/v3). Rules it enforces for EVERY call:
//   * SSRF: the store host is merchant-chosen, so the address the socket really connects to is validated inside a custom `lookup` (private,
//     loopback, link-local, CGNAT, multicast and metadata ranges are refused; this also defeats DNS rebinding because the checked address is the
//     one used). IP-literal hosts are refused before any connection. Only dev/test (ALLOW_PRIVATE_WEBHOOK_TARGETS) may use localhost or http.
//   * redirects are NEVER followed (a redirect could carry our Basic-auth credentials to another host); responses are size-capped; calls time out.
//   * credentials are decrypted only here, only for the call, sent as HTTP Basic over https (WooCommerce's documented scheme), never in a URL,
//     and never put into an error message or log.
//   * per-store pacing plus a persisted pause on 429 / Retry-After (hosting plans, WAFs and plugins rate limit; WooCommerce itself does not).
//   * every failure is classified so callers can retry, give up, or treat the credentials as revoked. Only 401 means "revoked": a 403 can be a
//     read-only key or a security plugin/WAF and is retried then surfaced, never an automatic disconnect.
// Implemented from WooCommerce's documentation; NOT yet exercised against a real store.
import dns from 'dns';
import http from 'http';
import https from 'https';
import net from 'net';
import { decryptSecret } from '../../config/secretBox';
import { allowPrivateTargets, isPrivateAddress } from '../../modules/webhooks/outbound';

export type WooErrorKind = 'auth' | 'forbidden' | 'rate' | 'notfound' | 'validation' | 'server' | 'network' | 'blocked';

export class WooApiError extends Error {
  constructor(public kind: WooErrorKind, message: string, public status?: number, public retryAfterSec?: number, public wcCode?: string) {
    super(message);
    this.name = 'WooApiError';
  }
  get retryable() { return this.kind === 'rate' || this.kind === 'server' || this.kind === 'network' || this.kind === 'forbidden'; }
}

export interface WooCredentials { siteUrl: string; consumerKeyEnc: string | null; consumerSecretEnc: string | null }
export interface WooResponse<T = any> { status: number; json: T; headers: http.IncomingHttpHeaders }

const TIMEOUT_MS = 20_000; // shared hosting is slow
const MAX_BYTES = 2 * 1024 * 1024;
const minInterval = () => Number(process.env.WOOCOMMERCE_MIN_INTERVAL_MS ?? 500);
const nextSlot = new Map<string, number>(); // site -> earliest time of the next call (process-local pacing; persisted pauses live in the DB)

async function pace(site: string) {
  const now = Date.now();
  const at = Math.max(now, nextSlot.get(site) ?? 0);
  nextSlot.set(site, at + minInterval());
  if (at > now) await new Promise((r) => setTimeout(r, at - now));
}

/** Test helper. */
export const resetWooPacing = () => nextSlot.clear();

/** `lookup` hook: resolve, then refuse unless EVERY returned address is public. The socket can only connect to what this returns. */
function guardedLookup(hostname: string, options: any, cb: (err: Error | null, address?: any, family?: number) => void) {
  dns.lookup(hostname, { ...options, all: true }, (err, addrs) => {
    if (err) return cb(err);
    const list = addrs as unknown as dns.LookupAddress[];
    if (!list.length) return cb(new Error('unresolvable'));
    if (!allowPrivateTargets() && list.some((a) => isPrivateAddress(a.address))) return cb(Object.assign(new Error('blocked_address'), { code: 'EBLOCKED' }));
    if (options?.all) cb(null, list); else cb(null, list[0].address, list[0].family);
  });
}

function classify(status: number, json: any, headers: http.IncomingHttpHeaders): WooApiError {
  const wcCode = typeof json?.code === 'string' ? json.code.slice(0, 80) : undefined;
  const msg = typeof json?.message === 'string' ? json.message.replace(/<[^>]*>/g, '').slice(0, 200) : '';
  if (status === 429) {
    const ra = Number(headers['retry-after']);
    return new WooApiError('rate', 'The store asked us to slow down', 429, Number.isFinite(ra) && ra > 0 ? Math.min(ra, 3600) : 30, wcCode);
  }
  if (status === 401) return new WooApiError('auth', 'The store rejected the REST API credentials (401)', 401, undefined, wcCode);
  if (status === 403) return new WooApiError('forbidden', `The store refused the request (403): the API key may be read-only or a security plugin is blocking it. ${msg}`.trim(), 403, undefined, wcCode);
  if (status === 404) {
    // a missing ORDER answers with a WooCommerce error code; a missing REST API (permalinks, plugin off) answers rest_no_route or an HTML page
    if (wcCode && /invalid_id|not_found|invalid_order/.test(wcCode)) return new WooApiError('notfound', 'Not found on the store', 404, undefined, wcCode);
    return new WooApiError('server', 'The WooCommerce REST API is not reachable at this address (404). Check permalinks and that WooCommerce is active.', 404, undefined, wcCode);
  }
  if (status >= 500) return new WooApiError('server', `The store returned an error (${status})`, status, undefined, wcCode);
  if (status >= 300 && status < 400) return new WooApiError('server', `The store redirected the request (${status}); use the exact https address of the store`, status);
  return new WooApiError('validation', `The store refused the request (${status}) ${msg}`.trim(), status, undefined, wcCode);
}

export async function wooRequest<T = any>(c: WooCredentials, method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<WooResponse<T>> {
  if (!c.consumerKeyEnc || !c.consumerSecretEnc) throw new WooApiError('auth', 'No credentials (connection disconnected or revoked).');
  let url: URL;
  try { url = new URL(`${c.siteUrl}/wp-json/wc/v3${path}`); } catch { throw new WooApiError('blocked', 'Invalid store address.'); }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && allowPrivateTargets())) throw new WooApiError('blocked', 'Stores must use https.');
  if (net.isIP(host) && !allowPrivateTargets()) throw new WooApiError('blocked', 'Stores must use a host name, not an IP address.');
  await pace(c.siteUrl);

  const auth = Buffer.from(`${decryptSecret(c.consumerKeyEnc)}:${decryptSecret(c.consumerSecretEnc)}`).toString('base64');
  const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
  const mod = url.protocol === 'https:' ? https : http;

  const res = await new Promise<{ status: number; headers: http.IncomingHttpHeaders; text: string }>((resolve, reject) => {
    const req = mod.request(url, {
      method, lookup: guardedLookup as any, // eslint-disable-line @typescript-eslint/no-explicit-any
      headers: { Authorization: `Basic ${auth}`, Accept: 'application/json', 'User-Agent': 'SwiftSend-WooCommerce/1', ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': String(payload.length) } : {}) },
    }, (r) => {
      const chunks: Buffer[] = []; let size = 0;
      r.on('data', (d: Buffer) => { size += d.length; if (size > MAX_BYTES) { req.destroy(new Error('response_too_large')); return; } chunks.push(d); });
      r.on('end', () => resolve({ status: r.statusCode ?? 0, headers: r.headers, text: Buffer.concat(chunks).toString('utf8') }));
      r.on('error', reject);
    });
    req.setTimeout(TIMEOUT_MS, () => req.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })));
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  }).catch((e: any) => {
    if (e?.code === 'EBLOCKED' || e?.message === 'blocked_address') throw new WooApiError('blocked', 'The store address resolves to a private or reserved network address.');
    throw new WooApiError('network', `The store is unreachable (${String(e?.code ?? e?.message ?? 'error').slice(0, 40)})`);
  });

  let json: any = null;
  try { json = res.text ? JSON.parse(res.text) : null; } catch { /* HTML or empty body */ }
  if (res.status >= 200 && res.status < 300) {
    if (json === null && method !== 'DELETE') throw new WooApiError('server', 'The store answered with something other than JSON (is this a WooCommerce store?)', res.status);
    return { status: res.status, json, headers: res.headers };
  }
  const err = classify(res.status, json, res.headers);
  if (err.kind === 'rate') nextSlot.set(c.siteUrl, Date.now() + (err.retryAfterSec ?? 30) * 1000);
  throw err;
}
