// Lagos location helpers shared by the e-commerce adapters (Shopify, WooCommerce). Pure: no database, no network.
import { LAGOS_ZONES } from '../../../constants/lagosZones';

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

