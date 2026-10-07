// WooCommerce connection for the business owner: paste the store's REST API keys once, set the pickup address, see orders that need attention.
// The keys are sent over HTTPS to be verified and encrypted on the server; this panel never receives them back (only a "credentials stored" flag)
// and clears the inputs as soon as they are submitted.
import React, { useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '../ui/card';
import { Button } from '../ui/button';
import { Badge } from '../ui/badge';
import { api, errText } from '../../services/sharedApi';
import { Field, Notice, fmtTime, inputCls, usePolling } from '../common/ui';
import type { WooConnectionDto } from '../../../packages/shared/src';

const REASONS: Record<string, string> = {
  pickup_not_configured: 'Set the pickup address below, then retry.', insufficient_funds: 'Top up your wallet, then retry.', missing_phone: 'The order has no phone number for the recipient.',
  unmappable_address: 'The delivery address could not be located in Lagos.', invalid_weight: 'Set a valid default parcel weight, then retry.', cancel_not_applicable: 'The order was cancelled after pickup; contact support.',
  order_refunded_in_store: 'The order was refunded in your store while the delivery is still live. Decide whether to cancel the delivery.',
};

const Connection: React.FC<{ c: WooConnectionDto; reload: () => void; say: (m: { tone: 'ok' | 'error'; text: string }) => void }> = ({ c, reload, say }) => {
  const [p, setP] = useState({ address: c.pickup.address ?? '', contactName: c.pickup.contactName ?? '', contactPhone: c.pickup.contactPhone ?? '', weight: String(c.defaultWeightKg) });
  const { data: attention, reload: reloadAttention } = usePolling(() => api.wooOrders(c.id, { status: 'NEEDS_ATTENTION', limit: 10 }), 0);
  const run = async (fn: () => Promise<unknown>, ok: string) => { try { await fn(); say({ tone: 'ok', text: ok }); reload(); reloadAttention(); } catch (e) { say({ tone: 'error', text: errText(e) }); } };
  const active = c.status === 'ACTIVE';
  return (
    <div className="space-y-3 border-t border-slate-900 pt-3 first:border-0 first:pt-0">
      <div className="flex items-center justify-between gap-2">
        <div><div className="font-mono text-xs text-slate-200 break-all">{c.siteUrl}</div><div className="text-[10px] text-slate-500">{c.lastWebhookAt ? `last order event ${fmtTime(c.lastWebhookAt)}` : 'no events yet'}{c.pausedUntil ? ` · the store asked us to slow down, resuming ${fmtTime(c.pausedUntil)}` : ''}</div></div>
        <Badge variant={active ? 'emerald' : 'amber'}>{c.status.toLowerCase()}</Badge>
      </div>
      {c.status === 'REVOKED' && <Notice tone="error">The store rejected our API keys. Create new keys in WooCommerce and reconnect below.</Notice>}
      {active && c.webhooks.missing.length > 0 && <Notice tone="error">Order notifications are not fully set up ({c.webhooks.missing.join(', ')} missing). Use “Check connection”.</Notice>}
      {active && (
        <>
          <div className="grid sm:grid-cols-4 gap-2">
            <Field label="Pickup address"><input className={inputCls} value={p.address} onChange={(e) => setP({ ...p, address: e.target.value })} /></Field>
            <Field label="Pickup contact"><input className={inputCls} value={p.contactName} onChange={(e) => setP({ ...p, contactName: e.target.value })} /></Field>
            <Field label="Contact phone"><input className={inputCls} value={p.contactPhone} onChange={(e) => setP({ ...p, contactPhone: e.target.value })} /></Field>
            <Field label="Parcel weight (kg)"><input className={inputCls} inputMode="decimal" value={p.weight} onChange={(e) => setP({ ...p, weight: e.target.value })} /></Field>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="emerald" onClick={() => run(() => api.wooUpdate(c.id, { defaultWeightKg: Number(p.weight), pickup: { address: p.address, contactName: p.contactName, contactPhone: p.contactPhone } }), 'Saved.')}>Save</Button>
            <Button size="sm" variant="ghost" onClick={() => run(() => api.wooVerify(c.id), 'Connection checked.')}>Check connection</Button>
            <Button size="sm" variant="ghost" onClick={() => run(() => api.wooUpdate(c.id, { mode: c.mode === 'ALL_PAID' ? 'SWIFTSEND_SHIPPING_ONLY' : 'ALL_PAID' }), 'Order selection updated.')}>{c.mode === 'ALL_PAID' ? 'Only orders with SwiftSend shipping' : 'Deliver every paid order'}</Button>
            <Button size="sm" variant="ghost" onClick={() => run(() => api.wooUpdate(c.id, { syncEnabled: !c.syncEnabled }), 'Saved.')}>{c.syncEnabled ? 'Pause tracking notes to the store' : 'Resume tracking notes'}</Button>
            <Button size="sm" variant="ghost" onClick={() => run(() => api.wooUpdate(c.id, { completeOnDelivery: !c.completeOnDelivery }), 'Saved.')}>{c.completeOnDelivery ? 'Stop marking orders completed' : 'Mark orders completed on delivery'}</Button>
            <Button size="sm" variant="ghost" onClick={() => { if (confirm(`Disconnect ${c.siteUrl}? New orders will stop being delivered. Existing deliveries are not affected.`)) run(() => api.wooDisconnect(c.id), 'Disconnected.'); }}>Disconnect</Button>
          </div>
          <div className="text-[10px] text-slate-500">{c.mode === 'ALL_PAID' ? 'Every paid order with a Lagos address becomes a delivery.' : `Only paid orders whose shipping method contains “${c.shippingMatch}” become deliveries.`} Only orders in “Processing” with a payment date are delivered; cash on delivery is not supported. Fares are charged to your SwiftSend wallet when the order is received.</div>
          {(attention?.data ?? []).length > 0 && (
            <div className="space-y-1"><div className="text-[11px] font-bold text-amber-300">Orders that need attention</div>
              {attention!.data.map((r) => (
                <div key={r.id} className="flex items-center justify-between gap-2 text-[11px]"><span className="text-slate-300">{r.topic} · order {r.wooOrderId} <span className="text-slate-500">{REASONS[r.error ?? ''] ?? r.error}</span></span>
                  {r.canRetry && <Button size="sm" variant="ghost" onClick={() => run(() => api.wooRetryOrder(c.id, r.id), 'Retrying.')}>Retry</Button>}</div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
};

export const WooCommercePanel: React.FC = () => {
  const { data, reload } = usePolling(() => api.wooConnections(), 0);
  const [f, setF] = useState({ siteUrl: '', consumerKey: '', consumerSecret: '' });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const connect = async () => {
    setMsg(null); setBusy(true);
    try {
      const r = await api.wooConnect({ siteUrl: f.siteUrl.trim(), consumerKey: f.consumerKey.trim(), consumerSecret: f.consumerSecret.trim() });
      setF({ siteUrl: '', consumerKey: '', consumerSecret: '' }); // the keys are not kept in the browser once submitted
      setMsg(r.webhookError ? { tone: 'error', text: `Connected, but order notifications could not be set up: ${r.webhookError}` } : { tone: 'ok', text: 'Store connected. Set the pickup address, then new paid orders are delivered automatically.' });
      reload();
    } catch (e) { setMsg({ tone: 'error', text: errText(e) }); } finally { setBusy(false); }
  };
  return (
    <Card><CardHeader><CardTitle>WooCommerce</CardTitle></CardHeader><CardContent className="p-4 space-y-3">
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
      <div className="text-[11px] text-slate-400">In WooCommerce go to Settings → Advanced → REST API, create a key with <b>Read/Write</b> permission, and paste it here. Your store must use https and be reachable from the internet. Create a flat-rate shipping method named “SwiftSend delivery” so SwiftSend knows which orders to take.</div>
      <div className="grid sm:grid-cols-3 gap-2">
        <Field label="Store address"><input className={inputCls} placeholder="https://shop.example.com" autoComplete="off" value={f.siteUrl} onChange={(e) => setF({ ...f, siteUrl: e.target.value })} /></Field>
        <Field label="Consumer key"><input className={inputCls} type="password" placeholder="ck_…" autoComplete="off" value={f.consumerKey} onChange={(e) => setF({ ...f, consumerKey: e.target.value })} /></Field>
        <Field label="Consumer secret"><input className={inputCls} type="password" placeholder="cs_…" autoComplete="off" value={f.consumerSecret} onChange={(e) => setF({ ...f, consumerSecret: e.target.value })} /></Field>
      </div>
      <Button variant="emerald" size="sm" disabled={busy || f.siteUrl.trim().length < 4 || !f.consumerKey.trim() || !f.consumerSecret.trim()} onClick={connect}>{busy ? 'Checking the store…' : 'Connect'}</Button>
      {(data?.connections ?? []).map((c) => <Connection key={c.id} c={c} reload={reload} say={setMsg} />)}
    </CardContent></Card>
  );
};
