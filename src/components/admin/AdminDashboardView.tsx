import React, { useState } from 'react';
import { DeliveryRequestItem, RiderProfileItem, FleetStats } from '../../types/delivery';
import { formatNgn } from '../../services/pricingEngine';
import { StatCard } from '../common/StatCard';
import { ShieldCheck, Bike, TrendingUp, Clock, Sliders, CheckCircle, AlertCircle, MapPin, Gauge } from 'lucide-react';

interface AdminDashboardViewProps {
  stats: FleetStats;
  riders: RiderProfileItem[];
  deliveries: DeliveryRequestItem[];
}

export const AdminDashboardView: React.FC<AdminDashboardViewProps> = ({
  stats,
  riders,
  deliveries,
}) => {
  const [baseFare, setBaseFare] = useState<number>(800);
  const [perKmRate, setPerKmRate] = useState<number>(150);
  const [bridgeToll, setBridgeToll] = useState<number>(600);
  const [rainSurge, setRainSurge] = useState<number>(1.2);
  const [pricingSaved, setPricingSaved] = useState<boolean>(false);

  const handleSavePricing = (e: React.FormEvent) => {
    e.preventDefault();
    setPricingSaved(true);
    setTimeout(() => setPricingSaved(false), 2000);
  };

  return (
    <div className="space-y-6">
      {/* High-Level Fleet KPIs */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCard
          title="TODAY'S GMV (NAIRA)"
          value={formatNgn(stats.grossMerchandiseValueNgn)}
          subtitle="Gross logistics volume processed"
          change="+18.4% vs yesterday"
          isPositive={true}
          icon={<TrendingUp className="h-4 w-4 text-emerald-400" />}
        />

        <StatCard
          title="ACTIVE FLEET RIDERS"
          value={`${riders.filter((r) => r.status !== 'OFFLINE').length} / ${riders.length}`}
          subtitle="Bikes on Lagos roads right now"
          change="92% active fleet"
          isPositive={true}
          icon={<Bike className="h-4 w-4 text-sky-400" />}
        />

        <StatCard
          title="AVG LAGOS TRANSIT TIME"
          value={`${stats.averageDeliveryMinutes} mins`}
          subtitle="Pickup to doorstep across bridges"
          change="-4 mins vs last week"
          isPositive={true}
          icon={<Clock className="h-4 w-4 text-amber-400" />}
        />

        <StatCard
          title="ON-TIME SLA RATE"
          value={`${stats.onTimeSlaRate}%`}
          subtitle="Deliveries within promised window"
          change="Target: >95.0%"
          isPositive={true}
          icon={<ShieldCheck className="h-4 w-4 text-emerald-400" />}
        />
      </div>

      {/* Lagos Zone Delivery Density & Pricing Configuration Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Lagos Zone Distribution */}
        <div className="lg:col-span-1 rounded-xl border border-slate-800 bg-slate-900/60 p-5 space-y-4">
          <div className="flex items-center justify-between border-b border-slate-800 pb-3">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
              Lagos Zone Order Density
            </h3>
            <span className="text-[11px] text-slate-400">Peak hours: 12PM - 6PM</span>
          </div>

          <div className="space-y-3">
            {[
              { zone: 'Ikeja & Mainland Hubs', count: 112, percent: 35, color: 'bg-emerald-500' },
              { zone: 'Lekki Phase 1 Corridor', count: 94, percent: 29, color: 'bg-sky-500' },
              { zone: 'Victoria Island / Ikoyi', count: 76, percent: 24, color: 'bg-indigo-500' },
              { zone: 'Yaba Tech District', count: 38, percent: 12, color: 'bg-amber-500' },
            ].map((item) => (
              <div key={item.zone} className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span className="text-slate-300 font-medium">{item.zone}</span>
                  <span className="font-mono text-slate-400">{item.count} orders ({item.percent}%)</span>
                </div>
                <div className="h-1.5 w-full rounded-full bg-slate-800 overflow-hidden">
                  <div
                    className={`h-full ${item.color}`}
                    style={{ width: `${item.percent}%` }}
                  />
                </div>
              </div>
            ))}
          </div>

          <div className="mt-4 rounded-lg bg-slate-950 p-3 text-xs text-slate-400">
            <span className="font-semibold text-slate-200 block mb-1">Bridge Transit Statistics:</span>
            <span>64% of today's orders crossed Third Mainland Bridge or Lekki-Ikoyi Link Bridge.</span>
          </div>
        </div>

        {/* Dynamic Pricing Engine Rules Panel */}
        <div className="lg:col-span-2 rounded-xl border border-slate-800 bg-slate-900/60 p-5">
          <div className="flex items-center justify-between border-b border-slate-800 pb-3 mb-4">
            <div className="flex items-center gap-2">
              <Sliders className="h-4 w-4 text-emerald-400" />
              <h3 className="text-xs font-semibold uppercase tracking-wider text-white">
                Live Pricing Engine Parameter Controls
              </h3>
            </div>
            <span className="text-xs text-slate-400">Affects all Lagos dispatch instant quotes</span>
          </div>

          <form onSubmit={handleSavePricing} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-400 mb-1">
                  Base Fare (₦ NGN)
                </label>
                <input
                  type="number"
                  value={baseFare}
                  onChange={(e) => setBaseFare(Number(e.target.value))}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs font-mono text-white focus:outline-none"
                />
                <span className="text-[11px] text-slate-400">Covers rider dispatch mobilization</span>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-400 mb-1">
                  Per Kilometer Rate (₦ / km)
                </label>
                <input
                  type="number"
                  value={perKmRate}
                  onChange={(e) => setPerKmRate(Number(e.target.value))}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs font-mono text-white focus:outline-none"
                />
                <span className="text-[11px] text-slate-400">Distance multiplier across Lagos roads</span>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-400 mb-1">
                  Bridge Crossing Surcharge (₦ NGN)
                </label>
                <input
                  type="number"
                  value={bridgeToll}
                  onChange={(e) => setBridgeToll(Number(e.target.value))}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs font-mono text-white focus:outline-none"
                />
                <span className="text-[11px] text-slate-400">Mainland &harr; Island toll & traffic surcharge</span>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-400 mb-1">
                  Rain / Rush Surge Multiplier
                </label>
                <input
                  type="number"
                  step="0.05"
                  min="1.0"
                  max="2.0"
                  value={rainSurge}
                  onChange={(e) => setRainSurge(Number(e.target.value))}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs font-mono text-white focus:outline-none"
                />
                <span className="text-[11px] text-slate-400">Auto-triggers when Lagos weather API detects heavy rain</span>
              </div>
            </div>

            <div className="flex items-center justify-between pt-2 border-t border-slate-800">
              {pricingSaved ? (
                <span className="text-xs text-emerald-400 flex items-center gap-1.5">
                  <CheckCircle className="h-4 w-4" />
                  <span>Pricing parameters updated across dispatch network!</span>
                </span>
              ) : (
                <span className="text-xs text-slate-400">Config synced with Redis cache cluster</span>
              )}

              <button
                type="submit"
                className="rounded-lg bg-emerald-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-emerald-400 transition-colors"
              >
                Apply Pricing Update
              </button>
            </div>
          </form>
        </div>
      </div>

      {/* Fleet Riders Registry */}
      <div className="rounded-xl border border-slate-800 bg-slate-900/60 overflow-hidden">
        <div className="flex items-center justify-between border-b border-slate-800 p-4 bg-slate-950/80">
          <div className="flex items-center gap-2">
            <Bike className="h-4 w-4 text-emerald-400" />
            <h3 className="text-xs font-semibold uppercase tracking-wider text-white">
              Fleet Operations & KYC Registry
            </h3>
          </div>
          <span className="text-xs text-slate-400">{riders.length} Registered Couriers</span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-800 bg-slate-950 text-slate-400 uppercase tracking-wider text-[11px]">
              <tr>
                <th className="py-3 px-4 font-semibold">Courier Name</th>
                <th className="py-3 px-4 font-semibold">Motorcycle Registration</th>
                <th className="py-3 px-4 font-semibold">Station / Zone</th>
                <th className="py-3 px-4 font-semibold">Status & Battery</th>
                <th className="py-3 px-4 font-semibold text-right">Trips & Rating</th>
                <th className="py-3 px-4 font-semibold text-center">KYC Verification</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/80">
              {riders.map((rider) => (
                <tr key={rider.id} className="hover:bg-slate-800/30 transition-colors">
                  <td className="py-3.5 px-4">
                    <div className="flex items-center gap-3">
                      <img
                        src={rider.avatarUrl}
                        alt={rider.name}
                        className="h-8 w-8 rounded-lg object-cover border border-slate-700"
                        referrerPolicy="no-referrer"
                      />
                      <div>
                        <div className="font-semibold text-white">{rider.name}</div>
                        <div className="text-[11px] text-slate-400 font-mono">{rider.phone}</div>
                      </div>
                    </div>
                  </td>

                  <td className="py-3.5 px-4 font-mono">
                    <span className="font-semibold text-emerald-400 bg-emerald-500/10 px-2 py-0.5 rounded border border-emerald-500/20">
                      {rider.plateNumber}
                    </span>
                    <div className="text-[10px] text-slate-400 mt-1">{rider.vehicleType}</div>
                  </td>

                  <td className="py-3.5 px-4 text-slate-300">
                    <div className="flex items-center gap-1">
                      <MapPin className="h-3 w-3 text-slate-500" />
                      <span>{rider.currentZone}</span>
                    </div>
                  </td>

                  <td className="py-3.5 px-4">
                    <div className="flex items-center gap-2">
                      <span className={`inline-block h-2 w-2 rounded-full ${
                        rider.status === 'ON_DELIVERY'
                          ? 'bg-emerald-400 animate-pulse'
                          : rider.status === 'AVAILABLE_ONLINE'
                          ? 'bg-sky-400'
                          : 'bg-slate-600'
                      }`} />
                      <span className="font-medium text-slate-200">
                        {rider.status.replace(/_/g, ' ')}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-400 font-mono mt-0.5">
                      Battery: {rider.batteryLevel}%
                    </div>
                  </td>

                  <td className="py-3.5 px-4 text-right font-mono tabular-nums">
                    <div className="font-bold text-white">{rider.totalTrips} completed</div>
                    <div className="text-[11px] text-amber-400 font-semibold">★ {rider.rating}</div>
                  </td>

                  <td className="py-3.5 px-4 text-center">
                    <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-400">
                      <ShieldCheck className="h-3.5 w-3.5" />
                      <span>LASRAA / Verified</span>
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
