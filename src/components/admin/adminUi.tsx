// Building blocks for the admin portal. Same visual language as the rest of the app (slate + emerald, Card/Button/Badge);
// every table scrolls horizontally on narrow screens and every drawer is full-width on phones.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { Button } from '../ui/button';
import { Badge } from '../ui/badge';
import { Card, CardContent } from '../ui/card';
import { Notice, inputCls } from '../common/ui';

export const PageHeader: React.FC<{ title: string; subtitle?: string; right?: React.ReactNode }> = ({ title, subtitle, right }) => (
  <div className="flex flex-wrap items-end justify-between gap-3 border-b border-slate-800/80 pb-4">
    <div><h1 className="text-xl sm:text-2xl font-black text-white tracking-tight">{title}</h1>{subtitle && <p className="text-xs text-slate-400 mt-0.5">{subtitle}</p>}</div>
    {right}
  </div>
);

export const Stat: React.FC<{ label: string; value: React.ReactNode; hint?: string; tone?: 'default' | 'good' | 'warn' | 'bad' }> = ({ label, value, hint, tone = 'default' }) => {
  const c = tone === 'good' ? 'text-emerald-300' : tone === 'warn' ? 'text-amber-300' : tone === 'bad' ? 'text-rose-300' : 'text-white';
  return (
    <Card><CardContent className="p-4"><div className="text-[10px] uppercase tracking-wider text-slate-500">{label}</div><div className={`text-2xl font-black ${c}`}>{value}</div>{hint && <div className="text-[10px] text-slate-500 mt-0.5">{hint}</div>}</CardContent></Card>
  );
};

export const Table: React.FC<{ head: string[]; children: React.ReactNode; empty?: string; colSpan?: number; isEmpty?: boolean }> = ({ head, children, empty = 'Nothing to show.', isEmpty }) => (
  <Card><CardContent className="p-0 overflow-x-auto">
    <table className="w-full min-w-[640px] text-xs">
      <thead className="text-[10px] uppercase text-slate-500"><tr className="border-b border-slate-800">{head.map((h) => <th key={h} className="p-3 text-left font-semibold whitespace-nowrap">{h}</th>)}</tr></thead>
      <tbody>{children}{isEmpty && <tr><td colSpan={head.length} className="p-8 text-center text-slate-500">{empty}</td></tr>}</tbody>
    </table>
  </CardContent></Card>
);
export const Tr: React.FC<{ onClick?: () => void; children: React.ReactNode }> = ({ onClick, children }) => (
  <tr onClick={onClick} className={`border-b border-slate-900 ${onClick ? 'cursor-pointer hover:bg-slate-900/60' : ''}`}>{children}</tr>
);
export const Td: React.FC<{ children?: React.ReactNode; className?: string }> = ({ children, className = '' }) => <td className={`p-3 text-slate-300 ${className}`}>{children}</td>;

/** Right-hand detail panel; full width on phones. Esc and the backdrop close it. */
export const Drawer: React.FC<{ title: string; onClose: () => void; children: React.ReactNode }> = ({ title, onClose, children }) => {
  useEffect(() => { const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose(); window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, [onClose]);
  return (
    <div className="fixed inset-0 z-40 flex justify-end" role="dialog" aria-modal="true" aria-label={title}>
      <div className="absolute inset-0 bg-slate-950/70" onClick={onClose} />
      <div className="relative h-full w-full sm:max-w-2xl overflow-y-auto border-l border-slate-800 bg-slate-950 p-4 sm:p-6 space-y-4">
        <div className="flex items-center justify-between"><h2 className="text-base font-black text-white">{title}</h2><button onClick={onClose} className="rounded-lg p-2 text-slate-400 hover:bg-slate-900 hover:text-white" aria-label="Close"><X className="h-4 w-4" /></button></div>
        {children}
      </div>
    </div>
  );
};

/** Modal that collects a REQUIRED reason before a privileged action (replaces window.prompt; the reason is stored in the audit trail). */
export const ReasonDialog: React.FC<{ title: string; description: string; confirmLabel: string; danger?: boolean; minLength?: number; noReason?: boolean; onCancel: () => void; onConfirm: (reason: string) => Promise<void> }> = ({ title, description, confirmLabel, danger, minLength = 3, noReason, onCancel, onConfirm }) => {
  const [reason, setReason] = useState(''); const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const go = async () => { setBusy(true); setErr(null); try { await onConfirm(reason.trim()); } catch (e) { setErr(e instanceof Error ? e.message : 'Failed'); setBusy(false); } };
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label={title}>
      <div className="absolute inset-0 bg-slate-950/80" onClick={busy ? undefined : onCancel} />
      <div className="relative w-full max-w-md space-y-3 rounded-xl border border-slate-800 bg-slate-950 p-5">
        <h3 className="text-sm font-black text-white">{title}</h3>
        <p className="text-xs text-slate-400">{description}</p>
        {!noReason && <textarea className={`${inputCls} min-h-[72px]`} placeholder="Reason (required, saved in the audit log)" value={reason} onChange={(e) => setReason(e.target.value)} autoFocus />}
        {err && <Notice tone="error">{err}</Notice>}
        <div className="flex justify-end gap-2"><Button variant="ghost" size="sm" onClick={onCancel} disabled={busy}>Cancel</Button><Button variant={danger ? 'destructive' : 'emerald'} size="sm" disabled={busy || (!noReason && reason.trim().length < minLength)} onClick={go}>{busy ? 'Working…' : confirmLabel}</Button></div>
      </div>
    </div>
  );
};

export const KV: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <div className="flex justify-between gap-3 py-1 text-xs border-b border-slate-900 last:border-0"><span className="text-slate-500 shrink-0">{label}</span><span className="text-slate-200 text-right break-words min-w-0">{children}</span></div>
);

export const Section: React.FC<{ title: string; children: React.ReactNode; right?: React.ReactNode }> = ({ title, children, right }) => (
  <Card><CardContent className="p-4 space-y-2"><div className="flex items-center justify-between"><h3 className="text-[11px] font-bold uppercase tracking-wider text-slate-400">{title}</h3>{right}</div>{children}</CardContent></Card>
);

export const FilterBar: React.FC<{ children: React.ReactNode }> = ({ children }) => <div className="flex flex-wrap items-end gap-2">{children}</div>;
export const Select: React.FC<React.SelectHTMLAttributes<HTMLSelectElement> & { label?: string }> = ({ label, children, ...p }) => (
  <label className="block space-y-1">{label && <span className="text-[10px] font-semibold text-slate-500">{label}</span>}<select {...p} className={`${inputCls} w-auto min-w-[8rem]`}>{children}</select></label>
);
export const TextFilter: React.FC<{ value: string; onChange: (v: string) => void; placeholder: string }> = ({ value, onChange, placeholder }) => (
  <input className={`${inputCls} w-full sm:w-64`} value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} aria-label={placeholder} />
);

export const toneBadge = (status: string): 'emerald' | 'amber' | 'destructive' | 'sky' | 'purple' | 'secondary' => {
  const s = status.toUpperCase();
  if (['SUCCESS', 'SENT', 'APPROVED', 'DELIVERED', 'AVAILABLE_ONLINE', 'ACTIVE', 'PROCESSED', 'RELEASED'].includes(s)) return 'emerald';
  if (['FAILED', 'DEAD', 'REJECTED', 'CANCELLED', 'SUSPENDED', 'ABANDONED', 'DEACTIVATED'].includes(s)) return 'destructive';
  if (['PENDING', 'INITIALIZED', 'PAYMENT_PENDING', 'SEARCHING_FOR_RIDER', 'UNDER_REVIEW', 'PENDING_SUBMISSION', 'ON_BREAK', 'SKIPPED'].includes(s)) return 'amber';
  if (s.includes('REFUND') || s === 'DISPUTED') return 'purple';
  if (['ON_DELIVERY', 'IN_TRANSIT', 'RIDER_ACCEPTED', 'PICKED_UP'].includes(s)) return 'sky';
  return 'secondary';
};
export const StateBadge: React.FC<{ value: string }> = ({ value }) => <Badge variant={toneBadge(value)}>{value.toLowerCase().replace(/_/g, ' ')}</Badge>;

/** Cursor-paginated list: first page + "Load more", with a reset when the filters change. */
export function useCursorList<T>(load: (cursor?: string) => Promise<{ data: T[]; nextCursor: string | null }>, deps: unknown[]) {
  const [rows, setRows] = useState<T[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const loadRef = useRef(load); loadRef.current = load;
  const seq = useRef(0);
  const first = useCallback(async () => {
    const my = ++seq.current; setLoading(true);
    try { const r = await loadRef.current(); if (my === seq.current) { setRows(r.data); setNext(r.nextCursor); setError(null); } }
    catch (e) { if (my === seq.current) setError(e instanceof Error ? e.message : 'Failed to load'); }
    finally { if (my === seq.current) setLoading(false); }
  }, []);
  const more = useCallback(async () => {
    if (!next) return;
    try { const r = await loadRef.current(next); setRows((x) => [...x, ...r.data]); setNext(r.nextCursor); } catch (e) { setError(e instanceof Error ? e.message : 'Failed to load'); }
  }, [next]);
  useEffect(() => { const t = setTimeout(first, 200); return () => clearTimeout(t); }, [first, ...deps]); // debounce typing in filters
  return { rows, hasMore: !!next, loading, error, reload: first, more };
}

export const LoadMore: React.FC<{ show: boolean; onClick: () => void }> = ({ show, onClick }) => show ? <div className="flex justify-center"><Button variant="outline" size="sm" onClick={onClick}>Load more</Button></div> : null;
