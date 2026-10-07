// Developers: API keys and outbound webhooks for the public Merchant API (/v1). Owners only.
import React, { useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '../ui/card';
import { Button } from '../ui/button';
import { Badge } from '../ui/badge';
import { api, errText } from '../../services/sharedApi';
import { ShopifyPanel } from './ShopifyPanel';
import { WooCommercePanel } from './WooCommercePanel';
import { Field, Notice, fmtTime, inputCls, usePolling } from '../common/ui';

export const DevelopersPage: React.FC = () => {
  const { data: keys, reload: reloadKeys } = usePolling(() => api.apiKeys(), 0);
  const { data: hooks, reload: reloadHooks } = usePolling(() => api.webhooks(), 0);
  const { data: events, reload: reloadEvents } = usePolling(() => api.webhookEvents({ limit: 15 }), 8000);
  const [keyName, setKeyName] = useState('');
  const [secret, setSecret] = useState<{ title: string; value: string } | null>(null);
  const [url, setUrl] = useState('');
  const [msg, setMsg] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const guard = async (fn: () => Promise<void>) => { setMsg(null); try { await fn(); } catch (e) { setMsg({ tone: 'error', text: errText(e) }); } };

  return (
    <div className="space-y-4">
      <div className="border-b border-slate-800/80 pb-4">
        <h1 className="text-xl sm:text-2xl font-black text-white tracking-tight">Developers</h1>
        <p className="text-xs text-slate-400 mt-0.5">Create deliveries from your own store with the Merchant API. Base URL <span className="font-mono">{window.location.origin}/v1</span> · authenticate with <span className="font-mono">Authorization: Bearer ssk_…</span> and send an <span className="font-mono">Idempotency-Key</span> on every POST.</p>
      </div>
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
      {secret && (
        <Notice tone="ok">
          <div className="font-semibold">{secret.title}: copy it now, it will not be shown again.</div>
          <div className="mt-1 break-all font-mono text-white select-all">{secret.value}</div>
          <button className="mt-2 underline" onClick={() => setSecret(null)}>I have saved it</button>
        </Notice>
      )}

      <ShopifyPanel />
      <WooCommercePanel />

      <div className="grid lg:grid-cols-2 gap-4">
        <Card><CardHeader><CardTitle>API keys</CardTitle></CardHeader><CardContent className="p-4 space-y-3">
          <div className="flex items-end gap-2"><Field label="New key name"><input className={inputCls} placeholder="e.g. Shopify production" value={keyName} onChange={(e) => setKeyName(e.target.value)} /></Field><Button variant="emerald" size="sm" disabled={keyName.trim().length < 2} onClick={() => guard(async () => { const r = await api.createApiKey(keyName.trim()); setSecret({ title: 'API key', value: r.key }); setKeyName(''); reloadKeys(); })}>Create key</Button></div>
          <table className="w-full text-xs"><tbody>
            {(keys?.data ?? []).map((k) => (<tr key={k.id} className="border-t border-slate-900"><td className="py-2"><div className="text-slate-200">{k.name}</div><div className="font-mono text-[10px] text-slate-500">{k.prefix}</div></td><td className="text-[10px] text-slate-500">{k.revokedAt ? <Badge variant="destructive">revoked</Badge> : k.lastUsedAt ? `used ${fmtTime(k.lastUsedAt)}` : 'never used'}</td><td className="text-right">{!k.revokedAt && <Button size="sm" variant="ghost" onClick={() => guard(async () => { if (confirm(`Revoke "${k.name}"? Requests using it fail immediately.`)) { await api.revokeApiKey(k.id); reloadKeys(); } })}>Revoke</Button>}</td></tr>))}
            {(keys?.data ?? []).length === 0 && <tr><td className="py-4 text-center text-slate-500">No API keys yet.</td></tr>}
          </tbody></table>
        </CardContent></Card>

        <Card><CardHeader><CardTitle>Webhook endpoints</CardTitle></CardHeader><CardContent className="p-4 space-y-3">
          <div className="flex items-end gap-2"><Field label="Endpoint URL (https)"><input className={inputCls} placeholder="https://yourstore.com/swiftsend/webhook" value={url} onChange={(e) => setUrl(e.target.value)} /></Field><Button variant="emerald" size="sm" disabled={url.length < 8} onClick={() => guard(async () => { const r = await api.createWebhook(url.trim()); setSecret({ title: 'Signing secret', value: r.secret }); setUrl(''); reloadHooks(); })}>Add</Button></div>
          <table className="w-full text-xs"><tbody>
            {(hooks?.data ?? []).map((h) => (<tr key={h.id} className="border-t border-slate-900"><td className="py-2"><div className="font-mono text-[11px] text-slate-200 break-all">{h.url}</div><div className="text-[10px] text-slate-500">{h.active ? 'active' : `disabled${h.disabled_reason ? ` · ${h.disabled_reason}` : ''}`} · {h.consecutive_failures} recent failures</div></td><td className="text-right space-x-1 whitespace-nowrap"><Button size="sm" variant="ghost" onClick={() => guard(async () => { await api.testWebhook(h.id); setMsg({ tone: 'ok', text: 'Test event queued.' }); setTimeout(reloadEvents, 1500); })}>Send test</Button><Button size="sm" variant="ghost" onClick={() => guard(async () => { await api.updateWebhook(h.id, { active: !h.active }); reloadHooks(); })}>{h.active ? 'Disable' : 'Enable'}</Button><Button size="sm" variant="ghost" onClick={() => guard(async () => { setSecret({ title: 'New signing secret', value: await api.rotateWebhookSecret(h.id) }); })}>Rotate secret</Button><Button size="sm" variant="ghost" onClick={() => guard(async () => { if (confirm('Delete this endpoint?')) { await api.deleteWebhook(h.id); reloadHooks(); } })}>Delete</Button></td></tr>))}
            {(hooks?.data ?? []).length === 0 && <tr><td className="py-4 text-center text-slate-500">No endpoints yet.</td></tr>}
          </tbody></table>
          <div className="text-[10px] text-slate-500">Each request is signed: <span className="font-mono">X-SwiftSend-Signature: t=&lt;unix&gt;,v1=HMAC_SHA256(secret, "t.body")</span>. Reject timestamps older than 5 minutes and de-duplicate on the event id.</div>
        </CardContent></Card>
      </div>

      <Card><CardHeader><CardTitle>Recent webhook events</CardTitle></CardHeader><CardContent className="p-0 overflow-x-auto">
        <table className="w-full text-xs"><thead className="text-[10px] uppercase text-slate-500"><tr className="border-b border-slate-800"><th className="p-3 text-left">Event</th><th className="p-3 text-left">When</th><th className="p-3 text-left">Delivery</th><th className="p-3"></th></tr></thead><tbody>
          {(events?.data ?? []).map((e) => { const d = e.deliveries[0]; return (
            <tr key={e.id} className="border-b border-slate-900"><td className="p-3 font-mono text-slate-200">{e.type}<div className="text-[10px] text-slate-500">{e.id}</div></td><td className="p-3 text-slate-400">{fmtTime(e.created_at)}</td><td className="p-3">{d ? <Badge variant={d.status === 'success' ? 'emerald' : d.status === 'dead' ? 'destructive' : 'amber'}>{d.status} · {d.attempts} attempt{d.attempts === 1 ? '' : 's'}{d.last_status_code ? ` · HTTP ${d.last_status_code}` : ''}</Badge> : <span className="text-slate-600">no endpoint subscribed</span>}</td><td className="p-3 text-right">{d && d.status !== 'success' && <Button size="sm" variant="ghost" onClick={() => guard(async () => { await api.replayWebhookEvent(e.id); setMsg({ tone: 'ok', text: 'Replay queued.' }); setTimeout(reloadEvents, 1500); })}>Replay</Button>}</td></tr>); })}
          {(events?.data ?? []).length === 0 && <tr><td colSpan={4} className="p-6 text-center text-slate-500">Events appear here as your deliveries move.</td></tr>}
        </tbody></table></CardContent></Card>
    </div>
  );
};
