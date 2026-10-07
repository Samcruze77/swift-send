// SwiftSend Pricing API Routes
import { Router, Request, Response } from 'express';
import { LagosPricingService } from './lagosPricing.service';
import { DeliveryQuoteRequest, GeoPoint } from './pricing.types';
import { LAGOS_ZONES } from '../../constants/lagosZones';
import { authenticateToken, authRateLimiter } from '../auth/auth.middleware';
import { requirePermission } from '../rbac/permissions';
import { asyncHandler } from '../http/errors';

// Access: /quote, /rules, /zones are PUBLIC (price estimator for the marketing site; quote is rate limited).
//         /matrix (spends Google Maps quota) requires login; /test requires pricing:manage.
export const pricingRouter = Router();

/**
 * Single Delivery Quote
 * POST /api/pricing/quote
 */
pricingRouter.post('/quote', authRateLimiter(1, 60), async (req: Request, res: Response): Promise<void> => {
  try {
    const quoteRequest: DeliveryQuoteRequest = req.body;

    if (!quoteRequest.origin || !quoteRequest.destination) {
      res.status(400).json({
        success: false,
        error: 'MISSING_COORDINATES',
        message: 'Origin and destination coordinates ({ lat, lng }) are required.',
      });
      return;
    }

    const quote = await LagosPricingService.calculateQuote(quoteRequest);
    res.status(200).json({
      success: true,
      quote,
    });
  } catch (error: any) {
    res.status(400).json({
      success: false,
      error: 'PRICING_CALCULATION_ERROR',
      message: error.message || 'Failed to calculate delivery quote.',
    });
  }
});

/**
 * Batch Delivery Matrix Quote (For merchants booking multiple deliveries)
 * POST /api/pricing/matrix
 */
pricingRouter.post('/matrix', asyncHandler(authenticateToken), async (req: Request, res: Response): Promise<void> => {
  try {
    const { origin, destinations, vehicleType, isExpress, weatherCondition } = req.body;

    if (!origin || !Array.isArray(destinations) || destinations.length === 0) {
      res.status(400).json({
        success: false,
        error: 'INVALID_MATRIX_REQUEST',
        message: 'Origin and an array of destinations are required.',
      });
      return;
    }

    if (destinations.length > 10) {
      res.status(400).json({
        success: false,
        error: 'DESTINATION_LIMIT_EXCEEDED',
        message: 'Maximum 10 destinations allowed per batch quote.',
      });
      return;
    }

    const quotes = await Promise.all(
      destinations.map((destination: GeoPoint) =>
        LagosPricingService.calculateQuote({
          origin,
          destination,
          vehicleType,
          isExpress,
          weatherCondition,
        })
      )
    );

    const totalBatchFareNgn = quotes.reduce((sum, q) => sum + q.totalFareNgn, 0);

    res.status(200).json({
      success: true,
      count: quotes.length,
      totalBatchFareNgn,
      quotes,
    });
  } catch (error: any) {
    res.status(400).json({
      success: false,
      error: 'MATRIX_CALCULATION_ERROR',
      message: error.message || 'Failed to calculate batch matrix quotes.',
    });
  }
});

/**
 * Active Pricing Rules & Tariff Structure
 * GET /api/pricing/rules
 */
pricingRouter.get('/rules', (req: Request, res: Response) => {
  const currentRushHour = LagosPricingService.isLagosRushHour();

  res.status(200).json({
    success: true,
    currency: 'NGN',
    tariffs: {
      motorcycle: {
        label: 'Dispatch Motorcycle (Box Bike)',
        baseFareNgn: 800,
        baseThresholdKm: 3.0,
        tieredRatesNgn: [
          { range: '3 - 15 km', perKmNgn: 150 },
          { range: '15 - 30 km', perKmNgn: 130 },
          { range: '> 30 km', perKmNgn: 110 },
        ],
        bridgeTollSurchargeNgn: 600,
        expressSurchargeNgn: 600,
        maxWeightKg: 15,
        excessWeightPerKgNgn: 100,
      },
      car: {
        label: 'Delivery Car / Cargo Van',
        baseFareNgn: 1800,
        baseThresholdKm: 3.0,
        tieredRatesNgn: [
          { range: '3 - 15 km', perKmNgn: 220 },
          { range: '15 - 30 km', perKmNgn: 190 },
          { range: '> 30 km', perKmNgn: 170 },
        ],
        bridgeTollSurchargeNgn: 1200,
        expressSurchargeNgn: 1200,
        maxWeightKg: 65,
        excessWeightPerKgNgn: 75,
      },
    },
    surcharges: {
      islandMainlandLagoonCrossing: {
        motorcycleNgn: 600,
        carNgn: 1200,
        description: 'Applied when crossing Third Mainland Bridge or Lekki-Ikoyi Link between Mainland and Island.',
      },
      rushHour: {
        active: currentRushHour.isRushHour,
        currentMultiplier: currentRushHour.multiplier,
        periodName: currentRushHour.periodName || 'Off-Peak',
        windows: [
          'Morning Peak: 06:30 - 09:30 WAT (1.20x)',
          'Evening Peak: 16:30 - 20:30 WAT (1.25x)',
        ],
      },
      weather: {
        clear: { multiplier: 1.0, riderBonusNgn: 0 },
        rain: { multiplier: 1.15, riderBonusNgn: 350 },
        heavyDownpour: { multiplier: 1.30, riderBonusNgn: 700 },
      },
    },
    revenueSplit: {
      riderEarningsPercent: 85,
      platformFeePercent: 15,
      weatherBonusPassedToRider: 100,
    },
  });
});

/**
 * Standard Verified Lagos Logistics Hubs
 * GET /api/pricing/zones
 */
pricingRouter.get('/zones', (req: Request, res: Response) => {
  res.status(200).json({
    success: true,
    totalZones: LAGOS_ZONES.length,
    zones: LAGOS_ZONES,
  });
});

/**
 * Execute Automated Pricing Engine Test Suite
 * GET /api/pricing/test
 */
pricingRouter.get('/test', asyncHandler(authenticateToken), requirePermission('pricing:manage'), async (req: Request, res: Response) => {
  const { runPricingEngineTests } = await import('./pricing.test');
  const testSummary = await runPricingEngineTests();
  res.status(testSummary.failed === 0 ? 200 : 500).json({
    success: testSummary.failed === 0,
    ...testSummary,
  });
});
