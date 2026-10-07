import React, { useEffect } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { Slot, useRouter, useSegments } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { homeFor } from '@swiftsend/shared';
import '../src/location'; // defines the background GPS task at module scope (required for headless wake-ups)
import { SessionProvider, useSession } from '../src/session';
import { listenForNotificationTaps } from '../src/push';
import { colors } from '../src/ui';

/** Permission-aware routing: signed-out users see /login; signed-in users are kept inside their own workspace group. */
function Guard() {
  const { user, loading } = useSession();
  const segments = useSegments();
  const router = useRouter();

  useEffect(() => {
    if (loading) return;
    const top = String(segments[0] ?? '');
    if (!user) { if (top !== 'login') router.replace('/login'); return; }
    const home = homeFor(user);
    const allowed = home === 'customer' ? '(customer)' : home === 'rider' ? '(rider)' : 'unsupported';
    if (top === 'login' || top === '' || (top.startsWith('(') && top !== allowed)) {
      router.replace(home === 'customer' ? '/(customer)' : home === 'rider' ? '/(rider)' : '/unsupported');
    }
  }, [user, loading, segments, router]);

  // Tapping a push notification opens that delivery; the screen re-fetches it through the authorized API.
  useEffect(() => {
    if (!user) return;
    return listenForNotificationTaps((id) => router.push({ pathname: '/delivery/[id]', params: { id } }));
  }, [user?.id, router]);

  if (loading) return <View style={{ flex: 1, backgroundColor: colors.bg, justifyContent: 'center' }}><ActivityIndicator color={colors.emerald} /></View>;
  return <Slot />;
}

export default function Root() {
  return (
    <SafeAreaProvider>
      <StatusBar style="light" />
      <SessionProvider><Guard /></SessionProvider>
    </SafeAreaProvider>
  );
}
