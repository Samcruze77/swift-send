// Shopify's two HMAC schemes (https://shopify.dev/docs/apps/build/webhooks/subscribe/https#step-2-validate-the-origin-of-your-webhook
// and https://shopify.dev/docs/apps/build/authentication-authorization/access-tokens/authorization-code-grant):
//
//   * WEBHOOKS: header X-Shopify-Hmac-Sha256 = base64( HMAC-SHA256( app client secret, RAW request body ) ).
//     It covers the body only, NOT the other headers; so the shop/topic headers are never trusted for anything but choosing what to look up,
//     and replays are stopped by de-duplicating the webhook id (see shopify.service).
//   * OAUTH redirects (and other signed query strings): query parameter `hmac` = hex( HMAC-SHA256( client secret, the other query
//     parameters sorted by key, joined as key=value with & ) ). `&` and `%` inside keys/values are percent-encoded before joining.
//
// Comparisons are constant-time and length-safe. Implemented from Shopify's documentation; NOT yet exercised against a real Shopify store.
import crypto from 'crypto';

function safeEqual(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function webhookHmac(secret: string, rawBody: Buffer | string): string {
  return crypto.createHmac('sha256', secret).update(rawBody).digest('base64');
}

export function verifyWebhookHmac(secret: string | undefined, rawBody: Buffer | undefined, header: string | string[] | undefined): boolean {
  if (!secret || !rawBody || typeof header !== 'string' || !header) return false;
  return safeEqual(Buffer.from(webhookHmac(secret, rawBody)), Buffer.from(header));
}

const enc = (s: string, isKey: boolean) => s.replace(/%/g, '%25').replace(/&/g, '%26').replace(isKey ? /=/g : /(?!)/g, '%3D');

/** The exact message Shopify signs for a query string. */
export function oauthMessage(query: Record<string, string | string[] | undefined>): string {
  return Object.keys(query)
    .filter((k) => k !== 'hmac' && k !== 'signature')
    .sort()
    .map((k) => { const v = query[k]; return `${enc(k, true)}=${enc(Array.isArray(v) ? v.join(',') : String(v ?? ''), false)}`; })
    .join('&');
}

export function oauthHmac(secret: string, query: Record<string, string | string[] | undefined>): string {
  return crypto.createHmac('sha256', secret).update(oauthMessage(query)).digest('hex');
}

export function verifyOAuthHmac(secret: string | undefined, query: Record<string, string | string[] | undefined>): boolean {
  const given = query.hmac;
  if (!secret || typeof given !== 'string' || !/^[0-9a-f]{64}$/i.test(given)) return false;
  return safeEqual(Buffer.from(oauthHmac(secret, query)), Buffer.from(given.toLowerCase()));
}
