// Presentation helpers shared by web and mobile: one place defines how a delivery status reads to a human.
import type { AuthUser, DeliveryStatus } from './types';

export const STATUS_LABEL: Record<DeliveryStatus, string> = {
  DRAFT: 'Draft', QUOTED: 'Quoted', CONFIRMED: 'Confirmed', PAYMENT_PENDING: 'Awaiting payment', PAID: 'Paid',
  SEARCHING_FOR_RIDER: 'Finding a rider', RIDER_ASSIGNED: 'Rider assigned', RIDER_ACCEPTED: 'Rider on the way to pickup',
  ARRIVED_AT_PICKUP: 'Rider at pickup', PICKED_UP: 'Package picked up', IN_TRANSIT: 'Out for delivery',
  ARRIVED_AT_DESTINATION: 'Rider has arrived', DELIVERED: 'Delivered', CANCELLED: 'Cancelled', FAILED: 'Delivery failed',
  RETURN_REQUIRED: 'Returning to sender', RETURNED: 'Returned', DISPUTED: 'Under review',
};

/**
 * The same statuses worded for the RIDER doing the job. STATUS_LABEL is written for the customer ("On the way to you"),
 * which read wrongly on the rider's own job card. Only the statuses whose wording differs are overridden.
 */
export const RIDER_STATUS_LABEL: Partial<Record<DeliveryStatus, string>> = {
  RIDER_ASSIGNED: 'New job offer', RIDER_ACCEPTED: 'Heading to pickup', ARRIVED_AT_PICKUP: 'At pickup',
  PICKED_UP: 'Package collected', IN_TRANSIT: 'Heading to drop-off', ARRIVED_AT_DESTINATION: 'At drop-off',
  RETURN_REQUIRED: 'Return to sender',
};

/**
 * Worded for the person the package is going TO (Incoming, Track a code, the public tracking page).
 * STATUS_LABEL stays neutral because the sender, a business and the admin portal read it too.
 */
export const RECEIVER_STATUS_LABEL: Partial<Record<DeliveryStatus, string>> = {
  IN_TRANSIT: 'On the way to you',
};

export type StatusAudience = 'customer' | 'rider' | 'receiver';

export const statusLabel = (s: DeliveryStatus, audience: StatusAudience = 'customer') =>
  (audience === 'rider' ? RIDER_STATUS_LABEL[s] : audience === 'receiver' ? RECEIVER_STATUS_LABEL[s] : undefined) ?? STATUS_LABEL[s] ?? s;

/** A delivery's payment state in words a customer understands (the API sends the enum). */
export const PAYMENT_LABEL: Record<string, string> = {
  UNPAID: 'Not paid yet',
  PENDING: 'Payment processing',
  HELD_IN_ESCROW: 'Paid, held until delivery',
  RELEASED_TO_RIDER: 'Paid to the rider',
  REFUND_PENDING: 'Refund in progress',
  REFUNDED_TO_MERCHANT: 'Refunded',
  FAILED: 'Payment failed',
};
export const paymentLabel = (s: string | null | undefined) => (s ? PAYMENT_LABEL[s] ?? s : '');

/** A rider position older than this is not used for an ETA: the rider has stopped reporting (app closed, no signal). */
export const LOCATION_STALE_MS = 5 * 60_000;
export const isLocationStale = (updatedAt: string | Date | null | undefined, now: number = Date.now()) => {
  if (!updatedAt) return true;
  const t = new Date(updatedAt).getTime();
  return Number.isNaN(t) || now - t > LOCATION_STALE_MS;
};

export type StatusTone = 'neutral' | 'progress' | 'success' | 'warning' | 'danger';

export function statusTone(s: DeliveryStatus): StatusTone {
  if (s === 'DELIVERED') return 'success';
  if (s === 'CANCELLED' || s === 'FAILED') return 'danger';
  if (s === 'RETURN_REQUIRED' || s === 'RETURNED' || s === 'DISPUTED' || s === 'PAYMENT_PENDING') return 'warning';
  if (['RIDER_ACCEPTED', 'ARRIVED_AT_PICKUP', 'PICKED_UP', 'IN_TRANSIT', 'ARRIVED_AT_DESTINATION'].includes(s)) return 'progress';
  return 'neutral';
}

export const ACTIVE_STATUSES: DeliveryStatus[] = ['PAYMENT_PENDING', 'SEARCHING_FOR_RIDER', 'RIDER_ASSIGNED', 'RIDER_ACCEPTED', 'ARRIVED_AT_PICKUP', 'PICKED_UP', 'IN_TRANSIT', 'ARRIVED_AT_DESTINATION', 'RETURN_REQUIRED'];
export const isActive = (s: DeliveryStatus) => ACTIVE_STATUSES.includes(s);
export const isLive = (s: DeliveryStatus) => ['RIDER_ACCEPTED', 'ARRIVED_AT_PICKUP', 'PICKED_UP', 'IN_TRANSIT', 'ARRIVED_AT_DESTINATION'].includes(s);

export const can = (user: Pick<AuthUser, 'permissions'> | null | undefined, permission: string) => !!user?.permissions?.includes(permission);
export const canAny = (user: Pick<AuthUser, 'permissions'> | null | undefined, ...ps: string[]) => ps.some((p) => can(user, p));

export const formatNgn = (n: number) => new Intl.NumberFormat('en-NG', { style: 'currency', currency: 'NGN', maximumFractionDigits: 0 }).format(n);

/** Which workspace a signed-in user lands in. Same rule for web and mobile. */
export function homeFor(user: Pick<AuthUser, 'role' | 'permissions'>): 'rider' | 'customer' | 'business' | 'admin' {
  if (user.role === 'RIDER') return 'rider';
  if (user.role === 'CUSTOMER') return 'customer';
  if (user.role === 'BUSINESS_OWNER' || user.role === 'BUSINESS_STAFF') return 'business';
  return 'admin';
}
