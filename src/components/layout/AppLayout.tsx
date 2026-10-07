import React, { useState } from "react";
import { formatNgn } from "../../services/pricingEngine";
import {
  LayoutDashboard,
  Plus,
  MapPin,
  Wallet,
  BarChart3,
  Bike,
  Sliders,
  Compass,
  Code,
  Shield,
  Search,
  Menu,
  X,
  ChevronRight,
  LogOut,
  Bell,
  Sparkles,
  Server,
} from "lucide-react";
import { motion, AnimatePresence } from "motion/react";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";

export interface NavItem { id: string; label: string; icon: React.ComponentType<{ className?: string }>; badge?: string; count?: number }

interface AppLayoutProps {
  /** Role-aware navigation supplied by the app; defaults to the original business navigation. */
  navItems?: NavItem[];
  /** Show the prototype "Developer & Engine Tools" block (administrators / development builds only). */
  showDevTools?: boolean;
  /** Wallet chip and "Book Delivery" button in the top bar (hidden for roles that cannot use them). */
  showWalletChip?: boolean;
  showBookButton?: boolean;
  currentTab: string;
  onTabChange: (tab: string) => void;
  walletBalanceNgn: number;
  activeOrdersCount: number;
  authUser: any;
  onOpenPricing: () => void;
  onOpenArchitecture: () => void;
  onOpenAuth: () => void;
  onOpenCommandPalette: () => void;
  onOpenDeployment?: () => void;
  children: React.ReactNode;
}

export const AppLayout: React.FC<AppLayoutProps> = ({
  navItems: navOverride,
  showDevTools = true,
  showWalletChip = true,
  showBookButton = true,
  currentTab,
  onTabChange,
  walletBalanceNgn,
  activeOrdersCount,
  authUser,
  onOpenPricing,
  onOpenArchitecture,
  onOpenAuth,
  onOpenCommandPalette,
  onOpenDeployment,
  children,
}) => {
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);

  const defaultNav: NavItem[] = [
    { id: "dashboard", label: "Dashboard", icon: LayoutDashboard },
    { id: "create_delivery", label: "Create Delivery", icon: Plus, badge: "New" },
    { id: "tracking", label: "Live Tracking", icon: MapPin, count: activeOrdersCount },
    { id: "wallet", label: "Wallet & Escrow", icon: Wallet },
    { id: "analytics", label: "Analytics", icon: BarChart3 },
    { id: "riders", label: "Fleet & Couriers", icon: Bike },
    { id: "settings", label: "Settings", icon: Sliders },
  ];
  const navItems = navOverride ?? defaultNav;

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col md:flex-row antialiased selection:bg-emerald-500/20 selection:text-emerald-400">
      {/* Desktop Sidebar (Linear & Stripe Inspired) */}
      <aside className="hidden md:flex flex-col w-64 border-r border-slate-800/80 bg-slate-950 shrink-0 sticky top-0 h-screen select-none">
        {/* Brand Header */}
        <div className="p-5 border-b border-slate-800/80 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 font-black text-lg">
              S
            </div>
            <div>
              <div className="text-base font-extrabold tracking-tight text-white leading-none">
                SwiftSend
              </div>
              <div className="text-[10px] font-mono text-slate-400 mt-1">
                Lagos Dispatch SaaS
              </div>
            </div>
          </div>
          <Badge variant="emerald" className="font-mono text-[9px] uppercase px-1.5 py-0.5">
            WAT
          </Badge>
        </div>

        {/* Command Bar Button (Linear Style ⌘K) */}
        <div className="px-4 pt-4">
          <button
            onClick={onOpenCommandPalette}
            className="w-full flex items-center justify-between rounded-lg border border-slate-800/90 bg-slate-900/60 px-3 py-2 text-xs text-slate-400 hover:border-slate-700 hover:text-slate-200 transition-all shadow-inner"
          >
            <div className="flex items-center gap-2">
              <Search className="h-3.5 w-3.5 text-slate-500" />
              <span>Search or jump to...</span>
            </div>
            <kbd className="font-mono text-[10px] text-slate-500 bg-slate-950 px-1.5 py-0.5 rounded border border-slate-800">
              ⌘K
            </kbd>
          </button>
        </div>

        {/* Main Navigation Links */}
        <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto">
          <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500 px-3 mb-2 font-mono">
            Platform Pages
          </div>
          {navItems.map((item) => {
            const isActive = currentTab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => onTabChange(item.id)}
                className={`w-full flex items-center justify-between px-3 py-2 rounded-lg text-xs font-semibold transition-all ${
                  isActive
                    ? "bg-slate-800/90 text-emerald-400 shadow-sm border border-slate-750"
                    : "text-slate-400 hover:text-slate-200 hover:bg-slate-900/50"
                }`}
              >
                <div className="flex items-center gap-2.5">
                  <item.icon className={`h-4 w-4 ${isActive ? "text-emerald-400" : "text-slate-400"}`} />
                  <span>{item.label}</span>
                </div>
                {item.badge && (
                  <Badge variant="emerald" className="text-[9px] py-0 px-1.5">
                    {item.badge}
                  </Badge>
                )}
                {typeof item.count === "number" && item.count > 0 && (
                  <span className="font-mono text-[10px] bg-slate-900 px-2 py-0.5 rounded-full text-slate-300 border border-slate-800">
                    {item.count}
                  </span>
                )}
              </button>
            );
          })}

          {showDevTools && (
            <>
          <div className="pt-4 text-[10px] font-bold uppercase tracking-wider text-slate-500 px-3 mb-2 font-mono">
            Developer & Engine Tools
          </div>

          <button
            onClick={onOpenPricing}
            className="w-full flex items-center justify-between px-3 py-2 rounded-lg text-xs font-semibold text-slate-400 hover:text-slate-200 hover:bg-slate-900/50 transition-colors"
          >
            <div className="flex items-center gap-2.5">
              <Compass className="h-4 w-4 text-emerald-400" />
              <span>Pricing Simulator</span>
            </div>
            <span className="text-[10px] font-mono text-emerald-400">Maps API</span>
          </button>

          <button
            onClick={onOpenAuth}
            className="w-full flex items-center justify-between px-3 py-2 rounded-lg text-xs font-semibold text-slate-400 hover:text-slate-200 hover:bg-slate-900/50 transition-colors"
          >
            <div className="flex items-center gap-2.5">
              <Shield className="h-4 w-4 text-sky-400" />
              <span>Security & JWT Console</span>
            </div>
            <span className="text-[10px] font-mono text-sky-400">RBAC</span>
          </button>

          <button
            onClick={onOpenArchitecture}
            className="w-full flex items-center justify-between px-3 py-2 rounded-lg text-xs font-semibold text-slate-400 hover:text-slate-200 hover:bg-slate-900/50 transition-colors"
          >
            <div className="flex items-center gap-2.5">
              <Code className="h-4 w-4 text-purple-400" />
              <span>System Blueprint</span>
            </div>
            <span className="text-[10px] font-mono text-purple-400">Prisma</span>
          </button>

          {onOpenDeployment && (
            <button
              onClick={onOpenDeployment}
              className="w-full flex items-center justify-between px-3 py-2 rounded-lg text-xs font-semibold text-slate-400 hover:text-slate-200 hover:bg-slate-900/50 transition-colors"
            >
              <div className="flex items-center gap-2.5">
                <Server className="h-4 w-4 text-emerald-400" />
                <span>Production & DevOps</span>
              </div>
              <span className="text-[10px] font-mono text-emerald-400">CI/CD</span>
            </button>
          )}
            </>
          )}
        </nav>

        {/* User Account / Role Card (Bottom) */}
        <div className="p-3 border-t border-slate-800/80 bg-slate-950/60">
          <button
            onClick={onOpenAuth}
            className="w-full flex items-center justify-between p-2 rounded-lg hover:bg-slate-900 transition-colors text-left"
          >
            <div className="flex items-center gap-2.5">
              <div className="h-8 w-8 rounded-full bg-slate-800 border border-slate-700 flex items-center justify-center font-bold text-xs text-white">
                {authUser?.fullName?.charAt(0) || "M"}
              </div>
              <div className="overflow-hidden">
                <div className="text-xs font-bold text-white truncate">
                  {authUser?.fullName || "Merchant Account"}
                </div>
                <div className="text-[10px] font-mono text-emerald-400 truncate">
                  {authUser?.role || "BUSINESS_OWNER"}
                </div>
              </div>
            </div>
            <ChevronRight className="h-4 w-4 text-slate-500" />
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Navbar */}
        <header className="sticky top-0 z-30 flex h-14 items-center justify-between border-b border-slate-800/80 bg-slate-950/90 px-4 sm:px-6 backdrop-blur-md">
          {/* Mobile hamburger */}
          <div className="flex items-center gap-3 md:hidden">
            <button
              onClick={() => setIsMobileMenuOpen(!isMobileMenuOpen)}
              className="p-1.5 rounded-lg border border-slate-800 text-slate-300 hover:text-white"
            >
              {isMobileMenuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
            </button>
            <span className="font-extrabold text-sm text-white">SwiftSend</span>
          </div>

          {/* Quick Breadcrumbs */}
          <div className="hidden md:flex items-center gap-2 text-xs font-medium text-slate-400">
            <span>SwiftSend</span>
            <span>/</span>
            <span className="text-white capitalize font-semibold">
              {currentTab.replace(/_/g, " ")}
            </span>
          </div>

          {/* Top Actions: Wallet Chip + Quick Book */}
          <div className="flex items-center gap-3">
            {/* Wallet Balance Pill */}
            {showWalletChip && <button
              onClick={() => onTabChange("wallet")}
              className="flex items-center gap-2 rounded-lg border border-slate-800 bg-slate-900/60 px-3 py-1.5 text-xs text-slate-300 hover:border-slate-700 transition-colors"
            >
              <span className="text-slate-400 hidden sm:inline">Balance:</span>
              <span className="font-mono font-bold text-emerald-400 tabular-nums">
                {formatNgn(walletBalanceNgn)}
              </span>
            </button>}

            {/* Book Delivery CTA Button */}
            {showBookButton && <Button
              variant="emerald"
              size="sm"
              onClick={() => onTabChange("create_delivery")}
              className="gap-1.5 shadow-sm"
            >
              <Plus className="h-3.5 w-3.5 stroke-[2.5]" />
              <span className="hidden sm:inline">Book Delivery</span>
              <span className="sm:hidden">Book</span>
            </Button>}
          </div>
        </header>

        {/* Mobile Navigation Drawer */}
        <AnimatePresence>
          {isMobileMenuOpen && (
            <motion.div
              initial={{ opacity: 0, y: -10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -10 }}
              className="md:hidden border-b border-slate-800 bg-slate-950 p-4 space-y-2 z-20"
            >
              {navItems.map((item) => (
                <button
                  key={item.id}
                  onClick={() => {
                    onTabChange(item.id);
                    setIsMobileMenuOpen(false);
                  }}
                  className={`w-full flex items-center justify-between p-2.5 rounded-lg text-xs font-semibold ${
                    currentTab === item.id
                      ? "bg-slate-800 text-emerald-400"
                      : "text-slate-300 hover:bg-slate-900"
                  }`}
                >
                  <div className="flex items-center gap-2.5">
                    <item.icon className="h-4 w-4" />
                    <span>{item.label}</span>
                  </div>
                </button>
              ))}
              <div className="pt-2 border-t border-slate-800 flex gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  className="w-full text-xs"
                  onClick={() => {
                    onOpenPricing();
                    setIsMobileMenuOpen(false);
                  }}
                >
                  Pricing Simulator
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  className="w-full text-xs"
                  onClick={() => {
                    onOpenAuth();
                    setIsMobileMenuOpen(false);
                  }}
                >
                  Auth Console
                </Button>
                {onOpenDeployment && (
                  <Button
                    variant="outline"
                    size="sm"
                    className="w-full text-xs text-emerald-400 border-emerald-500/30"
                    onClick={() => {
                      onOpenDeployment();
                      setIsMobileMenuOpen(false);
                    }}
                  >
                    DevOps
                  </Button>
                )}
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Page Body with Motion Transitions */}
        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-7xl w-full mx-auto">
          <AnimatePresence mode="wait">
            <motion.div
              key={currentTab}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              transition={{ duration: 0.18, ease: "easeOut" }}
            >
              {children}
            </motion.div>
          </AnimatePresence>
        </main>

        {/* Quiet Minimal Footer */}
        <footer className="mt-auto border-t border-slate-800/80 bg-slate-950 py-4 px-6 text-center text-xs text-slate-500">
          <div className="max-w-7xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-2">
            <span>&copy; 2026 SwiftSend Technologies Ltd. Lagos, Nigeria.</span>
            <div className="flex items-center gap-3 text-slate-400 font-mono text-[11px]">
              <span>Google Maps Matrix</span>
              <span>·</span>
              <span>Paystack Verified</span>
              <span>·</span>
              <button
                onClick={onOpenArchitecture}
                className="text-emerald-400 hover:underline"
              >
                Prisma Blueprint
              </button>
            </div>
          </div>
        </footer>
      </div>
    </div>
  );
};
