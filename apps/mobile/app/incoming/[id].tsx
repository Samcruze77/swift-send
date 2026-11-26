// A package someone else is sending to me: live map, ETA, rider, handover code and the shipment timeline.
// The server only returns it when the delivery is addressed to my verified phone number.
import React from 'react';
import { Text, View } from 'react-native';
import { Stack, useLocalSearchParams } from 'expo-router';
import { isLive } from '@swiftsend/shared';
import { Screen, Card, Button, StatusPill, Notice, usePoll, s, colors, when } from '../../src/ui';
import { useSession } from '../../src/session';
import { openCall } from '../../src/nav';
import { LiveMap, Timeline, timelineFromHistory } from '../../src/map';

export default function IncomingDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { api } = useSession();
  const { data: d, error, reload } = usePoll(() => api.incomingDelivery(String(id)), 5000, [id]);
  const t = d?.tracking;

  return (
    <Screen header onRefresh={reload}>
      <Stack.Screen options={{ headerShown: true, title: d?.trackingNumber ?? 'Incoming package', headerStyle: { backgroundColor: colors.card }, headerTintColor: colors.text }} />
      {error ? <Notice text={error} /> : null}
      {d && t ? (
        <>
          <Card>
            <Text style={s.muted}>Incoming package</Text>
            <Text style={s.mono}>{d.trackingNumber}</Text>
            <StatusPill status={d.status} />
            <Text style={s.text}>From {d.from}{d.pickupZone ? ` · ${d.pickupZone}` : ''}</Text>
            <Text style={s.muted}>To {d.receiverName} · {d.dropoffAddress}</Text>
          </Card>

          {d.deliveryOtp ? (
            <Card style={{ borderColor: colors.emerald }}>
              <Text style={s.muted}>Your handover code. Give it to the rider only when you have the package.</Text>
              <Text style={{ color: colors.text, fontSize: 30, fontWeight: '800', letterSpacing: 6, fontFamily: 'monospace' }}>{d.deliveryOtp}</Text>
            </Card>
          ) : null}

          {d.status !== 'DELIVERED' && d.status !== 'CANCELLED' && d.status !== 'FAILED' ? (
            <Card style={{ borderColor: t.live ? colors.emerald : colors.border }}>
              <View style={s.row}>
                <Text style={s.h2}>{t.live ? 'Live tracking' : 'Route'}</Text>
                {t.live ? <Text style={{ color: colors.emerald, fontSize: 12, fontWeight: '700' }}>ETA ~{t.etaMinutes} min</Text> : null}
              </View>
              <LiveMap
                pickup={t.pickup}
                dropoff={t.dropoff}
                rider={t.location ? { lat: t.location.lat, lng: t.location.lng, heading: t.location.heading } : null}
                path={t.path}
              />
              <Text style={s.muted}>● blue pickup · ● red you{t.location ? ` · rider updated ${when(t.location.updatedAt)}` : ''}</Text>
              {t.rider ? (
                <View style={[s.row, { marginTop: 4 }]}>
                  <View style={{ flex: 1 }}>
                    <Text style={s.text}>{t.rider.name}</Text>
                    <Text style={s.muted}>{t.rider.vehicle} · {t.rider.plate}</Text>
                  </View>
                  {t.rider.phone && isLive(d.status) ? <Button title="Call" variant="outline" onPress={() => openCall(t.rider!.phone)} /> : null}
                </View>
              ) : <Text style={s.muted}>A rider has not picked this up yet.</Text>}
            </Card>
          ) : null}

          <Card>
            <Text style={s.h2}>Shipment progress</Text>
            <Timeline steps={timelineFromHistory(t.history, d.status)} />
          </Card>
        </>
      ) : null}
    </Screen>
  );
}
