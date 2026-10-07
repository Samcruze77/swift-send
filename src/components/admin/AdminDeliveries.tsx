import React, { useEffect, useState } from 'react';
import { Button } from '../ui/button';
import { api, errText } from '../../services/sharedApi';
import { Notice, StatusBadge, fmtTime, formatNgn, usePolling } from '../common/ui';
import { Drawer, FilterBar, KV, LoadMore, PageHeader, ReasonDialog, Section, Select, StateBadge, Table, Td, TextFilter, Tr, useCursorList } from './adminUi';
import { STATUS_LABEL } from '../../../packages/shared/src';
import type { AdminDeliveryDetail as AdminDeliveryView, DeliveryStatus, FleetRider } from '../../../packages/shared/src';

const STATUSES: DeliveryStatus[] = ['PAYMENT_PENDING', 'SEARCHING_FOR_RIDER', 'RIDER_ASSIGNED', 'RIDER_ACCEPTED', 'ARRIVED_AT_PICKUP', 'PICKED_UP', 'IN_TRANSIT', 'ARRIVED_AT_DESTINATION', 'DELIVERED', 'CANCELLED', 'FAILED', 'RETURN_REQUIRED', 'RETURNED', 'DISPUTED'];

export const AdminDeliveries: React.FC<{ openId?: string | null; onOpen: (id: string | null) => void; initialFilters?: { riderId?: string; businessId?: string; customerId?: string } }> = ({ openId, onOpen, initialFilters }) => {
  const [q, setQ] = useState(''); const [status, setStatus] = useState(''); const [source, setSource] = useState(''); const [pay, setPay] = useState('');
  const list = useCursorList((cursor) => api.adminDeliveries({ q: q || undefined, status: status || undefined, source: source || undefined, paymentStatus: pay || undefined, ...initialFilters, cursor, limit: 25 }), [q, status, source, pay]);
  return (
    <div className="space-y-4">
      <PageHeader title="Deliveries" subtitle="Search and filter every delivery on the platform." />
      <FilterBar>
        <TextFilter value={q} onChange={setQ} placeholder="Tracking no., customer, business, rider, receiver…" />
        <Select label="Status" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">All</option>{STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}</Select>
        <Select label="Source" value={source} onChange={(e) => setSource(e.target.value)}><option value="">All</option><option value="WEB">Web</option><option value="MOBILE">Mobile</option><option value="API">Merchant API</option></Select>
        <Select label="Payment" value={pay} onChange={(e) => setPay(e.target.value)}><option value="">All</option>{['UNPAID', 'PENDING', 'HELD_IN_ESCROW', 'RELEASED_TO_RIDER', 'REFUND_PENDING', 'REFUNDED_TO_MERCHANT', 'FAILED'].map((s) => <option key={s} value={s}>{s.toLowerCase().replace(/_/g, ' ')}</option>)}</Select>
      </FilterBar>
      {list.error && <Notice tone="error">{list.error}</Notice>}
      <Table head={['Tracking', 'Status', 'Payment', 'Customer / business', 'Rider', 'Route', 'Created']} isEmpty={!list.loading && list.rows.length === 0} empty="No deliveries match.">
        {list.rows.map((d) => (
          <Tr key={d.id} onClick={() => onOpen(d.id)}>
            <Td className="font-mono text-slate-100 whitespace-nowrap">{d.trackingNumber}{d.source !== 'WEB' && <span className="ml-1 text-[9px] text-slate-500">{d.source}</span>}</Td>
            <Td><StatusBadge status={d.status} /></Td><Td><StateBadge value={d.paymentStatus} /></Td>
            <Td>{d.customer?.name ?? d.business?.name ?? '—'}</Td><Td>{d.rider ? `${d.rider.name} (${d.rider.code})` : '—'}</Td>
            <Td className="text-slate-400">{d.pickupZone} → {d.dropoffZone}</Td><Td className="text-slate-500 whitespace-nowrap">{fmtTime(d.createdAt)}</Td>
          </Tr>
        ))}
      </Table>
      <LoadMore show={list.hasMore} onClick={list.more} />
      {openId && <AdminDeliveryDetail id={openId} onClose={() => onOpen(null)} onChanged={list.reload} />}
    </div>
  );
};

export const AdminDeliveryDetail: React.FC<{ id: string; onClose: () => void; onChanged?: () => void }> = ({ id, onClose, onChanged }) => {
  const { data: v, error, reload } = usePolling<AdminDeliveryView>(() => api.adminDelivery(id), 8000, [id]);
  const [msg, setMsg] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [dialog, setDialog] = useState<null | { kind: 'status'; to: DeliveryStatus } | { kind: 'otp' }>(null);
  const [fleet, setFleet] = useState<FleetRider[]>([]); const [pick, setPick] = useState('');
  const [proofUrls, setProofUrls] = useState<Record<string, string>>({});

  useEffect(() => { if (v?.actions.assign) api.fleet().then((f) => setFleet(f.filter((r) => r.status === 'AVAILABLE_ONLINE' && r.isVerified))).catch(() => {}); }, [v?.actions.assign]);
  // proof photos are fetched through the authenticated, audited API route and shown from a local object URL (never a public URL)
  useEffect(() => {
    let dead = false; const made: string[] = [];
    (async () => { for (const p of v?.proofs ?? []) { if (p.id in proofUrls) continue; try { const u = URL.createObjectURL(await api.proofBlob(id, p.id)); made.push(u); if (!dead) setProofUrls((x) => ({ ...x, [p.id]: u })); } catch { if (!dead) setProofUrls((x) => ({ ...x, [p.id]: '' })); /* not permitted, or the file is gone */ } } })();
    return () => { dead = true; };
  }, [v?.proofs.length]);
  useEffect(() => () => { Object.values(proofUrls).forEach(URL.revokeObjectURL); }, []);

  const run = async (fn: () => Promise<unknown>, ok: string) => { setMsg(null); try { await fn(); setMsg({ tone: 'ok', text: ok }); await reload(); onChanged?.(); } catch (e) { setMsg({ tone: 'error', text: errText(e) }); } };

  return (
    <Drawer title={v ? `Delivery ${v.delivery.trackingNumber}` : 'Delivery'} onClose={onClose}>
      {error && !v && <Notice tone="error">{error}</Notice>}
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
      {!v ? <div className="text-xs text-slate-500">Loading…</div> : (
        <>
          <div className="flex flex-wrap items-center gap-2"><StatusBadge status={v.delivery.canonicalStatus} /><StateBadge value={v.paymentState.paymentStatus} /><span className="text-[11px] text-slate-500">via {v.delivery.source}{v.delivery.externalReference ? ` · ref ${v.delivery.externalReference}` : ''}</span></div>
          {(v.failureReason || v.cancellationReason) && <Notice tone="error">{v.failureReason ?? v.cancellationReason}</Notice>}

          <Section title="Parties">
            <KV label="Owner">{v.owner ? `${v.owner.name} (${v.owner.type.toLowerCase()})` : '—'}</KV>
            {v.owner && <><KV label="Contact">{v.owner.email} · {v.owner.phone}</KV></>}
            <KV label="Rider">{v.rider ? `${v.rider.name} · ${v.rider.code} · ${v.rider.plate}` : 'not assigned'}</KV>
            {v.rider && <KV label="Rider state">{v.rider.status.toLowerCase().replace(/_/g, ' ')} · last seen {fmtTime(v.rider.lastSeenAt)}{v.rider.accountActive ? '' : ' · ACCOUNT SUSPENDED'}</KV>}
            <KV label="Receiver">{v.delivery.dropoffReceiverName} · {v.delivery.dropoffReceiverPhone}</KV>
            <KV label="Pickup">{v.delivery.pickupAddress}</KV><KV label="Drop-off">{v.delivery.dropoffAddress}</KV>
          </Section>

          <Section title="Timeline">
            {Object.entries(v.timestamps).filter(([, t]) => t).map(([k, t]) => <KV key={k} label={k.replace(/At$/, '').replace(/([A-Z])/g, ' $1').toLowerCase()}>{fmtTime(t)}</KV>)}
            <div className="pt-2 space-y-1">{v.history.map((m, i) => <div key={i} className="text-[11px] text-slate-400">{fmtTime(m.at)} · <span className="text-slate-200">{m.label}</span> · {m.byName ?? m.byRole ?? 'system'}{m.note ? ` · ${m.note}` : ''}</div>)}</div>
          </Section>

          <Section title="Payment (from the payment ledger, which changes only on provider confirmation)">
            {v.payments === null ? <p className="text-[11px] text-slate-500">Your role cannot view payment records. State: {v.paymentState.paymentStatus.toLowerCase().replace(/_/g, ' ')} ({v.paymentState.gateway.toLowerCase().replace(/_/g, ' ')}).</p>
              : v.payments.length === 0 ? <p className="text-[11px] text-slate-500">No provider payment (paid from wallet or unpaid).</p>
              : v.payments.map((p) => (
                <div key={p.reference} className="rounded-lg border border-slate-800 p-2 space-y-1">
                  <div className="flex flex-wrap items-center gap-2 text-xs"><span className="font-mono text-slate-200">{p.reference}</span><StateBadge value={p.status} /><span className="text-slate-400">{formatNgn(p.amountNgn)}{p.refundedNgn ? ` · refunded ${formatNgn(p.refundedNgn)}` : ''}</span></div>
                  {p.failureReason && <div className="text-[11px] text-rose-300">{p.failureReason}</div>}
                  {p.refunds.map((r) => <div key={r.reference} className="text-[11px] text-slate-400"><StateBadge value={r.status} /> refund {formatNgn(r.amountNgn)} · {r.reason}</div>)}
                </div>))}
          </Section>

          <Section title={`Dispatch history (${v.dispatchAttempts} attempts)`}>
            {v.assignments.length === 0 && <p className="text-[11px] text-slate-500">No offers yet.</p>}
            {v.assignments.map((a) => <div key={a.id} className="text-[11px] text-slate-400">#{a.attempt} {a.riderName} ({a.riderCode}) · <StateBadge value={a.status} /> {a.reason ?? ''} · {fmtTime(a.offeredAt)}</div>)}
          </Section>

          <Section title="Proof of delivery">
            {v.proofs.length === 0 && <p className="text-[11px] text-slate-500">No proof uploaded.</p>}
            <div className="grid grid-cols-2 gap-2">{v.proofs.map((p) => <div key={p.id} className="space-y-1"><div className="text-[10px] text-slate-500">{p.type.replace(/_/g, ' ').toLowerCase()} · {fmtTime(p.createdAt)}</div>{proofUrls[p.id] ? <img src={proofUrls[p.id]} alt={p.type} className="rounded-lg border border-slate-800 w-full" /> : <div className="h-24 rounded-lg border border-slate-800 text-[10px] text-slate-600 flex items-center justify-center">{p.id in proofUrls ? 'file unavailable' : 'loading…'}</div>}</div>)}</div>
            {v.proofs.length > 0 && <p className="text-[10px] text-slate-600">Opening a proof photo is recorded in the audit log.</p>}
          </Section>

          {v.disputes.length > 0 && <Section title="Disputes">{v.disputes.map((d) => <div key={d.id} className="text-[11px] text-slate-300"><StateBadge value={d.status} /> {d.reason}</div>)}</Section>}
          {v.messages && <Section title="Notifications sent about this delivery">{v.messages.length === 0 ? <p className="text-[11px] text-slate-500">None recorded.</p> : v.messages.map((m) => <div key={m.id} className="text-[11px] text-slate-400"><StateBadge value={m.status} /> {m.channel.toLowerCase()} · {m.template} · {m.attempts} attempt(s){m.lastError ? ` · ${m.lastError}` : ''}</div>)}</Section>}

          <Section title="Administrative actions">
            <p className="text-[10px] text-slate-500">Every action goes through the delivery engine, is checked again by the server, and is attributed to you in the audit log.</p>
            {v.actions.changeStatus.length === 0 && !v.actions.assign && !v.actions.resetOtp && <p className="text-[11px] text-slate-500">Your role has no actions on deliveries.</p>}
            <div className="flex flex-wrap gap-2">
              {v.actions.changeStatus.map((s) => <Button key={s} size="sm" variant={s === 'CANCELLED' || s === 'FAILED' ? 'destructive' : 'outline'} onClick={() => setDialog({ kind: 'status', to: s })}>Move to: {STATUS_LABEL[s]}</Button>)}
              {v.actions.resetOtp && <Button size="sm" variant="outline" onClick={() => setDialog({ kind: 'otp' })}>Reset handover code</Button>}
            </div>
            {v.actions.assign && (
              <div className="flex flex-wrap items-end gap-2 pt-2">
                <Select label="Assign a rider" value={pick} onChange={(e) => setPick(e.target.value)}><option value="">Automatic (best available)</option>{fleet.map((r) => <option key={r.id} value={r.id}>{r.name} · {r.plateNumber}</option>)}</Select>
                <Button size="sm" variant="emerald" onClick={() => run(() => api.assign(id, pick || undefined), 'Dispatch requested.')}>Assign</Button>
              </div>
            )}
            {v.actions.refund && v.payments?.some((p) => ['SUCCESS', 'PARTIALLY_REFUNDED'].includes(p.status)) && <p className="text-[11px] text-slate-500">Refunds are issued from Payments → select the payment.</p>}
          </Section>
        </>
      )}
      {dialog?.kind === 'status' && <ReasonDialog title={`Move delivery to "${STATUS_LABEL[dialog.to]}"`} description="The delivery engine validates the transition; invalid moves are refused. Funds follow the platform policy for the new state." confirmLabel="Confirm" danger={dialog.to === 'CANCELLED' || dialog.to === 'FAILED'} onCancel={() => setDialog(null)} onConfirm={async (reason) => { await api.setStatus(id, dialog.to, reason); setDialog(null); setMsg({ tone: 'ok', text: `Moved to ${STATUS_LABEL[dialog.to]}.` }); await reload(); onChanged?.(); }} />}
      {dialog?.kind === 'otp' && <ReasonDialog title="Reset the handover code" description="Invalidates the current code and clears the lockout. The customer sees the new code; you will not." confirmLabel="Reset code" noReason onCancel={() => setDialog(null)} onConfirm={async () => { await api.resetOtp(id); setDialog(null); setMsg({ tone: 'ok', text: 'Handover code reset.' }); await reload(); }} />}
    </Drawer>
  );
};
