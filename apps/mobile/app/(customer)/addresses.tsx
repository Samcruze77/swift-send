import React, { useState } from 'react';
import { Text, View } from 'react-native';
import { ScrollView } from 'react-native';
import * as Location from 'expo-location';
import type { ZoneDto } from '@swiftsend/shared';
import { Screen, Card, Button, Field, Chip, Notice, usePoll, s } from '../../src/ui';
import { useSession } from '../../src/session';

export default function Addresses() {
  const { api } = useSession();
  const { data, error, reload } = usePoll(async () => ({ list: await api.addresses(), zones: await api.zones() }), 0);
  const [adding, setAdding] = useState(false);
  const [f, setF] = useState({ label: '', street: '', name: '', phone: '', zone: null as ZoneDto | null, lat: null as number | null, lng: null as number | null });
  const [msg, setMsg] = useState<string | null>(null);

  const save = async () => {
    setMsg(null);
    try {
      await api.createAddress({ label: f.label, streetAddress: f.street, zoneName: f.zone?.name, latitude: f.lat ?? f.zone!.lat, longitude: f.lng ?? f.zone!.lng, contactPersonName: f.name, contactPersonPhone: f.phone });
      setAdding(false); setF({ label: '', street: '', name: '', phone: '', zone: null, lat: null, lng: null }); await reload();
    } catch (e) { setMsg(e instanceof Error ? e.message : 'Could not save'); }
  };
  const locate = async () => {
    const p = await Location.requestForegroundPermissionsAsync();
    if (p.status !== 'granted') return;
    const l = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
    setF((x) => ({ ...x, lat: l.coords.latitude, lng: l.coords.longitude }));
  };

  return (
    <Screen onRefresh={reload}>
      <Text style={s.h1}>Saved addresses</Text>
      {error ? <Notice text={error} /> : null}
      {msg ? <Notice text={msg} /> : null}
      {data?.list.length === 0 && !adding ? <Text style={s.muted}>No saved addresses yet.</Text> : null}
      {data?.list.map((a) => (
        <Card key={a.id}>
          <Text style={s.h2}>{a.label}{a.isDefaultPickup ? ' · default pickup' : ''}</Text>
          <Text style={s.text}>{a.streetAddress}</Text>
          <Text style={s.muted}>{a.zoneName} · {a.contactPersonName} {a.contactPersonPhone}</Text>
          <View style={s.row}>
            <View style={{ flex: 1 }}><Button title={a.isDefaultPickup ? 'Default pickup' : 'Make default pickup'} variant="outline" disabled={a.isDefaultPickup} onPress={async () => { await api.updateAddress(a.id, { isDefaultPickup: true }); await reload(); }} /></View>
            <View style={{ flex: 1 }}><Button title="Delete" variant="danger" onPress={async () => { await api.deleteAddress(a.id); await reload(); }} /></View>
          </View>
        </Card>
      ))}
      {adding ? (
        <Card>
          <Field label="Label" value={f.label} onChangeText={(v) => setF({ ...f, label: v })} placeholder="Home, Office…" />
          <Field label="Street address" value={f.street} onChangeText={(v) => setF({ ...f, street: v })} />
          <Text style={s.muted}>Area</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
            {data?.zones.map((z) => <Chip key={z.id} title={z.name} active={f.zone?.id === z.id} onPress={() => setF({ ...f, zone: z, lat: null, lng: null })} />)}
          </ScrollView>
          <Button title={f.lat != null ? 'Exact location set' : 'Use my current location (optional)'} variant="outline" onPress={locate} />
          <Field label="Contact name" value={f.name} onChangeText={(v) => setF({ ...f, name: v })} />
          <Field label="Contact phone" value={f.phone} onChangeText={(v) => setF({ ...f, phone: v })} keyboardType="phone-pad" />
          <Button title="Save address" disabled={!f.label || !f.street || !f.name || !f.phone || (!f.zone && f.lat == null)} onPress={save} />
          <Button title="Cancel" variant="outline" onPress={() => setAdding(false)} />
        </Card>
      ) : <Button title="Add address" onPress={() => setAdding(true)} />}
    </Screen>
  );
}
