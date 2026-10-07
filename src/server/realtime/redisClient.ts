// Redis Client Strategy & Presence Manager for SwiftSend Real-Time Logistics
import Redis from 'ioredis';
import { TelemetryLocationPayload, EtaUpdatePayload } from './tracking.events';

export interface RedisPresenceInfo {
  riderId: string;
  isOnline: boolean;
  lastHeartbeat: string;
  batteryLevel?: number;
}

// Redis is OPTIONAL. Without REDIS_URL the in-process adapter below provides presence/telemetry for a
// single instance. Redis is only needed to run multiple API instances (shared presence + Socket.io fan-out).
const REDIS_URL = process.env.REDIS_URL;

// Dual clients: command client & Pub/Sub subscriber client
export const redisCommand: Redis | null = REDIS_URL ? new Redis(REDIS_URL, {
  maxRetriesPerRequest: 1,
  lazyConnect: true,
  retryStrategy: (times) => (times <= 3 ? 1000 : null),
}) : null;

export const redisSubscriber: Redis | null = REDIS_URL ? new Redis(REDIS_URL, {
  maxRetriesPerRequest: 1,
  lazyConnect: true,
  retryStrategy: (times) => (times <= 3 ? 1000 : null),
}) : null;

let isRedisLive = false;

// In-memory cluster fallback if Redis is not locally provisioned
const mockPresenceStore = new Map<string, { expiresAt: number; batteryLevel: number; updatedAt: Date }>();
const mockTelemetryStore = new Map<string, TelemetryLocationPayload>();
const mockBreadcrumbsStore = new Map<string, TelemetryLocationPayload[]>();
const mockGeoStore = new Map<string, { lat: number; lng: number }>();
const mockSubscribers = new Map<string, Set<(message: string) => void>>();

export async function initRedis(): Promise<boolean> {
  if (!redisCommand || !redisSubscriber) {
    console.log("[Redis] REDIS_URL not set: using in-process presence adapter (single instance).");
    return false;
  }
  try {
    await redisCommand.connect();
    await redisSubscriber.connect();
    isRedisLive = true;
    console.log('[Redis] Connected to Redis cluster at', REDIS_URL);
    return true;
  } catch (err: any) {
    console.warn(`[Redis] Live Redis unavailable (${err.message}). Using resilient in-process Redis adapter.`);
    isRedisLive = false;
    return false;
  }
}

export const redisStrategy = {
  /**
   * 1. PRESENCE / HEARTBEAT DEAD-MAN SWITCH
   * Writes key rider:presence:<riderId> with 15s TTL.
   * If missing or expired, rider is offline.
   */
  async recordHeartbeat(riderId: string, batteryLevel: number = 100): Promise<void> {
    if (isRedisLive) {
      try {
        await redisCommand!.setex(`rider:presence:${riderId}`, 15, JSON.stringify({
          status: 'ONLINE',
          batteryLevel,
          timestamp: new Date().toISOString(),
        }));
        return;
      } catch (err) {
        console.error('[Redis] Heartbeat write failed:', err);
      }
    }

    // In-memory fallback
    mockPresenceStore.set(riderId, {
      expiresAt: Date.now() + 15000,
      batteryLevel,
      updatedAt: new Date(),
    });
  },

  /**
   * Checks if rider has a valid unexpired presence heartbeat
   */
  async isRiderOnline(riderId: string): Promise<boolean> {
    if (isRedisLive) {
      try {
        const val = await redisCommand!.get(`rider:presence:${riderId}`);
        return !!val;
      } catch (err) {
        console.error('[Redis] Check presence failed:', err);
      }
    }

    const presence = mockPresenceStore.get(riderId);
    if (!presence) return false;
    return Date.now() < presence.expiresAt;
  },

  /**
   * 2. GEOSPATIAL INDEXING (GEOADD)
   * Indexes rider coordinate into lagos:riders:geo
   */
  async updateGeoIndex(riderId: string, lat: number, lng: number): Promise<void> {
    if (isRedisLive) {
      try {
        // GEOADD in Redis expects: key longitude latitude member
        await (redisCommand as any).geoadd('lagos:riders:geo', lng, lat, riderId);
        return;
      } catch (err) {
        console.error('[Redis] GEOADD failed:', err);
      }
    }

    mockGeoStore.set(riderId, { lat, lng });
  },

  /**
   * 3. CACHE LATEST TELEMETRY
   * HSET rider:telemetry:<riderId>
   */
  async cacheTelemetry(telemetry: TelemetryLocationPayload): Promise<void> {
    if (isRedisLive) {
      try {
        await redisCommand!.hset(`rider:telemetry:${telemetry.riderId}`, {
          deliveryId: telemetry.deliveryId,
          lat: telemetry.lat.toString(),
          lng: telemetry.lng.toString(),
          speedKmh: telemetry.speedKmh.toString(),
          heading: telemetry.heading.toString(),
          batteryLevel: (telemetry.batteryLevel || 100).toString(),
          timestamp: telemetry.timestamp,
        });

        // Push to delivery breadcrumbs list & trim to last 100
        const breadcrumbKey = `delivery:breadcrumbs:${telemetry.deliveryId}`;
        await redisCommand!.lpush(breadcrumbKey, JSON.stringify(telemetry));
        await redisCommand!.ltrim(breadcrumbKey, 0, 99);
        await redisCommand!.expire(breadcrumbKey, 48 * 3600); // 48h TTL
        return;
      } catch (err) {
        console.error('[Redis] Cache telemetry failed:', err);
      }
    }

    mockTelemetryStore.set(telemetry.riderId, telemetry);

    const list = mockBreadcrumbsStore.get(telemetry.deliveryId) || [];
    list.unshift(telemetry);
    if (list.length > 100) list.pop();
    mockBreadcrumbsStore.set(telemetry.deliveryId, list);
  },

  /**
   * Fetch latest telemetry for a rider
   */
  async getLatestTelemetry(riderId: string): Promise<TelemetryLocationPayload | null> {
    if (isRedisLive) {
      try {
        const raw = await redisCommand!.hgetall(`rider:telemetry:${riderId}`);
        if (raw && raw.lat) {
          return {
            deliveryId: raw.deliveryId,
            riderId,
            lat: parseFloat(raw.lat),
            lng: parseFloat(raw.lng),
            speedKmh: parseFloat(raw.speedKmh || '0'),
            heading: parseFloat(raw.heading || '0'),
            accuracyMeters: 5,
            batteryLevel: parseInt(raw.batteryLevel || '100', 10),
            timestamp: raw.timestamp,
          };
        }
      } catch (err) {
        console.error('[Redis] getLatestTelemetry failed:', err);
      }
    }

    return mockTelemetryStore.get(riderId) || null;
  },

  /**
   * Fetch recent breadcrumbs for fast reconnect replay
   */
  async getBreadcrumbs(deliveryId: string, limit: number = 50): Promise<TelemetryLocationPayload[]> {
    if (isRedisLive) {
      try {
        const list = await redisCommand!.lrange(`delivery:breadcrumbs:${deliveryId}`, 0, limit - 1);
        return list.map((item) => JSON.parse(item));
      } catch (err) {
        console.error('[Redis] getBreadcrumbs failed:', err);
      }
    }

    return (mockBreadcrumbsStore.get(deliveryId) || []).slice(0, limit);
  },

  /**
   * 4. PUB/SUB BROADCASTING
   * Broadcasts to Redis channel for multi-node horizontal scalability
   */
  async publishDeliveryUpdate(deliveryId: string, eventName: string, payload: any): Promise<void> {
    const channel = `channel:delivery:${deliveryId}`;
    const message = JSON.stringify({ eventName, payload, publishedAt: new Date().toISOString() });

    if (isRedisLive) {
      try {
        await redisCommand!.publish(channel, message);
        return;
      } catch (err) {
        console.error('[Redis] Publish failed:', err);
      }
    }

    const listeners = mockSubscribers.get(channel);
    if (listeners) {
      listeners.forEach((callback) => callback(message));
    }
  },

  /**
   * Subscribe to Redis channel
   */
  subscribeToDeliveryChannel(deliveryId: string, callback: (message: string) => void): () => void {
    const channel = `channel:delivery:${deliveryId}`;

    if (isRedisLive) {
      redisSubscriber!.subscribe(channel);
      const handler = (ch: string, msg: string) => {
        if (ch === channel) callback(msg);
      };
      redisSubscriber!.on('message', handler);
      return () => {
        redisSubscriber!.unsubscribe(channel);
        redisSubscriber!.off('message', handler);
      };
    }

    if (!mockSubscribers.has(channel)) {
      mockSubscribers.set(channel, new Set());
    }
    mockSubscribers.get(channel)!.add(callback);

    return () => {
      mockSubscribers.get(channel)?.delete(callback);
    };
  },
};
