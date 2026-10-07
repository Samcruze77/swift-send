// Delivery history & management for customers, business members and operators (scope is decided by the server):
// search, status filters, date range, pagination, and a details panel. Active deliveries refresh on their own.
import React, { useCallback, useEffect, useState } from 'react';
import { Card, CardContent } from '../ui/card';
import { Button } from '../ui/button';
import { Badge } from '../ui/badge';
import { api, errText } from '../../services/sharedApi';
import { Notice, StatusBadge, fmtTime, formatNgn, inputCls } from '../common/ui';
import { DeliveryDetail } from './DeliveryDetail';
import { ACTIVE_STATUSES, can } from '../../../packages/shared/src';
import type { AuthUser, DeliveryDto } from '../../../packages/shared/src';

const FILTERS: Array<{ id: string; label: string; status?: string }> = [
  { id: 'all', label: 'All' },
  { id: 'active', label: 'In progress', status: ACTIVE_STATUSES.join(',') },
  { id: 'delivered', label: 'Delivered', status: 'DELIVERED' },
  { id: 'cancelled', label: 'Cancelled / failed', status: 'CANCELLED,FAILED,RETURNED' },
  { id: 'pay', label: 'Awaiting payment', status: 'PAYMENT_PENDING' },
];

export const DeliveriesPage: React.FC<{ user: AuthUser; onCreate?: () => void; title?: string; initialOpenId?: string }> = ({ user, onCreate, title = 'Deliveries', initialOpenId }) => {
  const [filter, setFilter] = useState('all');
  const [q, setQ] = useState('');
  const [from, setFrom] = useState('');
  const [rows, setRows] = useState<DeliveryDto[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(initialOpenId ?? null);

  const status = FILTERS.find((f) => f.id === filter)?.status;

  const load = useCallback(async (append = false, cur?: string | null) => {
    setLoading(true);
    try {
      const r = await api.listDeliveries({ status, q: q.trim() || undefined, from: from ? new Date(from).toISOString() : undefined, limit: 20, cursor: append ? cur ?? undefined : undefined });
      setRows((prev) => (append ? [...prev, ...r.data] : r.data));
      setCursor(r.nextCursor);
      setError(null);
    } catch (e) { setError(errText(e)); } finally { setLoading(false); }
  }, [status, q, from]);

  useEffect(() => { const t = setTimeout(() => load(false), 250); return () => clearTimeout(t); }, [load]);
  useEffect(() => { const t = setInterval(() => { if (!document.hidden && !openId) load(false); }, 10000); return () => clearInterval(t); }, [load, openId]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3 border-b border-slate-800/80 pb-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-black text-white tracking-tight">{title}</h1>
          <p className="text-xs text-slate-400 mt-0.5">Search, filter and open any delivery to track it, pay, cancel, rate or view the receipt.</p>
        </div>
        {onCreate && can(user, 'delivery:create') && <Button variant="emerald" size="sm" onClick={onCreate}>New delivery</Button>}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {FILTERS.map((f) => (
          <button key={f.id} onClick={() => setFilter(f.id)} className={`rounded-full border px-3 py-1 text-[11px] font-semibold ${filter === f.id ? 'border-emerald-500/50 bg-emerald-500/10 text-emerald-300' : 'border-slate-800 text-slate-400 hover:text-slate-200'}`}>{f.label}</button>
        ))}
        <input className={`${inputCls} max-w-xs`} placeholder="Search tracking no., receiver, address, order ref…" value={q} onChange={(e) => setQ(e.target.value)} />
        <input type="date" className={`${inputCls} max-w-[9rem]`} value={from} onChange={(e) => setFrom(e.target.value)} title="Created on or after" />
      </div>

      {error && <Notice tone="error">{error}</Notice>}

      <Card>
        <CardContent className="p-0 overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="text-[10px] uppercase tracking-wider text-slate-500"><tr className="border-b border-slate-800"><th className="p-3 text-left">Tracking</th><th className="p-3 text-left">Route</th><th className="p-3 text-left">Receiver</th><th className="p-3 text-left">Status</th><th className="p-3 text-right">Fare</th><th className="p-3 text-left">Created</th></tr></thead>
            <tbody>
              {rows.map((d) => (
                <tr key={d.id} className="border-b border-slate-900 hover:bg-slate-900/60 cursor-pointer" onClick={() => setOpenId(d.id)}>
                  <td className="p-3 font-mono text-slate-200">{d.trackingNumber}{d.source === 'API' && <Badge variant="purple" className="ml-2">API</Badge>}</td>
                  <td className="p-3 text-slate-300">{d.pickupZone} → {d.dropoffZone}</td>
                  <td className="p-3 text-slate-300">{d.dropoffReceiverName}</td>
                  <td className="p-3"><StatusBadge status={d.canonicalStatus} /></td>
                  <td className="p-3 text-right font-mono text-slate-200">{d.pricing.totalFareNgn ? formatNgn(d.pricing.totalFareNgn) : formatNgn(d.pricing.riderPayoutNgn)}</td>
                  <td className="p-3 text-slate-400">{fmtTime(d.createdAt)}</td>
                </tr>
              ))}
              {!loading && rows.length === 0 && <tr><td colSpan={6} className="p-8 text-center text-slate-500">No deliveries match.</td></tr>}
            </tbody>
          </table>
        </CardContent>
      </Card>
      {cursor && <div className="text-center"><Button variant="outline" size="sm" disabled={loading} onClick={() => load(true, cursor)}>Load more</Button></div>}
      {loading && rows.length === 0 && <div className="text-center text-xs text-slate-500">Loading…</div>}

      {openId && <DeliveryDetail deliveryId={openId} user={user} onClose={() => setOpenId(null)} onChanged={() => load(false)} />}
    </div>
  );
};
