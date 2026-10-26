import Constants from 'expo-constants';
import { Platform } from 'react-native';

// Expo inlines EXPO_PUBLIC_* at bundle time.
declare const process: { env: Record<string, string | undefined> };

/**
 * API base URL. Set EXPO_PUBLIC_API_URL (e.g. https://api.swiftsend.ng) for real builds.
 * Development defaults: Android emulators reach the host machine at 10.0.2.2; iOS simulator / web use localhost.
 */
// Only a non-empty STRING counts. A native build serialises `"apiUrl": null` in app.json as an empty object ({}) in the embedded config
// (found on an Android emulator: the app then called "[object Object]/api/auth/login"), so anything that is not a string is ignored.
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

export const API_URL: string =
  str(process.env.EXPO_PUBLIC_API_URL) ||
  str((Constants.expoConfig?.extra as { apiUrl?: unknown } | undefined)?.apiUrl) ||
  (Platform.OS === 'android' ? 'http://10.0.2.2:3000' : 'http://localhost:3000');

export const POLL_MS = 8000;
