// The single place a delivery's status changes. Every change:
//   1. is validated by the state machine (illegal transitions / unauthorised actors throw),
//   2. is applied with compare-and-set on the previous status (concurrent writers cannot both win),
//   3. writes a status-history row (DeliveryMilestone) and, optionally, an audit row,
//   4. writes an outbox event in the SAME transaction (durable webhooks / integrations read it),
//   5. queues the realtime event to be emitted only after the transaction commits.
import { Prisma } from '@prisma/client';
import type { Tx } from '../../db/prisma';
import { recordAudit } from '../../audit/auditService';
import { AuditMeta, HttpError } from '../../http/errors';
import { AfterCommit, domainEvents } from '../../domain/events';
import { assertTransition, DeliveryStatus, TransitionActor } from '../../domain/delivery/deliveryStateMachine';
import type { Actor } from './access';

export type DeliveryRow = Prisma.DeliveryGetPayload<{}>;

export interface Ctx {
  tx: Tx;
  after: AfterCommit;
  kind: TransitionActor;
  actor?: Actor | null;
  note?: string;
  meta?: Partial<AuditMeta>;
  audit?: boolean;
}

export const LABELS: Partial<Record<DeliveryStatus, string>> = {
  DRAFT: 'Draft created', QUOTED: 'Quote accepted', CONFIRMED: 'Order confirmed', PAYMENT_PENDING: 'Awaiting payment',
  PAID: 'Order Placed & Escrow Secured', SEARCHING_FOR_RIDER: 'Matching nearby dispatch rider', RIDER_ASSIGNED: 'Dispatch rider assigned',
  RIDER_ACCEPTED: 'Rider accepted the job', ARRIVED_AT_PICKUP: 'Rider arrived at pickup', PICKED_UP: 'Package picked up',
  IN_TRANSIT: 'In transit to dropoff', ARRIVED_AT_DESTINATION: 'Rider arrived at destination', DELIVERED: 'Delivery complete & OTP verified',
  CANCELLED: 'Delivery cancelled', FAILED: 'Delivery failed', RETURN_REQUIRED: 'Return to sender required', RETURNED: 'Returned to sender', DISPUTED: 'Delivery disputed',
};

function stamp(to: DeliveryStatus): Prisma.DeliveryUncheckedUpdateManyInput {
  const now = new Date();
  switch (to) {
    case 'SEARCHING_FOR_RIDER': return { searchStartedAt: now };
    case 'RIDER_ASSIGNED': return { assignedAt: now };
    case 'PICKED_UP': return { pickedUpAt: now };
    case 'IN_TRANSIT': return { inTransitAt: now };
    case 'ARRIVED_AT_DESTINATION': return { arrivedAtDropoffAt: now };
    case 'DELIVERED': return { deliveredAt: now };
    case 'CANCELLED': return { cancelledAt: now };
    case 'FAILED': return { failedAt: now };
    case 'RETURNED': return { returnedAt: now };
    default: return {};
  }
}

export async function applyTransition(ctx: Ctx, d: DeliveryRow, to: DeliveryStatus, extra: Prisma.DeliveryUncheckedUpdateManyInput = {}): Promise<DeliveryRow> {
  const from = d.status as DeliveryStatus;
  assertTransition(from, to, ctx.kind); // throws InvalidTransitionError (409 illegal / 403 actor not allowed)
  const res = await ctx.tx.delivery.updateMany({
    where: { id: d.id, status: from }, // compare-and-set
    data: { ...stamp(to), ...extra, status: to, updatedBy: ctx.actor?.id ?? 'system' },
  });
  if (res.count !== 1) throw new HttpError(409, 'STATE_CHANGED', 'This delivery was changed by someone else. Reload and try again.');
  await ctx.tx.deliveryMilestone.create({
    data: {
      deliveryId: d.id, status: to, fromStatus: from, actorRole: ctx.actor?.role ?? ctx.kind,
      label: LABELS[to] ?? to, note: ctx.note, recordedByUserId: ctx.actor?.id ?? null,
    },
  });
  if (ctx.audit) {
    await recordAudit(ctx.tx, {
      actorId: ctx.actor?.id, entityName: 'Delivery', entityId: d.id, action: 'STATUS_CHANGE',
      oldValues: { status: from }, newValues: { status: to, note: ctx.note }, meta: ctx.meta,
      metadata: ctx.actor?.apiKeyId ? { apiKeyId: ctx.actor.apiKeyId } : undefined,
    });
  }
  const updated = await ctx.tx.delivery.findUniqueOrThrow({ where: { id: d.id } });
  const at = new Date().toISOString();
  await ctx.tx.outboxEvent.create({
    data: {
      type: 'delivery.status_changed', deliveryId: d.id, businessId: d.businessId,
      payload: { from, to, at, trackingNumber: d.trackingNumber, externalReference: d.externalReference ?? null, riderId: updated.riderId ?? null, note: ctx.note ?? null },
    },
  });
  ctx.after.push(() => domainEvents.publish('delivery.status_changed', {
    deliveryId: d.id, trackingNumber: d.trackingNumber, from, to, riderId: updated.riderId,
    businessId: d.businessId, customerId: d.customerId, at,
  }));
  return updated;
}
