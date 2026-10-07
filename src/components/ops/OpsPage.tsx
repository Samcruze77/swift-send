// Operations console: dispatch board, platform-wide deliveries, and payments/refunds. What each administrator can
// see and do follows their permissions (the server enforces it; the UI hides what would be refused).
import React, { useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '../ui/card';
import { Button } from '../ui/button';
import { Badge } from '../ui/badge';
import { api, errText } from '../../services/sharedApi';
import { Notice, fmtTime, formatNgn, usePolling } from '../common/ui';
import { DeliveriesPage } from '../deliveries/DeliveriesPage';
import { DeliveryDetail } from '../deliveries/DeliveryDetail';
import { can } from '../../../packages/shared/src';
import type { AuthUser } from '../../../packages/shared/src';

type Tab = 'dispatch' | 'deliveries' | 'payments';

export const OpsPage: React.FC<{ user: AuthUser }> = ({ user }) => {
  const tabs: Tab[] = [
    ...(can(user, 'dispatch:manage') || can(user, 'delivery:manage') ? (['dispatch'] as Tab[]) : []),
    ...(can(user, 'delivery:read:any') ? (['deliveries'] as Tab[]) : []),
    ...(can(user, 'payments:read') ? (['payments'] as Tab[]) : []),
  ];
  const [tab, setTab] = useState<Tab>(tabs[0] ?? 'deliveries');
  return (
    <div className="space-y-4">
      <div className="border-b border-slate-800/80 pb-4">
        <h1 className="text-xl sm:text-2xl font-black text-white tracking-tight">Operations</h1>
        <p className="text-xs text-slate-400 mt-0.5">Monitor and manage the live workflow: dispatch, deliveries and payments.</p>
      </div>
      <div className="flex gap-2">{tabs.map((t) => <button key={t} onClick={() => setTab(t)} className={`rounded-full border px-3 py-1 text-[11px] font-semibold capitalize ${tab === t ? 'border-emerald-500/50 bg-emerald-500/10 text-emerald-300' : 'border-slate-800 text-slate-400 hover:text-slate-200'}`}>{t}</button>)}</div>
      {tab === 'dispatch' && <Dispatch user={user} />}
      {tab === 'deliveries' && <DeliveriesPage user={user} title="All deliveries" />}
      {tab === 'payments' && <Payments user={user} />}
    </div>
  );
};

const Dispatch: React.FC<{ user: AuthUser }> = ({ user }) => {
  const { data: b, error } = usePolling(() => api.dispatchBoard(), 4000);
  const [open, setOpen] = useState<string | null>(null);
  if (error && !b) return <Notice tone="error">{error}</Notice>;
  if (!b) return <div className="text-xs text-slate-500">Loading…</div>;
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-3 gap-3">
        {[['Riders online', b.riders.online, 'emerald'], ['On a job', b.riders.busy, 'sky'], ['Offline', b.riders.offline, 'secondary']].map(([l, v, c]) => (
          <Card key={String(l)}><CardContent className="p-4"><div className="text-[10px] uppercase tracking-wider text-slate-500">{l}</div><div className="text-2xl font-black text-white">{v}</div></CardContent></Card>
        ))}
      </div>
      <Card><CardHeader><CardTitle>Waiting for a rider ({b.searching.length})</CardTitle></CardHeader><CardContent className="p-0"><table className="w-full text-xs"><tbody>
        {b.searching.map((s) => (<tr key={s.id} className="border-b border-slate-900 hover:bg-slate-900/60 cursor-pointer" onClick={() => setOpen(s.id)}><td className="p-3 font-mono text-slate-200">{s.trackingNumber}</td><td className="p-3 text-slate-400">{s.pickupZoneName} → {s.dropoffZoneName}</td><td className="p-3 text-slate-500">waiting since {fmtTime(s.searchStartedAt)}</td><td className="p-3 text-right"><Badge variant="amber">{s.dispatchAttempts} attempts</Badge></td></tr>))}
        {b.searching.length === 0 && <tr><td className="p-6 text-center text-slate-500">Nothing waiting. Every paid delivery has a rider.</td></tr>}
      </tbody></table></CardContent></Card>
      <Card><CardHeader><CardTitle>Offers awaiting an answer ({b.offered.length})</CardTitle></CardHeader><CardContent className="p-0"><table className="w-full text-xs"><tbody>
        {b.offered.map((o) => (<tr key={o.assignmentId} className="border-b border-slate-900 hover:bg-slate-900/60 cursor-pointer" onClick={() => setOpen(o.deliveryId)}><td className="p-3 font-mono text-slate-200">{o.trackingNumber}</td><td className="p-3 text-slate-300">{o.riderName}</td><td className="p-3 text-slate-500">attempt {o.attempt}</td><td className="p-3 text-right text-slate-400">expires {fmtTime(o.expiresAt)}</td></tr>))}
        {b.offered.length === 0 && <tr><td className="p-6 text-center text-slate-500">No open offers.</td></tr>}
      </tbody></table></CardContent></Card>
      {open && <DeliveryDetail deliveryId={open} user={user} onClose={() => setOpen(null)} />}
    </div>
  );
};

const Payments: React.FC<{ user: AuthUser }> = ({ user }) => {
  const { data, reload, error } = usePolling(() => api.adminPayments({ limit: 50 }), 10000);
  const [msg, setMsg] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const refund = async (ref: string) => {
    const reason = window.prompt('Reason for the refund (required):');
    if (!reason || reason.trim().length < 3) return;
    try { await api.refundPayment(ref, reason.trim()); setMsg({ tone: 'ok', text: 'Refund requested. It is processed by the payment provider.' }); reload(); } catch (e) { setMsg({ tone: 'error', text: errText(e) }); }
  };
  return (
    <div className="space-y-3">
      {error && <Notice tone="error">{error}</Notice>}
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
      <Card><CardContent className="p-0 overflow-x-auto"><table className="w-full text-xs"><thead className="text-[10px] uppercase text-slate-500"><tr className="border-b border-slate-800"><th className="p-3 text-left">Reference</th><th className="p-3 text-left">Purpose</th><th className="p-3 text-left">Status</th><th className="p-3 text-right">Amount</th><th className="p-3 text-right">Refunded</th><th className="p-3 text-left">When</th><th className="p-3"></th></tr></thead><tbody>
        {(data ?? []).map((p) => (<tr key={p.reference} className="border-b border-slate-900"><td className="p-3 font-mono text-slate-200">{p.reference}</td><td className="p-3 text-slate-400">{p.purpose.replace('_', ' ').toLowerCase()}</td><td className="p-3"><Badge variant={p.status === 'SUCCESS' ? 'emerald' : p.status === 'FAILED' ? 'destructive' : p.status.includes('REFUND') ? 'purple' : 'amber'}>{p.status.toLowerCase().replace('_', ' ')}</Badge></td><td className="p-3 text-right font-mono">{formatNgn(p.amountNgn)}</td><td className="p-3 text-right font-mono text-slate-400">{p.refundedNgn ? formatNgn(p.refundedNgn) : '—'}</td><td className="p-3 text-slate-500">{fmtTime(p.createdAt)}</td><td className="p-3 text-right">{can(user, 'payments:manage') && p.purpose === 'DELIVERY' && ['SUCCESS', 'PARTIALLY_REFUNDED'].includes(p.status) && <Button size="sm" variant="ghost" onClick={() => refund(p.reference)}>Refund</Button>}</td></tr>))}
        {(data ?? []).length === 0 && <tr><td colSpan={7} className="p-6 text-center text-slate-500">No payments yet.</td></tr>}
      </tbody></table></CardContent></Card>
    </div>
  );
};
