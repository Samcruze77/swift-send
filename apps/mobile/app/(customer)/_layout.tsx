import { Tabs } from 'expo-router';
import { colors } from '../../src/ui';

export default function CustomerTabs() {
  return (
    <Tabs screenOptions={{ headerShown: false, tabBarIcon: () => null, // no icon set yet: avoids React Navigation's placeholder box
      tabBarStyle: { backgroundColor: colors.card, borderTopColor: colors.border }, tabBarActiveTintColor: colors.emerald, tabBarInactiveTintColor: colors.faint }}>
      <Tabs.Screen name="index" options={{ title: 'Home' }} />
      <Tabs.Screen name="new" options={{ title: 'Book' }} />
      <Tabs.Screen name="deliveries" options={{ title: 'Deliveries' }} />
      <Tabs.Screen name="addresses" options={{ title: 'Addresses' }} />
      <Tabs.Screen name="profile" options={{ title: 'Profile' }} />
    </Tabs>
  );
}
