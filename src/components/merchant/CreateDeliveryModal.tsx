import React, { useState, useMemo } from 'react';
import { LAGOS_ZONES } from '../../constants/lagosZones';
import { calculateDeliveryFare, formatNgn } from '../../services/pricingEngine';
import { PackageCategory, PaymentGateway, DeliveryRequestItem } from '../../types/delivery';
import { X, MapPin, Package, ArrowRight, ShieldCheck, Zap, Info, Check } from 'lucide-react';

interface CreateDeliveryModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSubmit: (deliveryData: Partial<DeliveryRequestItem>) => Promise<void>;
  walletBalanceNgn: number;
}

export const CreateDeliveryModal: React.FC<CreateDeliveryModalProps> = ({
  isOpen,
  onClose,
  onSubmit,
  walletBalanceNgn,
}) => {
  const [pickupZoneId, setPickupZoneId] = useState<string>('lekki_1');
  const [pickupAddress, setPickupAddress] = useState<string>('Block 12, Admiralty Way');
  const [pickupLandmark, setPickupLandmark] = useState<string>('Opposite Ebeano Supermarket');
  const [pickupSenderName, setPickupSenderName] = useState<string>('Folake Adeleke');
  const [pickupSenderPhone, setPickupSenderPhone] = useState<string>('+234 809 111 2233');

  const [dropoffZoneId, setDropoffZoneId] = useState<string>('ikeja');
  const [dropoffAddress, setDropoffAddress] = useState<string>('15 Isaac John Street, GRA');
  const [dropoffLandmark, setDropoffLandmark] = useState<string>('Beside Radisson Blu');
  const [dropoffReceiverName, setDropoffReceiverName] = useState<string>('Bimbo Alakija');
  const [dropoffReceiverPhone, setDropoffReceiverPhone] = useState<string>('+234 812 445 9900');

  const [category, setCategory] = useState<PackageCategory>('GENERAL_MERCHANDISE');
  const [description, setDescription] = useState<string>('Client merchandise and document envelope');
  const [weightKg, setWeightKg] = useState<number>(2.5);
  const [isFragile, setIsFragile] = useState<boolean>(true);
  const [isExpress, setIsExpress] = useState<boolean>(false);
  const [paymentGateway, setPaymentGateway] = useState<PaymentGateway>('WALLET_NGN');
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);

  // Dynamic real-time fare calculation
  const pricing = useMemo(() => {
    return calculateDeliveryFare({
      pickupZoneId,
      dropoffZoneId,
      weightKg,
      isExpress,
    });
  }, [pickupZoneId, dropoffZoneId, weightKg, isExpress]);

  const pickupZoneObj = LAGOS_ZONES.find((z) => z.id === pickupZoneId) || LAGOS_ZONES[0];
  const dropoffZoneObj = LAGOS_ZONES.find((z) => z.id === dropoffZoneId) || LAGOS_ZONES[1];

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSubmitting(true);
    try {
      await onSubmit({
        pickupAddress,
        pickupZone: pickupZoneObj.name,
        pickupLandmark,
        pickupLat: pickupZoneObj.lat,
        pickupLng: pickupZoneObj.lng,
        pickupSenderName,
        pickupSenderPhone,
        dropoffAddress,
        dropoffZone: dropoffZoneObj.name,
        dropoffLandmark,
        dropoffLat: dropoffZoneObj.lat,
        dropoffLng: dropoffZoneObj.lng,
        dropoffReceiverName,
        dropoffReceiverPhone,
        category,
        description,
        weightKg,
        isFragile,
        isExpress,
        pricing,
        paymentGateway,
        paymentReference: `${paymentGateway === 'PAYSTACK' ? 'PSTK' : paymentGateway === 'FLUTTERWAVE' ? 'FLW' : 'WLT'}-${Date.now()}`,
      });
      onClose();
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm overflow-y-auto">
      <div className="relative w-full max-w-3xl rounded-2xl border border-slate-800 bg-slate-900 shadow-2xl my-8">
        {/* Modal Header */}
        <div className="flex items-center justify-between border-b border-slate-800 p-6">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-500/10 text-emerald-400">
              <Package className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-white">Create New Lagos Dispatch Request</h2>
              <p className="text-xs text-slate-400">
                Automated distance-based dynamic pricing & instant dispatch matching
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="rounded-lg p-2 text-slate-400 hover:bg-slate-800 hover:text-white transition-colors"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Modal Form */}
        <form onSubmit={handleSubmit} className="p-6 space-y-6">
          {/* Pickup and Dropoff Zone Selection Grid */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Pickup Location */}
            <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-3">
              <div className="flex items-center gap-2 text-xs font-semibold text-emerald-400">
                <MapPin className="h-4 w-4" />
                <span>PICKUP LOCATION (SENDER)</span>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-400 mb-1">
                  Lagos Zone
                </label>
                <select
                  value={pickupZoneId}
                  onChange={(e) => setPickupZoneId(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white focus:border-emerald-500 focus:outline-none"
                >
                  {LAGOS_ZONES.map((z) => (
                    <option key={z.id} value={z.id}>
                      {z.name} ({z.region})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-400 mb-1">
                  Street Address
                </label>
                <input
                  type="text"
                  required
                  value={pickupAddress}
                  onChange={(e) => setPickupAddress(e.target.value)}
                  placeholder="e.g. 14 Admiralty Way"
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-400 mb-1">
                  Prominent Landmark
                </label>
                <input
                  type="text"
                  value={pickupLandmark}
                  onChange={(e) => setPickupLandmark(e.target.value)}
                  placeholder="e.g. Beside Zenith Bank"
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">Sender Name</label>
                  <input
                    type="text"
                    required
                    value={pickupSenderName}
                    onChange={(e) => setPickupSenderName(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-white focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">Sender Phone</label>
                  <input
                    type="tel"
                    required
                    value={pickupSenderPhone}
                    onChange={(e) => setPickupSenderPhone(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-white focus:outline-none font-mono"
                  />
                </div>
              </div>
            </div>

            {/* Dropoff Location */}
            <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-3">
              <div className="flex items-center gap-2 text-xs font-semibold text-sky-400">
                <MapPin className="h-4 w-4" />
                <span>DROPOFF LOCATION (RECIPIENT)</span>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-400 mb-1">
                  Lagos Zone
                </label>
                <select
                  value={dropoffZoneId}
                  onChange={(e) => setDropoffZoneId(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white focus:border-sky-500 focus:outline-none"
                >
                  {LAGOS_ZONES.map((z) => (
                    <option key={z.id} value={z.id}>
                      {z.name} ({z.region})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-400 mb-1">
                  Street Address
                </label>
                <input
                  type="text"
                  required
                  value={dropoffAddress}
                  onChange={(e) => setDropoffAddress(e.target.value)}
                  placeholder="e.g. Ikeja City Mall, Alausa"
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white placeholder-slate-500 focus:border-sky-500 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-400 mb-1">
                  Prominent Landmark
                </label>
                <input
                  type="text"
                  value={dropoffLandmark}
                  onChange={(e) => setDropoffLandmark(e.target.value)}
                  placeholder="e.g. Near Shoprite Gate"
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white placeholder-slate-500 focus:border-sky-500 focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">Receiver Name</label>
                  <input
                    type="text"
                    required
                    value={dropoffReceiverName}
                    onChange={(e) => setDropoffReceiverName(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-white focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">Receiver Phone</label>
                  <input
                    type="tel"
                    required
                    value={dropoffReceiverPhone}
                    onChange={(e) => setDropoffReceiverPhone(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-white focus:outline-none font-mono"
                  />
                </div>
              </div>
            </div>
          </div>

          {/* Package Details & Priority */}
          <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-4">
            <span className="text-xs font-semibold text-slate-300">PACKAGE SPECIFICATIONS</span>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-400 mb-1">Category</label>
                <select
                  value={category}
                  onChange={(e) => setCategory(e.target.value as PackageCategory)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white focus:outline-none"
                >
                  <option value="GENERAL_MERCHANDISE">General Merchandise</option>
                  <option value="FASHION_APPAREL">Fashion & Apparel</option>
                  <option value="ELECTRONICS">Electronics & Gadgets</option>
                  <option value="DOCUMENTS">Documents & Legal</option>
                  <option value="FOOD_PERISHABLE">Food / Pastries</option>
                  <option value="HEALTHCARE_PHARMA">Healthcare & Pharma</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-400 mb-1">
                  Weight (kg): <span className="font-mono text-emerald-400">{weightKg} kg</span>
                </label>
                <input
                  type="range"
                  min="0.5"
                  max="15"
                  step="0.5"
                  value={weightKg}
                  onChange={(e) => setWeightKg(parseFloat(e.target.value))}
                  className="w-full accent-emerald-500 cursor-pointer mt-2"
                />
                <span className="text-[10px] text-slate-400">First 2kg included in base</span>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-400 mb-1">Package Note</label>
                <input
                  type="text"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="e.g. Handle with care, box #2"
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white focus:outline-none"
                />
              </div>
            </div>

            {/* Fragile and Express Toggles */}
            <div className="flex flex-wrap items-center gap-6 pt-2 border-t border-slate-850">
              <label className="flex items-center gap-2.5 cursor-pointer text-xs text-slate-300">
                <input
                  type="checkbox"
                  checked={isFragile}
                  onChange={(e) => setIsFragile(e.target.checked)}
                  className="rounded border-slate-700 text-emerald-500 focus:ring-0"
                />
                <span>Fragile Item (Extra Care Courier Protocol)</span>
              </label>

              <label className="flex items-center gap-2.5 cursor-pointer text-xs text-slate-300">
                <input
                  type="checkbox"
                  checked={isExpress}
                  onChange={(e) => setIsExpress(e.target.checked)}
                  className="rounded border-slate-700 text-amber-500 focus:ring-0"
                />
                <span className="flex items-center gap-1 text-amber-300">
                  <Zap className="h-3.5 w-3.5 fill-amber-400 text-amber-400" />
                  Express Rush Priority (+₦500)
                </span>
              </label>
            </div>
          </div>

          {/* Pricing Engine Calculation Breakdown Box */}
          <div className="rounded-xl border border-emerald-500/30 bg-emerald-950/20 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-xs font-bold text-emerald-400">
                <ShieldCheck className="h-4 w-4" />
                <span>DYNAMIC DISTANCE FARE BREAKDOWN</span>
              </div>
              <div className="text-right">
                <span className="text-xs text-slate-400 mr-2">Calculated Total:</span>
                <span className="text-xl font-bold font-mono text-emerald-400 tabular-nums">
                  {formatNgn(pricing.totalFareNgn)}
                </span>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
              <div className="rounded-lg bg-slate-900/60 p-2">
                <span className="text-slate-400 block text-[11px]">Est. Distance</span>
                <span className="font-mono font-semibold text-white">{pricing.distanceKm} km</span>
              </div>
              <div className="rounded-lg bg-slate-900/60 p-2">
                <span className="text-slate-400 block text-[11px]">Est. Transit Time</span>
                <span className="font-mono font-semibold text-white">~{pricing.estimatedMinutes} mins</span>
              </div>
              <div className="rounded-lg bg-slate-900/60 p-2">
                <span className="text-slate-400 block text-[11px]">Base + Distance</span>
                <span className="font-mono font-semibold text-white">
                  {formatNgn(pricing.baseFareNgn + pricing.distanceFareNgn)}
                </span>
              </div>
              <div className="rounded-lg bg-slate-900/60 p-2">
                <span className="text-slate-400 block text-[11px]">Bridge & Toll Surcharge</span>
                <span className="font-mono font-semibold text-amber-400">
                  {pricing.crossesBridge ? formatNgn(pricing.bridgeTollSurchargeNgn) : '₦0 (Same zone)'}
                </span>
              </div>
            </div>

            {pricing.crossesBridge && (
              <div className="flex items-center gap-2 text-[11px] text-amber-300 bg-amber-500/10 border border-amber-500/20 rounded-lg p-2">
                <Info className="h-3.5 w-3.5 shrink-0" />
                <span>
                  Island <ArrowRight className="inline h-3 w-3" /> Mainland route crosses Third Mainland Bridge / Lekki toll corridor.
                </span>
              </div>
            )}
          </div>

          {/* Payment Method Selection */}
          <div className="space-y-2">
            <span className="text-xs font-semibold text-slate-400">SELECT PAYMENT GATEWAY</span>
            <div className="grid grid-cols-3 gap-3">
              <button
                type="button"
                onClick={() => setPaymentGateway('WALLET_NGN')}
                className={`flex flex-col items-center justify-center rounded-xl border p-3 text-xs transition-colors ${
                  paymentGateway === 'WALLET_NGN'
                    ? 'border-emerald-500 bg-emerald-500/10 text-white'
                    : 'border-slate-800 bg-slate-950 text-slate-400 hover:text-white'
                }`}
              >
                <span className="font-bold">SwiftSend Escrow</span>
                <span className="text-[10px] text-emerald-400 mt-1">
                  Bal: {formatNgn(walletBalanceNgn)}
                </span>
              </button>

              <button
                type="button"
                onClick={() => setPaymentGateway('PAYSTACK')}
                className={`flex flex-col items-center justify-center rounded-xl border p-3 text-xs transition-colors ${
                  paymentGateway === 'PAYSTACK'
                    ? 'border-emerald-500 bg-emerald-500/10 text-white'
                    : 'border-slate-800 bg-slate-950 text-slate-400 hover:text-white'
                }`}
              >
                <span className="font-bold text-sky-400">Paystack</span>
                <span className="text-[10px] text-slate-400 mt-1">Debit Card / USSD</span>
              </button>

              <button
                type="button"
                onClick={() => setPaymentGateway('FLUTTERWAVE')}
                className={`flex flex-col items-center justify-center rounded-xl border p-3 text-xs transition-colors ${
                  paymentGateway === 'FLUTTERWAVE'
                    ? 'border-emerald-500 bg-emerald-500/10 text-white'
                    : 'border-slate-800 bg-slate-950 text-slate-400 hover:text-white'
                }`}
              >
                <span className="font-bold text-amber-400">Flutterwave</span>
                <span className="text-[10px] text-slate-400 mt-1">Bank Transfer / Barter</span>
              </button>
            </div>
          </div>

          {/* Form Actions */}
          <div className="flex items-center justify-end gap-3 pt-4 border-t border-slate-800">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-700 px-4 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800 transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="flex items-center gap-2 rounded-lg bg-emerald-500 px-5 py-2 text-xs font-semibold text-slate-950 hover:bg-emerald-400 transition-all disabled:opacity-50"
            >
              <Check className="h-4 w-4 stroke-[2.5]" />
              <span>{isSubmitting ? 'Securing Escrow...' : `Confirm & Dispatch (${formatNgn(pricing.totalFareNgn)})`}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
