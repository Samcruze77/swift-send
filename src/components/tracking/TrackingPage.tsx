import React, { useState } from "react";
import { DeliveryRequestItem, RiderProfileItem } from "../../types/delivery";
import { formatNgn } from "../../services/pricingEngine";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "../ui/card";
import { Button } from "../ui/button";
import { Badge } from "../ui/badge";
import { LiveTrackingMap } from "./LiveTrackingMap";
import {
  Package,
  MapPin,
  Bike,
  ShieldCheck,
  CheckCircle2,
  Clock,
  Navigation,
  KeyRound,
  Phone,
  Battery,
  Gauge,
  Radio,
  ExternalLink,
} from "lucide-react";

interface TrackingPageProps {
  deliveries: DeliveryRequestItem[];
  riders: RiderProfileItem[];
  selectedDeliveryId: string;
  onSelectDelivery: (id: string) => void;
  onOpenVerifyOtp: (delivery: DeliveryRequestItem) => void;
  onNavigate: (tab: string) => void;
}

export const TrackingPage: React.FC<TrackingPageProps> = ({
  deliveries,
  riders,
  selectedDeliveryId,
  onSelectDelivery,
  onOpenVerifyOtp,
  onNavigate,
}) => {
  const selectedDelivery =
    deliveries.find((d) => d.id === selectedDeliveryId) || deliveries[0];
  const assignedRider =
    riders.find((r) => r.id === selectedDelivery?.riderId) || riders[0];

  if (!selectedDelivery) {
    return (
      <div className="p-8 text-center text-slate-500">
        No active orders found to track.
      </div>
    );
  }

  const isDelivered = selectedDelivery.status === "DELIVERED";

  return (
    <div className="space-y-6 animate-in fade-in-50 duration-300">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 border-b border-slate-800/80 pb-4">
        <div>
          <div className="flex items-center gap-2 text-xs font-semibold text-emerald-400 mb-1">
            <span className="flex h-2 w-2 rounded-full bg-emerald-400 animate-ping" />
            <span>REAL-TIME GPS TELEMETRY STREAM</span>
          </div>
          <h1 className="text-xl sm:text-2xl font-black text-white tracking-tight">
            Live Dispatch Tracking
          </h1>
          <p className="text-xs text-slate-400 mt-0.5">
            Active tracking for order <span className="font-mono text-white">{selectedDelivery.trackingNumber}</span>
          </p>
        </div>

        {/* Order Selector Dropdown */}
        <div className="flex items-center gap-2">
          <select
            value={selectedDelivery.id}
            onChange={(e) => onSelectDelivery(e.target.value)}
            className="rounded-lg border border-slate-800 bg-slate-900 px-3 py-1.5 text-xs text-white focus:outline-none focus:border-emerald-500 font-mono"
          >
            {deliveries.map((d) => (
              <option key={d.id} value={d.id}>
                {d.trackingNumber} ({d.pickupZone} → {d.dropoffZone})
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Main Grid: Map Telemetry (8 Cols) & Order Dossier (4 Cols) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left Column: Real-Time Map & Telemetry Dashboard (8 Cols) */}
        <div className="lg:col-span-8 space-y-4">
          {/* Live Telemetry Sensor Bar */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 font-mono text-xs">
            <Card className="border-slate-800 bg-slate-900/60 p-3">
              <div className="flex items-center justify-between text-slate-400 text-[10px]">
                <span>Speed Telemetry</span>
                <Gauge className="h-3.5 w-3.5 text-emerald-400" />
              </div>
              <div className="text-lg font-bold text-white mt-1">
                {isDelivered ? "0" : (assignedRider?.speedKmh || 34)}{" "}
                <span className="text-[10px] font-normal text-slate-400">km/h</span>
              </div>
            </Card>

            <Card className="border-slate-800 bg-slate-900/60 p-3">
              <div className="flex items-center justify-between text-slate-400 text-[10px]">
                <span>Battery Level</span>
                <Battery className="h-3.5 w-3.5 text-sky-400" />
              </div>
              <div className="text-lg font-bold text-white mt-1">
                {assignedRider?.batteryLevel || 88}%
              </div>
            </Card>

            <Card className="border-slate-800 bg-slate-900/60 p-3">
              <div className="flex items-center justify-between text-slate-400 text-[10px]">
                <span>GPS HDOP Precision</span>
                <Radio className="h-3.5 w-3.5 text-purple-400" />
              </div>
              <div className="text-lg font-bold text-emerald-400 mt-1">
                0.9m (RTK)
              </div>
            </Card>

            <Card className="border-slate-800 bg-slate-900/60 p-3">
              <div className="flex items-center justify-between text-slate-400 text-[10px]">
                <span>Next Milestone</span>
                <Navigation className="h-3.5 w-3.5 text-amber-400" />
              </div>
              <div className="text-sm font-bold text-amber-300 mt-1 truncate">
                {isDelivered ? "Delivered" : "Dropoff Location"}
              </div>
            </Card>
          </div>

          {/* Interactive Map Component */}
          <div className="rounded-xl border border-slate-800 bg-slate-900/40 p-4">
            <LiveTrackingMap
              deliveries={deliveries}
              riders={riders}
              selectedDeliveryId={selectedDelivery.id}
              onSelectDelivery={onSelectDelivery}
              onOpenVerifyModal={onOpenVerifyOtp}
            />
          </div>
        </div>

        {/* Right Column: Order Milestone Drawer & OTP (4 Cols) */}
        <div className="lg:col-span-4 space-y-4">
          {/* Card: Courier Card */}
          <Card className="border-slate-800 bg-slate-900/60">
            <CardHeader className="py-4">
              <CardTitle className="text-xs">Assigned Dispatch Courier</CardTitle>
              <CardDescription>Verified Lagos logistics courier with LASRAA KYC</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3 pt-0 text-xs">
              <div className="flex items-center gap-3">
                <div className="h-11 w-11 rounded-full bg-slate-800 border border-slate-750 flex items-center justify-center font-bold text-white text-base">
                  {assignedRider?.name?.charAt(0) || "T"}
                </div>
                <div>
                  <div className="font-bold text-white">{assignedRider?.name}</div>
                  <div className="text-[11px] font-mono text-emerald-400">
                    Plate: {assignedRider?.plateNumber}
                  </div>
                  <div className="text-[11px] text-slate-400">
                    Rating: {assignedRider?.rating} ★ ({assignedRider?.totalTrips} deliveries)
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-between pt-2 border-t border-slate-800/80">
                <span className="text-slate-400">Vehicle:</span>
                <span className="text-slate-200 font-medium">{assignedRider?.vehicleType}</span>
              </div>

              <div className="pt-2">
                <a
                  href={`tel:${assignedRider?.phone}`}
                  className="w-full flex items-center justify-center gap-2 rounded-lg border border-slate-800 bg-slate-950 py-2 text-xs font-semibold text-slate-300 hover:text-white hover:border-slate-700 transition-colors"
                >
                  <Phone className="h-3.5 w-3.5 text-emerald-400" />
                  <span>Call Courier ({assignedRider?.phone})</span>
                </a>
              </div>
            </CardContent>
          </Card>

          {/* Card: Milestones & Escrow Release */}
          <Card className="border-slate-800 bg-slate-900/60">
            <CardHeader className="py-4">
              <div className="flex items-center justify-between">
                <CardTitle className="text-xs">Delivery Lifecycle</CardTitle>
                <Badge
                  variant={isDelivered ? "emerald" : "sky"}
                  className="font-mono text-[10px]"
                >
                  {selectedDelivery.status.replace(/_/g, " ")}
                </Badge>
              </div>
              <CardDescription>Escrow funds locked until recipient OTP validation</CardDescription>
            </CardHeader>

            <CardContent className="space-y-4 pt-0 text-xs">
              {/* Timeline Steps */}
              <div className="space-y-3 relative pl-4 border-l border-slate-800">
                {(selectedDelivery.milestones || []).map((step: any, idx: number) => (
                  <div key={idx} className="relative">
                    <span
                      className={`absolute -left-[21px] top-1 h-2.5 w-2.5 rounded-full border-2 ${
                        step.completed
                          ? "bg-emerald-500 border-slate-950"
                          : step.current
                          ? "bg-sky-400 border-slate-950 animate-ping"
                          : "bg-slate-800 border-slate-950"
                      }`}
                    />
                    <div className="font-semibold text-white text-xs">{step.label}</div>
                    <div className="text-[11px] font-mono text-slate-400">{step.timestamp}</div>
                  </div>
                ))}
              </div>

              {/* Escrow Release CTA Button */}
              {!isDelivered ? (
                <div className="pt-3 border-t border-slate-800">
                  <Button
                    variant="emerald"
                    size="lg"
                    onClick={() => onOpenVerifyOtp(selectedDelivery)}
                    className="w-full gap-2 font-bold text-xs"
                  >
                    <KeyRound className="h-4 w-4" />
                    <span>Enter Dropoff OTP ({formatNgn(selectedDelivery.pricing?.totalFareNgn || (selectedDelivery as any).feeBreakdown?.totalFareNgn || 3200)})</span>
                  </Button>
                  <p className="text-[10px] text-center text-slate-500 mt-2">
                    Recipient receives 4-digit code. Submitting completes trip & releases 85% to rider.
                  </p>
                </div>
              ) : (
                <div className="pt-3 border-t border-slate-800 text-center space-y-1">
                  <div className="flex items-center justify-center gap-1.5 text-emerald-400 font-bold text-xs">
                    <CheckCircle2 className="h-4 w-4" />
                    <span>Trip Completed & Escrow Released</span>
                  </div>
                  <p className="text-[11px] text-slate-400">
                    Payment of {formatNgn(selectedDelivery.pricing?.riderPayoutNgn || (selectedDelivery as any).feeBreakdown?.riderPayoutNgn || 2720)} credited to {assignedRider?.name}.
                  </p>
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
};
