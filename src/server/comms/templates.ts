// Message templates. Pure rendering from stored `data`, resolved at SEND time, so secrets never have to be stored in the
// outbox: the receiver OTP is re-derived here (HMAC of delivery id + version), not read from a database column.
import { prisma } from '../db/prisma';
import { deriveOtp } from '../modules/deliveries/otp';
import { publicAppUrl } from '../config/env';

export interface Rendered { subject?: string; title: string; text: string; html?: string; pushData?: Record<string, unknown> }

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] as string));
const wrap = (title: string, lines: string[]) =>
  `<div style="font-family:system-ui,sans-serif;max-width:480px"><h2>${esc(title)}</h2>${lines.map((l) => `<p>${l}</p>`).join('')}<p style="color:#64748b;font-size:12px">SwiftSend, Lagos</p></div>`;

export const trackLink = (code: string) => `${publicAppUrl()}/track/${code}`;

export const STATUS_COPY: Record<string, { title: string; body: (t: string) => string } | undefined> = {
  PAID: { title: 'Payment received', body: (t) => `Payment for ${t} was confirmed. We are finding you a rider.` },
  RIDER_ACCEPTED: { title: 'Rider on the way', body: (t) => `A rider accepted ${t} and is heading to the pickup.` },
  PICKED_UP: { title: 'Package picked up', body: (t) => `${t} has been picked up.` },
  IN_TRANSIT: { title: 'On the way', body: (t) => `${t} is on its way to the recipient.` },
  ARRIVED_AT_DESTINATION: { title: 'Rider has arrived', body: (t) => `The rider has arrived with ${t}.` },
  DELIVERED: { title: 'Delivered', body: (t) => `${t} was delivered. Thanks for using SwiftSend!` },
  CANCELLED: { title: 'Delivery cancelled', body: (t) => `${t} was cancelled. Any payment is being refunded.` },
  FAILED: { title: 'Delivery failed', body: (t) => `${t} could not be completed. We will be in touch.` },
};

type Data = Record<string, any>;

export async function render(template: string, d: Data): Promise<Rendered> {
  switch (template) {
    case 'auth.verify_email': {
      const lines = [`Hi ${esc(d.name)}, your SwiftSend verification code is <b>${esc(d.otp)}</b>.`, `Or open <a href="${esc(d.link)}">this link</a>. It expires in 24 hours.`];
      return { subject: 'Verify your SwiftSend email', title: 'Verify your email', text: `Hi ${d.name}, your SwiftSend verification code is ${d.otp}. Or open ${d.link} (expires in 24 hours).`, html: wrap('Verify your email', lines) };
    }
    case 'auth.verify_phone':
      return { title: 'Verify your phone', text: `Your SwiftSend phone verification code is ${d.otp}. It expires in 10 minutes. Do not share it.` };
    case 'auth.password_reset': {
      const lines = [`Hi ${esc(d.name)}, use <a href="${esc(d.link)}">this link</a> to reset your SwiftSend password. It expires in 60 minutes.`, 'If you did not ask for this, ignore this email; your password is unchanged.'];
      return { subject: 'Reset your SwiftSend password', title: 'Reset your password', text: `Hi ${d.name}, reset your SwiftSend password: ${d.link} (expires in 60 minutes). If you did not ask for this, ignore this email.`, html: wrap('Reset your password', lines) };
    }
    case 'delivery.status': {
      const c = STATUS_COPY[d.status];
      if (!c) return { title: 'Delivery update', text: `${d.trackingNumber}: ${d.status}` };
      const body = c.body(d.trackingNumber);
      return { subject: `${c.title}: ${d.trackingNumber}`, title: c.title, text: body, html: wrap(c.title, [esc(body), d.link ? `<a href="${esc(d.link)}">Track delivery</a>` : ''].filter(Boolean)), pushData: { type: 'delivery.status', deliveryId: d.deliveryId } };
    }
    case 'delivery.receiver_otp': {
      // Re-derive the code now; refuse if the delivery moved on (code reset, cancelled, delivered).
      const del = await prisma.delivery.findUnique({ where: { id: d.deliveryId }, select: { id: true, otpVersion: true, status: true, trackingNumber: true, publicTrackingCode: true } });
      if (!del || !['PICKED_UP', 'IN_TRANSIT', 'ARRIVED_AT_DESTINATION'].includes(del.status)) throw new Skip('delivery no longer awaiting handover');
      const code = deriveOtp(del.id, del.otpVersion);
      return { title: 'Delivery code', text: `SwiftSend ${del.trackingNumber} is on its way. Give this code to the rider on arrival: ${code}. Never share it earlier. Track: ${trackLink(del.publicTrackingCode)}` };
    }
    case 'rider.job_offer':
      return { title: 'New delivery job', text: `${d.pickupZone ?? 'Pickup'} to ${d.dropoffZone ?? 'drop-off'}. Open SwiftSend to accept before it expires.`, pushData: { type: 'rider.job_offer', deliveryId: d.deliveryId, assignmentId: d.assignmentId, expiresAt: d.expiresAt } };
    default:
      throw new Error(`unknown message template ${template}`);
  }
}

/** Thrown by a template when a queued message should not be sent any more (recorded as SKIPPED, not failed). */
export class Skip extends Error {}
