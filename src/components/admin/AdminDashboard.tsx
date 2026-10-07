import React from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '../ui/card';
import { api } from '../../services/sharedApi';
import { Notice, fmtTime, formatNgn, usePolling } from '../common/ui';
import { PageHeader, Stat, StateBadge } from './adminUi';
import type { AdminMe } from '../../../packages/shared/src';

/** Operational overview. The server only returns the sections this administrator may see; missing sections simply do not render. */
export const AdminDashboard: React.FC<{ me: AdminMe; openDelivery: (id: string) => void; go: (page: string) => void }> = ({ me, openDelivery, go }) => {
  const { data: o, error, loading } = usePolling(() => api.adminOverview(), 10000);
  if (error && !o) return <Notice tone="error">{error}</Notice>;
  if (loading && !o) return <div className="text-xs text-slate-500">Loading…</div>;
  if (!o) return null;
  const d = o.deliveries; const r = o.riders; const p = o.payments; const c = o.communications;
  return (
    <div className="space-y-5">
      <PageHeader title="Operations overview" subtitle={`Signed in as ${me.fullName} (${me.role.replace(/_/g, ' ').toLowerCase()}). Live data, refreshed every 10 seconds.`} />

      {d && (
        <section className="space-y-2">
          <h2 className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Deliveries</h2>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <Stat label="Active now" value={d.active} />
            <Stat label="Waiting for a rider" value={d.searching} tone={d.searching > 0 ? 'warn' : 'default'} hint={d.searching > 0 ? 'open the dispatch board' : undefined} />
            <Stat label="Awaiting payment" value={d.pendingPayment} tone={d.pendingPayment > 0 ? 'warn' : 'default'} />
            <Stat label="Returning to sender" value={d.returning} />
            <Stat label="Delivered (24h)" value={d.last24h.delivered} tone="good" />
            <Stat label="Failed (24h)" value={d.last24h.failed} tone={d.last24h.failed > 0 ? 'bad' : 'default'} />
            <Stat label="Cancelled (24h)" value={d.last24h.cancelled} />
          </div>
        </section>
      )}

      {r && (
        <section className="space-y-2">
          <h2 className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Riders</h2>
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
            <Stat label="Online" value={r.online} tone="good" />
            <Stat label="On a delivery" value={r.onDelivery} />
            <Stat label="Offline" value={r.offline} />
            <Stat label="Unreachable" value={r.unreachable} tone={r.unreachable > 0 ? 'bad' : 'default'} hint="online but silent" />
            <Stat label="Awaiting verification" value={r.awaitingVerification} tone={r.awaitingVerification > 0 ? 'warn' : 'default'} />
          </div>
        </section>
      )}

      {p && (
        <section className="space-y-2">
          <h2 className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Payments ({p.window})</h2>
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
            <Stat label="Provider-confirmed" value={formatNgn(p.confirmedNgn)} hint="status success / refunded" />
            <Stat label="Refunded" value={formatNgn(p.refundedNgn)} />
            <Stat label="Stale pending (>15 min)" value={p.stalePending} tone={p.stalePending > 0 ? 'warn' : 'default'} />
            <Stat label="Refund problems" value={p.refundIssues} tone={p.refundIssues > 0 ? 'bad' : 'default'} />
            <Stat label="Disputed deliveries" value={p.disputedDeliveries} tone={p.disputedDeliveries > 0 ? 'warn' : 'default'} />
          </div>
          <div className="flex flex-wrap gap-1.5">{Object.entries(p.byStatus).map(([k, v]) => <span key={k} className="text-[10px] text-slate-400"><StateBadge value={k} /> {v}</span>)}</div>
          <button className="text-[11px] text-emerald-400 hover:underline" onClick={() => go('payments')}>Open reconciliation →</button>
        </section>
      )}

      {c && (
        <section className="space-y-2">
          <h2 className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Communications ({c.window})</h2>
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
            {['SENT', 'PENDING', 'FAILED', 'SKIPPED'].map((s) => <Stat key={s} label={s.toLowerCase()} value={c.byStatus[s] ?? 0} tone={s === 'FAILED' && (c.byStatus[s] ?? 0) > 0 ? 'warn' : 'default'} />)}
            <Stat label="Dead (all time)" value={c.deadTotal} tone={c.deadTotal > 0 ? 'bad' : 'default'} hint="retries exhausted" />
          </div>
          <button className="text-[11px] text-emerald-400 hover:underline" onClick={() => go('communications')}>Open message monitor →</button>
        </section>
      )}

      {o.activity && (
        <Card>
          <CardHeader><CardTitle>Recent activity</CardTitle></CardHeader>
          <CardContent className="p-0 overflow-x-auto">
            <table className="w-full min-w-[520px] text-xs"><tbody>
              {o.activity.map((a, i) => (
                <tr key={i} className="border-b border-slate-900 hover:bg-slate-900/60 cursor-pointer" onClick={() => openDelivery(a.deliveryId)}>
                  <td className="p-3 text-slate-500 whitespace-nowrap">{fmtTime(a.at)}</td><td className="p-3 font-mono text-slate-200">{a.trackingNumber}</td>
                  <td className="p-3"><StateBadge value={a.status} /></td><td className="p-3 text-slate-500">{a.by ?? 'system'}</td><td className="p-3 text-slate-400 truncate max-w-[16rem]">{a.note ?? ''}</td>
                </tr>
              ))}
              {o.activity.length === 0 && <tr><td className="p-6 text-center text-slate-500">No activity yet.</td></tr>}
            </tbody></table>
          </CardContent>
        </Card>
      )}
    </div>
  );
};
