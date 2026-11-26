import React, { useEffect, useRef, useState } from 'react';
import { Text, TextInput, View } from 'react-native';
import { useRouter } from 'expo-router';
import type { DeliveryDto } from '@swiftsend/shared';
import { Screen, Card, Button, StatusPill, Notice, usePoll, useCountdown, s, colors, ngn } from '../../src/ui';
import { useSession } from '../../src/session';
import { ensureLocationPermission, isTracking, startRiderTracking, stopRiderTracking } from '../../src/location';
import { captureProofPhoto } from '../../src/camera';
import { openCall, openNavigation } from '../../src/nav';

// Forward steps a rider may take. The server is the authority: it only returns the steps the state machine allows
// (allowedNextStatuses), so a modified client still cannot skip or reorder states.
const STEP_LABEL: Record<string, string> = {
  ARRIVED_AT_PICKUP: 'I have arrived at pickup', PICKED_UP: 'Package picked up (confirm pickup)', IN_TRANSIT: 'Start trip to drop-off',
  ARRIVED_AT_DESTINATION: 'I have arrived at drop-off',
};

function Offer({ d, busy, onAccept, onReject }: { d: DeliveryDto; busy: string | null; onAccept: () => void; onReject: () => void }) {
  const left = useCountdown(d.assignment?.expiresAt);
  const expired = left <= 0;
  return (
    <Card style={{ borderColor: expired ? colors.border : colors.emerald }}>
      <View style={s.row}><Text style={s.h2}>New job offer</Text><Text style={{ color: left < 15 ? colors.rose : colors.emerald, fontWeight: '800' }}>{expired ? 'Expired' : `${left}s`}</Text></View>
      <Text style={s.text}>{d.pickupAddress}</Text>
      <Text style={s.muted}>to {d.dropoffAddress}</Text>
      <Text style={s.muted}>{d.weightKg}kg{d.isExpress ? ' · express' : ''}{d.pricing?.riderPayoutNgn != null ? ` · you earn ${ngn(d.pricing.riderPayoutNgn)}` : ''}</Text>
      <View style={[s.row, { marginTop: 6 }]}>
        <View style={{ flex: 1 }}><Button title="Accept" busy={busy === 'a' + d.id} disabled={expired} onPress={onAccept} /></View>
        <View style={{ flex: 1 }}><Button title="Reject" variant="outline" busy={busy === 'r' + d.id} onPress={onReject} /></View>
      </View>
    </Card>
  );
}

export default function RiderWork() {
  const { api } = useSession();
  const router = useRouter();
  const [msg, setMsg] = useState<{ text: string; tone: 'error' | 'ok' } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [otp, setOtp] = useState('');
  const [gps, setGps] = useState<'on' | 'off' | 'foreground-only' | 'denied'>('off');
  const { data, error, reload } = usePoll(async () => ({ me: await api.riderMe(), jobs: await api.riderJobs() }), 5000);

  const run = async (key: string, fn: () => Promise<unknown>, ok?: string) => {
    setBusy(key); setMsg(null);
    try { await fn(); if (ok) setMsg({ text: ok, tone: 'ok' }); await reload(); }
    catch (e) { setMsg({ text: e instanceof Error ? e.message : 'Action failed', tone: 'error' }); }
    finally { setBusy(null); }
  };

  const online = data?.me.status === 'AVAILABLE_ONLINE' || data?.me.status === 'ON_DELIVERY';

  // GPS follows the online state (including after an app restart while still online).
  const lastOnline = useRef<boolean | null>(null);
  useEffect(() => {
    if (!data || lastOnline.current === online) return;
    lastOnline.current = online;
    (async () => {
      if (online) { const p = await startRiderTracking(); setGps(p === 'granted' ? 'on' : p); }
      else { await stopRiderTracking(); setGps('off'); }
    })();
  }, [online, data]);
  useEffect(() => { void isTracking().then((t) => t && setGps('on')); }, []);

  const toggle = () => run('avail', async () => {
    if (!online) {
      // permission first (an online rider with no location cannot be dispatched to), but start posting only AFTER the server
      // says we are online: the server refuses location from offline riders and the task stops itself on that refusal
      if ((await ensureLocationPermission()) === 'denied') throw new Error('Location permission is required to go online.');
      await api.setAvailability('AVAILABLE_ONLINE');
      const p = await startRiderTracking();
      setGps(p === 'granted' ? 'on' : p);
    } else {
      await api.setAvailability('OFFLINE');
      await stopRiderTracking();
      setGps('off');
    }
  });

  const photo = (d: DeliveryDto, type: 'PICKUP_PHOTO' | 'DELIVERY_PHOTO') => run('p' + type + d.id, async () => {
    const c = await captureProofPhoto();
    if (!c.ok) throw new Error(c.reason === 'permission' ? 'Camera permission is required.' : c.reason === 'too-large' ? 'Photo too large, try again.' : 'Photo cancelled.');
    await api.uploadProof(d.id, { type, dataUrl: c.dataUrl });
  }, 'Photo uploaded');

  return (
    <Screen onRefresh={reload}>
      <Text style={s.h1}>Rider</Text>
      {error ? <Notice text={error} /> : null}
      {msg ? <Notice text={msg.text} tone={msg.tone} /> : null}
      <Card>
        <Text style={s.h2}>{online ? 'You are online' : 'You are offline'}</Text>
        <Text style={s.muted}>Today {data ? ngn(data.me.earnings.todayNgn) : '—'} · {data?.me.earnings.todayCount ?? 0} trips · GPS {gps === 'on' ? 'sharing' : gps === 'foreground-only' ? 'foreground only (allow "all the time" for background)' : gps === 'denied' ? 'denied' : 'off'}</Text>
        <Button title={online ? 'Go offline' : 'Go online'} variant={online ? 'outline' : 'primary'} busy={busy === 'avail'} disabled={!online && !data?.me.isVerified} onPress={toggle} />
        {data && !data.me.isVerified ? <Text style={s.muted}>Your account is awaiting verification.</Text> : null}
      </Card>

      {data?.jobs.offers.map((d) => (
        <Offer key={d.id} d={d} busy={busy}
          onAccept={() => run('a' + d.id, () => api.acceptJob(d.id), 'Job accepted')}
          onReject={() => run('r' + d.id, () => api.rejectJob(d.id))} />
      ))}

      {data?.jobs.active.map((d) => {
        const st = d.canonicalStatus;
        const toPickup = st === 'RIDER_ACCEPTED' || st === 'ARRIVED_AT_PICKUP';
        const steps = d.allowedNextStatuses.filter((n) => STEP_LABEL[n]);
        return (
          <Card key={d.id}>
            <Text style={s.mono} onPress={() => router.push({ pathname: '/delivery/[id]', params: { id: d.id } })}>{d.trackingNumber}</Text>
            <StatusPill status={st} rider />
            <Text style={s.h2}>{toPickup ? 'Pickup' : 'Drop-off'}</Text>
            <Text style={s.text}>{toPickup ? d.pickupAddress : d.dropoffAddress}</Text>
            <Text style={s.muted}>{toPickup ? `${d.pickupSenderName ?? ''} ${d.pickupSenderPhone ?? ''}` : `${d.dropoffReceiverName} ${d.dropoffReceiverPhone}`}</Text>
            <View style={s.row}>
              <View style={{ flex: 1 }}><Button title="Navigate" variant="outline" onPress={() => (toPickup ? openNavigation(d.pickupLat, d.pickupLng, d.pickupAddress) : openNavigation(d.dropoffLat, d.dropoffLng, d.dropoffAddress))} /></View>
              <View style={{ flex: 1 }}><Button title="Call" variant="outline" onPress={() => openCall(toPickup ? d.pickupSenderPhone : d.dropoffReceiverPhone)} /></View>
            </View>
            {steps.map((n) => (
              <Button key={n} title={STEP_LABEL[n]} busy={busy === n + d.id} onPress={() => run(n + d.id, () => api.setStatus(d.id, n))} />
            ))}
            {st === 'ARRIVED_AT_PICKUP' ? <Button title="Take pickup photo" variant="outline" busy={busy === 'pPICKUP_PHOTO' + d.id} onPress={() => photo(d, 'PICKUP_PHOTO')} /> : null}
            {st === 'IN_TRANSIT' || st === 'ARRIVED_AT_DESTINATION' ? (
              <>
                <Button title="Take delivery photo" variant="outline" busy={busy === 'pDELIVERY_PHOTO' + d.id} onPress={() => photo(d, 'DELIVERY_PHOTO')} />
                <Text style={s.muted}>Ask the receiver for their delivery code. The server checks it and completes the delivery.</Text>
                <TextInput style={s.input} placeholder="Receiver's delivery code" placeholderTextColor={colors.faint} keyboardType="number-pad" maxLength={6} value={otp} onChangeText={setOtp} />
                <Button title="Confirm delivery" busy={busy === 'otp' + d.id} disabled={otp.length < 4}
                  onPress={() => run('otp' + d.id, async () => { await api.verifyOtp(d.id, otp); setOtp(''); }, 'Delivered')} />
              </>
            ) : null}
          </Card>
        );
      })}

      {data && data.jobs.offers.length === 0 && data.jobs.active.length === 0 ? (
        <Text style={s.muted}>{online ? 'Waiting for offers…' : 'Go online to receive jobs.'}</Text>
      ) : null}
    </Screen>
  );
}
