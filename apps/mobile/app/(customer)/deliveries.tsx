import React, { useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Screen, Card, Button, Chip, Field, StatusPill, Notice, usePoll, s, colors, ngn, when } from '../../src/ui';
import { useSession } from '../../src/session';

type Tab = 'sending' | 'incoming';

/** Proves the account owns its phone number (SMS code) before packages addressed to that number are shown. */
function VerifyPhone() {
  const { api, user, refreshUser } = useSession();
  const [sent, setSent] = useState<string | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; tone: 'error' | 'ok' } | null>(null);

  const send = async () => {
    setBusy(true); setMsg(null);
    try {
      const r = await api.sendPhoneCode();
      if (r.alreadyVerified) { await refreshUser(); return; }
      setSent(r.message);
      setHint(r.verificationPreview?.otpCode ?? null); // development builds only: there is no SMS provider locally
    } catch (e) { setMsg({ text: e instanceof Error ? e.message : 'Could not send the code', tone: 'error' }); }
    finally { setBusy(false); }
  };
  const verify = async () => {
    setBusy(true); setMsg(null);
    try { await api.verifyPhone(code.trim()); await refreshUser(); }
    catch (e) { setMsg({ text: e instanceof Error ? e.message : 'Wrong code', tone: 'error' }); }
    finally { setBusy(false); }
  };

  return (
    <Card>
      <Text style={s.h2}>Verify your phone number</Text>
      <Text style={s.muted}>Packages people send to {user?.phoneNumber || 'your number'} appear here once you confirm the number is yours. We text you a 6-digit code.</Text>
      {msg ? <Notice text={msg.text} tone={msg.tone} /> : null}
      {sent ? (
        <>
          <Text style={s.muted}>{sent}</Text>
          {hint ? <Text style={{ color: colors.amber, fontSize: 12 }}>Dev build: your code is {hint}</Text> : null}
          <Field label="Code" value={code} onChangeText={setCode} keyboardType="numeric" maxLength={6} placeholder="123456" />
          <Button title="Verify" busy={busy} disabled={code.trim().length !== 6} onPress={verify} />
          <Button title="Send a new code" variant="outline" disabled={busy} onPress={send} />
        </>
      ) : <Button title="Text me a code" busy={busy} onPress={send} />}
    </Card>
  );
}

function Incoming() {
  const { api, user } = useSession();
  const router = useRouter();
  const verified = !!user?.isPhoneVerified;
  const { data, error, reload } = usePoll(async () => (verified ? api.incoming() : null), 15000, [verified]);
  if (!verified) return <VerifyPhone />;
  return (
    <>
      {error ? <Notice text={error} /> : null}
      <Text style={s.muted}>Packages addressed to {user?.phoneNumber}. Pull down to refresh.</Text>
      {data && data.length === 0 ? <Card><Text style={s.muted}>Nothing on its way to you right now. When someone books a SwiftSend delivery to your number, it shows up here.</Text></Card> : null}
      {data?.map((d) => (
        <Pressable key={d.id} onPress={() => router.push({ pathname: '/incoming/[id]', params: { id: d.id } })}>
          <Card>
            <View style={s.row}><Text style={s.mono}>{d.trackingNumber}</Text><StatusPill status={d.status} /></View>
            <Text style={s.text}>From {d.from}{d.pickupZone ? ` · ${d.pickupZone}` : ''}</Text>
            <Text style={s.muted}>To {d.dropoffAddress}</Text>
            {d.deliveryOtp ? <Text style={{ color: colors.emerald, fontSize: 13, fontWeight: '700' }}>Handover code: <Text style={s.mono}>{d.deliveryOtp}</Text></Text> : null}
            <Text style={s.muted}>{when(d.createdAt)}</Text>
          </Card>
        </Pressable>
      ))}
      <Button title="Refresh" variant="outline" onPress={reload} />
    </>
  );
}

function Sending() {
  const { api } = useSession();
  const router = useRouter();
  const { data, error } = usePoll(() => api.listDeliveries({ limit: 50 }), 15000);
  return (
    <>
      {error ? <Notice text={error} /> : null}
      {data && data.data.length === 0 ? <Text style={s.muted}>No deliveries yet.</Text> : null}
      {data?.data.map((d) => (
        <Pressable key={d.id} onPress={() => router.push({ pathname: '/delivery/[id]', params: { id: d.id } })}>
          <Card>
            <View style={s.row}><Text style={s.mono}>{d.trackingNumber}</Text><StatusPill status={d.canonicalStatus} /></View>
            <Text style={s.text}>To {d.dropoffReceiverName} · {d.dropoffAddress}</Text>
            <Text style={s.muted}>{when(d.createdAt)} · {ngn(d.pricing.totalFareNgn)}</Text>
          </Card>
        </Pressable>
      ))}
    </>
  );
}

export default function CustomerDeliveries() {
  const params = useLocalSearchParams<{ tab?: string }>();
  const { refreshUser } = useSession();
  const [tab, setTab] = useState<Tab>(params.tab === 'incoming' ? 'incoming' : 'sending');
  useEffect(() => { if (params.tab === 'incoming' || params.tab === 'sending') setTab(params.tab); }, [params.tab]);
  // Keyed remount on pull-to-refresh so each list re-fetches immediately.
  const [nonce, setNonce] = useState(0);

  return (
    <Screen onRefresh={async () => { await refreshUser(); setNonce((n) => n + 1); }}>
      <Text style={s.h1}>My deliveries</Text>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <Chip title="Booked by me" active={tab === 'sending'} onPress={() => setTab('sending')} />
        <Chip title="Incoming to me" active={tab === 'incoming'} onPress={() => setTab('incoming')} />
      </View>
      {tab === 'sending' ? <Sending key={`s${nonce}`} /> : <Incoming key={`i${nonce}`} />}
    </Screen>
  );
}
