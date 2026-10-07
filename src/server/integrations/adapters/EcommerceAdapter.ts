// E-commerce adapter architecture.
//
//   Shopify / WooCommerce / custom store  <-->  [Adapter]  <-->  merchant facade (modules/merchant)  <-->  delivery engine
//
// An adapter is a thin, PURE translation layer between ONE platform's vocabulary and SwiftSend's provider-neutral
// merchant model. It must not touch the database, the delivery engine, wallets, dispatch or payments, and the core
// engine imports nothing from this folder: adding Shopify = adding a class here + registering it, no engine change.
//
// What an adapter owns:
//   * authenticity of requests coming FROM the platform (HMAC schemes differ per platform)
//   * parsing/validating the platform's order payload
//   * mapping an order to a MerchantCreateDeliveryInput (pickup, dropoff, package, external reference)
//   * mapping SwiftSend webhook events back to the platform's fulfilment vocabulary
// What it does NOT own: money, state machine, dispatch, tenancy (the API key / principal decides the business).
import type { MerchantCreateDeliveryInput } from '../../modules/merchant/merchant.service';

export interface InboundRequest {
  headers: Record<string, string | string[] | undefined>;
  rawBody: Buffer;
}

/** Per-merchant credentials for one platform (stored encrypted by the integration layer in a later phase). */
export interface AdapterCredentials {
  webhookSecret?: string;
  [key: string]: unknown;
}

/** SwiftSend outbound webhook event as delivered to merchants (see modules/webhooks/outbound.ts). */
export interface MerchantEventEnvelope {
  id: string;
  type: string;
  created: string;
  data: { delivery: Record<string, any>; status: string; previous_status: string | null };
}

export type FulfilmentState = 'pending' | 'dispatched' | 'in_transit' | 'delivered' | 'cancelled' | 'failed' | 'returned';

export interface ProviderStatusUpdate {
  externalReference: string;
  state: FulfilmentState;
  message: string;
  trackingNumber?: string;
  trackingUrl?: string;
}

export interface EcommerceAdapter<TOrder = unknown> {
  /** 'custom' | 'shopify' | 'woocommerce' | ... */
  readonly provider: string;
  verifyInbound(req: InboundRequest, creds: AdapterCredentials): boolean;
  parseOrder(body: unknown): TOrder;
  /** `context` carries per-connection settings an adapter may need (for example Shopify pickup location and shipping-rate matching). */
  toDeliveryRequest(order: TOrder, context?: any): MerchantCreateDeliveryInput;
  toProviderUpdate(event: MerchantEventEnvelope): ProviderStatusUpdate | null;
}

export class AdapterRegistry {
  private adapters = new Map<string, EcommerceAdapter<any>>();
  register(a: EcommerceAdapter<any>) { this.adapters.set(a.provider, a); return this; }
  get(provider: string): EcommerceAdapter<any> | undefined { return this.adapters.get(provider); }
  list(): string[] { return [...this.adapters.keys()]; }
}

export const adapters = new AdapterRegistry();
