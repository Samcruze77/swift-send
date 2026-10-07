// LOCAL STAND-IN for the parts of Shopify that SwiftSend uses. It is NOT Shopify: it implements the documented request/response shapes of
//   POST /admin/oauth/access_token                    (authorization-code exchange)
//   POST|GET|DELETE /admin/api/<ver>/webhooks[/id].json
//   GET  /admin/api/<ver>/orders/<id>/fulfillment_orders.json
//   POST /admin/api/<ver>/fulfillments.json            (create fulfilment from fulfilment orders, with tracking_info)
//   GET  /admin/api/<ver>/orders/<id>/fulfillments.json
//   POST /admin/api/<ver>/fulfillments/<id>/events.json
// plus a leaky-bucket header, per-shop tokens, and fault injection (429 + Retry-After, 5xx, revoked tokens), so the integration's contract,
// rate-limit handling, retries and recovery can be tested without a store. It also SIGNS webhooks and OAuth redirects exactly the way
// Shopify documents (base64 HMAC-SHA256 of the raw body; hex HMAC-SHA256 of the sorted query string) so the verification code is exercised
// against an independent implementation of the scheme.
//
// Nothing here proves behaviour against real Shopify: that needs a development store (see docs/SHOPIFY.md).
import http from 'http';
import crypto from 'crypto';
import { fileURLToPath } from 'url';

export function createShopifySandbox({ port = 0, apiSecret = 'shpss_sandbox_secret', apiKey = 'sandbox_api_key' } = {}) {
  const codes = new Map(); // code -> { shop, scope }
  const tokens = new Map(); // token -> { shop, revoked }
  const shops = new Map(); // shop -> { orders: Map, webhooks: Map, fulfillments: Map }
  const calls = [];
  const faults = []; // { match: RegExp on "METHOD path", status, retryAfter?, remaining }
  let nextId = 5_000_000;
  let base = '';

  const shop = (s) => { if (!shops.has(s)) shops.set(s, { orders: new Map(), webhooks: new Map(), fulfillments: new Map() }); return shops.get(s); };
  const id = () => ++nextId;

  const json = (res, status, body, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(body === undefined ? '' : JSON.stringify(body)); };

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString();
      let body = null; try { body = raw ? JSON.parse(raw) : null; } catch { /* */ }
      const url = new URL(req.url, 'http://x');
      const route = `${req.method} ${url.pathname}`;
      const token = req.headers['x-shopify-access-token'];
      calls.push({ method: req.method, path: url.pathname, query: url.search, token, body, at: Date.now() });

      // ---- OAuth token exchange
      if (route === 'POST /admin/oauth/access_token') {
        if (!body || body.client_id !== apiKey || body.client_secret !== apiSecret) return json(res, 401, { error: 'invalid_client' });
        const c = codes.get(body.code);
        if (!c) return json(res, 400, { error: 'invalid_request', error_description: 'The authorization code was not found or was already used.' });
        codes.delete(body.code); // single use, like Shopify
        const t = `shpat_sandbox_${crypto.randomBytes(8).toString('hex')}`;
        tokens.set(t, { shop: c.shop, revoked: false });
        return json(res, 200, { access_token: t, scope: c.scope });
      }

      // ---- everything else is the Admin REST API: needs a valid token
      const m = /^\/admin\/api\/([^/]+)(\/.*)$/.exec(url.pathname);
      if (!m) return json(res, 404, { errors: 'Not Found' });
      const t = tokens.get(token);
      if (!t || t.revoked) return json(res, 401, { errors: '[API] Invalid API key or access token (unrecognized login or wrong password)' });
      const s = shop(t.shop); const p = m[2];
      for (const f of faults) {
        if (f.remaining > 0 && f.match.test(`${req.method} ${p}`)) {
          f.remaining--;
          return json(res, f.status, { errors: f.status === 429 ? 'Exceeded 2 calls per second for api client. Reduce request rates to resume uninterrupted service.' : 'injected fault' }, f.retryAfter ? { 'retry-after': String(f.retryAfter) } : {});
        }
      }
      const limit = { 'x-shopify-shop-api-call-limit': `${Math.min(40, calls.filter((c) => c.token === token && Date.now() - c.at < 20_000).length)}/40` };
      let r;
      if ((r = /^\/webhooks\.json$/.exec(p))) {
        if (req.method === 'GET') { const topic = url.searchParams.get('topic'); return json(res, 200, { webhooks: [...s.webhooks.values()].filter((w) => !topic || w.topic === topic) }, limit); }
        if (req.method === 'POST') {
          const w = body?.webhook; if (!w?.topic || !w?.address) return json(res, 422, { errors: { topic: ['is required'] } }, limit);
          if ([...s.webhooks.values()].some((x) => x.topic === w.topic && x.address === w.address)) return json(res, 422, { errors: { address: ['for this topic has already been taken'] } }, limit);
          const rec = { id: id(), topic: w.topic, address: w.address, format: w.format ?? 'json', created_at: new Date().toISOString() }; s.webhooks.set(rec.id, rec);
          return json(res, 201, { webhook: rec }, limit);
        }
      }
      if ((r = /^\/webhooks\/(\d+)\.json$/.exec(p)) && req.method === 'DELETE') { s.webhooks.delete(Number(r[1])); return json(res, 200, {}, limit); }
      if ((r = /^\/orders\/(\d+)\/fulfillment_orders\.json$/.exec(p)) && req.method === 'GET') {
        const o = s.orders.get(r[1]); if (!o) return json(res, 404, { errors: 'Not Found' }, limit);
        return json(res, 200, { fulfillment_orders: o.fulfillmentOrders }, limit);
      }
      if ((r = /^\/orders\/(\d+)\/fulfillments\.json$/.exec(p)) && req.method === 'GET') {
        const o = s.orders.get(r[1]); if (!o) return json(res, 404, { errors: 'Not Found' }, limit);
        return json(res, 200, { fulfillments: [...s.fulfillments.values()].filter((f) => f.order_id === Number(r[1])) }, limit);
      }
      if (p === '/fulfillments.json' && req.method === 'POST') {
        const f = body?.fulfillment; const items = f?.line_items_by_fulfillment_order;
        if (!Array.isArray(items) || !items.length) return json(res, 422, { errors: { line_items_by_fulfillment_order: ['is required'] } }, limit);
        let order = null;
        for (const it of items) {
          for (const o of s.orders.values()) { const fo = o.fulfillmentOrders.find((x) => x.id === it.fulfillment_order_id); if (fo) { order = o; if (fo.status !== 'open' && fo.status !== 'in_progress') return json(res, 422, { errors: { base: ['The fulfillment order is not in a fulfillable state'] } }, limit); } }
        }
        if (!order) return json(res, 422, { errors: { line_items_by_fulfillment_order: ['fulfillment order not found'] } }, limit);
        for (const it of items) order.fulfillmentOrders.find((x) => x.id === it.fulfillment_order_id).status = 'closed';
        const rec = { id: id(), order_id: order.id, status: 'success', tracking_company: f.tracking_info?.company ?? null, tracking_numbers: f.tracking_info?.number ? [f.tracking_info.number] : [], tracking_urls: f.tracking_info?.url ? [f.tracking_info.url] : [], notify_customer: !!f.notify_customer, shipment_status: null, events: [] };
        s.fulfillments.set(rec.id, rec);
        return json(res, 201, { fulfillment: rec }, limit);
      }
      if ((r = /^\/fulfillments\/(\d+)\/events\.json$/.exec(p)) && req.method === 'POST') {
        const f = s.fulfillments.get(Number(r[1])); if (!f) return json(res, 404, { errors: 'Not Found' }, limit);
        const st = body?.event?.status;
        const allowed = ['label_printed', 'label_purchased', 'attempted_delivery', 'ready_for_pickup', 'picked_up', 'confirmed', 'in_transit', 'out_for_delivery', 'delivered', 'failure'];
        if (!allowed.includes(st)) return json(res, 422, { errors: { status: ['is not included in the list'] } }, limit);
        const ev = { id: id(), status: st, created_at: new Date().toISOString() }; f.events.push(ev); f.shipment_status = st;
        return json(res, 201, { fulfillment_event: ev }, limit);
      }
      return json(res, 404, { errors: 'Not Found' }, limit);
    });
  });

  return {
    calls, shops, tokens,
    get url() { return base; },
    apiSecret, apiKey,
    start: () => new Promise((resolve) => server.listen(port, '127.0.0.1', () => { base = `http://127.0.0.1:${server.address().port}`; resolve({ url: base }); })),
    stop: () => new Promise((resolve) => server.close(() => resolve())),
    /** Pretend the shop owner approved the install: returns a one-time authorization code. */
    issueCode: (shopDomain, scope = 'read_orders,read_merchant_managed_fulfillment_orders,write_merchant_managed_fulfillment_orders') => { const c = crypto.randomBytes(8).toString('hex'); codes.set(c, { shop: shopDomain, scope }); return c; },
    /** A store order that can be fulfilled (one open fulfilment order). */
    addOrder: (shopDomain, orderId, { fulfillmentOrders = 1 } = {}) => { const o = { id: Number(orderId), fulfillmentOrders: Array.from({ length: fulfillmentOrders }, () => ({ id: id(), status: 'open', order_id: Number(orderId) })) }; shop(shopDomain).orders.set(String(orderId), o); return o; },
    removeOrder: (shopDomain, orderId) => shop(shopDomain).orders.delete(String(orderId)),
    revokeTokens: (shopDomain) => { for (const t of tokens.values()) if (t.shop === shopDomain) t.revoked = true; },
    /** Inject failures: the next `count` requests whose "METHOD /path" matches `match` get `status` (429 may carry retryAfter seconds). */
    fail: ({ match, status, retryAfter = 0, count = 1 }) => { faults.push({ match, status, retryAfter, remaining: count }); },
    clearFaults: () => { faults.length = 0; },
    resetCalls: () => { calls.length = 0; },
    shopState: (shopDomain) => shop(shopDomain),
    // ---- signing helpers: Shopify's documented schemes, implemented independently of the server code
    signWebhook: (rawBody) => crypto.createHmac('sha256', apiSecret).update(rawBody).digest('base64'),
    signQuery: (query) => {
      const msg = Object.keys(query).filter((k) => k !== 'hmac').sort().map((k) => `${k}=${query[k]}`).join('&');
      return crypto.createHmac('sha256', apiSecret).update(msg).digest('hex');
    },
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const sb = createShopifySandbox({ port: Number(process.env.SANDBOX_PORT || 4020), apiSecret: process.env.SHOPIFY_API_SECRET || 'shpss_sandbox_secret', apiKey: process.env.SHOPIFY_API_KEY || 'sandbox_api_key' });
  const { url } = await sb.start();
  console.log(`Shopify SANDBOX (local stand-in, not Shopify) on ${url}\n  run SwiftSend with SHOPIFY_TEST_BASE_URL=${url} SHOPIFY_API_KEY=${sb.apiKey} SHOPIFY_API_SECRET=${sb.apiSecret}`);
  setInterval(() => {}, 1 << 30);
}
