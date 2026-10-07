// WooCommerce adapter: a PURE translation layer (no database, no network). It implements the shared EcommerceAdapter contract and adds the
// WooCommerce-specific order logic: which orders are eligible, how an order becomes a SwiftSend delivery request, and which SwiftSend status
// changes may be pushed back. The delivery engine, wallet, dispatch and state machine know nothing about WooCommerce.
//
// WooCommerce facts this mapping is built on (from its REST documentation; not yet exercised against a real store):
//   * order statuses: pending, processing, on-hold, completed, cancelled, refunded, failed, trash. "processing" = paid and awaiting fulfilment.
//   * a paid order has date_paid / date_paid_gmt set. Cash-on-delivery orders sit in "processing" WITHOUT a paid date: SwiftSend never collects
//     cash, so they are not treated as paid.
//   * the order payload has NO product weights and NO coordinates; weight comes from a per-connection default, location from zone matching.
//   * WooCommerce has no fulfilment/shipment API. The only faithful, unambiguous things we can write back are an order note (optionally shown to
//     the customer) and, on delivery, the "completed" order status.
import { z } from 'zod';
import { adapters, AdapterCredentials, EcommerceAdapter, InboundRequest, MerchantEventEnvelope, ProviderStatusUpdate } from '../adapters/EcommerceAdapter';
import { inLagos, matchLagosZone } from '../adapters/lagos';
import type { MerchantCreateDeliveryInput } from '../../modules/merchant/merchant.service';
import { verifyWooSignature } from './hmac';

const nullableStr = z.string().nullable().optional();
const addressSchema = z.object({
  first_name: nullableStr, last_name: nullableStr, company: nullableStr, address_1: nullableStr, address_2: nullableStr,
  city: nullableStr, state: nullableStr, postcode: nullableStr, country: nullableStr, phone: nullableStr, email: nullableStr,
});
export const wooOrderSchema = z.object({
  id: z.union([z.number().int().positive(), z.string().regex(/^\d{1,20}$/)]).transform(String),
  number: nullableStr,
  status: z.string().min(1).max(40),
  payment_method: nullableStr,
  date_paid_gmt: nullableStr,
  date_paid: nullableStr,
  date_modified_gmt: nullableStr,
  billing: addressSchema.nullable().optional(),
  shipping: addressSchema.nullable().optional(),
  shipping_lines: z.array(z.object({ method_id: nullableStr, method_title: nullableStr })).optional(),
  line_items: z.array(z.object({ name: nullableStr, quantity: z.number().int().min(0).max(100000) })).optional(),
});
export type WooOrder = z.infer<typeof wooOrderSchema>;

export interface WooMappingContext {
  siteUrl: string;
  siteKey: string; // short stable key for external references
  mode: 'SWIFTSEND_SHIPPING_ONLY' | 'ALL_PAID';
  shippingMatch: string;
  defaultWeightKg: number;
  pickup: { address: string | null; lat: number | null; lng: number | null; zone: string | null; contactName: string | null; contactPhone: string | null };
}

export type IgnoreReason =
  | 'not_paid' | 'cash_on_delivery' | 'cancelled' | 'refunded' | 'already_fulfilled' | 'no_shipping_address' | 'no_shippable_items'
  | 'country_not_supported' | 'outside_lagos' | 'not_swiftsend_shipping';
export type FailCode = 'pickup_not_configured' | 'missing_phone' | 'unmappable_address' | 'invalid_weight';
export type MappingResult =
  | { kind: 'create'; input: MerchantCreateDeliveryInput; orderNumber: string | null }
  | { kind: 'ignore'; reason: IgnoreReason }
  | { kind: 'fail'; code: FailCode; message: string };

const clean = (s: string | null | undefined) => (s ?? '').trim();
export const externalReferenceFor = (siteKey: string, orderId: string) => `woocommerce:${siteKey}:${orderId}`;
const isPaid = (o: WooOrder) => !!clean(o.date_paid_gmt) || !!clean(o.date_paid);

/** WooCommerce uses state code "LA" for Lagos. Free-text "Lagos" is accepted too; any other state is outside the service area. */
const stateIsLagos = (state: string | null | undefined) => { const s = clean(state).toLowerCase(); return s === '' || s === 'la' || s === 'ng-la' || s.startsWith('lagos'); };

/** The raw order status decides what the event means; this is the ONLY place statuses are interpreted. */
export function classifyStatus(status: string): 'paid_candidate' | 'cancelled' | 'refunded' | 'completed' | 'unpaid' {
  switch (status.toLowerCase()) {
    case 'processing': return 'paid_candidate';
    case 'cancelled': return 'cancelled';
    case 'refunded': return 'refunded';
    case 'completed': return 'completed';
    default: return 'unpaid'; // pending, on-hold, failed, trash, checkout-draft, custom statuses: nothing is delivered for these
  }
}

export function mapOrder(order: WooOrder, ctx: WooMappingContext): MappingResult {
  const kind = classifyStatus(order.status);
  if (kind === 'cancelled') return { kind: 'ignore', reason: 'cancelled' };
  if (kind === 'refunded') return { kind: 'ignore', reason: 'refunded' };
  if (kind === 'completed') return { kind: 'ignore', reason: 'already_fulfilled' };
  if (kind === 'unpaid') return { kind: 'ignore', reason: 'not_paid' };
  if (!isPaid(order)) return { kind: 'ignore', reason: clean(order.payment_method).toLowerCase() === 'cod' ? 'cash_on_delivery' : 'not_paid' };

  const a = order.shipping;
  if (!a || !clean(a.address_1)) return { kind: 'ignore', reason: 'no_shipping_address' };
  const methods = (order.shipping_lines ?? []).filter((l) => clean(l.method_id).toLowerCase() !== 'local_pickup');
  const items = (order.line_items ?? []).filter((i) => i.quantity > 0);
  if (!methods.length || !items.length) return { kind: 'ignore', reason: 'no_shippable_items' }; // virtual/downloadable orders have no shipping line
  if (clean(a.country).toUpperCase() !== 'NG') return { kind: 'ignore', reason: 'country_not_supported' };
  if (!stateIsLagos(a.state)) return { kind: 'ignore', reason: 'outside_lagos' };

  const wanted = ctx.shippingMatch.trim().toLowerCase();
  const matches = (l: (typeof methods)[number]) => [l.method_id, l.method_title].some((v) => !!wanted && clean(v).toLowerCase().includes(wanted));
  if (ctx.mode === 'SWIFTSEND_SHIPPING_ONLY' && !methods.some(matches)) return { kind: 'ignore', reason: 'not_swiftsend_shipping' };

  const p = ctx.pickup;
  if (!p.address || p.lat == null || p.lng == null || !inLagos(p.lat, p.lng)) return { kind: 'fail', code: 'pickup_not_configured', message: 'Set the pickup address and location for this WooCommerce connection.' };

  const phone = [a.phone, order.billing?.phone].map(clean).find((x) => x.replace(/[^\d]/g, '').length >= 7) ?? '';
  if (!phone) return { kind: 'fail', code: 'missing_phone', message: 'The order has no usable customer phone number (needed by the rider).' };

  const addressText = [a.address_1, a.address_2, a.city, a.postcode].map(clean).filter(Boolean).join(', ');
  const zone = matchLagosZone(addressText);
  if (!zone) return { kind: 'fail', code: 'unmappable_address', message: 'The delivery address could not be located in Lagos (WooCommerce orders carry no coordinates and the address text matches no known zone).' };

  const weightKg = ctx.defaultWeightKg;
  if (!(weightKg >= 0.1 && weightKg <= 100)) return { kind: 'fail', code: 'invalid_weight', message: 'The default parcel weight for this connection must be between 0.1 and 100 kg.' };

  const receiver = [clean(a.first_name), clean(a.last_name)].filter(Boolean).join(' ') || [clean(order.billing?.first_name), clean(order.billing?.last_name)].filter(Boolean).join(' ') || 'Customer';
  const express = methods.some((l) => /express|urgent/i.test(`${clean(l.method_title)} ${clean(l.method_id)}`));
  const description = items.map((i) => `${i.quantity}x ${clean(i.name) || 'item'}`).join(', ').slice(0, 480) || 'WooCommerce order';
  const number = clean(order.number) || null;

  return {
    kind: 'create', orderNumber: number,
    input: {
      pickup: { address: p.address, lat: p.lat, lng: p.lng, zone: p.zone ?? undefined, contactName: p.contactName ?? undefined, contactPhone: p.contactPhone ?? undefined },
      dropoff: { address: addressText.slice(0, 300), lat: zone.lat, lng: zone.lng, zone: zone.name, contactName: receiver.slice(0, 120), contactPhone: phone.slice(0, 30) },
      package: { description, weightKg },
      express,
      externalReference: externalReferenceFor(ctx.siteKey, order.id), // unique per business: the same order can never produce two deliveries
      metadata: { adapter: 'woocommerce', site: ctx.siteKey, order_id: order.id, ...(number ? { order_number: number } : {}) },
    },
  };
}

// ---------------------------------------------------------------------------------------------
// SwiftSend status -> WooCommerce (the exact, deliberately small mapping)
// ---------------------------------------------------------------------------------------------
export type WooAction = 'dispatched' | 'delivered' | 'failed';

/**
 * WooCommerce has no shipment model, so only the states with an unambiguous meaning are written back:
 *   picked_up -> a customer-visible order note with the SwiftSend tracking number and link, plus tracking meta data (order stays "processing")
 *   delivered -> a customer-visible note and, if the connection allows it and the order is still "processing", the order becomes "completed"
 *   failed    -> a PRIVATE note for the merchant after pickup (no customer email, no status change)
 * in_transit / arrived_at_destination are NOT pushed: each note emails the customer and would be noise. Cancellations are never pushed:
 * a SwiftSend cancel must not silently cancel or refund the merchant's order.
 */
export const STATUS_TO_WOO: Record<string, WooAction | undefined> = { picked_up: 'dispatched', delivered: 'delivered', failed: 'failed' };

/** Monotonic progress so a late or duplicate update can never move the store backwards. */
export const STATUS_RANK: Record<string, number> = { picked_up: 1, delivered: 4, failed: 4 };

/** Note texts. They are also the idempotency marker (a note that already contains the text is never added again), so they are fixed strings. */
export const noteFor = (action: WooAction, trackingNumber: string, trackingUrl: string): { text: string; customer: boolean } => {
  if (action === 'dispatched') return { text: `Your order is on its way with SwiftSend. Tracking number ${trackingNumber}. Track it: ${trackingUrl}`, customer: true };
  if (action === 'delivered') return { text: `Your order was delivered by SwiftSend (tracking number ${trackingNumber}).`, customer: true };
  return { text: `SwiftSend could not complete the delivery (tracking number ${trackingNumber}). Please check the SwiftSend dashboard.`, customer: false };
};

export class WooCommerceAdapter implements EcommerceAdapter<WooOrder> {
  readonly provider = 'woocommerce';
  verifyInbound(req: InboundRequest, creds: AdapterCredentials): boolean {
    const h = req.headers['x-wc-webhook-signature'];
    return verifyWooSignature(creds.webhookSecret, req.rawBody, Array.isArray(h) ? h[0] : h);
  }
  parseOrder(body: unknown): WooOrder { return wooOrderSchema.parse(body); }
  toDeliveryRequest(order: WooOrder, ctx?: WooMappingContext): MerchantCreateDeliveryInput {
    if (!ctx) throw new Error('WooCommerce mapping needs the connection context');
    const r = mapOrder(order, ctx);
    if (r.kind !== 'create') throw new Error(r.kind === 'ignore' ? `order ignored: ${r.reason}` : r.message);
    return r.input;
  }
  toProviderUpdate(e: MerchantEventEnvelope): ProviderStatusUpdate | null {
    const a = STATUS_TO_WOO[e.data.status]; const ref = e.data.delivery.external_reference as string | undefined;
    if (!a || !ref?.startsWith('woocommerce:')) return null;
    return { externalReference: ref, state: a === 'dispatched' ? 'dispatched' : a === 'delivered' ? 'delivered' : 'failed', message: e.type, trackingNumber: e.data.delivery.tracking_number, trackingUrl: e.data.delivery.tracking_url };
  }
}
adapters.register(new WooCommerceAdapter());
