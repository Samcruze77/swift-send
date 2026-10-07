// Reference adapter for custom storefronts that send a simple JSON order and sign it with SwiftSend's own scheme
// (X-SwiftSend-Signature = t=<unix>,v1=<HMAC-SHA256(secret, t.body)>, see integrations/webhookSignature.ts).
// It doubles as the template for platform adapters: Shopify/WooCommerce implement the same four methods with their
// own payload shapes and signature schemes.
import { z } from 'zod';
import { SIGNATURE_HEADER, verifyWebhook } from '../webhookSignature';
import { AdapterCredentials, EcommerceAdapter, InboundRequest, MerchantEventEnvelope, ProviderStatusUpdate, adapters } from './EcommerceAdapter';
import type { MerchantCreateDeliveryInput } from '../../modules/merchant/merchant.service';

const orderSchema = z.object({
  order_id: z.string().min(1).max(100),
  express: z.boolean().optional(),
  pickup: z.object({ address: z.string().min(3), lat: z.number(), lng: z.number(), contact_name: z.string().optional(), contact_phone: z.string().optional() }),
  customer: z.object({ name: z.string().min(1), phone: z.string().min(5), address: z.string().min(3), lat: z.number(), lng: z.number() }),
  items: z.array(z.object({ name: z.string().min(1), quantity: z.number().int().positive(), weight_kg: z.number().positive().optional() })).min(1),
});
export type CustomStoreOrder = z.infer<typeof orderSchema>;

const STATE: Record<string, ProviderStatusUpdate['state'] | undefined> = {
  paid: 'pending', rider_assigned: 'dispatched', rider_accepted: 'dispatched', picked_up: 'in_transit', in_transit: 'in_transit',
  delivered: 'delivered', cancelled: 'cancelled', failed: 'failed', returned: 'returned',
};

export class CustomStoreAdapter implements EcommerceAdapter<CustomStoreOrder> {
  readonly provider = 'custom';

  verifyInbound(req: InboundRequest, creds: AdapterCredentials): boolean {
    const sig = req.headers[SIGNATURE_HEADER];
    return !!creds.webhookSecret && verifyWebhook(creds.webhookSecret, req.rawBody.toString('utf8'), Array.isArray(sig) ? sig[0] : sig);
  }

  parseOrder(body: unknown): CustomStoreOrder {
    return orderSchema.parse(body);
  }

  toDeliveryRequest(o: CustomStoreOrder): MerchantCreateDeliveryInput {
    const weight = Math.max(0.1, o.items.reduce((s, i) => s + (i.weight_kg ?? 0.5) * i.quantity, 0));
    return {
      pickup: { address: o.pickup.address, lat: o.pickup.lat, lng: o.pickup.lng, contactName: o.pickup.contact_name, contactPhone: o.pickup.contact_phone },
      dropoff: { address: o.customer.address, lat: o.customer.lat, lng: o.customer.lng, contactName: o.customer.name, contactPhone: o.customer.phone },
      package: { description: o.items.map((i) => `${i.quantity}x ${i.name}`).join(', ').slice(0, 480), weightKg: Math.round(weight * 100) / 100 },
      express: o.express,
      externalReference: o.order_id, // idempotent per store order: the same order can never create two deliveries
      metadata: { adapter: 'custom' },
    };
  }

  toProviderUpdate(e: MerchantEventEnvelope): ProviderStatusUpdate | null {
    const state = STATE[e.data.status];
    const ref = e.data.delivery.external_reference;
    if (!state || !ref) return null;
    return { externalReference: ref, state, message: e.type, trackingNumber: e.data.delivery.tracking_number, trackingUrl: e.data.delivery.tracking_url };
  }
}

adapters.register(new CustomStoreAdapter());
