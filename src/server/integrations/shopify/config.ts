// Shopify app configuration (environment). The integration is OFF unless SHOPIFY_API_KEY and SHOPIFY_API_SECRET are set.
//   SHOPIFY_API_KEY / SHOPIFY_API_SECRET   the SwiftSend app's client id and client secret (Partner dashboard). The secret verifies
//                                          webhooks and OAuth redirects. It is never stored in the database or returned by any API.
//   SHOPIFY_SCOPES                         scopes requested at install (default below)
//   SHOPIFY_API_VERSION                    Admin API version used for every call (default below; verify against Shopify's supported versions)
//   SHOPIFY_TEST_BASE_URL                  TEST ONLY: send Admin API/OAuth calls to a local stand-in instead of https://<shop>. Refused in production.
import { isProduction, publicAppUrl } from '../../config/env';
import { isValidShopDomain } from './shopDomain';

export const DEFAULT_SCOPES = 'read_orders,read_merchant_managed_fulfillment_orders,write_merchant_managed_fulfillment_orders';
export const DEFAULT_API_VERSION = '2026-07';
export const WEBHOOK_TOPICS = ['orders/paid', 'orders/cancelled', 'app/uninstalled'] as const;
/** Topics we accept (registered ones plus the mandatory privacy topics Shopify sends to every app). */
export const ACCEPTED_TOPICS = [...WEBHOOK_TOPICS, 'customers/data_request', 'customers/redact', 'shop/redact'] as const;

export interface ShopifyConfig { apiKey: string; apiSecret: string; scopes: string; apiVersion: string }

export const shopifyEnabled = (): boolean => !!process.env.SHOPIFY_API_KEY && !!process.env.SHOPIFY_API_SECRET;

export function shopifyConfig(): ShopifyConfig {
  const apiKey = process.env.SHOPIFY_API_KEY; const apiSecret = process.env.SHOPIFY_API_SECRET;
  if (!apiKey || !apiSecret) throw new ShopifyNotConfigured();
  return { apiKey, apiSecret, scopes: process.env.SHOPIFY_SCOPES || DEFAULT_SCOPES, apiVersion: process.env.SHOPIFY_API_VERSION || DEFAULT_API_VERSION };
}

export class ShopifyNotConfigured extends Error { constructor() { super('Shopify integration is not configured on this server.'); this.name = 'ShopifyNotConfigured'; } }

/** Base URL for a shop. ONLY ever https://<validated myshopify domain> (or the test stand-in, never in production). */
export function shopBaseUrl(shop: string): string {
  if (!isValidShopDomain(shop)) throw new Error('invalid shop domain');
  const test = process.env.SHOPIFY_TEST_BASE_URL;
  if (test && !isProduction()) return test.replace(/\/$/, '');
  return `https://${shop}`;
}

export const callbackUrl = () => `${publicAppUrl()}/api/integrations/shopify/callback`;
export const webhookAddress = () => `${publicAppUrl()}/api/integrations/shopify/webhooks`;
