import React, { useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, Switch, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import * as Location from 'expo-location';
import type { QuoteDto, SavedAddressDto, ZoneDto } from '@swiftsend/shared';
import { Screen, Card, Button, Field, Chip, Notice, usePoll, s, colors, ngn } from '../../src/ui';
import { useSession } from '../../src/session';
import { checkoutAndVerify } from '../../src/pay';

interface Point { address: string; zone: string; lat: number | null; lng: number | null; name: string; phone: string }
const empty = (): Point => ({ address: '', zone: '', lat: null, lng: null, name: '', phone: '' });

function PointEditor({ title, p, set, zones, saved, who }: { title: string; p: Point; set: (p: Point) => void; zones: ZoneDto[]; saved: SavedAddressDto[]; who: string }) {
  const [locBusy, setLocBusy] = useState(false);
  const useMyLocation = async () => {
    setLocBusy(true);
    try {
      const perm = await Location.requestForegroundPermissionsAsync();
      if (perm.status !== 'granted') return;
      const l = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
      set({ ...p, lat: l.coords.latitude, lng: l.coords.longitude });
    } finally { setLocBusy(false); }
  };
  return (
    <Card>
      <Text style={s.h2}>{title}</Text>
      {saved.length > 0 ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
          {saved.map((a) => <Chip key={a.id} title={a.label} onPress={() => set({ address: a.streetAddress, zone: a.zoneName, lat: a.latitude, lng: a.longitude, name: a.contactPersonName, phone: a.contactPersonPhone })} />)}
        </ScrollView>
      ) : null}
      <Text style={s.muted}>Area</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
        {zones.map((z) => <Chip key={z.id} title={z.name} active={p.zone === z.name} onPress={() => set({ ...p, zone: z.name, lat: z.lat, lng: z.lng })} />)}
      </ScrollView>
      <Field label="Street address" value={p.address} onChangeText={(v) => set({ ...p, address: v })} placeholder="12 Admiralty Way" />
      <Button title={locBusy ? 'Locating…' : p.lat != null ? `Location set (${p.lat.toFixed(4)}, ${p.lng?.toFixed(4)}). Use my location` : 'Use my current location'} variant="outline" busy={locBusy} onPress={useMyLocation} />
      <Field label={`${who} name`} value={p.name} onChangeText={(v) => set({ ...p, name: v })} />
      <Field label={`${who} phone`} value={p.phone} onChangeText={(v) => set({ ...p, phone: v })} keyboardType="phone-pad" />
    </Card>
  );
}

type Mode = 'send' | 'receive';

/**
 * Send a package (I am the sender, someone else receives) or receive one (book a pickup FROM someone TO me: the
 * sender's contact goes on the pickup, my own name and number on the drop-off, and I pay).
 */
export default function NewDelivery() {
  const { api, user } = useSession();
  const router = useRouter();
  const params = useLocalSearchParams<{ mode?: string }>();
  const [mode, setMode] = useState<Mode>(params.mode === 'receive' ? 'receive' : 'send');
  useEffect(() => { if (params.mode === 'receive' || params.mode === 'send') setMode(params.mode); }, [params.mode]);
  const receiving = mode === 'receive';
  const [pickup, setPickup] = useState<Point>(empty());
  const [drop, setDrop] = useState<Point>(empty());
  const [description, setDescription] = useState('');
  const [weight, setWeight] = useState('1');
  const [express, setExpress] = useState(false);
  const [saveDrop, setSaveDrop] = useState(false);
  const [quote, setQuote] = useState<QuoteDto | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ text: string; tone: 'error' | 'ok' } | null>(null);

  const { data } = usePoll(async () => ({ zones: await api.zones(), saved: await api.addresses(), wallet: await api.wallet() }), 0);
  const zones = data?.zones ?? []; const saved = data?.saved ?? [];

  // Receiving: the drop-off contact is me (prefilled, still editable, e.g. for a colleague at my office).
  useEffect(() => {
    if (receiving && user) setDrop((d) => (d.name || d.phone ? d : { ...d, name: user.fullName, phone: user.phoneNumber ?? '' }));
  }, [receiving, user?.id]);

  const ready = useMemo(() => (!receiving || (pickup.name.trim() && pickup.phone.trim())) && pickup.lat != null && drop.lat != null && pickup.address.trim().length >= 3 && drop.address.trim().length >= 3 && drop.name.trim() && drop.phone.trim() && description.trim() && Number(weight) > 0, [pickup, drop, description, weight, receiving]);
  const body = () => ({
    pickupAddress: pickup.address, pickupZone: pickup.zone || undefined, pickupLat: pickup.lat!, pickupLng: pickup.lng!, pickupSenderName: pickup.name || undefined, pickupSenderPhone: pickup.phone || undefined,
    dropoffAddress: drop.address, dropoffZone: drop.zone || undefined, dropoffLat: drop.lat!, dropoffLng: drop.lng!, dropoffReceiverName: drop.name, dropoffReceiverPhone: drop.phone,
    description, weightKg: Number(weight), isExpress: express,
  });
  const invalidate = () => setQuote(null);

  const getQuote = async () => {
    setBusy('quote'); setMsg(null);
    try {
      // the PRICE always comes from the server; the app only displays it
      setQuote(await api.quote({ pickupLat: pickup.lat, pickupLng: pickup.lng, pickupZone: pickup.zone || undefined, dropoffLat: drop.lat, dropoffLng: drop.lng, dropoffZone: drop.zone || undefined, weightKg: Number(weight), isExpress: express }));
    } catch (e) { setMsg({ text: e instanceof Error ? e.message : 'Could not get a quote', tone: 'error' }); }
    finally { setBusy(null); }
  };

  const confirm = async () => {
    if (!quote) return;
    setBusy('create'); setMsg(null);
    try {
      const wallet = data?.wallet;
      const useWallet = !!wallet && wallet.balanceNgn >= quote.pricing.totalFareNgn;
      const r = await api.createDelivery({ ...body(), quoteId: quote.quoteId, paymentMethod: useWallet ? 'WALLET' : 'PAYSTACK' });
      if (saveDrop) await api.createAddress({ label: drop.name || 'Saved drop-off', streetAddress: drop.address, zoneName: drop.zone || undefined, latitude: drop.lat!, longitude: drop.lng!, contactPersonName: drop.name, contactPersonPhone: drop.phone, addressType: 'CUSTOMER_DROPOFF' }).catch(() => {});
      if (!useWallet && r.payment?.authorizationUrl) {
        const out = await checkoutAndVerify(api, r.payment.authorizationUrl, r.payment.reference);
        setMsg({ text: out.settled ? 'Payment confirmed by the server. Finding a rider…' : `Payment not confirmed yet (${out.status}). You can retry from the delivery screen.`, tone: out.settled ? 'ok' : 'error' });
      } else if (r.paymentError) setMsg({ text: r.paymentError, tone: 'error' });
      // Clear the form, then PUSH the delivery: `replace` removed the screen behind it, so Android Back closed the app.
      setPickup(empty()); setDescription(''); setWeight('1'); setExpress(false); setSaveDrop(false); setQuote(null);
      setDrop(receiving && user ? { ...empty(), name: user.fullName, phone: user.phoneNumber ?? '' } : empty());
      router.push({ pathname: '/delivery/[id]', params: { id: r.data.id } });
    } catch (e) { setMsg({ text: e instanceof Error ? e.message : 'Could not create the delivery', tone: 'error' }); }
    finally { setBusy(null); }
  };

  return (
    <Screen>
      <Text style={s.h1}>{receiving ? 'Receive a package' : 'Send a package'}</Text>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <Chip title="Send" active={!receiving} onPress={() => { setMode('send'); invalidate(); }} />
        <Chip title="Receive" active={receiving} onPress={() => { setMode('receive'); invalidate(); }} />
      </View>
      <Text style={s.muted}>{receiving
        ? 'We pick the package up from the sender and bring it to you. You pay; the sender just hands it over.'
        : 'We pick the package up from you and deliver it to the receiver.'}</Text>
      {msg ? <Notice text={msg.text} tone={msg.tone} /> : null}
      <PointEditor title={receiving ? 'Pick up from (the sender)' : 'Pickup (you)'} who="Sender" p={pickup} set={(p) => { setPickup(p); invalidate(); }} zones={zones} saved={saved} />
      <PointEditor title={receiving ? 'Deliver to (you)' : 'Drop-off'} who={receiving ? 'Your' : 'Receiver'} p={drop} set={(p) => { setDrop(p); invalidate(); }} zones={zones} saved={saved} />
      <Card>
        <Field label={receiving ? "What is being sent to you?" : 'What are you sending?'} value={description} onChangeText={setDescription} placeholder="Documents, parcel…" />
        <Field label="Weight (kg)" value={weight} onChangeText={(v) => { setWeight(v); invalidate(); }} keyboardType="numeric" />
        <View style={s.row}><Text style={s.text}>Express</Text><Switch value={express} onValueChange={(v) => { setExpress(v); invalidate(); }} trackColor={{ true: colors.emerald }} /></View>
        <View style={s.row}><Text style={s.text}>{receiving ? 'Save this address as mine' : 'Save drop-off for next time'}</Text><Switch value={saveDrop} onValueChange={setSaveDrop} trackColor={{ true: colors.emerald }} /></View>
      </Card>
      {quote ? (
        <Card style={{ borderColor: colors.emerald }}>
          <Text style={s.muted}>Price (valid until {new Date(quote.expiresAt).toLocaleTimeString()})</Text>
          <Text style={s.h1}>{ngn(quote.pricing.totalFareNgn)}</Text>
          <Text style={s.muted}>{quote.pricing.distanceKm.toFixed(1)} km · about {quote.pricing.estimatedMinutes} min · {quote.pickupZone} to {quote.dropoffZone}</Text>
          <Text style={s.muted}>Pay with: {data?.wallet && data.wallet.balanceNgn >= quote.pricing.totalFareNgn ? `wallet (balance ${ngn(data.wallet.balanceNgn)})` : 'card (Paystack checkout)'}</Text>
          <Button title="Confirm and pay" busy={busy === 'create'} onPress={confirm} />
        </Card>
      ) : <Button title="Get price" busy={busy === 'quote'} disabled={!ready} onPress={getQuote} />}
    </Screen>
  );
}
