// WooCommerce needs NO platform-level app credentials (there is no central WooCommerce app): every store brings its own REST API keys, and every
// connection gets its own webhook secret. So the integration is always available; what protects the platform is the per-store SSRF guard
// (siteUrl.ts / wooClient.ts), not an on/off switch.
import { publicAppUrl } from '../../config/env';

/** order.created fires for orders that already arrive paid; order.updated for every later change (processing, cancelled, refunded, completed). */
export const WEBHOOK_TOPICS = ['order.created', 'order.updated'] as const;
export const ACCEPTED_TOPICS: readonly string[] = WEBHOOK_TOPICS;

/** The connection id is unguessable (uuid) and only ROUTES the request to the right secret; the HMAC is what authenticates it. */
export const webhookAddress = (connectionId: string) => `${publicAppUrl()}/api/integrations/woocommerce/webhooks/${connectionId}`;
