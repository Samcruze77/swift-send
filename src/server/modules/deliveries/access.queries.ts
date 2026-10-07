import { prisma } from '../../db/prisma';
import { notFound } from '../../http/errors';
import { Actor, deliveryScope } from './access';

/** Resolves an id or tracking number to a delivery id the actor is allowed to see (404 otherwise). */
export async function findScopedId(actor: Actor, idOrTracking: string): Promise<string> {
  const d = await prisma.delivery.findFirst({
    where: { AND: [{ OR: [{ id: idOrTracking }, { trackingNumber: idOrTracking }] }, deliveryScope(actor)] },
    select: { id: true },
  });
  if (!d) throw notFound('Delivery');
  return d.id;
}
