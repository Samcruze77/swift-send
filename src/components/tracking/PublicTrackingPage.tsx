// Public recipient tracking page (/track/<code>). No sign-in. The server returns deliberately minimal data.
import React from 'react';
import { Card, CardContent } from '../ui/card';
import { api } from '../../services/sharedApi';
import { Notice, fmtTime, StatusBadge, usePolling } from '../common/ui';
import { statusLabel } from '../../../packages/shared/src';

export const PublicTrackingPage: React.FC<{ code: string }> = ({ code }) => {
  const { data, error, loading } = usePolling(() => api.publicTracking(code), 8000, [code]);
  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col items-center p-6">
      <div className="mt-8 mb-6 text-center"><div className="text-2xl font-black tracking-tight">SwiftSend</div><div className="text-xs text-slate-400">Delivery tracking</div></div>
      <div className="w-full max-w-md space-y-4">
        {loading && !data && <div className="text-center text-xs text-slate-500">Loading…</div>}
        {error && !data && <Notice tone="error">We could not find that delivery. Check the link you were sent.</Notice>}
        {data && (
          <Card><CardContent className="p-5 space-y-4">
            <div className="flex items-center justify-between"><div className="font-mono text-sm font-bold">{data.trackingNumber}</div><StatusBadge status={data.status} /></div>
            <div className="text-lg font-black text-white">{statusLabel(data.status, 'receiver')}</div>
            <div className="text-xs text-slate-400">{data.pickupZone} → {data.dropoffZone}</div>
            {data.rider && <div className="text-xs text-slate-300">Your rider: <b>{data.rider.firstName}</b>{data.location ? (data.locationStale ? ' · location out of date' : ` · about ${data.etaMinutes} min away`) : ''}</div>}
            {data.location && <a className="text-xs text-emerald-400 hover:underline" target="_blank" rel="noreferrer" href={`https://www.google.com/maps?q=${data.location.lat},${data.location.lng}`}>See approximate rider position</a>}
            <ol className="space-y-2 border-t border-slate-800 pt-3">
              {data.history.map((h, i, a) => (<li key={i} className="flex gap-2 text-xs"><span className={`mt-1 h-2 w-2 rounded-full ${i === a.length - 1 ? 'bg-emerald-400' : 'bg-slate-600'}`} /><div><div className={i === a.length - 1 ? 'text-white font-semibold' : 'text-slate-300'}>{h.label}</div><div className="text-[10px] text-slate-500">{fmtTime(h.at)}</div></div></li>))}
            </ol>
            <div className="rounded-lg bg-slate-900 p-3 text-[11px] text-slate-400">Have your 4-digit handover code ready. Only give it to the rider when you are holding your package.</div>
          </CardContent></Card>
        )}
      </div>
    </div>
  );
};
