// Delivery handover OTP. Nothing is stored: the 4-digit code is HMAC(secret, deliveryId:version),
// so a database leak reveals no codes, and an admin can invalidate a code by bumping `otpVersion`.
// Only the delivery's owner ever sees it; verification is attempt-limited (see delivery.service).
import crypto from 'crypto';
import { otpSecret } from '../../config/env';

export const MAX_OTP_ATTEMPTS = 5;

export function deriveOtp(deliveryId: string, version: number): string {
  const mac = crypto.createHmac('sha256', otpSecret()).update(`${deliveryId}:${version}`).digest();
  return (mac.readUInt32BE(0) % 10000).toString().padStart(4, '0');
}

export function otpMatches(deliveryId: string, version: number, candidate: string): boolean {
  const expected = Buffer.from(deriveOtp(deliveryId, version));
  const given = Buffer.from(String(candidate));
  return expected.length === given.length && crypto.timingSafeEqual(expected, given);
}
