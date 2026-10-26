import { Tabs } from 'expo-router';
import { colors } from '../../src/ui';

export default function RiderTabs() {
  return (
    <Tabs screenOptions={{ headerShown: false, tabBarIcon: () => null, // no icon set yet: avoids React Navigation's placeholder box
      tabBarStyle: { backgroundColor: colors.card, borderTopColor: colors.border }, tabBarActiveTintColor: colors.emerald, tabBarInactiveTintColor: colors.faint }}>
      <Tabs.Screen name="index" options={{ title: 'Work' }} />
      <Tabs.Screen name="history" options={{ title: 'History' }} />
      <Tabs.Screen name="profile" options={{ title: 'Profile' }} />
    </Tabs>
  );
}
