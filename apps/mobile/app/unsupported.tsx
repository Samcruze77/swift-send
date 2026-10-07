import React from 'react';
import { Text } from 'react-native';
import { Screen, Card, Button, s } from '../src/ui';
import { useSession } from '../src/session';

// Business and admin accounts use the web dashboard; the mobile app serves customers and riders.
export default function Unsupported() {
  const { user, logout } = useSession();
  return (
    <Screen>
      <Text style={s.h1}>Use the web dashboard</Text>
      <Card>
        <Text style={s.text}>{user?.fullName} ({user?.role}) manages SwiftSend from the web dashboard. This app is for customers and riders.</Text>
      </Card>
      <Button title="Sign out" variant="outline" onPress={logout} />
    </Screen>
  );
}
