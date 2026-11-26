// Track any package by its public tracking code (the link texted to receivers), no phone verification needed.
// The public endpoint deliberately exposes only areas, the rider's first name and position, and the status history.
import React, { useState } from 'react';
import { Text, View } from 'react-native';
import { Stack, useLocalSearchParams } from 'expo-router';
import { isLive } from '@swiftsend/shared';
import { Screen, Card, Button, Field, StatusPill, Notice, usePoll, s, colors } from '../src/ui';
import { useSession } from '../src/session';
import { LiveMap, Timeline, timelineFromHistory } from '../src/map';

/** The public view sends no heading; point the rider arrow along the last move we saw (north until it has moved). */
function bearing(p: Array<{ lat: number; lng: number }>): number {
  if (p.length < 2) return 0;
  const a = p[p.length - 2], b = p[p.length - 1];
  const r = Math.PI / 180;
  const y = Math.sin((b.lng - a.lng) * r) * Math.cos(b.lat * r);
  const x = Math.cos(a.lat * r) * Math.sin(b.lat * r) - Math.sin(a.lat * r) * Math.cos(b.lat * r) * Math.cos((b.lng - a.lng) * r);
  return (Math.atan2(y, x) / r + 360) % 360;
}

export default function TrackByCodeScreen() {
  const params = useLocalSearchParams<{ code?: string }>();
  const { api } = useSession();
  const [input, setInput] = useState(params.code ?? '');
  const [code, setCode] = useState(params.code ?? '');
  const [trail, setTrail] = useState<Array<{ lat: number; lng: number }>>([]);

  const { data: t, error } = usePoll(async () => {
    if (!code) return null;
    const r = await api.publicTracking(code);
    // The public view has no stored trail; build one from the positions seen while this screen is open.
    if (r.location) setTrail((p) => { const last = p[p.length - 1]; return last && last.lat === r.location!.lat && last.lng === r.location!.lng ? p : [...p.slice(-299), r.location!]; });
    return r;
  }, 5000, [code]);

  return (
    <Screen>
      <Stack.Screen options={{ headerShown: true, title: 'Track a package', headerStyle: { backgroundColor: colors.card }, headerTintColor: colors.text }} />
      <Text style={s.h1}>Track a package</Text>
      <Card>
        <Field label="Tracking code (from the SMS link)" value={input} onChangeText={setInput} placeholder="e.g. 7KQ2M9XA" />
        <Button title="Track" disabled={input.trim().length < 4} onPress={() => { setTrail([]); setCode(input.trim()); }} />
      </Card>
      {code && error ? <Notice text={/not found|404/i.test(error) ? 'No package found for that code.' : error} /> : null}
      {t ? (
        <>
          <Card>
            <Text style={s.mono}>{t.trackingNumber}</Text>
            <StatusPill status={t.status} />
            <Text style={s.muted}>{t.pickupZone ?? 'Pickup'} to {t.dropoffZone ?? 'drop-off'}</Text>
          </Card>
          {isLive(t.status) ? (
            <Card style={{ borderColor: colors.emerald }}>
              <View style={s.row}>
                <Text style={s.h2}>Live tracking</Text>
                <Text style={{ color: colors.emerald, fontSize: 12, fontWeight: '700' }}>ETA ~{t.etaMinutes} min</Text>
              </View>
              {t.location ? <LiveMap rider={{ ...t.location, heading: bearing(trail) }} path={trail} /> :<Text style={s.muted}>Waiting for the rider's location.</Text>}
              {t.rider ? <Text style={s.text}>Your rider: {t.rider.firstName}</Text> : null}
            </Card>
          ) : null}
          <Card>
            <Text style={s.h2}>Shipment progress</Text>
            <Timeline steps={timelineFromHistory(t.history, t.status)} />
          </Card>
        </>
      ) : null}
    </Screen>
  );
}
