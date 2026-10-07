// Ownership / visibility rules for deliveries. Every read and write goes through these helpers
// so a user can never reach another tenant's delivery by changing an id in a request.
import type { Prisma } from '@prisma/client';
import type { AuthenticatedUser } from '../../auth/auth.types';
import { hasPermission } from '../../rbac/permissions';
import type { TransitionActor } from '../../domain/delivery/deliveryStateMachine';

export type Actor = AuthenticatedUser;

const NOTHING: Prisma.DeliveryWhereInput = { id: { in: [] } };

/** Prisma filter selecting exactly the deliveries this actor may see. */
export function deliveryScope(actor: Actor): Prisma.DeliveryWhereInput {
  if (hasPermission([actor.role], 'delivery:read:any')) return { isDeleted: false };
  switch (actor.role) {
    case 'BUSINESS_OWNER':
    case 'BUSINESS_STAFF':
      return actor.businessId ? { businessId: actor.businessId, isDeleted: false } : NOTHING;
    case 'CUSTOMER':
      return { customerId: actor.id, isDeleted: false };
    case 'RIDER':
      return actor.riderId ? { riderId: actor.riderId, isDeleted: false } : NOTHING;
    default:
      return NOTHING;
  }
}

export const isAdminOperator = (actor: Actor): boolean => hasPermission([actor.role], 'delivery:manage');

/** True when the actor is the paying owner (customer or business member), as opposed to a rider or admin. */
export function isOwnerOf(actor: Actor, d: { businessId: string | null; customerId: string | null }): boolean {
  if (actor.role === 'CUSTOMER') return d.customerId === actor.id;
  if (actor.role === 'BUSINESS_OWNER' || actor.role === 'BUSINESS_STAFF') {
    return !!actor.businessId && d.businessId === actor.businessId;
  }
  return false;
}

export function transitionActorFor(actor: Actor): TransitionActor | null {
  if (isAdminOperator(actor)) return 'ADMIN';
  switch (actor.role) {
    case 'RIDER': return 'RIDER';
    case 'BUSINESS_OWNER':
    case 'BUSINESS_STAFF': return 'BUSINESS';
    case 'CUSTOMER': return 'CUSTOMER';
    default: return null; // read-only admins (support, analytics) cannot move deliveries
  }
}
