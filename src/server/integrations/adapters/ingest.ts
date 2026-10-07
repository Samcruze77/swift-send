// Generic order ingestion for any registered adapter: authenticate the platform's request, map the order, and create
// the delivery through the merchant facade as the business that owns the credentials. Adapters stay pure; this runner
// (and the facade) own all side effects, and the delivery engine never learns which platform an order came from.
import { HttpError, AuditMeta } from '../../http/errors';
import { createMerchantDelivery } from '../../modules/merchant/merchant.service';
import type { MerchantPrincipal } from '../../modules/merchant/apiKeys';
import { prisma } from '../../db/prisma';
import { AdapterCredentials, EcommerceAdapter, InboundRequest } from './EcommerceAdapter';

export async function ingestOrder(adapter: EcommerceAdapter<any>, principal: MerchantPrincipal, creds: AdapterCredentials, req: InboundRequest, meta: Partial<AuditMeta> = {}) {
  if (!adapter.verifyInbound(req, creds)) throw new HttpError(401, 'invalid_signature', 'Inbound request signature is invalid.');
  const order = adapter.parseOrder(JSON.parse(req.rawBody.toString('utf8')));
  const input = adapter.toDeliveryRequest(order);
  if (input.externalReference) {
    const existing = await prisma.delivery.findFirst({ where: { businessId: principal.businessId, externalReference: input.externalReference }, select: { id: true } });
    if (existing) return { duplicate: true as const, deliveryId: existing.id };
  }
  const d = await createMerchantDelivery(principal, input, meta);
  return { duplicate: false as const, deliveryId: d.id };
}
