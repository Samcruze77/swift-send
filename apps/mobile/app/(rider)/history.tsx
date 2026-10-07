import React from 'react';
import { Pressable, Text } from 'react-native';
import { useRouter } from 'expo-router';
import { Screen, Card, Notice, usePoll, s, ngn, when } from '../../src/ui';
import { useSession } from '../../src/session';

export default function RiderHistory() {
  const { api } = useSession();
  const router = useRouter();
  const { data, error, reload } = usePoll(() => api.riderEarnings(), 30000);

  return (
    <Screen onRefresh={reload}>
      <Text style={s.h1}>Earnings</Text>
      {error ? <Notice text={error} /> : null}
      {data ? (
        <Card>
          <Text style={s.muted}>Balance</Text>
          <Text style={s.h1}>{ngn(data.balanceNgn)}</Text>
          <Text style={s.muted}>This week {ngn(data.weekNgn)} ({data.weekCount}) · lifetime {ngn(data.lifetimeEarnedNgn)} ({data.completedCount})</Text>
        </Card>
      ) : null}
      <Text style={s.h2}>Recent payouts</Text>
      {data?.recent.length === 0 ? <Text style={s.muted}>No completed deliveries yet.</Text> : null}
      {data?.recent.map((r) => (
        <Pressable key={r.id} disabled={!r.deliveryId} onPress={() => r.deliveryId && router.push({ pathname: '/delivery/[id]', params: { id: r.deliveryId } })}>
          <Card>
            <Text style={s.text}>{ngn(r.amountNgn)} · {r.trackingNumber ?? 'Payout'}</Text>
            <Text style={s.muted}>{r.dropoff ?? ''} · {when(r.at)}</Text>
          </Card>
        </Pressable>
      ))}
    </Screen>
  );
}
