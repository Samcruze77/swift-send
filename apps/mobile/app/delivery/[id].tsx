import React, { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { Stack, useLocalSearchParams } from 'expo-router';
import { isLive } from '@swiftsend/shared';
import { Screen, Card, Button, Field, StatusPill, Notice, usePoll, s, colors, ngn, when } from '../../src/ui';
import { useSession } from '../../src/session';
import { checkoutAndVerify } from '../../src/pay';
import { openCall, openNavigation } from '../../src/nav';

function Stars({ value, onChange }: { value: number; onChange: (n: number) => void }) {
  return (
    <View style={{ flexDirection: 'row', gap: 8 }}>
      {[1, 2, 3, 4, 5].map((n) => <Pressable key={n} onPress={() => onChange(n)}><Text style={{ fontSize: 30, color: n <= value ? colors.amber : colors.border }}>★</Text></Pressable>)}
    </View>
  );
}

export default function DeliveryDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { api, user } = useSession();
  const [msg, setMsg] = useState<{ text: string; tone: 'error' | 'ok' } | null>(null);
  const [stars, setStars] = useState(5);
  const [comment, setComment] = useState('');
  const [receiptOpen, setReceiptOpen] = useState(false);
  const isOwner = user?.role === 'CUSTOMER';

  // Everything shown comes from the server and is re-fetched every few seconds; the app holds no delivery logic.
  const { data, error, reload } = usePoll(async () => {
    const d = await api.getDelivery(String(id));
    const [tracking, rating, receipt] = await Promise.all([
      isOwner && isLive(d.canonicalStatus) ? api.tracking(d.id).catch(() => null) : null,
      isOwner && d.canonicalStatus === 'DELIVERED' ? api.getRating(d.id).catch(() => null) : null,
      isOwner && receiptOpen ? api.receipt(d.id).catch(() => null) : null,
    ]);
    return { d, tracking, rating, receipt };
  }, 5000, [id, receiptOpen]);

  const act = async (fn: () => Promise<unknown>, ok?: string) => {
    setMsg(null);
    try { await fn(); if (ok) setMsg({ text: ok, tone: 'ok' }); await reload(); }
    catch (e) { setMsg({ text: e instanceof Error ? e.message : 'Action failed', tone: 'error' }); }
  };

  const d = data?.d;
  return (
    <Screen onRefresh={reload}>
      <Stack.Screen options={{ headerShown: true, title: d?.trackingNumber ?? 'Delivery', headerStyle: { backgroundColor: colors.card }, headerTintColor: colors.text }} />
      {error ? <Notice text={error} /> : null}
      {msg ? <Notice text={msg.text} tone={msg.tone} /> : null}
      {d ? (
        <>
          <Card>
            <StatusPill status={d.canonicalStatus} />
            {d.failureReason ? <Text style={s.muted}>Reason: {d.failureReason}</Text> : null}
            <Text style={s.muted}>Payment: {d.paymentStatus}</Text>
            {isOwner && d.deliveryOtp ? <Text style={s.text}>Delivery code (give to the rider on arrival): <Text style={s.mono}>{d.deliveryOtp}</Text></Text> : null}
          </Card>

          {isOwner && d.canonicalStatus === 'PAYMENT_PENDING' && d.payment?.authorizationUrl ? (
            <Button title="Complete payment" onPress={() => act(async () => {
              const out = await checkoutAndVerify(api, d.payment!.authorizationUrl!, d.payment!.reference);
              setMsg({ text: out.settled ? 'Payment confirmed by the server.' : `Payment not confirmed (${out.status}).`, tone: out.settled ? 'ok' : 'error' });
            })} />
          ) : null}

          {data?.tracking ? (
            <Card style={{ borderColor: colors.emerald }}>
              <Text style={s.h2}>Live tracking</Text>
              <Text style={s.text}>{data.tracking.rider ? `${data.tracking.rider.name} · ${data.tracking.rider.vehicle} ${data.tracking.rider.plate}` : 'Waiting for a rider'}</Text>
              <Text style={s.muted}>ETA about {data.tracking.etaMinutes} min</Text>
              {data.tracking.location ? (
                <>
                  <Text style={s.muted}>Rider at {data.tracking.location.lat.toFixed(4)}, {data.tracking.location.lng.toFixed(4)} · updated {when(data.tracking.location.updatedAt)}</Text>
                  <Button title="View rider on map" variant="outline" onPress={() => openNavigation(data.tracking!.location!.lat, data.tracking!.location!.lng)} />
                </>
              ) : <Text style={s.muted}>Rider location not available yet.</Text>}
              {data.tracking.rider?.phone ? <Button title="Call rider" variant="outline" onPress={() => openCall(data.tracking!.rider!.phone)} /> : null}
            </Card>
          ) : null}

          <Card>
            <Text style={s.h2}>Pickup</Text><Text style={s.text}>{d.pickupAddress}</Text>
            <Text style={s.h2}>Drop-off</Text><Text style={s.text}>{d.dropoffAddress}</Text>
            <Text style={s.muted}>{d.dropoffReceiverName} · {d.dropoffReceiverPhone}</Text>
            {isOwner ? <Text style={s.muted}>Total {ngn(d.pricing.totalFareNgn)}</Text> : null}
          </Card>

          <Card>
            <Text style={s.h2}>History</Text>
            {d.milestones.map((m, i) => <Text key={i} style={s.muted}>{when(m.timestamp)} · {m.label ?? m.status}</Text>)}
          </Card>

          {isOwner && d.allowedNextStatuses.includes('CANCELLED') ? <Button title="Cancel delivery" variant="danger" onPress={() => act(() => api.cancelDelivery(d.id, 'Cancelled from mobile'), 'Cancelled')} /> : null}

          {isOwner && d.canonicalStatus === 'DELIVERED' ? (
            <>
              <Button title={receiptOpen ? 'Hide receipt' : 'View receipt'} variant="outline" onPress={() => setReceiptOpen(!receiptOpen)} />
              {data?.receipt ? (
                <Card>
                  <Text style={s.h2}>Receipt {data.receipt.receiptNumber}</Text>
                  <Text style={s.muted}>{data.receipt.route.pickup} to {data.receipt.route.dropoff} ({data.receipt.route.distanceKm.toFixed(1)} km)</Text>
                  <Text style={s.text}>Base {ngn(data.receipt.charges.baseFareNgn)} · distance {ngn(data.receipt.charges.distanceFareNgn)} · weight {ngn(data.receipt.charges.weightSurchargeNgn)}</Text>
                  <Text style={s.h2}>Total {ngn(data.receipt.charges.totalNgn)}</Text>
                  <Text style={s.muted}>Paid via {data.receipt.payment.method} ({data.receipt.payment.status}){data.receipt.payment.reference ? ` · ${data.receipt.payment.reference}` : ''}</Text>
                </Card>
              ) : null}
              {data?.rating ? <Card><Text style={s.h2}>You rated this delivery {data.rating.rating}/5</Text>{data.rating.comment ? <Text style={s.muted}>{data.rating.comment}</Text> : null}</Card> : (
                <Card>
                  <Text style={s.h2}>Rate your rider</Text>
                  <Stars value={stars} onChange={setStars} />
                  <Field label="Comment (optional)" value={comment} onChangeText={setComment} multiline maxLength={500} />
                  <Button title="Submit rating" onPress={() => act(() => api.rate(d.id, stars, comment || undefined), 'Thanks for rating!')} />
                </Card>
              )}
            </>
          ) : null}
        </>
      ) : null}
    </Screen>
  );
}
