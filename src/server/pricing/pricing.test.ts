// SwiftSend Delivery Pricing Engine - Comprehensive Automated Verification Suite
import { LagosPricingService } from './lagosPricing.service';
import { googleDistanceMatrixService } from './googleDistanceMatrix.service';
import { DeliveryQuoteRequest } from './pricing.types';

export async function runPricingEngineTests(): Promise<{
  totalTests: number;
  passed: number;
  failed: number;
  results: { testName: string; passed: boolean; details?: string }[];
}> {
  const results: { testName: string; passed: boolean; details?: string }[] = [];

  const assert = (condition: boolean, testName: string, failureDetails?: string) => {
    if (condition) {
      results.push({ testName, passed: true });
    } else {
      results.push({ testName, passed: false, details: failureDetails || 'Assertion failed.' });
    }
  };

  // Coordinates
  const YABA = { lat: 6.5165, lng: 3.3768, address: 'Yaba Tech Hub, Lagos Mainland' };
  const SURULERE = { lat: 6.4989, lng: 3.3541, address: 'Adeniran Ogunsanya, Surulere' };
  const IKEJA = { lat: 6.5957, lng: 3.3486, address: 'Ikeja City Mall, Alausa' };
  const VICTORIA_ISLAND = { lat: 6.4281, lng: 3.4219, address: 'Adeola Odeku, Victoria Island' };
  const LEKKI = { lat: 6.4474, lng: 3.4842, address: 'Admiralty Way, Lekki Phase 1' };
  const OUTSIDE_LAGOS = { lat: 7.3775, lng: 3.9470, address: 'Ibadan, Oyo State' };

  try {
    // -------------------------------------------------------------------------
    // TEST 1: Intra-Mainland Short Trip (Yaba -> Surulere)
    // -------------------------------------------------------------------------
    const quote1 = await LagosPricingService.calculateQuote({
      origin: YABA,
      destination: SURULERE,
      vehicleType: 'MOTORCYCLE',
      weightKg: 1.5,
      isExpress: false,
      weatherCondition: 'CLEAR',
    });

    assert(
      !quote1.crossesBridge,
      'Test 1: Intra-Mainland trip does not cross bridge',
      `Expected crossesBridge=false, got ${quote1.crossesBridge}`
    );
    assert(
      quote1.breakdown.bridgeTollSurchargeNgn === 0,
      'Test 1: Zero bridge toll for intra-Mainland route',
      `Got bridge toll ₦${quote1.breakdown.bridgeTollSurchargeNgn}`
    );
    assert(
      quote1.breakdown.baseFareNgn === 800,
      'Test 1: Standard motorcycle base fare is ₦800'
    );
    assert(
      quote1.riderPayoutNgn + quote1.platformFeeNgn === quote1.totalFareNgn,
      'Test 1: Rider payout + Platform fee exactly equals Total fare'
    );

    // -------------------------------------------------------------------------
    // TEST 2: Mainland to Island Bridge Crossing (Ikeja -> Victoria Island)
    // -------------------------------------------------------------------------
    const quote2 = await LagosPricingService.calculateQuote({
      origin: IKEJA,
      destination: VICTORIA_ISLAND,
      vehicleType: 'MOTORCYCLE',
      weightKg: 2.0,
      isExpress: false,
      weatherCondition: 'CLEAR',
    });

    assert(
      quote2.crossesBridge === true,
      'Test 2: Correctly detects Mainland to Island bridge crossing',
      `Expected crossesBridge=true, got ${quote2.crossesBridge}`
    );
    assert(
      quote2.breakdown.bridgeTollSurchargeNgn === 600,
      'Test 2: Applies ₦600 motorcycle lagoon bridge toll',
      `Expected ₦600, got ₦${quote2.breakdown.bridgeTollSurchargeNgn}`
    );
    assert(
      quote2.originRegion === 'MAINLAND' && quote2.destinationRegion === 'ISLAND',
      'Test 2: Correctly classifies origin as MAINLAND and destination as ISLAND'
    );

    // -------------------------------------------------------------------------
    // TEST 3: Bike vs Car Comparison on identical route (Ikeja -> Lekki)
    // -------------------------------------------------------------------------
    const bikeQuote = await LagosPricingService.calculateQuote({
      origin: IKEJA,
      destination: LEKKI,
      vehicleType: 'MOTORCYCLE',
      weightKg: 2.0,
    });

    const carQuote = await LagosPricingService.calculateQuote({
      origin: IKEJA,
      destination: LEKKI,
      vehicleType: 'CAR',
      weightKg: 2.0,
    });

    assert(
      carQuote.breakdown.baseFareNgn === 1800,
      'Test 3: Car base fare is ₦1,800',
      `Got ₦${carQuote.breakdown.baseFareNgn}`
    );
    assert(
      carQuote.breakdown.bridgeTollSurchargeNgn === 1200,
      'Test 3: Car bridge toll is ₦1,200',
      `Got ₦${carQuote.breakdown.bridgeTollSurchargeNgn}`
    );
    assert(
      carQuote.totalFareNgn > bikeQuote.totalFareNgn,
      'Test 3: Car total fare is higher than motorcycle for same distance',
      `Car: ₦${carQuote.totalFareNgn}, Bike: ₦${bikeQuote.totalFareNgn}`
    );

    // -------------------------------------------------------------------------
    // TEST 4: Weight Surcharge & Excess Capacity
    // -------------------------------------------------------------------------
    const heavyBikeQuote = await LagosPricingService.calculateQuote({
      origin: YABA,
      destination: SURULERE,
      vehicleType: 'MOTORCYCLE',
      weightKg: 5.0, // 3kg excess above 2kg threshold
    });

    assert(
      heavyBikeQuote.breakdown.weightSurchargeNgn === 300,
      'Test 4: Motorcycle excess weight calculates at ₦100/kg (3kg excess = ₦300)',
      `Got ₦${heavyBikeQuote.breakdown.weightSurchargeNgn}`
    );

    let bikeOverweightCaught = false;
    try {
      await LagosPricingService.calculateQuote({
        origin: YABA,
        destination: SURULERE,
        vehicleType: 'MOTORCYCLE',
        weightKg: 20.0, // Exceeds 15kg box limit
      });
    } catch (e: any) {
      bikeOverweightCaught = e.message.includes('exceeds maximum motorcycle');
    }
    assert(
      bikeOverweightCaught,
      'Test 4: Overweight package (>15kg) on motorcycle triggers capacity validation error'
    );

    // -------------------------------------------------------------------------
    // TEST 5: Weather Factors (Rain & Flood Alert)
    // -------------------------------------------------------------------------
    const rainQuote = await LagosPricingService.calculateQuote({
      origin: YABA,
      destination: SURULERE,
      vehicleType: 'MOTORCYCLE',
      weightKg: 1.0,
      weatherCondition: 'RAIN',
    });

    const floodQuote = await LagosPricingService.calculateQuote({
      origin: YABA,
      destination: SURULERE,
      vehicleType: 'MOTORCYCLE',
      weightKg: 1.0,
      weatherCondition: 'HEAVY_DOWNPOUR_FLOOD_ALERT',
    });

    assert(
      rainQuote.breakdown.weatherHazardBonusNgn === 350,
      'Test 5: Rain applies ₦350 courier hazard bonus',
      `Got ₦${rainQuote.breakdown.weatherHazardBonusNgn}`
    );
    assert(
      floodQuote.breakdown.weatherHazardBonusNgn === 700,
      'Test 5: Heavy Downpour/Flood alert applies ₦700 courier hazard bonus',
      `Got ₦${floodQuote.breakdown.weatherHazardBonusNgn}`
    );
    assert(
      floodQuote.multipliers.weatherHazardMultiplier === 1.30,
      'Test 5: Flood multiplier is 1.30x'
    );

    // -------------------------------------------------------------------------
    // TEST 6: Express Priority Dispatch
    // -------------------------------------------------------------------------
    const standardQuote = await LagosPricingService.calculateQuote({
      origin: YABA,
      destination: SURULERE,
      vehicleType: 'MOTORCYCLE',
      weightKg: 1.0,
      isExpress: false,
    });

    const expressQuote = await LagosPricingService.calculateQuote({
      origin: YABA,
      destination: SURULERE,
      vehicleType: 'MOTORCYCLE',
      weightKg: 1.0,
      isExpress: true,
    });

    assert(
      expressQuote.breakdown.expressSurchargeNgn === 600,
      'Test 6: Express priority adds ₦600 dispatch surcharge for motorcycle',
      `Got ₦${expressQuote.breakdown.expressSurchargeNgn}`
    );
    assert(
      expressQuote.totalFareNgn > standardQuote.totalFareNgn,
      'Test 6: Express quote total is greater than standard quote'
    );

    // -------------------------------------------------------------------------
    // TEST 7: Edge Case Handling - Out of Bounds & Identical Coordinates
    // -------------------------------------------------------------------------
    let outOfBoundsCaught = false;
    try {
      await LagosPricingService.calculateQuote({
        origin: OUTSIDE_LAGOS,
        destination: VICTORIA_ISLAND,
      });
    } catch (e: any) {
      outOfBoundsCaught = e.message.includes('outside Lagos State');
    }
    assert(
      outOfBoundsCaught,
      'Test 7: Out-of-bounds coordinates outside Lagos State trigger geofencing rejection'
    );

    let identicalCoordsCaught = false;
    try {
      await LagosPricingService.calculateQuote({
        origin: YABA,
        destination: YABA,
      });
    } catch (e: any) {
      identicalCoordsCaught = e.message.includes('identical');
    }
    assert(
      identicalCoordsCaught,
      'Test 7: Identical origin & destination (<100m) trigger zero-distance rejection'
    );

    // -------------------------------------------------------------------------
    // TEST 8: Pricing Rounding to Nearest ₦50
    // -------------------------------------------------------------------------
    assert(
      quote1.totalFareNgn % 50 === 0,
      'Test 8: Quote 1 is cleanly rounded to nearest ₦50 note denomination',
      `Total: ₦${quote1.totalFareNgn}`
    );
    assert(
      quote2.totalFareNgn % 50 === 0,
      'Test 8: Quote 2 is cleanly rounded to nearest ₦50 note denomination',
      `Total: ₦${quote2.totalFareNgn}`
    );

  } catch (err: any) {
    results.push({ testName: 'Suite Runtime Execution', passed: false, details: err.message });
  }

  const passed = results.filter((r) => r.passed).length;
  const failed = results.filter((r) => !r.passed).length;

  return {
    totalTests: results.length,
    passed,
    failed,
    results,
  };
}

