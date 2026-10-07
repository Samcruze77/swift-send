import React, { useState, useEffect } from "react";
import {
  Search,
  Plus,
  Bike,
  Wallet,
  BarChart3,
  Sliders,
  MapPin,
  Shield,
  Calculator,
  X,
  ArrowRight,
  Server,
} from "lucide-react";

interface CommandPaletteProps {
  isOpen: boolean;
  onClose: () => void;
  onNavigate: (tab: string) => void;
  onOpenPricing: () => void;
  onOpenAuth: () => void;
  onOpenDeployment?: () => void;
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  isOpen,
  onClose,
  onNavigate,
  onOpenPricing,
  onOpenAuth,
  onOpenDeployment,
}) => {
  const [query, setQuery] = useState("");

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "k") {
        e.preventDefault();
        if (isOpen) onClose();
        else setQuery("");
      }
      if (e.key === "Escape" && isOpen) {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const actions = [
    {
      id: "create-delivery",
      title: "Book New Delivery",
      subtitle: "Instant distance matrix calculation across Lagos",
      icon: Plus,
      category: "Quick Actions",
      shortcut: "⌘N",
      action: () => {
        onNavigate("create_delivery");
        onClose();
      },
    },
    {
      id: "pricing-engine",
      title: "Open Lagos Pricing Engine Simulator",
      subtitle: "Bridge tolls, rush hour, weather multipliers",
      icon: Calculator,
      category: "Tools",
      shortcut: "⌘P",
      action: () => {
        onOpenPricing();
        onClose();
      },
    },
    {
      id: "goto-dashboard",
      title: "Go to Dashboard",
      subtitle: "Executive overview & live dispatch telemetry",
      icon: BarChart3,
      category: "Navigation",
      action: () => {
        onNavigate("dashboard");
        onClose();
      },
    },
    {
      id: "goto-tracking",
      title: "Go to Live Telemetry Tracking",
      subtitle: "Real-time courier GPS breadcrumbs & OTP validation",
      icon: MapPin,
      category: "Navigation",
      action: () => {
        onNavigate("tracking");
        onClose();
      },
    },
    {
      id: "goto-wallet",
      title: "Go to Wallet & Escrows",
      subtitle: "Virtual accounts, Paystack top-up, 85% rider splits",
      icon: Wallet,
      category: "Navigation",
      action: () => {
        onNavigate("wallet");
        onClose();
      },
    },
    {
      id: "goto-riders",
      title: "Go to Fleet & Riders",
      subtitle: "Active roster, dispatch zones, ratings & bike plates",
      icon: Bike,
      category: "Navigation",
      action: () => {
        onNavigate("riders");
        onClose();
      },
    },
    {
      id: "goto-analytics",
      title: "Go to Analytics & Unit Economics",
      subtitle: "Lagos corridor volume, SLA compliance, margins",
      icon: BarChart3,
      category: "Navigation",
      action: () => {
        onNavigate("analytics");
        onClose();
      },
    },
    {
      id: "goto-settings",
      title: "Go to Platform Settings",
      subtitle: "Webhooks, API keys, Lagos zones, RBAC roles",
      icon: Sliders,
      category: "Navigation",
      action: () => {
        onNavigate("settings");
        onClose();
      },
    },
    {
      id: "auth-security",
      title: "Open Security & Auth Console",
      subtitle: "JWT tokens, refresh rotation, Scrypt hashes",
      icon: Shield,
      category: "Security",
      action: () => {
        onOpenAuth();
        onClose();
      },
    },
    {
      id: "devops-deployment",
      title: "Production Deployment & DevOps Strategy",
      subtitle: "CI/CD, Docker multi-stage, Railway, Vercel, Redis & Postgres",
      icon: Server,
      category: "DevOps",
      shortcut: "⌘D",
      action: () => {
        if (onOpenDeployment) onOpenDeployment();
        onClose();
      },
    },
  ];

  const filtered = actions.filter(
    (a) =>
      a.title.toLowerCase().includes(query.toLowerCase()) ||
      a.subtitle.toLowerCase().includes(query.toLowerCase())
  );

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center pt-20 p-4 bg-slate-950/80 backdrop-blur-sm animate-in fade-in-20">
      <div className="w-full max-w-xl rounded-2xl border border-slate-800 bg-slate-900 shadow-2xl overflow-hidden text-slate-100">
        {/* Search Input Bar */}
        <div className="flex items-center gap-3 border-b border-slate-800 px-4 py-3 bg-slate-950">
          <Search className="h-4 w-4 text-slate-400 shrink-0" />
          <input
            autoFocus
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Type a command or search (e.g. 'book', 'wallet', 'rates')..."
            className="w-full bg-transparent text-sm text-white placeholder:text-slate-500 focus:outline-none"
          />
          <button
            onClick={onClose}
            className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Results List */}
        <div className="max-h-80 overflow-y-auto p-2 divide-y divide-slate-800/40">
          {filtered.length > 0 ? (
            filtered.map((item) => (
              <button
                key={item.id}
                onClick={item.action}
                className="w-full flex items-center justify-between p-3 rounded-lg hover:bg-slate-800/70 transition-colors text-left group"
              >
                <div className="flex items-center gap-3">
                  <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-800 border border-slate-700 text-slate-300 group-hover:text-emerald-400 group-hover:border-emerald-500/40 transition-colors">
                    <item.icon className="h-4 w-4" />
                  </div>
                  <div>
                    <div className="text-xs font-semibold text-white group-hover:text-emerald-400 transition-colors">
                      {item.title}
                    </div>
                    <div className="text-[11px] text-slate-400">{item.subtitle}</div>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  {item.shortcut && (
                    <span className="font-mono text-[10px] text-slate-400 bg-slate-950 px-1.5 py-0.5 rounded border border-slate-800">
                      {item.shortcut}
                    </span>
                  )}
                  <ArrowRight className="h-3.5 w-3.5 text-slate-500 group-hover:text-slate-300 transition-colors" />
                </div>
              </button>
            ))
          ) : (
            <div className="py-8 text-center text-xs text-slate-500">
              No matching commands found.
            </div>
          )}
        </div>

        {/* Linear Style Footer */}
        <div className="flex items-center justify-between border-t border-slate-800/80 bg-slate-950 px-4 py-2 text-[10px] text-slate-400 font-mono">
          <span>Navigation: ↑ ↓ Enter</span>
          <span>Close: ESC</span>
        </div>
      </div>
    </div>
  );
};
