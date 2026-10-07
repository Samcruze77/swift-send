import React, { useState } from 'react';
import { DeliveryRequestItem } from '../../types/delivery';
import { formatNgn } from '../../services/pricingEngine';
import { ShieldCheck, X, Check, KeyRound, AlertCircle } from 'lucide-react';

interface VerifyOtpModalProps {
  isOpen: boolean;
  delivery: DeliveryRequestItem | null;
  onClose: () => void;
  onVerify: (deliveryId: string, otp: string) => Promise<boolean>;
}

export const VerifyOtpModal: React.FC<VerifyOtpModalProps> = ({
  isOpen,
  delivery,
  onClose,
  onVerify,
}) => {
  const [otpInput, setOtpInput] = useState<string>('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isVerifying, setIsVerifying] = useState<boolean>(false);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  if (!isOpen || !delivery) return null;

  const handleVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!otpInput.trim() || otpInput.length < 4) {
      setErrorMsg('Please enter the 4-digit recipient verification code');
      return;
    }

    setIsVerifying(true);
    setErrorMsg(null);
    try {
      const ok = await onVerify(delivery.id, otpInput.trim());
      if (ok) {
        setSuccessMsg('Delivery confirmed! Escrow payout released to rider.');
        setTimeout(() => {
          onClose();
          setSuccessMsg(null);
          setOtpInput('');
        }, 1600);
      } else {
        setErrorMsg('Invalid 4-digit code. Please check recipient code.');
      }
    } catch {
      setErrorMsg('Verification failed. Please try again.');
    } finally {
      setIsVerifying(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm">
      <div className="relative w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900 shadow-2xl p-6">
        <div className="flex items-center justify-between border-b border-slate-800 pb-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-emerald-500/10 text-emerald-400">
              <KeyRound className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-base font-bold text-white">Complete Delivery & Verify OTP</h3>
              <p className="text-xs text-slate-400">{delivery.trackingNumber}</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleVerify} className="mt-4 space-y-4">
          {/* Order Summary */}
          <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3 space-y-1.5 text-xs">
            <div className="flex justify-between text-slate-400">
              <span>Dropoff Recipient:</span>
              <strong className="text-white">{delivery.dropoffReceiverName}</strong>
            </div>
            <div className="flex justify-between text-slate-400">
              <span>Dropoff Zone:</span>
              <span className="text-slate-200">{delivery.dropoffZone}</span>
            </div>
            <div className="flex justify-between text-slate-400 border-t border-slate-850 pt-1.5">
              <span>Escrow Payout to Rider:</span>
              <strong className="font-mono text-emerald-400">
                {formatNgn(delivery.pricing.riderPayoutNgn)}
              </strong>
            </div>
          </div>

          {/* Secure Hint Box */}
          <div className="rounded-xl border border-emerald-500/20 bg-emerald-500/5 p-3 text-xs text-emerald-300">
            <span className="font-semibold block mb-0.5">Proof of Delivery Security PIN:</span>
            <span>
              The recipient was sent the 4-digit code: <strong className="font-mono font-bold tracking-widest text-white ml-1 bg-slate-950 px-2 py-0.5 rounded border border-emerald-500/30">{delivery.deliveryOtp}</strong>
            </span>
          </div>

          {/* OTP Input Field */}
          <div>
            <label className="block text-xs font-semibold text-slate-300 mb-1.5">
              Enter 4-Digit Delivery Code
            </label>
            <input
              type="text"
              maxLength={4}
              autoFocus
              value={otpInput}
              onChange={(e) => setOtpInput(e.target.value.replace(/\D/g, ''))}
              placeholder="e.g. 7419"
              className="w-full text-center tracking-widest font-mono text-2xl font-bold rounded-xl border border-slate-700 bg-slate-950 px-4 py-3 text-white focus:border-emerald-500 focus:outline-none"
            />
          </div>

          {errorMsg && (
            <div className="flex items-center gap-2 text-xs text-rose-400 bg-rose-500/10 border border-rose-500/20 rounded-lg p-2.5">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {successMsg && (
            <div className="flex items-center gap-2 text-xs text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 rounded-lg p-2.5">
              <Check className="h-4 w-4 shrink-0" />
              <span>{successMsg}</span>
            </div>
          )}

          {/* Action Button */}
          <div className="pt-2 flex gap-3">
            <button
              type="button"
              onClick={onClose}
              className="w-1/2 rounded-lg border border-slate-700 py-2.5 text-xs font-medium text-slate-300 hover:bg-slate-800 transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isVerifying || otpInput.length < 4}
              className="w-1/2 flex items-center justify-center gap-1.5 rounded-lg bg-emerald-500 py-2.5 text-xs font-semibold text-slate-950 hover:bg-emerald-400 transition-colors disabled:opacity-50"
            >
              <ShieldCheck className="h-4 w-4" />
              <span>{isVerifying ? 'Verifying...' : 'Confirm Delivery'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
