// Rider GPS. IMPLEMENTED, NOT DEVICE-VERIFIED: needs a real Android device (or an emulator with mock locations) to confirm
// permission prompts, the foreground-service notification and background delivery of fixes.
//
// Design: one background task (expo-task-manager + expo-location). On Android it runs as a foreground service while the
// rider is online. Every fix is POSTed to /api/rider/location, which runs the SAME shared server-side location service
// as the socket path (authorization, throttle, sampling, fan-out). The app never decides who may see a position, and a
// rider with no live job only refreshes their own position (so dispatch can find them).
import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import { api } from './api';
import { shouldStopTracking } from './trackingGate';

export const LOCATION_TASK = 'swiftsend-rider-location';

// MUST be defined at module scope and imported from the root layout so it exists when the OS wakes the app headlessly.
TaskManager.defineTask(LOCATION_TASK, async ({ data, error }: TaskManager.TaskManagerTaskBody<{ locations?: Location.LocationObject[] }>) => {
  if (error) { console.warn('[location task]', error.message); return; }
  const locs = data?.locations;
  if (!locs?.length) return;
  const l = locs[locs.length - 1]; // newest fix; older ones in the batch are stale for live tracking
  try {
    await api.sendLocation({
      lat: l.coords.latitude, lng: l.coords.longitude,
      speedKmh: l.coords.speed != null && l.coords.speed > 0 ? Math.round(l.coords.speed * 3.6) : 0,
      heading: l.coords.heading != null && l.coords.heading >= 0 ? l.coords.heading : undefined,
      accuracyMeters: l.coords.accuracy ?? undefined,
    });
  } catch (e) {
    if (shouldStopTracking(e)) { await stopRiderTracking(); return; }
    // network drop or transient server error: the next fix retries; the ApiClient refreshes tokens itself
    console.warn('[location task] send failed', (e as Error).message);
  }
});

export type TrackingPermission = 'granted' | 'foreground-only' | 'denied';

export async function ensureLocationPermission(): Promise<TrackingPermission> {
  const fg = await Location.requestForegroundPermissionsAsync();
  if (fg.status !== 'granted') return 'denied';
  const bg = await Location.requestBackgroundPermissionsAsync();
  return bg.status === 'granted' ? 'granted' : 'foreground-only';
}

export async function isTracking(): Promise<boolean> {
  return Location.hasStartedLocationUpdatesAsync(LOCATION_TASK).catch(() => false);
}

/** Starts background tracking. Returns the permission level actually obtained; 'denied' means nothing was started. */
export async function startRiderTracking(): Promise<TrackingPermission> {
  const perm = await ensureLocationPermission();
  if (perm === 'denied') return perm;
  if (!(await isTracking())) {
    await Location.startLocationUpdatesAsync(LOCATION_TASK, {
      accuracy: Location.Accuracy.High,
      timeInterval: 5000, distanceInterval: 20, // Android: at most every ~5 s and ~20 m; the server throttles further
      pausesUpdatesAutomatically: false,
      showsBackgroundLocationIndicator: true,
      foregroundService: { notificationTitle: 'SwiftSend: you are online', notificationBody: 'Sharing your location for deliveries.', notificationColor: '#10b981' },
    });
  }
  // an immediate fix so dispatch sees the rider straight away
  try {
    const l = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
    await api.sendLocation({ lat: l.coords.latitude, lng: l.coords.longitude, accuracyMeters: l.coords.accuracy ?? undefined });
  } catch { /* the task will deliver the next fix */ }
  return perm;
}

export async function stopRiderTracking(): Promise<void> {
  if (await isTracking()) await Location.stopLocationUpdatesAsync(LOCATION_TASK).catch(() => {});
}
