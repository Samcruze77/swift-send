// SwiftSend Logistics - Delivery Pricing Types & Data Contracts
export type VehicleType = 'MOTORCYCLE' | 'CAR';

export type WeatherCondition = 'CLEAR' | 'RAIN' | 'HEAVY_DOWNPOUR_FLOOD_ALERT';

export type TrafficLevel = 'LOW' | 'MODERATE' | 'HEAVY' | 'GRIDLOCK';

export type LagosRegion = 'MAINLAND' | 'ISLAND';

export interface GeoPoint {
  lat: number;
  lng: number;
  address?: string;
  zoneId?: string;
}

export interface DistanceMatrixResult {
  distanceMeters: number;
  distanceKm: number;
  durationSeconds: number;
  durationInTrafficSeconds: number;
  trafficDelayMinutes: number;
  congestionRatio: number;
  source: 'GOOGLE_MAPS_API' | 'FALLBACK_HAVERSINE';
}

export interface DeliveryQuoteRequest {
  origin: GeoPoint;
  destination: GeoPoint;
  vehicleType?: VehicleType;
  weightKg?: number;
  isExpress?: boolean;
  weatherCondition?: WeatherCondition;
  scheduledTime?: string; // ISO 8601 or undefined for 'now'
}

export interface FareItemizedBreakdown {
  baseFareNgn: number;
  distanceFareNgn: number;
  weightSurchargeNgn: number;
  bridgeTollSurchargeNgn: number;
  expressSurchargeNgn: number;
  trafficCongestionSurchargeNgn: number;
  weatherHazardBonusNgn: number;
  rushHourSurgeNgn: number;
}

export interface FareMultipliers {
  trafficCongestionMultiplier: number;
  rushHourMultiplier: number;
  weatherHazardMultiplier: number;
  combinedMultiplier: number;
}

export interface DeliveryQuoteResponse {
  quoteId: string;
  currency: 'NGN';
  totalFareNgn: number;
  riderPayoutNgn: number;
  platformFeeNgn: number;
  
  // Trip routing telemetry
  distanceKm: number;
  estimatedMinutes: number;
  trafficDelayMinutes: number;
  crossesBridge: boolean;
  bridgeName?: string;
  originRegion: LagosRegion;
  destinationRegion: LagosRegion;
  
  // Applied configurations
  vehicleType: VehicleType;
  weightKg: number;
  isExpress: boolean;
  weatherCondition: WeatherCondition;
  isRushHour: boolean;
  trafficLevel: TrafficLevel;
  
  // Multipliers & breakdown
  multipliers: FareMultipliers;
  breakdown: FareItemizedBreakdown;
  
  // Telemetry metadata
  dataSource: 'GOOGLE_MAPS_API' | 'FALLBACK_HAVERSINE';
  calculatedAt: string;
  validUntil: string; // 15-minute quote guarantee
}
