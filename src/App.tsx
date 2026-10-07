import React, { useState, useEffect } from 'react';
import { AppLayout, NavItem } from './components/layout/AppLayout';
import { CommandPalette } from './components/layout/CommandPalette';
import { OverviewDashboard } from './components/dashboard/OverviewDashboard';
import { CreateDeliveryPage } from './components/delivery/CreateDeliveryPage';
import { WalletPage } from './components/wallet/WalletPage';
import { AnalyticsPage } from './components/analytics/AnalyticsPage';
import { TrackingPage } from './components/tracking/TrackingPage';
import { RidersPage } from './components/riders/RidersPage';
import { SettingsPage } from './components/settings/SettingsPage';

// Modals
import { CreateDeliveryModal } from './components/merchant/CreateDeliveryModal';
import { VerifyOtpModal } from './components/tracking/VerifyOtpModal';
import { ArchitectureModal } from './components/architecture/ArchitectureModal';
import { AuthModal } from './components/auth/AuthModal';
import { PricingCalculatorModal } from './components/pricing/PricingCalculatorModal';
import { DeploymentModal } from './components/devops/DeploymentModal';

import { apiService, ApiError } from './services/apiService';
import { saveTokens, apiLogout, restoreSession, onSessionExpired } from './services/session';
import { DeliveryRequestItem, RiderProfileItem, WalletState, FleetStats, UserRole } from './types/delivery';
import { formatNgn } from './services/pricingEngine';
import { Check, ShieldCheck, LayoutDashboard, Plus, MapPin, Wallet, BarChart3, Bike, Sliders, ListChecks, Building2, Code2, Activity } from 'lucide-react';
import { DeliveriesPage } from './components/deliveries/DeliveriesPage';
import { RiderWorkspace } from './components/rider/RiderWorkspace';
import { BusinessPage } from './components/business/BusinessPage';
import { DevelopersPage } from './components/business/DevelopersPage';
import { OpsPage } from './components/ops/OpsPage';
import { AdminPortal } from './components/admin/AdminPortal';
import { PaymentCallback } from './components/payments/PaymentCallback';
import { PublicTrackingPage } from './components/tracking/PublicTrackingPage';
import { can, homeFor } from '../packages/shared/src';
import type { AuthUser } from '../packages/shared/src';

/** Role-aware navigation. Hiding a tab is a convenience only; the server enforces every permission itself. */
function navFor(u: AuthUser, activeCount: number): NavItem[] {
  const home = homeFor(u);
  if (home === 'rider') return [{ id: 'rider', label: 'My Jobs', icon: Bike }, { id: 'settings', label: 'Settings', icon: Sliders }];
  const items: NavItem[] = [{ id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard }];
  if (can(u, 'delivery:create')) items.push({ id: 'create_delivery', label: 'Create Delivery', icon: Plus, badge: 'New' });
  items.push({ id: 'deliveries', label: home === 'admin' ? 'All Deliveries' : 'Deliveries', icon: ListChecks });
  items.push({ id: 'tracking', label: 'Live Tracking', icon: MapPin, count: activeCount });
  if (can(u, 'wallet:read:own')) items.push({ id: 'wallet', label: 'Wallet & Escrow', icon: Wallet });
  if (can(u, 'dispatch:manage') || can(u, 'delivery:manage') || can(u, 'payments:read')) items.push({ id: 'ops', label: 'Operations', icon: Activity });
  if (can(u, 'analytics:view') || home === 'business') items.push({ id: 'analytics', label: 'Analytics', icon: BarChart3 });
  if (can(u, 'rider:manage')) items.push({ id: 'riders', label: 'Fleet & Couriers', icon: Bike });
  if (can(u, 'business:read:own')) items.push({ id: 'business', label: 'Business', icon: Building2 });
  if (can(u, 'business:api_keys:manage')) items.push({ id: 'developers', label: 'Developers', icon: Code2 });
  items.push({ id: 'settings', label: 'Settings', icon: Sliders });
  return items;
}

/** The public recipient tracking link needs no sign-in, so it is routed before the authenticated app. */
export default function App() {
  const m = /^\/track\/([0-9A-Za-z]{4,16})\/?$/.exec(window.location.pathname);
  return m ? <PublicTrackingPage code={m[1]} /> : <MainApp />;
}

function MainApp() {
  const [activeTab, setActiveTab] = useState<string>(window.location.pathname.startsWith('/payment/callback') ? 'payment_callback' : 'dashboard');

  // Authentication & session state. No account is ever assumed: the user must sign in (or restore a stored session).
  const [authUser, setAuthUser] = useState<AuthUser | null>(null);
  const [booting, setBooting] = useState<boolean>(true);
  const [isAuthModalOpen, setIsAuthModalOpen] = useState<boolean>(false);

  // Data states
  const [deliveries, setDeliveries] = useState<DeliveryRequestItem[]>([]);
  const [riders, setRiders] = useState<RiderProfileItem[]>([]);
  const [wallet, setWallet] = useState<WalletState | null>(null);
  const [stats, setStats] = useState<FleetStats | null>(null);
  const [selectedDeliveryId, setSelectedDeliveryId] = useState<string>('');

  // Modals & Tools
  const [isCreateModalOpen, setIsCreateModalOpen] = useState<boolean>(false);
  const [verifyingDelivery, setVerifyingDelivery] = useState<DeliveryRequestItem | null>(null);
  const [isArchitectureModalOpen, setIsArchitectureModalOpen] = useState<boolean>(false);
  const [isPricingModalOpen, setIsPricingModalOpen] = useState<boolean>(false);
  const [isCommandPaletteOpen, setIsCommandPaletteOpen] = useState<boolean>(false);
  const [isDeploymentModalOpen, setIsDeploymentModalOpen] = useState<boolean>(false);

  // Alert banner
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 3500);
  };

  const errMsg = (e: unknown, fallback: string) => (e instanceof ApiError || e instanceof Error ? e.message : fallback);

  const resetData = () => {
    setDeliveries([]); setRiders([]); setWallet(null); setStats(null); setSelectedDeliveryId('');
  };

  // Restore a stored session on first load.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const user = await restoreSession();
      if (!cancelled) {
        setAuthUser(user);
        setBooting(false);
      }
    })();
    const off = onSessionExpired(() => {
      setAuthUser(null);
      resetData();
    });
    return () => { cancelled = true; off(); };
  }, []);

  useEffect(() => {
    if (!authUser || window.location.pathname.startsWith('/payment/callback')) return;
    const home = homeFor(authUser);
    setActiveTab(home === 'rider' ? 'rider' : 'dashboard');
  }, [authUser?.id]);

  // Load data for the signed-in user. The server scopes every response to what this user may see.
  useEffect(() => {
    if (!authUser) return;
    let cancelled = false;
    (async () => {
      try {
        const [dels, rds, wlt, st] = await Promise.all([
          apiService.getDeliveries().catch(() => [] as DeliveryRequestItem[]),
          apiService.getRiders().catch(() => [] as RiderProfileItem[]),
          apiService.getWallet().catch(() => null),
          apiService.getAnalytics().catch(() => null),
        ]);
        if (cancelled) return;
        setDeliveries(dels);
        setRiders(rds);
        setWallet(wlt);
        setStats(st);
        if (dels.length > 0) setSelectedDeliveryId(dels[0].id);
      } catch (e) {
        showToast(errMsg(e, 'Could not load your data.'));
      }
    })();
    return () => { cancelled = true; };
  }, [authUser?.id]);

  useEffect(() => {
    if (!authUser || homeFor(authUser) === 'rider') return;
    const t = setInterval(async () => {
      if (document.hidden) return;
      try {
        const [dels, wlt] = await Promise.all([apiService.getDeliveries(), apiService.getWallet().catch(() => null)]);
        setDeliveries(dels);
        if (wlt) setWallet(wlt);
      } catch { /* transient */ }
    }, 8000);
    return () => clearInterval(t);
  }, [authUser?.id]);

  // Handlers
  const handleCreateDelivery = async (payload: any) => {
    try {
      const { delivery: created, payment } = await apiService.createDelivery(payload);
      if (payment?.authorizationUrl) {
        // Card payment: the delivery waits for the provider's confirmation (never for this redirect).
        window.location.href = payment.authorizationUrl;
        return;
      }
      setDeliveries((prev) => [created, ...prev]);
      setSelectedDeliveryId(created.id);
      setWallet(await apiService.getWallet());
      if (created.canonicalStatus === 'PAYMENT_PENDING') {
        showToast(`Order ${created.trackingNumber} created. Complete the payment to dispatch it.`);
        setActiveTab('deliveries');
        return;
      }
      showToast(`Order ${created.trackingNumber} placed & escrow secured!`);
      setActiveTab('tracking');
    } catch (e) {
      showToast(errMsg(e, 'Could not place the order.'));
      throw e;
    }
  };

  const handleVerifyOtp = async (deliveryId: string, otp: string): Promise<boolean> => {
    const res = await apiService.verifyOtp(deliveryId, otp);
    if (res.success) {
      // Re-read from the server: status, payments and rider state are all server-authoritative.
      const [dels, updatedWallet, updatedRiders] = await Promise.all([
        apiService.getDeliveries(),
        apiService.getWallet().catch(() => null),
        apiService.getRiders().catch(() => [] as RiderProfileItem[]),
      ]);
      setDeliveries(dels);
      setWallet(updatedWallet);
      setRiders(updatedRiders);
      showToast(res.message || 'Delivery completed successfully!');
      return true;
    }
    showToast(res.message || 'Verification failed.');
    return false;
  };

  const handleTopupWallet = async (amountNgn: number, gateway: 'PAYSTACK' | 'FLUTTERWAVE') => {
    try {
      const { wallet: updated, authorizationUrl } = await apiService.topupWallet(amountNgn, gateway);
      if (authorizationUrl) {
        window.location.href = authorizationUrl; // real provider checkout; the signed webhook credits the wallet
        return;
      }
      setWallet({ ...updated, transactions: [...updated.transactions] });
      showToast(`Wallet credited with ${formatNgn(amountNgn)} via ${gateway}`);
    } catch (e) {
      showToast(errMsg(e, 'Top-up failed.'));
    }
  };

  const handleLoginSuccess = (userData: any, tokens: any) => {
    saveTokens(tokens);
    setAuthUser(userData);
    setActiveTab(userData.role === 'RIDER' ? 'riders' : 'dashboard');
    setIsAuthModalOpen(false);
    showToast(`Welcome back, ${userData.fullName}!`);
  };

  const handleLogout = async () => {
    await apiLogout();
    setAuthUser(null);
    resetData();
    setIsAuthModalOpen(false);
    showToast('Signed out successfully.');
  };

  const activeOrdersCount = deliveries.filter((d) => d.status !== 'DELIVERED' && d.status !== 'CANCELLED').length;

  if (booting) {
    return <div className="min-h-screen bg-slate-950 flex items-center justify-center text-slate-400 text-sm">Loading SwiftSend…</div>;
  }

  if (!authUser) {
    return (
      <div className="min-h-screen bg-slate-950 flex flex-col items-center justify-center p-6 text-center">
        <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-500/10 text-emerald-400 mb-4">
          <ShieldCheck className="h-6 w-6" />
        </div>
        <h1 className="text-2xl font-black text-white tracking-tight">SwiftSend</h1>
        <p className="text-sm text-slate-400 mt-1">Sign in to book and track Lagos deliveries.</p>
        <AuthModal
          isOpen
          required
          onClose={() => {}}
          currentUser={null}
          onLoginSuccess={handleLoginSuccess}
          onLogout={handleLogout}
        />
      </div>
    );
  }

  // Administrators get the dedicated admin portal (server-enforced permissions on every /api/admin call); everyone else keeps the main app.
  if (homeFor(authUser) === 'admin' && !window.location.pathname.startsWith('/payment/callback')) {
    return <AdminPortal user={authUser} onLogout={handleLogout} />;
  }

  return (
    <>
      {/* Toast Notification */}
      {toastMessage && (
        <div className="fixed top-5 right-6 z-50 flex items-center gap-2 rounded-xl border border-emerald-500/40 bg-slate-900/95 px-4 py-3 text-xs text-white shadow-2xl backdrop-blur-md animate-in slide-in-from-top-2">
          <Check className="h-4 w-4 text-emerald-400 stroke-[2.5]" />
          <span>{toastMessage}</span>
        </div>
      )}

      {/* Main SaaS App Layout */}
      <AppLayout
        currentTab={activeTab === 'orders' ? 'dashboard' : activeTab}
        navItems={navFor(authUser, activeOrdersCount)}
        showDevTools={import.meta.env.DEV || homeFor(authUser) === 'admin'}
        showWalletChip={can(authUser, 'wallet:read:own')}
        showBookButton={can(authUser, 'delivery:create')}
        onTabChange={(tab) => setActiveTab(tab)}
        walletBalanceNgn={wallet?.balanceNgn || 0}
        activeOrdersCount={activeOrdersCount}
        authUser={authUser}
        onOpenPricing={() => setIsPricingModalOpen(true)}
        onOpenArchitecture={() => setIsArchitectureModalOpen(true)}
        onOpenAuth={() => setIsAuthModalOpen(true)}
        onOpenCommandPalette={() => setIsCommandPaletteOpen(true)}
        onOpenDeployment={() => setIsDeploymentModalOpen(true)}
      >
        {/* Page 1: Dashboard */}
        {(activeTab === 'dashboard' || activeTab === 'orders') && (
          <OverviewDashboard
            deliveries={deliveries}
            riders={riders}
            stats={stats}
            onNavigate={(t) => setActiveTab(t)}
            onSelectDelivery={(id) => setSelectedDeliveryId(id)}
            onOpenCreate={() => setActiveTab('create_delivery')}
            onOpenPricing={() => setIsPricingModalOpen(true)}
          />
        )}

        {/* Page 2: Create Delivery */}
        {activeTab === 'create_delivery' && (
          <CreateDeliveryPage
            onSubmit={handleCreateDelivery}
            walletBalanceNgn={wallet?.balanceNgn || 0}
            onNavigate={(t) => setActiveTab(t)}
          />
        )}

        {/* Page 3: Wallet & Escrow */}
        {activeTab === 'wallet' && (
          <WalletPage
            wallet={wallet}
            onTopup={handleTopupWallet}
          />
        )}

        {/* Page 4: Analytics */}
        {activeTab === 'analytics' && (
          <AnalyticsPage stats={stats} />
        )}

        {/* Page 5: Tracking & Telemetry */}
        {activeTab === 'tracking' && (
          <TrackingPage
            deliveries={deliveries}
            riders={riders}
            selectedDeliveryId={selectedDeliveryId}
            onSelectDelivery={(id) => setSelectedDeliveryId(id)}
            onOpenVerifyOtp={(d) => setVerifyingDelivery(d)}
            onNavigate={(t) => setActiveTab(t)}
          />
        )}

        {/* Page 6: Fleet & Couriers */}
        {activeTab === 'riders' && (
          <RidersPage riders={riders} />
        )}

        {/* Delivery history & management */}
        {activeTab === 'deliveries' && (
          <DeliveriesPage user={authUser} onCreate={() => setActiveTab('create_delivery')} title={homeFor(authUser) === 'admin' ? 'All deliveries' : 'My deliveries'} />
        )}

        {/* Rider workspace */}
        {activeTab === 'rider' && <RiderWorkspace />}

        {/* Business portal & developer tools */}
        {activeTab === 'business' && <BusinessPage user={authUser} />}
        {activeTab === 'developers' && <DevelopersPage />}

        {/* Operations console */}
        {activeTab === 'ops' && <OpsPage user={authUser} />}

        {/* Payment provider redirect target: verified server-side */}
        {activeTab === 'payment_callback' && (
          <PaymentCallback onDone={async (tab) => { setActiveTab(tab); setWallet(await apiService.getWallet().catch(() => null)); setDeliveries(await apiService.getDeliveries().catch(() => [])); }} />
        )}

        {/* Page 7: Settings */}
        {activeTab === 'settings' && (
          <SettingsPage />
        )}
      </AppLayout>

      {/* Floating Command Palette (Linear ⌘K) */}
      <CommandPalette
        isOpen={isCommandPaletteOpen}
        onClose={() => setIsCommandPaletteOpen(false)}
        onNavigate={(tab) => setActiveTab(tab)}
        onOpenPricing={() => setIsPricingModalOpen(true)}
        onOpenAuth={() => setIsAuthModalOpen(true)}
        onOpenDeployment={() => setIsDeploymentModalOpen(true)}
      />

      {/* Modals */}
      <CreateDeliveryModal
        isOpen={isCreateModalOpen}
        onClose={() => setIsCreateModalOpen(false)}
        onSubmit={handleCreateDelivery}
        walletBalanceNgn={wallet?.balanceNgn || 0}
      />

      <VerifyOtpModal
        isOpen={!!verifyingDelivery}
        delivery={verifyingDelivery}
        onClose={() => setVerifyingDelivery(null)}
        onVerify={handleVerifyOtp}
      />

      <ArchitectureModal
        isOpen={isArchitectureModalOpen}
        onClose={() => setIsArchitectureModalOpen(false)}
      />

      <AuthModal
        isOpen={isAuthModalOpen}
        onClose={() => setIsAuthModalOpen(false)}
        currentUser={authUser}
        onLoginSuccess={handleLoginSuccess}
        onLogout={handleLogout}
      />

      <PricingCalculatorModal
        isOpen={isPricingModalOpen}
        onClose={() => setIsPricingModalOpen(false)}
      />

      <DeploymentModal
        isOpen={isDeploymentModalOpen}
        onClose={() => setIsDeploymentModalOpen(false)}
      />
    </>
  );
}
