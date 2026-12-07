// GET /api/track/:code   PUBLIC recipient tracking link (the code is the secret: 32 bits, rate limited per IP).
// Deliberately minimal: no ids, phone numbers, addresses, prices or OTP. The rider shows as a first name, and an
// approximate position (rounded to ~100 m) only once the parcel is on its way to the recipient.
import { Router, Request, Response } from 'express';
import { prisma } from '../../db/prisma';
import { asyncHandler, notFound } from '../../http/errors';
import { authRateLimiter } from '../../auth/auth.middleware';
import { calculateHaversineDistanceKm } from '../../../services/pricingEngine';
import { isLocationStale } from '../../../../packages/shared/src/status';

export const publicTrackingRouter = Router();

const SHARE_LOCATION = ['PICKED_UP', 'IN_TRANSIT', 'ARRIVED_AT_DESTINATION'];
const round3 = (n: number) => Math.round(n * 1000) / 1000;

publicTrackingRouter.get('/:code', authRateLimiter(1, 60), asyncHandler(async (req: Request, res: Response) => {
  const code = String(req.params.code || '').toUpperCase();
  if (!/^[0-9A-F]{8}$/.test(code)) throw notFound('Delivery');
  const d = await prisma.delivery.findUnique({
    where: { publicTrackingCode: code },
    include: { rider: { include: { user: { select: { fullName: true } } } }, milestones: { orderBy: { recordedAt: 'asc' } } },
  });
  if (!d || d.isDeleted) throw notFound('Delivery');
  const sharing = d.rider && SHARE_LOCATION.includes(d.status) && d.rider.currentLatitude != null && d.rider.currentLongitude != null;
  const remainingKm = sharing ? calculateHaversineDistanceKm(d.rider!.currentLatitude!, d.rider!.currentLongitude!, d.dropoffLatitude, d.dropoffLongitude) : null;
  res.json({
    success: true,
    data: {
      trackingNumber: d.trackingNumber,
      status: d.status,
      pickupZone: d.pickupZoneName, dropoffZone: d.dropoffZoneName,
      etaMinutes: remainingKm != null ? Math.max(2, Math.round((remainingKm / Math.max(15, d.rider!.currentSpeedKmh || 22)) * 60)) : d.estimatedMinutes,
      rider: d.rider && ['RIDER_ASSIGNED', 'RIDER_ACCEPTED', 'ARRIVED_AT_PICKUP', ...SHARE_LOCATION].includes(d.status) ? { firstName: d.rider.user.fullName.split(' ')[0] } : null,
      location: sharing ? { lat: round3(d.rider!.currentLatitude!), lng: round3(d.rider!.currentLongitude!) } : null,
      // only whether the position is too old for an ETA, not when it was taken
      locationStale: sharing ? isLocationStale(d.rider!.lastLocationAt) : false,
      history: d.milestones.filter((m) => !['DRAFT', 'QUOTED', 'CONFIRMED', 'PAYMENT_PENDING'].includes(m.status)).map((m) => ({ status: m.status, label: m.label, at: m.recordedAt.toISOString() })),
    },
  });
}));
