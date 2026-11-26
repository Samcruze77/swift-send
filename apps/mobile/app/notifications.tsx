import React from 'react';
import { Pressable, Text } from 'react-native';
import { Stack, useRouter } from 'expo-router';
import { Screen, Card, Button, Notice, usePoll, s, colors, when } from '../src/ui';
import { useSession } from '../src/session';

// In-app notification feed (shared by customer and rider). Pushes are a convenience; this list is the record.
export default function Notifications() {
  const { api } = useSession();
  const router = useRouter();
  const { data, error, reload } = usePoll(() => api.notifications({ limit: 50 }), 20000);
  return (
    <Screen header onRefresh={reload}>
      <Stack.Screen options={{ headerShown: true, title: 'Notifications', headerStyle: { backgroundColor: colors.card }, headerTintColor: colors.text }} />
      {error ? <Notice text={error} /> : null}
      {data && data.unread > 0 ? <Button title={`Mark all read (${data.unread})`} variant="outline" onPress={async () => { await api.markAllNotificationsRead(); await reload(); }} /> : null}
      {data && data.data.length === 0 ? <Text style={s.muted}>Nothing yet.</Text> : null}
      {data?.data.map((n) => {
        const deliveryId = (n.metadata as { deliveryId?: string } | null)?.deliveryId;
        return (
          <Pressable key={n.id} onPress={async () => { if (!n.isRead) await api.markNotificationRead(n.id).catch(() => {}); if (deliveryId) router.push({ pathname: '/delivery/[id]', params: { id: deliveryId } }); else await reload(); }}>
            <Card style={{ opacity: n.isRead ? 0.6 : 1 }}>
              <Text style={s.h2}>{n.title}</Text>
              <Text style={s.text}>{n.message}</Text>
              <Text style={s.muted}>{when(n.createdAt)}</Text>
            </Card>
          </Pressable>
        );
      })}
    </Screen>
  );
}
