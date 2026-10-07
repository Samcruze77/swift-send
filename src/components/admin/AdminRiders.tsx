import React, { useState } from 'react';
import { Button } from '../ui/button';
import { api, errText } from '../../services/sharedApi';
import { Notice, fmtTime, formatNgn, timeAgo, usePolling } from '../common/ui';
import { Drawer, FilterBar, KV, LoadMore, PageHeader, ReasonDialog, Section, Select, Stat, StateBadge, Table, Td, TextFilter, Tr, useCursorList } from './adminUi';
import { can } from '../../../packages/shared/src';
import type { AdminMe } from '../../../packages/shared/src';

/** Live dispatch board: what is waiting, which offers are open, and fleet availability. Assignment itself is done from the delivery. */
export const AdminDispatch: React.FC<{ openDelivery: (id: string) => void }> = ({ openDelivery }) => {
  const { data: b, error } = usePolling(() => api.dispatchBoard(), 4000);
  if (error && !b) return <Notice tone="error">{error}</Notice>;
  if (!b) return <div className="text-xs text-slate-500">Loading…</div>;
  return (
    <div className="space-y-4">
      <PageHeader title="Live dispatch" subtitle="Deliveries waiting for a rider and offers awaiting an answer. Refreshes every 4 seconds." />
      <div className="grid grid-cols-3 gap-3"><Stat label="Riders online" value={b.riders.online} tone="good" /><Stat label="On a job" value={b.riders.busy} /><Stat label="Offline" value={b.riders.offline} /></div>
      <h2 className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Waiting for a rider ({b.searching.length})</h2>
      <Table head={['Tracking', 'Route', 'Waiting since', 'Attempts']} isEmpty={b.searching.length === 0} empty="Nothing waiting. Every paid delivery has a rider.">
        {b.searching.map((s) => <Tr key={s.id} onClick={() => openDelivery(s.id)}><Td className="font-mono text-slate-100">{s.trackingNumber}</Td><Td>{s.pickupZoneName} → {s.dropoffZoneName}</Td><Td>{fmtTime(s.searchStartedAt)} ({timeAgo(s.searchStartedAt)})</Td><Td>{s.dispatchAttempts}</Td></Tr>)}
      </Table>
      <h2 className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Offers awaiting an answer ({b.offered.length})</h2>
      <Table head={['Tracking', 'Rider', 'Attempt', 'Expires']} isEmpty={b.offered.length === 0} empty="No open offers.">
        {b.offered.map((o) => <Tr key={o.assignmentId} onClick={() => openDelivery(o.deliveryId)}><Td className="font-mono text-slate-100">{o.trackingNumber}</Td><Td>{o.riderName}</Td><Td>{o.attempt}</Td><Td>{fmtTime(o.expiresAt)}</Td></Tr>)}
      </Table>
    </div>
  );
};

export const AdminRiders: React.FC<{ me: AdminMe; openDelivery: (id: string) => void }> = ({ me, openDelivery }) => {
  const [q, setQ] = useState(''); const [status, setStatus] = useState(''); const [verification, setVerification] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const list = useCursorList((cursor) => api.adminRiders({ q: q || undefined, status: status || undefined, verification: verification || undefined, cursor, limit: 25 }), [q, status, verification]);
  return (
    <div className="space-y-4">
      <PageHeader title="Riders" subtitle="Availability, account state, active job and last-seen information." />
      <FilterBar>
        <TextFilter value={q} onChange={setQ} placeholder="Name, code, plate, phone, email…" />
        <Select label="Status" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">All</option>{['AVAILABLE_ONLINE', 'ON_DELIVERY', 'OFFLINE', 'ON_BREAK', 'SUSPENDED', 'DEACTIVATED'].map((s) => <option key={s} value={s}>{s.toLowerCase().replace(/_/g, ' ')}</option>)}</Select>
        <Select label="Verification" value={verification} onChange={(e) => setVerification(e.target.value)}><option value="">All</option>{['APPROVED', 'UNDER_REVIEW', 'PENDING_SUBMISSION', 'REJECTED', 'SUSPENDED'].map((s) => <option key={s} value={s}>{s.toLowerCase().replace(/_/g, ' ')}</option>)}</Select>
      </FilterBar>
      {list.error && <Notice tone="error">{list.error}</Notice>}
      <Table head={['Rider', 'Status', 'Verification', 'Account', 'Active job', 'Last seen', 'Rating / trips']} isEmpty={!list.loading && list.rows.length === 0} empty="No riders match.">
        {list.rows.map((r) => (
          <Tr key={r.id} onClick={() => setOpen(r.id)}>
            <Td><div className="text-slate-100">{r.name}</div><div className="text-[10px] text-slate-500">{r.code} · {r.plate}</div></Td>
            <Td><StateBadge value={r.status} /></Td><Td><StateBadge value={r.verificationStatus} /></Td><Td>{r.accountActive ? <StateBadge value="ACTIVE" /> : <StateBadge value="SUSPENDED" />}</Td>
            <Td>{r.activeDelivery ? <button className="font-mono text-emerald-400 hover:underline" onClick={(e) => { e.stopPropagation(); openDelivery(r.activeDelivery!.id); }}>{r.activeDelivery.trackingNumber}</button> : '—'}</Td>
            <Td className="whitespace-nowrap text-slate-400">{timeAgo(r.lastSeenAt)}</Td><Td>{r.rating.toFixed(1)} · {r.totalTrips}</Td>
          </Tr>
        ))}
      </Table>
      <LoadMore show={list.hasMore} onClick={list.more} />
      {open && <RiderDrawer id={open} me={me} onClose={() => setOpen(null)} onChanged={list.reload} openDelivery={(id) => { setOpen(null); openDelivery(id); }} />}
    </div>
  );
};

const RiderDrawer: React.FC<{ id: string; me: AdminMe; onClose: () => void; onChanged: () => void; openDelivery: (id: string) => void }> = ({ id, me, onClose, onChanged, openDelivery }) => {
  const { data: r, error, reload } = usePolling(() => api.adminRider(id), 10000, [id]);
  const [msg, setMsg] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [dialog, setDialog] = useState<null | 'offline' | 'suspend'>(null);
  const done = async (text: string) => { setMsg({ tone: 'ok', text }); await reload(); onChanged(); };
  const act = async (fn: () => Promise<unknown>, text: string) => { setMsg(null); try { await fn(); await done(text); } catch (e) { setMsg({ tone: 'error', text: errText(e) }); } };
  return (
    <Drawer title={r ? `${r.account.name} (${r.code})` : 'Rider'} onClose={onClose}>
      {error && !r && <Notice tone="error">{error}</Notice>}
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
      {!r ? <div className="text-xs text-slate-500">Loading…</div> : (
        <>
          <div className="flex flex-wrap gap-2"><StateBadge value={r.status} /><StateBadge value={r.verificationStatus} />{r.account.active ? <StateBadge value="ACTIVE" /> : <StateBadge value="SUSPENDED" />}</div>
          <Section title="Account"><KV label="Email">{r.account.email}</KV><KV label="Phone">{r.account.phone}</KV><KV label="Last sign-in">{fmtTime(r.account.lastLoginAt)}</KV><KV label="Joined">{fmtTime(r.account.createdAt)}</KV></Section>
          <Section title="Vehicle and documents">
            <KV label="Vehicle">{r.vehicle.type.toLowerCase().replace(/_/g, ' ')} · {r.vehicle.model} · {r.vehicle.plate}</KV>
            <KV label="Driver's licence">{r.documents.driversLicense ? 'on file' : 'missing'}{r.documents.licenseExpiry ? ` · expires ${fmtTime(r.documents.licenseExpiry)}` : ''}</KV>
            <KV label="Rider card">{r.documents.riderCard ? 'on file' : 'missing'}</KV><KV label="Insurance">{r.documents.insurance ? 'on file' : 'missing'}{r.documents.insuranceExpiry ? ` · expires ${fmtTime(r.documents.insuranceExpiry)}` : ''}</KV>
            <p className="text-[10px] text-slate-600">Identity numbers and document files are never shown in this portal.</p>
          </Section>
          <Section title="Telemetry (as last reported by the rider's app)">
            <KV label="Last seen">{fmtTime(r.telemetry.lastSeenAt)} ({timeAgo(r.telemetry.lastSeenAt)})</KV>
            <KV label="Last position">{r.telemetry.location ? `${r.telemetry.location.lat.toFixed(4)}, ${r.telemetry.location.lng.toFixed(4)} · ${timeAgo(r.telemetry.lastLocationAt)}` : 'unknown'}</KV>
            <KV label="Battery">{r.telemetry.battery != null ? `${r.telemetry.battery}%` : '—'}</KV>
          </Section>
          <Section title="Performance"><KV label="Rating">{r.performance.rating.toFixed(2)}</KV><KV label="Trips">{r.performance.completedTrips} completed / {r.performance.totalTrips} total / {r.performance.cancelledTrips} cancelled</KV><KV label="Acceptance / on-time">{Math.round(r.performance.acceptanceRate)}% / {Math.round(r.performance.onTimeRate)}%</KV>{r.walletBalanceNgn !== null && <KV label="Earnings balance">{formatNgn(r.walletBalanceNgn)}</KV>}</Section>
          <Section title="Recent deliveries">{r.recentDeliveries.length === 0 ? <p className="text-[11px] text-slate-500">None.</p> : r.recentDeliveries.map((d) => <div key={d.id} className="text-[11px] text-slate-400"><button className="font-mono text-emerald-400 hover:underline" onClick={() => openDelivery(d.id)}>{d.trackingNumber}</button> <StateBadge value={d.status} /> {fmtTime(d.createdAt)}</div>)}</Section>
          <Section title="Recent offers">{r.recentOffers.length === 0 ? <p className="text-[11px] text-slate-500">None.</p> : r.recentOffers.map((o) => <div key={o.id} className="text-[11px] text-slate-400">{o.trackingNumber} <StateBadge value={o.status} /> {o.reason ?? ''} · {fmtTime(o.offeredAt)}</div>)}</Section>
          <Section title="Actions">
            <div className="flex flex-wrap gap-2">
              {(can(me, 'rider:manage') || can(me, 'dispatch:manage')) && r.status !== 'OFFLINE' && <Button size="sm" variant="outline" onClick={() => setDialog('offline')}>Force offline</Button>}
              {can(me, 'rider:manage') && r.verificationStatus !== 'APPROVED' && <Button size="sm" variant="emerald" onClick={() => act(() => api.setRiderVerification(id, 'APPROVED'), 'Rider approved.')}>Approve</Button>}
              {can(me, 'rider:manage') && r.verificationStatus === 'APPROVED' && <Button size="sm" variant="outline" onClick={() => act(() => api.setRiderVerification(id, 'SUSPENDED'), 'Verification suspended.')}>Suspend verification</Button>}
              {can(me, 'rider:manage') && r.verificationStatus !== 'REJECTED' && <Button size="sm" variant="outline" onClick={() => act(() => api.setRiderVerification(id, 'REJECTED'), 'Rider rejected.')}>Reject</Button>}
              {can(me, 'customer:manage') && <Button size="sm" variant={r.account.active ? 'destructive' : 'emerald'} onClick={() => setDialog('suspend')}>{r.account.active ? 'Deactivate account' : 'Reactivate account'}</Button>}
            </div>
            <p className="text-[10px] text-slate-500">A rider carrying a parcel cannot be forced offline: resolve the delivery first. Every action is audited under your name.</p>
          </Section>
        </>
      )}
      {dialog === 'offline' && <ReasonDialog title="Force rider offline" description="Releases any job the rider has not picked up so it can be reassigned. The rider must go online again themselves." confirmLabel="Force offline" onCancel={() => setDialog(null)} onConfirm={async (reason) => { await api.forceRiderOffline(id, reason); setDialog(null); await done('Rider is now offline.'); }} />}
      {dialog === 'suspend' && r && <ReasonDialog title={r.account.active ? 'Deactivate rider account' : 'Reactivate rider account'} description={r.account.active ? 'Signs the rider out everywhere and releases any unstarted job.' : 'The rider can sign in again.'} confirmLabel="Confirm" danger={r.account.active} noReason onCancel={() => setDialog(null)} onConfirm={async () => { await api.setUserActive(r.account.userId, !r.account.active); setDialog(null); await done(r.account.active ? 'Account deactivated.' : 'Account reactivated.'); }} />}
    </Drawer>
  );
};
