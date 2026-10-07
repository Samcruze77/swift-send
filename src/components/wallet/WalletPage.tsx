import React, { useState } from "react";
import { WalletState } from "../../types/delivery";
import { formatNgn } from "../../services/pricingEngine";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "../ui/card";
import { Button } from "../ui/button";
import { Badge } from "../ui/badge";
import { Input } from "../ui/input";
import {
  Wallet,
  ArrowUpRight,
  ArrowDownLeft,
  Lock,
  CreditCard,
  Building2,
  CheckCircle2,
  Download,
  ShieldCheck,
  RefreshCw,
  Copy,
  ExternalLink,
} from "lucide-react";

interface WalletPageProps {
  wallet: WalletState | null;
  onTopup: (amountNgn: number, gateway: "PAYSTACK" | "FLUTTERWAVE") => Promise<void>;
}

export const WalletPage: React.FC<WalletPageProps> = ({ wallet, onTopup }) => {
  const [topupAmount, setTopupAmount] = useState<number>(25000);
  const [selectedGateway, setSelectedGateway] = useState<"PAYSTACK" | "FLUTTERWAVE">("PAYSTACK");
  const [isProcessing, setIsProcessing] = useState<boolean>(false);
  const [copiedAccount, setCopiedAccount] = useState<boolean>(false);
  const [txFilter, setTxFilter] = useState<string>("ALL");

  const balance = wallet?.balanceNgn || 124500;
  const lockedInEscrow = 8950;
  const lifetimeSpent = 485200;

  const handleCopyAccount = () => {
    navigator.clipboard.writeText("7829104812");
    setCopiedAccount(true);
    setTimeout(() => setCopiedAccount(false), 2500);
  };

  const handleTopupSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (topupAmount <= 0) return;
    setIsProcessing(true);
    try {
      await onTopup(topupAmount, selectedGateway);
    } finally {
      setIsProcessing(false);
    }
  };

  const transactions = wallet?.transactions || [];
  const filteredTxs = txFilter === "ALL"
    ? transactions
    : transactions.filter((tx) => tx.type === txFilter);

  return (
    <div className="space-y-6 animate-in fade-in-50 duration-300">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 border-b border-slate-800/80 pb-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-black text-white tracking-tight">
            Wallet & Escrow Settlement
          </h1>
          <p className="text-xs text-slate-400 mt-0.5">
            Automated Nigerian multi-rail payments, escrow protection & instant rider disbursements
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Badge variant="emerald" className="gap-1.5 font-mono text-[10px]">
            <ShieldCheck className="h-3.5 w-3.5" />
            <span>CBN & NDIC Regulated Escrow</span>
          </Badge>
        </div>
      </div>

      {/* Balance Cards (Stripe Style) */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        {/* Card 1: Available Liquid Balance */}
        <Card className="border-slate-800 bg-slate-900/60 p-5 space-y-2">
          <div className="flex items-center justify-between text-slate-400 text-xs font-medium">
            <span>Available Liquid Balance</span>
            <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-emerald-500/10 text-emerald-400">
              <Wallet className="h-4 w-4" />
            </div>
          </div>
          <div className="text-2xl font-black text-white font-mono tabular-nums">
            {formatNgn(balance)}
          </div>
          <p className="text-[11px] text-slate-400">
            Available immediately for new delivery bookings
          </p>
        </Card>

        {/* Card 2: Locked in Escrow */}
        <Card className="border-slate-800 bg-slate-900/60 p-5 space-y-2">
          <div className="flex items-center justify-between text-slate-400 text-xs font-medium">
            <span>Locked in Escrow</span>
            <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-amber-500/10 text-amber-400">
              <Lock className="h-4 w-4" />
            </div>
          </div>
          <div className="text-2xl font-black text-amber-400 font-mono tabular-nums">
            {formatNgn(lockedInEscrow)}
          </div>
          <p className="text-[11px] text-slate-400">
            Secured for 3 in-transit orders until OTP delivery
          </p>
        </Card>

        {/* Card 3: Total Disbursed */}
        <Card className="border-slate-800 bg-slate-900/60 p-5 space-y-2">
          <div className="flex items-center justify-between text-slate-400 text-xs font-medium">
            <span>Lifetime Dispatched</span>
            <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-purple-500/10 text-purple-400">
              <ArrowUpRight className="h-4 w-4" />
            </div>
          </div>
          <div className="text-2xl font-black text-slate-200 font-mono tabular-nums">
            {formatNgn(lifetimeSpent)}
          </div>
          <p className="text-[11px] text-slate-400">
            184 deliveries completed across Lagos state
          </p>
        </Card>
      </div>

      {/* Main Grid: Top-up & Virtual Account + Transactions */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left Column: Top-Up Controls (5 Cols) */}
        <div className="lg:col-span-5 space-y-4">
          {/* Card: Instant Online Top-up */}
          <Card className="border-slate-800 bg-slate-900/40">
            <CardHeader className="py-4">
              <CardTitle className="text-xs flex items-center gap-2">
                <CreditCard className="h-4 w-4 text-emerald-400" />
                <span>Instant Wallet Top-Up</span>
              </CardTitle>
              <CardDescription>
                Card, USSD, Apple Pay or Bank Transfer via Paystack & Flutterwave
              </CardDescription>
            </CardHeader>

            <CardContent className="space-y-4 pt-0">
              {/* Presets */}
              <div className="space-y-1.5">
                <label className="text-[11px] font-semibold text-slate-400">
                  Select Quick Amount
                </label>
                <div className="grid grid-cols-2 gap-2">
                  {[5000, 10000, 25000, 50000].map((amt) => (
                    <button
                      key={amt}
                      type="button"
                      onClick={() => setTopupAmount(amt)}
                      className={`py-2 px-3 rounded-lg border text-xs font-mono font-bold transition-all ${
                        topupAmount === amt
                          ? "border-emerald-500 bg-emerald-500/10 text-emerald-400"
                          : "border-slate-800 bg-slate-950 text-slate-300 hover:border-slate-700"
                      }`}
                    >
                      {formatNgn(amt)}
                    </button>
                  ))}
                </div>
              </div>

              {/* Custom Input */}
              <div className="space-y-1.5">
                <label className="text-[11px] font-semibold text-slate-400">
                  Or Enter Custom Amount (NGN)
                </label>
                <Input
                  type="number"
                  step="500"
                  min="1000"
                  value={topupAmount}
                  onChange={(e) => setTopupAmount(parseInt(e.target.value) || 0)}
                  className="font-mono text-sm"
                />
              </div>

              {/* Gateway Selector */}
              <div className="space-y-1.5">
                <label className="text-[11px] font-semibold text-slate-400">
                  Payment Processing Gateway
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setSelectedGateway("PAYSTACK")}
                    className={`p-2.5 rounded-lg border text-left transition-all ${
                      selectedGateway === "PAYSTACK"
                        ? "border-emerald-500 bg-emerald-500/10 text-white"
                        : "border-slate-800 bg-slate-950 text-slate-400 hover:border-slate-700"
                    }`}
                  >
                    <div className="font-bold text-xs">Paystack</div>
                    <div className="text-[10px] text-slate-400">Cards & Virtual NUBAN</div>
                  </button>

                  <button
                    type="button"
                    onClick={() => setSelectedGateway("FLUTTERWAVE")}
                    className={`p-2.5 rounded-lg border text-left transition-all ${
                      selectedGateway === "FLUTTERWAVE"
                        ? "border-emerald-500 bg-emerald-500/10 text-white"
                        : "border-slate-800 bg-slate-950 text-slate-400 hover:border-slate-700"
                    }`}
                  >
                    <div className="font-bold text-xs">Flutterwave</div>
                    <div className="text-[10px] text-slate-400">Barter & USSD Direct</div>
                  </button>
                </div>
              </div>

              <Button
                variant="emerald"
                size="lg"
                onClick={handleTopupSubmit}
                disabled={isProcessing || topupAmount <= 0}
                className="w-full font-bold gap-2 text-xs"
              >
                {isProcessing ? "Processing Webhook..." : `Fund Wallet with ${formatNgn(topupAmount)}`}
              </Button>
            </CardContent>
          </Card>

          {/* Card: Dedicated Virtual Bank Account */}
          <Card className="border-slate-800 bg-slate-900/40">
            <CardHeader className="py-4">
              <CardTitle className="text-xs flex items-center gap-2">
                <Building2 className="h-4 w-4 text-purple-400" />
                <span>Dedicated Virtual NUBAN</span>
              </CardTitle>
              <CardDescription>
                Transfer directly from any Nigerian bank (GTBank, Zenith, Kuda, OPay) for instant auto-crediting
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3 pt-0 text-xs">
              <div className="rounded-xl border border-slate-800 bg-slate-950 p-3.5 space-y-2">
                <div className="flex justify-between items-center text-slate-400 text-[11px]">
                  <span>Bank Name</span>
                  <span className="font-semibold text-white">Wema Bank / Providus</span>
                </div>
                <div className="flex justify-between items-center text-slate-400 text-[11px]">
                  <span>Account Name</span>
                  <span className="font-semibold text-white">SwiftSend · Aura Luxe Lagos</span>
                </div>
                <div className="flex justify-between items-center pt-2 border-t border-slate-800/80">
                  <div>
                    <span className="text-[10px] text-slate-500 block uppercase">Virtual Account No</span>
                    <span className="font-mono text-base font-bold text-emerald-400">
                      7829104812
                    </span>
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={handleCopyAccount}
                    className="gap-1 text-[11px]"
                  >
                    {copiedAccount ? (
                      <>
                        <CheckCircle2 className="h-3 w-3 text-emerald-400" />
                        <span>Copied!</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3 w-3" />
                        <span>Copy NUBAN</span>
                      </>
                    )}
                  </Button>
                </div>
              </div>
            </CardContent>
          </Card>
        </div>

        {/* Right Column: Transactions & Settlement Ledger (7 Cols) */}
        <div className="lg:col-span-7 space-y-4">
          <Card className="border-slate-800 bg-slate-900/40">
            <CardHeader className="py-4 flex flex-row items-center justify-between">
              <div>
                <CardTitle className="text-xs">Transaction & Escrow Ledger</CardTitle>
                <CardDescription>Real-time audit log of top-ups, escrow holds & payouts</CardDescription>
              </div>

              {/* Filter */}
              <div className="flex items-center gap-1 bg-slate-950 p-1 rounded-lg border border-slate-800 text-[11px]">
                {["ALL", "TOPUP", "DELIVERY_HOLD"].map((f) => (
                  <button
                    key={f}
                    onClick={() => setTxFilter(f)}
                    className={`px-2 py-0.5 rounded transition-colors ${
                      txFilter === f
                        ? "bg-slate-800 text-emerald-400 font-semibold"
                        : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    {f === "ALL" ? "All" : f === "TOPUP" ? "Top-ups" : "Holds"}
                  </button>
                ))}
              </div>
            </CardHeader>

            <CardContent className="p-0 divide-y divide-slate-800/50">
              {filteredTxs.length > 0 ? (
                filteredTxs.map((tx) => {
                  const isCredit = tx.amountNgn > 0;
                  return (
                    <div
                      key={tx.id}
                      className="p-4 flex items-center justify-between hover:bg-slate-850/40 transition-colors text-xs"
                    >
                      <div className="flex items-center gap-3">
                        <div
                          className={`flex h-8 w-8 items-center justify-center rounded-lg border ${
                            isCredit
                              ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-400"
                              : "bg-amber-500/10 border-amber-500/30 text-amber-400"
                          }`}
                        >
                          {isCredit ? (
                            <ArrowDownLeft className="h-4 w-4" />
                          ) : (
                            <Lock className="h-4 w-4" />
                          )}
                        </div>

                        <div className="space-y-0.5">
                          <div className="font-semibold text-white">{tx.narration}</div>
                          <div className="text-[11px] font-mono text-slate-400 flex items-center gap-2">
                            <span>Ref: {tx.reference}</span>
                            <span>·</span>
                            <span>{new Date(tx.createdAt).toLocaleDateString("en-NG")}</span>
                          </div>
                        </div>
                      </div>

                      <div className="text-right font-mono">
                        <div
                          className={`font-bold tabular-nums ${
                            isCredit ? "text-emerald-400" : "text-slate-200"
                          }`}
                        >
                          {isCredit ? "+" : ""}
                          {formatNgn(tx.amountNgn)}
                        </div>
                        <Badge
                          variant={tx.status === "SUCCESS" ? "emerald" : "amber"}
                          className="text-[10px]"
                        >
                          {tx.status}
                        </Badge>
                      </div>
                    </div>
                  );
                })
              ) : (
                <div className="p-8 text-center text-xs text-slate-500">
                  No transactions found matching this filter.
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
};
