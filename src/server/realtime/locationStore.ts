// Rider GPS persistence on the primary schema (RiderLocationHistory + Rider.current*).
// The rider's latest position is always updated; history rows are sampled by the caller (`history` flag).
import { prisma } from '../db/prisma';

export async function persistLocation(
  d: { deliveryId: string; riderId: string; lat: number; lng: number; speedKmh: number; heading: number; batteryLevel?: number; accuracyMeters?: number },
  history = true,
): Promise<void> {
  const update = prisma.rider.update({
    where: { id: d.riderId },
    data: {
      currentLatitude: d.lat, currentLongitude: d.lng, currentSpeedKmh: d.speedKmh, currentHeading: d.heading,
      batteryLevel: d.batteryLevel ?? undefined, lastLocationAt: new Date(), lastSeenAt: new Date(),
    },
  });
  if (!history) { await update; return; }
  await prisma.$transaction([
    prisma.riderLocationHistory.create({
      data: {
        riderId: d.riderId, deliveryId: d.deliveryId, latitude: d.lat, longitude: d.lng,
        speedKmh: d.speedKmh, headingDeg: d.heading, batteryLevel: d.batteryLevel ?? null, accuracyMeters: d.accuracyMeters ?? null,
      },
    }),
    update,
  ]);
}

export async function fetchLocationHistory(deliveryId: string, limit = 50) {
  const rows = await prisma.riderLocationHistory.findMany({
    where: { deliveryId }, orderBy: { recordedAt: 'desc' }, take: Math.min(Math.max(limit, 1), 500),
  });
  return rows.map((r) => ({
    lat: r.latitude, lng: r.longitude, speed_kmh: r.speedKmh, heading: r.headingDeg,
    battery_level: r.batteryLevel, recorded_at: r.recordedAt.toISOString(),
  }));
}
