import React, { useState, useEffect } from "react";
import { LAGOS_ZONES, LagosZone } from "../../constants/lagosZones";
import { calculateDeliveryFee, formatNgn, detectCrossesBridge } from "../../services/pricingEngine";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "../ui/card";
import { Button } from "../ui/button";
import { Badge } from "../ui/badge";
import { Input } from "../ui/input";
import { api } from "../../services/sharedApi";
import {
  Bike,
  Car,
  Package,
  MapPin,
  Clock,
  ShieldCheck,
  Zap,
  ArrowRight,
  Info,
  CheckCircle,
  AlertTriangle,
  User,
  Phone,
} from "lucide-react";

interface CreateDeliveryPageProps {
  onSubmit: (payload: any) => Promise<void>;
  walletBalanceNgn: number;
  onNavigate: (tab: string) => void;
}

export const CreateDeliveryPage: React.FC<CreateDeliveryPageProps> = ({
  onSubmit,
  walletBalanceNgn,
  onNavigate,
}) => {
  // Form State
  const [pickupZoneId, setPickupZoneId] = useState<string>("yaba");
  const [dropoffZoneId, setDropoffZoneId] = useState<string>("vi");
  const [pickupAddress, setPickupAddress] = useState<string>("24 Commercial Avenue, Sabo, Yaba, Lagos");
  const [dropoffAddress, setDropoffAddress] = useState<string>("Plot 1412 Adetokunbo Ademola Street, Victoria Island, Lagos");
  const [recipientName, setRecipientName] = useState<string>("Chinedu Okeke");
  const [recipientPhone, setRecipientPhone] = useState<string>("+234 802 334 1122");
  const [packageDescription, setPackageDescription] = useState<string>("E-commerce Fashion Package (2 Dresses + Shoes)");
  const [packageWeightKg, setPackageWeightKg] = useState<number>(2.5);
  const [isExpress, setIsExpress] = useState<boolean>(true);
  const [vehicleType, setVehicleType] = useState<"MOTORCYCLE" | "CAR">("MOTORCYCLE");

  // Dynamic Quote State
  const [quote, setQuote] = useState<any>(null);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  // Server-side price lock (quote) and payment choice
  const [serverQuote, setServerQuote] = useState<{ quoteId: string; expiresAt: string } | null>(null);
  const [paymentMethod, setPaymentMethod] = useState<"WALLET" | "PAYSTACK">("WALLET");
  const [crossesBridge, setCrossesBridge] = useState<boolean>(false);

  const pickupZone = LAGOS_ZONES.find((z) => z.id === pickupZoneId) || LAGOS_ZONES[0];
  const dropoffZone = LAGOS_ZONES.find((z) => z.id === dropoffZoneId) || LAGOS_ZONES[1];

  // Recalculate quote whenever inputs change
  useEffect(() => {
    const isBridge = detectCrossesBridge(pickupZone.region, dropoffZone.region);
    setCrossesBridge(isBridge);

    // Call pricing engine
    const calculated = calculateDeliveryFee({
      pickupLat: pickupZone.lat,
      pickupLng: pickupZone.lng,
      dropoffLat: dropoffZone.lat,
      dropoffLng: dropoffZone.lng,
      pickupRegion: pickupZone.region,
      dropoffRegion: dropoffZone.region,
      packageWeightKg,
      isExpress,
      vehicleType,
    });
    setQuote(calculated);
  }, [pickupZoneId, dropoffZoneId, packageWeightKg, isExpress, vehicleType]);

  useEffect(() => {
    setServerQuote(null);
    const t = setTimeout(async () => {
      try {
        const q = await api.quote({
          pickupLat: pickupZone.lat, pickupLng: pickupZone.lng, pickupZone: pickupZone.name,
          dropoffLat: dropoffZone.lat, dropoffLng: dropoffZone.lng, dropoffZone: dropoffZone.name,
          weightKg: packageWeightKg, isExpress,
        });
        setServerQuote({ quoteId: q.quoteId, expiresAt: q.expiresAt });
      } catch { /* the order still works without a price lock */ }
    }, 400);
    return () => clearTimeout(t);
  }, [pickupZoneId, dropoffZoneId, packageWeightKg, isExpress]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!quote) return;
    setIsSubmitting(true);
    try {
      await onSubmit({
        pickupZone: pickupZone.name,
        pickupAddress,
        pickupLat: pickupZone.lat,
        pickupLng: pickupZone.lng,
        dropoffZone: dropoffZone.name,
        dropoffAddress,
        dropoffLat: dropoffZone.lat,
        dropoffLng: dropoffZone.lng,
        recipientName,
        recipientPhone,
        packageDescription,
        packageWeightKg,
        isExpress,
        vehicleType,
        paymentMethod,
        quoteId: serverQuote?.quoteId,
        totalFareNgn: quote.totalFareNgn,
        distanceKm: quote.distanceKm,
        durationMinutes: quote.durationMinutes,
        feeBreakdown: quote,
      });
      onNavigate("tracking");
    } finally {
      setIsSubmitting(false);
    }
  };

  const hasSufficientBalance = walletBalanceNgn >= (quote?.totalFareNgn || 0);

  return (
    <div className="space-y-6 animate-in fade-in-50 duration-300">
      {/* Page Header */}
      <div className="border-b border-slate-800/80 pb-4">
        <h1 className="text-xl sm:text-2xl font-black text-white tracking-tight">
          Dispatch Booking Studio
        </h1>
        <p className="text-xs text-slate-400 mt-0.5">
          Automated Lagos distance matrix pricing with bridge toll detection & instant escrow lock
        </p>
      </div>

      <form onSubmit={handleSubmit} className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left Form Column (7 Cols) */}
        <div className="lg:col-span-7 space-y-6">
          {/* Card 1: Route & Lagos Corridor Picker */}
          <Card className="border-slate-800 bg-slate-900/40">
            <CardHeader className="py-4">
              <CardTitle className="text-xs flex items-center gap-2">
                <MapPin className="h-4 w-4 text-emerald-400" />
                <span>1. Route & Lagos Corridor</span>
              </CardTitle>
              <CardDescription>
                Select commercial pickup and dropoff hubs across Mainland and Island
              </CardDescription>
            </CardHeader>

            <CardContent className="space-y-4 pt-0">
              {/* Pickup Hub */}
              <div className="space-y-1.5">
                <label className="text-[11px] font-semibold text-slate-300">
                  Pickup Landmark Hub (Origin)
                </label>
                <select
                  value={pickupZoneId}
                  onChange={(e) => setPickupZoneId(e.target.value)}
                  className="w-full rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 text-xs text-white focus:border-emerald-500 focus:outline-none"
                >
                  {LAGOS_ZONES.map((zone) => (
                    <option key={zone.id} value={zone.id}>
                      {zone.name} ({zone.region})
                    </option>
                  ))}
                </select>
                <Input
                  type="text"
                  value={pickupAddress}
                  onChange={(e) => setPickupAddress(e.target.value)}
                  placeholder="Precise street address & landmark"
                />
              </div>

              {/* Dropoff Hub */}
              <div className="space-y-1.5">
                <label className="text-[11px] font-semibold text-slate-300">
                  Dropoff Landmark Hub (Destination)
                </label>
                <select
                  value={dropoffZoneId}
                  onChange={(e) => setDropoffZoneId(e.target.value)}
                  className="w-full rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 text-xs text-white focus:border-emerald-500 focus:outline-none"
                >
                  {LAGOS_ZONES.map((zone) => (
                    <option key={zone.id} value={zone.id}>
                      {zone.name} ({zone.region})
                    </option>
                  ))}
                </select>
                <Input
                  type="text"
                  value={dropoffAddress}
                  onChange={(e) => setDropoffAddress(e.target.value)}
                  placeholder="Precise street address & suite number"
                />
              </div>

              {/* Lagoon Bridge Toll Indicator */}
              {crossesBridge && (
                <div className="flex items-center gap-2.5 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-300">
                  <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
                  <div>
                    <span className="font-bold">Lagoon Bridge Crossing Detected:</span> Trip traverses Third Mainland or Eko Bridge ({pickupZone.region} ↔ {dropoffZone.region}). ₦600 toll included.
                  </div>
                </div>
              )}
            </CardContent>
          </Card>

          {/* Card 2: Vehicle & Package Specs (Uber Style) */}
          <Card className="border-slate-800 bg-slate-900/40">
            <CardHeader className="py-4">
              <CardTitle className="text-xs flex items-center gap-2">
                <Package className="h-4 w-4 text-sky-400" />
                <span>2. Vehicle & Package Specs</span>
              </CardTitle>
              <CardDescription>
                Choose vehicle type based on package weight and volume
              </CardDescription>
            </CardHeader>

            <CardContent className="space-y-4 pt-0">
              {/* Vehicle Options */}
              <div className="grid grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => setVehicleType("MOTORCYCLE")}
                  className={`flex items-start gap-3 rounded-xl border p-3 text-left transition-all ${
                    vehicleType === "MOTORCYCLE"
                      ? "border-emerald-500 bg-emerald-500/10 text-white shadow-sm"
                      : "border-slate-800 bg-slate-950/60 text-slate-400 hover:border-slate-700"
                  }`}
                >
                  <Bike className="h-5 w-5 text-emerald-400 shrink-0 mt-0.5" />
                  <div>
                    <div className="font-bold text-xs">Motorcycle (Dispatch Box)</div>
                    <div className="text-[11px] text-slate-400 mt-0.5">
                      Max 15 kg · Lagos traffic agile · Base ₦800
                    </div>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => setVehicleType("CAR")}
                  className={`flex items-start gap-3 rounded-xl border p-3 text-left transition-all ${
                    vehicleType === "CAR"
                      ? "border-emerald-500 bg-emerald-500/10 text-white shadow-sm"
                      : "border-slate-800 bg-slate-950/60 text-slate-400 hover:border-slate-700"
                  }`}
                >
                  <Car className="h-5 w-5 text-sky-400 shrink-0 mt-0.5" />
                  <div>
                    <div className="font-bold text-xs">Car / Compact Van</div>
                    <div className="text-[11px] text-slate-400 mt-0.5">
                      Max 65 kg · Bulk cartons · Base ₦1,800
                    </div>
                  </div>
                </button>
              </div>

              {/* Package Details */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-300">
                    Package Description
                  </label>
                  <Input
                    type="text"
                    value={packageDescription}
                    onChange={(e) => setPackageDescription(e.target.value)}
                    placeholder="e.g. Documents, Apparel, Cosmetics"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-300">
                    Package Weight (kg)
                  </label>
                  <Input
                    type="number"
                    step="0.5"
                    min="0.5"
                    max={vehicleType === "MOTORCYCLE" ? 15 : 65}
                    value={packageWeightKg}
                    onChange={(e) => setPackageWeightKg(parseFloat(e.target.value) || 1)}
                  />
                </div>
              </div>

              {/* Express Toggle */}
              <div className="flex items-center justify-between p-3 rounded-xl border border-slate-800 bg-slate-950/60">
                <div className="flex items-center gap-2.5">
                  <Zap className="h-4 w-4 text-amber-400" />
                  <div>
                    <div className="text-xs font-bold text-white">Direct Express Dispatch</div>
                    <div className="text-[11px] text-slate-400">
                      Zero multi-stop batching. Assigned courier rides directly to dropoff.
                    </div>
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={isExpress}
                  onChange={(e) => setIsExpress(e.target.checked)}
                  className="h-4 w-4 accent-emerald-500 rounded cursor-pointer"
                />
              </div>
            </CardContent>
          </Card>

          {/* Card 3: Recipient & Verification */}
          <Card className="border-slate-800 bg-slate-900/40">
            <CardHeader className="py-4">
              <CardTitle className="text-xs flex items-center gap-2">
                <User className="h-4 w-4 text-purple-400" />
                <span>3. Recipient & Dropoff OTP</span>
              </CardTitle>
              <CardDescription>
                Recipient will receive an automated SMS with tracking link and a 4-digit completion OTP
              </CardDescription>
            </CardHeader>
            <CardContent className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-0">
              <div className="space-y-1">
                <label className="text-[11px] font-semibold text-slate-300">
                  Recipient Contact Name
                </label>
                <Input
                  type="text"
                  required
                  value={recipientName}
                  onChange={(e) => setRecipientName(e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] font-semibold text-slate-300">
                  Nigerian Mobile Number (+234)
                </label>
                <Input
                  type="tel"
                  required
                  value={recipientPhone}
                  onChange={(e) => setRecipientPhone(e.target.value)}
                />
              </div>
            </CardContent>
          </Card>
        </div>

        {/* Right Sticky Column: Live Quote & Escrow Lock (5 Cols) */}
        <div className="lg:col-span-5 space-y-4">
          <div className="sticky top-20 space-y-4">
            <Card className="border-slate-800 bg-slate-900/90 shadow-2xl backdrop-blur-md">
              <CardHeader className="py-4 border-b border-slate-800/80">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-bold text-emerald-400 tracking-wider uppercase font-mono">
                    Google Maps Telemetry Quote
                  </span>
                  <Badge variant="emerald" className="font-mono text-[10px]">
                    Guaranteed for 15m
                  </Badge>
                </div>
                <CardTitle className="text-2xl font-black text-white font-mono tabular-nums">
                  {quote ? formatNgn(quote.totalFareNgn) : "₦0"}
                </CardTitle>
                <CardDescription className="text-[11px]">
                  Estimated transit: {quote?.durationMinutes || 35} mins ({quote?.distanceKm?.toFixed(1) || 12} km)
                </CardDescription>
              </CardHeader>

              <CardContent className="p-5 space-y-3 font-mono text-xs">
                {/* Itemized breakdown */}
                <div className="flex justify-between text-slate-400">
                  <span>Base Flag-down ({vehicleType === "MOTORCYCLE" ? "Bike" : "Car"})</span>
                  <span className="text-slate-200">{formatNgn(quote?.baseFareNgn || 800)}</span>
                </div>
                <div className="flex justify-between text-slate-400">
                  <span>Distance ({quote?.distanceKm?.toFixed(1) || 0} km billable)</span>
                  <span className="text-slate-200">{formatNgn(quote?.distanceFareNgn || 1200)}</span>
                </div>
                {quote?.bridgeTollNgn > 0 && (
                  <div className="flex justify-between text-amber-400">
                    <span>Mainland ↔ Island Bridge Toll</span>
                    <span>{formatNgn(quote.bridgeTollNgn)}</span>
                  </div>
                )}
                {quote?.weightSurchargeNgn > 0 && (
                  <div className="flex justify-between text-slate-400">
                    <span>Excess Weight Surcharge</span>
                    <span>{formatNgn(quote.weightSurchargeNgn)}</span>
                  </div>
                )}
                {quote?.expressSurchargeNgn > 0 && (
                  <div className="flex justify-between text-sky-400">
                    <span>Direct Express Priority</span>
                    <span>{formatNgn(quote.expressSurchargeNgn)}</span>
                  </div>
                )}

                {/* Split transparency */}
                <div className="pt-3 border-t border-slate-800/80 space-y-1.5 text-[11px]">
                  <div className="flex justify-between text-slate-400">
                    <span>Courier Payout (85%)</span>
                    <span className="text-emerald-400">{formatNgn(quote?.riderPayoutNgn || 0)}</span>
                  </div>
                  <div className="flex justify-between text-slate-400">
                    <span>SwiftSend Platform Fee (15%)</span>
                    <span className="text-slate-300">{formatNgn(quote?.platformFeeNgn || 0)}</span>
                  </div>
                </div>

                {/* Wallet Balance Check */}
                <div className="pt-3 border-t border-slate-800/80 flex items-center justify-between text-xs">
                  <span className="text-slate-400 font-sans">Available Wallet Balance:</span>
                  <span
                    className={`font-mono font-bold ${
                      hasSufficientBalance ? "text-emerald-400" : "text-rose-400"
                    }`}
                  >
                    {formatNgn(walletBalanceNgn)}
                  </span>
                </div>

                <div className="pt-3 border-t border-slate-800/80 space-y-2">
                  <div className="text-[11px] font-semibold text-slate-400">Pay with</div>
                  <div className="grid grid-cols-2 gap-2">
                    {([["WALLET", "SwiftSend wallet"], ["PAYSTACK", "Card (Paystack)"]] as const).map(([id, label]) => (
                      <button type="button" key={id} onClick={() => setPaymentMethod(id)} className={`rounded-lg border px-3 py-2 text-[11px] font-semibold ${paymentMethod === id ? "border-emerald-500/60 bg-emerald-500/10 text-emerald-300" : "border-slate-800 text-slate-400 hover:text-slate-200"}`}>{label}</button>
                    ))}
                  </div>
                  {serverQuote && <div className="text-[10px] text-emerald-400/80">Price locked until {new Date(serverQuote.expiresAt).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}</div>}
                </div>

                {paymentMethod === "WALLET" && !hasSufficientBalance && (
                  <div className="rounded-lg bg-rose-500/10 border border-rose-500/30 p-2.5 text-[11px] text-rose-300 font-sans flex items-center gap-2">
                    <Info className="h-4 w-4 shrink-0" />
                    <span>Insufficient balance. Please top up your wallet or proceed with Paystack.</span>
                  </div>
                )}
              </CardContent>

              <div className="p-5 pt-0">
                <Button
                  type="submit"
                  variant="emerald"
                  size="lg"
                  disabled={isSubmitting || !quote || (paymentMethod === "WALLET" && !hasSufficientBalance)}
                  className="w-full font-bold gap-2 text-xs"
                >
                  <ShieldCheck className="h-4 w-4 stroke-[2.5]" />
                  <span>
                    {isSubmitting ? "Working..." : paymentMethod === "WALLET" ? `Lock Escrow & Dispatch Courier (${formatNgn(quote?.totalFareNgn || 0)})` : `Continue to card payment (${formatNgn(quote?.totalFareNgn || 0)})`}
                  </span>
                </Button>
                <p className="text-[10px] text-center text-slate-500 mt-2">
                  Funds are held in escrow until the recipient gives the rider their 4-digit code.
                </p>
              </div>
            </Card>
          </div>
        </div>
      </form>
    </div>
  );
};
