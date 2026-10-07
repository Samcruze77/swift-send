// Authenticated encryption (AES-256-GCM) for secrets we must be able to read back, e.g. webhook signing secrets
// (unlike API keys, which are only ever hashed). The key comes from ENCRYPTION_KEY (required in production).
// Format: v1.<iv>.<tag>.<ciphertext> (base64url).
import crypto from 'crypto';
import { isProduction } from './env';

const DEV_KEY = 'swiftsend-dev-only-encryption-key-not-for-production';

function key(): Buffer {
  const k = process.env.ENCRYPTION_KEY;
  if (!k && isProduction()) throw new Error('ENCRYPTION_KEY must be set in production');
  return crypto.createHash('sha256').update(k || DEV_KEY).digest();
}

export function encryptSecret(plain: string): string {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return ['v1', iv.toString('base64url'), c.getAuthTag().toString('base64url'), enc.toString('base64url')].join('.');
}

export function decryptSecret(boxed: string): string {
  const [v, iv, tag, data] = boxed.split('.');
  if (v !== 'v1' || !iv || !tag || !data) throw new Error('Unsupported secret format');
  const d = crypto.createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64url'));
  d.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([d.update(Buffer.from(data, 'base64url')), d.final()]).toString('utf8');
}
