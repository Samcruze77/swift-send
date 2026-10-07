// Route inventory guard. Enumerates EVERY route registered on the Express app and requires each one to be
// explicitly classified. Anything not on the PUBLIC list must reject an anonymous request with 401.
// Adding a new route without deciding its access level makes this test fail.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness, Harness } from './harness';

let h: Harness;
before(async () => { h = await startHarness(); });
after(async () => { await h.stop(); });

// Deliberately public. Reason in the comment; everything else must be authenticated.
const PUBLIC: Record<string, string> = {
  'GET /health': 'liveness probe, reveals only UP/DOWN',
  'GET /api/health': 'liveness probe, reveals only UP/DOWN',
  'POST /api/auth/signup': 'registration (CUSTOMER/BUSINESS_OWNER/RIDER only)',
  'POST /api/auth/login': 'login (rate limited)',
  'POST /api/auth/refresh': 'authenticated by the refresh token itself',
  'POST /api/auth/logout': 'revokes the presented refresh token',
  'POST /api/auth/forgot-password': 'password reset request (rate limited, non-enumerating)',
  'POST /api/auth/reset-password': 'authenticated by single-use reset token',
  'POST /api/auth/verify-email': 'authenticated by verification token/OTP (attempt limited)',
  'POST /api/auth/google': 'authenticated by Google ID token; disabled unless configured',
  'POST /api/pricing/quote': 'public price estimator (rate limited)',
  'GET /api/pricing/rules': 'public tariff information',
  'GET /api/pricing/zones': 'public service zones',
  'GET /api/track/:code': 'recipient tracking link; 32-bit code, rate limited, minimal data',
  'POST /api/webhooks/:provider': 'authenticated by the provider signature over the raw body',
  'POST /api/integrations/shopify/webhooks': 'authenticated by Shopify\'s HMAC over the raw body (X-Shopify-Hmac-Sha256), checked before parsing',
  'GET /api/integrations/shopify/callback': 'OAuth redirect; authenticated by Shopify\'s query HMAC plus a single-use state bound to the starting business',
  'POST /api/integrations/woocommerce/webhooks/:connectionId': 'authenticated by the per-connection WooCommerce HMAC (X-WC-Webhook-Signature) over the raw body, checked before parsing; unknown/inactive ids are a plain 401',
  'GET /openapi/v1.json': 'static OpenAPI description of the public /v1 contract; contains no secrets or internal endpoints',
  'GET /metrics': 'bearer METRICS_TOKEN, disabled in production if unset',
  'GET /api/metrics': 'bearer METRICS_TOKEN, disabled in production if unset',
};

type Route = { method: string; path: string };

function pathOf(layer: any): string {
  const src: string = layer.regexp?.source ?? '';
  return src.replace('^', '').replace('\\/?(?=\\/|$)', '').replace(/\\\//g, '/').replace(/\\\./g, '.').replace(/\$$/, '');
}

function walk(stack: any[], prefix = ''): Route[] {
  const out: Route[] = [];
  for (const layer of stack) {
    if (layer.route) {
      const paths: string[] = Array.isArray(layer.route.path) ? layer.route.path : [layer.route.path];
      for (const p of paths) for (const m of Object.keys(layer.route.methods)) out.push({ method: m.toUpperCase(), path: (prefix + p).replace(/\/$/, '') || '/' });
    } else if (layer.name === 'router' && layer.handle?.stack) {
      out.push(...walk(layer.handle.stack, prefix + pathOf(layer)));
    }
  }
  return out;
}

describe('Route inventory', () => {
  it('every registered route is classified; all non-public routes reject anonymous callers', async () => {
    const { createApp } = await import('../app');
    const app: any = createApp();
    const routes = walk(app._router.stack).filter((r) => r.path.startsWith('/api') || r.path.startsWith('/v1') || r.path.startsWith('/openapi') || r.path === '/health' || r.path === '/metrics');
    assert.ok(routes.length >= 40, `expected a full route table, found ${routes.length}`);

    const table: string[] = [];
    const seen = new Set<string>();
    for (const r of routes) {
      const key = `${r.method} ${r.path}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const isPublic = key in PUBLIC;
      const probe = r.path.replace(/:[A-Za-z]+/g, 'x');
      const res = await h.call(r.method, probe, { body: r.method === 'GET' ? undefined : {} });
      if (!isPublic) {
        assert.equal(res.status, 401, `UNPROTECTED ROUTE: ${key} answered ${res.status} to an anonymous caller`);
      }
      table.push(`${isPublic ? 'PUBLIC       ' : 'AUTH-REQUIRED'}  ${key.padEnd(52)} anonymous -> ${res.status}`);
    }
    // every classification entry must correspond to a real route (no stale allowlist entries)
    for (const k of Object.keys(PUBLIC)) assert.ok(seen.has(k), `allowlist entry has no matching route: ${k}`);
    console.log('\n' + table.sort().join('\n'));
  });
});
