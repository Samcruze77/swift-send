// LOCAL STAND-IN for ONE WooCommerce store (REST API wc/v3) as far as SwiftSend uses it. It is NOT WooCommerce: it implements the documented
// request/response shapes of
//   GET            /wp-json/wc/v3/orders?per_page=1            (credential check)
//   GET|PUT        /wp-json/wc/v3/orders/<id>                  (status, meta_data)
//   GET|POST       /wp-json/wc/v3/orders/<id>/notes
//   GET|POST|PUT|DELETE /wp-json/wc/v3/webhooks[/<id>]
// with HTTP Basic consumer key/secret authentication, read-only keys (writes answer 403), fault injection (429 + Retry-After, 5xx, 404
// REST-not-found), and a `deliver()` helper that SENDS signed webhooks to the registered delivery URL exactly the way WooCommerce documents
// (base64 HMAC-SHA256 of the raw body with the webhook secret; X-WC-Webhook-* headers; the form-encoded "webhook_id=<n>" ping).
// The signing code here is an independent implementation, so SwiftSend's verifier is checked against something other than itself.
//
// Run several instances to simulate several stores. Nothing here proves behaviour against a real store (see docs/WOOCOMMERCE.md).
import http from 'http';
import crypto from 'crypto';
import { fileURLToPath } from 'url';

export function createWooSandbox({ port = 0 } = {}) {
  const keys = new Map(); // consumer key -> { secret, write, revoked }
  const orders = new Map(); // id -> order object
  const notes = new Map(); // order id -> [{ id, note, customer_note }]
  const webhooks = new Map(); // id -> webhook
  const calls = [];
  const faults = []; // { match: RegExp on "METHOD path", status, retryAfter, remaining }
  let nextId = 100;
  let base = '';
  let echoWebhooks = false;
  let pingOnCreate = true;
  const id = () => ++nextId;

  const json = (res, status, body, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(body === undefined ? '' : JSON.stringify(body)); };
  const err = (res, status, code, message, headers) => json(res, status, { code, message, data: { status } }, headers);
  const sign = (raw, secret) => crypto.createHmac('sha256', secret).update(raw).digest('base64');

  async function send(w, topic, rawBody, extraHeaders = {}) {
    const [resource, event] = topic.split('.');
    const headers = {
      'content-type': rawBody.startsWith('webhook_id=') ? 'application/x-www-form-urlencoded' : 'application/json',
      'x-wc-webhook-source': `${base}/`, 'x-wc-webhook-topic': topic, 'x-wc-webhook-resource': resource, 'x-wc-webhook-event': event,
      'x-wc-webhook-signature': sign(rawBody, w.secret), 'x-wc-webhook-id': String(w.id), 'x-wc-webhook-delivery-id': crypto.randomBytes(8).toString('hex'),
      ...extraHeaders,
    };
    const r = await fetch(w.delivery_url, { method: 'POST', headers, body: rawBody });
    return { status: r.status, body: await r.text(), headers, raw: rawBody };
  }

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString();
      let body = null; try { body = raw ? JSON.parse(raw) : null; } catch { /* */ }
      const url = new URL(req.url, 'http://x');
      const authz = /^Basic (.+)$/.exec(req.headers.authorization ?? '');
      const [ck, cs] = authz ? Buffer.from(authz[1], 'base64').toString().split(':') : [undefined, undefined];
      calls.push({ method: req.method, path: url.pathname, query: url.search, ck, body, at: Date.now(), headers: req.headers });

      const m = /^\/wp-json\/wc\/v3(\/.*)$/.exec(url.pathname);
      if (!m) return err(res, 404, 'rest_no_route', 'No route was found matching the URL and request method.');
      const k = ck ? keys.get(ck) : null;
      if (!k || k.revoked || k.secret !== cs) return err(res, 401, 'woocommerce_rest_authentication_error', 'Consumer key is invalid.');
      const p = m[1];
      for (const f of faults) {
        if (f.remaining > 0 && f.match.test(`${req.method} ${p}`)) {
          f.remaining--;
          if (f.status === 'html404') { res.writeHead(404, { 'content-type': 'text/html' }); return res.end('<html>Not Found</html>'); }
          return json(res, f.status, { code: f.status === 429 ? 'too_many_requests' : 'injected_fault', message: 'injected fault', data: { status: f.status } }, { ...(f.retryAfter ? { 'retry-after': String(f.retryAfter) } : {}), ...(f.location ? { location: f.location } : {}) });
        }
      }
      const write = req.method !== 'GET';
      if (write && !k.write) return err(res, 403, 'woocommerce_rest_cannot_create', 'Sorry, you are not allowed to create resources.');

      let r;
      if (p === '/orders' && req.method === 'GET') return json(res, 200, [...orders.values()].slice(0, Number(url.searchParams.get('per_page') ?? 10)));
      if ((r = /^\/orders\/(\d+)$/.exec(p))) {
        const o = orders.get(r[1]); if (!o) return err(res, 404, 'woocommerce_rest_shop_order_invalid_id', 'Invalid ID.');
        if (req.method === 'GET') return json(res, 200, o);
        if (req.method === 'PUT') {
          if (body?.status) o.status = body.status;
          for (const md of body?.meta_data ?? []) { const ex = (o.meta_data ??= []).find((x) => x.key === md.key); if (ex) ex.value = md.value; else o.meta_data.push({ id: id(), key: md.key, value: md.value }); } // WooCommerce updates an existing key
          o.date_modified_gmt = new Date().toISOString().slice(0, 19);
          if (echoWebhooks) setTimeout(() => api.deliver('order.updated', o.id).catch(() => {}), 10);
          return json(res, 200, o);
        }
      }
      if ((r = /^\/orders\/(\d+)\/notes$/.exec(p))) {
        if (!orders.has(r[1])) return err(res, 404, 'woocommerce_rest_shop_order_invalid_id', 'Invalid order ID.');
        const list = notes.get(r[1]) ?? [];
        if (req.method === 'GET') return json(res, 200, [...list].reverse().slice(0, Number(url.searchParams.get('per_page') ?? 10)));
        if (req.method === 'POST') { if (!body?.note) return err(res, 400, 'rest_missing_callback_param', 'Missing parameter(s): note'); const n = { id: id(), note: body.note, customer_note: !!body.customer_note, date_created_gmt: new Date().toISOString() }; list.push(n); notes.set(r[1], list); return json(res, 201, n); }
      }
      if (p === '/webhooks' && req.method === 'GET') return json(res, 200, [...webhooks.values()].map(({ secret, ...w }) => ({ ...w, secret: '***' })));
      if (p === '/webhooks' && req.method === 'POST') {
        if (!body?.topic || !body?.delivery_url) return err(res, 400, 'rest_missing_callback_param', 'Missing parameter(s): topic, delivery_url');
        const w = { id: id(), name: body.name ?? '', topic: body.topic, delivery_url: body.delivery_url, secret: body.secret ?? '', status: body.status ?? 'active', date_created_gmt: new Date().toISOString() };
        webhooks.set(w.id, w);
        if (pingOnCreate && w.status === 'active') setTimeout(() => send(w, w.topic, `webhook_id=${w.id}`).catch(() => {}), 10);
        return json(res, 201, { ...w, secret: '***' });
      }
      if ((r = /^\/webhooks\/(\d+)$/.exec(p))) {
        const w = webhooks.get(Number(r[1])); if (!w) return err(res, 404, 'woocommerce_rest_webhook_invalid_id', 'Invalid ID.');
        if (req.method === 'PUT') { if (body?.status) w.status = body.status; return json(res, 200, { ...w, secret: '***' }); }
        if (req.method === 'DELETE') { webhooks.delete(w.id); return json(res, 200, { ...w, secret: '***' }); }
        if (req.method === 'GET') return json(res, 200, { ...w, secret: '***' });
      }
      return err(res, 404, 'rest_no_route', 'No route was found matching the URL and request method.');
    });
  });

  const api = {
    calls, orders, notes, webhooks, keys,
    get url() { return base; },
    start: () => new Promise((resolve) => server.listen(port, '127.0.0.1', () => { base = `http://127.0.0.1:${server.address().port}`; resolve({ url: base }); })),
    stop: () => new Promise((resolve) => { server.closeAllConnections?.(); server.close(() => resolve()); }),
    addKeys: (ck, cs, { write = true } = {}) => { keys.set(ck, { secret: cs, write, revoked: false }); },
    revokeKeys: () => { for (const k of keys.values()) k.revoked = true; },
    /** A store order in WooCommerce's REST shape. */
    addOrder: (orderId, over = {}) => {
      const o = {
        id: Number(orderId), number: String(orderId), status: 'processing', currency: 'NGN', payment_method: 'bacs', date_paid_gmt: new Date().toISOString().slice(0, 19), date_modified_gmt: new Date().toISOString().slice(0, 19),
        billing: { first_name: 'Ada', last_name: 'Example', phone: '+2348012345678', email: 'ada@example.test', country: 'NG' },
        shipping: { first_name: 'Ada', last_name: 'Example', address_1: '5 Sample Avenue', address_2: 'Victoria Island', city: 'Lagos', state: 'LA', postcode: '101241', country: 'NG', phone: '+2348012345678' },
        shipping_lines: [{ id: 1, method_id: 'flat_rate', method_title: 'SwiftSend delivery' }], line_items: [{ id: 1, name: 'Shirt', quantity: 2 }], meta_data: [], ...over,
      };
      orders.set(String(orderId), o); return o;
    },
    getOrder: (orderId) => orders.get(String(orderId)),
    notesOf: (orderId) => notes.get(String(orderId)) ?? [],
    resetCalls: () => { calls.length = 0; },
    /** Inject failures: the next `count` requests whose "METHOD /path" matches `match` get `status` (429 may carry retryAfter; a 301/302 may carry `location`; 'html404' answers an HTML 404 like a store without permalinks). */
    fail: ({ match, status, retryAfter = 0, count = 1, location = '' }) => { faults.push({ match, status, retryAfter, location, remaining: count }); },
    clearFaults: () => { faults.length = 0; },
    setEcho: (v) => { echoWebhooks = v; },
    setPing: (v) => { pingOnCreate = v; },
    /** Sign like WooCommerce (independent of SwiftSend's implementation). */
    signWebhook: sign,
    /** Send `topic` for an order to every ACTIVE webhook with that topic, as WooCommerce would. Returns each delivery's response. */
    deliver: async (topic, orderId, { extraHeaders } = {}) => {
      const o = orders.get(String(orderId)); const out = [];
      for (const w of webhooks.values()) if (w.topic === topic && w.status === 'active') out.push(await send(w, topic, JSON.stringify(o), extraHeaders));
      return out;
    },
    /** Send arbitrary raw bytes to a webhook, signed with its (real) secret. */
    deliverRaw: async (topic, rawBody, { webhook, extraHeaders } = {}) => {
      const w = webhook ?? [...webhooks.values()].find((x) => x.topic === topic); if (!w) throw new Error('no webhook registered');
      return send(w, topic, rawBody, extraHeaders);
    },
    /** What the store believes the webhook secret is (for assertions that SwiftSend registered a per-connection secret). */
    secretsOf: () => [...webhooks.values()].map((w) => w.secret),
  };
  return api;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const sb = createWooSandbox({ port: Number(process.env.SANDBOX_PORT || 4030) });
  const { url } = await sb.start();
  sb.addKeys(process.env.WOO_KEY || 'ck_sandbox0000000000', process.env.WOO_SECRET || 'cs_sandbox0000000000');
  console.log(`WooCommerce SANDBOX (local stand-in, not WooCommerce) on ${url}\n  connect it in SwiftSend with ALLOW_PRIVATE_WEBHOOK_TARGETS=true, store ${url}, key ck_sandbox0000000000 / secret cs_sandbox0000000000`);
  setInterval(() => {}, 1 << 30);
}
