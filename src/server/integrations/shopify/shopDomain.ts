// A shop is identified by its permanent myshopify domain. The domain is attacker-influenced input (a query parameter, a request header),
// and it is used to build outbound URLs, so it is validated against the exact Shopify format BEFORE anything else happens with it.
// This is also the SSRF guard for every call we make to Shopify: we can only ever call <name>.myshopify.com.
const SHOP_RE = /^[a-z0-9][a-z0-9-]{0,58}[a-z0-9]\.myshopify\.com$/;

export function isValidShopDomain(s: unknown): s is string {
  return typeof s === 'string' && s.length <= 80 && SHOP_RE.test(s);
}

/** Accepts "my-shop", "my-shop.myshopify.com" or "https://my-shop.myshopify.com/admin"; returns the canonical domain or null. */
export function normalizeShop(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  let s = input.trim().toLowerCase();
  if (!s || s.length > 200) return null;
  s = s.replace(/^https?:\/\//, '').split(/[/?#]/)[0];
  if (/^[a-z0-9][a-z0-9-]{0,58}[a-z0-9]$/.test(s)) s = `${s}.myshopify.com`;
  return isValidShopDomain(s) ? s : null;
}
