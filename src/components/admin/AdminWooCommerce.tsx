import React, { useState } from 'react';
import { Button } from '../ui/button';
import { api, errText } from '../../services/sharedApi';
import { Notice, fmtTime } from '../common/ui';
import { Drawer, FilterBar, KV, LoadMore, ReasonDialog, Section, Select, StateBadge, Table, Td, TextFilter, Tr, useCursorList } from './adminUi';
import type { WooConnectionDetailDto } from '../../../packages/shared/src';

/** WooCommerce stores connected by businesses: health, failures needing attention and audited privileged actions. API keys and the webhook secret are never returned by the server. */
export const AdminWooCommerce: React.FC = () => {
  const [status, setStatus] = useState(''); const [q, setQ] = useState('');
  const list = useCursorList((cursor) => api.adminWooConnections({ status: status || undefined, q: q || undefined, cursor, limit: 30 }), [status, q]);
  const [open, setOpen] = useState<WooConnectionDetailDto | null>(null);
  const [confirm, setConfirm] = useState<WooConnectionDetailDto | null>(null);
  const [msg, setMsg] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const guard = async (fn: () => Promise<void>, ok: string) => { setMsg(null); try { await fn(); setMsg({ tone: 'ok', text: ok }); await list.reload(); } catch (e) { setMsg({ tone: 'error', text: errText(e) }); } };
  const show = async (id: string) => { try { setOpen(await api.adminWooConnection(id)); } catch (e) { setMsg({ tone: 'error', text: errText(e) }); } };
  const attention = (c: { counts?: { receipts?: Record<string, number>; jobs?: Record<string, number> } }) => (c.counts?.receipts?.NEEDS_ATTENTION ?? 0) + (c.counts?.receipts?.DEAD ?? 0) + (c.counts?.jobs?.DEAD ?? 0);
  return (
    <div className="space-y-4">
      <FilterBar>
        <TextFilter value={q} onChange={setQ} placeholder="Search store or business…" />
        <Select label="Status" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">All</option>{['ACTIVE', 'REVOKED', 'DISCONNECTED'].map((x) => <option key={x} value={x}>{x.toLowerCase()}</option>)}</Select>
      </FilterBar>
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}{list.error && <Notice tone="error">{list.error}</Notice>}
      <Table head={['Store', 'Business', 'Status', 'Last webhook', 'Needs attention', '']} isEmpty={!list.loading && list.rows.length === 0} empty="No WooCommerce connections.">
        {list.rows.map((c) => (
          <Tr key={c.id}>
            <Td className="font-mono break-all">{c.siteUrl}</Td><Td>{c.business?.businessName}</Td><Td><StateBadge value={c.status} /></Td>
            <Td className="whitespace-nowrap text-slate-500">{c.lastWebhookAt ? fmtTime(c.lastWebhookAt) : 'never'}</Td>
            <Td className={attention(c) ? 'text-amber-300 font-semibold' : 'text-slate-500'}>{attention(c)}{c.pausedUntil ? ' · rate-limited' : ''}</Td>
            <Td><Button size="sm" variant="outline" onClick={() => show(c.id)}>Open</Button></Td>
          </Tr>
        ))}
      </Table>
      <LoadMore show={list.hasMore} onClick={list.more} />
      {open && (
        <Drawer title={open.siteUrl} onClose={() => setOpen(null)}>
          <div className="space-y-4">
            <Section title="Connection">
              <KV label="Business">{open.business?.businessName}</KV><KV label="Status"><StateBadge value={open.status} /></KV><KV label="Mode">{open.mode.toLowerCase().replace(/_/g, ' ')}</KV>
              <KV label="Tracking notes to the store">{open.syncEnabled ? 'on' : 'off'}</KV><KV label="Mark completed on delivery">{open.completeOnDelivery ? 'yes' : 'no'}</KV>
              <KV label="Webhooks registered">{open.webhooks.registered.length} of {open.webhooks.registered.length + open.webhooks.missing.length}</KV>
              <KV label="Credentials stored">{open.hasCredentials ? 'yes (encrypted, never shown)' : 'no'}</KV>
              {open.lastVerifiedAt && <KV label="Last verified">{fmtTime(open.lastVerifiedAt)}</KV>}
              {open.pausedUntil && <KV label="Rate-limit pause until">{fmtTime(open.pausedUntil)}</KV>}
              {open.disconnectReason && <KV label="Disconnect reason">{open.disconnectReason}</KV>}
              {open.status === 'ACTIVE' && <Button size="sm" variant="outline" onClick={() => setConfirm(open)}>Disconnect…</Button>}
            </Section>
            <Section title="Recent webhook events">
              {open.receipts.length === 0 && <div className="text-xs text-slate-500">None yet.</div>}
              {open.receipts.map((r) => (
                <div key={r.id} className="flex items-center justify-between gap-2 border-b border-slate-900 py-1.5 text-[11px]">
                  <div className="min-w-0"><span className="font-mono text-slate-200">{r.topic}</span> <StateBadge value={r.status} />{r.error && <div className="truncate text-slate-500">{r.error}</div>}</div>
                  {r.canRetry && <Button size="sm" variant="outline" onClick={() => guard(async () => { await api.adminWooRetryReceipt(r.id); setOpen(await api.adminWooConnection(open.id)); }, 'Re-queued.')}>Retry</Button>}
                </div>
              ))}
            </Section>
            <Section title="Failing status updates to the store">
              {open.failingSyncJobs.length === 0 && <div className="text-xs text-slate-500">None.</div>}
              {open.failingSyncJobs.map((j) => (
                <div key={j.id} className="flex items-center justify-between gap-2 border-b border-slate-900 py-1.5 text-[11px]">
                  <div className="min-w-0"><span className="text-slate-200">{j.order?.name ?? j.order?.id}</span> → {j.targetStatus} <StateBadge value={j.status} />{j.error && <div className="truncate text-slate-500">{j.error}</div>}</div>
                  {j.status === 'DEAD' && <Button size="sm" variant="outline" onClick={() => guard(async () => { await api.adminWooRetrySyncJob(j.id); setOpen(await api.adminWooConnection(open.id)); }, 'Re-queued.')}>Retry</Button>}
                </div>
              ))}
            </Section>
          </div>
        </Drawer>
      )}
      {confirm && (
        <ReasonDialog title={`Disconnect ${confirm.siteUrl}?`} description="Webhooks are removed, the stored keys are erased and no further updates are sent. Existing deliveries are not affected." confirmLabel="Disconnect" danger minLength={3} onCancel={() => setConfirm(null)}
          onConfirm={async (reason) => { await api.adminWooDisconnect(confirm.id, reason); setConfirm(null); setOpen(null); setMsg({ tone: 'ok', text: 'Disconnected.' }); await list.reload(); }} />
      )}
    </div>
  );
};
