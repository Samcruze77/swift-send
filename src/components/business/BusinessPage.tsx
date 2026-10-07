// Business portal: profile, branches, staff and a delivery/spend summary. Owners edit; staff can view.
import React, { useEffect, useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '../ui/card';
import { Button } from '../ui/button';
import { Badge } from '../ui/badge';
import { api, errText } from '../../services/sharedApi';
import { Field, Notice, formatNgn, inputCls, usePolling } from '../common/ui';
import { can } from '../../../packages/shared/src';
import type { AuthUser, BranchDto, BusinessProfile } from '../../../packages/shared/src';

type Tab = 'profile' | 'branches' | 'staff' | 'reports';

export const BusinessPage: React.FC<{ user: AuthUser }> = ({ user }) => {
  const [tab, setTab] = useState<Tab>('profile');
  const owner = can(user, 'business:profile:manage');
  return (
    <div className="space-y-4">
      <div className="border-b border-slate-800/80 pb-4">
        <h1 className="text-xl sm:text-2xl font-black text-white tracking-tight">{user.businessName ?? 'Business'}</h1>
        <p className="text-xs text-slate-400 mt-0.5">Profile, pickup branches, team and reports.</p>
      </div>
      <div className="flex gap-2">
        {(['profile', 'branches', 'staff', 'reports'] as Tab[]).filter((t) => t !== 'staff' || can(user, 'business:staff:manage')).map((t) => (
          <button key={t} onClick={() => setTab(t)} className={`rounded-full border px-3 py-1 text-[11px] font-semibold capitalize ${tab === t ? 'border-emerald-500/50 bg-emerald-500/10 text-emerald-300' : 'border-slate-800 text-slate-400 hover:text-slate-200'}`}>{t}</button>
        ))}
      </div>
      {tab === 'profile' && <Profile editable={owner} />}
      {tab === 'branches' && <Branches editable={can(user, 'business:branches:manage')} />}
      {tab === 'staff' && <Staff />}
      {tab === 'reports' && <Reports />}
    </div>
  );
};

const Profile: React.FC<{ editable: boolean }> = ({ editable }) => {
  const { data: b, reload } = usePolling(() => api.business(), 0);
  const [form, setForm] = useState<Partial<BusinessProfile>>({});
  const [msg, setMsg] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  useEffect(() => { if (b) setForm({ businessName: b.businessName, contactEmail: b.contactEmail, contactPhone: b.contactPhone, supportPhone: b.supportPhone, websiteUrl: b.websiteUrl, registeredAddress: b.registeredAddress, rcNumber: b.rcNumber }); }, [b?.id]);
  if (!b) return <div className="text-xs text-slate-500">Loading…</div>;
  const set = (k: keyof BusinessProfile) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value || null });
  const save = async () => { try { await api.updateBusiness({ ...form, websiteUrl: form.websiteUrl || null, supportPhone: form.supportPhone || null, rcNumber: form.rcNumber || null } as any); setMsg({ tone: 'ok', text: 'Profile saved.' }); reload(); } catch (e) { setMsg({ tone: 'error', text: errText(e) }); } };
  return (
    <div className="grid lg:grid-cols-3 gap-4">
      <Card className="lg:col-span-2"><CardHeader><CardTitle>Business profile</CardTitle></CardHeader><CardContent className="p-4 grid sm:grid-cols-2 gap-3">
        <Field label="Business name"><input className={inputCls} disabled={!editable} value={form.businessName ?? ''} onChange={set('businessName')} /></Field>
        <Field label="Contact email"><input className={inputCls} disabled={!editable} value={form.contactEmail ?? ''} onChange={set('contactEmail')} /></Field>
        <Field label="Contact phone"><input className={inputCls} disabled={!editable} value={form.contactPhone ?? ''} onChange={set('contactPhone')} /></Field>
        <Field label="Support phone"><input className={inputCls} disabled={!editable} value={form.supportPhone ?? ''} onChange={set('supportPhone')} /></Field>
        <Field label="Website"><input className={inputCls} disabled={!editable} value={form.websiteUrl ?? ''} onChange={set('websiteUrl')} placeholder="https://" /></Field>
        <Field label="RC number"><input className={inputCls} disabled={!editable} value={form.rcNumber ?? ''} onChange={set('rcNumber')} /></Field>
        <div className="sm:col-span-2"><Field label="Registered address"><input className={inputCls} disabled={!editable} value={form.registeredAddress ?? ''} onChange={set('registeredAddress')} /></Field></div>
        {msg && <div className="sm:col-span-2"><Notice tone={msg.tone}>{msg.text}</Notice></div>}
        {editable ? <div className="sm:col-span-2"><Button variant="emerald" size="sm" onClick={save}>Save changes</Button></div> : <div className="sm:col-span-2 text-[11px] text-slate-500">Only the business owner can edit the profile.</div>}
      </CardContent></Card>
      <Card><CardHeader><CardTitle>Account</CardTitle></CardHeader><CardContent className="p-4 space-y-2 text-xs text-slate-300">
        <div className="flex justify-between"><span>Verification</span><Badge variant={b.verificationStatus === 'APPROVED' ? 'emerald' : 'amber'}>{b.verificationStatus.toLowerCase()}</Badge></div>
        <div className="flex justify-between"><span>Wallet balance</span><span className="font-mono text-white">{formatNgn(b.wallet?.balanceNgn ?? 0)}</span></div>
        <div className="flex justify-between"><span>Held in escrow</span><span className="font-mono">{formatNgn(b.wallet?.escrowLockedNgn ?? 0)}</span></div>
        <div className="flex justify-between"><span>Active deliveries</span><span>{b.counts?.activeDeliveries}</span></div>
        <div className="flex justify-between"><span>Total deliveries</span><span>{b.counts?.totalDeliveries}</span></div>
        <div className="flex justify-between"><span>Branches / staff</span><span>{b.counts?.branches} / {b.counts?.staff}</span></div>
      </CardContent></Card>
    </div>
  );
};

const emptyBranch = { name: '', address: '', latitude: 6.4474, longitude: 3.4842, contactName: '', contactPhone: '', zoneName: '' };
const Branches: React.FC<{ editable: boolean }> = ({ editable }) => {
  const { data: list, reload } = usePolling(() => api.branches(), 0);
  const [form, setForm] = useState<any>(emptyBranch);
  const [msg, setMsg] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const add = async () => { try { await api.createBranch({ ...form, latitude: Number(form.latitude), longitude: Number(form.longitude), zoneName: form.zoneName || undefined }); setForm(emptyBranch); setMsg({ tone: 'ok', text: 'Branch added.' }); reload(); } catch (e) { setMsg({ tone: 'error', text: errText(e) }); } };
  return (
    <div className="grid lg:grid-cols-3 gap-4">
      <Card className="lg:col-span-2"><CardHeader><CardTitle>Pickup branches</CardTitle></CardHeader><CardContent className="p-0">
        <table className="w-full text-xs"><tbody>
          {(list ?? []).map((b: BranchDto) => (<tr key={b.id} className="border-b border-slate-900"><td className="p-3 text-slate-200">{b.name} {b.isDefault && <Badge variant="emerald">default</Badge>}<div className="text-[10px] text-slate-500">{b.address}</div></td><td className="p-3 text-slate-400">{b.contactName}<div className="text-[10px]">{b.contactPhone}</div></td><td className="p-3 text-right space-x-1">{editable && !b.isDefault && <Button size="sm" variant="ghost" onClick={async () => { await api.updateBranch(b.id, { isDefault: true }); reload(); }}>Make default</Button>}{editable && <Button size="sm" variant="ghost" onClick={async () => { if (confirm(`Remove ${b.name}?`)) { await api.deleteBranch(b.id); reload(); } }}>Remove</Button>}</td></tr>))}
          {(list ?? []).length === 0 && <tr><td className="p-6 text-center text-slate-500">No branches yet. Add your first pickup location.</td></tr>}
        </tbody></table></CardContent></Card>
      {editable && (
        <Card><CardHeader><CardTitle>Add a branch</CardTitle></CardHeader><CardContent className="p-4 space-y-2">
          <Field label="Name"><input className={inputCls} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
          <Field label="Address"><input className={inputCls} value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} /></Field>
          <div className="grid grid-cols-2 gap-2"><Field label="Latitude"><input className={inputCls} value={form.latitude} onChange={(e) => setForm({ ...form, latitude: e.target.value })} /></Field><Field label="Longitude"><input className={inputCls} value={form.longitude} onChange={(e) => setForm({ ...form, longitude: e.target.value })} /></Field></div>
          <Field label="Contact name"><input className={inputCls} value={form.contactName} onChange={(e) => setForm({ ...form, contactName: e.target.value })} /></Field>
          <Field label="Contact phone"><input className={inputCls} value={form.contactPhone} onChange={(e) => setForm({ ...form, contactPhone: e.target.value })} /></Field>
          {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
          <Button variant="emerald" size="sm" onClick={add}>Add branch</Button>
        </CardContent></Card>
      )}
    </div>
  );
};

const Staff: React.FC = () => {
  const { data: list, reload } = usePolling(() => api.staff(), 0);
  const [f, setF] = useState({ fullName: '', email: '', phoneNumber: '', password: '' });
  const [msg, setMsg] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const add = async () => { try { await api.createStaff(f); setF({ fullName: '', email: '', phoneNumber: '', password: '' }); setMsg({ tone: 'ok', text: 'Staff account created. Share the credentials securely.' }); reload(); } catch (e) { setMsg({ tone: 'error', text: errText(e) }); } };
  return (
    <div className="grid lg:grid-cols-3 gap-4">
      <Card className="lg:col-span-2"><CardHeader><CardTitle>Team</CardTitle></CardHeader><CardContent className="p-0">
        <table className="w-full text-xs"><tbody>
          {(list ?? []).map((s) => (<tr key={s.id} className="border-b border-slate-900"><td className="p-3 text-slate-200">{s.fullName}<div className="text-[10px] text-slate-500">{s.email}</div></td><td className="p-3"><Badge variant={s.memberRole === 'OWNER' ? 'emerald' : 'secondary'}>{s.memberRole.toLowerCase()}</Badge></td><td className="p-3 text-right">{s.memberRole === 'STAFF' && <Button size="sm" variant="ghost" onClick={async () => { if (confirm(`Remove ${s.fullName}? They lose access immediately.`)) { await api.removeStaff(s.id); reload(); } }}>Remove</Button>}</td></tr>))}
        </tbody></table></CardContent></Card>
      <Card><CardHeader><CardTitle>Add staff</CardTitle></CardHeader><CardContent className="p-4 space-y-2">
        <Field label="Full name"><input className={inputCls} value={f.fullName} onChange={(e) => setF({ ...f, fullName: e.target.value })} /></Field>
        <Field label="Email"><input className={inputCls} value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
        <Field label="Phone"><input className={inputCls} value={f.phoneNumber} onChange={(e) => setF({ ...f, phoneNumber: e.target.value })} /></Field>
        <Field label="Temporary password" hint="8+ characters with upper/lower case, a number and a symbol."><input className={inputCls} type="password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} /></Field>
        {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
        <Button variant="emerald" size="sm" onClick={add}>Create account</Button>
        <div className="text-[10px] text-slate-500">Staff can create and track deliveries but cannot top up the wallet, change settings or manage API keys.</div>
      </CardContent></Card>
    </div>
  );
};

const Reports: React.FC = () => {
  const { data: r } = usePolling(() => api.businessReport(), 0);
  if (!r) return <div className="text-xs text-slate-500">Loading…</div>;
  return (
    <div className="grid sm:grid-cols-3 gap-3">
      <Card><CardContent className="p-4"><div className="text-[10px] uppercase text-slate-500">Deliveries (30 days)</div><div className="text-2xl font-black text-white">{r.totalDeliveries}</div></CardContent></Card>
      <Card><CardContent className="p-4"><div className="text-[10px] uppercase text-slate-500">Spend</div><div className="text-2xl font-black text-white font-mono">{formatNgn(r.totalSpendNgn)}</div></CardContent></Card>
      <Card><CardContent className="p-4"><div className="text-[10px] uppercase text-slate-500">Avg. delivery time</div><div className="text-2xl font-black text-white">{r.averageDeliveryMinutes} min</div></CardContent></Card>
      <Card className="sm:col-span-3"><CardHeader><CardTitle>By status</CardTitle></CardHeader><CardContent className="p-4 flex flex-wrap gap-2">{Object.entries(r.byStatus).map(([k, v]) => <Badge key={k} variant="secondary">{k.replace(/_/g, ' ').toLowerCase()} · {v}</Badge>)}</CardContent></Card>
    </div>
  );
};
