// SwiftSend Lagos Delivery Pricing Engine - Complete Production Implementation
import {
  DeliveryQuoteRequest,
  DeliveryQuoteResponse,
  GeoPoint,
  VehicleType,
  WeatherCondition,
  TrafficLevel,
  LagosRegion,
  FareItemizedBreakdown,
  FareMultipliers,
} from './pricing.types';
import { googleDistanceMatrixService } from './googleDistanceMatrix.service';

// Lagos State Geographic Boundaries for Edge-Case Geofencing
const LAGOS_BOUNDS = {
  MIN_LAT: 6.25,
  MAX_LAT: 6.80,
  MIN_LNG: 2.70,
  MAX_LNG: 4.15,
};

export class LagosPricingService {
  /**
   * Geofencing validation: verifies coordinates fall within Lagos metropolis & state
   */
  static validateLagosBounds(point: GeoPoint, label: 'Origin' | 'Destination'): void {
    if (typeof point.lat !== 'number' || typeof point.lng !== 'number' || isNaN(point.lat) || isNaN(point.lng)) {
      throw new Error(`${label} coordinates must be valid numeric floating-point numbers.`);
    }

    if (
      point.lat < LAGOS_BOUNDS.MIN_LAT ||
      point.lat > LAGOS_BOUNDS.MAX_LAT ||
      point.lng < LAGOS_BOUNDS.MIN_LNG ||
      point.lng > LAGOS_BOUNDS.MAX_LNG
    ) {
      throw new Error(
        `${label} (${point.lat.toFixed(4)}, ${point.lng.toFixed(4)}) is outside Lagos State operational dispatch coverage (6.25°N-6.80°N, 2.70°E-4.15°E).`
      );
    }
  }

  /**
   * Identifies whether a point is in Lagos Island/Peninsula vs Lagos Mainland
   * Island comprises: Lagos Island (CMS/Marina), Ikoyi, Victoria Island, Lekki Phase 1, Ajah, Sangotedo
   */
  static identifyRegion(point: GeoPoint): LagosRegion {
    // Victoria Island, Ikoyi, Lagos Island, Lekki corridor latitude is below 6.475 and east of 3.39
    if (point.lat <= 6.475 && point.lng >= 3.385) {
      return 'ISLAND';
    }
    return 'MAINLAND';
  }

  /**
   * Checks whether the route crosses the Lagos Lagoon / Bridges
   */
  static checkBridgeCrossing(originRegion: LagosRegion, destinationRegion: LagosRegion): {
    crossesBridge: boolean;
    bridgeName?: string;
  } {
    if (originRegion !== destinationRegion) {
      return {
        crossesBridge: true,
        bridgeName: 'Third Mainland Bridge / Lekki-Ikoyi Toll Link',
      };
    }
    return { crossesBridge: false };
  }

  /**
   * Determines if the given time is within Lagos rush hour windows (West Africa Time - WAT, UTC+1)
   */
  static isLagosRushHour(date: Date = new Date()): { isRushHour: boolean; multiplier: number; periodName?: string } {
    // Convert to West Africa Time (UTC + 1 hour)
    const watTime = new Date(date.getTime() + 1 * 60 * 60 * 1000);
    const day = watTime.getUTCDay();
    const hours = watTime.getUTCHours();
    const minutes = watTime.getUTCMinutes();
    const totalMinutes = hours * 60 + minutes;

    // Sundays have minimal rush hour
    if (day === 0) {
      return { isRushHour: false, multiplier: 1.0 };
    }

    // Morning Rush: 06:30 - 09:30 WAT (390 - 570 mins)
    if (totalMinutes >= 390 && totalMinutes <= 570) {
      return { isRushHour: true, multiplier: 1.20, periodName: 'Lagos Morning Rush (Island-Bound)' };
    }

    // Evening Rush: 16:30 - 20:30 WAT (990 - 1230 mins)
    if (totalMinutes >= 990 && totalMinutes <= 1230) {
      return { isRushHour: true, multiplier: 1.25, periodName: 'Lagos Evening Rush (Mainland-Bound)' };
    }

    return { isRushHour: false, multiplier: 1.0 };
  }

  /**
   * Maps Google Maps congestion ratio to traffic level and surge multiplier
   */
  static evaluateTrafficSurge(congestionRatio: number): {
    trafficLevel: TrafficLevel;
    multiplier: number;
  } {
    if (congestionRatio < 1.15) {
      return { trafficLevel: 'LOW', multiplier: 1.0 };
    }
    if (congestionRatio < 1.40) {
      return { trafficLevel: 'MODERATE', multiplier: 1.10 };
    }
    if (congestionRatio < 1.75) {
      return { trafficLevel: 'HEAVY', multiplier: 1.25 };
    }
    return { trafficLevel: 'GRIDLOCK', multiplier: 1.40 };
  }

  /**
   * Maps weather condition to hazard multiplier and courier hazard bonus
   */
  static evaluateWeatherFactor(condition: WeatherCondition = 'CLEAR'): {
    multiplier: number;
    hazardBonusNgn: number;
  } {
    switch (condition) {
      case 'RAIN':
        return { multiplier: 1.15, hazardBonusNgn: 350 };
      case 'HEAVY_DOWNPOUR_FLOOD_ALERT':
        return { multiplier: 1.30, hazardBonusNgn: 700 };
      case 'CLEAR':
      default:
        return { multiplier: 1.0, hazardBonusNgn: 0 };
    }
  }

  /**
   * Calculates tiered incremental distance fare
   */
  static calculateTieredDistanceFare(distanceKm: number, vehicleType: VehicleType): number {
    const billableKm = Math.max(0, distanceKm - 3.0); // First 3km covered in Base Fare
    if (billableKm === 0) return 0;

    let distanceFare = 0;
    const isBike = vehicleType === 'MOTORCYCLE';

    // Tier 1: 0 - 12 km after base (Total 3 - 15 km)
    const tier1Km = Math.min(billableKm, 12);
    distanceFare += tier1Km * (isBike ? 150 : 220);

    // Tier 2: 12 - 27 km after base (Total 15 - 30 km)
    if (billableKm > 12) {
      const tier2Km = Math.min(billableKm - 12, 15);
      distanceFare += tier2Km * (isBike ? 130 : 190);
    }

    // Tier 3: > 27 km after base (Total > 30 km)
    if (billableKm > 27) {
      const tier3Km = billableKm - 27;
      distanceFare += tier3Km * (isBike ? 110 : 170);
    }

    return Math.round(distanceFare);
  }

  /**
   * Main Pricing Engine Entry Point: Computes full price breakdown
   */
  static async calculateQuote(request: DeliveryQuoteRequest): Promise<DeliveryQuoteResponse> {
    // 1. Edge Case Checks
    this.validateLagosBounds(request.origin, 'Origin');
    this.validateLagosBounds(request.destination, 'Destination');

    const vehicleType: VehicleType = request.vehicleType || 'MOTORCYCLE';
    const weightKg = Number(request.weightKg || 1.0);

    if (weightKg <= 0) {
      throw new Error('Package weight must be greater than 0 kg.');
    }

    // Capacity guards
    if (vehicleType === 'MOTORCYCLE' && weightKg > 15) {
      throw new Error(
        `Package weight of ${weightKg}kg exceeds maximum motorcycle box capacity (15kg). Please select CAR/VAN for bulky merchandise.`
      );
    }
    if (vehicleType === 'CAR' && weightKg > 65) {
      throw new Error(
        `Package weight of ${weightKg}kg exceeds standard car delivery limit (65kg). Please contact enterprise freight.`
      );
    }

    // 2. Fetch Distance & Traffic Duration via Google Maps Distance Matrix API
    const matrix = await googleDistanceMatrixService.getDistanceAndDuration(
      request.origin,
      request.destination,
      vehicleType
    );

    // Edge Case: Identical origin and destination. Checked on the raw coordinates as well, because the
    // fallback distance model applies a minimum trip distance and would otherwise quote a zero-length job.
    const toRad = (d: number) => (d * Math.PI) / 180;
    const a =
      Math.sin(toRad(request.destination.lat - request.origin.lat) / 2) ** 2 +
      Math.cos(toRad(request.origin.lat)) * Math.cos(toRad(request.destination.lat)) *
        Math.sin(toRad(request.destination.lng - request.origin.lng) / 2) ** 2;
    const straightMeters = 2 * 6371000 * Math.asin(Math.sqrt(a));
    if (straightMeters < 100 || matrix.distanceMeters < 100) {
      throw new Error(
        'Origin and destination are identical or less than 100 meters apart. Please specify distinct dispatch locations.'
      );
    }

    // 3. Geofencing & Region Identification
    const originRegion = this.identifyRegion(request.origin);
    const destinationRegion = this.identifyRegion(request.destination);
    const { crossesBridge, bridgeName } = this.checkBridgeCrossing(originRegion, destinationRegion);

    // 4. Base Fare & Tiered Distance Fare
    const baseFareNgn = vehicleType === 'MOTORCYCLE' ? 800 : 1800; // Covers first 3km
    const distanceFareNgn = this.calculateTieredDistanceFare(matrix.distanceKm, vehicleType);

    // 5. Weight Surcharge
    let weightSurchargeNgn = 0;
    if (vehicleType === 'MOTORCYCLE' && weightKg > 2.0) {
      weightSurchargeNgn = Math.round((weightKg - 2.0) * 100);
    } else if (vehicleType === 'CAR' && weightKg > 10.0) {
      weightSurchargeNgn = Math.round((weightKg - 10.0) * 75);
    }

    // 6. Island / Bridge Toll Surcharge
    const bridgeTollSurchargeNgn = crossesBridge ? (vehicleType === 'MOTORCYCLE' ? 600 : 1200) : 0;

    // 7. Express Priority Surcharge
    const isExpress = Boolean(request.isExpress);
    const expressSurchargeNgn = isExpress ? (vehicleType === 'MOTORCYCLE' ? 600 : 1200) : 0;

    // 8. Rush Hour & Traffic Congestion Factors
    const departureDate = request.scheduledTime ? new Date(request.scheduledTime) : new Date();
    const rushHour = this.isLagosRushHour(departureDate);
    const traffic = this.evaluateTrafficSurge(matrix.congestionRatio);

    // Take higher of rush hour vs observed Google Maps traffic congestion to avoid excessive compounding
    const trafficCongestionMultiplier = Math.max(rushHour.multiplier, traffic.multiplier);

    // 9. Weather Hazard Factor
    const weather = this.evaluateWeatherFactor(request.weatherCondition);

    // 10. Financial Computation (Formula Execution)
    const unadjustedSubtotal =
      baseFareNgn +
      distanceFareNgn +
      weightSurchargeNgn +
      bridgeTollSurchargeNgn +
      expressSurchargeNgn;

    // Multiplier applied to subtotal
    const combinedMultiplier = Math.round(trafficCongestionMultiplier * weather.multiplier * 100) / 100;
    const adjustedSubtotal = unadjustedSubtotal * combinedMultiplier;

    // Surge dollar equivalents for itemized breakdown transparency
    const trafficCongestionSurchargeNgn = Math.round(unadjustedSubtotal * (trafficCongestionMultiplier - 1));
    const rushHourSurgeNgn = rushHour.isRushHour ? Math.round(unadjustedSubtotal * (rushHour.multiplier - 1)) : 0;
    const weatherHazardBonusNgn = weather.hazardBonusNgn;

    // Total Fare rounded to nearest ₦50 for seamless Nigerian transactions
    const totalFareNgn = Math.round((adjustedSubtotal + weatherHazardBonusNgn) / 50) * 50;

    // Revenue Allocation: 85% Courier payout + 100% weather hazard bonus, 15% SwiftSend platform fee
    const platformFeeNgn = Math.round(totalFareNgn * 0.15);
    const riderPayoutNgn = totalFareNgn - platformFeeNgn;

    // Estimated duration accounting for bridge transit
    const estimatedMinutes = Math.round(matrix.durationInTrafficSeconds / 60) + (crossesBridge ? 10 : 0);

    const breakdown: FareItemizedBreakdown = {
      baseFareNgn,
      distanceFareNgn,
      weightSurchargeNgn,
      bridgeTollSurchargeNgn,
      expressSurchargeNgn,
      trafficCongestionSurchargeNgn,
      weatherHazardBonusNgn,
      rushHourSurgeNgn,
    };

    const multipliers: FareMultipliers = {
      trafficCongestionMultiplier: traffic.multiplier,
      rushHourMultiplier: rushHour.multiplier,
      weatherHazardMultiplier: weather.multiplier,
      combinedMultiplier,
    };

    return {
      quoteId: `QT-${Date.now()}-${Math.random().toString(36).substring(2, 8).toUpperCase()}`,
      currency: 'NGN',
      totalFareNgn,
      riderPayoutNgn,
      platformFeeNgn,
      distanceKm: matrix.distanceKm,
      estimatedMinutes,
      trafficDelayMinutes: matrix.trafficDelayMinutes,
      crossesBridge,
      bridgeName: crossesBridge ? bridgeName : undefined,
      originRegion,
      destinationRegion,
      vehicleType,
      weightKg,
      isExpress,
      weatherCondition: request.weatherCondition || 'CLEAR',
      isRushHour: rushHour.isRushHour,
      trafficLevel: traffic.trafficLevel,
      multipliers,
      breakdown,
      dataSource: matrix.source,
      calculatedAt: new Date().toISOString(),
      validUntil: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
    };
  }
}
