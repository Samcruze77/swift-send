// Swift-Send delivery lifecycle: the single source of truth for which status changes are legal
// and who may trigger them. Pure (no I/O) so it can be shared by API, dispatch and webhooks.

export const DELIVERY_STATUSES = [
  'DRAFT', 'QUOTED', 'CONFIRMED', 'PAYMENT_PENDING', 'PAID', 'SEARCHING_FOR_RIDER',
  'RIDER_ASSIGNED', 'RIDER_ACCEPTED', 'ARRIVED_AT_PICKUP', 'PICKED_UP', 'IN_TRANSIT',
  'ARRIVED_AT_DESTINATION', 'DELIVERED',
  'CANCELLED', 'FAILED', 'RETURN_REQUIRED', 'RETURNED', 'DISPUTED',
] as const;

export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];
export type TransitionActor = 'CUSTOMER' | 'BUSINESS' | 'RIDER' | 'ADMIN' | 'SYSTEM';

const ALL: TransitionActor[] = ['CUSTOMER', 'BUSINESS', 'RIDER', 'ADMIN', 'SYSTEM'];
const OWNER: TransitionActor[] = ['CUSTOMER', 'BUSINESS', 'ADMIN', 'SYSTEM'];
const RIDER_SIDE: TransitionActor[] = ['RIDER', 'ADMIN', 'SYSTEM'];
const OPS: TransitionActor[] = ['ADMIN', 'SYSTEM'];
const NON_RIDER: TransitionActor[] = ['CUSTOMER', 'BUSINESS', 'ADMIN', 'SYSTEM'];
const POST_DELIVERY: TransitionActor[] = ['CUSTOMER', 'BUSINESS', 'ADMIN'];

type Rules = Partial<Record<DeliveryStatus, Partial<Record<DeliveryStatus, TransitionActor[]>>>>;

const TRANSITIONS: Rules = {
  DRAFT: { QUOTED: OWNER, CANCELLED: OWNER },
  QUOTED: { CONFIRMED: OWNER, DRAFT: OWNER, CANCELLED: OWNER },
  CONFIRMED: { PAYMENT_PENDING: OWNER, PAID: OPS, CANCELLED: OWNER },
  PAYMENT_PENDING: { PAID: OPS, FAILED: OPS, CANCELLED: OWNER },
  PAID: { SEARCHING_FOR_RIDER: OPS, CANCELLED: NON_RIDER },
  SEARCHING_FOR_RIDER: { RIDER_ASSIGNED: OPS, CANCELLED: NON_RIDER, FAILED: OPS },
  RIDER_ASSIGNED: { RIDER_ACCEPTED: RIDER_SIDE, SEARCHING_FOR_RIDER: RIDER_SIDE, CANCELLED: NON_RIDER },
  RIDER_ACCEPTED: { ARRIVED_AT_PICKUP: RIDER_SIDE, SEARCHING_FOR_RIDER: RIDER_SIDE, CANCELLED: NON_RIDER },
  ARRIVED_AT_PICKUP: { PICKED_UP: RIDER_SIDE, SEARCHING_FOR_RIDER: RIDER_SIDE, CANCELLED: NON_RIDER, FAILED: RIDER_SIDE },
  PICKED_UP: { IN_TRANSIT: RIDER_SIDE, RETURN_REQUIRED: OPS, DISPUTED: ALL },
  IN_TRANSIT: { ARRIVED_AT_DESTINATION: RIDER_SIDE, RETURN_REQUIRED: OPS, FAILED: RIDER_SIDE, DISPUTED: ALL },
  ARRIVED_AT_DESTINATION: { DELIVERED: RIDER_SIDE, RETURN_REQUIRED: RIDER_SIDE, FAILED: RIDER_SIDE },
  DELIVERED: { DISPUTED: POST_DELIVERY },
  FAILED: { RETURN_REQUIRED: OPS, DISPUTED: ALL },
  RETURN_REQUIRED: { RETURNED: RIDER_SIDE, DISPUTED: ALL },
  RETURNED: { DISPUTED: POST_DELIVERY },
  DISPUTED: { DELIVERED: ['ADMIN'], RETURNED: ['ADMIN'], CANCELLED: ['ADMIN'] },
  CANCELLED: {},
};

export const TERMINAL_STATUSES: DeliveryStatus[] = DELIVERY_STATUSES.filter(
  s => Object.keys(TRANSITIONS[s] ?? {}).length === 0,
);

export class InvalidTransitionError extends Error {
  constructor(
    public from: DeliveryStatus,
    public to: DeliveryStatus,
    public reason: 'ILLEGAL' | 'ACTOR_NOT_ALLOWED',
    actor?: TransitionActor,
  ) {
    super(
      reason === 'ILLEGAL'
        ? `Illegal delivery transition ${from} -> ${to}`
        : `Actor ${actor} may not move a delivery ${from} -> ${to}`,
    );
    this.name = 'InvalidTransitionError';
  }
}

export function isDeliveryStatus(value: unknown): value is DeliveryStatus {
  return typeof value === 'string' && (DELIVERY_STATUSES as readonly string[]).includes(value);
}

export function allowedNextStatuses(from: DeliveryStatus, actor?: TransitionActor): DeliveryStatus[] {
  const rules = TRANSITIONS[from] ?? {};
  return (Object.keys(rules) as DeliveryStatus[]).filter(to => !actor || rules[to]!.includes(actor));
}

export function canTransition(from: DeliveryStatus, to: DeliveryStatus, actor: TransitionActor): boolean {
  return !!TRANSITIONS[from]?.[to]?.includes(actor);
}

/** Throws InvalidTransitionError unless `actor` may move a delivery from `from` to `to`. */
export function assertTransition(from: DeliveryStatus, to: DeliveryStatus, actor: TransitionActor): void {
  const allowed = TRANSITIONS[from]?.[to];
  if (!allowed) throw new InvalidTransitionError(from, to, 'ILLEGAL');
  if (!allowed.includes(actor)) throw new InvalidTransitionError(from, to, 'ACTOR_NOT_ALLOWED', actor);
}

/**
 * Maps statuses used by the original AI Studio UI/in-memory API onto canonical states, so the
 * existing frontend keeps working while callers migrate. Returns undefined for unknown values.
 */
const LEGACY_ALIASES: Record<string, DeliveryStatus> = {
  PENDING_ASSIGNMENT: 'SEARCHING_FOR_RIDER',
  RIDER_OFFERED: 'RIDER_ASSIGNED',
  HEADING_TO_PICKUP: 'RIDER_ACCEPTED',
  PACKAGE_PICKED_UP: 'PICKED_UP',
  ARRIVED_AT_DROPOFF: 'ARRIVED_AT_DESTINATION',
  ORDER_PLACED: 'PAID',
};

export function normalizeLegacyStatus(value: string): DeliveryStatus | undefined {
  if (isDeliveryStatus(value)) return value;
  return LEGACY_ALIASES[value];
}
