import React, { useState } from 'react';
import { WalletState } from '../../types/delivery';
import { formatNgn } from '../../services/pricingEngine';
import { CreditCard, ArrowUpRight, ArrowDownLeft, ShieldCheck, Lock, CheckCircle2, Building, RefreshCw, X } from 'lucide-react';

interface WalletPaymentViewProps {
  wallet: WalletState;
  onTopup: (amountNgn: number, gateway: 'PAYSTACK' | 'FLUTTERWAVE') => Promise<void>;
}

export const WalletPaymentView: React.FC<WalletPaymentViewProps> = ({ wallet, onTopup }) => {
  const [showTopupModal, setShowTopupModal] = useState<boolean>(false);
  const [topupAmount, setTopupAmount] = useState<number>(50000);
  const [selectedGateway, setSelectedGateway] = useState<'PAYSTACK' | 'FLUTTERWAVE'>('PAYSTACK');
  const [isProcessing, setIsProcessing] = useState<boolean>(false);
  const [topupSuccess, setTopupSuccess] = useState<boolean>(false);

  const handleTopupSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (topupAmount <= 0) return;
    setIsProcessing(true);
    try {
      await onTopup(topupAmount, selectedGateway);
      setTopupSuccess(true);
      setTimeout(() => {
        setTopupSuccess(false);
        setShowTopupModal(false);
      }, 1500);
    } finally {
      setIsProcessing(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Wallet Summary Balances */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {/* Available Balance */}
        <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-5 flex flex-col justify-between">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-400 uppercase tracking-wider">
              Available Merchant Balance
            </span>
            <div className="h-8 w-8 rounded-lg bg-emerald-500/10 flex items-center justify-center text-emerald-400">
              <CreditCard className="h-4 w-4" />
            </div>
          </div>
          <div className="mt-3">
            <div className="font-mono text-3xl font-extrabold text-white tabular-nums">
              {formatNgn(wallet.balanceNgn)}
            </div>
            <div className="text-xs text-slate-400 mt-1">
              Spendable on Lagos dispatch deliveries
            </div>
          </div>
          <button
            onClick={() => setShowTopupModal(true)}
            className="mt-4 flex items-center justify-center gap-1.5 rounded-lg bg-emerald-500 py-2 text-xs font-semibold text-slate-950 hover:bg-emerald-400 transition-colors"
          >
            <ArrowUpRight className="h-4 w-4 stroke-[2.5]" />
            <span>Fund Wallet (Paystack / Flutterwave)</span>
          </button>
        </div>

        {/* Escrow Locked */}
        <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-5 flex flex-col justify-between">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-400 uppercase tracking-wider">
              Held In Escrow
            </span>
            <div className="h-8 w-8 rounded-lg bg-amber-500/10 flex items-center justify-center text-amber-400">
              <Lock className="h-4 w-4" />
            </div>
          </div>
          <div className="mt-3">
            <div className="font-mono text-3xl font-extrabold text-amber-400 tabular-nums">
              {formatNgn(wallet.escrowLockedNgn)}
            </div>
            <div className="text-xs text-slate-400 mt-1">
              Secured in smart escrow for ongoing deliveries
            </div>
          </div>
          <div className="mt-4 rounded-lg bg-slate-950 p-2 text-[11px] text-slate-400 flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-emerald-400 shrink-0" />
            <span>Released to rider only upon 4-digit PIN OTP verification</span>
          </div>
        </div>

        {/* Fee & Commission Architecture */}
        <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-5 flex flex-col justify-between">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-400 uppercase tracking-wider">
              Settlement Architecture
            </span>
            <div className="h-8 w-8 rounded-lg bg-sky-500/10 flex items-center justify-center text-sky-400">
              <Building className="h-4 w-4" />
            </div>
          </div>
          <div className="mt-3 space-y-2 text-xs">
            <div className="flex justify-between text-slate-400">
              <span>Rider Take-Home:</span>
              <strong className="font-mono text-white">85.0% of fare</strong>
            </div>
            <div className="flex justify-between text-slate-400">
              <span>Platform Take Rate:</span>
              <strong className="font-mono text-emerald-400">15.0% commission</strong>
            </div>
            <div className="flex justify-between text-slate-400">
              <span>Settlement Cycle:</span>
              <span className="text-slate-300">Instant T+0 on PIN dropoff</span>
            </div>
          </div>
          <div className="mt-4 text-[11px] text-slate-400">
            Automated Paystack & Flutterwave sub-account transfers
          </div>
        </div>
      </div>

      {/* Transaction History Ledger */}
      <div className="rounded-xl border border-slate-800 bg-slate-900/60 overflow-hidden">
        <div className="flex items-center justify-between border-b border-slate-800 p-4 bg-slate-950/80">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
            Escrow & Payment Audit Ledger
          </h3>
          <span className="text-xs text-slate-400 font-mono">
            {wallet.transactions.length} Transactions
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-800 bg-slate-950 text-slate-400 uppercase tracking-wider text-[11px]">
              <tr>
                <th className="py-3 px-4 font-semibold">Reference</th>
                <th className="py-3 px-4 font-semibold">Type & Gateway</th>
                <th className="py-3 px-4 font-semibold">Narration</th>
                <th className="py-3 px-4 font-semibold">Date & Time</th>
                <th className="py-3 px-4 font-semibold text-right">Amount (₦ NGN)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/80">
              {wallet.transactions.map((tx) => {
                const isCredit = tx.amountNgn > 0;
                return (
                  <tr key={tx.id} className="hover:bg-slate-800/30 transition-colors">
                    <td className="py-3 px-4 font-mono font-medium text-white">
                      {tx.reference}
                    </td>
                    <td className="py-3 px-4">
                      <div className="flex items-center gap-1.5">
                        <span className={`inline-block h-2 w-2 rounded-full ${
                          tx.type === 'TOPUP' ? 'bg-emerald-400' : 'bg-amber-400'
                        }`} />
                        <span className="font-semibold text-slate-200">{tx.type.replace(/_/g, ' ')}</span>
                      </div>
                      <div className="text-[11px] text-slate-400 mt-0.5">
                        Via {tx.gateway}
                      </div>
                    </td>
                    <td className="py-3 px-4 text-slate-300 max-w-xs truncate">
                      {tx.narration}
                    </td>
                    <td className="py-3 px-4 text-slate-400 font-mono text-[11px]">
                      {new Date(tx.createdAt).toLocaleDateString('en-GB', {
                        day: '2-digit',
                        month: 'short',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums">
                      <span className={`font-bold ${isCredit ? 'text-emerald-400' : 'text-slate-200'}`}>
                        {isCredit ? '+' : ''}
                        {formatNgn(tx.amountNgn)}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Top-up Payment Modal */}
      {showTopupModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm">
          <div className="relative w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900 p-6 shadow-2xl space-y-5">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div>
                <h3 className="text-base font-bold text-white">Fund SwiftSend Wallet</h3>
                <p className="text-xs text-slate-400">Instant deposit for business dispatch bookings</p>
              </div>
              <button
                onClick={() => setShowTopupModal(false)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleTopupSubmit} className="space-y-4">
              {/* Preset Amounts */}
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-2">
                  Select Amount (₦ NGN)
                </label>
                <div className="grid grid-cols-3 gap-2">
                  {[20000, 50000, 100000].map((amt) => (
                    <button
                      key={amt}
                      type="button"
                      onClick={() => setTopupAmount(amt)}
                      className={`rounded-lg border py-2 text-xs font-mono font-bold transition-colors ${
                        topupAmount === amt
                          ? 'border-emerald-500 bg-emerald-500/10 text-emerald-400'
                          : 'border-slate-800 bg-slate-950 text-slate-300 hover:border-slate-700'
                      }`}
                    >
                      {formatNgn(amt)}
                    </button>
                  ))}
                </div>
              </div>

              {/* Custom Amount */}
              <div>
                <label className="block text-xs font-medium text-slate-400 mb-1">
                  Or enter custom amount
                </label>
                <input
                  type="number"
                  min="1000"
                  step="1000"
                  value={topupAmount}
                  onChange={(e) => setTopupAmount(Number(e.target.value))}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm font-mono text-white focus:border-emerald-500 focus:outline-none"
                />
              </div>

              {/* Gateway Choice */}
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-2">
                  Payment Gateway
                </label>
                <div className="grid grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={() => setSelectedGateway('PAYSTACK')}
                    className={`rounded-xl border p-3 text-left transition-colors ${
                      selectedGateway === 'PAYSTACK'
                        ? 'border-emerald-500 bg-emerald-500/10'
                        : 'border-slate-800 bg-slate-950 hover:border-slate-700'
                    }`}
                  >
                    <span className="font-bold text-sky-400 block text-xs">Paystack</span>
                    <span className="text-[11px] text-slate-400">Debit Card / USSD</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setSelectedGateway('FLUTTERWAVE')}
                    className={`rounded-xl border p-3 text-left transition-colors ${
                      selectedGateway === 'FLUTTERWAVE'
                        ? 'border-emerald-500 bg-emerald-500/10'
                        : 'border-slate-800 bg-slate-950 hover:border-slate-700'
                    }`}
                  >
                    <span className="font-bold text-amber-400 block text-xs">Flutterwave</span>
                    <span className="text-[11px] text-slate-400">Bank Transfer / Barter</span>
                  </button>
                </div>
              </div>

              {topupSuccess && (
                <div className="flex items-center gap-2 rounded-lg bg-emerald-500/10 border border-emerald-500/30 p-2.5 text-xs text-emerald-400">
                  <CheckCircle2 className="h-4 w-4 shrink-0" />
                  <span>Deposit confirmed! Wallet balance updated.</span>
                </div>
              )}

              <button
                type="submit"
                disabled={isProcessing}
                className="w-full flex items-center justify-center gap-2 rounded-xl bg-emerald-500 py-3 text-xs font-semibold text-slate-950 hover:bg-emerald-400 transition-colors disabled:opacity-50"
              >
                {isProcessing ? (
                  <>
                    <RefreshCw className="h-4 w-4 animate-spin" />
                    <span>Processing {selectedGateway} Checkout...</span>
                  </>
                ) : (
                  <span>Pay {formatNgn(topupAmount)} with {selectedGateway}</span>
                )}
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
