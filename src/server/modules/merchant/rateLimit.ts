// Rate limiting behind a store interface, so a Redis-backed store can replace the in-memory one when the API runs
// on several instances, with no change to the callers. Fixed one-minute windows, keyed per API key.
export interface RateLimitResult { allowed: boolean; limit: number; remaining: number; resetAt: number }

export interface RateLimitStore {
  hit(key: string, limit: number, windowMs: number): Promise<RateLimitResult>;
}

export class MemoryRateLimitStore implements RateLimitStore {
  private windows = new Map<string, { count: number; resetAt: number }>();

  async hit(key: string, limit: number, windowMs: number): Promise<RateLimitResult> {
    const now = Date.now();
    let w = this.windows.get(key);
    if (!w || w.resetAt <= now) {
      w = { count: 0, resetAt: now + windowMs };
      this.windows.set(key, w);
      if (this.windows.size > 10_000) for (const [k, v] of this.windows) if (v.resetAt <= now) this.windows.delete(k); // bound memory
    }
    w.count++;
    return { allowed: w.count <= limit, limit, remaining: Math.max(0, limit - w.count), resetAt: w.resetAt };
  }

  reset() { this.windows.clear(); }
}

let store: RateLimitStore = new MemoryRateLimitStore();
export const getRateLimitStore = () => store;
export const setRateLimitStore = (s: RateLimitStore) => { store = s; };
export const merchantRateLimit = () => Number(process.env.MERCHANT_API_RATE_LIMIT) || 120; // requests per minute per key
