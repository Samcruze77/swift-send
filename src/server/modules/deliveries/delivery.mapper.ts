// Serializes a Delivery row to the shape the existing SwiftSend UI consumes (DeliveryRequestItem),
// with per-viewer redaction: only the paying owner sees the handover OTP, nobody else.
import type { Prisma } from '@prisma/client';
import { allowedNextStatuses, DeliveryStatus } from '../../domain/delivery/deliveryStateMachine';
import { deriveOtp } from './otp';
import { Actor, isOwnerOf, transitionActorFor } from './access';

export const deliveryInclude = {
  business: true,
  customer: true,
  rider: { include: { user: true } },
  milestones: { orderBy: { recordedAt: 'asc' } },
  payments: { where: { purpose: 'DELIVERY' }, orderBy: { createdAt: 'desc' }, take: 1 },
  assignments: { orderBy: { offeredAt: 'desc' }, take: 1 },
} satisfies Prisma.DeliveryInclude;

export type DeliveryWithRelations = Prisma.DeliveryGetPayload<{ include: typeof deliveryInclude }>;

// The UI predates the canonical state machine; it renders these legacy labels.
const UI_STATUS: Record<DeliveryStatus, string> = {
  DRAFT: 'PENDING_ASSIGNMENT',
  QUOTED: 'PENDING_ASSIGNMENT',
  CONFIRMED: 'PENDING_ASSIGNMENT',
  PAYMENT_PENDING: 'PENDING_ASSIGNMENT',
  PAID: 'PENDING_ASSIGNMENT',
  SEARCHING_FOR_RIDER: 'PENDING_ASSIGNMENT',
  RIDER_ASSIGNED: 'RIDER_ASSIGNED',
  RIDER_ACCEPTED: 'HEADING_TO_PICKUP',
  ARRIVED_AT_PICKUP: 'HEADING_TO_PICKUP',
  PICKED_UP: 'PACKAGE_PICKED_UP',
  IN_TRANSIT: 'IN_TRANSIT',
  ARRIVED_AT_DESTINATION: 'ARRIVED_AT_DESTINATION',
  DELIVERED: 'DELIVERED',
  CANCELLED: 'CANCELLED',
  FAILED: 'CANCELLED',
  RETURN_REQUIRED: 'IN_TRANSIT',
  RETURNED: 'CANCELLED',
  DISPUTED: 'IN_TRANSIT',
};

const UI_PAYMENT: Record<string, string> = {
  UNPAID: 'PENDING',
  PENDING: 'PENDING',
  HELD_IN_ESCROW: 'HELD_IN_ESCROW',
  RELEASED_TO_RIDER: 'RELEASED_TO_RIDER',
  REFUND_PENDING: 'REFUNDED',
  REFUNDED_TO_MERCHANT: 'REFUNDED',
  FAILED: 'FAILED',
};

// Fixed 5-step timeline the UI renders; completion is derived from real status history.
const STEPS: Array<{ ui: string; reaches: DeliveryStatus[]; label: string }> = [
  { ui: 'PENDING_ASSIGNMENT', reaches: ['PAID'], label: 'Order Placed & Escrow Secured' },
  { ui: 'RIDER_ASSIGNED', reaches: ['RIDER_ASSIGNED'], label: 'Dispatch rider assigned' },
  { ui: 'PACKAGE_PICKED_UP', reaches: ['PICKED_UP'], label: 'Package picked up' },
  { ui: 'IN_TRANSIT', reaches: ['IN_TRANSIT'], label: 'In transit to dropoff' },
  { ui: 'DELIVERED', reaches: ['DELIVERED'], label: 'Delivery complete & OTP verified' },
];

const wat = (d: Date) => d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Lagos' }) + ' WAT';
const num = (d: Prisma.Decimal | null | undefined) => (d ? d.toNumber() : 0);

function milestones(d: DeliveryWithRelations) {
  const seen = new Map<DeliveryStatus, Date>();
  for (const m of d.milestones) if (!seen.has(m.status as DeliveryStatus)) seen.set(m.status as DeliveryStatus, m.recordedAt);
  const reached = STEPS.map((s) => s.reaches.some((r) => seen.has(r)));
  const lastDone = reached.lastIndexOf(true);
  return STEPS.map((s, i) => {
    const at = s.reaches.map((r) => seen.get(r)).find(Boolean);
    const riderName = d.rider?.user.fullName;
    return {
      status: s.ui,
      label: s.ui === 'RIDER_ASSIGNED' && riderName ? `Assigned to ${riderName} (${d.rider!.plateNumber})` : s.label,
      timestamp: at ? wat(at) : 'Pending',
      completed: reached[i],
      current: i === lastDone,
    };
  });
}

export function serializeDelivery(d: DeliveryWithRelations, viewer: Actor) {
  const owner = isOwnerOf(viewer, d);
  const status = d.status as DeliveryStatus;
  const actorKind = transitionActorFor(viewer);
  const isRider = viewer.role === 'RIDER';
  const latestPayment = d.payments[0];
  const liveAssignment = d.assignments[0];
  const merchant = d.business
    ? { id: d.business.id, name: d.business.businessName, phone: d.business.contactPhone }
    : { id: d.customer?.id ?? '', name: d.customer?.fullName ?? 'Customer', phone: d.customer?.phoneNumber ?? '' };

  return {
    id: d.id,
    trackingNumber: d.trackingNumber,
    createdAt: d.createdAt.toISOString(),
    merchantId: merchant.id,
    merchantName: merchant.name,
    merchantPhone: merchant.phone,

    pickupAddress: d.pickupAddress,
    pickupZone: d.pickupZoneName ?? '',
    pickupLandmark: d.pickupLandmark ?? '',
    pickupLat: d.pickupLatitude,
    pickupLng: d.pickupLongitude,
    pickupSenderName: d.pickupSenderName,
    pickupSenderPhone: d.pickupSenderPhone,

    dropoffAddress: d.dropoffAddress,
    dropoffZone: d.dropoffZoneName ?? '',
    dropoffLandmark: d.dropoffLandmark ?? '',
    dropoffLat: d.dropoffLatitude,
    dropoffLng: d.dropoffLongitude,
    dropoffReceiverName: d.dropoffReceiverName,
    dropoffReceiverPhone: d.dropoffReceiverPhone,

    category: d.category,
    description: d.description,
    weightKg: d.weightKg,
    isFragile: d.isFragile,
    isExpress: d.isExpress,

    // Riders see their payout, not what the customer paid.
    pricing: isRider ? {
      distanceKm: d.distanceKm, estimatedMinutes: d.estimatedMinutes, baseFareNgn: 0, distanceFareNgn: 0, weightSurchargeNgn: 0,
      bridgeTollSurchargeNgn: 0, expressSurchargeNgn: 0, surgeMultiplier: 1, totalFareNgn: 0, riderPayoutNgn: num(d.riderPayoutNgn), platformFeeNgn: 0, crossesBridge: d.crossesBridge,
    } : {
      distanceKm: d.distanceKm,
      estimatedMinutes: d.estimatedMinutes,
      baseFareNgn: num(d.baseFareNgn),
      distanceFareNgn: num(d.distanceFareNgn),
      weightSurchargeNgn: num(d.weightSurchargeNgn),
      bridgeTollSurchargeNgn: num(d.bridgeTollNgn),
      expressSurchargeNgn: num(d.expressSurchargeNgn),
      surgeMultiplier: d.surgeMultiplier,
      totalFareNgn: num(d.totalFareNgn),
      riderPayoutNgn: num(d.riderPayoutNgn),
      platformFeeNgn: num(d.platformFeeNgn),
      crossesBridge: d.crossesBridge,
    },

    riderId: d.rider?.id,
    riderName: d.rider?.user.fullName,
    riderPhone: d.rider?.user.phoneNumber,
    riderPlate: d.rider?.plateNumber,
    riderRating: d.rider?.rating,
    riderAvatar: d.rider?.user.avatarUrl ?? undefined,
    riderCurrentLocation:
      d.rider && d.rider.currentLatitude != null && d.rider.currentLongitude != null
        ? {
            lat: d.rider.currentLatitude,
            lng: d.rider.currentLongitude,
            speedKmh: d.rider.currentSpeedKmh ?? 0,
            batteryLevel: d.rider.batteryLevel ?? 100,
            heading: d.rider.currentHeading ?? 0,
          }
        : undefined,

    // Only the paying owner can read the handover code. Riders must obtain it from the recipient.
    deliveryOtp: owner && !['DELIVERED', 'CANCELLED', 'FAILED', 'RETURNED'].includes(status) ? deriveOtp(d.id, d.otpVersion) : '',

    status: UI_STATUS[status],
    canonicalStatus: status,
    allowedNextStatuses: actorKind ? allowedNextStatuses(status, actorKind) : [],
    paymentStatus: UI_PAYMENT[d.paymentStatus] ?? 'PENDING',
    paymentState: d.paymentStatus, // exact value (the UI mapping above collapses some states)
    paymentGateway: d.paymentGateway,
    paymentReference: d.paymentReference ?? '',
    source: d.source,
    externalReference: d.externalReference,
    failureReason: d.failureReason,
    payment: isRider || !latestPayment ? null : {
      reference: latestPayment.reference, status: latestPayment.status,
      authorizationUrl: latestPayment.status === 'INITIALIZED' || latestPayment.status === 'PENDING' ? latestPayment.authorizationUrl : null,
    },
    assignment: liveAssignment && ['OFFERED', 'ACCEPTED'].includes(liveAssignment.status) && (isRider || !owner)
      ? { id: liveAssignment.id, status: liveAssignment.status, expiresAt: liveAssignment.expiresAt.toISOString(), attempt: liveAssignment.attempt }
      : null,

    milestones: milestones(d),
  };
}
