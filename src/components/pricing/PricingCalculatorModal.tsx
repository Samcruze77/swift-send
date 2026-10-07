import React, { useState, useEffect } from 'react';
import { LAGOS_ZONES } from '../../constants/lagosZones';
import { formatNgn } from '../../services/pricingEngine';
import { LagosPricingService } from '../../server/pricing/lagosPricing.service';
import { runPricingEngineTests } from '../../server/pricing/pricing.test';
import {
  X,
  Calculator,
  Bike,
  Car,
  CloudRain,
  Sun,
  AlertTriangle,
  Clock,
  Zap,
  TrendingUp,
  MapPin,
  CheckCircle,
  Play,
  Layers,
  ArrowRight,
} from 'lucide-react';

interface PricingCalculatorModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSelectFare?: (fareNgn: number, quote: any) => void;
}

export const PricingCalculatorModal: React.FC<PricingCalculatorModalProps> = ({
  isOpen,
  onClose,
  onSelectFare,
}) => {
  const [pickupZoneId, setPickupZoneId] = useState<string>('ikeja');
  const [dropoffZoneId, setDropoffZoneId] = useState<string>('victoria_island');
  const [vehicleType, setVehicleType] = useState<'MOTORCYCLE' | 'CAR'>('MOTORCYCLE');
  const [weightKg, setWeightKg] = useState<number>(2.5);
  const [weatherCondition, setWeatherCondition] = useState<'CLEAR' | 'RAIN' | 'HEAVY_DOWNPOUR_FLOOD_ALERT'>('CLEAR');
  const [isExpress, setIsExpress] = useState<boolean>(false);

  const [loading, setLoading] = useState<boolean>(false);
  const [quote, setQuote] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);

  // Test suite execution state
  const [testResults, setTestResults] = useState<any>(null);
  const [runningTests, setRunningTests] = useState<boolean>(false);

  const fetchQuote = async () => {
    const pickupZone = LAGOS_ZONES.find((z) => z.id === pickupZoneId) || LAGOS_ZONES[0];
    const dropoffZone = LAGOS_ZONES.find((z) => z.id === dropoffZoneId) || LAGOS_ZONES[1];

    setLoading(true);
    setError(null);

    const payload = {
      origin: {
        lat: pickupZone.lat,
        lng: pickupZone.lng,
        address: pickupZone.name,
        zoneId: pickupZone.id,
      },
      destination: {
        lat: dropoffZone.lat,
        lng: dropoffZone.lng,
        address: dropoffZone.name,
        zoneId: dropoffZone.id,
      },
      vehicleType,
      weightKg,
      isExpress,
      weatherCondition,
    };

    try {
      const res = await fetch('/api/pricing/quote', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      const contentType = res.headers.get('content-type');
      if (res.ok && contentType && contentType.includes('application/json')) {
        const data = await res.json();
        setQuote(data.quote);
        setLoading(false);
        return;
      }
    } catch {}

    // Isomorphic execution via LagosPricingService
    try {
      const localQuote = await LagosPricingService.calculateQuote(payload);
      setQuote(localQuote);
    } catch (err: any) {
      setError(err.message || 'Pricing calculation failed.');
      setQuote(null);
    } finally {
      setLoading(false);
    }
  };

  const handleRunTests = async () => {
    setRunningTests(true);
    try {
      const res = await fetch('/api/pricing/test');
      const contentType = res.headers.get('content-type');
      if (res.ok && contentType && contentType.includes('application/json')) {
        const data = await res.json();
        setTestResults(data);
        setRunningTests(false);
        return;
      }
    } catch {}

    // Isomorphic execution of verification suite
    try {
      const localResults = await runPricingEngineTests();
      setTestResults(localResults);
    } catch {
      setTestResults({ success: false, passed: 0, failed: 1, results: [] });
    } finally {
      setRunningTests(false);
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/85 backdrop-blur-md overflow-y-auto">
      <div className="relative w-full max-w-3xl rounded-2xl border border-slate-800 bg-slate-900 shadow-2xl my-8 overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-800 p-6 bg-slate-950">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-500/10 text-emerald-400">
              <Calculator className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-white">Lagos Dispatch Pricing Engine</h2>
              <p className="text-xs text-slate-400">
                Google Maps Distance Matrix · Traffic Delay · Island Toll · Weather · Rush Hour
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="rounded-lg p-2 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Content Body */}
        <div className="p-6 space-y-6 max-h-[75vh] overflow-y-auto">
          {/* Factor Controls Grid */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Origin Zone */}
            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1.5 flex items-center gap-1.5">
                <MapPin className="h-3.5 w-3.5 text-emerald-400" />
                <span>Pickup Location (Lagos)</span>
              </label>
              <select
                value={pickupZoneId}
                onChange={(e) => setPickupZoneId(e.target.value)}
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white focus:border-emerald-500 focus:outline-none"
              >
                {LAGOS_ZONES.map((zone) => (
                  <option key={zone.id} value={zone.id}>
                    {zone.name} ({zone.region})
                  </option>
                ))}
              </select>
            </div>

            {/* Destination Zone */}
            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1.5 flex items-center gap-1.5">
                <MapPin className="h-3.5 w-3.5 text-rose-400" />
                <span>Dropoff Location (Lagos)</span>
              </label>
              <select
                value={dropoffZoneId}
                onChange={(e) => setDropoffZoneId(e.target.value)}
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white focus:border-emerald-500 focus:outline-none"
              >
                {LAGOS_ZONES.map((zone) => (
                  <option key={zone.id} value={zone.id}>
                    {zone.name} ({zone.region})
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Vehicle & Weather Selectors */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {/* Vehicle Mode */}
            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1.5">Dispatch Vehicle</label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setVehicleType('MOTORCYCLE')}
                  className={`flex items-center justify-center gap-1.5 rounded-xl border py-2 text-xs font-medium transition-colors ${
                    vehicleType === 'MOTORCYCLE'
                      ? 'border-emerald-500 bg-emerald-500/10 text-emerald-400'
                      : 'border-slate-800 bg-slate-950 text-slate-400 hover:text-white'
                  }`}
                >
                  <Bike className="h-4 w-4" />
                  <span>Box Bike</span>
                </button>
                <button
                  type="button"
                  onClick={() => setVehicleType('CAR')}
                  className={`flex items-center justify-center gap-1.5 rounded-xl border py-2 text-xs font-medium transition-colors ${
                    vehicleType === 'CAR'
                      ? 'border-emerald-500 bg-emerald-500/10 text-emerald-400'
                      : 'border-slate-800 bg-slate-950 text-slate-400 hover:text-white'
                  }`}
                >
                  <Car className="h-4 w-4" />
                  <span>Car / Van</span>
                </button>
              </div>
            </div>

            {/* Weather Condition */}
            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1.5">Lagos Weather</label>
              <select
                value={weatherCondition}
                onChange={(e) => setWeatherCondition(e.target.value as any)}
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white focus:outline-none"
              >
                <option value="CLEAR">☀️ Clear Skies (1.0x)</option>
                <option value="RAIN">🌧️ Moderate Rain (+₦350 bonus)</option>
                <option value="HEAVY_DOWNPOUR_FLOOD_ALERT">⛈️ Torrential Flood Alert (+₦700 bonus)</option>
              </select>
            </div>

            {/* Priority & Weight */}
            <div>
              <div className="flex justify-between items-center mb-1.5">
                <label className="text-xs font-semibold text-slate-300">Package Weight</label>
                <span className="text-xs font-mono font-bold text-emerald-400">{weightKg} kg</span>
              </div>
              <input
                type="range"
                min="0.5"
                max={vehicleType === 'MOTORCYCLE' ? 15 : 50}
                step="0.5"
                value={weightKg}
                onChange={(e) => setWeightKg(parseFloat(e.target.value))}
                className="w-full accent-emerald-500"
              />
              <div className="flex justify-between text-[10px] text-slate-500">
                <span>0.5kg</span>
                <span>Max: {vehicleType === 'MOTORCYCLE' ? '15kg (Bike Box)' : '50kg (Car Trunk)'}</span>
              </div>
            </div>
          </div>

          {/* Express Toggle */}
          <div className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-950 p-3">
            <div className="flex items-center gap-2">
              <Zap className="h-4 w-4 text-amber-400" />
              <div>
                <span className="text-xs font-semibold text-white">Express Priority Dispatch</span>
                <p className="text-[11px] text-slate-400">Zero batching, direct non-stop courier transit</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setIsExpress(!isExpress)}
              className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${
                isExpress ? 'bg-emerald-500' : 'bg-slate-800'
              }`}
            >
              <span
                className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                  isExpress ? 'translate-x-6' : 'translate-x-1'
                }`}
              />
            </button>
          </div>

          {/* Error Notice */}
          {error && (
            <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-xs text-rose-300 flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {/* Quote Results Card */}
          {quote && (
            <div className="rounded-2xl border border-slate-800 bg-slate-950/70 p-5 space-y-4">
              {/* Top Banner: Total & Telemetry */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between border-b border-slate-800/80 pb-4 gap-4">
                <div>
                  <div className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider">
                    Computed Logistics Quote
                  </div>
                  <div className="text-3xl font-black text-white font-mono tracking-tight">
                    {formatNgn(quote.totalFareNgn)}
                  </div>
                  <div className="flex items-center gap-2 text-xs text-slate-400 mt-1">
                    <span className="font-semibold text-emerald-400">
                      Rider Payout: {formatNgn(quote.riderPayoutNgn)} (85%)
                    </span>
                    <span>·</span>
                    <span className="text-slate-500">Platform: {formatNgn(quote.platformFeeNgn)} (15%)</span>
                  </div>
                </div>

                <div className="flex flex-wrap sm:flex-col items-start sm:items-end gap-2 text-xs">
                  <div className="flex items-center gap-1.5 rounded-md bg-slate-800/90 px-2.5 py-1 text-slate-300 font-mono">
                    <Clock className="h-3.5 w-3.5 text-sky-400" />
                    <span>~{quote.estimatedMinutes} mins in traffic</span>
                  </div>
                  <div className="flex items-center gap-1.5 rounded-md bg-slate-800/90 px-2.5 py-1 text-slate-300 font-mono">
                    <TrendingUp className="h-3.5 w-3.5 text-amber-400" />
                    <span>{quote.distanceKm} km ({quote.dataSource})</span>
                  </div>
                </div>
              </div>

              {/* Factors Badges */}
              <div className="flex flex-wrap gap-2 text-xs">
                {quote.crossesBridge && (
                  <span className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-amber-300 font-medium">
                    🌉 Island-Mainland Lagoon Crossing (+₦{quote.breakdown.bridgeTollSurchargeNgn})
                  </span>
                )}
                {quote.isRushHour && (
                  <span className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1 text-rose-300 font-medium">
                    ⚡ Lagos Rush Hour ({quote.multipliers.rushHourMultiplier}x)
                  </span>
                )}
                {quote.breakdown.weatherHazardBonusNgn > 0 && (
                  <span className="rounded-lg border border-sky-500/30 bg-sky-500/10 px-2.5 py-1 text-sky-300 font-medium">
                    🌧️ Rain Hazard Bonus (+₦{quote.breakdown.weatherHazardBonusNgn} to Courier)
                  </span>
                )}
                {quote.isExpress && (
                  <span className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-emerald-300 font-medium">
                    🚀 Express Priority (+₦{quote.breakdown.expressSurchargeNgn})
                  </span>
                )}
              </div>

              {/* Itemized Breakdown Table */}
              <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4 text-xs font-mono space-y-1.5">
                <div className="flex justify-between text-slate-400">
                  <span>Base Threshold Fare (First 3.0 km):</span>
                  <span className="text-white">{formatNgn(quote.breakdown.baseFareNgn)}</span>
                </div>
                <div className="flex justify-between text-slate-400">
                  <span>Tiered Distance Rate (Remaining km):</span>
                  <span className="text-white">{formatNgn(quote.breakdown.distanceFareNgn)}</span>
                </div>
                {quote.breakdown.weightSurchargeNgn > 0 && (
                  <div className="flex justify-between text-slate-400">
                    <span>Excess Weight Surcharge:</span>
                    <span className="text-white">{formatNgn(quote.breakdown.weightSurchargeNgn)}</span>
                  </div>
                )}
                {quote.breakdown.bridgeTollSurchargeNgn > 0 && (
                  <div className="flex justify-between text-amber-400">
                    <span>Mainland ↔ Island Bridge Toll:</span>
                    <span>+{formatNgn(quote.breakdown.bridgeTollSurchargeNgn)}</span>
                  </div>
                )}
                {quote.breakdown.expressSurchargeNgn > 0 && (
                  <div className="flex justify-between text-emerald-400">
                    <span>Express Priority Non-Stop Dispatch:</span>
                    <span>+{formatNgn(quote.breakdown.expressSurchargeNgn)}</span>
                  </div>
                )}
                {quote.breakdown.trafficCongestionSurchargeNgn > 0 && (
                  <div className="flex justify-between text-amber-300">
                    <span>Traffic Congestion Surge ({quote.trafficLevel}):</span>
                    <span>+{formatNgn(quote.breakdown.trafficCongestionSurchargeNgn)}</span>
                  </div>
                )}
                {quote.breakdown.weatherHazardBonusNgn > 0 && (
                  <div className="flex justify-between text-sky-400">
                    <span>Weather Hazard Direct Rider Bonus:</span>
                    <span>+{formatNgn(quote.breakdown.weatherHazardBonusNgn)}</span>
                  </div>
                )}
                <div className="border-t border-slate-800 pt-2 flex justify-between font-bold text-sm text-white">
                  <span>Total Guaranteed Fare (Nearest ₦50):</span>
                  <span className="text-emerald-400">{formatNgn(quote.totalFareNgn)}</span>
                </div>
              </div>
            </div>
          )}

          {/* Automated Test Suite Section */}
          <div className="border-t border-slate-800 pt-4 space-y-3">
            <div className="flex items-center justify-between">
              <div>
                <h4 className="text-xs font-bold text-white">Automated Verification Suite</h4>
                <p className="text-[11px] text-slate-400">
                  Executes 8 rigorous test assertions across all 7 pricing factors & edge cases
                </p>
              </div>
              <button
                type="button"
                onClick={handleRunTests}
                disabled={runningTests}
                className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-700 transition-colors"
              >
                <Play className="h-3.5 w-3.5 text-emerald-400" />
                <span>{runningTests ? 'Testing...' : 'Run Test Suite'}</span>
              </button>
            </div>

            {testResults && (
              <div className="rounded-xl border border-slate-800 bg-slate-950 p-4 font-mono text-xs space-y-2">
                <div className="flex items-center justify-between font-bold">
                  <span className="text-white">Test Execution Summary:</span>
                  <span className={testResults.failed === 0 ? 'text-emerald-400' : 'text-rose-400'}>
                    {testResults.passed}/{testResults.totalTests} Passed ({testResults.failed} Failed)
                  </span>
                </div>
                <div className="space-y-1 pt-1 max-h-40 overflow-y-auto">
                  {testResults.results?.map((res: any, idx: number) => (
                    <div key={idx} className="flex items-center gap-2 text-[11px]">
                      {res.passed ? (
                        <CheckCircle className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
                      ) : (
                        <X className="h-3.5 w-3.5 text-rose-400 shrink-0" />
                      )}
                      <span className={res.passed ? 'text-slate-300' : 'text-rose-400'}>
                        {res.testName}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between border-t border-slate-800 p-4 bg-slate-950 text-xs">
          <span className="text-slate-500 font-mono text-[11px]">
            API Endpoint: POST /api/pricing/quote
          </span>
          <button
            onClick={onClose}
            className="rounded-lg bg-slate-800 px-4 py-2 text-white font-medium hover:bg-slate-700"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
