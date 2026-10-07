// Small shared building blocks for the new pages (same visual language as the existing Card/Button/Badge).
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Badge } from '../ui/badge';
import { STATUS_LABEL, statusTone, formatNgn } from '../../../packages/shared/src';
import type { DeliveryStatus } from '../../../packages/shared/src';

export { formatNgn };

export const inputCls =
  'w-full rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 text-xs text-white placeholder:text-slate-600 focus:border-emerald-500/60 focus:outline-none';

export const Field: React.FC<{ label: string; hint?: string; children: React.ReactNode }> = ({ label, hint, children }) => (
  <label className="block space-y-1">
    <span className="text-[11px] font-semibold text-slate-400">{label}</span>
    {children}
    {hint && <span className="block text-[10px] text-slate-500">{hint}</span>}
  </label>
);

const TONE_VARIANT = { neutral: 'secondary', progress: 'sky', success: 'emerald', warning: 'amber', danger: 'destructive' } as const;

export const StatusBadge: React.FC<{ status: DeliveryStatus }> = ({ status }) => (
  <Badge variant={TONE_VARIANT[statusTone(status)]}>{STATUS_LABEL[status] ?? status}</Badge>
);

export const Notice: React.FC<{ tone?: 'error' | 'ok' | 'info'; children: React.ReactNode }> = ({ tone = 'info', children }) => {
  const cls = tone === 'error' ? 'border-rose-500/30 bg-rose-500/10 text-rose-300' : tone === 'ok' ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300' : 'border-slate-700 bg-slate-900 text-slate-300';
  return <div className={`rounded-lg border px-3 py-2 text-[11px] ${cls}`}>{children}</div>;
};

export const timeAgo = (iso: string | null | undefined) => {
  if (!iso) return '—';
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return new Date(iso).toLocaleDateString('en-NG', { day: 'numeric', month: 'short' });
};

export const fmtTime = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString('en-NG', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—');

/** Runs `load` now and every `ms`; exposes loading/error/reload. Polling pauses while the tab is hidden. */
export function usePolling<T>(load: () => Promise<T>, ms = 0, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const alive = useRef(true);
  const loadRef = useRef(load);
  loadRef.current = load;
  const reload = useCallback(async () => {
    try { const d = await loadRef.current(); if (alive.current) { setData(d); setError(null); } }
    catch (e) { if (alive.current) setError(e instanceof Error ? e.message : 'Failed to load'); }
    finally { if (alive.current) setLoading(false); }
  }, []);
  useEffect(() => {
    alive.current = true;
    setLoading(true);
    reload();
    const t = ms > 0 ? setInterval(() => { if (!document.hidden) reload(); }, ms) : null;
    return () => { alive.current = false; if (t) clearInterval(t); };
  }, [ms, reload, ...deps]);
  return { data, error, loading, reload, setData };
}

export const Stars: React.FC<{ value: number; onChange?: (n: number) => void }> = ({ value, onChange }) => (
  <div className="flex gap-1">
    {[1, 2, 3, 4, 5].map((n) => (
      <button key={n} type="button" disabled={!onChange} onClick={() => onChange?.(n)} className={`text-lg leading-none ${n <= value ? 'text-amber-400' : 'text-slate-700'} ${onChange ? 'hover:text-amber-300' : ''}`} aria-label={`${n} star`}>★</button>
    ))}
  </div>
);
