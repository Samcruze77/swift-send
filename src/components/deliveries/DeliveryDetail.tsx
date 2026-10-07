// Delivery details for customers, businesses and operators: live status + tracking, payment (pay / retry),
// cancellation where permitted, proof photos, receipt, rating, and (operators) dispatch history and assignment.
import React, { useEffect, useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '../ui/card';
import { Button } from '../ui/button';
import { Badge } from '../ui/badge';
import { api, errText } from '../../services/sharedApi';
import { Field, Notice, StatusBadge, Stars, fmtTime, formatNgn, inputCls, usePolling } from '../common/ui';
import { isActive, isLive, can } from '../../../packages/shared/src';
import type { AssignmentDto, AuthUser, DeliveryDto, FleetRider, ProofDto, RatingDto, ReceiptDto } from '../../../packages/shared/src';

interface Props {
  deliveryId: string;
  user: AuthUser;
  onClose: () => void;
  onChanged?: () => void;
}

export const DeliveryDetail: React.FC<Props> = ({ deliveryId, user, onClose, onChanged }) => {
  const { data: d, reload, error } = usePolling<DeliveryDto>(() => api.getDelivery(deliveryId), 6000, [deliveryId]);
  const { data: tracking } = usePolling(() => api.tracking(deliveryId), 6000, [deliveryId]);
  const [msg, setMsg] = useState<{ tone: 'error' | 'ok'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [receipt, setReceipt] = useState<ReceiptDto | null>(null);
  const [rating, setRating] = useState<RatingDto | null | undefined>(undefined);
  const [stars, setStars] = useState(5);
  const [comment, setComment] = useState('');
  const [proofs, setProofs] = useState<Array<ProofDto & { url?: string }>>([]);
  const [assignments, setAssignments] = useState<AssignmentDto[]>([]);
  const [fleet, setFleet] = useState<FleetRider[]>([]);
  const [riderPick, setRiderPick] = useState('');

  const operator = can(user, 'delivery:manage');
  const owner = can(user, 'delivery:create'); // customers / business members

  const run = async (fn: () => Promise<unknown>, okText: string) => {
    setBusy(true); setMsg(null);
    try { await fn(); setMsg({ tone: 'ok', text: okText }); await reload(); onChanged?.(); } catch (e) { setMsg({ tone: 'error', text: errText(e) }); } finally { setBusy(false); }
  };

  useEffect(() => {
    if (!d) return;
    if (d.canonicalStatus === 'DELIVERED' && rating === undefined && can(user, 'delivery:rate:own')) api.getRating(deliveryId).then(setRating).catch(() => setRating(null));
  }, [d?.canonicalStatus]);

  useEffect(() => {
    api.listProofs(deliveryId).then(async (list) => {
      const withUrls = await Promise.all(list.map(async (p) => { try { return { ...p, url: URL.createObjectURL(await api.proofBlob(deliveryId, p.id)) }; } catch { return p; } }));
      setProofs(withUrls);
    }).catch(() => {});
    if (operator) {
      api.assignments(deliveryId).then(setAssignments).catch(() => {});
      if (can(user, 'dispatch:manage')) api.fleet().then((f) => setFleet(f.filter((r) => r.status === 'AVAILABLE_ONLINE' && r.isVerified))).catch(() => {});
    }
  }, [deliveryId, d?.canonicalStatus]);

  if (error && !d) return <Notice tone="error">{error}</Notice>;
  if (!d) return <div className="text-xs text-slate-500 p-6">Loading delivery…</div>;

  const s = d.canonicalStatus;
  const canCancel = d.allowedNextStatuses.includes('CANCELLED') && owner;
  const payable = s === 'PAYMENT_PENDING' && owner;

  const payCard = async () => {
    setBusy(true); setMsg(null);
    try {
      const r = await api.payDelivery(d.id, 'PAYSTACK');
      const url = r.payment?.authorizationUrl;
      if (url) { window.location.href = url; return; }
      setMsg({ tone: 'error', text: 'Could not open the payment page. Please try again.' });
    } catch (e) { setMsg({ tone: 'error', text: errText(e) }); } finally { setBusy(false); }
  };

  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-slate-950/70 backdrop-blur-sm" onClick={onClose}>
      <div className="h-full w-full max-w-xl overflow-y-auto border-l border-slate-800 bg-slate-950 p-5 space-y-4" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="font-mono text-sm font-bold text-white">{d.trackingNumber}</div>
            <div className="mt-1 flex flex-wrap items-center gap-2">
              <StatusBadge status={s} />
              <Badge variant="outline">{d.paymentStatus.replace(/_/g, ' ')}</Badge>
              {d.source === 'API' && <Badge variant="purple">API{d.externalReference ? ` · ${d.externalReference}` : ''}</Badge>}
            </div>
          </div>
          <Button variant="ghost" size="sm" onClick={onClose}>Close</Button>
        </div>

        {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}

        {payable && (
          <Card><CardContent className="p-4 space-y-2">
            <div className="text-xs text-amber-300 font-semibold">Payment needed to start dispatch · {formatNgn(d.pricing.totalFareNgn)}</div>
            <div className="flex gap-2">
              <Button variant="emerald" size="sm" disabled={busy} onClick={payCard}>Pay by card</Button>
              <Button variant="outline" size="sm" disabled={busy} onClick={() => run(() => api.payDelivery(d.id, 'WALLET'), 'Paid from your wallet. Finding a rider…')}>Pay from wallet</Button>
            </div>
            <div className="text-[10px] text-slate-500">Unpaid orders are cancelled automatically after 30 minutes.</div>
          </CardContent></Card>
        )}

        <Card>
          <CardHeader><CardTitle>Live status</CardTitle></CardHeader>
          <CardContent className="p-4 space-y-3">
            {tracking?.rider && (
              <div className="flex items-center justify-between text-xs">
                <div><div className="font-semibold text-white">{tracking.rider.name}</div><div className="text-slate-400">{tracking.rider.vehicle} · {tracking.rider.plate} · ★ {tracking.rider.rating}</div></div>
                <a className="text-emerald-400 hover:underline" href={`tel:${tracking.rider.phone}`}>Call</a>
              </div>
            )}
            {isActive(s) && tracking && (
              <div className="text-xs text-slate-300">
                {tracking.location ? <>Rider location updated {fmtTime(tracking.location.updatedAt)} · ETA about <b>{tracking.etaMinutes} min</b></> : isLive(s) ? 'Waiting for the rider\'s first location update…' : 'Location is shared once the rider starts the job.'}
              </div>
            )}
            {d.deliveryOtp && (
              <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-center">
                <div className="text-[10px] uppercase tracking-wider text-emerald-300">Handover code: give this to the rider at delivery</div>
                <div className="font-mono text-2xl font-black tracking-[0.4em] text-white">{d.deliveryOtp}</div>
              </div>
            )}
            <ol className="space-y-2">
              {(tracking?.history ?? []).map((h, i, arr) => (
                <li key={i} className="flex items-start gap-2 text-xs">
                  <span className={`mt-1 h-2 w-2 rounded-full ${i === arr.length - 1 ? 'bg-emerald-400' : 'bg-slate-600'}`} />
                  <div><div className={i === arr.length - 1 ? 'text-white font-semibold' : 'text-slate-300'}>{h.label}</div><div className="text-[10px] text-slate-500">{fmtTime(h.at)}</div></div>
                </li>
              ))}
            </ol>
            {d.failureReason && <Notice tone="error">Reason: {d.failureReason}</Notice>}
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle>Route & package</CardTitle></CardHeader>
          <CardContent className="p-4 space-y-2 text-xs text-slate-300">
            <div><span className="text-slate-500">Pickup · </span>{d.pickupAddress} <span className="text-slate-500">({d.pickupZone})</span></div>
            <div><span className="text-slate-500">Dropoff · </span>{d.dropoffAddress} <span className="text-slate-500">({d.dropoffZone})</span></div>
            <div><span className="text-slate-500">Recipient · </span>{d.dropoffReceiverName} {d.dropoffReceiverPhone}</div>
            <div><span className="text-slate-500">Package · </span>{d.description} · {d.weightKg} kg{d.isExpress ? ' · express' : ''}{d.isFragile ? ' · fragile' : ''}</div>
            <div className="flex justify-between border-t border-slate-800 pt-2 font-mono"><span>Total</span><span className="text-white">{formatNgn(d.pricing.totalFareNgn)}</span></div>
          </CardContent>
        </Card>

        {proofs.length > 0 && (
          <Card><CardHeader><CardTitle>Proof of delivery</CardTitle></CardHeader><CardContent className="p-4 flex flex-wrap gap-3">
            {proofs.map((p) => (
              <figure key={p.id} className="text-center">{p.url ? <img src={p.url} alt={p.type} className="h-24 w-24 rounded-lg border border-slate-800 object-cover" /> : <div className="h-24 w-24 rounded-lg bg-slate-900" />}<figcaption className="mt-1 text-[10px] text-slate-500">{p.type.replace('_', ' ').toLowerCase()}</figcaption></figure>
            ))}
          </CardContent></Card>
        )}

        <div className="flex flex-wrap gap-2">
          {canCancel && <Button variant="destructive" size="sm" disabled={busy} onClick={() => { const r = window.prompt('Why are you cancelling? (optional)') ; if (r !== null) run(() => api.cancelDelivery(d.id, r || undefined), 'Delivery cancelled. Any payment is being refunded.'); }}>Cancel delivery</Button>}
          {!can(user, 'delivery:update_status:assigned') || operator ? (
            <Button variant="outline" size="sm" onClick={async () => { try { setReceipt(await api.receipt(d.id)); } catch (e) { setMsg({ tone: 'error', text: errText(e) }); } }}>View receipt</Button>
          ) : null}
        </div>

        {receipt && (
          <Card><CardHeader><CardTitle>Receipt {receipt.receiptNumber}</CardTitle></CardHeader><CardContent className="p-4 text-xs space-y-1 text-slate-300">
            <div>Billed to: {receipt.billedTo.name} ({receipt.billedTo.type.toLowerCase()})</div>
            <div>Base {formatNgn(receipt.charges.baseFareNgn)} · Distance {formatNgn(receipt.charges.distanceFareNgn)} · Weight {formatNgn(receipt.charges.weightSurchargeNgn)} · Bridge {formatNgn(receipt.charges.bridgeTollNgn)} · Express {formatNgn(receipt.charges.expressSurchargeNgn)}</div>
            <div className="font-mono text-white">Total {formatNgn(receipt.charges.totalNgn)}</div>
            <div>Payment: {receipt.payment.method.replace('_', ' ').toLowerCase()} · {receipt.payment.status.replace(/_/g, ' ').toLowerCase()}</div>
            <div>Reference: <span className="font-mono">{receipt.payment.reference ?? '—'}</span>{receipt.payment.refundedNgn > 0 && <> · Refunded {formatNgn(receipt.payment.refundedNgn)}</>}</div>
          </CardContent></Card>
        )}

        {s === 'DELIVERED' && can(user, 'delivery:rate:own') && rating !== undefined && (
          <Card><CardHeader><CardTitle>Rate your rider</CardTitle></CardHeader><CardContent className="p-4 space-y-2">
            {rating ? <div className="flex items-center gap-2 text-xs text-slate-300"><Stars value={rating.rating} /> Thanks for your feedback.</div> : (
              <>
                <Stars value={stars} onChange={setStars} />
                <input className={inputCls} placeholder="Add a comment (optional)" value={comment} onChange={(e) => setComment(e.target.value)} maxLength={300} />
                <Button variant="emerald" size="sm" disabled={busy} onClick={() => run(async () => { setRating(await api.rate(d.id, stars, comment || undefined)); }, 'Thank you for rating!')}>Submit rating</Button>
              </>
            )}
          </CardContent></Card>
        )}

        {operator && (
          <Card><CardHeader><CardTitle>Dispatch</CardTitle></CardHeader><CardContent className="p-4 space-y-3">
            {assignments.length === 0 ? <div className="text-xs text-slate-500">No assignments yet.</div> : (
              <table className="w-full text-[11px]"><thead className="text-slate-500"><tr><th className="text-left">#</th><th className="text-left">Rider</th><th className="text-left">Result</th><th className="text-left">Offered</th></tr></thead>
                <tbody>{assignments.map((a) => (<tr key={a.id} className="border-t border-slate-800"><td>{a.attempt}</td><td>{a.riderName}</td><td><Badge variant={a.status === 'OFFERED' || a.status === 'ACCEPTED' ? 'sky' : a.status === 'COMPLETED' ? 'emerald' : 'secondary'}>{a.status.toLowerCase()}</Badge>{a.reason ? <span className="text-slate-500"> · {a.reason}</span> : null}</td><td>{fmtTime(a.offeredAt)}</td></tr>))}</tbody></table>
            )}
            {can(user, 'dispatch:manage') && ['SEARCHING_FOR_RIDER', 'RIDER_ASSIGNED', 'RIDER_ACCEPTED', 'ARRIVED_AT_PICKUP'].includes(s) && (
              <div className="flex items-end gap-2">
                <Field label="Assign rider"><select className={inputCls} value={riderPick} onChange={(e) => setRiderPick(e.target.value)}><option value="">Automatic (nearest)</option>{fleet.map((r) => <option key={r.id} value={r.id}>{r.name} · {r.plateNumber}</option>)}</select></Field>
                <Button variant="emerald" size="sm" disabled={busy} onClick={() => run(() => api.assign(d.id, riderPick || undefined), 'Dispatch updated.')}>{s === 'SEARCHING_FOR_RIDER' ? 'Assign' : 'Reassign'}</Button>
              </div>
            )}
          </CardContent></Card>
        )}
      </div>
    </div>
  );
};
