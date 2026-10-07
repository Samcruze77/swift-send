import React, { useState } from 'react';
import { Button } from '../ui/button';
import { api, errText } from '../../services/sharedApi';
import { Field, Notice, fmtTime, inputCls, timeAgo, usePolling } from '../common/ui';
import { Drawer, FilterBar, KV, LoadMore, PageHeader, ReasonDialog, Section, Select, Stat, StateBadge, Table, Td, TextFilter, Tr, useCursorList } from './adminUi';
import { can } from '../../../packages/shared/src';
import type { AdminMe, AuditRow } from '../../../packages/shared/src';

/** Communications monitor: queue health and delivery/retry/failure information. Message bodies, full contacts and tokens are never shown. */
export const AdminComms: React.FC<{ me: AdminMe; openDelivery: (id: string) => void }> = ({ me, openDelivery }) => {
  const [channel, setChannel] = useState(''); const [status, setStatus] = useState('');
  const { data: s } = usePolling(() => api.adminMessageSummary(), 15000);
  const list = useCursorList((cursor) => api.adminMessages({ channel: channel || undefined, status: status || undefined, cursor, limit: 30 }), [channel, status]);
  const [msg, setMsg] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const retry = async (id: string) => { setMsg(null); try { await api.adminRetryMessage(id); setMsg({ tone: 'ok', text: 'Re-queued. The worker sends it within seconds.' }); await list.reload(); } catch (e) { setMsg({ tone: 'error', text: errText(e) }); } };
  return (
    <div className="space-y-4">
      <PageHeader title="Communications" subtitle="Email, SMS and push messages: queue health, retries and failures." />
      {s && (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
            {['SENT', 'PENDING', 'FAILED', 'SKIPPED'].map((k) => <Stat key={k} label={`${k.toLowerCase()} (24h)`} value={s.byStatus[k] ?? 0} tone={k === 'FAILED' && (s.byStatus[k] ?? 0) > 0 ? 'warn' : 'default'} />)}
            <Stat label="Dead (all time)" value={s.deadTotal} tone={s.deadTotal > 0 ? 'bad' : 'default'} hint="retries exhausted" />
          </div>
          <div className="text-[11px] text-slate-400">Providers: email <b className="text-slate-200">{s.providers.email}</b> · sms <b className="text-slate-200">{s.providers.sms}</b> · push <b className="text-slate-200">{s.providers.push}</b>
            {[s.providers.email, s.providers.sms, s.providers.push].includes('log') && <span className="ml-2 text-amber-400">“log” sends nothing (development provider).</span>}
            {' · '}push devices: {s.pushDevices.filter((d) => d.active).reduce((a, d) => a + d.count, 0)} active, {s.pushDevices.filter((d) => !d.active).reduce((a, d) => a + d.count, 0)} inactive{s.oldestQueuedDueAt ? ` · oldest queued due ${timeAgo(s.oldestQueuedDueAt)}` : ''}</div>
        </>
      )}
      <FilterBar>
        <Select label="Channel" value={channel} onChange={(e) => setChannel(e.target.value)}><option value="">All</option><option value="EMAIL">Email</option><option value="SMS">SMS</option><option value="PUSH">Push</option></Select>
        <Select label="Status" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">All</option>{['PENDING', 'SENT', 'FAILED', 'DEAD', 'SKIPPED'].map((x) => <option key={x} value={x}>{x.toLowerCase()}</option>)}</Select>
      </FilterBar>
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}{list.error && <Notice tone="error">{list.error}</Notice>}
      <Table head={['When', 'Channel', 'Template', 'To (masked)', 'Status', 'Attempts', 'Detail', '']} isEmpty={!list.loading && list.rows.length === 0} empty="No messages.">
        {list.rows.map((m) => (
          <Tr key={m.id}>
            <Td className="whitespace-nowrap text-slate-500">{fmtTime(m.createdAt)}</Td><Td>{m.channel.toLowerCase()}</Td><Td>{m.template}</Td><Td className="font-mono">{m.recipient}</Td><Td><StateBadge value={m.status} /></Td><Td>{m.attempts}</Td>
            <Td className="max-w-[16rem] truncate text-slate-400">{m.lastError ?? (m.status === 'PENDING' ? `next attempt ${fmtTime(m.nextAttemptAt)}` : m.provider ? `via ${m.provider}` : '')}{m.deliveryId && <button className="ml-2 text-emerald-400 hover:underline" onClick={() => openDelivery(m.deliveryId!)}>delivery</button>}</Td>
            <Td>{m.retryable && can(me, 'comms:manage') && <Button size="sm" variant="outline" onClick={() => retry(m.id)}>Retry</Button>}</Td>
          </Tr>
        ))}
      </Table>
      <LoadMore show={list.hasMore} onClick={list.more} />
    </div>
  );
};

/** Audit log (Super Admin): who did what, when, from where. */
export const AdminAudit: React.FC = () => {
  const [q, setQ] = useState(''); const [action, setAction] = useState(''); const [open, setOpen] = useState<AuditRow | null>(null);
  const list = useCursorList((cursor) => api.adminAuditLogs({ q: q || undefined, action: action || undefined, cursor, limit: 50 }), [q, action]);
  return (
    <div className="space-y-4">
      <PageHeader title="Audit log" subtitle="Append-only record of privileged and financial actions, attributed to the person who performed them." />
      <FilterBar>
        <TextFilter value={q} onChange={setQ} placeholder="Search action, entity or id…" />
        <Select label="Action" value={action} onChange={(e) => setAction(e.target.value)}><option value="">All</option>{['STATUS_CHANGE', 'RIDER_FORCED_OFFLINE', 'RIDER_VERIFICATION', 'USER_STATUS_CHANGE', 'ADMIN_CREATED', 'ADMIN_ROLE_CHANGED', 'API_KEY_REVOKED', 'PAYMENT_VERIFY_REQUESTED', 'REFUND_REQUESTED', 'MESSAGE_RETRY_REQUESTED', 'PROOF_VIEWED', 'OTP_RESET'].map((a) => <option key={a} value={a}>{a.toLowerCase().replace(/_/g, ' ')}</option>)}</Select>
      </FilterBar>
      {list.error && <Notice tone="error">{list.error}</Notice>}
      <Table head={['When', 'Who', 'Action', 'Entity', 'From']} isEmpty={!list.loading && list.rows.length === 0} empty="No audit entries match.">
        {list.rows.map((r) => <Tr key={r.id} onClick={() => setOpen(r)}><Td className="whitespace-nowrap text-slate-500">{fmtTime(r.createdAt)}</Td><Td>{r.actor ? <><div className="text-slate-100">{r.actor.fullName}</div><div className="text-[10px] text-slate-500">{r.actor.role.toLowerCase().replace(/_/g, ' ')}</div></> : <span className="text-slate-500">system</span>}</Td><Td className="font-mono">{r.action}</Td><Td>{r.entityName} <span className="text-[10px] text-slate-500">{r.entityId.slice(0, 8)}</span></Td><Td className="text-slate-500">{r.ipAddress ?? '—'}</Td></Tr>)}
      </Table>
      <LoadMore show={list.hasMore} onClick={list.more} />
      {open && (
        <Drawer title={open.action} onClose={() => setOpen(null)}>
          <Section title="Entry"><KV label="When">{fmtTime(open.createdAt)}</KV><KV label="Who">{open.actor ? `${open.actor.fullName} (${open.actor.email})` : 'system'}</KV><KV label="Entity">{open.entityName} {open.entityId}</KV><KV label="From">{open.ipAddress ?? '—'}</KV><KV label="Request id">{open.requestId ?? '—'}</KV></Section>
          {open.oldValues != null && <Section title="Before"><pre className="text-[11px] text-slate-300 whitespace-pre-wrap break-words">{JSON.stringify(open.oldValues, null, 2)}</pre></Section>}
          {open.newValues != null && <Section title="After"><pre className="text-[11px] text-slate-300 whitespace-pre-wrap break-words">{JSON.stringify(open.newValues, null, 2)}</pre></Section>}
        </Drawer>
      )}
    </div>
  );
};

const ADMIN_ROLES = ['OPERATIONS_ADMIN', 'DISPATCH_ADMIN', 'FINANCE_ADMIN', 'SUPPORT_ADMIN', 'ANALYTICS_ADMIN'];
const roleHelp: Record<string, string> = {
  SUPER_ADMIN: 'Full control. Exactly one exists.', OPERATIONS_ADMIN: 'Deliveries, riders, customers, businesses, zones, communications.', DISPATCH_ADMIN: 'Live dispatch, manual assignment, riders.',
  FINANCE_ADMIN: 'Payments, refunds, reconciliation, pricing, settlements.', SUPPORT_ADMIN: 'Customer support: deliveries, customers, disputes, communications.', ANALYTICS_ADMIN: 'Read-only analytics, deliveries and payments.',
};

/** Administrator management (Super Admin). Roles are fixed permission sets defined in the server; this screen only assigns them. */
export const AdminAdmins: React.FC<{ me: AdminMe }> = ({ me }) => {
  const { data, error, reload } = usePolling(() => api.adminAdmins(), 0);
  const [msg, setMsg] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [creating, setCreating] = useState(false); const [form, setForm] = useState({ fullName: '', email: '', phoneNumber: '', password: '', role: 'SUPPORT_ADMIN' });
  const [roleFor, setRoleFor] = useState<{ id: string; name: string; role: string } | null>(null); const [newRole, setNewRole] = useState('SUPPORT_ADMIN'); const [off, setOff] = useState<{ id: string; name: string; active: boolean } | null>(null);
  const run = async (fn: () => Promise<unknown>, ok: string) => { setMsg(null); try { await fn(); setMsg({ tone: 'ok', text: ok }); await reload(); } catch (e) { setMsg({ tone: 'error', text: errText(e) }); } };
  return (
    <div className="space-y-4">
      <PageHeader title="Administrators" subtitle="Who can operate the platform, and with which role." right={<Button size="sm" variant="emerald" onClick={() => setCreating(true)}>New administrator</Button>} />
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}{error && <Notice tone="error">{error}</Notice>}
      <Table head={['Administrator', 'Role', 'Account', 'Last sign-in', '']} isEmpty={(data ?? []).length === 0}>
        {(data ?? []).map((a) => (
          <Tr key={a.id}>
            <Td><div className="text-slate-100">{a.fullName}{a.id === me.id ? ' (you)' : ''}</div><div className="text-[10px] text-slate-500">{a.email}</div></Td>
            <Td><div>{a.role.toLowerCase().replace(/_/g, ' ')}</div><div className="text-[10px] text-slate-500 max-w-[16rem]">{roleHelp[a.role]}</div></Td>
            <Td>{a.isActive ? <StateBadge value="ACTIVE" /> : <StateBadge value="DEACTIVATED" />}</Td><Td className="text-slate-500">{fmtTime(a.lastLoginAt)}</Td>
            <Td>{a.role !== 'SUPER_ADMIN' && a.id !== me.id && <div className="flex gap-1.5"><Button size="sm" variant="outline" onClick={() => { setRoleFor({ id: a.id, name: a.fullName, role: a.role }); setNewRole(a.role); }}>Change role</Button><Button size="sm" variant={a.isActive ? 'destructive' : 'emerald'} onClick={() => setOff({ id: a.id, name: a.fullName, active: a.isActive })}>{a.isActive ? 'Deactivate' : 'Reactivate'}</Button></div>}</Td>
          </Tr>
        ))}
      </Table>
      {creating && (
        <Drawer title="New administrator" onClose={() => setCreating(false)}>
          <div className="space-y-3">
            <Field label="Full name"><input className={inputCls} value={form.fullName} onChange={(e) => setForm({ ...form, fullName: e.target.value })} /></Field>
            <Field label="Email"><input className={inputCls} value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
            <Field label="Nigerian phone number"><input className={inputCls} value={form.phoneNumber} onChange={(e) => setForm({ ...form, phoneNumber: e.target.value })} /></Field>
            <Field label="Temporary password" hint="At least 12 characters with upper/lower case, a digit and a symbol. Share it securely."><input type="password" className={inputCls} value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></Field>
            <Field label="Role"><select className={inputCls} value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>{ADMIN_ROLES.map((r) => <option key={r} value={r}>{r.toLowerCase().replace(/_/g, ' ')}</option>)}</select></Field>
            <p className="text-[11px] text-slate-500">{roleHelp[form.role]}</p>
            <Button variant="emerald" onClick={() => run(async () => { await api.adminCreateAdmin(form); setCreating(false); setForm({ fullName: '', email: '', phoneNumber: '', password: '', role: 'SUPPORT_ADMIN' }); }, 'Administrator created.')}>Create</Button>
          </div>
        </Drawer>
      )}
      {roleFor && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label="Change role">
          <div className="absolute inset-0 bg-slate-950/80" onClick={() => setRoleFor(null)} />
          <div className="relative w-full max-w-md space-y-3 rounded-xl border border-slate-800 bg-slate-950 p-5">
            <h3 className="text-sm font-black text-white">Change role for {roleFor.name}</h3>
            <select className={inputCls} value={newRole} onChange={(e) => setNewRole(e.target.value)}>{ADMIN_ROLES.map((r) => <option key={r} value={r}>{r.toLowerCase().replace(/_/g, ' ')}</option>)}</select>
            <p className="text-[11px] text-slate-400">{roleHelp[newRole]} Their sessions end and the new role applies at next sign-in.</p>
            <div className="flex justify-end gap-2"><Button variant="ghost" size="sm" onClick={() => setRoleFor(null)}>Cancel</Button><Button variant="emerald" size="sm" disabled={newRole === roleFor.role} onClick={() => run(async () => { await api.adminSetRole(roleFor.id, newRole); setRoleFor(null); }, 'Role changed.')}>Change role</Button></div>
          </div>
        </div>
      )}
      {off && <ReasonDialog title={`${off.active ? 'Deactivate' : 'Reactivate'} ${off.name}`} description="Takes effect immediately; deactivated administrators are signed out everywhere." confirmLabel="Confirm" danger={off.active} noReason onCancel={() => setOff(null)} onConfirm={async () => { await api.setUserActive(off.id, !off.active); setOff(null); setMsg({ tone: 'ok', text: 'Administrator updated.' }); await reload(); }} />}
    </div>
  );
};
