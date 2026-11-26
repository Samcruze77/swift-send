import React, { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { isActive } from '@swiftsend/shared';
import { Screen, Card, Button, StatusPill, Notice, usePoll, s, colors, ngn } from '../../src/ui';
import { useSession } from '../../src/session';
import { checkoutAndVerify } from '../../src/pay';

export default function CustomerHome() {
  const { api, user } = useSession();
  const router = useRouter();
  const [msg, setMsg] = useState<{ text: string; tone: 'error' | 'ok' } | null>(null);
  const { data, error, reload } = usePoll(async () => {
    const [wallet, list, feed, incoming] = await Promise.all([
      api.wallet(), api.listDeliveries({ limit: 50 }), api.notifications({ limit: 1 }),
      // packages others are sending to me: only once my number is verified (the server refuses otherwise)
      user?.isPhoneVerified ? api.incoming().catch(() => []) : Promise.resolve(null),
    ]);
    return {
      wallet, unread: feed.unread,
      active: list.data.filter((d) => isActive(d.canonicalStatus)),
      incoming: incoming ? incoming.filter((d) => isActive(d.status)) : null,
    };
  }, undefined, [user?.isPhoneVerified]);

  const topup = async (amount: number) => {
    setMsg(null);
    try {
      const r = await api.topup(amount, 'PAYSTACK');
      const out = await checkoutAndVerify(api, r.payment.authorizationUrl!, r.payment.reference); // the server confirms with the provider
      setMsg({ text: out.settled ? 'Top-up confirmed by the payment provider.' : `Top-up not confirmed (${out.status}).`, tone: out.settled ? 'ok' : 'error' });
      await reload();
    } catch (e) { setMsg({ text: e instanceof Error ? e.message : 'Top-up failed', tone: 'error' }); }
  };

  return (
    <Screen onRefresh={reload}>
      <View style={s.row}>
        <Text style={s.h1}>Hi {user?.fullName.split(' ')[0]}</Text>
        <Pressable onPress={() => router.push('/notifications')}><Text style={{ color: '#6ee7b7', fontWeight: '700' }}>Alerts{data && data.unread > 0 ? ` (${data.unread})` : ''}</Text></Pressable>
      </View>
      {error ? <Notice text={error} /> : null}
      {msg ? <Notice text={msg.text} tone={msg.tone} /> : null}
      <Card>
        <Text style={s.muted}>Wallet balance</Text>
        <Text style={s.h1}>{data?.wallet ? ngn(data.wallet.balanceNgn) : '—'}</Text>
        {data?.wallet && data.wallet.escrowLockedNgn > 0 ? <Text style={s.muted}>{ngn(data.wallet.escrowLockedNgn)} held for active deliveries</Text> : null}
        <View style={s.row}>
          {[2000, 5000, 10000].map((a) => <View key={a} style={{ flex: 1 }}><Button title={`+${ngn(a)}`} variant="outline" onPress={() => topup(a)} /></View>)}
        </View>
      </Card>
      <View style={{ flexDirection: 'row', gap: 10 }}>
        <View style={{ flex: 1 }}><Button title="Send a package" onPress={() => router.push({ pathname: '/(customer)/new', params: { mode: 'send' } })} /></View>
        <View style={{ flex: 1 }}><Button title="Receive a package" onPress={() => router.push({ pathname: '/(customer)/new', params: { mode: 'receive' } })} /></View>
      </View>
      <View style={{ flexDirection: 'row', gap: 10 }}>
        <View style={{ flex: 1 }}><Button title="Incoming to me" variant="outline" onPress={() => router.push({ pathname: '/(customer)/deliveries', params: { tab: 'incoming' } })} /></View>
        <View style={{ flex: 1 }}><Button title="Track a code" variant="outline" onPress={() => router.push('/track')} /></View>
      </View>
      <Text style={s.h2}>Coming to you</Text>
      {data && data.incoming === null ? (
        <Pressable onPress={() => router.push({ pathname: '/(customer)/deliveries', params: { tab: 'incoming' } })}>
          <Card>
            <Text style={s.text}>Expecting a package?</Text>
            <Text style={s.muted}>Verify your phone number to see deliveries people send to you, with live tracking and your handover code.</Text>
            <Text style={{ color: colors.emerald, fontSize: 13, fontWeight: '700' }}>Verify my number</Text>
          </Card>
        </Pressable>
      ) : null}
      {data?.incoming && data.incoming.length === 0 ? <Text style={s.muted}>Nothing on its way to you.</Text> : null}
      {data?.incoming?.map((d) => (
        <Pressable key={d.id} onPress={() => router.push({ pathname: '/incoming/[id]', params: { id: d.id } })}>
          <Card style={{ borderColor: '#065f46' }}>
            <View style={s.row}><Text style={s.mono}>{d.trackingNumber}</Text><StatusPill status={d.status} /></View>
            <Text style={s.text}>From {d.from}{d.pickupZone ? ` · ${d.pickupZone}` : ''}</Text>
            {d.deliveryOtp ? <Text style={{ color: colors.emerald, fontSize: 13, fontWeight: '700' }}>Handover code: <Text style={s.mono}>{d.deliveryOtp}</Text></Text> : null}
          </Card>
        </Pressable>
      ))}
      <Text style={s.h2}>Booked by you</Text>
      {data && data.active.length === 0 ? <Text style={s.muted}>Nothing in progress.</Text> : null}
      {data?.active.map((d) => (
        <Pressable key={d.id} onPress={() => router.push({ pathname: '/delivery/[id]', params: { id: d.id } })}>
          <Card>
            <Text style={s.mono}>{d.trackingNumber}</Text>
            <StatusPill status={d.canonicalStatus} />
            <Text style={s.muted}>To {d.dropoffReceiverName} · {d.dropoffAddress}</Text>
          </Card>
        </Pressable>
      ))}
    </Screen>
  );
}
