import React from 'react';
import { UserRole } from '../../types/delivery';
import { formatNgn } from '../../services/pricingEngine';
import { ShieldCheck, Plus, Bike, Store, SlidersHorizontal, Code, User, Lock, Calculator } from 'lucide-react';

interface NavbarProps {
  currentRole: UserRole;
  onRoleChange: (role: UserRole) => void;
  activeTab: string;
  onTabChange: (tab: string) => void;
  walletBalanceNgn: number;
  activeOrdersCount: number;
  onOpenCreateModal: () => void;
  onOpenArchitectureModal: () => void;
  onOpenPricingModal?: () => void;
  onOpenAuthModal?: () => void;
  authUser?: { email: string; fullName: string; role: string } | null;
}

export const Navbar: React.FC<NavbarProps> = ({
  currentRole,
  onRoleChange,
  activeTab,
  onTabChange,
  walletBalanceNgn,
  activeOrdersCount,
  onOpenCreateModal,
  onOpenArchitectureModal,
  onOpenPricingModal,
  onOpenAuthModal,
  authUser,
}) => {
  return (
    <header className="sticky top-0 z-40 w-full border-b border-slate-800 bg-slate-950/90 backdrop-blur-md">
      {/* Zone 1, Zone 2, Zone 3 Top Bar Contract */}
      <div className="mx-auto flex h-16 max-w-7xl items-center justify-between px-4 sm:px-6 lg:px-8">
        {/* Zone 1: Single text wordmark */}
        <div className="flex items-center gap-6">
          <button
            onClick={() => onTabChange('orders')}
            className="flex items-center gap-2.5 text-left focus:outline-none"
          >
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 font-black text-lg">
              S
            </div>
            <div className="flex flex-col">
              <span className="text-lg font-bold tracking-tight text-white leading-none">
                SwiftSend
              </span>
              <span className="text-[11px] font-medium text-slate-400 mt-0.5">
                Lagos Dispatch SaaS
              </span>
            </div>
          </button>

          {/* Zone 2: Clean 4-6 text navigation links */}
          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-400">
            <button
              onClick={() => onTabChange('orders')}
              className={`transition-colors hover:text-white ${
                activeTab === 'orders' ? 'text-emerald-400 font-semibold' : ''
              }`}
            >
              Deliveries
              {activeOrdersCount > 0 && (
                <span className="ml-1.5 text-xs font-mono text-emerald-400 tabular-nums">
                  ({activeOrdersCount})
                </span>
              )}
            </button>
            <button
              onClick={() => onTabChange('tracking')}
              className={`transition-colors hover:text-white ${
                activeTab === 'tracking' ? 'text-emerald-400 font-semibold' : ''
              }`}
            >
              Live Fleet Map
            </button>
            <button
              onClick={() => onTabChange('wallet')}
              className={`transition-colors hover:text-white ${
                activeTab === 'wallet' ? 'text-emerald-400 font-semibold' : ''
              }`}
            >
              Wallet & Escrow
            </button>
            <button
              onClick={() => onTabChange('admin')}
              className={`transition-colors hover:text-white ${
                activeTab === 'admin' ? 'text-emerald-400 font-semibold' : ''
              }`}
            >
              Dispatch Ops
            </button>
            {onOpenPricingModal && (
              <button
                onClick={onOpenPricingModal}
                className="flex items-center gap-1.5 text-xs text-slate-400 hover:text-emerald-400 transition-colors"
                title="Lagos Dispatch Pricing Engine & Live Tariffs"
              >
                <Calculator className="h-3.5 w-3.5 text-emerald-400" />
                <span>Pricing Engine</span>
              </button>
            )}
            <button
              onClick={onOpenArchitectureModal}
              className="flex items-center gap-1.5 text-xs text-slate-400 hover:text-amber-300 transition-colors"
            >
              <Code className="h-3.5 w-3.5 text-amber-400" />
              <span>Architecture</span>
            </button>
          </nav>
        </div>

        {/* Zone 3: 1-2 primary actions + Role Selector */}
        <div className="flex items-center gap-3">
          {/* Role Switcher Pill Bar */}
          <div className="hidden sm:flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-900/80 p-1 text-xs font-medium">
            <button
              onClick={() => {
                onRoleChange('MERCHANT');
                onTabChange('orders');
              }}
              className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 transition-colors ${
                currentRole === 'MERCHANT'
                  ? 'bg-slate-800 text-emerald-400 shadow-sm'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Store className="h-3.5 w-3.5" />
              <span>Merchant</span>
            </button>
            <button
              onClick={() => {
                onRoleChange('RIDER');
                onTabChange('rider_portal');
              }}
              className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 transition-colors ${
                currentRole === 'RIDER'
                  ? 'bg-slate-800 text-emerald-400 shadow-sm'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Bike className="h-3.5 w-3.5" />
              <span>Rider App</span>
            </button>
            <button
              onClick={() => {
                onRoleChange('DISPATCH_ADMIN');
                onTabChange('admin');
              }}
              className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 transition-colors ${
                currentRole === 'DISPATCH_ADMIN'
                  ? 'bg-slate-800 text-emerald-400 shadow-sm'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              <span>Ops</span>
            </button>
          </div>

          {/* Auth & Security Console Button */}
          {onOpenAuthModal && (
            <button
              onClick={onOpenAuthModal}
              title="Authentication & Security Console (JWT, Scrypt, RBAC)"
              className="flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900/80 px-2.5 py-1.5 text-xs text-slate-300 hover:border-emerald-500/50 hover:text-white transition-colors"
            >
              <Lock className="h-3.5 w-3.5 text-emerald-400" />
              <span className="hidden lg:inline">{authUser?.fullName?.split(' ')[0] || 'Auth / JWT'}</span>
            </button>
          )}

          {/* Quick Wallet Balance */}
          <button
            onClick={() => onTabChange('wallet')}
            className="flex items-center gap-2 rounded-lg border border-slate-800 bg-slate-900/60 px-3 py-1.5 text-xs text-slate-300 hover:border-slate-700 transition-colors"
          >
            <span className="text-slate-400 hidden xs:inline">Balance:</span>
            <span className="font-mono font-semibold text-emerald-400 tabular-nums">
              {formatNgn(walletBalanceNgn)}
            </span>
          </button>

          {/* Primary Action Button */}
          <button
            onClick={onOpenCreateModal}
            className="flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3.5 py-2 text-xs font-semibold text-slate-950 transition-all hover:bg-emerald-400 active:scale-[0.98] shadow-sm whitespace-nowrap"
          >
            <Plus className="h-4 w-4 stroke-[2.5]" />
            <span className="hidden sm:inline">Book Delivery</span>
            <span className="sm:hidden">Book</span>
          </button>
        </div>
      </div>

      {/* Mobile Secondary Navigation Row */}
      <div className="flex md:hidden border-t border-slate-800/80 px-4 py-2 overflow-x-auto gap-4 text-xs font-medium text-slate-400">
        <button
          onClick={() => onTabChange('orders')}
          className={activeTab === 'orders' ? 'text-emerald-400 font-semibold' : ''}
        >
          Deliveries ({activeOrdersCount})
        </button>
        <button
          onClick={() => onTabChange('tracking')}
          className={activeTab === 'tracking' ? 'text-emerald-400 font-semibold' : ''}
        >
          Fleet Map
        </button>
        <button
          onClick={() => onTabChange('wallet')}
          className={activeTab === 'wallet' ? 'text-emerald-400 font-semibold' : ''}
        >
          Wallet
        </button>
        <button
          onClick={() => onTabChange('rider_portal')}
          className={activeTab === 'rider_portal' ? 'text-emerald-400 font-semibold' : ''}
        >
          Rider View
        </button>
        <button
          onClick={() => onTabChange('admin')}
          className={activeTab === 'admin' ? 'text-emerald-400 font-semibold' : ''}
        >
          Admin Ops
        </button>
      </div>
    </header>
  );
};
