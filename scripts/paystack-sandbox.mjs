// Local stand-in for Paystack's test mode, implementing the documented API surface SwiftSend uses:
//   POST /transaction/initialize, GET /transaction/verify/:reference, POST /refund,
//   a hosted "pay" page, and HMAC-SHA512 signed webhooks (charge.success, refund.processed).
//
// WHY: real Paystack test keys / network are not available in every environment. Pointing PAYSTACK_BASE_URL here runs
// the exact production code path (initialize -> redirect -> verify API / signed webhook -> settle). Nothing in
// SwiftSend ever "pretends" a payment succeeded: success only exists here when someone clicks Pay on the hosted page
// (or a test drives the control endpoints), exactly like a real checkout.
//
// This is NOT Paystack. Behaviour against the real service must still be confirmed with sk_test_ keys (see docs).
//
//   dev:  PAYSTACK_SECRET_KEY=sk_test_local WEBHOOK_URL=http://localhost:3000/api/webhooks/paystack node scripts/paystack-sandbox.mjs
//   app:  PAYSTACK_BASE_URL=http://localhost:4010 PAYSTACK_SECRET_KEY=sk_test_local
import http from 'http';
import crypto from 'crypto';
import { fileURLToPath } from 'url';

export function createPaystackSandbox({ port = 4010, secret = 'sk_test_local', webhookUrl = '', publicBase } = {}) {
  const txs = new Map(); // reference -> transaction
  const refunds = [];
  const config = { refundMode: 'processed', fault: { verify: null, refund: null, initialize: null } };
  let nextId = 1_000_000;
  let base = publicBase || `http://127.0.0.1:${port}`;

  const sign = (raw) => crypto.createHmac('sha512', secret).update(raw).digest('hex');

  async function sendWebhook(event, data) {
    if (!webhookUrl) return { sent: false };
    const raw = JSON.stringify({ event, data });
    try {
      const r = await fetch(webhookUrl, { method: 'POST', headers: { 'content-type': 'application/json', 'x-paystack-signature': sign(raw) }, body: raw });
      return { sent: true, status: r.status };
    } catch (e) {
      return { sent: false, error: String(e) };
    }
  }

  const view = (t) => ({
    id: t.id, reference: t.reference, amount: t.amount, currency: t.currency,
    status: t.status === 'initialized' ? 'abandoned' : t.status, channel: t.status === 'success' ? 'card' : null,
    paid_at: t.paidAt, gateway_response: t.status === 'success' ? 'Successful' : t.status === 'failed' ? 'Declined' : 'Not paid', customer: { email: t.email },
  });

  async function complete(reference, ok, { webhook = true } = {}) {
    const t = txs.get(reference);
    if (!t) return null;
    t.status = ok ? 'success' : 'failed';
    t.paidAt = ok ? new Date().toISOString() : null;
    const wh = webhook ? await sendWebhook(ok ? 'charge.success' : 'charge.failed', view(t)) : { sent: false };
    return { tx: view(t), webhook: wh };
  }

  const json = (res, code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
  const readBody = (req) => new Promise((resolve) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { try { resolve(JSON.parse(b || '{}')); } catch { resolve({}); } }); });
  const authed = (req) => req.headers.authorization === `Bearer ${secret}`;

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, base);
    const path = url.pathname;
    try {
      // ---------------- test control ----------------
      if (path.startsWith('/__control/')) {
        const body = await readBody(req);
        if (path === '/__control/complete') return json(res, 200, (await complete(body.reference, true, body)) ?? { error: 'unknown reference' });
        if (path === '/__control/fail') return json(res, 200, (await complete(body.reference, false, body)) ?? { error: 'unknown reference' });
        if (path === '/__control/resend') { const t = txs.get(body.reference); return json(res, 200, t ? await sendWebhook(body.event || 'charge.success', view(t)) : { error: 'unknown reference' }); }
        if (path === '/__control/config') { Object.assign(config, body.refundMode ? { refundMode: body.refundMode } : {}); if (body.fault) Object.assign(config.fault, body.fault); return json(res, 200, config); }
        if (path === '/__control/refund-event') {
          const r = refunds.find((x) => x.id === body.id) ?? refunds[refunds.length - 1];
          if (!r) return json(res, 404, { error: 'no refunds' });
          r.status = body.status || 'processed';
          return json(res, 200, await sendWebhook(body.event || 'refund.processed', { id: r.id, status: r.status, transaction_reference: r.reference, amount: r.amount }));
        }
        if (path === '/__control/state') return json(res, 200, { transactions: [...txs.values()], refunds, config });
        return json(res, 404, { error: 'unknown control path' });
      }

      // ---------------- hosted checkout ----------------
      const pay = /^\/pay\/([^/]+)(?:\/(success|fail))?$/.exec(path);
      if (pay) {
        const t = txs.get(decodeURIComponent(pay[1]));
        if (!t) { res.writeHead(404); return res.end('Unknown transaction'); }
        if (!pay[2]) {
          res.writeHead(200, { 'content-type': 'text/html' });
          return res.end(`<!doctype html><meta charset="utf-8"><title>Paystack sandbox</title><body style="font-family:sans-serif;max-width:420px;margin:60px auto"><h2>Sandbox checkout</h2><p>Pay <b>₦${(t.amount / 100).toLocaleString()}</b> to SwiftSend</p><p style="color:#666">Reference ${t.reference}</p><form method="post" action="/pay/${encodeURIComponent(t.reference)}/success"><button style="padding:10px 18px">Pay (test card)</button></form><br><form method="post" action="/pay/${encodeURIComponent(t.reference)}/fail"><button style="padding:10px 18px">Decline</button></form></body>`);
        }
        await complete(t.reference, pay[2] === 'success');
        const cb = t.callback_url ? `${t.callback_url}${t.callback_url.includes('?') ? '&' : '?'}reference=${encodeURIComponent(t.reference)}&trxref=${encodeURIComponent(t.reference)}` : null;
        if (cb) { res.writeHead(302, { location: cb }); return res.end(); }
        res.writeHead(200, { 'content-type': 'text/html' });
        return res.end('<p>Done. You can close this window.</p>');
      }

      // ---------------- API ----------------
      if (!authed(req)) return json(res, 401, { status: false, message: 'Invalid key' });

      if (req.method === 'POST' && path === '/transaction/initialize') {
        if (config.fault.initialize) return json(res, config.fault.initialize, { status: false, message: 'injected fault' });
        const b = await readBody(req);
        if (!b.email || !Number.isInteger(b.amount) || b.amount <= 0) return json(res, 400, { status: false, message: 'Invalid Amount Sent / email required' });
        const reference = b.reference || `sbx_${crypto.randomBytes(6).toString('hex')}`;
        if (txs.has(reference)) return json(res, 400, { status: false, message: 'Duplicate Transaction Reference' });
        txs.set(reference, { id: nextId++, reference, amount: b.amount, currency: b.currency || 'NGN', email: b.email, callback_url: b.callback_url, metadata: b.metadata, status: 'initialized', paidAt: null });
        return json(res, 200, { status: true, message: 'Authorization URL created', data: { authorization_url: `${base}/pay/${encodeURIComponent(reference)}`, access_code: crypto.randomBytes(8).toString('hex'), reference } });
      }

      const ver = /^\/transaction\/verify\/(.+)$/.exec(path);
      if (req.method === 'GET' && ver) {
        if (config.fault.verify) return json(res, config.fault.verify, { status: false, message: 'injected fault' });
        const t = txs.get(decodeURIComponent(ver[1]));
        if (!t) return json(res, 404, { status: false, message: 'Transaction reference not found' });
        return json(res, 200, { status: true, message: 'Verification successful', data: view(t) });
      }

      if (req.method === 'POST' && path === '/refund') {
        if (config.fault.refund) return json(res, config.fault.refund, { status: false, message: 'injected fault' });
        const b = await readBody(req);
        const t = txs.get(b.transaction);
        if (!t || t.status !== 'success') return json(res, 400, { status: false, message: 'Transaction not found or not successful' });
        const already = refunds.filter((r) => r.reference === t.reference).reduce((s, r) => s + r.amount, 0);
        const amount = b.amount ?? t.amount - already;
        if (amount <= 0 || already + amount > t.amount) return json(res, 400, { status: false, message: 'Refund amount exceeds transaction amount' });
        const r = { id: nextId++, reference: t.reference, amount, status: config.refundMode === 'fail' ? 'failed' : config.refundMode, merchant_note: b.merchant_note };
        refunds.push(r);
        return json(res, 200, { status: true, message: 'Refund has been queued for processing', data: { id: r.id, status: r.status, amount, transaction: { id: t.id, reference: t.reference } } });
      }

      return json(res, 404, { status: false, message: 'Not found' });
    } catch (e) {
      return json(res, 500, { status: false, message: String(e) });
    }
  });

  return {
    start: () => new Promise((resolve) => server.listen(port, '127.0.0.1', () => { const p = server.address().port; base = publicBase || `http://127.0.0.1:${p}`; resolve({ port: p, url: base }); })),
    stop: () => new Promise((resolve) => server.close(() => resolve())),
    complete, txs, refunds, config,
  };
}

// CLI
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const port = Number(process.env.SANDBOX_PORT || 4010);
  const sb = createPaystackSandbox({ port, secret: process.env.PAYSTACK_SECRET_KEY || 'sk_test_local', webhookUrl: process.env.WEBHOOK_URL || 'http://127.0.0.1:3000/api/webhooks/paystack' });
  const { url } = await sb.start();
  console.log(`Paystack SANDBOX (local stand-in, not Paystack) on ${url}\n  set PAYSTACK_BASE_URL=${url} and PAYSTACK_SECRET_KEY=${process.env.PAYSTACK_SECRET_KEY || 'sk_test_local'} for SwiftSend`);
}
