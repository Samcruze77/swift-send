// Shopify adapter: a PURE translation layer (no database, no network). It implements the shared EcommerceAdapter contract and adds the
// Shopify-specific order logic: which orders are eligible, how an order becomes a SwiftSend delivery request, and which SwiftSend status
// changes may be pushed back to Shopify. The delivery engine, wallet, dispatch and state machine know nothing about Shopify.
import { z } from 'zod';
import { LAGOS_ZONES } from '../../../constants/lagosZones';
import { adapters, AdapterCredentials, EcommerceAdapter, InboundRequest, MerchantEventEnvelope, ProviderStatusUpdate } from '../adapters/EcommerceAdapter';
import type { MerchantCreateDeliveryInput } from '../../modules/merchant/merchant.service';
import { verifyWebhookHmac } from './hmac';

// ---------------------------------------------------------------------------------------------
// Order payload (only the fields we use; everything else Shopify sends is ignored)
// ---------------------------------------------------------------------------------------------
const nullableStr = z.string().nullable().optional();
const addressSchema = z.object({
  name: nullableStr, first_name: nullableStr, last_name: nullableStr, company: nullableStr,
  address1: nullableStr, address2: nullableStr, city: nullableStr, province: nullableStr, zip: nullableStr, country_code: nullableStr, phone: nullableStr,
  latitude: z.number().nullable().optional(), longitude: z.number().nullable().optional(),
});
export const shopifyOrderSchema = z.object({
  id: z.union([z.number().int().positive(), z.string().regex(/^\d{1,20}$/)]).transform(String),
  name: nullableStr,
  financial_status: z.string().nullable().optional(),
  fulfillment_status: z.string().nullable().optional(),
  cancelled_at: nullableStr,
  test: z.boolean().optional(),
  phone: nullableStr,
  note: nullableStr,
  customer: z.object({ first_name: nullableStr, last_name: nullableStr, phone: nullableStr }).nullable().optional(),
  shipping_address: addressSchema.nullable().optional(),
  shipping_lines: z.array(z.object({ code: nullableStr, title: nullableStr, source: nullableStr })).optional(),
  line_items: z.array(z.object({ title: nullableStr, name: nullableStr, quantity: z.number().int().min(0).max(100000), grams: z.number().min(0).optional(), requires_shipping: z.boolean().optional() })).optional(),
});
export type ShopifyOrder = z.infer<typeof shopifyOrderSchema>;

/** Settings of a connection that influence mapping (a subset of ShopifyConnection). */
export interface ShopifyMappingContext {
  shopDomain: string;
  mode: 'SWIFTSEND_SHIPPING_ONLY' | 'ALL_PAID';
  shippingMatch: string;
  pickup: { address: string | null; lat: number | null; lng: number | null; zone: string | null; contactName: string | null; contactPhone: string | null };
}

export type MappingResult =
  | { kind: 'create'; input: MerchantCreateDeliveryInput; orderName: string | null }
  | { kind: 'ignore'; reason: IgnoreReason }
  | { kind: 'fail'; code: FailCode; message: string };

export type IgnoreReason = 'not_paid' | 'cancelled' | 'already_fulfilled' | 'no_shipping_address' | 'no_shippable_items' | 'country_not_supported' | 'not_swiftsend_shipping';
export type FailCode = 'pickup_not_configured' | 'missing_phone' | 'unmappable_address' | 'invalid_weight';

// ---------------------------------------------------------------------------------------------
// Lagos location resolution. Shopify gives coordinates only when the address was geocoded (often null), and SwiftSend has no geocoder, so:
//   1. use the order's coordinates if they fall inside the Lagos service box;
//   2. otherwise match the address text to a known SwiftSend zone and use the zone centre;
//   3. otherwise the order is NOT guessed: it is flagged for a person (code unmappable_address).
// ---------------------------------------------------------------------------------------------
const LAGOS_BOX = { minLat: 6.3, maxLat: 6.8, minLng: 2.9, maxLng: 3.75 };
export const inLagos = (lat: number, lng: number) => lat >= LAGOS_BOX.minLat && lat <= LAGOS_BOX.maxLat && lng >= LAGOS_BOX.minLng && lng <= LAGOS_BOX.maxLng;
const norm = (s: string) => ` ${s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()} `;

const ZONE_ALIASES: Array<{ zone: (typeof LAGOS_ZONES)[number]; aliases: string[] }> = LAGOS_ZONES
  .filter((z) => !/bridge/i.test(z.name)) // bridges are not delivery destinations
  .map((zone) => ({ zone, aliases: [...new Set([zone.name, ...zone.name.split(/[()/]/)].map((a) => a.trim()).filter((a) => a.length >= 2).map(norm))] }));

export function matchLagosZone(text: string): (typeof LAGOS_ZONES)[number] | null {
  const hay = norm(text);
  let best: { zone: (typeof LAGOS_ZONES)[number]; len: number } | null = null;
  for (const { zone, aliases } of ZONE_ALIASES) for (const a of aliases) if (hay.includes(a) && (!best || a.length > best.len)) best = { zone, len: a.length };
  return best?.zone ?? null;
}

// ---------------------------------------------------------------------------------------------
// Order -> delivery
// ---------------------------------------------------------------------------------------------
const clean = (s: string | null | undefined) => (s ?? '').trim();
const phoneOf = (o: ShopifyOrder) => [o.shipping_address?.phone, o.phone, o.customer?.phone].map(clean).find((p) => p.replace(/[^\d]/g, '').length >= 7) ?? '';

export function externalReferenceFor(shop: string, orderId: string): string { return `shopify:${shop}:${orderId}`; }

export function mapOrder(order: ShopifyOrder, ctx: ShopifyMappingContext): MappingResult {
  if (order.cancelled_at) return { kind: 'ignore', reason: 'cancelled' };
  if ((order.financial_status ?? '').toLowerCase() !== 'paid') return { kind: 'ignore', reason: 'not_paid' }; // COD / pending / refunded orders are not supported
  if (order.fulfillment_status && order.fulfillment_status.toLowerCase() === 'fulfilled') return { kind: 'ignore', reason: 'already_fulfilled' };
  const a = order.shipping_address;
  if (!a || !clean(a.address1)) return { kind: 'ignore', reason: 'no_shipping_address' };
  if (clean(a.country_code).toUpperCase() !== 'NG') return { kind: 'ignore', reason: 'country_not_supported' };
  const items = (order.line_items ?? []).filter((i) => i.quantity > 0 && i.requires_shipping !== false);
  if (!items.length) return { kind: 'ignore', reason: 'no_shippable_items' };

  const shipping = order.shipping_lines ?? [];
  const wanted = ctx.shippingMatch.trim().toLowerCase();
  const matches = (l: (typeof shipping)[number]) => [l.code, l.title, l.source].some((v) => !!wanted && clean(v).toLowerCase().includes(wanted));
  if (ctx.mode === 'SWIFTSEND_SHIPPING_ONLY' && !shipping.some(matches)) return { kind: 'ignore', reason: 'not_swiftsend_shipping' };

  const p = ctx.pickup;
  if (!p.address || p.lat == null || p.lng == null || !inLagos(p.lat, p.lng)) return { kind: 'fail', code: 'pickup_not_configured', message: 'Set the pickup address and location for this Shopify connection.' };

  const phone = phoneOf(order);
  if (!phone) return { kind: 'fail', code: 'missing_phone', message: 'The order has no usable customer phone number (needed by the rider).' };

  const addressText = [a.address1, a.address2, a.city, a.province, a.zip].map(clean).filter(Boolean).join(', ');
  let lat: number | null = null, lng: number | null = null, zone: string | undefined;
  if (typeof a.latitude === 'number' && typeof a.longitude === 'number' && inLagos(a.latitude, a.longitude)) { lat = a.latitude; lng = a.longitude; }
  const matched = matchLagosZone(addressText);
  if (lat == null && matched) { lat = matched.lat; lng = matched.lng; }
  if (matched) zone = matched.name;
  if (lat == null || lng == null) return { kind: 'fail', code: 'unmappable_address', message: 'The delivery address could not be located in Lagos (no usable coordinates and no known zone in the address text).' };

  const grams = items.reduce((s, i) => s + (i.grams && i.grams > 0 ? i.grams : 500) * i.quantity, 0);
  const weightKg = Math.max(0.1, Math.round(grams / 10) / 100);
  if (weightKg > 100) return { kind: 'fail', code: 'invalid_weight', message: 'The order weighs more than the 100 kg SwiftSend limit.' };

  const receiver = clean(a.name) || [clean(a.first_name), clean(a.last_name)].filter(Boolean).join(' ') || [clean(order.customer?.first_name), clean(order.customer?.last_name)].filter(Boolean).join(' ') || 'Customer';
  const express = shipping.some((l) => /express|urgent/i.test(`${clean(l.title)} ${clean(l.code)}`));
  const description = items.map((i) => `${i.quantity}x ${clean(i.title) || clean(i.name) || 'item'}`).join(', ').slice(0, 480) || 'Shopify order';

  return {
    kind: 'create', orderName: order.name ?? null,
    input: {
      pickup: { address: p.address, lat: p.lat, lng: p.lng, zone: p.zone ?? undefined, contactName: p.contactName ?? undefined, contactPhone: p.contactPhone ?? undefined },
      dropoff: { address: addressText.slice(0, 300), lat, lng, zone, contactName: receiver.slice(0, 120), contactPhone: phone.slice(0, 30) },
      package: { description, weightKg },
      express,
      externalReference: externalReferenceFor(ctx.shopDomain, order.id), // unique per business: the same order can never produce two deliveries
      metadata: { adapter: 'shopify', shop: ctx.shopDomain, order_id: order.id, ...(order.name ? { order_name: order.name } : {}), ...(order.test ? { test_order: true } : {}) },
    },
  };
}

// ---------------------------------------------------------------------------------------------
// SwiftSend status -> Shopify (the exact, deliberately small mapping)
// ---------------------------------------------------------------------------------------------
export type ShopifyEventStatus = 'in_transit' | 'out_for_delivery' | 'delivered' | 'failure';
export type ShopifyAction = { kind: 'fulfill' } | { kind: 'event'; status: ShopifyEventStatus };

/**
 * Only states with an unambiguous Shopify meaning are pushed:
 *   picked_up              -> create the fulfilment (order becomes fulfilled) with SwiftSend tracking number + URL, customer notified by Shopify
 *   in_transit             -> fulfilment event IN_TRANSIT
 *   arrived_at_destination -> fulfilment event OUT_FOR_DELIVERY
 *   delivered              -> fulfilment event DELIVERED
 *   failed (after pickup)  -> fulfilment event FAILURE
 * Everything else (searching, assigned, accepted, arrived_at_pickup, cancelled, returned, disputed, ...) is NOT pushed: Shopify has no
 * faithful equivalent, and a SwiftSend cancellation must not silently cancel or refund the merchant's order.
 */
export const STATUS_TO_SHOPIFY: Record<string, ShopifyAction | undefined> = {
  picked_up: { kind: 'fulfill' },
  in_transit: { kind: 'event', status: 'in_transit' },
  arrived_at_destination: { kind: 'event', status: 'out_for_delivery' },
  delivered: { kind: 'event', status: 'delivered' },
  failed: { kind: 'event', status: 'failure' },
};

/** Monotonic progress so a late or duplicate update can never move Shopify backwards. */
export const STATUS_RANK: Record<string, number> = { picked_up: 1, in_transit: 2, arrived_at_destination: 3, delivered: 4, failed: 4 };

// ---------------------------------------------------------------------------------------------
// EcommerceAdapter implementation (registers 'shopify' next to 'custom')
// ---------------------------------------------------------------------------------------------
export class ShopifyAdapter implements EcommerceAdapter<ShopifyOrder> {
  readonly provider = 'shopify';
  verifyInbound(req: InboundRequest, creds: AdapterCredentials): boolean {
    const h = req.headers['x-shopify-hmac-sha256'];
    return verifyWebhookHmac(creds.webhookSecret, req.rawBody, Array.isArray(h) ? h[0] : h);
  }
  parseOrder(body: unknown): ShopifyOrder { return shopifyOrderSchema.parse(body); }
  toDeliveryRequest(order: ShopifyOrder, ctx?: ShopifyMappingContext): MerchantCreateDeliveryInput {
    if (!ctx) throw new Error('Shopify mapping needs the connection context');
    const r = mapOrder(order, ctx);
    if (r.kind !== 'create') throw new Error(r.kind === 'ignore' ? `order ignored: ${r.reason}` : r.message);
    return r.input;
  }
  toProviderUpdate(e: MerchantEventEnvelope): ProviderStatusUpdate | null {
    const a = STATUS_TO_SHOPIFY[e.data.status]; const ref = e.data.delivery.external_reference as string | undefined;
    if (!a || !ref?.startsWith('shopify:')) return null;
    return { externalReference: ref, state: a.kind === 'fulfill' ? 'dispatched' : a.status === 'delivered' ? 'delivered' : a.status === 'failure' ? 'failed' : 'in_transit', message: e.type, trackingNumber: e.data.delivery.tracking_number, trackingUrl: e.data.delivery.tracking_url };
  }
}
adapters.register(new ShopifyAdapter());
