import React from 'react';
import { Text } from 'react-native';
import { useRouter } from 'expo-router';
import { Screen, Card, Button, s } from '../../src/ui';
import { useSession } from '../../src/session';

export default function Profile() {
  const { user, logout } = useSession();
  const router = useRouter();
  return (
    <Screen>
      <Text style={s.h1}>Profile</Text>
      <Card>
        <Text style={s.h2}>{user?.fullName}</Text>
        <Text style={s.muted}>{user?.email}{user?.isEmailVerified ? '' : ' (not verified)'}</Text>
        <Text style={s.muted}>{user?.phoneNumber}</Text>
      </Card>
      <Button title="Notifications" variant="outline" onPress={() => router.push('/notifications')} />
      <Button title="Sign out" variant="outline" onPress={logout} />
    </Screen>
  );
}
