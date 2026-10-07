// Webhook signing/verification. Outbound: Swift-Send signs deliveries to merchant endpoints.
// Inbound: verifies payment-provider callbacks. Constant-time comparisons throughout.
import crypto from 'crypto';

export const SIGNATURE_HEADER = 'x-swiftsend-signature';
const DEFAULT_TOLERANCE_SECONDS = 300;

function hmac(algo: 'sha256' | 'sha512', secret: string, data: string | Buffer): string {
  return crypto.createHmac(algo, secret).update(data).digest('hex');
}

function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

/** Header value `t=<unix>,v1=<hmac>` over `${t}.${rawBody}`; the timestamp blocks replays. */
export function signWebhook(secret: string, rawBody: string, timestamp = Math.floor(Date.now() / 1000)): string {
  return `t=${timestamp},v1=${hmac('sha256', secret, `${timestamp}.${rawBody}`)}`;
}

export function verifyWebhook(
  secret: string,
  rawBody: string,
  header: string | undefined,
  toleranceSeconds = DEFAULT_TOLERANCE_SECONDS,
  nowSeconds = Math.floor(Date.now() / 1000),
): boolean {
  if (!secret || !header) return false;
  const parts = Object.fromEntries(header.split(',').map(p => p.trim().split('=') as [string, string]));
  const t = Number(parts.t);
  if (!Number.isInteger(t) || !parts.v1) return false;
  if (Math.abs(nowSeconds - t) > toleranceSeconds) return false;
  return safeEqual(parts.v1, hmac('sha256', secret, `${t}.${rawBody}`));
}

/** Paystack: x-paystack-signature = HMAC-SHA512(rawBody, secretKey). */
export function verifyPaystackSignature(secret: string, rawBody: string | Buffer, header: string | undefined): boolean {
  if (!secret || !header) return false;
  return safeEqual(header, hmac('sha512', secret, rawBody));
}
