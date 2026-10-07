import React, { useState } from "react";
import { RiderProfileItem } from "../../types/delivery";
import { formatNgn } from "../../services/pricingEngine";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "../ui/card";
import { Button } from "../ui/button";
import { Badge } from "../ui/badge";
import { Input } from "../ui/input";
import {
  Bike,
  ShieldCheck,
  Search,
  Star,
  Phone,
  MapPin,
  TrendingUp,
  Battery,
  Gauge,
  Wallet,
  CheckCircle,
  Plus,
} from "lucide-react";

interface RidersPageProps {
  riders: RiderProfileItem[];
  onToggleStatus?: (riderId: string) => void;
}

export const RidersPage: React.FC<RidersPageProps> = ({ riders, onToggleStatus }) => {
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("ALL");

  const filteredRiders = riders.filter((rider) => {
    const matchesSearch =
      rider.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
      rider.plateNumber.toLowerCase().includes(searchQuery.toLowerCase()) ||
      rider.currentZone.toLowerCase().includes(searchQuery.toLowerCase());

    const matchesStatus =
      statusFilter === "ALL" || rider.status === statusFilter;

    return matchesSearch && matchesStatus;
  });

  return (
    <div className="space-y-6 animate-in fade-in-50 duration-300">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 border-b border-slate-800/80 pb-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-black text-white tracking-tight">
            Courier Fleet Management
          </h1>
          <p className="text-xs text-slate-400 mt-0.5">
            Verified dispatch couriers, vehicle compliance, ratings & live telemetry status
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Badge variant="emerald" className="font-mono text-[10px] gap-1">
            <ShieldCheck className="h-3 w-3" />
            <span>100% LASRAA & FRSC Compliant</span>
          </Badge>
        </div>
      </div>

      {/* Fleet Stats Overview */}
      <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
        <Card className="border-slate-800 bg-slate-900/60 p-4 space-y-1">
          <div className="text-xs text-slate-400">Total Enrolled Fleet</div>
          <div className="text-2xl font-black text-white font-mono">{riders.length} couriers</div>
          <div className="text-[11px] text-slate-400">Box motorcycles & cargo cars</div>
        </Card>

        <Card className="border-slate-800 bg-slate-900/60 p-4 space-y-1">
          <div className="text-xs text-slate-400">Available Online</div>
          <div className="text-2xl font-black text-emerald-400 font-mono">
            {riders.filter((r) => r.status === "AVAILABLE_ONLINE").length}
          </div>
          <div className="text-[11px] text-slate-400">Ready for instant dispatch</div>
        </Card>

        <Card className="border-slate-800 bg-slate-900/60 p-4 space-y-1">
          <div className="text-xs text-slate-400">Average Acceptance Rate</div>
          <div className="text-2xl font-black text-white font-mono">97.2%</div>
          <div className="text-[11px] text-slate-400">Under 2.5 min dispatch latency</div>
        </Card>

        <Card className="border-slate-800 bg-slate-900/60 p-4 space-y-1">
          <div className="text-xs text-slate-400">Average Fleet Rating</div>
          <div className="text-2xl font-black text-amber-400 font-mono">4.90 ★</div>
          <div className="text-[11px] text-slate-400">Customer OTP feedback</div>
        </Card>
      </div>

      {/* Search & Filter Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="relative w-full sm:w-80">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-500" />
          <Input
            type="text"
            placeholder="Search by name, plate, or zone..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="pl-9"
          />
        </div>

        <div className="flex items-center gap-1.5 bg-slate-950 p-1 rounded-lg border border-slate-800 text-xs">
          {[
            { id: "ALL", label: "All Couriers" },
            { id: "AVAILABLE_ONLINE", label: "Available" },
            { id: "ON_DELIVERY", label: "On Trip" },
          ].map((f) => (
            <button
              key={f.id}
              onClick={() => setStatusFilter(f.id)}
              className={`px-3 py-1 rounded transition-colors ${
                statusFilter === f.id
                  ? "bg-slate-800 text-emerald-400 font-semibold"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {/* Riders Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {filteredRiders.map((rider) => {
          const isAvailable = rider.status === "AVAILABLE_ONLINE";
          return (
            <Card
              key={rider.id}
              className="border-slate-800 bg-slate-900/40 hover:border-slate-750 transition-all flex flex-col justify-between"
            >
              <CardContent className="p-5 space-y-4">
                {/* Rider Header */}
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <div className="h-12 w-12 rounded-xl bg-slate-800 border border-slate-700 flex items-center justify-center text-lg font-bold text-white shadow-inner">
                      {rider.name.charAt(0)}
                    </div>
                    <div>
                      <div className="font-bold text-white flex items-center gap-1.5">
                        <span>{rider.name}</span>
                        {rider.isVerified && (
                          <ShieldCheck className="h-4 w-4 text-emerald-400" />
                        )}
                      </div>
                      <div className="text-[11px] font-mono text-emerald-400 font-semibold">
                        {rider.plateNumber}
                      </div>
                      <div className="text-[11px] text-slate-400">
                        {rider.vehicleType}
                      </div>
                    </div>
                  </div>

                  <Badge
                    variant={isAvailable ? "emerald" : "sky"}
                    className="text-[10px]"
                  >
                    {isAvailable ? "Available" : "On Trip"}
                  </Badge>
                </div>

                {/* Telemetry & Stats */}
                <div className="grid grid-cols-3 gap-2 py-2 border-y border-slate-800/80 font-mono text-[11px] text-center">
                  <div>
                    <span className="text-slate-500 block text-[10px]">RATING</span>
                    <span className="font-bold text-amber-400">{rider.rating} ★</span>
                  </div>
                  <div>
                    <span className="text-slate-500 block text-[10px]">TRIPS</span>
                    <span className="font-bold text-slate-200">{rider.totalTrips}</span>
                  </div>
                  <div>
                    <span className="text-slate-500 block text-[10px]">ACCEPTANCE</span>
                    <span className="font-bold text-emerald-400">{rider.acceptanceRate}%</span>
                  </div>
                </div>

                {/* Location & Battery */}
                <div className="space-y-1.5 text-xs text-slate-400">
                  <div className="flex items-center justify-between">
                    <span className="flex items-center gap-1.5 text-slate-300">
                      <MapPin className="h-3.5 w-3.5 text-slate-500" />
                      <span>{rider.currentZone}</span>
                    </span>
                    <span className="font-mono text-[11px] text-slate-400">
                      Batt: {rider.batteryLevel || 85}%
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-[11px]">
                    <span>Earned Payouts:</span>
                    <span className="font-mono text-white font-semibold">
                      {formatNgn(rider.walletBalanceNgn || 42000)}
                    </span>
                  </div>
                </div>
              </CardContent>

              <div className="p-4 pt-0 border-t border-slate-800/50 flex items-center justify-between gap-2">
                <a
                  href={`tel:${rider.phone}`}
                  className="flex-1 flex items-center justify-center gap-1.5 rounded-lg border border-slate-800 bg-slate-950 py-1.5 text-xs font-semibold text-slate-300 hover:text-white hover:border-slate-700 transition-colors"
                >
                  <Phone className="h-3 w-3 text-emerald-400" />
                  <span>Call Courier</span>
                </a>
              </div>
            </Card>
          );
        })}
      </div>
    </div>
  );
};
