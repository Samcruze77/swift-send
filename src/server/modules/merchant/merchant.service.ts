// Merchant facade over the delivery engine. This is the ONE seam that external integrations use:
//   * the public /v1 REST API calls it,
//   * e-commerce adapters (Shopify, WooCommerce, custom stores) call it,
// so the core delivery engine never learns about any particular store platform.
//
// Tenancy: every function takes a MerchantPrincipal (derived from an authenticated API key). The business is never
// taken from request data; the acting identity is the business owner, so the delivery engine applies exactly the
// same ownership scoping, state machine and wallet rules as for the web app.
import { z } from 'zod';
import type { PackageCategory } from '@prisma/client';
import { HttpError, AuditMeta } from '../../http/errors';
import { prisma } from '../../db/prisma';
import { cancelByMerchant, createDelivery, createQuote, getDelivery, getTracking, listDeliveries, type CreateDeliveryInput, type ListFilters } from '../deliveries/delivery.service';
import type { MerchantPrincipal } from './apiKeys';

/** Provider-neutral request to create a delivery. Adapters map their platform's order into this. */
export interface MerchantCreateDeliveryInput {
  pickup: { address: string; lat: number; lng: number; zone?: string; landmark?: string; contactName?: string; contactPhone?: string };
  dropoff: { address: string; lat: number; lng: number; zone?: string; landmark?: string; contactName: string; contactPhone: string };
  package: { description: string; weightKg: number; category?: PackageCategory; fragile?: boolean };
  express?: boolean;
  quoteId?: string;
  externalReference?: string;
  metadata?: Record<string, string | number | boolean>;
  branchId?: string;
}

const CATEGORIES = ['documents', 'electronics', 'food_perishable', 'fashion_apparel', 'healthcare_pharma', 'heavy_parcel', 'luxury_valuables', 'general_merchandise'] as const;
const str = (max: number) => z.string().trim().max(max);
const point = z.object({ lat: z.coerce.number().min(-90).max(90), lng: z.coerce.number().min(-180).max(180) });

export const merchantDeliverySchema = z.object({
  pickup: point.extend({ address: str(300).min(3), zone: str(100).optional(), landmark: str(200).optional(), contact_name: str(120).optional(), contact_phone: str(30).optional() }),
  dropoff: point.extend({ address: str(300).min(3), zone: str(100).optional(), landmark: str(200).optional(), contact_name: str(120).min(1), contact_phone: str(30).min(5) }),
  package: z.object({ description: str(500).min(1), weight_kg: z.coerce.number().positive().max(100), category: z.enum(CATEGORIES).optional(), fragile: z.boolean().optional() }),
  express: z.boolean().optional(),
  quote_id: z.string().uuid().optional(),
  external_reference: str(100).min(1).optional(),
  metadata: z.record(z.string().max(40), z.union([z.string().max(300), z.number(), z.boolean()])).refine((m) => Object.keys(m).length <= 20 && JSON.stringify(m).length <= 2048, 'metadata is limited to 20 keys / 2 KB').optional(),
  branch_id: z.string().uuid().optional(),
});

export const merchantQuoteSchema = z.object({
  pickup: point.extend({ zone: str(100).optional() }),
  dropoff: point.extend({ zone: str(100).optional() }),
  weight_kg: z.coerce.number().positive().max(100).default(1),
  express: z.boolean().optional(),
});

export function parseMerchantDelivery(body: unknown): MerchantCreateDeliveryInput {
  const b = merchantDeliverySchema.parse(body);
  return {
    pickup: { address: b.pickup.address, lat: b.pickup.lat, lng: b.pickup.lng, zone: b.pickup.zone, landmark: b.pickup.landmark, contactName: b.pickup.contact_name, contactPhone: b.pickup.contact_phone },
    dropoff: { address: b.dropoff.address, lat: b.dropoff.lat, lng: b.dropoff.lng, zone: b.dropoff.zone, landmark: b.dropoff.landmark, contactName: b.dropoff.contact_name, contactPhone: b.dropoff.contact_phone },
    package: { description: b.package.description, weightKg: b.package.weight_kg, category: b.package.category?.toUpperCase() as PackageCategory | undefined, fragile: b.package.fragile },
    express: b.express, quoteId: b.quote_id, externalReference: b.external_reference, metadata: b.metadata, branchId: b.branch_id,
  };
}

const toEngineInput = (i: MerchantCreateDeliveryInput): CreateDeliveryInput => ({
  pickupAddress: i.pickup.address, pickupZoneHint: i.pickup.zone, pickupLandmark: i.pickup.landmark, pickupLat: i.pickup.lat, pickupLng: i.pickup.lng,
  pickupSenderName: i.pickup.contactName, pickupSenderPhone: i.pickup.contactPhone,
  dropoffAddress: i.dropoff.address, dropoffZoneHint: i.dropoff.zone, dropoffLandmark: i.dropoff.landmark, dropoffLat: i.dropoff.lat, dropoffLng: i.dropoff.lng,
  dropoffReceiverName: i.dropoff.contactName, dropoffReceiverPhone: i.dropoff.contactPhone,
  category: i.package.category ?? 'GENERAL_MERCHANDISE', description: i.package.description, weightKg: i.package.weightKg,
  isFragile: i.package.fragile ?? false, isExpress: i.express ?? false,
  paymentMethod: 'WALLET', // API deliveries are charged to the business wallet
  quoteId: i.quoteId, branchId: i.branchId, source: 'API', externalReference: i.externalReference, metadata: i.metadata,
});

export async function merchantAccount(p: MerchantPrincipal) {
  const business = await prisma.business.findUniqueOrThrow({ where: { id: p.businessId } });
  const wallet = await prisma.wallet.findFirst({ where: { businessId: p.businessId } });
  return {
    object: 'account', id: business.id, business_name: business.businessName, email: business.contactEmail, verification_status: business.verificationStatus.toLowerCase(),
    wallet: { currency: 'NGN', balance: wallet?.balanceNgn.toNumber() ?? 0, held_in_escrow: wallet?.escrowLockedNgn.toNumber() ?? 0 },
    api_key: { id: p.apiKeyId, scopes: p.scopes },
  };
}

export async function merchantQuote(p: MerchantPrincipal, body: unknown) {
  const b = merchantQuoteSchema.parse(body);
  const { quote, fare, pickupZone, dropoffZone } = await createQuote(p.actor, {
    pickupLat: b.pickup.lat, pickupLng: b.pickup.lng, pickupZoneHint: b.pickup.zone, dropoffLat: b.dropoff.lat, dropoffLng: b.dropoff.lng, dropoffZoneHint: b.dropoff.zone,
    weightKg: b.weight_kg, isExpress: b.express ?? false,
  });
  return {
    object: 'quote', id: quote.id, expires_at: quote.expiresAt.toISOString(), currency: 'NGN', total: fare.totalFareNgn,
    pickup_zone: pickupZone.name, dropoff_zone: dropoffZone.name, distance_km: fare.distanceKm, estimated_minutes: fare.estimatedMinutes,
    breakdown: { base_fare: fare.baseFareNgn, distance_fare: fare.distanceFareNgn, weight_surcharge: fare.weightSurchargeNgn, bridge_toll: fare.bridgeTollSurchargeNgn, express_surcharge: fare.expressSurchargeNgn, surge_multiplier: fare.surgeMultiplier },
  };
}

export async function createMerchantDelivery(p: MerchantPrincipal, input: MerchantCreateDeliveryInput, meta: Partial<AuditMeta>) {
  const out = await createDelivery(p.actor, toEngineInput(input), meta);
  return out.delivery;
}

export const getMerchantDelivery = (p: MerchantPrincipal, id: string) => getDelivery(p.actor, id);
export const getMerchantTracking = (p: MerchantPrincipal, id: string) => getTracking(p.actor, id);
export async function listMerchantDeliveries(p: MerchantPrincipal, f: ListFilters) { return listDeliveries(p.actor, f); }
export async function cancelMerchantDelivery(p: MerchantPrincipal, id: string, reason: string | undefined, meta: Partial<AuditMeta>) {
  return cancelByMerchant(p.actor, id, reason, meta);
}

export { HttpError };
