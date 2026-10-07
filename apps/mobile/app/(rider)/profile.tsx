import React from 'react';
import { Text } from 'react-native';
import { useRouter } from 'expo-router';
import { Screen, Card, Button, usePoll, s } from '../../src/ui';
import { useSession } from '../../src/session';

export default function RiderProfile() {
  const { api, user, logout } = useSession();
  const router = useRouter();
  const { data } = usePoll(() => api.riderMe(), 0);
  return (
    <Screen>
      <Text style={s.h1}>Profile</Text>
      <Card>
        <Text style={s.h2}>{user?.fullName}</Text>
        <Text style={s.muted}>{user?.email} · {user?.phoneNumber}</Text>
        {data ? (
          <>
            <Text style={s.muted}>Rider {data.riderCode} · {data.vehicle} · {data.plateNumber}</Text>
            <Text style={s.muted}>Rating {data.rating.toFixed(1)} · {data.completedTrips}/{data.totalTrips} trips · acceptance {Math.round(data.acceptanceRate)}%</Text>
            <Text style={s.muted}>Verification: {data.verificationStatus}</Text>
          </>
        ) : null}
      </Card>
      <Button title="Notifications" variant="outline" onPress={() => router.push('/notifications')} />
      <Button title="Sign out" variant="outline" onPress={logout} />
    </Screen>
  );
}
