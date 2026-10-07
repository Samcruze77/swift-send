// Real Paystack TEST-mode validation. Run: PAYSTACK_SECRET_KEY=sk_test_... npm run check:paystack [-- --webhook-port 4020]
//
// Drives the REAL Paystack API through SwiftSend's own PaystackProvider (no sandbox, no fakes) and prints a PASS/FAIL/SKIP
// table. Steps that need a person (opening the checkout page and paying with a Paystack test card) wait and poll
// `verify()`: success is only ever read from Paystack's server-to-server verify API or a signed webhook.
//
//   * refuses sk_live_ keys
//   * the webhook step needs a public URL: run `ngrok http 4020`, set it as the TEST webhook URL in the Paystack dashboard
//     (Settings -> API Keys & Webhooks), then pay; this script listens on --webhook-port and checks the signature.
import http from 'http';
import crypto from 'crypto';
import { PaystackProvider } from '../src/server/modules/payments/paystack.provider';

const key = process.env.PAYSTACK_SECRET_KEY ?? '';
if (!key.startsWith('sk_test_')) {
  console.error('PAYSTACK_SECRET_KEY must be a Paystack TEST key (sk_test_...). Live keys are refused; nothing was run.');
  process.exit(2);
}
if (process.env.PAYSTACK_BASE_URL && !/paystack\.co/.test(process.env.PAYSTACK_BASE_URL)) {
  console.error('PAYSTACK_BASE_URL points at a stand-in, not Paystack. Unset it for the live check.');
  process.exit(2);
}

const email = process.env.CHECK_EMAIL ?? 'swiftsend-live-check@example.com';
const portArg = process.argv.indexOf('--webhook-port');
const webhookPort = portArg > 0 ? Number(process.argv[portArg + 1]) : 0;
const p = new PaystackProvider();
const results: Array<[string, 'PASS' | 'FAIL' | 'SKIP', string]> = [];
const rec = (n: string, r: 'PASS' | 'FAIL' | 'SKIP', d = '') => { results.push([n, r, d]); console.log(`${r.padEnd(5)} ${n}${d ? ' - ' + d : ''}`); };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ref = (t: string) => `SSLIVE-${t}-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;

// ---- optional webhook listener -------------------------------------------------------------
const webhooks: Array<{ ok: boolean; event: string; ref?: string }> = [];
if (webhookPort) {
  http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks);
      const ok = p.verifyWebhookSignature(raw, req.headers);
      let body: any = {}; try { body = JSON.parse(raw.toString()); } catch { /* ignore */ }
      const ev = p.parseWebhook(body);
      webhooks.push({ ok, event: String(body.event), ref: ev.reference });
      console.log(`      webhook ${body.event} signature ${ok ? 'VALID' : 'INVALID'} ref=${ev.reference}`);
      res.statusCode = ok ? 200 : 401; res.end();
    });
  }).listen(webhookPort, () => console.log(`webhook listener on :${webhookPort}`));
}

async function waitFor(reference: string, want: string[], seconds: number) {
  const end = Date.now() + seconds * 1000;
  let last = 'PENDING';
  while (Date.now() < end) {
    last = (await p.verify(reference)).status;
    if (want.includes(last)) return last;
    await sleep(4000);
  }
  return last;
}

async function main() {
  // 1. initialize
  const okRef = ref('OK');
  const init = await p.initialize({ reference: okRef, amountKobo: 250_000, currency: 'NGN', email, metadata: { purpose: 'live-check' } });
  rec('initialize returns checkout URL', init.authorizationUrl.startsWith('https://checkout.paystack.com/') ? 'PASS' : 'FAIL', init.authorizationUrl);

  // 2. nothing paid yet: verify must NOT say success
  const early = await p.verify(okRef);
  rec('verify before payment is not SUCCESS', early.status !== 'SUCCESS' ? 'PASS' : 'FAIL', early.status);

  // 3. unknown reference is an error, not a success
  try { const r = await p.verify(ref('NOPE')); rec('verify of unknown reference is not SUCCESS', r.status !== 'SUCCESS' ? 'PASS' : 'FAIL', r.status); }
  catch (e: any) { rec('verify of unknown reference is rejected', 'PASS', e.message); }

  // 4. successful payment (human step)
  console.log(`\n>>> OPEN and pay with a Paystack SUCCESS test card (see https://paystack.com/docs/payments/test-payments/):\n    ${init.authorizationUrl}\n    waiting up to 5 minutes...`);
  const s = await waitFor(okRef, ['SUCCESS', 'FAILED'], 300);
  rec('successful payment verified via Paystack verify API', s === 'SUCCESS' ? 'PASS' : 'FAIL', s);
  let paidTx: Awaited<ReturnType<typeof p.verify>> | null = null;
  if (s === 'SUCCESS') {
    paidTx = await p.verify(okRef);
    rec('verify returns amount and currency from Paystack', paidTx.amountKobo === 250_000 && paidTx.currency === 'NGN' ? 'PASS' : 'FAIL', `${paidTx.amountKobo} ${paidTx.currency}`);
    rec('verify returns provider transaction id', paidTx.providerTransactionId ? 'PASS' : 'FAIL', paidTx.providerTransactionId);
  }

  // 5. failed payment (human step)
  const failRef = ref('FAIL');
  const f = await p.initialize({ reference: failRef, amountKobo: 120_000, currency: 'NGN', email });
  console.log(`\n>>> OPEN and pay with a Paystack DECLINED test card:\n    ${f.authorizationUrl}\n    waiting up to 3 minutes (Ctrl+C to skip)...`);
  const fs_ = await waitFor(failRef, ['FAILED', 'SUCCESS'], 180);
  rec('declined card is not reported as SUCCESS', fs_ !== 'SUCCESS' ? (fs_ === 'FAILED' ? 'PASS' : 'SKIP') : 'FAIL', fs_);

  // 6. abandoned payment: initialize, never open
  const abRef = ref('ABAN');
  await p.initialize({ reference: abRef, amountKobo: 100_000, currency: 'NGN', email });
  const ab = await p.verify(abRef);
  rec('unopened checkout verifies as PENDING/ABANDONED, never SUCCESS', ab.status === 'PENDING' || ab.status === 'ABANDONED' ? 'PASS' : 'FAIL', ab.status);

  // 7. initialize idempotency: same reference twice
  try { await p.initialize({ reference: okRef, amountKobo: 250_000, currency: 'NGN', email }); rec('re-initialize of a paid reference is refused', 'FAIL', 'Paystack accepted a duplicate reference'); }
  catch (e: any) { rec('re-initialize of a paid reference is refused', 'PASS', e.message); }

  // 8. refund (partial then check)
  if (paidTx) {
    const rr = ref('RFD');
    try {
      const r1 = await p.refund({ paymentReference: okRef, refundReference: rr, amountKobo: 50_000, reason: 'live check partial refund' });
      rec('refund accepted by Paystack', r1.status !== 'FAILED' ? 'PASS' : 'FAIL', `${r1.status} id=${r1.providerRefundId} (Paystack test refunds may stay pending/processing)`);
    } catch (e: any) { rec('refund accepted by Paystack', 'FAIL', e.message); }
    try { await p.refund({ paymentReference: okRef, refundReference: ref('RFD2'), amountKobo: 999_999_999, reason: 'over-refund' }); rec('over-refund is rejected by Paystack', 'FAIL', 'accepted'); }
    catch (e: any) { rec('over-refund is rejected by Paystack', 'PASS', e.message); }
  } else rec('refund', 'SKIP', 'no successful payment');

  // 9. webhooks
  if (!webhookPort) rec('webhook signature + refund webhook', 'SKIP', 'run with --webhook-port and a public tunnel registered as the Paystack TEST webhook URL');
  else {
    console.log('\nwaiting 60s for charge.success / refund.processed webhooks...');
    await sleep(60_000);
    const succ = webhooks.find((w) => w.event === 'charge.success');
    rec('charge.success webhook received with valid signature', succ?.ok ? 'PASS' : 'FAIL', succ ? String(succ.ok) : 'none received');
    const rf = webhooks.find((w) => w.event.startsWith('refund.'));
    rec('refund webhook received (record the real payload shape!)', rf ? (rf.ok ? 'PASS' : 'FAIL') : 'SKIP', rf?.event ?? 'none within 60s; refunds may be processed later');
    rec('forged signature is rejected', p.verifyWebhookSignature(Buffer.from('{}'), { 'x-paystack-signature': 'deadbeef' }) ? 'FAIL' : 'PASS');
  }

  const bad = results.filter((r) => r[1] === 'FAIL').length;
  console.log(`\n${results.filter((r) => r[1] === 'PASS').length} passed, ${bad} failed, ${results.filter((r) => r[1] === 'SKIP').length} skipped`);
  process.exit(bad ? 1 : 0);
}
main().catch((e) => { console.error('live check aborted:', e); process.exit(1); });
