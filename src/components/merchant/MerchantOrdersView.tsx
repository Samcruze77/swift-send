import React, { useState } from 'react';
import { DeliveryRequestItem } from '../../types/delivery';
import { formatNgn } from '../../services/pricingEngine';
import { Search, Navigation, KeyRound, ArrowRight, CheckCircle2, Clock, Truck, Plus } from 'lucide-react';

interface MerchantOrdersViewProps {
  deliveries: DeliveryRequestItem[];
  onSelectDeliveryForTracking: (deliveryId: string) => void;
  onOpenCreateModal: () => void;
  onOpenVerifyModal: (delivery: DeliveryRequestItem) => void;
}

export const MerchantOrdersView: React.FC<MerchantOrdersViewProps> = ({
  deliveries,
  onSelectDeliveryForTracking,
  onOpenCreateModal,
  onOpenVerifyModal,
}) => {
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');

  const filteredDeliveries = deliveries.filter((item) => {
    const matchesSearch =
      item.trackingNumber.toLowerCase().includes(searchQuery.toLowerCase()) ||
      item.dropoffReceiverName.toLowerCase().includes(searchQuery.toLowerCase()) ||
      item.dropoffZone.toLowerCase().includes(searchQuery.toLowerCase()) ||
      item.pickupZone.toLowerCase().includes(searchQuery.toLowerCase());

    if (!matchesSearch) return false;
    if (statusFilter === 'ALL') return true;
    if (statusFilter === 'ACTIVE') return item.status !== 'DELIVERED' && item.status !== 'CANCELLED';
    if (statusFilter === 'DELIVERED') return item.status === 'DELIVERED';
    return true;
  });

  const getStatusText = (status: string) => {
    switch (status) {
      case 'PENDING_ASSIGNMENT':
        return { text: 'Pending Assignment', color: 'text-amber-400' };
      case 'RIDER_ASSIGNED':
        return { text: 'Rider Assigned', color: 'text-sky-400' };
      case 'HEADING_TO_PICKUP':
        return { text: 'Heading to Pickup', color: 'text-indigo-400' };
      case 'PACKAGE_PICKED_UP':
        return { text: 'Package Collected', color: 'text-emerald-400' };
      case 'IN_TRANSIT':
        return { text: 'In Transit', color: 'text-emerald-400 font-semibold' };
      case 'DELIVERED':
        return { text: 'Delivered', color: 'text-slate-400' };
      default:
        return { text: status, color: 'text-slate-400' };
    }
  };

  return (
    <div className="space-y-6">
      {/* Action Header & Search Controls */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-4">
        {/* Search Input */}
        <div className="relative flex-1 max-w-md">
          <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-500" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search by tracking number, recipient, or zone..."
            className="w-full rounded-xl border border-slate-800 bg-slate-900/80 pl-10 pr-4 py-2 text-xs text-white placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
          />
        </div>

        {/* Filter Tabs & New Delivery Button */}
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-900 p-1 text-xs">
            <button
              onClick={() => setStatusFilter('ALL')}
              className={`rounded-md px-3 py-1 font-medium transition-colors ${
                statusFilter === 'ALL'
                  ? 'bg-slate-800 text-white shadow-sm'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              All ({deliveries.length})
            </button>
            <button
              onClick={() => setStatusFilter('ACTIVE')}
              className={`rounded-md px-3 py-1 font-medium transition-colors ${
                statusFilter === 'ACTIVE'
                  ? 'bg-slate-800 text-emerald-400 shadow-sm'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              Active ({deliveries.filter((d) => d.status !== 'DELIVERED').length})
            </button>
            <button
              onClick={() => setStatusFilter('DELIVERED')}
              className={`rounded-md px-3 py-1 font-medium transition-colors ${
                statusFilter === 'DELIVERED'
                  ? 'bg-slate-800 text-white shadow-sm'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              Completed ({deliveries.filter((d) => d.status === 'DELIVERED').length})
            </button>
          </div>

          <button
            onClick={onOpenCreateModal}
            className="flex items-center gap-1.5 rounded-lg bg-emerald-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-emerald-400 transition-colors whitespace-nowrap"
          >
            <Plus className="h-4 w-4 stroke-[2.5]" />
            <span>Create Dispatch</span>
          </button>
        </div>
      </div>

      {/* Deliveries Data Table */}
      <div className="rounded-xl border border-slate-800 bg-slate-900/60 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-800 bg-slate-950/80 text-slate-400 uppercase tracking-wider text-[11px]">
              <tr>
                <th className="py-3 px-4 font-semibold">Tracking & Order</th>
                <th className="py-3 px-4 font-semibold">Route (Lagos Axis)</th>
                <th className="py-3 px-4 font-semibold">Courier Assigned</th>
                <th className="py-3 px-4 font-semibold">Status & Milestones</th>
                <th className="py-3 px-4 font-semibold text-right">Fare (₦ NGN)</th>
                <th className="py-3 px-4 font-semibold text-center">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/80">
              {filteredDeliveries.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-12 text-center text-slate-500">
                    No delivery requests matching current criteria.
                  </td>
                </tr>
              ) : (
                filteredDeliveries.map((delivery) => {
                  const statusInfo = getStatusText(delivery.status);
                  return (
                    <tr
                      key={delivery.id}
                      className="hover:bg-slate-800/40 transition-colors group"
                    >
                      {/* Tracking Number and Category */}
                      <td className="py-3.5 px-4">
                        <div className="font-mono font-semibold text-white tracking-tight">
                          {delivery.trackingNumber}
                        </div>
                        <div className="flex items-center gap-1.5 text-[11px] text-slate-400 mt-0.5">
                          <span>{delivery.category.replace(/_/g, ' ')}</span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono">{delivery.weightKg} kg</span>
                          {delivery.isExpress && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="text-amber-400 font-semibold">Express</span>
                            </>
                          )}
                        </div>
                      </td>

                      {/* Route Axis */}
                      <td className="py-3.5 px-4">
                        <div className="flex items-center gap-1.5 text-slate-200">
                          <span className="truncate max-w-[120px] font-medium">{delivery.pickupZone}</span>
                          <ArrowRight className="h-3 w-3 text-slate-500 shrink-0" />
                          <span className="truncate max-w-[120px] font-medium">{delivery.dropoffZone}</span>
                        </div>
                        <div className="text-[11px] text-slate-400 mt-0.5 truncate max-w-[260px]">
                          To: {delivery.dropoffReceiverName} ({delivery.dropoffReceiverPhone})
                        </div>
                      </td>

                      {/* Courier */}
                      <td className="py-3.5 px-4">
                        {delivery.riderName ? (
                          <div>
                            <div className="font-medium text-white">{delivery.riderName}</div>
                            <div className="flex items-center gap-1.5 text-[11px] text-slate-400 mt-0.5">
                              <span className="font-mono text-emerald-400">{delivery.riderPlate}</span>
                              <span aria-hidden="true">·</span>
                              <span>★ {delivery.riderRating}</span>
                            </div>
                          </div>
                        ) : (
                          <span className="text-slate-400 italic">Matching nearby rider...</span>
                        )}
                      </td>

                      {/* Unboxed Status & OTP */}
                      <td className="py-3.5 px-4">
                        <div className="flex items-center gap-2">
                          <span className={`inline-block h-2 w-2 rounded-full ${
                            delivery.status === 'DELIVERED'
                              ? 'bg-slate-500'
                              : delivery.status === 'IN_TRANSIT'
                              ? 'bg-emerald-400 animate-pulse'
                              : 'bg-amber-400'
                          }`} />
                          <span className={statusInfo.color}>{statusInfo.text}</span>
                        </div>
                        <div className="flex items-center gap-1.5 text-[11px] text-slate-400 mt-0.5">
                          <span>Security PIN:</span>
                          <span className="font-mono font-bold text-emerald-400 tracking-wider">
                            {delivery.deliveryOtp}
                          </span>
                        </div>
                      </td>

                      {/* Fare */}
                      <td className="py-3.5 px-4 text-right font-mono tabular-nums">
                        <div className="font-bold text-white">
                          {formatNgn(delivery.pricing.totalFareNgn)}
                        </div>
                        <div className="text-[11px] text-slate-400">
                          {delivery.paymentStatus === 'HELD_IN_ESCROW' ? 'Escrow Held' : 'Released'}
                        </div>
                      </td>

                      {/* Actions */}
                      <td className="py-3.5 px-4 text-center">
                        <div className="flex items-center justify-center gap-2">
                          <button
                            onClick={() => onSelectDeliveryForTracking(delivery.id)}
                            title="Open Real-time GPS Track"
                            className="flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800 px-2.5 py-1 text-slate-300 hover:border-emerald-500 hover:text-white transition-colors"
                          >
                            <Navigation className="h-3 w-3 text-emerald-400" />
                            <span>Track</span>
                          </button>

                          {delivery.status !== 'DELIVERED' && (
                            <button
                              onClick={() => onOpenVerifyModal(delivery)}
                              title="Verify Recipient PIN OTP"
                              className="flex items-center gap-1 rounded-md bg-emerald-500/10 border border-emerald-500/30 px-2 py-1 text-emerald-400 hover:bg-emerald-500 hover:text-slate-950 transition-colors"
                            >
                              <KeyRound className="h-3 w-3" />
                              <span>OTP</span>
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
