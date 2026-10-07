import { LAGOS_ZONES } from '../../../constants/lagosZones';
import type { LagosZone } from '../../../types/delivery';
import { calculateHaversineDistanceKm } from '../../../services/pricingEngine';

/** Resolves a zone from an id or display name; falls back to the nearest zone to the coordinates. */
export function resolveZone(hint: string | undefined, lat: number, lng: number): LagosZone {
  if (hint) {
    const h = hint.trim().toLowerCase();
    const hit = LAGOS_ZONES.find((z) => z.id.toLowerCase() === h || z.name.toLowerCase() === h);
    if (hit) return hit;
  }
  return LAGOS_ZONES.reduce((best, z) =>
    calculateHaversineDistanceKm(lat, lng, z.lat, z.lng) < calculateHaversineDistanceKm(lat, lng, best.lat, best.lng) ? z : best,
  );
}
