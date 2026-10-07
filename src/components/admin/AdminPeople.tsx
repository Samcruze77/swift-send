import React, { useState } from 'react';
import { Button } from '../ui/button';
import { api, errText } from '../../services/sharedApi';
import { Notice, fmtTime, formatNgn, usePolling } from '../common/ui';
import { Drawer, FilterBar, KV, LoadMore, PageHeader, ReasonDialog, Section, Select, StateBadge, Table, Td, TextFilter, Tr, useCursorList } from './adminUi';
import { can } from '../../../packages/shared/src';
import type { AdminMe } from '../../../packages/shared/src';

export const AdminCustomers: React.FC<{ me: AdminMe; openDelivery: (id: string) => void }> = ({ me, openDelivery }) => {
  const [q, setQ] = useState(''); const [active, setActive] = useState(''); const [open, setOpen] = useState<string | null>(null);
  const list = useCursorList((cursor) => api.adminCustomers({ q: q || undefined, active: active || undefined, cursor, limit: 25 }), [q, active]);
  const money = can(me, 'payments:read');
  return (
    <div className="space-y-4">
      <PageHeader title="Customers" subtitle="Individual customer accounts (business accounts are under Businesses)." />
      <FilterBar>
        <TextFilter value={q} onChange={setQ} placeholder="Name, email or phone…" />
        <Select label="Account" value={active} onChange={(e) => setActive(e.target.value)}><option value="">All</option><option value="true">Active</option><option value="false">Deactivated</option></Select>
      </FilterBar>
      {list.error && <Notice tone="error">{list.error}</Notice>}
      <Table head={['Customer', 'Contact', 'Account', 'Deliveries', ...(money ? ['Wallet'] : []), 'Last sign-in']} isEmpty={!list.loading && list.rows.length === 0} empty="No customers match.">
        {list.rows.map((u) => (
          <Tr key={u.id} onClick={() => setOpen(u.id)}>
            <Td className="text-slate-100">{u.name}</Td><Td><div>{u.email}</div><div className="text-[10px] text-slate-500">{u.phone}</div></Td>
            <Td>{u.active ? <StateBadge value="ACTIVE" /> : <StateBadge value="DEACTIVATED" />}{!u.emailVerified && <span className="ml-1 text-[10px] text-amber-400">unverified</span>}</Td>
            <Td>{u.deliveryCount}</Td>{money && <Td>{u.walletBalanceNgn != null ? formatNgn(u.walletBalanceNgn) : '—'}</Td>}<Td className="text-slate-500 whitespace-nowrap">{fmtTime(u.lastLoginAt)}</Td>
          </Tr>
        ))}
      </Table>
      <LoadMore show={list.hasMore} onClick={list.more} />
      {open && <CustomerDrawer id={open} me={me} onClose={() => setOpen(null)} onChanged={list.reload} openDelivery={(id) => { setOpen(null); openDelivery(id); }} />}
    </div>
  );
};

const CustomerDrawer: React.FC<{ id: string; me: AdminMe; onClose: () => void; onChanged: () => void; openDelivery: (id: string) => void }> = ({ id, me, onClose, onChanged, openDelivery }) => {
  const { data: c, error, reload } = usePolling(() => api.adminCustomer(id), 0, [id]);
  const [msg, setMsg] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null); const [dialog, setDialog] = useState(false);
  return (
    <Drawer title={c?.name ?? 'Customer'} onClose={onClose}>
      {error && !c && <Notice tone="error">{error}</Notice>}{msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
      {!c ? <div className="text-xs text-slate-500">Loading…</div> : (
        <>
          <Section title="Account"><KV label="Email">{c.email}{c.emailVerified ? '' : ' (not verified)'}</KV><KV label="Phone">{c.phone}</KV><KV label="Status">{c.active ? 'active' : 'deactivated'}</KV><KV label="Joined">{fmtTime(c.createdAt)}</KV><KV label="Last sign-in">{fmtTime(c.lastLoginAt)}</KV><KV label="Saved addresses">{c.savedAddresses}</KV></Section>
          {c.wallet && <Section title="Wallet"><KV label="Balance">{formatNgn(c.wallet.balanceNgn)}</KV><KV label="Held in escrow">{formatNgn(c.wallet.escrowLockedNgn)}</KV></Section>}
          <Section title="Delivery history">{c.deliveries.length === 0 ? <p className="text-[11px] text-slate-500">No deliveries.</p> : c.deliveries.map((d) => <div key={d.id} className="text-[11px] text-slate-400"><button className="font-mono text-emerald-400 hover:underline" onClick={() => openDelivery(d.id)}>{d.trackingNumber}</button> <StateBadge value={d.status} /> {d.dropoffZoneName} · {fmtTime(d.createdAt)}</div>)}</Section>
          {c.payments && <Section title="Payments">{c.payments.length === 0 ? <p className="text-[11px] text-slate-500">None.</p> : c.payments.map((p) => <div key={p.reference} className="text-[11px] text-slate-400"><span className="font-mono">{p.reference}</span> <StateBadge value={p.status} /> {formatNgn(p.amountNgn)}</div>)}</Section>}
          {can(me, 'customer:manage') && <Section title="Actions"><Button size="sm" variant={c.active ? 'destructive' : 'emerald'} onClick={() => setDialog(true)}>{c.active ? 'Deactivate account' : 'Reactivate account'}</Button><p className="text-[10px] text-slate-500">Deactivation signs the customer out everywhere. Audited under your name.</p></Section>}
        </>
      )}
      {dialog && c && <ReasonDialog title={c.active ? 'Deactivate customer' : 'Reactivate customer'} description="This takes effect immediately." confirmLabel="Confirm" danger={c.active} noReason onCancel={() => setDialog(false)} onConfirm={async () => { try { await api.setUserActive(id, !c.active); setDialog(false); setMsg({ tone: 'ok', text: 'Account updated.' }); await reload(); onChanged(); } catch (e) { throw new Error(errText(e)); } }} />}
    </Drawer>
  );
};

export const AdminBusinesses: React.FC<{ me: AdminMe; openDelivery: (id: string) => void }> = ({ me, openDelivery }) => {
  const [q, setQ] = useState(''); const [open, setOpen] = useState<string | null>(null);
  const list = useCursorList((cursor) => api.adminBusinesses({ q: q || undefined, cursor, limit: 25 }), [q]);
  return (
    <div className="space-y-4">
      <PageHeader title="Businesses" subtitle="Business accounts, their members, API access and webhooks." />
      <FilterBar><TextFilter value={q} onChange={setQ} placeholder="Business name, email or phone…" /></FilterBar>
      {list.error && <Notice tone="error">{list.error}</Notice>}
      <Table head={['Business', 'Owner', 'Verification', 'Members', 'Deliveries', 'API keys', 'Webhooks']} isEmpty={!list.loading && list.rows.length === 0} empty="No businesses match.">
        {list.rows.map((b) => (
          <Tr key={b.id} onClick={() => setOpen(b.id)}>
            <Td><div className="text-slate-100">{b.name}</div><div className="text-[10px] text-slate-500">{b.type.toLowerCase().replace(/_/g, ' ')}</div></Td>
            <Td><div>{b.owner.name}</div><div className="text-[10px] text-slate-500">{b.owner.email}{b.owner.active ? '' : ' · DEACTIVATED'}</div></Td>
            <Td><StateBadge value={b.verificationStatus} /></Td><Td>{b.members}</Td><Td>{b.deliveries}</Td><Td>{b.activeApiKeys}</Td><Td>{b.activeWebhooks}</Td>
          </Tr>
        ))}
      </Table>
      <LoadMore show={list.hasMore} onClick={list.more} />
      {open && <BusinessDrawer id={open} me={me} onClose={() => setOpen(null)} onChanged={list.reload} openDelivery={(id) => { setOpen(null); openDelivery(id); }} />}
    </div>
  );
};

const BusinessDrawer: React.FC<{ id: string; me: AdminMe; onClose: () => void; onChanged: () => void; openDelivery: (id: string) => void }> = ({ id, me, onClose, onChanged, openDelivery }) => {
  const { data: b, error, reload } = usePolling(() => api.adminBusiness(id), 0, [id]);
  const [msg, setMsg] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [revoke, setRevoke] = useState<string | null>(null); const [deact, setDeact] = useState(false);
  return (
    <Drawer title={b?.name ?? 'Business'} onClose={onClose}>
      {error && !b && <Notice tone="error">{error}</Notice>}{msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
      {!b ? <div className="text-xs text-slate-500">Loading…</div> : (
        <>
          <Section title="Profile"><KV label="Contact">{b.email} · {b.phone}</KV><KV label="City">{b.city}</KV><KV label="RC number">{b.rcNumber ?? '—'}</KV><KV label="Verification (informational)">{b.verificationStatus.toLowerCase().replace(/_/g, ' ')}</KV><KV label="Owner">{b.owner.fullName} ({b.owner.email}){b.owner.isActive ? '' : ' · DEACTIVATED'}</KV>{b.wallet && <KV label="Wallet">{formatNgn(b.wallet.balanceNgn)} (escrow {formatNgn(b.wallet.escrowLockedNgn)})</KV>}</Section>
          <Section title={`Members (${b.members.length})`}>{b.members.map((m) => <div key={m.userId} className="text-[11px] text-slate-400">{m.name} · {m.email} · {m.memberRole.toLowerCase()} {m.active ? '' : '· deactivated'}</div>)}</Section>
          <Section title="API keys (metadata only; key values are never stored or shown)">
            {b.apiKeys.length === 0 && <p className="text-[11px] text-slate-500">No keys.</p>}
            {b.apiKeys.map((k) => (
              <div key={k.id} className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400 border-b border-slate-900 py-1">
                <div><span className="font-mono text-slate-200">{k.prefix}</span> {k.name} · {k.scopes.join(', ')}<div className="text-[10px] text-slate-500">last used {fmtTime(k.lastUsedAt)}</div></div>
                {k.revokedAt ? <StateBadge value="REJECTED" /> : can(me, 'business:manage') && <Button size="sm" variant="destructive" onClick={() => setRevoke(k.id)}>Revoke</Button>}
              </div>
            ))}
          </Section>
          <Section title="Webhook endpoints">{b.webhooks.length === 0 ? <p className="text-[11px] text-slate-500">None.</p> : b.webhooks.map((w) => <div key={w.id} className="text-[11px] text-slate-400">{w.host} · {w.active ? 'active' : `disabled${w.disabledReason ? ` (${w.disabledReason})` : ''}`} · {w.consecutiveFailures} consecutive failures · last success {fmtTime(w.lastSuccessAt)}</div>)}<p className="text-[10px] text-slate-600">Only the host is shown; paths, query strings and secrets are never exposed.</p></Section>
          <Section title="Recent deliveries">{b.recentDeliveries.length === 0 ? <p className="text-[11px] text-slate-500">None.</p> : b.recentDeliveries.map((d) => <div key={d.id} className="text-[11px] text-slate-400"><button className="font-mono text-emerald-400 hover:underline" onClick={() => openDelivery(d.id)}>{d.trackingNumber}</button> <StateBadge value={d.status} /> via {d.source.toLowerCase()} · {fmtTime(d.createdAt)}</div>)}</Section>
          {can(me, 'customer:manage') && <Section title="Account actions"><Button size="sm" variant={b.owner.isActive ? 'destructive' : 'emerald'} onClick={() => setDeact(true)}>{b.owner.isActive ? 'Deactivate owner account' : 'Reactivate owner account'}</Button><p className="text-[10px] text-slate-500">Deactivating the owner signs them out and stops their API access. Audited under your name.</p></Section>}
        </>
      )}
      {revoke && b && <ReasonDialog title="Revoke API key" description="The key stops working immediately. This cannot be undone; the merchant must create a new key." confirmLabel="Revoke key" danger noReason onCancel={() => setRevoke(null)} onConfirm={async () => { await api.adminRevokeApiKey(id, revoke); setRevoke(null); setMsg({ tone: 'ok', text: 'Key revoked.' }); await reload(); onChanged(); }} />}
      {deact && b && <ReasonDialog title={b.owner.isActive ? 'Deactivate business owner' : 'Reactivate business owner'} description="Takes effect immediately." confirmLabel="Confirm" danger={b.owner.isActive} noReason onCancel={() => setDeact(false)} onConfirm={async () => { await api.setUserActive(b.owner.id, !b.owner.isActive); setDeact(false); setMsg({ tone: 'ok', text: 'Owner account updated.' }); await reload(); onChanged(); }} />}
    </Drawer>
  );
};
