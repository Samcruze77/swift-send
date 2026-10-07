// Turn-by-turn navigation is delegated to the phone's maps app (no maps SDK key needed): Google Maps navigation intent
// on Android, with a universal https fallback.
import { Linking, Platform } from 'react-native';

export async function openNavigation(lat: number, lng: number, label?: string): Promise<void> {
  const web = `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}&travelmode=driving`;
  const native = Platform.OS === 'android' ? `google.navigation:q=${lat},${lng}&mode=d` : `http://maps.apple.com/?daddr=${lat},${lng}&dirflg=d${label ? `&q=${encodeURIComponent(label)}` : ''}`;
  try { if (await Linking.canOpenURL(native)) return await Linking.openURL(native); } catch { /* fall through */ }
  await Linking.openURL(web);
}

export const openCall = (phone: string) => Linking.openURL(`tel:${phone.replace(/[^+\d]/g, '')}`);
