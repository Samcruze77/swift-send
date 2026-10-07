// SwiftSend Google Maps Distance Matrix Integration Service
import { GeoPoint, VehicleType, DistanceMatrixResult } from './pricing.types';

interface CacheEntry {
  result: DistanceMatrixResult;
  timestamp: number;
}

export class GoogleDistanceMatrixService {
  private readonly apiKey: string;
  private readonly cache = new Map<string, CacheEntry>();
  private readonly cacheTtlMs = 15 * 60 * 1000; // 15 minutes TTL

  constructor() {
    // This module is also bundled into the browser by the pricing calculator modal, where `process` does not exist.
    const env = typeof process !== 'undefined' ? process.env : ({} as Record<string, string | undefined>);
    this.apiKey = env.GOOGLE_MAPS_API_KEY || env.VITE_GOOGLE_MAPS_API_KEY || '';
  }

  /**
   * Generates a quantized cache key based on ~100m coordinate precision
   */
  private getCacheKey(origin: GeoPoint, destination: GeoPoint, vehicleType: VehicleType): string {
    const oLat = origin.lat.toFixed(3);
    const oLng = origin.lng.toFixed(3);
    const dLat = destination.lat.toFixed(3);
    const dLng = destination.lng.toFixed(3);
    return `${oLat},${oLng}_to_${dLat},${dLng}_${vehicleType}`;
  }

  /**
   * Primary method: Fetches distance and traffic duration from Google Maps Distance Matrix API
   * with automatic cached hit and resilient fallback.
   */
  async getDistanceAndDuration(
    origin: GeoPoint,
    destination: GeoPoint,
    vehicleType: VehicleType = 'MOTORCYCLE'
  ): Promise<DistanceMatrixResult> {
    const cacheKey = this.getCacheKey(origin, destination, vehicleType);
    const cached = this.cache.get(cacheKey);

    if (cached && Date.now() - cached.timestamp < this.cacheTtlMs) {
      return cached.result;
    }

    if (this.apiKey) {
      try {
        const mode = vehicleType === 'MOTORCYCLE' ? 'driving' : 'driving';
        const url = new URL('https://maps.googleapis.com/maps/api/distancematrix/json');
        url.searchParams.append('origins', `${origin.lat},${origin.lng}`);
        url.searchParams.append('destinations', `${destination.lat},${destination.lng}`);
        url.searchParams.append('mode', mode);
        url.searchParams.append('departure_time', 'now');
        url.searchParams.append('traffic_model', 'best_guess');
        url.searchParams.append('key', this.apiKey);

        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 4000); // 4 second timeout guard

        const response = await fetch(url.toString(), {
          signal: controller.signal,
          headers: { 'Accept': 'application/json' },
        });

        clearTimeout(timeoutId);

        if (response.ok) {
          const data: any = await response.json();
          if (data.status === 'OK' && data.rows?.[0]?.elements?.[0]?.status === 'OK') {
            const element = data.rows[0].elements[0];
            const distanceMeters = element.distance.value;
            const durationSeconds = element.duration.value;
            const durationInTrafficSeconds = element.duration_in_traffic
              ? element.duration_in_traffic.value
              : durationSeconds;

            const distanceKm = Math.round((distanceMeters / 1000) * 10) / 10;
            const trafficDelayMinutes = Math.max(0, Math.round((durationInTrafficSeconds - durationSeconds) / 60));
            const congestionRatio = durationSeconds > 0 ? durationInTrafficSeconds / durationSeconds : 1.0;

            const result: DistanceMatrixResult = {
              distanceMeters,
              distanceKm,
              durationSeconds,
              durationInTrafficSeconds,
              trafficDelayMinutes,
              congestionRatio: Math.round(congestionRatio * 100) / 100,
              source: 'GOOGLE_MAPS_API',
            };

            this.cache.set(cacheKey, { result, timestamp: Date.now() });
            return result;
          }
        }
      } catch (err) {
        // Fall back gracefully to Haversine + Lagos urban detour model
      }
    }

    // High-fidelity fallback calculation
    const fallbackResult = this.calculateFallbackDistance(origin, destination, vehicleType);
    this.cache.set(cacheKey, { result: fallbackResult, timestamp: Date.now() });
    return fallbackResult;
  }

  /**
   * Resilient Fallback: Haversine distance with Lagos urban detour factor (1.38x)
   * and realistic traffic simulation.
   */
  calculateFallbackDistance(
    origin: GeoPoint,
    destination: GeoPoint,
    vehicleType: VehicleType
  ): DistanceMatrixResult {
    const R = 6371; // Earth radius in km
    const dLat = ((destination.lat - origin.lat) * Math.PI) / 180;
    const dLon = ((destination.lng - origin.lng) * Math.PI) / 180;
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos((origin.lat * Math.PI) / 180) *
        Math.cos((destination.lat * Math.PI) / 180) *
        Math.sin(dLon / 2) *
        Math.sin(dLon / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    const straightKm = R * c;

    // Lagos urban tortuosity factor (winding roads, expressways, lagoon detours)
    const detourFactor = 1.38;
    const distanceKm = Math.max(1.5, Math.round(straightKm * detourFactor * 10) / 10);
    const distanceMeters = Math.round(distanceKm * 1000);

    // Speed profiles in Lagos (km/h)
    // Motorcycles filter through traffic much faster (avg 26 km/h) vs Cars (avg 18 km/h in traffic)
    const avgSpeedKmh = vehicleType === 'MOTORCYCLE' ? 26 : 19;
    const staticDurationSeconds = Math.round((distanceKm / 35) * 3600); // 35 km/h free flow
    const durationInTrafficSeconds = Math.round((distanceKm / avgSpeedKmh) * 3600) + 300; // 5 mins pickup buffer

    const congestionRatio = durationInTrafficSeconds / staticDurationSeconds;
    const trafficDelayMinutes = Math.max(0, Math.round((durationInTrafficSeconds - staticDurationSeconds) / 60));

    return {
      distanceMeters,
      distanceKm,
      durationSeconds: staticDurationSeconds,
      durationInTrafficSeconds,
      trafficDelayMinutes,
      congestionRatio: Math.round(congestionRatio * 100) / 100,
      source: 'FALLBACK_HAVERSINE',
    };
  }
}

export const googleDistanceMatrixService = new GoogleDistanceMatrixService();
