// Request validation schemas of the public /v1 API. These are THE authoritative definitions: the route handlers parse with them and the
// OpenAPI document (src/server/openapi) is generated from them, so a change here changes both (and the drift test notices if the
// checked-in spec was not regenerated).
import { z } from 'zod';
import { listFiltersSchema } from '../deliveries/delivery.service';

/** GET /v1/deliveries query. `status` is a comma-separated list; `q`, `from`, `to`, `source`, `limit`, `cursor` come from the shared filter schema. */
export const v1ListDeliveriesQuery = listFiltersSchema.extend({ external_reference: z.string().max(100).optional() });

export const v1CancelBody = z.object({ reason: z.string().trim().max(300).optional() });

export const v1WebhookEndpointCreate = z.object({ url: z.string().max(500), events: z.array(z.string()).max(30).optional(), description: z.string().trim().max(200).optional() });
export const v1WebhookEndpointPatch = z.object({ url: z.string().max(500).optional(), events: z.array(z.string()).max(30).optional(), description: z.string().trim().max(200).nullable().optional(), active: z.boolean().optional() });

export const v1WebhookEventsQuery = z.object({ limit: z.coerce.number().int().min(1).max(100).default(25), cursor: z.string().optional(), delivery_id: z.string().optional(), type: z.string().optional() });
export const v1ReplayBody = z.object({ endpoint_id: z.string().optional() });
