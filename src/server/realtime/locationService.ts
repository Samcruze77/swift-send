// Rider location: the single source of truth for authorization, validation, throttling, persistence and fan-out.
// Both transports call submitRiderLocation(): the Socket.io handler (foreground app / web) and POST /api/rider/location
// (mobile background task, where a long-lived socket is not reliable). Neither transport contains location logic.
//
// Rules (unchanged from the original socket implementation):
//   * the rider id always comes from the session, never from the payload
//   * a rider may publish for a delivery only while they hold it LIVE (accepted .. arrived) with an active assignment
//   * only accepted pings consume the throttle window; history rows are sampled, the latest position is always stored
//   * delivery:<id> subscribers are told via the 'rider.location' domain event (the socket server fans it out)
// A REST ping without a deliveryId targets the rider's live delivery if they have one, otherwise it only refreshes the
// rider's own position (so dispatch can find idle riders); it is never broadcast.
import { prisma } from '../db/prisma';
import { domainEvents } from '../domain/events';
import { HttpError } from '../http/errors';
import { calculateHaversineDistanceKm } from '../../services/pricingEngine';
import type { AuthenticatedUser } from '../auth/auth.types';
import { redisStrategy } from './redisClient';
import { persistLocation } from './locationStore';
import { nextSeq } from './seq';
import type { EtaUpdatePayload, TelemetryLocationPayload } from './tracking.events';

export const LIVE_STATUSES = ['RIDER_ACCEPTED', 'ARRIVED_AT_PICKUP', 'PICKED_UP', 'IN_TRANSIT', 'ARRIVED_AT_DESTINATION'];
const MIN_INTERVAL_MS = 500;
const HISTORY_INTERVAL_MS = Number(process.env.LOCATION_HISTORY_INTERVAL_MS) || 5000;

const lastAccepted = new Map<string, number>(); // riderId -> ms
const lastHistory = new Map<string, number>(); // riderId:deliveryId -> ms

export interface LocationInput { deliveryId?: unknown; lat?: unknown; lng?: unknown; speedKmh?: unknown; heading?: unknown; accuracyMeters?: unknown; batteryLevel?: unknown }
export interface LocationResult { accepted: boolean; reason?: 'throttled'; deliveryId: string | null; broadcast: boolean }

export async function submitRiderLocation(user: Pick<AuthenticatedUser, 'role' | 'riderId'>, p: LocationInput, opts: { allowIdle?: boolean } = {}): Promise<LocationResult> {
  const riderId = user.riderId;
  if (user.role !== 'RIDER' || !riderId) throw new HttpError(403, 'FORBIDDEN', 'Not allowed.');

  const lat = Number(p?.lat), lng = Number(p?.lng);
  if (p?.lat == null || p?.lng == null || !Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) throw new HttpError(400, 'INVALID_COORDINATES', 'Invalid coordinates.');

  const now = Date.now();
  const prev = lastAccepted.get(riderId);
  if (prev && now - prev < MIN_INTERVAL_MS) return { accepted: false, reason: 'throttled', deliveryId: null, broadcast: false };

  const live = {
    riderId, isDeleted: false, status: { in: LIVE_STATUSES as any },
    assignments: { some: { riderId, activeRiderKey: { not: null } } },
  };
  const wanted = typeof p?.deliveryId === 'string' && p.deliveryId ? p.deliveryId : null;
  if (p?.deliveryId != null && !wanted) throw new HttpError(400, 'INVALID_DELIVERY', 'Invalid delivery id.');
  const d = await prisma.delivery.findFirst({ where: wanted ? { id: wanted, ...live } : live, orderBy: { assignedAt: 'asc' } });

  const speedKmh = Math.max(0, Math.min(200, Number(p?.speedKmh) || 0));
  const heading = Number(p?.heading) || 0;
  const accuracyMeters = Number(p?.accuracyMeters) || 0;
  const batteryLevel = p?.batteryLevel != null && Number.isFinite(Number(p.batteryLevel)) ? Math.max(0, Math.min(100, Number(p.batteryLevel))) : undefined;

  if (!d) {
    if (wanted || !opts.allowIdle) throw new HttpError(409, 'NOT_ASSIGNED', 'You are not assigned to an active delivery with this id.');
    // Idle position refresh is only for riders who are actually available. An offline/suspended rider's client must stop
    // posting (the mobile task stops itself on this code), so location sharing cannot outlive going offline.
    const status = (await prisma.rider.findUnique({ where: { id: riderId }, select: { status: true } }))?.status;
    if (status !== 'AVAILABLE_ONLINE' && status !== 'ON_DELIVERY') throw new HttpError(409, 'RIDER_OFFLINE', 'You are offline; location sharing is not accepted.');
    lastAccepted.set(riderId, now);
    await Promise.all([redisStrategy.recordHeartbeat(riderId, batteryLevel), redisStrategy.updateGeoIndex(riderId, lat, lng)]);
    await persistLocation({ deliveryId: '', riderId, lat, lng, speedKmh, heading, batteryLevel, accuracyMeters }, false);
    return { accepted: true, deliveryId: null, broadcast: false };
  }

  lastAccepted.set(riderId, now); // only accepted pings consume the throttle window
  const payload: TelemetryLocationPayload = { deliveryId: d.id, riderId, lat, lng, speedKmh, heading, accuracyMeters, batteryLevel, timestamp: new Date().toISOString(), seq: nextSeq(d.id) };

  await Promise.all([redisStrategy.recordHeartbeat(riderId, batteryLevel), redisStrategy.updateGeoIndex(riderId, lat, lng), redisStrategy.cacheTelemetry(payload)]);
  const hKey = `${riderId}:${d.id}`;
  const wantHistory = now - (lastHistory.get(hKey) ?? 0) >= HISTORY_INTERVAL_MS;
  if (wantHistory) lastHistory.set(hKey, now);
  persistLocation({ deliveryId: d.id, riderId, lat, lng, speedKmh, heading, batteryLevel, accuracyMeters }, wantHistory).catch((e) => console.error('[locationStore] persist failed', e));

  const remainingKm = calculateHaversineDistanceKm(lat, lng, d.dropoffLatitude, d.dropoffLongitude);
  const eta: EtaUpdatePayload = { deliveryId: d.id, riderId, etaMinutes: Math.max(2, Math.round((remainingKm / Math.max(15, speedKmh || 22)) * 60)), distanceRemainingKm: remainingKm, updatedAt: payload.timestamp, seq: payload.seq! };
  domainEvents.publish('rider.location', { payload, eta });
  return { accepted: true, deliveryId: d.id, broadcast: true };
}

/** Test helper: forget throttle state. */
export const resetLocationThrottle = (includeHistory = false) => { lastAccepted.clear(); if (includeHistory) lastHistory.clear(); };
