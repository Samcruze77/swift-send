// Shared helpers for integration tests (real HTTP + real PostgreSQL via the harness).
import assert from 'node:assert/strict';
import crypto from 'crypto';
import type { Harness } from './harness';

export const GOOD_PW = 'Str0ng!Passw0rd';
export const rnd = () => crypto.randomBytes(4).toString('hex');
export const digits = (n: number) => Array.from({ length: n }, () => crypto.randomInt(0, 10)).join('');

export const deliveryBody = (over: Record<string, unknown> = {}) => ({
  pickupAddress: '12 Admiralty Way, Lekki Phase 1', pickupZone: 'Lekki Phase 1', pickupLat: 6.4474, pickupLng: 3.4842,
  dropoffAddress: '14 Adeola Odeku, Victoria Island', dropoffZone: 'Victoria Island (VI)', dropoffLat: 6.4281, dropoffLng: 3.4219,
  dropoffReceiverName: 'Dr. Obi', dropoffReceiverPhone: '+2348031112222', description: 'Parcel', weightKg: 1.5, ...over,
});

/**
 * Polls `read` until `done(value)` holds or `timeoutMs` passes, then returns the last value (assert on it).
 * For work the server finishes after replying (post-commit refund attempts, background location writes),
 * which a slow CI machine may not have finished by the time the test's next request arrives.
 */
export async function eventually<T>(read: () => Promise<T>, done: (v: T) => boolean, timeoutMs = 5000): Promise<T> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await read();
    if (done(v) || Date.now() > end) return v;
    await new Promise((r) => setTimeout(r, 25));
  }
}

// 1x1 PNG
export const TINY_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

export function makeKit(h: Harness, resetLimits: () => void) {
  const kit = {
    async signup(role: 'CUSTOMER' | 'BUSINESS_OWNER' | 'RIDER' = 'CUSTOMER', extra: Record<string, unknown> = {}) {
      resetLimits();
      const email = `u${rnd()}@example.com`;
      const r = await h.call('POST', '/api/auth/signup', { body: { email, phoneNumber: `080${digits(8)}`, password: GOOD_PW, fullName: 'Test User', role, ...extra } });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      return { email, token: r.body.tokens.accessToken as string, user: r.body.user };
    },
    /** Real funding path via the provider sandbox. */
    async topup(token: string, amountNgn: number) {
      const r = await h.call('POST', '/api/wallet/topup', { token, body: { amountNgn, gateway: 'PAYSTACK' } });
      if (r.status === 200) await h.sandbox.complete(r.body.payment.reference, true);
      return r;
    },
    async wallet(token: string) { return (await h.call('GET', '/api/wallet', { token })).body.data; },
    /** Ends every live assignment and makes every verified rider available (test isolation). */
    async freeRiders() {
      await h.prisma.dispatchAssignment.updateMany({ where: { activeRiderKey: { not: null } }, data: { status: 'CANCELLED', activeRiderKey: null, activeDeliveryKey: null, endedAt: new Date() } });
      await h.prisma.rider.updateMany({ where: { isVerified: true }, data: { status: 'AVAILABLE_ONLINE', lastSeenAt: new Date() } });
    },
    /** Make exactly the listed riders (by user email) available, everyone else offline. */
    async onlyRiders(emails: string[], positions: Record<string, [number, number]> = {}) {
      await kit.freeRiders();
      await h.prisma.rider.updateMany({ where: { isVerified: true }, data: { status: 'OFFLINE' } });
      for (const e of emails) {
        const u = await h.prisma.user.findUniqueOrThrow({ where: { email: e } });
        const [lat, lng] = positions[e] ?? [null, null];
        await h.prisma.rider.update({ where: { userId: u.id }, data: { status: 'AVAILABLE_ONLINE', lastSeenAt: new Date(), ...(lat != null ? { currentLatitude: lat, currentLongitude: lng } : {}) } });
      }
    },
    async create(token: string, over: Record<string, unknown> = {}, headers: Record<string, string> = {}) {
      return h.call('POST', '/api/deliveries', { token, body: deliveryBody(over), headers });
    },
    async riderToken(riderId: string) {
      const r = await h.prisma.rider.findUniqueOrThrow({ where: { id: riderId }, include: { user: true } });
      return (await h.login(r.user.email)).token;
    },
    status: (token: string, id: string, nextStatus: string, reason?: string) => h.call('POST', `/api/deliveries/${id}/status`, { token, body: { nextStatus, reason } }),
    async get(token: string, id: string) { return (await h.call('GET', `/api/deliveries/${id}`, { token })).body.data; },
    /** Walks an assigned rider through accept -> pickup -> in transit. */
    async toInTransit(riderTok: string, id: string) {
      assert.equal((await h.call('POST', `/api/deliveries/${id}/accept`, { token: riderTok, body: {} })).status, 200);
      for (const s of ['ARRIVED_AT_PICKUP', 'PICKED_UP', 'IN_TRANSIT']) assert.equal((await kit.status(riderTok, id, s)).status, 200, s);
    },
  };
  return kit;
}
