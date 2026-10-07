// A WooCommerce store lives at an ARBITRARY merchant-chosen URL, so unlike Shopify (always <name>.myshopify.com) the address itself is
// attacker-influenced input that we later call from our servers. Two layers protect the platform (SSRF):
//   1. normalizeSiteUrl(): purely syntactic. https only, a real DNS name (no IP literals, no "localhost"-style single labels), no credentials,
//      no query/fragment, a plain path prefix at most. The canonical form is also the store's identity.
//   2. wooClient: at CONNECT time the resolved addresses are checked (the socket can only ever use an address that passed), so a hostname that
//      resolves or later re-resolves to a private/loopback/link-local/metadata address is refused (DNS rebinding included).
// Test/dev stand-ins on localhost are permitted only when ALLOW_PRIVATE_WEBHOOK_TARGETS=true, which production refuses to start with.
import net from 'net';
import { allowPrivateTargets } from '../../modules/webhooks/outbound';

const HOST_RE = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const PATH_RE = /^(\/[a-z0-9._~-]+)*$/i;

/** Returns the canonical site URL (origin + optional path prefix, no trailing slash), or null when it is not acceptable. */
export function normalizeSiteUrl(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const raw = input.trim();
  if (!raw || raw.length > 200) return null;
  if (/(^|\/)\.\.?(\/|$)/.test(raw.replace(/^[a-z][a-z0-9+.-]*:\/\//i, ''))) return null; // dot segments would be silently resolved by the URL parser; refuse instead
  let u: URL;
  try { u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`); } catch { return null; }
  const dev = allowPrivateTargets();
  if (u.protocol !== 'https:' && !(dev && u.protocol === 'http:')) return null;
  if (u.username || u.password || u.search || u.hash) return null;
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (net.isIP(host)) { if (!dev) return null; }
  else if (!HOST_RE.test(host) && !(dev && (host === 'localhost' || host.endsWith('.localhost')))) return null;
  const path = u.pathname.replace(/\/+$/, '');
  if (!PATH_RE.test(path)) return null;
  const port = u.port && !((u.protocol === 'https:' && u.port === '443') || (u.protocol === 'http:' && u.port === '80')) ? `:${u.port}` : '';
  return `${u.protocol}//${net.isIPv6(host) ? `[${host}]` : host}${port}${path}`;
}

/** Short stable key for external references (<= 60 chars): the host+path, or a hash prefix when that is too long. */
export function siteKey(siteUrl: string, hash: (s: string) => string): string {
  const k = siteUrl.replace(/^https?:\/\//, '');
  return k.length <= 60 ? k : hash(siteUrl).slice(0, 16);
}
