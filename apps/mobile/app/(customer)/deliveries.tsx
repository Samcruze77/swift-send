import React from 'react';
import { Pressable, Text } from 'react-native';
import { useRouter } from 'expo-router';
import { Screen, Card, StatusPill, Notice, usePoll, s, ngn, when } from '../../src/ui';
import { useSession } from '../../src/session';

export default function CustomerDeliveries() {
  const { api } = useSession();
  const router = useRouter();
  const { data, error, reload } = usePoll(() => api.listDeliveries({ limit: 50 }), 15000);

  return (
    <Screen onRefresh={reload}>
      <Text style={s.h1}>My deliveries</Text>
      {error ? <Notice text={error} /> : null}
      {data && data.data.length === 0 ? <Text style={s.muted}>No deliveries yet.</Text> : null}
      {data?.data.map((d) => (
        <Pressable key={d.id} onPress={() => router.push({ pathname: '/delivery/[id]', params: { id: d.id } })}>
          <Card>
            <Text style={s.mono}>{d.trackingNumber}</Text>
            <StatusPill status={d.canonicalStatus} />
            <Text style={s.text}>{d.dropoffAddress}</Text>
            <Text style={s.muted}>{when(d.createdAt)} · {ngn(d.pricing.totalFareNgn)}</Text>
          </Card>
        </Pressable>
      ))}
    </Screen>
  );
}
