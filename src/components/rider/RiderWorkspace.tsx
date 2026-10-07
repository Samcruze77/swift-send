// Rider workspace (web): go online/offline, receive and answer job offers, run the pickup -> delivery workflow,
// navigate, upload proof, complete with the recipient OTP, share live location, and see earnings and history.
// All state is server-side; this screen only calls the API (the server decides what a rider may do).
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { io, Socket } from 'socket.io-client';
import { Card, CardContent, CardHeader, CardTitle } from '../ui/card';
import { Button } from '../ui/button';
import { Badge } from '../ui/badge';
import { api, errText } from '../../services/sharedApi';
import { getTokens } from '../../services/session';
import { Field, Notice, StatusBadge, fmtTime, formatNgn, inputCls, usePolling } from '../common/ui';
import { isLive } from '../../../packages/shared/src';
import type { DeliveryDto, DeliveryStatus } from '../../../packages/shared/src';

const STEP: Partial<Record<DeliveryStatus, { label: string; hint: string }>> = {
  ARRIVED_AT_PICKUP: { label: "I've arrived at pickup", hint: 'Tell the sender you are here.' },
  PICKED_UP: { label: 'Confirm pickup', hint: 'Check the package, then confirm.' },
  IN_TRANSIT: { label: 'Start trip to recipient', hint: 'Navigate to the dropoff address.' },
  ARRIVED_AT_DESTINATION: { label: "I've arrived at the destination", hint: 'Ask the recipient for their 4-digit code.' },
};
const FORWARD: DeliveryStatus[] = ['ARRIVED_AT_PICKUP', 'PICKED_UP', 'IN_TRANSIT', 'ARRIVED_AT_DESTINATION'];

const mapsLink = (lat: number, lng: number) => `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}&travelmode=driving`;

const Countdown: React.FC<{ to: string }> = ({ to }) => {
  const [left, setLeft] = useState(Math.max(0, Math.floor((new Date(to).getTime() - Date.now()) / 1000)));
  useEffect(() => { const t = setInterval(() => setLeft(Math.max(0, Math.floor((new Date(to).getTime() - Date.now()) / 1000))), 1000); return () => clearInterval(t); }, [to]);
  return <span className={`font-mono ${left < 15 ? 'text-rose-400' : 'text-amber-300'}`}>{Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')}</span>;
};

export const RiderWorkspace: React.FC = () => {
  const { data: jobs, reload: reloadJobs, error } = usePolling(() => api.riderJobs(), 5000);
  const { data: me, reload: reloadMe } = usePolling(() => api.riderMe(), 20000);
  const { data: history, reload: reloadHistory } = usePolling(() => api.listDeliveries({ status: 'DELIVERED,RETURNED', limit: 10 }), 0);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'error' | 'ok'; text: string } | null>(null);
  const [otp, setOtp] = useState('');
  const [shareLocation, setShareLocation] = useState(true);
  const [gpsState, setGpsState] = useState<'off' | 'waiting' | 'sharing' | 'denied'>('off');
  const socketRef = useRef<Socket | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const online = jobs?.riderStatus === 'AVAILABLE_ONLINE' || jobs?.riderStatus === 'ON_DELIVERY';
  const active = jobs?.active?.[0];
  const offers = jobs?.offers ?? [];

  const refreshAll = useCallback(() => { reloadJobs(); reloadMe(); reloadHistory(); }, [reloadJobs, reloadMe, reloadHistory]);
  const act = async (fn: () => Promise<unknown>, ok?: string) => {
    setBusy(true); setMsg(null);
    try { await fn(); if (ok) setMsg({ tone: 'ok', text: ok }); refreshAll(); } catch (e) { setMsg({ tone: 'error', text: errText(e) }); } finally { setBusy(false); }
  };

  // Real-time: job offers are pushed; polling is the fallback.
  useEffect(() => {
    const s = io(window.location.origin, { auth: (cb) => cb({ token: getTokens()?.accessToken }), transports: ['websocket', 'polling'], reconnectionDelayMax: 5000 });
    socketRef.current = s;
    s.on('job:offer', () => { reloadJobs(); try { navigator.vibrate?.(200); } catch { /* not supported */ } });
    s.on('delivery:status', () => reloadJobs());
    const hb = setInterval(() => s.emit('rider:heartbeat', { batteryLevel: 100 }), 10000);
    return () => { clearInterval(hb); s.close(); socketRef.current = null; };
  }, []);

  // Live location while a job is active (only the assigned rider can publish; the server enforces it).
  useEffect(() => {
    if (!active || !isLive(active.canonicalStatus) || !shareLocation || !navigator.geolocation) { setGpsState('off'); return; }
    setGpsState('waiting');
    let last = 0;
    const id = navigator.geolocation.watchPosition(
      (p) => {
        const now = Date.now();
        if (now - last < 3000) return;
        last = now;
        setGpsState('sharing');
        socketRef.current?.emit('rider:location:update', { deliveryId: active.id, lat: p.coords.latitude, lng: p.coords.longitude, speedKmh: (p.coords.speed ?? 0) * 3.6, heading: p.coords.heading ?? 0, accuracyMeters: p.coords.accuracy });
      },
      () => setGpsState('denied'),
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 },
    );
    return () => navigator.geolocation.clearWatch(id);
  }, [active?.id, active?.canonicalStatus, shareLocation]);

  const toggleOnline = () => act(async () => {
    const r = await api.setAvailability(online ? 'OFFLINE' : 'AVAILABLE_ONLINE');
    setMsg({ tone: 'ok', text: r.status === 'OFFLINE' ? (r.releasedJob ? 'You are offline. Your unstarted job was released.' : 'You are offline.') : 'You are online. Jobs will be offered to you.' });
  });

  const uploadProof = async (file: File) => {
    if (!active) return;
    const dataUrl: string = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = () => rej(r.error); r.readAsDataURL(file); });
    const type = ['ARRIVED_AT_PICKUP', 'RIDER_ACCEPTED'].includes(active.canonicalStatus) || active.canonicalStatus === 'PICKED_UP' ? 'PICKUP_PHOTO' : 'DELIVERY_PHOTO';
    await act(() => api.uploadProof(active.id, { type, dataUrl }), 'Photo uploaded.');
  };

  const nextStep = active ? FORWARD.find((s) => active.allowedNextStatuses.includes(s)) : undefined;
  const target = active ? (['PICKED_UP', 'IN_TRANSIT', 'ARRIVED_AT_DESTINATION'].includes(active.canonicalStatus) ? { lat: active.dropoffLat, lng: active.dropoffLng, label: 'dropoff' } : { lat: active.pickupLat, lng: active.pickupLng, label: 'pickup' }) : null;
  const atDestination = active && ['IN_TRANSIT', 'ARRIVED_AT_DESTINATION'].includes(active.canonicalStatus);

  const askReason = (what: string) => { const r = window.prompt(`Reason for ${what}:`); return r && r.trim().length >= 3 ? r.trim() : null; };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800/80 pb-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-black text-white tracking-tight">Rider workspace</h1>
          <p className="text-xs text-slate-400 mt-0.5">{me ? `${me.name} · ${me.plateNumber} · ★ ${me.rating}` : 'Loading…'}</p>
        </div>
        <div className="flex items-center gap-3">
          <Badge variant={online ? 'emerald' : 'secondary'}>{jobs?.riderStatus === 'ON_DELIVERY' ? 'On a job' : online ? 'Online' : 'Offline'}</Badge>
          <Button variant={online ? 'outline' : 'emerald'} size="sm" disabled={busy || me?.isVerified === false} onClick={toggleOnline}>{online ? 'Go offline' : 'Go online'}</Button>
        </div>
      </div>

      {me && !me.isVerified && <Notice tone="info">Your documents are still being reviewed ({me.verificationStatus.replace(/_/g, ' ').toLowerCase()}). You can go online once an administrator approves you.</Notice>}
      {error && <Notice tone="error">{error}</Notice>}
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        {[['Today', me ? formatNgn(me.earnings.todayNgn) : '—', `${me?.earnings.todayCount ?? 0} deliveries`], ['This week', me ? formatNgn(me.earnings.weekNgn) : '—', `${me?.earnings.weekCount ?? 0} deliveries`], ['Wallet balance', me ? formatNgn(me.earnings.balanceNgn) : '—', 'available'], ['Completed', String(me?.completedTrips ?? '—'), `${me?.acceptanceRate ?? 100}% acceptance`]].map(([t, v, s]) => (
          <Card key={t}><CardContent className="p-4"><div className="text-[10px] uppercase tracking-wider text-slate-500">{t}</div><div className="mt-1 text-lg font-black text-white font-mono">{v}</div><div className="text-[10px] text-slate-500">{s}</div></CardContent></Card>
        ))}
      </div>

      {offers.map((o) => (
        <Card key={o.id} className="border-amber-500/40">
          <CardHeader><CardTitle>New job offer · respond in <Countdown to={o.assignment?.expiresAt ?? new Date(Date.now() + 60000).toISOString()} /></CardTitle></CardHeader>
          <CardContent className="p-4 space-y-3">
            <div className="text-xs text-slate-300"><b>{o.pickupZone}</b> → <b>{o.dropoffZone}</b> · {o.pricing.distanceKm} km · ~{o.pricing.estimatedMinutes} min</div>
            <div className="text-xs text-slate-400">Pickup: {o.pickupAddress}</div>
            <div className="text-xs text-slate-400">Dropoff: {o.dropoffAddress}</div>
            <div className="flex items-center justify-between">
              <div className="font-mono text-lg font-black text-emerald-400">{formatNgn(o.pricing.riderPayoutNgn)}</div>
              <div className="flex gap-2">
                <Button variant="outline" size="sm" disabled={busy} onClick={() => act(() => api.rejectJob(o.id), 'Offer declined.')}>Decline</Button>
                <Button variant="emerald" size="sm" disabled={busy} onClick={() => act(() => api.acceptJob(o.id), 'Job accepted. Head to the pickup point.')}>Accept job</Button>
              </div>
            </div>
          </CardContent>
        </Card>
      ))}

      {active && (
        <Card className="border-emerald-500/40">
          <CardHeader><div className="flex items-center justify-between"><CardTitle>Current job · {active.trackingNumber}</CardTitle><StatusBadge status={active.canonicalStatus} /></div></CardHeader>
          <CardContent className="p-4 space-y-3">
            <div className="grid sm:grid-cols-2 gap-3 text-xs">
              <div className="rounded-lg border border-slate-800 p-3"><div className="text-[10px] uppercase text-slate-500">Pickup</div><div className="text-slate-200 mt-1">{active.pickupAddress}</div><div className="text-slate-400 mt-1">{active.pickupSenderName} · <a className="text-emerald-400" href={`tel:${active.pickupSenderPhone}`}>{active.pickupSenderPhone}</a></div></div>
              <div className="rounded-lg border border-slate-800 p-3"><div className="text-[10px] uppercase text-slate-500">Dropoff</div><div className="text-slate-200 mt-1">{active.dropoffAddress}</div><div className="text-slate-400 mt-1">{active.dropoffReceiverName} · <a className="text-emerald-400" href={`tel:${active.dropoffReceiverPhone}`}>{active.dropoffReceiverPhone}</a></div></div>
            </div>
            <div className="text-xs text-slate-400">{active.description} · {active.weightKg} kg{active.isFragile ? ' · FRAGILE' : ''} · you earn <b className="text-emerald-400">{formatNgn(active.pricing.riderPayoutNgn)}</b></div>

            <div className="flex flex-wrap items-center gap-2">
              {target && <a href={mapsLink(target.lat, target.lng)} target="_blank" rel="noreferrer"><Button variant="outline" size="sm">Navigate to {target.label}</Button></a>}
              <span className="text-[10px] text-slate-500">Location sharing: {gpsState === 'sharing' ? 'live' : gpsState === 'waiting' ? 'waiting for GPS…' : gpsState === 'denied' ? 'permission denied' : 'off'}</span>
              <label className="text-[10px] text-slate-400 flex items-center gap-1"><input type="checkbox" checked={shareLocation} onChange={(e) => setShareLocation(e.target.checked)} /> share live location</label>
            </div>

            {active.canonicalStatus === 'RIDER_ACCEPTED' && <div className="text-xs text-slate-400">Head to the pickup point, then confirm arrival.</div>}
            {nextStep && STEP[nextStep] && (
              <div className="space-y-1"><Button variant="emerald" disabled={busy} className="w-full" onClick={() => act(() => api.setStatus(active.id, nextStep))}>{STEP[nextStep]!.label}</Button><div className="text-[10px] text-slate-500 text-center">{STEP[nextStep]!.hint}</div></div>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp" capture="environment" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) uploadProof(f); e.target.value = ''; }} />
              <Button variant="outline" size="sm" disabled={busy} onClick={() => fileRef.current?.click()}>Upload proof photo</Button>
              {['RIDER_ACCEPTED', 'ARRIVED_AT_PICKUP'].includes(active.canonicalStatus) && active.allowedNextStatuses.includes('SEARCHING_FOR_RIDER') && (
                <Button variant="ghost" size="sm" disabled={busy} onClick={() => { const r = askReason('withdrawing from this job'); if (r) act(() => api.setStatus(active.id, 'SEARCHING_FOR_RIDER', r), 'Job released.'); }}>Withdraw from job</Button>
              )}
              {['IN_TRANSIT', 'ARRIVED_AT_DESTINATION', 'ARRIVED_AT_PICKUP'].includes(active.canonicalStatus) && active.allowedNextStatuses.includes('FAILED') && (
                <Button variant="ghost" size="sm" disabled={busy} onClick={() => { const r = askReason('the failed delivery'); if (r) act(() => api.setStatus(active.id, 'FAILED', r)); }}>Report failed</Button>
              )}
              {active.canonicalStatus === 'ARRIVED_AT_DESTINATION' && active.allowedNextStatuses.includes('RETURN_REQUIRED') && (
                <Button variant="ghost" size="sm" disabled={busy} onClick={() => { const r = askReason('returning the package'); if (r) act(() => api.setStatus(active.id, 'RETURN_REQUIRED', r)); }}>Recipient refused / return</Button>
              )}
              {['RETURN_REQUIRED', 'FAILED'].includes(active.canonicalStatus) && active.allowedNextStatuses.includes('RETURNED') && (
                <Button variant="emerald" size="sm" disabled={busy} onClick={() => { const r = askReason('returning the package (e.g. handed back to sender)'); if (r) act(() => api.setStatus(active.id, 'RETURNED', r), 'Return confirmed.'); }}>Confirm returned to sender</Button>
              )}
            </div>

            {atDestination && (
              <div className="rounded-lg border border-slate-800 p-3 space-y-2">
                <Field label="Recipient's 4-digit code" hint="Only the recipient has it. Never ask the sender for it."><input className={`${inputCls} font-mono text-lg tracking-[0.4em] text-center`} inputMode="numeric" maxLength={4} value={otp} onChange={(e) => setOtp(e.target.value.replace(/\D/g, ''))} placeholder="••••" /></Field>
                <Button variant="emerald" className="w-full" disabled={busy || otp.length !== 4} onClick={() => act(async () => { await api.verifyOtp(active.id, otp); setOtp(''); }, 'Delivery completed. Your earnings were credited.')}>Complete delivery</Button>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {!active && offers.length === 0 && (
        <Card><CardContent className="p-8 text-center text-xs text-slate-400">{online ? 'You are online. New jobs appear here the moment dispatch offers one.' : 'You are offline. Go online to receive jobs.'}</CardContent></Card>
      )}

      <div className="grid lg:grid-cols-2 gap-4">
        <Card><CardHeader><CardTitle>Recent earnings</CardTitle></CardHeader><CardContent className="p-0">
          <table className="w-full text-xs"><tbody>
            {(me?.earnings.recent ?? []).map((r) => (<tr key={r.id} className="border-b border-slate-900"><td className="p-3 font-mono text-slate-300">{r.trackingNumber ?? '—'}</td><td className="p-3 text-slate-500">{fmtTime(r.at)}</td><td className="p-3 text-right font-mono text-emerald-400">+{formatNgn(r.amountNgn)}</td></tr>))}
            {(me?.earnings.recent ?? []).length === 0 && <tr><td className="p-6 text-center text-slate-500">No earnings yet.</td></tr>}
          </tbody></table></CardContent></Card>
        <Card><CardHeader><CardTitle>Completed deliveries</CardTitle></CardHeader><CardContent className="p-0">
          <table className="w-full text-xs"><tbody>
            {(history?.data ?? []).map((d) => (<tr key={d.id} className="border-b border-slate-900"><td className="p-3 font-mono text-slate-300">{d.trackingNumber}</td><td className="p-3 text-slate-400">{d.dropoffZone}</td><td className="p-3"><StatusBadge status={d.canonicalStatus} /></td></tr>))}
            {(history?.data ?? []).length === 0 && <tr><td className="p-6 text-center text-slate-500">Nothing completed yet.</td></tr>}
          </tbody></table></CardContent></Card>
      </div>
    </div>
  );
};
