// Contract tests: Paystack's documented payload shapes (fixtures follow https://paystack.com/docs/api/ and the webhook
// docs, including fields SwiftSend ignores) against PaystackProvider's parsing. These pin OUR reading of the documented
// contract; they do NOT prove behaviour of the live service (that is `npm run check:paystack` with sk_test_ keys).
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import { PaystackProvider } from './paystack.provider';

const KEY = 'sk_test_contract';
const sign = (raw: string) => crypto.createHmac('sha512', KEY).update(raw).digest('hex');

describe('Paystack provider contract (documented payloads)', () => {
  const p = new PaystackProvider();
  let prevKey: string | undefined;
  before(() => { prevKey = process.env.PAYSTACK_SECRET_KEY; process.env.PAYSTACK_SECRET_KEY = KEY; });
  after(() => { if (prevKey === undefined) delete process.env.PAYSTACK_SECRET_KEY; else process.env.PAYSTACK_SECRET_KEY = prevKey; });

  it('charge.success webhook (documented shape with extra fields) -> payment.succeeded', () => {
    const body = { event: 'charge.success', data: { id: 302961, domain: 'live', status: 'success', reference: 'SS-123', amount: 250000, message: null, gateway_response: 'Successful', paid_at: '2026-10-06T10:00:00.000Z', created_at: '2026-10-06T09:59:00.000Z', channel: 'card', currency: 'NGN', ip_address: '1.2.3.4', metadata: { a: 1 }, fees: 3750, customer: { id: 1, email: 'a@b.c' }, authorization: { authorization_code: 'AUTH_x', last4: '4081' } } };
    const e = p.parseWebhook(body);
    assert.equal(e.type, 'payment.succeeded');
    assert.equal(e.reference, 'SS-123');
    assert.equal(e.amountKobo, 250000);
    assert.equal(e.currency, 'NGN');
    assert.equal(e.providerTransactionId, '302961');
    assert.ok(e.paidAt instanceof Date);
  });

  it('refund webhooks parse both documented reference locations', () => {
    const a = p.parseWebhook({ event: 'refund.processed', data: { id: 9, status: 'processed', transaction_reference: 'SS-1', amount: 5000 } });
    assert.equal(a.type, 'refund.processed'); assert.equal(a.reference, 'SS-1'); assert.equal(a.providerRefundId, '9');
    const b = p.parseWebhook({ event: 'refund.failed', data: { id: 10, status: 'failed', transaction: { reference: 'SS-2' } } });
    assert.equal(b.type, 'refund.failed'); assert.equal(b.reference, 'SS-2');
  });

  it('unknown events are ignored, never settled', () => {
    assert.equal(p.parseWebhook({ event: 'transfer.success', data: { reference: 'x' } }).type, 'ignored');
    assert.equal(p.parseWebhook({}).type, 'ignored');
  });

  it('signature: HMAC-SHA512 of the RAW body; any alteration or missing header fails', () => {
    const raw = JSON.stringify({ event: 'charge.success', data: { reference: 'SS-1' } });
    assert.equal(p.verifyWebhookSignature(Buffer.from(raw), { 'x-paystack-signature': sign(raw) }), true);
    assert.equal(p.verifyWebhookSignature(Buffer.from(raw + ' '), { 'x-paystack-signature': sign(raw) }), false);
    assert.equal(p.verifyWebhookSignature(Buffer.from(raw), {}), false);
    assert.equal(p.verifyWebhookSignature(Buffer.from(raw), { 'x-paystack-signature': 'zz' }), false);
  });

  it('verify/refund map documented statuses (fetch stubbed at the HTTP boundary)', async () => {
    const real = globalThis.fetch;
    const reply = (data: unknown) => (async () => new Response(JSON.stringify({ status: true, message: 'ok', data }), { status: 200 })) as typeof fetch;
    try {
      for (const [ps, want] of [['success', 'SUCCESS'], ['failed', 'FAILED'], ['abandoned', 'ABANDONED'], ['reversed', 'FAILED'], ['ongoing', 'PENDING'], ['pending', 'PENDING'], ['queued', 'PENDING']] as const) {
        globalThis.fetch = reply({ id: 1, status: ps, reference: 'r', amount: 100, currency: 'NGN', channel: 'card' });
        assert.equal((await p.verify('r')).status, want, ps);
      }
      for (const [ps, want] of [['processed', 'SUCCESS'], ['pending', 'PENDING'], ['processing', 'PENDING'], ['needs-attention', 'PENDING'], ['failed', 'FAILED']] as const) {
        globalThis.fetch = reply({ id: 5, status: ps });
        assert.equal((await p.refund({ paymentReference: 'r', refundReference: 'rf', amountKobo: 100, reason: 'x' })).status, want, ps);
      }
      globalThis.fetch = (async () => new Response(JSON.stringify({ status: false, message: 'Transaction reference not found' }), { status: 404 })) as typeof fetch;
      await assert.rejects(() => p.verify('nope'), (e: any) => e.retryable === false);
      globalThis.fetch = (async () => new Response('bad gateway', { status: 502 })) as typeof fetch;
      await assert.rejects(() => p.verify('x'), (e: any) => e.retryable === true);
    } finally { globalThis.fetch = real; }
  });
});
