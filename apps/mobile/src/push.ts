// Push registration + handling. IMPLEMENTED, NOT DEVICE-VERIFIED: Expo push tokens only exist on a physical device with an
// EAS projectId (extra.eas.projectId in app.json) and delivery needs Google/Firebase credentials configured in EAS.
//
// The server decides what to send (comms system); the app only (1) registers its token via POST /api/devices,
// (2) shows notifications, (3) routes taps to the relevant delivery. Notification content is never trusted for
// authorization: the delivery screen re-fetches through the normal authorized API.
import { Platform } from 'react-native';
import Constants from 'expo-constants';
import * as Device from 'expo-device';
import * as Notifications from 'expo-notifications';
import type { ApiClient } from '@swiftsend/shared';
import { pushBlockedReason } from './trackingGate';

let registeredToken: string | null = null;

Notifications.setNotificationHandler({
  handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: false }),
});

export async function registerForPush(api: ApiClient): Promise<string | null> {
  try {
    // Decide BEFORE prompting the user: without a physical device and an EAS projectId a token cannot exist, so do nothing.
    const projectId = (Constants.expoConfig?.extra as any)?.eas?.projectId ?? (Constants as any).easConfig?.projectId;
    const blocked = pushBlockedReason(Device.isDevice, projectId);
    if (blocked) { console.log(`[push] skipped: ${blocked}`); return null; }
    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync('default', { name: 'Deliveries', importance: Notifications.AndroidImportance.HIGH, vibrationPattern: [0, 250, 250, 250] });
    }
    let { status } = await Notifications.getPermissionsAsync();
    if (status !== 'granted') status = (await Notifications.requestPermissionsAsync()).status;
    if (status !== 'granted') return null;
    const token = (await Notifications.getExpoPushTokenAsync({ projectId })).data;
    await api.registerDevice(token, Platform.OS === 'ios' ? 'ios' : 'android', Constants.expoConfig?.version);
    registeredToken = token;
    return token;
  } catch (e) {
    console.warn('[push] registration failed', (e as Error).message);
    return null;
  }
}

export async function unregisterPush(api: ApiClient): Promise<void> {
  if (registeredToken) { await api.unregisterDevice(registeredToken); registeredToken = null; }
}

/** Calls `open(deliveryId)` when the user taps a notification (app open, background or cold start). */
export function listenForNotificationTaps(open: (deliveryId: string) => void): () => void {
  const handle = (r: Notifications.NotificationResponse | null) => {
    const id = (r?.notification.request.content.data as { deliveryId?: unknown } | undefined)?.deliveryId;
    if (typeof id === 'string' && id) open(id);
  };
  Notifications.getLastNotificationResponseAsync().then(handle).catch(() => {});
  const sub = Notifications.addNotificationResponseReceivedListener(handle);
  return () => sub.remove();
}
