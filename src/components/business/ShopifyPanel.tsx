// Shopify connection for the business owner: connect a store, set the pickup address, see orders that need attention, disconnect.
// The access token is never sent to the browser; this panel only ever sees a "credentials stored" flag.
import React, { useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '../ui/card';
import { Button } from '../ui/button';
import { Badge } from '../ui/badge';
import { api, errText } from '../../services/sharedApi';
import { Field, Notice, fmtTime, inputCls, usePolling } from '../common/ui';
import type { ShopifyConnectionDto } from '../../../packages/shared/src';

const REASONS: Record<string, string> = {
  pickup_not_configured: 'Set the pickup address below, then retry.', insufficient_funds: 'Top up your wallet, then retry.', missing_phone: 'The order has no phone number for the recipient.',
  unmappable_address: 'The delivery address could not be located in Lagos.', invalid_weight: 'The parcel weight is outside what a rider can carry.', cancel_not_applicable: 'The customer cancelled after pickup; contact support.',
};

const Connection: React.FC<{ c: ShopifyConnectionDto; reload: () => void; say: (m: { tone: 'ok' | 'error'; text: string }) => void }> = ({ c, reload, say }) => {
  const [p, setP] = useState({ address: c.pickup.address ?? '', contactName: c.pickup.contactName ?? '', contactPhone: c.pickup.contactPhone ?? '' });
  const { data: attention, reload: reloadAttention } = usePolling(() => api.shopifyOrders(c.id, { status: 'NEEDS_ATTENTION', limit: 10 }), 0);
  const run = async (fn: () => Promise<unknown>, ok: string) => { try { await fn(); say({ tone: 'ok', text: ok }); reload(); reloadAttention(); } catch (e) { say({ tone: 'error', text: errText(e) }); } };
  const active = c.status === 'ACTIVE';
  return (
    <div className="space-y-3 border-t border-slate-900 pt-3 first:border-0 first:pt-0">
      <div className="flex items-center justify-between gap-2">
        <div><div className="font-mono text-xs text-slate-200">{c.shopDomain}</div><div className="text-[10px] text-slate-500">{c.lastWebhookAt ? `last order event ${fmtTime(c.lastWebhookAt)}` : 'no events yet'}{c.pausedUntil ? ` · Shopify rate limit, resuming ${fmtTime(c.pausedUntil)}` : ''}</div></div>
        <Badge variant={active ? 'emerald' : 'amber'}>{c.status.toLowerCase()}</Badge>
      </div>
      {c.status === 'REVOKED' && <Notice tone="error">Shopify revoked access (the app was uninstalled or the token was rejected). Reconnect below to resume.</Notice>}
      {active && (
        <>
          <div className="grid sm:grid-cols-3 gap-2">
            <Field label="Pickup address"><input className={inputCls} value={p.address} onChange={(e) => setP({ ...p, address: e.target.value })} /></Field>
            <Field label="Pickup contact"><input className={inputCls} value={p.contactName} onChange={(e) => setP({ ...p, contactName: e.target.value })} /></Field>
            <Field label="Contact phone"><input className={inputCls} value={p.contactPhone} onChange={(e) => setP({ ...p, contactPhone: e.target.value })} /></Field>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="emerald" onClick={() => run(() => api.shopifyUpdate(c.id, { pickup: { address: p.address, contactName: p.contactName, contactPhone: p.contactPhone } }), 'Pickup details saved.')}>Save pickup</Button>
            <Button size="sm" variant="ghost" onClick={() => run(() => api.shopifyUpdate(c.id, { mode: c.mode === 'ALL_PAID' ? 'SWIFTSEND_SHIPPING_ONLY' : 'ALL_PAID' }), 'Order selection updated.')}>{c.mode === 'ALL_PAID' ? 'Only orders with SwiftSend shipping' : 'Deliver every paid order'}</Button>
            <Button size="sm" variant="ghost" onClick={() => run(() => api.shopifyUpdate(c.id, { syncEnabled: !c.syncEnabled }), 'Saved.')}>{c.syncEnabled ? 'Pause tracking updates to Shopify' : 'Resume tracking updates'}</Button>
            <Button size="sm" variant="ghost" onClick={() => { if (confirm(`Disconnect ${c.shopDomain}? New orders will stop being delivered. Existing deliveries are not affected.`)) run(() => api.shopifyDisconnect(c.id), 'Disconnected.'); }}>Disconnect</Button>
          </div>
          <div className="text-[10px] text-slate-500">{c.mode === 'ALL_PAID' ? 'Every paid order with a Lagos address becomes a delivery.' : `Only paid orders whose shipping rate contains “${c.shippingMatch}” become deliveries.`} Orders are charged to your SwiftSend wallet when received.</div>
          {(attention?.data ?? []).length > 0 && (
            <div className="space-y-1"><div className="text-[11px] font-bold text-amber-300">Orders that need attention</div>
              {attention!.data.map((r) => (
                <div key={r.id} className="flex items-center justify-between gap-2 text-[11px]"><span className="text-slate-300">{r.topic} · order {r.shopifyOrderId} <span className="text-slate-500">{REASONS[r.error ?? ''] ?? r.error}</span></span>
                  {r.canRetry && <Button size="sm" variant="ghost" onClick={() => run(() => api.shopifyRetryOrder(c.id, r.id), 'Retrying.')}>Retry</Button>}</div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
};

export const ShopifyPanel: React.FC = () => {
  const { data, reload } = usePolling(() => api.shopifyConnections(), 0);
  const [shop, setShop] = useState('');
  const [msg, setMsg] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const hashQuery = new URLSearchParams(window.location.hash.split('?')[1] ?? ''); // the server redirects to #/developers?shopify=...
  const flash = hashQuery.get('shopify');
  const connect = async () => { setMsg(null); try { const r = await api.shopifyConnect(shop.trim()); window.location.assign(r.authorizationUrl); } catch (e) { setMsg({ tone: 'error', text: errText(e) }); } };
  if (data && !data.enabled) return null; // the platform has no Shopify app configured
  return (
    <Card><CardHeader><CardTitle>Shopify</CardTitle></CardHeader><CardContent className="p-4 space-y-3">
      {flash === 'connected' && <Notice tone="ok">Store connected. Set the pickup address, then new paid orders will be delivered automatically.</Notice>}
      {flash === 'error' && <Notice tone="error">Shopify connection failed ({hashQuery.get('reason') ?? 'unknown'}). Try again.</Notice>}
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
      <div className="flex items-end gap-2"><Field label="Shopify store"><input className={inputCls} placeholder="your-store.myshopify.com" value={shop} onChange={(e) => setShop(e.target.value)} /></Field><Button variant="emerald" size="sm" disabled={shop.trim().length < 3} onClick={connect}>Connect</Button></div>
      {(data?.connections ?? []).map((c) => <Connection key={c.id} c={c} reload={reload} say={setMsg} />)}
    </CardContent></Card>
  );
};
