import React, { useState } from 'react';
import { DeliveryRequestItem, RiderProfileItem } from '../../types/delivery';
import { formatNgn } from '../../services/pricingEngine';
import { Bike, MapPin, Phone, ShieldCheck, BatteryCharging, Power, CheckCircle, ArrowRight, AlertTriangle, KeyRound } from 'lucide-react';

interface RiderPortalViewProps {
  rider: RiderProfileItem;
  deliveries: DeliveryRequestItem[];
  onUpdateStatus: (deliveryId: string, nextStatus: string) => Promise<void>;
  onVerifyOtp: (deliveryId: string, otp: string) => Promise<boolean>;
}

export const RiderPortalView: React.FC<RiderPortalViewProps> = ({
  rider,
  deliveries,
  onUpdateStatus,
  onVerifyOtp,
}) => {
  const [isOnline, setIsOnline] = useState<boolean>(rider.status !== 'OFFLINE');
  const [otpInput, setOtpInput] = useState<string>('');
  const [otpError, setOtpError] = useState<string | null>(null);
  const [isProcessing, setIsProcessing] = useState<boolean>(false);

  // Active delivery assigned to this rider
  const activeDelivery = deliveries.find(
    (d) => (d.riderId === rider.id || d.status === 'IN_TRANSIT' || d.status === 'HEADING_TO_PICKUP') &&
           d.status !== 'DELIVERED' &&
           d.status !== 'CANCELLED'
  );

  const handleNextMilestone = async () => {
    if (!activeDelivery) return;
    setIsProcessing(true);
    try {
      if (activeDelivery.status === 'RIDER_ASSIGNED') {
        await onUpdateStatus(activeDelivery.id, 'HEADING_TO_PICKUP');
      } else if (activeDelivery.status === 'HEADING_TO_PICKUP') {
        await onUpdateStatus(activeDelivery.id, 'PACKAGE_PICKED_UP');
      } else if (activeDelivery.status === 'PACKAGE_PICKED_UP') {
        await onUpdateStatus(activeDelivery.id, 'IN_TRANSIT');
      } else if (activeDelivery.status === 'IN_TRANSIT') {
        await onUpdateStatus(activeDelivery.id, 'ARRIVED_AT_DESTINATION');
      }
    } finally {
      setIsProcessing(false);
    }
  };

  const handleConfirmOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeDelivery || otpInput.length < 4) return;
    setIsProcessing(true);
    setOtpError(null);
    try {
      const ok = await onVerifyOtp(activeDelivery.id, otpInput);
      if (ok) {
        setOtpInput('');
      } else {
        setOtpError('Invalid recipient code. Please verify with recipient.');
      }
    } catch {
      setOtpError('Verification failed');
    } finally {
      setIsProcessing(false);
    }
  };

  return (
    <div className="mx-auto max-w-md space-y-5 pb-12">
      {/* Mobile Rider Header Card */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/90 p-5 shadow-xl">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <img
              src={rider.avatarUrl}
              alt={rider.name}
              className="h-12 w-12 rounded-xl object-cover border border-slate-700"
              referrerPolicy="no-referrer"
            />
            <div>
              <h2 className="text-base font-bold text-white">{rider.name}</h2>
              <div className="flex items-center gap-1.5 text-xs text-slate-400">
                <span className="font-mono text-emerald-400 font-semibold">{rider.plateNumber}</span>
                <span aria-hidden="true">·</span>
                <span>★ {rider.rating}</span>
                <span aria-hidden="true">·</span>
                <span>{rider.totalTrips} Trips</span>
              </div>
            </div>
          </div>

          {/* Online Toggle */}
          <button
            onClick={() => setIsOnline(!isOnline)}
            className={`flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold transition-colors ${
              isOnline
                ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                : 'bg-slate-800 text-slate-400 border border-slate-700'
            }`}
          >
            <Power className="h-3.5 w-3.5" />
            <span>{isOnline ? 'Online' : 'Offline'}</span>
          </button>
        </div>

        {/* Rider Quick Metrics */}
        <div className="mt-4 grid grid-cols-3 gap-2 text-center border-t border-slate-800 pt-3">
          <div className="rounded-lg bg-slate-950 p-2">
            <span className="text-[10px] text-slate-400 block">Today's Payout</span>
            <span className="font-mono text-sm font-bold text-emerald-400 tabular-nums">
              {formatNgn(rider.walletBalanceNgn)}
            </span>
          </div>
          <div className="rounded-lg bg-slate-950 p-2">
            <span className="text-[10px] text-slate-400 block">Battery</span>
            <span className="font-mono text-sm font-bold text-slate-200 tabular-nums">
              {rider.batteryLevel}%
            </span>
          </div>
          <div className="rounded-lg bg-slate-950 p-2">
            <span className="text-[10px] text-slate-400 block">Acceptance</span>
            <span className="font-mono text-sm font-bold text-sky-400 tabular-nums">
              {rider.acceptanceRate}%
            </span>
          </div>
        </div>
      </div>

      {/* Active Trip Workflow */}
      {activeDelivery ? (
        <div className="rounded-2xl border border-emerald-500/30 bg-slate-900/90 p-5 shadow-2xl space-y-4">
          <div className="flex items-center justify-between border-b border-slate-800 pb-3">
            <div className="flex items-center gap-2">
              <span className="h-2.5 w-2.5 rounded-full bg-emerald-400 animate-ping" />
              <span className="text-xs font-bold text-emerald-400 uppercase tracking-wider">
                ACTIVE DISPATCH ASSIGNMENT
              </span>
            </div>
            <span className="font-mono text-xs font-bold text-white">
              {activeDelivery.trackingNumber}
            </span>
          </div>

          {/* Payout & Distance Banner */}
          <div className="flex items-center justify-between rounded-xl bg-slate-950 p-3">
            <div>
              <span className="text-[11px] text-slate-400 block">Courier Payout (85%)</span>
              <span className="font-mono text-lg font-bold text-emerald-400">
                {formatNgn(activeDelivery.pricing.riderPayoutNgn)}
              </span>
            </div>
            <div className="text-right">
              <span className="text-[11px] text-slate-400 block">Distance</span>
              <span className="font-mono text-sm font-semibold text-white">
                {activeDelivery.pricing.distanceKm} km
              </span>
            </div>
          </div>

          {/* Current Step Destination Details */}
          <div className="space-y-3 rounded-xl border border-slate-800 bg-slate-950/70 p-4 text-xs">
            {activeDelivery.status === 'HEADING_TO_PICKUP' || activeDelivery.status === 'RIDER_ASSIGNED' ? (
              <div>
                <span className="font-semibold text-emerald-400 block mb-1">
                  STEP 1: PICKUP PACKAGE
                </span>
                <p className="text-sm font-medium text-white">{activeDelivery.pickupAddress}</p>
                <p className="text-slate-400 text-xs mt-0.5">
                  Landmark: {activeDelivery.pickupLandmark} ({activeDelivery.pickupZone})
                </p>
                <div className="mt-2 flex items-center justify-between pt-2 border-t border-slate-800 text-slate-300">
                  <span>Contact: {activeDelivery.pickupSenderName}</span>
                  <a
                    href={`tel:${activeDelivery.pickupSenderPhone}`}
                    className="flex items-center gap-1 text-emerald-400 font-semibold"
                  >
                    <Phone className="h-3.5 w-3.5" />
                    <span>Call Sender</span>
                  </a>
                </div>
              </div>
            ) : (
              <div>
                <span className="font-semibold text-sky-400 block mb-1">
                  STEP 2: DELIVER TO RECIPIENT
                </span>
                <p className="text-sm font-medium text-white">{activeDelivery.dropoffAddress}</p>
                <p className="text-slate-400 text-xs mt-0.5">
                  Landmark: {activeDelivery.dropoffLandmark} ({activeDelivery.dropoffZone})
                </p>
                <div className="mt-2 flex items-center justify-between pt-2 border-t border-slate-800 text-slate-300">
                  <span>Recipient: {activeDelivery.dropoffReceiverName}</span>
                  <a
                    href={`tel:${activeDelivery.dropoffReceiverPhone}`}
                    className="flex items-center gap-1 text-sky-400 font-semibold"
                  >
                    <Phone className="h-3.5 w-3.5" />
                    <span>Call Recipient</span>
                  </a>
                </div>
              </div>
            )}
          </div>

          {/* Action Trigger Buttons for Rider Stages */}
          {activeDelivery.status !== 'ARRIVED_AT_DESTINATION' && activeDelivery.status !== 'DELIVERED' ? (
            <button
              onClick={handleNextMilestone}
              disabled={isProcessing}
              className="w-full flex items-center justify-center gap-2 rounded-xl bg-emerald-500 py-3 text-xs font-bold text-slate-950 hover:bg-emerald-400 transition-colors"
            >
              <CheckCircle className="h-4 w-4" />
              <span>
                {activeDelivery.status === 'RIDER_ASSIGNED' && 'Start Navigation to Pickup'}
                {activeDelivery.status === 'HEADING_TO_PICKUP' && 'Confirm Arrived at Pickup'}
                {activeDelivery.status === 'PACKAGE_PICKED_UP' && 'Start Navigation to Dropoff'}
                {activeDelivery.status === 'IN_TRANSIT' && 'Confirm Arrived at Dropoff'}
              </span>
            </button>
          ) : (
            /* Recipient OTP Verification Form */
            <form onSubmit={handleConfirmOtp} className="space-y-3 pt-2">
              <div className="rounded-xl border border-amber-500/20 bg-amber-500/10 p-3 text-xs text-amber-200">
                <span className="font-semibold block">Ask recipient for their 4-digit Delivery PIN:</span>
                <span className="text-[11px] text-amber-300">
                  (Recipient was provided PIN: <strong className="font-mono text-white">{activeDelivery.deliveryOtp}</strong>)
                </span>
              </div>

              <div className="flex gap-2">
                <input
                  type="text"
                  maxLength={4}
                  value={otpInput}
                  onChange={(e) => setOtpInput(e.target.value.replace(/\D/g, ''))}
                  placeholder="Enter PIN"
                  className="w-2/3 text-center tracking-widest font-mono text-xl font-bold rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-white focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={isProcessing || otpInput.length < 4}
                  className="w-1/3 flex items-center justify-center gap-1 rounded-xl bg-emerald-500 text-xs font-bold text-slate-950 hover:bg-emerald-400 transition-colors disabled:opacity-50"
                >
                  <KeyRound className="h-4 w-4" />
                  <span>Complete</span>
                </button>
              </div>

              {otpError && (
                <div className="text-xs text-rose-400 flex items-center gap-1">
                  <AlertTriangle className="h-3.5 w-3.5" />
                  <span>{otpError}</span>
                </div>
              )}
            </form>
          )}
        </div>
      ) : (
        /* Standby State */
        <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-8 text-center space-y-3">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-slate-800 text-emerald-400">
            <Bike className="h-7 w-7" />
          </div>
          <h3 className="text-sm font-semibold text-white">Standby in {rider.currentZone}</h3>
          <p className="text-xs text-slate-400 max-w-xs mx-auto">
            You are online. New dispatch requests in your Lagos perimeter will alert here with 30-second priority acceptance.
          </p>
        </div>
      )}
    </div>
  );
};
