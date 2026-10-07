// SwiftSend Pricing Engine - Lagos Logistics Dynamic Distance & Toll Calculator
import { LAGOS_ZONES } from '../constants/lagosZones';
import { PricingBreakdown } from '../types/delivery';

export interface PricingCalculationInput {
  pickupZoneId: string;
  dropoffZoneId: string;
  weightKg: number;
  isExpress: boolean;
  surgeMultiplier?: number;
}

/**
 * Calculates straight line distance (Haversine formula) in kilometers
 */
export function calculateHaversineDistanceKm(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  const R = 6371; // Earth radius in km
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  const straightKm = R * c;

  // Lagos urban road winding factor (detours, roundabouts, bridges)
  // Typically 1.32x to 1.45x the great-circle distance
  return Math.round(straightKm * 1.38 * 10) / 10;
}

/**
 * Determines whether the trip crosses the Lagos Lagoon / bridges (Mainland <-> Island)
 */
export function doesTripCrossBridge(pickupZoneId: string, dropoffZoneId: string): boolean {
  const pickup = LAGOS_ZONES.find((z) => z.id === pickupZoneId);
  const dropoff = LAGOS_ZONES.find((z) => z.id === dropoffZoneId);

  if (!pickup || !dropoff) return false;
  return pickup.region !== dropoff.region;
}

/**
 * Calculates delivery fare according to Nigerian dispatch pricing standards
 */
export function calculateDeliveryFare(input: PricingCalculationInput): PricingBreakdown {
  const pickup = LAGOS_ZONES.find((z) => z.id === input.pickupZoneId) || LAGOS_ZONES[0];
  const dropoff = LAGOS_ZONES.find((z) => z.id === input.dropoffZoneId) || LAGOS_ZONES[1];

  const distanceKm = Math.max(
    2.5,
    calculateHaversineDistanceKm(pickup.lat, pickup.lng, dropoff.lat, dropoff.lng)
  );

  // Estimated driving time in Lagos traffic (motorcycle courier speed ~22-30 km/h)
  const baseMinutes = Math.round((distanceKm / 24) * 60) + 12; // 12 mins for dispatch pickup/handover
  const crossesBridge = pickup.region !== dropoff.region;
  const estimatedMinutes = crossesBridge ? baseMinutes + 18 : baseMinutes;

  // Base fare
  const baseFareNgn = 800;

  // Distance rate: ₦150 per km
  const distanceFareNgn = Math.round(distanceKm * 150);

  // Weight surcharge: ₦100 per kg above 2kg threshold
  const excessWeight = Math.max(0, input.weightKg - 2);
  const weightSurchargeNgn = Math.round(excessWeight * 100);

  // Bridge crossing toll & interstate lagoon transit
  const bridgeTollSurchargeNgn = crossesBridge ? 600 : 0;

  // Express priority fee
  const expressSurchargeNgn = input.isExpress ? 500 : 0;

  // Surge multiplier (rain / 5PM Eko traffic)
  const surgeMultiplier = input.surgeMultiplier ?? (crossesBridge ? 1.15 : 1.0);

  // Subtotal before surge
  const rawSubtotal =
    baseFareNgn +
    distanceFareNgn +
    weightSurchargeNgn +
    bridgeTollSurchargeNgn +
    expressSurchargeNgn;

  const totalFareNgn = Math.round((rawSubtotal * surgeMultiplier) / 50) * 50; // round to neat ₦50

  // Revenue split: 85% to rider, 15% platform commission
  const platformFeeNgn = Math.round(totalFareNgn * 0.15);
  const riderPayoutNgn = totalFareNgn - platformFeeNgn;

  return {
    distanceKm,
    estimatedMinutes,
    baseFareNgn,
    distanceFareNgn,
    weightSurchargeNgn,
    bridgeTollSurchargeNgn,
    expressSurchargeNgn,
    surgeMultiplier,
    totalFareNgn,
    riderPayoutNgn,
    platformFeeNgn,
    crossesBridge,
  };
}

export function formatNgn(amount: number): string {
  return new Intl.NumberFormat('en-NG', {
    style: 'currency',
    currency: 'NGN',
    maximumFractionDigits: 0,
  }).format(amount);
}

// Aliases for compatibility
function nearestZoneId(lat: number, lng: number): string {
  return LAGOS_ZONES.reduce((best, z) =>
    calculateHaversineDistanceKm(lat, lng, z.lat, z.lng) < calculateHaversineDistanceKm(lat, lng, best.lat, best.lng) ? z : best,
  ).id;
}

// The booking form passes coordinates, not zone ids. Resolve the nearest zone so the on-screen estimate
// uses the same zones the server uses when it recomputes the price.
export const calculateDeliveryFee = (input: any): any => {
  const pickupZoneId =
    input.pickupZoneId || (input.pickupLat != null ? nearestZoneId(input.pickupLat, input.pickupLng) : 'yaba');
  const dropoffZoneId =
    input.dropoffZoneId || (input.dropoffLat != null ? nearestZoneId(input.dropoffLat, input.dropoffLng) : 'vi');
  return calculateDeliveryFare({
    pickupZoneId,
    dropoffZoneId,
    weightKg: input.packageWeightKg || input.weightKg || 2,
    isExpress: input.isExpress ?? false,
    surgeMultiplier: input.surgeMultiplier, // undefined => the engine default (same as the server: 1.15 across the lagoon)
  });
};

export const detectCrossesBridge = (pickupRegion: string, dropoffRegion: string): boolean => {
  return pickupRegion !== dropoffRegion;
};

