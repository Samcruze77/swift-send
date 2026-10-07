// Public (merchant API) representation of a delivery: stable, snake_case, independent of the web/mobile UI shapes.
// Internal fields (ids of riders/users, escrow bookkeeping, OTP derivation, audit data) never appear here.
import { Prisma } from '@prisma/client';
import { publicAppUrl } from '../../config/env';
import type { DeliveryStatus } from '../../domain/delivery/deliveryStateMachine';
import { deriveOtp } from '../deliveries/otp';
import type { DeliveryWithRelations } from '../deliveries/delivery.mapper';

const num = (d: Prisma.Decimal | null | undefined) => (d ? d.toNumber() : 0);
const LIVE = ['RIDER_ASSIGNED', 'RIDER_ACCEPTED', 'ARRIVED_AT_PICKUP', 'PICKED_UP', 'IN_TRANSIT', 'ARRIVED_AT_DESTINATION'];
const TERMINAL = ['DELIVERED', 'CANCELLED', 'FAILED', 'RETURNED'];

export const publicStatus = (s: DeliveryStatus | string) => s.toLowerCase();

export function publicDelivery(d: DeliveryWithRelations, opts: { includeHandoverCode?: boolean } = {}) {
  const payment = d.payments[0];
  return {
    id: d.id,
    object: 'delivery',
    status: publicStatus(d.status),
    tracking_number: d.trackingNumber,
    tracking_url: `${publicAppUrl()}/track/${d.publicTrackingCode}`,
    external_reference: d.externalReference,
    metadata: d.metadata ?? {},
    source: d.source.toLowerCase(),
    created_at: d.createdAt.toISOString(),
    pickup: {
      address: d.pickupAddress, lat: d.pickupLatitude, lng: d.pickupLongitude, zone: d.pickupZoneName, landmark: d.pickupLandmark,
      contact_name: d.pickupSenderName, contact_phone: d.pickupSenderPhone,
    },
    dropoff: {
      address: d.dropoffAddress, lat: d.dropoffLatitude, lng: d.dropoffLongitude, zone: d.dropoffZoneName, landmark: d.dropoffLandmark,
      contact_name: d.dropoffReceiverName, contact_phone: d.dropoffReceiverPhone,
    },
    package: { description: d.description, weight_kg: d.weightKg, category: d.category.toLowerCase(), fragile: d.isFragile },
    express: d.isExpress,
    pricing: {
      currency: 'NGN', total: num(d.totalFareNgn), base_fare: num(d.baseFareNgn), distance_fare: num(d.distanceFareNgn),
      weight_surcharge: num(d.weightSurchargeNgn), bridge_toll: num(d.bridgeTollNgn), express_surcharge: num(d.expressSurchargeNgn),
      surge_multiplier: d.surgeMultiplier, distance_km: d.distanceKm, estimated_minutes: d.estimatedMinutes,
    },
    payment: {
      method: d.paymentGateway === 'WALLET_NGN' ? 'wallet' : d.paymentGateway.toLowerCase(),
      status: d.paymentStatus.toLowerCase(), reference: payment?.reference ?? d.paymentReference ?? null,
    },
    // Rider contact is shared only while a rider is working the job.
    rider: d.rider && LIVE.includes(d.status) ? { name: d.rider.user.fullName, phone: d.rider.user.phoneNumber, vehicle: d.rider.vehicleMakeModel, plate: d.rider.plateNumber } : null,
    // The OTP the recipient must give the rider. Returned to the paying business only, never in webhooks or lists.
    ...(opts.includeHandoverCode && !TERMINAL.includes(d.status) ? { handover_code: deriveOtp(d.id, d.otpVersion) } : {}),
    failure_reason: d.failureReason,
    cancellation_reason: d.cancellationReason,
    timestamps: {
      assigned_at: d.assignedAt?.toISOString() ?? null, picked_up_at: d.pickedUpAt?.toISOString() ?? null,
      in_transit_at: d.inTransitAt?.toISOString() ?? null, arrived_at: d.arrivedAtDropoffAt?.toISOString() ?? null,
      delivered_at: d.deliveredAt?.toISOString() ?? null, cancelled_at: d.cancelledAt?.toISOString() ?? null,
    },
  };
}

export function publicTracking(t: Awaited<ReturnType<typeof import('../deliveries/delivery.service').getTracking>>) {
  return {
    object: 'tracking',
    delivery_id: t.deliveryId,
    tracking_number: t.trackingNumber,
    status: publicStatus(t.status),
    live: t.live,
    eta_minutes: t.etaMinutes,
    rider: t.rider ? { name: t.rider.name, phone: t.rider.phone, vehicle: t.rider.vehicle, plate: t.rider.plate } : null,
    location: t.location ? { lat: t.location.lat, lng: t.location.lng, heading: t.location.heading, speed_kmh: t.location.speedKmh, updated_at: t.location.updatedAt } : null,
    pickup: { lat: t.pickup.lat, lng: t.pickup.lng },
    dropoff: { lat: t.dropoff.lat, lng: t.dropoff.lng },
    history: t.history.map((h) => ({ status: publicStatus(h.status), label: h.label, at: h.at })),
  };
}
