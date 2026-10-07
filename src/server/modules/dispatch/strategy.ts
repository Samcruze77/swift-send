// Dispatch strategy: ranks eligible riders for a delivery. The dispatch service owns eligibility, claiming and
// bookkeeping; a strategy only answers "in what order should we offer this job?". A smarter algorithm (load
// balancing, ETA from live traffic, ML scoring...) is a new class + setDispatchStrategy(), with no domain changes.
import { calculateHaversineDistanceKm } from '../../../services/pricingEngine';

export interface DispatchCandidate {
  riderId: string;
  rating: number;
  acceptanceRate: number;
  lat: number | null;
  lng: number | null;
  lastSeenAt: Date | null;
}

export interface DispatchRequest {
  deliveryId: string;
  pickupLat: number;
  pickupLng: number;
  dropoffLat: number;
  dropoffLng: number;
  weightKg: number;
  isExpress: boolean;
}

export interface RankedCandidate {
  riderId: string;
  /** Lower is better. For the nearest strategy this is kilometres to the pickup point. */
  score: number;
}

export interface DispatchStrategy {
  readonly name: string;
  /** Return candidates best-first; omit riders the strategy considers ineligible. Must be deterministic. */
  rank(req: DispatchRequest, candidates: DispatchCandidate[]): RankedCandidate[];
}

const UNKNOWN_LOCATION_KM = 9_999;

/**
 * First strategy: nearest available rider to the pickup point.
 * Deterministic: ties on distance break by higher rating, then higher acceptance rate, then rider id.
 * Riders with no known position are still eligible but rank after every rider with a position.
 */
export class NearestAvailableStrategy implements DispatchStrategy {
  readonly name = 'nearest-available-v1';
  constructor(private maxRadiusKm = Number(process.env.DISPATCH_MAX_RADIUS_KM) || 40) {}

  rank(req: DispatchRequest, candidates: DispatchCandidate[]): RankedCandidate[] {
    return candidates
      .map((c) => {
        const km = c.lat != null && c.lng != null ? calculateHaversineDistanceKm(c.lat, c.lng, req.pickupLat, req.pickupLng) : UNKNOWN_LOCATION_KM;
        return { c, km };
      })
      .filter(({ km }) => km === UNKNOWN_LOCATION_KM || km <= this.maxRadiusKm)
      .sort((a, b) => a.km - b.km || b.c.rating - a.c.rating || b.c.acceptanceRate - a.c.acceptanceRate || a.c.riderId.localeCompare(b.c.riderId))
      .map(({ c, km }) => ({ riderId: c.riderId, score: Math.round(km * 100) / 100 }));
  }
}

let active: DispatchStrategy = new NearestAvailableStrategy();
export const getDispatchStrategy = (): DispatchStrategy => active;
export const setDispatchStrategy = (s: DispatchStrategy) => { active = s; };
