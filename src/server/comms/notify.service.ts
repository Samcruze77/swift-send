// Notification service: durable queue (OutboundMessage) + worker + domain-event subscribers.
//
//   * enqueue()       durable, retried with backoff, de-duplicated by dedupeKey, rendered at send time
//   * sendInline()    for messages that carry a SECRET the database must never hold (verification code, reset link):
//                     sent immediately with a short retry, and only a redacted record is stored
//   * subscribers     turn delivery/dispatch domain events into customer, receiver and rider messages
// Providers are swappable (registry.ts); this file never names a vendor.
import { Prisma } from '@prisma/client';
import { prisma } from '../db/prisma';
import { domainEvents } from '../domain/events';
import type { AssignmentOffered, DeliveryStatusChanged } from '../domain/events';
import { CommsError } from './types';
import { getEmailProvider, getPushProvider, getSmsProvider } from './registry';
import { Rendered, Skip, STATUS_COPY, render, trackLink } from './templates';

type Channel = 'EMAIL' | 'SMS' | 'PUSH';
const RETRY_S = [30, 120, 600, 3600]; // after failed attempt 1..4; the 5th failure is final
const MAX_ATTEMPTS = RETRY_S.length + 1;

export interface Enqueue { channel: Channel; recipient: string; template: string; data?: Record<string, unknown>; userId?: string | null; dedupeKey?: string }

const isUnique = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';

export async function enqueue(m: Enqueue): Promise<string | null> {
  try {
    const r = await prisma.outboundMessage.create({
      data: { channel: m.channel, recipient: m.recipient, template: m.template, data: (m.data ?? {}) as Prisma.InputJsonValue, userId: m.userId ?? null, dedupeKey: m.dedupeKey, nextAttemptAt: new Date() },
    });
    return r.id;
  } catch (e) {
    if (isUnique(e)) return null; // already queued for this event
    throw e;
  }
}

async function deliverOne(channel: Channel, recipient: string, r: Rendered): Promise<{ provider: string; id?: string; invalidToken?: boolean }> {
  if (channel === 'EMAIL') { const p = getEmailProvider(); const x = await p.send({ to: recipient, subject: r.subject ?? r.title, text: r.text, html: r.html }); return { provider: p.name, id: x.id }; }
  if (channel === 'SMS') { const p = getSmsProvider(); const x = await p.send({ to: recipient, text: r.text }); return { provider: p.name, id: x.id }; }
  const p = getPushProvider(); const x = await p.send({ token: recipient, title: r.title, body: r.text, data: r.pushData }); return { provider: p.name, id: x.id, invalidToken: x.invalidToken };
}

/** Sends a message whose data contains a secret. Never persisted with the secret; one quick retry on transient failure. */
export async function sendInline(m: { channel: Channel; recipient: string; template: string; secretData: Record<string, unknown>; userId?: string | null }): Promise<boolean> {
  let status: 'SENT' | 'FAILED' = 'FAILED'; let provider: string | undefined; let id: string | undefined; let err: string | undefined;
  for (let i = 0; i < 2 && status !== 'SENT'; i++) {
    try {
      const out = await deliverOne(m.channel, m.recipient, await render(m.template, m.secretData));
      status = 'SENT'; provider = out.provider; id = out.id;
    } catch (e) {
      err = (e as Error).message.slice(0, 300);
      if (!(e instanceof CommsError && e.retryable)) break;
    }
  }
  await prisma.outboundMessage.create({
    data: { channel: m.channel, recipient: m.recipient, template: m.template, data: {}, userId: m.userId ?? null, status, attempts: 1, provider, providerMessageId: id, lastError: err, sentAt: status === 'SENT' ? new Date() : null },
  }).catch((e) => console.error('[notify] could not record inline message', e));
  return status === 'SENT';
}

export async function processDueMessages(limit = 25): Promise<number> {
  const dueBy = new Date(Date.now() + 1000);
  const due = await prisma.outboundMessage.findMany({ where: { status: { in: ['PENDING', 'FAILED'] }, nextAttemptAt: { lte: dueBy } }, orderBy: { nextAttemptAt: 'asc' }, take: limit });
  let sent = 0;
  for (const m of due) {
    const claim = await prisma.outboundMessage.updateMany({ where: { id: m.id, attempts: m.attempts, status: m.status, nextAttemptAt: { lte: dueBy } }, data: { attempts: { increment: 1 }, nextAttemptAt: new Date(Date.now() + 120_000) } });
    if (claim.count !== 1) continue;
    const attempt = m.attempts + 1;
    try {
      const out = await deliverOne(m.channel as Channel, m.recipient, await render(m.template, (m.data ?? {}) as Record<string, any>));
      await prisma.outboundMessage.update({ where: { id: m.id }, data: { status: 'SENT', sentAt: new Date(), provider: out.provider, providerMessageId: out.id, lastError: null } });
      if (out.invalidToken) await prisma.pushDevice.updateMany({ where: { token: m.recipient }, data: { isActive: false } });
      sent++;
    } catch (e) {
      if (e instanceof Skip) { await prisma.outboundMessage.update({ where: { id: m.id }, data: { status: 'SKIPPED', lastError: e.message } }); continue; }
      const retryable = !(e instanceof CommsError) || e.retryable;
      const dead = !retryable || attempt >= MAX_ATTEMPTS;
      await prisma.outboundMessage.update({
        where: { id: m.id },
        data: { status: dead ? 'DEAD' : 'FAILED', lastError: (e as Error).message.slice(0, 300), nextAttemptAt: new Date(Date.now() + (RETRY_S[attempt - 1] ?? 3600) * 1000) },
      });
    }
  }
  return sent;
}

// ------------------------------------------------------------------------------------------------
// Domain-event subscribers
// ------------------------------------------------------------------------------------------------
const NOTIFICATION_TYPE: Record<string, any> = {
  PAID: 'ORDER_PLACED', RIDER_ACCEPTED: 'RIDER_ASSIGNED', PICKED_UP: 'PACKAGE_PICKED_UP', IN_TRANSIT: 'IN_TRANSIT_UPDATE',
  ARRIVED_AT_DESTINATION: 'ARRIVED_AT_DESTINATION', DELIVERED: 'DELIVERY_SUCCESSFUL', CANCELLED: 'SYSTEM_ANNOUNCEMENT', FAILED: 'SYSTEM_ANNOUNCEMENT',
};
const EMAIL_ON = new Set(['PAID', 'DELIVERED', 'CANCELLED', 'FAILED']); // email only for the moments worth an inbox entry
const flag = (name: string, dflt: boolean) => (process.env[name] === undefined ? dflt : process.env[name] === 'true');

async function activeDevices(userId: string) {
  return prisma.pushDevice.findMany({ where: { userId, isActive: true }, select: { token: true } });
}

export async function onStatusChanged(e: DeliveryStatusChanged): Promise<void> {
  const copy = STATUS_COPY[e.to];
  const d = await prisma.delivery.findUnique({
    where: { id: e.deliveryId },
    select: { id: true, trackingNumber: true, publicTrackingCode: true, customerId: true, dropoffReceiverPhone: true, business: { select: { userId: true } } },
  });
  if (!d) return;

  // 1. the person/business that ordered it
  const ownerId = d.customerId ?? d.business?.userId ?? null;
  if (copy && ownerId) {
    const owner = await prisma.user.findUnique({ where: { id: ownerId }, select: { id: true, email: true, isActive: true } });
    if (owner?.isActive) {
      const data = { deliveryId: d.id, trackingNumber: d.trackingNumber, status: e.to, link: trackLink(d.publicTrackingCode) };
      await prisma.notification.create({ data: { userId: owner.id, title: copy.title, message: copy.body(d.trackingNumber), type: NOTIFICATION_TYPE[e.to] ?? 'SYSTEM_ANNOUNCEMENT', linkUrl: `/deliveries/${d.id}`, metadata: { deliveryId: d.id, status: e.to } } });
      for (const dev of await activeDevices(owner.id)) await enqueue({ channel: 'PUSH', recipient: dev.token, template: 'delivery.status', data, userId: owner.id, dedupeKey: `st:${d.id}:${e.to}:push:${dev.token}` });
      if (EMAIL_ON.has(e.to)) await enqueue({ channel: 'EMAIL', recipient: owner.email, template: 'delivery.status', data, userId: owner.id, dedupeKey: `st:${d.id}:${e.to}:email` });
    }
  }
  // 2. the receiver gets the handover code by SMS once the parcel is on its way (code is re-derived at send time)
  if (e.to === 'PICKED_UP' && flag('SMS_RECEIVER_OTP', true)) {
    await enqueue({ channel: 'SMS', recipient: d.dropoffReceiverPhone, template: 'delivery.receiver_otp', data: { deliveryId: d.id }, dedupeKey: `otp:${d.id}:${e.at}` });
  }
}

export async function onOffer(e: AssignmentOffered): Promise<void> {
  const rider = await prisma.rider.findUnique({ where: { id: e.riderId }, select: { userId: true } });
  const d = await prisma.delivery.findUnique({ where: { id: e.deliveryId }, select: { pickupZoneName: true, dropoffZoneName: true } });
  if (!rider) return;
  const data = { deliveryId: e.deliveryId, assignmentId: e.assignmentId, expiresAt: e.expiresAt, pickupZone: d?.pickupZoneName, dropoffZone: d?.dropoffZoneName };
  for (const dev of await activeDevices(rider.userId)) await enqueue({ channel: 'PUSH', recipient: dev.token, template: 'rider.job_offer', data, userId: rider.userId, dedupeKey: `offer:${e.assignmentId}:${dev.token}` });
}

let subscribed = false;
export function startNotificationSubscribers() {
  if (subscribed) return;
  subscribed = true;
  const safe = (name: string, f: () => Promise<void>) => f().catch((err) => console.error(`[notify] ${name}`, err));
  domainEvents.subscribe('delivery.status_changed', (e) => { void safe('status', () => onStatusChanged(e)); });
  domainEvents.subscribe('assignment.offered', (e) => { void safe('offer', () => onOffer(e)); });
}
