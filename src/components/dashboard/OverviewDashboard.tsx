import React, { useState } from "react";
import { DeliveryRequestItem, RiderProfileItem, FleetStats } from "../../types/delivery";
import { formatNgn } from "../../services/pricingEngine";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "../ui/card";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { EmptyState } from "../ui/empty-state";
import {
  TrendingUp,
  Package,
  Bike,
  Clock,
  ArrowUpRight,
  ShieldCheck,
  Zap,
  MapPin,
  ExternalLink,
  ChevronRight,
  Plus,
  Compass,
  AlertTriangle,
  RefreshCw,
} from "lucide-react";

interface OverviewDashboardProps {
  deliveries: DeliveryRequestItem[];
  riders: RiderProfileItem[];
  stats: FleetStats | null;
  onNavigate: (tab: string) => void;
  onSelectDelivery: (deliveryId: string) => void;
  onOpenCreate: () => void;
  onOpenPricing: () => void;
}

export const OverviewDashboard: React.FC<OverviewDashboardProps> = ({
  deliveries,
  riders,
  stats,
  onNavigate,
  onSelectDelivery,
  onOpenCreate,
  onOpenPricing,
}) => {
  const [filterZone, setFilterZone] = useState<string>("ALL");

  const activeDeliveries = deliveries.filter(
    (d) => d.status !== "DELIVERED" && d.status !== "CANCELLED"
  );
  const completedDeliveries = deliveries.filter((d) => d.status === "DELIVERED");

  const totalVolumeNgn = deliveries.reduce(
    (acc, d) => acc + (d.pricing?.totalFareNgn || (d as any).feeBreakdown?.totalFareNgn || 3200),
    0
  );
  const availableRiders = riders.filter((r) => r.status === "AVAILABLE_ONLINE").length;

  const filteredDeliveries = filterZone === "ALL"
    ? deliveries
    : deliveries.filter(
        (d) => d.pickupZone.includes(filterZone) || d.dropoffZone.includes(filterZone)
      );

  return (
    <div className="space-y-6 animate-in fade-in-50 duration-300">
      {/* Linear Style Context Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 border-b border-slate-800/80 pb-5">
        <div>
          <div className="flex items-center gap-2 text-xs font-semibold text-emerald-400 mb-1">
            <span className="relative flex h-2 w-2">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
              <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500" />
            </span>
            <span>LIVE METROPOLIS NETWORK · LAGOS WAT (UTC+1)</span>
          </div>
          <h1 className="text-xl sm:text-2xl font-black text-white tracking-tight">
            Dispatch Command Tower
          </h1>
          <p className="text-xs text-slate-400 mt-0.5">
            Real-time telemetry, automated distance matrix pricing & escrow settlement
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          <Button
            variant="outline"
            size="sm"
            onClick={onOpenPricing}
            className="gap-1.5"
          >
            <Compass className="h-3.5 w-3.5 text-emerald-400" />
            <span>Pricing Simulator</span>
          </Button>
          <Button
            variant="emerald"
            size="sm"
            onClick={onOpenCreate}
            className="gap-1.5"
          >
            <Plus className="h-3.5 w-3.5 stroke-[2.5]" />
            <span>Book Delivery</span>
          </Button>
        </div>
      </div>

      {/* KPI Stat Cards (Stripe Precision Style) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {/* Card 1: Active In-Transit */}
        <Card className="border-slate-800 bg-slate-900/60 hover:border-slate-750 transition-all">
          <CardContent className="p-4 space-y-2">
            <div className="flex items-center justify-between text-slate-400 text-xs font-medium">
              <span>Active Dispatches</span>
              <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-emerald-500/10 text-emerald-400">
                <Package className="h-4 w-4" />
              </div>
            </div>
            <div className="flex items-baseline justify-between">
              <div className="text-2xl font-black text-white tabular-nums">
                {activeDeliveries.length}
              </div>
              <Badge variant="emerald" className="gap-1 text-[10px]">
                <TrendingUp className="h-3 w-3" />
                <span>+14% today</span>
              </Badge>
            </div>
            <div className="text-[11px] text-slate-400 flex items-center justify-between pt-1 border-t border-slate-800/40">
              <span>Mainland ↔ Island</span>
              <span className="text-slate-300 font-mono">100% on SLA</span>
            </div>
          </CardContent>
        </Card>

        {/* Card 2: Gross Delivery Volume */}
        <Card className="border-slate-800 bg-slate-900/60 hover:border-slate-750 transition-all">
          <CardContent className="p-4 space-y-2">
            <div className="flex items-center justify-between text-slate-400 text-xs font-medium">
              <span>Gross Delivery Volume</span>
              <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-sky-500/10 text-sky-400">
                <TrendingUp className="h-4 w-4" />
              </div>
            </div>
            <div className="flex items-baseline justify-between">
              <div className="text-2xl font-black text-white tabular-nums font-mono">
                {formatNgn(totalVolumeNgn)}
              </div>
              <span className="text-[10px] text-slate-400">Escrow Secured</span>
            </div>
            <div className="text-[11px] text-slate-400 flex items-center justify-between pt-1 border-t border-slate-800/40">
              <span>Rider Share (85%)</span>
              <span className="text-emerald-400 font-mono">
                {formatNgn(Math.round(totalVolumeNgn * 0.85))}
              </span>
            </div>
          </CardContent>
        </Card>

        {/* Card 3: Fleet Readiness */}
        <Card className="border-slate-800 bg-slate-900/60 hover:border-slate-750 transition-all">
          <CardContent className="p-4 space-y-2">
            <div className="flex items-center justify-between text-slate-400 text-xs font-medium">
              <span>Fleet Online</span>
              <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-amber-500/10 text-amber-400">
                <Bike className="h-4 w-4" />
              </div>
            </div>
            <div className="flex items-baseline justify-between">
              <div className="text-2xl font-black text-white tabular-nums">
                {availableRiders} <span className="text-xs font-normal text-slate-400">/ {riders.length}</span>
              </div>
              <Badge variant="amber" className="text-[10px]">
                Active Shift
              </Badge>
            </div>
            <div className="text-[11px] text-slate-400 flex items-center justify-between pt-1 border-t border-slate-800/40">
              <span>Avg Dispatch ETA</span>
              <span className="text-slate-200 font-mono">4.2 mins</span>
            </div>
          </CardContent>
        </Card>

        {/* Card 4: SLA Delivery Rate */}
        <Card className="border-slate-800 bg-slate-900/60 hover:border-slate-750 transition-all">
          <CardContent className="p-4 space-y-2">
            <div className="flex items-center justify-between text-slate-400 text-xs font-medium">
              <span>SLA OTP Completion</span>
              <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-purple-500/10 text-purple-400">
                <ShieldCheck className="h-4 w-4" />
              </div>
            </div>
            <div className="flex items-baseline justify-between">
              <div className="text-2xl font-black text-emerald-400 tabular-nums font-mono">
                98.8%
              </div>
              <Badge variant="purple" className="text-[10px]">
                Verified
              </Badge>
            </div>
            <div className="text-[11px] text-slate-400 flex items-center justify-between pt-1 border-t border-slate-800/40">
              <span>Bridge Crossing Tolls</span>
              <span className="text-slate-300 font-mono">Zero Fraud</span>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Main Grid: Orders Stream & Lagos Corridors */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left Column: Active Order Stream (8 Cols) */}
        <div className="lg:col-span-8 space-y-4">
          <Card className="border-slate-800 bg-slate-900/40">
            <CardHeader className="flex flex-row items-center justify-between py-4">
              <div>
                <CardTitle>Live Dispatch Stream</CardTitle>
                <CardDescription>
                  Tracking orders across Lagos Mainland, Lekki corridor, and Island hubs
                </CardDescription>
              </div>

              {/* Corridor filter pills */}
              <div className="flex items-center gap-1 bg-slate-950 p-1 rounded-lg border border-slate-800 text-[11px]">
                {["ALL", "Island", "Mainland"].map((zone) => (
                  <button
                    key={zone}
                    onClick={() => setFilterZone(zone)}
                    className={`px-2.5 py-0.5 rounded transition-colors ${
                      filterZone === zone
                        ? "bg-slate-800 text-emerald-400 font-semibold"
                        : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    {zone}
                  </button>
                ))}
              </div>
            </CardHeader>

            <CardContent className="p-0 divide-y divide-slate-800/50">
              {filteredDeliveries.length > 0 ? (
                filteredDeliveries.map((delivery) => {
                  const isDelivered = delivery.status === "DELIVERED";
                  const isInTransit = delivery.status === "PACKAGE_PICKED_UP" || delivery.status === "HEADING_TO_PICKUP";

                  return (
                    <div
                      key={delivery.id}
                      onClick={() => {
                        onSelectDelivery(delivery.id);
                        onNavigate("tracking");
                      }}
                      className="p-4 hover:bg-slate-850/50 transition-colors cursor-pointer group flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                    >
                      <div className="flex items-start gap-3">
                        <div
                          className={`mt-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border ${
                            isDelivered
                              ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-400"
                              : isInTransit
                              ? "bg-sky-500/10 border-sky-500/30 text-sky-400"
                              : "bg-amber-500/10 border-amber-500/30 text-amber-400"
                          }`}
                        >
                          <Package className="h-4 w-4" />
                        </div>

                        <div className="space-y-1">
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-xs font-bold text-white group-hover:text-emerald-400 transition-colors">
                              {delivery.trackingNumber}
                            </span>
                            <Badge
                              variant={
                                isDelivered ? "emerald" : isInTransit ? "sky" : "amber"
                              }
                              className="text-[10px]"
                            >
                              {delivery.status.replace(/_/g, " ")}
                            </Badge>
                            {(delivery.pricing?.distanceKm || (delivery as any).distanceKm) && (
                              <span className="text-[11px] text-slate-400 font-mono">
                                · {(delivery.pricing?.distanceKm || (delivery as any).distanceKm).toFixed(1)} km
                              </span>
                            )}
                          </div>

                          <div className="flex items-center gap-2 text-xs text-slate-300">
                            <span className="font-medium text-slate-200">
                              {delivery.pickupZone}
                            </span>
                            <span className="text-slate-500">→</span>
                            <span className="font-medium text-slate-200">
                              {delivery.dropoffZone}
                            </span>
                          </div>

                          <div className="text-[11px] text-slate-400 flex items-center gap-3">
                            <span>Item: {delivery.description || (delivery as any).packageDescription || "E-commerce Goods"}</span>
                            <span>·</span>
                            <span>Recipient: {delivery.dropoffReceiverName || (delivery as any).recipientName}</span>
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center justify-between sm:justify-end gap-4 shrink-0 sm:text-right border-t sm:border-t-0 pt-2 sm:pt-0 border-slate-800/40">
                        <div>
                          <div className="text-xs font-bold text-white font-mono tabular-nums">
                            {formatNgn(delivery.pricing?.totalFareNgn || (delivery as any).feeBreakdown?.totalFareNgn || 3200)}
                          </div>
                          <div className="text-[10px] text-emerald-400">
                            {delivery.paymentStatus === "RELEASED_TO_RIDER"
                              ? "Settled to Courier"
                              : "Locked in Escrow"}
                          </div>
                        </div>

                        <ChevronRight className="h-4 w-4 text-slate-500 group-hover:text-white transition-colors" />
                      </div>
                    </div>
                  );
                })
              ) : (
                <EmptyState
                  icon={Package}
                  title="No Active Orders in this Corridor"
                  description="All couriers are on schedule or no dispatches currently booked for this route."
                  actionLabel="Book a New Delivery"
                  onAction={onOpenCreate}
                />
              )}
            </CardContent>
          </Card>
        </div>

        {/* Right Column: Lagos Ops Pulse & Corridor Breakdown (4 Cols) */}
        <div className="lg:col-span-4 space-y-4">
          {/* Corridor Volume & Traffic Matrix */}
          <Card className="border-slate-800 bg-slate-900/40">
            <CardHeader className="py-4">
              <CardTitle className="text-xs">Lagos Corridor Volume</CardTitle>
              <CardDescription>
                High-frequency dispatch routes & bridge crossing load
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3 pt-0">
              {[
                {
                  route: "Ikeja (GRA) → Victoria Island",
                  bridge: "Third Mainland Bridge",
                  trips: 184,
                  percentage: 42,
                  toll: "₦600 Toll Active",
                },
                {
                  route: "Yaba (Tech Hub) → Lekki Phase 1",
                  bridge: "Ikoyi Link Bridge",
                  trips: 129,
                  percentage: 28,
                  toll: "₦600 Toll Active",
                },
                {
                  route: "Surulere → Ikoyi / VI",
                  bridge: "Eko Bridge",
                  trips: 94,
                  percentage: 18,
                  toll: "₦600 Toll Active",
                },
                {
                  route: "Ikeja → Alausa / Magodo",
                  bridge: "Mainland Intra",
                  trips: 62,
                  percentage: 12,
                  toll: "₦0 No Toll",
                },
              ].map((corridor, idx) => (
                <div key={idx} className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-slate-200">{corridor.route}</span>
                    <span className="font-mono text-slate-400">{corridor.trips} trips</span>
                  </div>
                  <div className="h-1.5 w-full bg-slate-800 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-emerald-500 rounded-full"
                      style={{ width: `${corridor.percentage}%` }}
                    />
                  </div>
                  <div className="flex items-center justify-between text-[10px] text-slate-500">
                    <span>{corridor.bridge}</span>
                    <span className="text-emerald-400">{corridor.toll}</span>
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>

          {/* Quick Roster Snap */}
          <Card className="border-slate-800 bg-slate-900/40">
            <CardHeader className="py-4 flex flex-row items-center justify-between">
              <div>
                <CardTitle className="text-xs">Nearby Active Couriers</CardTitle>
                <CardDescription>Live GPS coordinates & bike plate readiness</CardDescription>
              </div>
              <button
                onClick={() => onNavigate("riders")}
                className="text-[11px] text-emerald-400 hover:underline"
              >
                View Roster
              </button>
            </CardHeader>
            <CardContent className="space-y-2.5 pt-0">
              {riders.slice(0, 3).map((rider) => (
                <div
                  key={rider.id}
                  className="flex items-center justify-between p-2.5 rounded-lg border border-slate-800/80 bg-slate-950/40 text-xs"
                >
                  <div className="flex items-center gap-2.5">
                    <div className="h-8 w-8 rounded-full bg-slate-800 overflow-hidden flex items-center justify-center text-xs font-bold text-slate-300">
                      {rider.name.charAt(0)}
                    </div>
                    <div>
                      <div className="font-semibold text-white">{rider.name}</div>
                      <div className="text-[11px] font-mono text-slate-400">
                        {rider.plateNumber} · {rider.currentZone.split("(")[0]}
                      </div>
                    </div>
                  </div>

                  <Badge
                    variant={rider.status === "AVAILABLE_ONLINE" ? "emerald" : "sky"}
                    className="text-[10px]"
                  >
                    {rider.status === "AVAILABLE_ONLINE" ? "Available" : "On Trip"}
                  </Badge>
                </div>
              ))}
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
};
