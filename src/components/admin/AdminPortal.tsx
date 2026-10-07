// SwiftSend admin portal shell. Distinct from the customer/business app: it is only rendered for administrator roles
// (homeFor(user) === 'admin') and every screen talks to /api/admin/*, where the SERVER enforces role + permission on each call.
// The navigation below is derived from the server's own answer (GET /api/admin/me), so the UI never invents access.
import React, { useEffect, useState } from 'react';
import { Activity, Bike, Building2, CreditCard, LayoutDashboard, ListChecks, LogOut, Menu, MessageSquare, Plug, ScrollText, ShieldCheck, Users, UserCog, X } from 'lucide-react';
import { api } from '../../services/sharedApi';
import { Notice, usePolling } from '../common/ui';
import { AdminDashboard } from './AdminDashboard';
import { AdminDeliveries, AdminDeliveryDetail } from './AdminDeliveries';
import { AdminDispatch, AdminRiders } from './AdminRiders';
import { AdminBusinesses, AdminCustomers } from './AdminPeople';
import { AdminPayments } from './AdminPayments';
import { AdminAdmins, AdminAudit, AdminComms } from './AdminSystem';
import { AdminIntegrations } from './AdminIntegrations';
import type { AdminMe, AdminSections, AuthUser } from '../../../packages/shared/src';

type Page = 'dashboard' | 'deliveries' | 'dispatch' | 'riders' | 'customers' | 'businesses' | 'payments' | 'communications' | 'audit' | 'admins' | 'integrations';
const NAV: Array<{ id: Page; label: string; icon: React.ComponentType<{ className?: string }>; section: keyof AdminSections }> = [
  { id: 'dashboard', label: 'Overview', icon: LayoutDashboard, section: 'dashboard' },
  { id: 'deliveries', label: 'Deliveries', icon: ListChecks, section: 'deliveries' },
  { id: 'dispatch', label: 'Live dispatch', icon: Activity, section: 'dispatch' },
  { id: 'riders', label: 'Riders', icon: Bike, section: 'riders' },
  { id: 'customers', label: 'Customers', icon: Users, section: 'customers' },
  { id: 'businesses', label: 'Businesses', icon: Building2, section: 'businesses' },
  { id: 'payments', label: 'Payments', icon: CreditCard, section: 'payments' },
  { id: 'communications', label: 'Communications', icon: MessageSquare, section: 'communications' },
  { id: 'integrations', label: 'Integrations', icon: Plug, section: 'integrations' },
  { id: 'audit', label: 'Audit log', icon: ScrollText, section: 'audit' },
  { id: 'admins', label: 'Administrators', icon: UserCog, section: 'admins' },
];
const fromHash = (): Page => (window.location.hash.replace(/^#\/?admin\/?/, '') as Page) || 'dashboard';

export const AdminPortal: React.FC<{ user: AuthUser; onLogout: () => void }> = ({ user, onLogout }) => {
  const { data: me, error } = usePolling<AdminMe>(() => api.adminMe(), 0);
  const [page, setPage] = useState<Page>(fromHash());
  const [menu, setMenu] = useState(false);
  const [deliveryId, setDeliveryId] = useState<string | null>(null);

  const go = (p: string) => { setPage(p as Page); setMenu(false); window.location.hash = `#/admin/${p}`; };
  useEffect(() => { const h = () => setPage(fromHash()); window.addEventListener('hashchange', h); return () => window.removeEventListener('hashchange', h); }, []);

  if (error && !me) {
    return (
      <div className="min-h-screen bg-slate-950 flex items-center justify-center p-6">
        <div className="max-w-sm space-y-3 text-center"><ShieldCheck className="mx-auto h-8 w-8 text-rose-400" /><Notice tone="error">{error}</Notice><button onClick={onLogout} className="text-xs text-emerald-400 hover:underline">Sign out</button></div>
      </div>
    );
  }
  if (!me) return <div className="min-h-screen bg-slate-950 flex items-center justify-center text-sm text-slate-400">Loading admin portal…</div>;

  const items = NAV.filter((n) => me.sections[n.section]);
  const current: Page = items.some((n) => n.id === page) ? page : 'dashboard'; // a deep link to a section you do not have falls back to the overview
  const openDelivery = (id: string) => setDeliveryId(id);

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 lg:flex">
      {/* top bar (phones/tablets) */}
      <div className="lg:hidden sticky top-0 z-30 flex items-center justify-between border-b border-slate-800 bg-slate-950/95 px-4 py-3 backdrop-blur">
        <div className="flex items-center gap-2"><ShieldCheck className="h-5 w-5 text-emerald-400" /><span className="text-sm font-black tracking-tight">SwiftSend Admin</span></div>
        <button onClick={() => setMenu(!menu)} className="rounded-lg p-2 text-slate-300 hover:bg-slate-900" aria-label="Menu">{menu ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}</button>
      </div>

      <aside className={`${menu ? 'block' : 'hidden'} lg:block lg:sticky lg:top-0 lg:h-screen w-full lg:w-60 shrink-0 border-r border-slate-800 bg-slate-950 p-3 z-20 overflow-y-auto`}>
        <div className="hidden lg:flex items-center gap-2 px-2 pb-4 pt-2"><ShieldCheck className="h-5 w-5 text-emerald-400" /><span className="text-sm font-black tracking-tight">SwiftSend Admin</span></div>
        <nav className="space-y-0.5" aria-label="Admin sections">
          {items.map((n) => (
            <button key={n.id} onClick={() => go(n.id)} aria-current={current === n.id ? 'page' : undefined}
              className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-xs font-semibold transition-colors ${current === n.id ? 'bg-emerald-500/10 text-emerald-300' : 'text-slate-400 hover:bg-slate-900 hover:text-slate-100'}`}>
              <n.icon className="h-4 w-4" />{n.label}
            </button>
          ))}
        </nav>
        <div className="mt-6 border-t border-slate-800 pt-3 px-2 space-y-2">
          <div className="text-[11px] text-slate-300 font-semibold truncate">{me.fullName}</div>
          <div className="text-[10px] text-slate-500 truncate">{me.email}</div>
          <span className="inline-block rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-bold text-emerald-300">{me.role.replace(/_/g, ' ')}</span>
          <button onClick={onLogout} className="flex items-center gap-2 text-[11px] text-slate-400 hover:text-white"><LogOut className="h-3.5 w-3.5" /> Sign out</button>
        </div>
      </aside>

      <main className="min-w-0 flex-1 p-4 sm:p-6 lg:p-8 max-w-[1400px]">
        {current === 'dashboard' && <AdminDashboard me={me} openDelivery={openDelivery} go={go} />}
        {current === 'deliveries' && <AdminDeliveries openId={deliveryId} onOpen={setDeliveryId} />}
        {current === 'dispatch' && <AdminDispatch openDelivery={openDelivery} />}
        {current === 'riders' && <AdminRiders me={me} openDelivery={openDelivery} />}
        {current === 'customers' && <AdminCustomers me={me} openDelivery={openDelivery} />}
        {current === 'businesses' && <AdminBusinesses me={me} openDelivery={openDelivery} />}
        {current === 'payments' && <AdminPayments me={me} openDelivery={openDelivery} />}
        {current === 'communications' && <AdminComms me={me} openDelivery={openDelivery} />}
        {current === 'integrations' && <AdminIntegrations />}
        {current === 'audit' && <AdminAudit />}
        {current === 'admins' && <AdminAdmins me={me} />}
        {current !== 'deliveries' && deliveryId && <AdminDeliveryDetail id={deliveryId} onClose={() => setDeliveryId(null)} />}
      </main>
    </div>
  );
};

