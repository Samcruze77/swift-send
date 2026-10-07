// Proof-of-delivery helpers. Storage itself is the swappable ObjectStorage in src/server/storage (local disk in
// development, S3-compatible object storage in production). Files are only addressed by server-generated keys and are
// served through an authorised API route, never by a public bucket URL.
import crypto from 'crypto';

export { getStorage, setStorage } from '../../storage';

export const MAX_PROOF_BYTES = 2 * 1024 * 1024;

/** Identifies the image type from its first bytes (never trusts the client's declared mime type). */
export function sniffImage(buf: Buffer): { mime: string; ext: string } | null {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { mime: 'image/jpeg', ext: 'jpg' };
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { mime: 'image/png', ext: 'png' };
  if (buf.length > 12 && buf.subarray(0, 4).toString() === 'RIFF' && buf.subarray(8, 12).toString() === 'WEBP') return { mime: 'image/webp', ext: 'webp' };
  return null;
}

export const newProofKey = (deliveryId: string, ext: string) => `proofs/${deliveryId}/${crypto.randomUUID()}.${ext}`;
