import React from "react";
import { FleetStats } from "../../types/delivery";
import { formatNgn } from "../../services/pricingEngine";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "../ui/card";
import { Badge } from "../ui/badge";
import {
  BarChart3,
  TrendingUp,
  Clock,
  ShieldCheck,
  Bike,
  Car,
  MapPin,
  Calendar,
  Zap,
} from "lucide-react";

interface AnalyticsPageProps {
  stats: FleetStats | null;
}

export const AnalyticsPage: React.FC<AnalyticsPageProps> = ({ stats }) => {
  return (
    <div className="space-y-6 animate-in fade-in-50 duration-300">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 border-b border-slate-800/80 pb-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-black text-white tracking-tight">
            Logistics & Unit Economics Analytics
          </h1>
          <p className="text-xs text-slate-400 mt-0.5">
            Lagos corridor density, SLA compliance benchmarks & vehicle efficiency
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Badge variant="outline" className="font-mono text-[10px] gap-1.5">
            <Calendar className="h-3 w-3" />
            <span>Last 30 Days · Q3 2026</span>
          </Badge>
        </div>
      </div>

      {/* Top 4 Performance Metrics */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <Card className="border-slate-800 bg-slate-900/60 p-4 space-y-1.5">
          <div className="text-slate-400 text-xs font-medium">On-Time SLA Delivery</div>
          <div className="text-2xl font-black text-emerald-400 font-mono">98.6%</div>
          <div className="text-[11px] text-slate-400 flex items-center gap-1">
            <span className="text-emerald-400 font-semibold">+1.2%</span>
            <span>vs previous month</span>
          </div>
        </Card>

        <Card className="border-slate-800 bg-slate-900/60 p-4 space-y-1.5">
          <div className="text-slate-400 text-xs font-medium">Average Transit Duration</div>
          <div className="text-2xl font-black text-white font-mono">34.2 mins</div>
          <div className="text-[11px] text-slate-400 flex items-center gap-1">
            <span className="text-emerald-400 font-semibold">-4.8 mins</span>
            <span>via smart bridge routing</span>
          </div>
        </Card>

        <Card className="border-slate-800 bg-slate-900/60 p-4 space-y-1.5">
          <div className="text-slate-400 text-xs font-medium">Average Fare / Trip</div>
          <div className="text-2xl font-black text-white font-mono">{formatNgn(3420)}</div>
          <div className="text-[11px] text-slate-400 flex items-center gap-1">
            <span className="text-slate-300">Mainland ↔ Island avg</span>
          </div>
        </Card>

        <Card className="border-slate-800 bg-slate-900/60 p-4 space-y-1.5">
          <div className="text-slate-400 text-xs font-medium">OTP Instant Settlement</div>
          <div className="text-2xl font-black text-purple-400 font-mono">1.2 mins</div>
          <div className="text-[11px] text-slate-400">Escrow to rider wallet auto-release</div>
        </Card>
      </div>

      {/* Corridor & Rush Hour Analysis */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Corridor Performance (7 Cols) */}
        <div className="lg:col-span-7 space-y-4">
          <Card className="border-slate-800 bg-slate-900/40">
            <CardHeader className="py-4">
              <CardTitle className="text-xs">Lagos High-Volume Route Corridors</CardTitle>
              <CardDescription>Volume, median fare & Third Mainland bridge toll impact</CardDescription>
            </CardHeader>
            <CardContent className="p-0">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-950/80 text-[10px] text-slate-400 uppercase font-mono border-y border-slate-800/80">
                  <tr>
                    <th className="py-2.5 px-4">Corridor Route</th>
                    <th className="py-2.5 px-3">Monthly Trips</th>
                    <th className="py-2.5 px-3">Avg Fare</th>
                    <th className="py-2.5 px-4 text-right">Bridge Surcharge</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/50">
                  {[
                    {
                      corridor: "Ikeja (GRA) ↔ Victoria Island",
                      trips: 1420,
                      avgFare: 3850,
                      toll: "₦600 (Third Mainland)",
                    },
                    {
                      corridor: "Yaba (Tech Hub) ↔ Lekki Phase 1",
                      trips: 1180,
                      avgFare: 3450,
                      toll: "₦600 (Ikoyi Link)",
                    },
                    {
                      corridor: "Surulere ↔ Marina / Broad St",
                      trips: 840,
                      avgFare: 2900,
                      toll: "₦600 (Eko Bridge)",
                    },
                    {
                      corridor: "Ikeja ↔ Alausa / Magodo",
                      trips: 620,
                      avgFare: 2150,
                      toll: "₦0 (Intra-Mainland)",
                    },
                    {
                      corridor: "Lekki Phase 1 ↔ Chevron / Ajah",
                      trips: 510,
                      avgFare: 2600,
                      toll: "₦0 (Intra-Island)",
                    },
                  ].map((row, idx) => (
                    <tr key={idx} className="hover:bg-slate-850/40 transition-colors">
                      <td className="py-3 px-4 font-semibold text-white">{row.corridor}</td>
                      <td className="py-3 px-3 font-mono text-slate-300">{row.trips.toLocaleString()}</td>
                      <td className="py-3 px-3 font-mono text-emerald-400 font-bold">{formatNgn(row.avgFare)}</td>
                      <td className="py-3 px-4 text-right font-mono text-[11px] text-amber-400">{row.toll}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </CardContent>
          </Card>
        </div>

        {/* Vehicle Split & Rush Surge (5 Cols) */}
        <div className="lg:col-span-5 space-y-4">
          {/* Vehicle Ratio */}
          <Card className="border-slate-800 bg-slate-900/40">
            <CardHeader className="py-4">
              <CardTitle className="text-xs">Vehicle Utilization Split</CardTitle>
              <CardDescription>Motorcycle dispatch box vs cargo car/van</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4 pt-0">
              <div className="space-y-2">
                <div className="flex justify-between text-xs">
                  <span className="flex items-center gap-1.5 text-slate-200">
                    <Bike className="h-4 w-4 text-emerald-400" />
                    <span>Motorcycle Box (≤15kg)</span>
                  </span>
                  <span className="font-mono font-bold text-emerald-400">82%</span>
                </div>
                <div className="h-2 w-full bg-slate-800 rounded-full overflow-hidden">
                  <div className="h-full bg-emerald-500 rounded-full" style={{ width: "82%" }} />
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex justify-between text-xs">
                  <span className="flex items-center gap-1.5 text-slate-200">
                    <Car className="h-4 w-4 text-sky-400" />
                    <span>Car / Cargo Van (≤65kg)</span>
                  </span>
                  <span className="font-mono font-bold text-sky-400">18%</span>
                </div>
                <div className="h-2 w-full bg-slate-800 rounded-full overflow-hidden">
                  <div className="h-full bg-sky-500 rounded-full" style={{ width: "18%" }} />
                </div>
              </div>

              <div className="p-3 rounded-lg border border-slate-800 bg-slate-950 text-[11px] text-slate-400 leading-relaxed">
                Motorcycles complete Mainland-to-Island dispatches 38% faster during evening rush (16:30 - 20:30 WAT) by utilizing designated expressway service lanes.
              </div>
            </CardContent>
          </Card>

          {/* Rush Hour Surge Window */}
          <Card className="border-slate-800 bg-slate-900/40">
            <CardHeader className="py-4">
              <CardTitle className="text-xs flex items-center gap-1.5">
                <Zap className="h-4 w-4 text-amber-400" />
                <span>Peak Traffic Multiplier Schedule</span>
              </CardTitle>
              <CardDescription>Automated demand pricing triggers (Lagos WAT)</CardDescription>
            </CardHeader>
            <CardContent className="space-y-2 text-xs pt-0">
              <div className="flex items-center justify-between p-2.5 rounded-lg border border-slate-800 bg-slate-950">
                <div>
                  <div className="font-semibold text-white">Morning Island Commute</div>
                  <div className="text-[10px] text-slate-400">06:30 – 09:30 WAT</div>
                </div>
                <Badge variant="amber" className="font-mono text-[10px]">
                  1.20x Surge
                </Badge>
              </div>

              <div className="flex items-center justify-between p-2.5 rounded-lg border border-slate-800 bg-slate-950">
                <div>
                  <div className="font-semibold text-white">Evening Mainland Return</div>
                  <div className="text-[10px] text-slate-400">16:30 – 20:30 WAT</div>
                </div>
                <Badge variant="amber" className="font-mono text-[10px]">
                  1.25x Surge
                </Badge>
              </div>
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
};
