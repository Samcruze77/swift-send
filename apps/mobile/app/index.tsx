import { ActivityIndicator, View } from 'react-native';
import { colors } from '../src/ui';

// The root guard in _layout.tsx redirects as soon as the session is known.
export default function Index() {
  return <View style={{ flex: 1, backgroundColor: colors.bg, justifyContent: 'center' }}><ActivityIndicator color={colors.emerald} /></View>;
}
