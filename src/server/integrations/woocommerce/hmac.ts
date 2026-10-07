// WooCommerce webhook authenticity (https://woocommerce.github.io/woocommerce-rest-api-docs/#webhooks):
//   header X-WC-Webhook-Signature = base64( HMAC-SHA256( the webhook's secret, RAW request body ) ).
// The secret is chosen by US when the webhook is created through the REST API, so it is generated per connection (never shared between stores)
// and stored encrypted. The signature covers the body only; WooCommerce sends no timestamp, so replays are handled in the service
// (body-hash de-duplication + a freshness check on the order's own modification time + order-level idempotency).
// Comparisons are constant-time and length-safe. Implemented from WooCommerce's documentation; NOT yet exercised against a real store.
import crypto from 'crypto';

export function wooSignature(secret: string, rawBody: Buffer | string): string {
  return crypto.createHmac('sha256', secret).update(rawBody).digest('base64');
}

export function verifyWooSignature(secret: string | undefined | null, rawBody: Buffer | undefined, header: string | string[] | undefined): boolean {
  if (!secret || !rawBody || typeof header !== 'string' || !header) return false;
  const a = Buffer.from(wooSignature(secret, rawBody)); const b = Buffer.from(header);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export const newWebhookSecret = () => crypto.randomBytes(32).toString('base64url');
