// Dispatch: finds eligible riders, offers jobs, handles accept / reject / expiry / unavailability and keeps a
// complete assignment history.
//
// Invariants (also enforced by the database, see DispatchAssignment in schema.prisma):
//   * at most ONE live assignment (OFFERED/ACCEPTED) per delivery   -> unique activeDeliveryKey
//   * a rider holds at most ONE live assignment at a time           -> unique activeRiderKey
//   * a rider is claimed with compare-and-set (AVAILABLE_ONLINE -> ON_DELIVERY) before an offer exists
//   * Delivery.riderId is only ever written together with a live assignment, inside one transaction
// All functions take the caller's transaction (Ctx) so assignment state and delivery state commit atomically.
import { prisma } from '../../db/prisma';
import { recordAudit } from '../../audit/auditService';
import { AuditMeta } from '../../http/errors';
import { domainEvents, runAfterCommit, AfterCommit } from '../../domain/events';
import { Ctx, DeliveryRow, applyTransition } from '../deliveries/transitions';
import { DispatchCandidate, getDispatchStrategy } from './strategy';

const offerTtlMs = () => (Number(process.env.DISPATCH_OFFER_TTL_SECONDS) || 90) * 1000;
const staleMs = () => (Number(process.env.RIDER_STALE_SECONDS) || 300) * 1000;
const MAX_TRIES_PER_DISPATCH = 5;

type TxClient = Ctx['tx'];

const sysCtx = (ctx: Ctx, note?: string): Ctx => ({ ...ctx, kind: 'SYSTEM', actor: null, audit: false, note });

async function eligibleCandidates(tx: TxClient, excluded: Set<string>): Promise<DispatchCandidate[]> {
  const staleBefore = new Date(Date.now() - staleMs());
  const riders = await tx.rider.findMany({
    where: {
      status: 'AVAILABLE_ONLINE', isVerified: true, isDeleted: false, user: { isActive: true },
      ...(excluded.size ? { id: { notIn: [...excluded] } } : {}),
      assignments: { none: { activeRiderKey: { not: null } } },
      OR: [{ lastSeenAt: null }, { lastSeenAt: { gte: staleBefore } }], // silent riders are not offered jobs
    },
    take: 200,
  });
  return riders.map((r) => ({ riderId: r.id, rating: r.rating, acceptanceRate: r.acceptanceRate, lat: r.currentLatitude, lng: r.currentLongitude, lastSeenAt: r.lastSeenAt }));
}

/** Riders already offered this delivery who declined / timed out / were pulled are not offered it again. */
async function alreadyTried(tx: TxClient, deliveryId: string): Promise<{ excluded: Set<string>; attempts: number }> {
  const prior = await tx.dispatchAssignment.findMany({ where: { deliveryId }, select: { riderId: true, status: true } });
  return {
    excluded: new Set(prior.filter((a) => ['REJECTED', 'EXPIRED', 'REVOKED'].includes(a.status)).map((a) => a.riderId)),
    attempts: prior.length,
  };
}

async function releaseRider(tx: TxClient, riderId: string, to: 'AVAILABLE_ONLINE' | 'OFFLINE', completedTrip = false) {
  await tx.rider.updateMany({
    where: { id: riderId, status: 'ON_DELIVERY' },
    data: completedTrip ? { status: to, totalTrips: { increment: 1 }, completedTrips: { increment: 1 } } : { status: to },
  });
}

/**
 * Offers `d` (which must be SEARCHING_FOR_RIDER) to the best eligible rider.
 * Returns the updated delivery (RIDER_ASSIGNED) or the unchanged delivery when nobody is available.
 */
export async function offerToBestRider(ctx: Ctx, d: DeliveryRow, opts: { exclude?: string[] } = {}): Promise<DeliveryRow> {
  const { tx } = ctx;
  const tried = await alreadyTried(tx, d.id);
  const excluded = new Set([...tried.excluded, ...(opts.exclude ?? [])]);
  const strategy = getDispatchStrategy();
  const ranked = strategy.rank(
    { deliveryId: d.id, pickupLat: d.pickupLatitude, pickupLng: d.pickupLongitude, dropoffLat: d.dropoffLatitude, dropoffLng: d.dropoffLongitude, weightKg: d.weightKg, isExpress: d.isExpress },
    await eligibleCandidates(tx, excluded),
  );

  for (const cand of ranked.slice(0, MAX_TRIES_PER_DISPATCH)) {
    const claim = await tx.rider.updateMany({ where: { id: cand.riderId, status: 'AVAILABLE_ONLINE' }, data: { status: 'ON_DELIVERY' } });
    if (claim.count !== 1) continue; // someone else took this rider first
    // createMany + skipDuplicates (ON CONFLICT DO NOTHING) so a uniqueness clash does not abort the transaction
    const created = await tx.dispatchAssignment.createMany({
      data: [{
        deliveryId: d.id, riderId: cand.riderId, attempt: tried.attempts + 1, strategy: strategy.name, score: cand.score,
        expiresAt: new Date(Date.now() + offerTtlMs()), activeDeliveryKey: d.id, activeRiderKey: cand.riderId,
      }],
      skipDuplicates: true,
    });
    if (created.count !== 1) {
      await releaseRider(tx, cand.riderId, 'AVAILABLE_ONLINE'); // clash on the rider key or on the delivery key
      const live = await tx.dispatchAssignment.findFirst({ where: { activeDeliveryKey: d.id } });
      if (live) return d; // the delivery already has a live assignment: never create a second
      continue;
    }
    const a = await tx.dispatchAssignment.findFirstOrThrow({ where: { activeDeliveryKey: d.id } });
    const updated = await applyTransition(sysCtx(ctx, `Offered to rider (attempt ${a.attempt})`), d, 'RIDER_ASSIGNED', { riderId: cand.riderId, dispatchAttempts: { increment: 1 } });
    await recordAudit(tx, {
      entityName: 'DispatchAssignment', entityId: a.id, action: 'DISPATCH_OFFER', meta: ctx.meta,
      newValues: { deliveryId: d.id, riderId: cand.riderId, attempt: a.attempt, strategy: strategy.name, score: cand.score, expiresAt: a.expiresAt },
    });
    ctx.after.push(() => domainEvents.publish('assignment.offered', { deliveryId: d.id, trackingNumber: d.trackingNumber, riderId: cand.riderId, assignmentId: a.id, expiresAt: a.expiresAt.toISOString() }));
    return updated;
  }
  return d;
}

/** Ends the live assignment of a delivery (if any) and returns the rider id it belonged to. */
export async function endLiveAssignment(tx: TxClient, deliveryId: string, status: 'REJECTED' | 'EXPIRED' | 'REVOKED' | 'CANCELLED' | 'COMPLETED', reason?: string) {
  const live = await tx.dispatchAssignment.findFirst({ where: { activeDeliveryKey: deliveryId } });
  if (!live) return null;
  const c = await tx.dispatchAssignment.updateMany({
    where: { id: live.id, activeDeliveryKey: deliveryId },
    data: { status, endedAt: new Date(), reason: reason ?? null, activeDeliveryKey: null, activeRiderKey: null, respondedAt: live.respondedAt ?? new Date() },
  });
  return c.count === 1 ? live : null;
}

/** Called by the settlement step when a delivery reaches a state that ends the rider's job. */
export async function closeAssignmentForDelivery(tx: TxClient, d: DeliveryRow, outcome: 'COMPLETED' | 'CANCELLED') {
  const ended = await endLiveAssignment(tx, d.id, outcome);
  const riderId = ended?.riderId ?? d.riderId;
  if (riderId) await releaseRider(tx, riderId, 'AVAILABLE_ONLINE', outcome === 'COMPLETED' && d.status === 'DELIVERED');
}

/**
 * Takes the delivery back from its current rider (rider declined / withdrew / unavailable / admin reassign) and
 * puts it back into the search. Optionally immediately offers it to the next rider.
 */
export async function unassign(
  ctx: Ctx, d: DeliveryRow, endStatus: 'REJECTED' | 'EXPIRED' | 'REVOKED', reason: string,
  opts: { redispatch?: boolean; riderAfter?: 'AVAILABLE_ONLINE' | 'OFFLINE'; transitionKind?: Ctx['kind']; alreadyEnded?: boolean } = {},
): Promise<DeliveryRow> {
  const { tx } = ctx;
  const riderId = d.riderId;
  if (!opts.alreadyEnded) await endLiveAssignment(tx, d.id, endStatus, reason);
  if (riderId) await releaseRider(tx, riderId, opts.riderAfter ?? 'AVAILABLE_ONLINE');
  let cur = await applyTransition({ ...ctx, kind: opts.transitionKind ?? ctx.kind }, d, 'SEARCHING_FOR_RIDER', { riderId: null, assignedAt: null });
  if (opts.redispatch !== false) cur = await offerToBestRider(ctx, cur, { exclude: riderId ? [riderId] : [] });
  return cur;
}

// ---------------------------------------------------------------------------------------------
// Rider became unavailable (offline toggle, suspension, unreachable)
// ---------------------------------------------------------------------------------------------
const PRE_PICKUP = ['RIDER_ASSIGNED', 'RIDER_ACCEPTED', 'ARRIVED_AT_PICKUP'];

/** Returns true if the rider had a reassignable job, false if they are mid-delivery (cannot be reassigned). */
export async function handleRiderUnavailable(riderId: string, reason: string, meta?: Partial<AuditMeta>): Promise<{ reassigned: boolean; blocked: boolean }> {
  const after: AfterCommit = [];
  const result = await prisma.$transaction(async (tx) => {
    const live = await tx.dispatchAssignment.findFirst({ where: { activeRiderKey: riderId } });
    if (!live) {
      await tx.rider.updateMany({ where: { id: riderId, status: { not: 'ON_DELIVERY' } }, data: { status: 'OFFLINE' } });
      return { reassigned: false, blocked: false };
    }
    const d = await tx.delivery.findUniqueOrThrow({ where: { id: live.deliveryId } });
    if (!PRE_PICKUP.includes(d.status)) return { reassigned: false, blocked: true }; // package is on the rider: cannot just reassign
    await endLiveAssignment(tx, d.id, 'REVOKED', reason);
    await unassign({ tx, after, kind: 'SYSTEM', actor: null, meta, audit: false, note: `Rider unavailable: ${reason}` }, d, 'REVOKED', reason, { alreadyEnded: true, riderAfter: 'OFFLINE' });
    return { reassigned: true, blocked: false };
  }, { timeout: 20_000 });
  runAfterCommit(after);
  return result;
}

// ---------------------------------------------------------------------------------------------
// Background maintenance (called by the worker timer and directly by tests)
// ---------------------------------------------------------------------------------------------

/** Offers that were not answered in time go to the next rider. */
export async function expireStaleOffers(limit = 25): Promise<number> {
  const due = await prisma.dispatchAssignment.findMany({ where: { status: 'OFFERED', activeDeliveryKey: { not: null }, expiresAt: { lt: new Date() } }, take: limit });
  let n = 0;
  for (const a of due) {
    const after: AfterCommit = [];
    try {
      await prisma.$transaction(async (tx) => {
        const ended = await tx.dispatchAssignment.updateMany({
          where: { id: a.id, status: 'OFFERED', activeDeliveryKey: a.deliveryId },
          data: { status: 'EXPIRED', endedAt: new Date(), reason: 'offer timed out', activeDeliveryKey: null, activeRiderKey: null },
        });
        if (ended.count !== 1) return;
        const d = await tx.delivery.findUniqueOrThrow({ where: { id: a.deliveryId } });
        if (d.status !== 'RIDER_ASSIGNED' || d.riderId !== a.riderId) { await releaseRider(tx, a.riderId, 'AVAILABLE_ONLINE'); return; }
        await unassign({ tx, after, kind: 'SYSTEM', actor: null, audit: false, note: 'Offer expired' }, d, 'EXPIRED', 'offer timed out', { alreadyEnded: true });
        n++;
      }, { timeout: 20_000 });
      runAfterCommit(after);
    } catch (e) { console.error('[dispatch] expireStaleOffers', e); }
  }
  return n;
}

/** Deliveries waiting for a rider get another chance (new riders come online, riders finish jobs). */
export async function retrySearching(limit = 20): Promise<number> {
  const waiting = await prisma.delivery.findMany({ where: { status: 'SEARCHING_FOR_RIDER', isDeleted: false }, orderBy: { searchStartedAt: 'asc' }, take: limit });
  let n = 0;
  for (const w of waiting) {
    const after: AfterCommit = [];
    try {
      const matched = await prisma.$transaction(async (tx) => {
        const fresh = await tx.delivery.findUniqueOrThrow({ where: { id: w.id } });
        if (fresh.status !== 'SEARCHING_FOR_RIDER') return false;
        const out = await offerToBestRider({ tx, after, kind: 'SYSTEM', actor: null, audit: false }, fresh);
        return out.status === 'RIDER_ASSIGNED';
      }, { timeout: 20_000 });
      runAfterCommit(after);
      if (matched) n++;
    } catch (e) { console.error('[dispatch] retrySearching', e); }
  }
  return n;
}

/** Riders who took a job but went silent before pickup lose it. */
export async function reassignUnreachableRiders(limit = 25): Promise<number> {
  const staleBefore = new Date(Date.now() - staleMs());
  const stuck = await prisma.dispatchAssignment.findMany({
    where: { activeRiderKey: { not: null }, rider: { lastSeenAt: { lt: staleBefore } }, delivery: { status: { in: PRE_PICKUP as any } } },
    take: limit,
  });
  let n = 0;
  for (const a of stuck) {
    const r = await handleRiderUnavailable(a.riderId, 'rider unreachable');
    if (r.reassigned) n++;
  }
  return n;
}

