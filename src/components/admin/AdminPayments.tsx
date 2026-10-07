import React, { useState } from 'react';
import { Button } from '../ui/button';
import { api, errText } from '../../services/sharedApi';
import { Notice, fmtTime, formatNgn, usePolling } from '../common/ui';
import { Drawer, KV, LoadMore, PageHeader, ReasonDialog, Section, Select, Stat, StateBadge, Table, Td, Tr, FilterBar, useCursorList } from './adminUi';
import { can } from '../../../packages/shared/src';
import type { AdminMe, PaymentReconRow } from '../../../packages/shared/src';

type Tab = 'reconciliation' | 'all';

/**
 * Payments and reconciliation. Every state shown here comes from OUR payment ledger, which changes only when the payment provider
 * confirms (server-to-server verify or a signed webhook). A browser redirect never appears as a data source anywhere in this portal.
 */
export const AdminPayments: React.FC<{ me: AdminMe; openDelivery: (id: string) => void }> = ({ me, openDelivery }) => {
  const [tab, setTab] = useState<Tab>('reconciliation'); const [open, setOpen] = useState<string | null>(null);
  return (
    <div className="space-y-4">
      <PageHeader title="Payments" subtitle="Provider-confirmed state, reconciliation exceptions and refunds." />
      <div className="flex gap-2">{(['reconciliation', 'all'] as Tab[]).map((t) => <button key={t} onClick={() => setTab(t)} className={`rounded-full border px-3 py-1 text-[11px] font-semibold ${tab === t ? 'border-emerald-500/50 bg-emerald-500/10 text-emerald-300' : 'border-slate-800 text-slate-400 hover:text-slate-200'}`}>{t === 'all' ? 'All payments' : 'Reconciliation'}</button>)}</div>
      {tab === 'reconciliation' ? <Reconciliation openPayment={setOpen} openDelivery={openDelivery} /> : <AllPayments openPayment={setOpen} />}
      {open && <PaymentDrawer reference={open} me={me} onClose={() => setOpen(null)} />}
    </div>
  );
};

const ReconTable: React.FC<{ title: string; hint: string; rows: PaymentReconRow[]; openPayment: (r: string) => void; openDelivery: (id: string) => void }> = ({ title, hint, rows, openPayment }) => (
  <div className="space-y-1.5">
    <div><h2 className="text-[11px] font-bold uppercase tracking-wider text-slate-400">{title} ({rows.length})</h2><p className="text-[10px] text-slate-500">{hint}</p></div>
    <Table head={['Reference', 'Provider', 'Status', 'Amount', 'Age', 'Delivery', 'Detail']} isEmpty={rows.length === 0} empty="Nothing to review.">
      {rows.map((p) => <Tr key={p.reference} onClick={() => openPayment(p.reference)}><Td className="font-mono text-slate-100">{p.reference}</Td><Td>{p.provider.toLowerCase()}</Td><Td><StateBadge value={p.status} /></Td><Td>{formatNgn(p.amountNgn)}</Td><Td>{p.ageMinutes} min</Td><Td>{p.trackingNumber ? `${p.trackingNumber} (${(p.deliveryStatus ?? '').toLowerCase().replace(/_/g, ' ')})` : '—'}</Td><Td className="text-slate-400 max-w-[14rem] truncate">{p.failureReason ?? (p.pickedUp ? 'parcel was picked up: funds may be held by policy' : '')}</Td></Tr>)}
    </Table>
  </div>
);

const Reconciliation: React.FC<{ openPayment: (r: string) => void; openDelivery: (id: string) => void }> = ({ openPayment, openDelivery }) => {
  const { data: rec, error } = usePolling(() => api.adminReconciliation(), 15000);
  const { data: sum } = usePolling(() => api.adminPaymentSummary(7), 30000);
  if (error && !rec) return <Notice tone="error">{error}</Notice>;
  if (!rec) return <div className="text-xs text-slate-500">Loading…</div>;
  return (
    <div className="space-y-5">
      {sum && (
        <div className="space-y-2">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            {sum.byStatus.map((s) => <Stat key={s.status} label={s.status.toLowerCase().replace(/_/g, ' ')} value={s.count} hint={s.amountNgn ? formatNgn(s.amountNgn) : undefined} tone={s.status === 'FAILED' ? 'bad' : s.status === 'SUCCESS' ? 'good' : 'default'} />)}
          </div>
          <p className="text-[10px] text-slate-500">Last {sum.windowDays} days. {sum.note}</p>
        </div>
      )}
      <ReconTable title="Pending too long" hint="Checkout started more than 15 minutes ago and the provider has not confirmed. Open a payment and use “Verify with provider”." rows={rec.stalePending} openPayment={openPayment} openDelivery={openDelivery} />
      <ReconTable title="Confirmed but not refunded on a cancelled/failed delivery" hint="The provider confirmed the money, but the delivery did not complete and no refund is recorded. Review against the refund policy." rows={rec.confirmedButUnrefundedOnCancelled} openPayment={openPayment} openDelivery={openDelivery} />
      <div className="space-y-1.5">
        <h2 className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Refund problems ({rec.refundIssues.length})</h2>
        <Table head={['Refund', 'Payment', 'Status', 'Amount', 'Attempts', 'Age', 'Detail']} isEmpty={rec.refundIssues.length === 0} empty="No refund problems.">
          {rec.refundIssues.map((r) => <Tr key={r.reference} onClick={() => openPayment(r.paymentReference)}><Td className="font-mono">{r.reference}</Td><Td className="font-mono">{r.paymentReference}</Td><Td><StateBadge value={r.status} /></Td><Td>{formatNgn(r.amountNgn)}</Td><Td>{r.attempts}</Td><Td>{r.ageMinutes} min</Td><Td className="text-slate-400 max-w-[14rem] truncate">{r.failureReason ?? r.reason}</Td></Tr>)}
        </Table>
      </div>
      <ReconTable title="Failed or abandoned (7 days)" hint="Provider-reported failures. No money was received for these." rows={rec.recentFailed} openPayment={openPayment} openDelivery={openDelivery} />
      <div className="space-y-1.5">
        <h2 className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Disputed deliveries ({rec.disputedDeliveries.length}) · open disputes {rec.openDisputes}</h2>
        <Table head={['Tracking', 'Payment state', 'Updated']} isEmpty={rec.disputedDeliveries.length === 0} empty="No disputed deliveries.">
          {rec.disputedDeliveries.map((d) => <Tr key={d.id} onClick={() => openDelivery(d.id)}><Td className="font-mono text-slate-100">{d.trackingNumber}</Td><Td><StateBadge value={d.paymentStatus} /></Td><Td>{fmtTime(d.updatedAt)}</Td></Tr>)}
        </Table>
      </div>
    </div>
  );
};

const AllPayments: React.FC<{ openPayment: (r: string) => void }> = ({ openPayment }) => {
  const [status, setStatus] = useState('');
  const { data, error } = usePolling(() => api.adminPayments({ limit: 100, status: status || undefined }), 15000, [status]);
  return (
    <div className="space-y-3">
      <FilterBar><Select label="Status" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">All</option>{['INITIALIZED', 'PENDING', 'SUCCESS', 'FAILED', 'ABANDONED', 'PARTIALLY_REFUNDED', 'REFUNDED'].map((s) => <option key={s} value={s}>{s.toLowerCase().replace(/_/g, ' ')}</option>)}</Select></FilterBar>
      {error && <Notice tone="error">{error}</Notice>}
      <Table head={['Reference', 'Purpose', 'Status', 'Amount', 'Refunded', 'Created']} isEmpty={(data ?? []).length === 0} empty="No payments.">
        {(data ?? []).map((p) => <Tr key={p.reference} onClick={() => openPayment(p.reference)}><Td className="font-mono text-slate-100">{p.reference}</Td><Td>{p.purpose.replace('_', ' ').toLowerCase()}</Td><Td><StateBadge value={p.status} /></Td><Td>{formatNgn(p.amountNgn)}</Td><Td>{p.refundedNgn ? formatNgn(p.refundedNgn) : '—'}</Td><Td className="text-slate-500">{fmtTime(p.createdAt)}</Td></Tr>)}
      </Table>
    </div>
  );
};

const PaymentDrawer: React.FC<{ reference: string; me: AdminMe; onClose: () => void }> = ({ reference, me, onClose }) => {
  const { data: p, error, reload } = usePolling(() => api.adminPayment(reference), 0, [reference]);
  const [msg, setMsg] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null); const [refund, setRefund] = useState(false); const [busy, setBusy] = useState(false);
  const verify = async () => {
    setBusy(true); setMsg(null);
    try { const r = await api.adminVerifyPayment(reference); setMsg({ tone: 'ok', text: `Asked the provider: payment is ${r.data.status.toLowerCase().replace(/_/g, ' ')} (${r.outcome.toLowerCase().replace(/_/g, ' ')}).` }); await reload(); }
    catch (e) { setMsg({ tone: 'error', text: errText(e) }); } finally { setBusy(false); }
  };
  const open = p && ['INITIALIZED', 'PENDING'].includes(p.status);
  const refundable = p && p.purpose === 'DELIVERY' && ['SUCCESS', 'PARTIALLY_REFUNDED'].includes(p.status);
  return (
    <Drawer title={reference} onClose={onClose}>
      {error && !p && <Notice tone="error">{error}</Notice>}{msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
      {!p ? <div className="text-xs text-slate-500">Loading…</div> : (
        <>
          <div className="flex flex-wrap gap-2"><StateBadge value={p.status} /><span className="text-xs text-slate-400">{p.provider.toLowerCase()} · {p.purpose.replace('_', ' ').toLowerCase()}</span></div>
          <Section title="Ledger record (changes only on provider confirmation)">
            <KV label="Amount">{formatNgn(p.amountNgn)} {p.currency}</KV><KV label="Refunded">{formatNgn(p.refundedNgn)}</KV><KV label="Channel">{p.channel ?? '—'}</KV>
            <KV label="Provider transaction id">{p.providerTransactionId ?? '—'}</KV><KV label="Initiated">{fmtTime(p.initiatedAt)}</KV><KV label="Paid (provider)">{fmtTime(p.paidAt)}</KV><KV label="Last verified">{fmtTime(p.verifiedAt)}</KV>
            {p.failureReason && <KV label="Failure">{p.failureReason}</KV>}<KV label="Payer">{p.payer.name} · {p.payer.email}</KV>{p.delivery && <KV label="Delivery">{p.delivery.trackingNumber} ({p.delivery.status.toLowerCase().replace(/_/g, ' ')})</KV>}
          </Section>
          <Section title="Provider webhook receipts">{p.webhookEvents.length === 0 ? <p className="text-[11px] text-slate-500">No webhook has been received for this payment.</p> : p.webhookEvents.map((w) => <div key={w.eventKey} className="text-[11px] text-slate-400">{w.eventKey.split(':')[0]} · received {fmtTime(w.createdAt)} · {w.processedAt ? 'processed' : 'not processed'}</div>)}<p className="text-[10px] text-slate-600">Raw provider payloads are not exposed.</p></Section>
          <Section title="Refunds">{(p.refunds ?? []).length === 0 ? <p className="text-[11px] text-slate-500">None.</p> : p.refunds!.map((r) => <div key={r.reference} className="text-[11px] text-slate-400"><StateBadge value={r.status} /> {formatNgn(r.amountNgn)} · {r.reason} · {fmtTime(r.createdAt)}</div>)}</Section>
          <Section title="Actions">
            <div className="flex flex-wrap gap-2">
              {can(me, 'payments:manage') && <Button size="sm" variant="outline" disabled={busy} onClick={verify}>{busy ? 'Asking provider…' : 'Verify with provider'}</Button>}
              {can(me, 'payments:manage') && refundable && <Button size="sm" variant="destructive" onClick={() => setRefund(true)}>Refund remaining balance</Button>}
            </div>
            <p className="text-[10px] text-slate-500">“Verify with provider” asks the payment provider directly; nothing is credited unless the provider says the payment succeeded.{open ? ' This payment is still open.' : ''}</p>
          </Section>
        </>
      )}
      {refund && p && <ReasonDialog title="Refund payment" description={`Refunds the remaining ${formatNgn(p.amountNgn - p.refundedNgn)} through the provider. The request is recorded first and sent with retries.`} confirmLabel="Request refund" danger onCancel={() => setRefund(false)} onConfirm={async (reason) => { await api.refundPayment(reference, reason); setRefund(false); setMsg({ tone: 'ok', text: 'Refund requested. The provider processes it and our ledger updates when it confirms.' }); await reload(); }} />}
    </Drawer>
  );
};
