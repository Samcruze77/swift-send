// Phase 2, stage 1: payment foundation. Real PostgreSQL + real HTTP. The payment provider is the local Paystack
// SANDBOX (scripts/paystack-sandbox.mjs), driven through the same API surface the real Paystack exposes.
// VERIFIED LOCALLY against the sandbox; REQUIRES live sk_test_ keys to confirm behaviour against Paystack itself.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import { startHarness, Harness } from './harness';
import { makeKit, deliveryBody, rnd, eventually } from './kit';

let h: Harness;
let kit: ReturnType<typeof makeKit>;

before(async () => {
  h = await startHarness();
  const { resetRateLimits } = await import('../auth/auth.middleware');
  kit = makeKit(h, resetRateLimits);
});
after(async () => { await h.stop(); });

async function waitFor<T>(fn: () => Promise<T | null | undefined | false>, ms = 4000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v as T;
    if (Date.now() > end) throw new Error('waitFor timed out');
    await new Promise((r) => setTimeout(r, 50));
  }
}

const verify = (token: string, ref: string, body: unknown = {}) => h.call('POST', `/api/payments/${ref}/verify`, { token, body });
const payment = (ref: string) => h.prisma.payment.findUniqueOrThrow({ where: { reference: ref } });

async function cardDelivery(token: string, over: Record<string, unknown> = {}) {
  await kit.freeRiders();
  const r = await h.call('POST', '/api/deliveries', { token, body: deliveryBody({ paymentMethod: 'PAYSTACK', ...over }) });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body as { data: any; payment: any };
}

describe('Payment initialisation and verification', () => {
  it('top-up returns a provider checkout URL and credits nothing', async () => {
    const u = await kit.signup('CUSTOMER');
    const r = await h.call('POST', '/api/wallet/topup', { token: u.token, body: { amountNgn: 7500, gateway: 'PAYSTACK' } });
    assert.equal(r.status, 200);
    assert.match(r.body.payment.authorizationUrl, /\/pay\/SS-TOP-/);
    assert.equal(r.body.payment.status, 'PENDING');
    assert.equal((await kit.wallet(u.token)).balanceNgn, 0);
    const p = await payment(r.body.payment.reference);
    assert.equal(p.amountNgn.toNumber(), 7500);
    assert.equal(p.purpose, 'WALLET_TOPUP');
  });

  it('the browser cannot prove payment: verify asks the provider, and an unpaid payment stays unpaid', async () => {
    const u = await kit.signup('CUSTOMER');
    const r = await h.call('POST', '/api/wallet/topup', { token: u.token, body: { amountNgn: 3000, gateway: 'PAYSTACK' } });
    const ref = r.body.payment.reference;
    // the client claims success in every way it can
    const v = await verify(u.token, ref, { status: 'success', paid: true, amount: 300000, success: true });
    assert.equal(v.status, 200);
    assert.equal(v.body.outcome, 'STILL_PENDING');
    assert.equal(v.body.data.status, 'PENDING');
    assert.equal((await kit.wallet(u.token)).balanceNgn, 0);
    // also via the callback URL parameters Paystack would add
    await h.call('GET', `/payment/callback?reference=${ref}&trxref=${ref}&status=success`);
    assert.equal((await kit.wallet(u.token)).balanceNgn, 0);
  });

  it('verify confirms a real payment with the provider (no webhook needed) and is idempotent', async () => {
    const u = await kit.signup('CUSTOMER');
    const r = await h.call('POST', '/api/wallet/topup', { token: u.token, body: { amountNgn: 4200, gateway: 'PAYSTACK' } });
    const ref = r.body.payment.reference;
    await h.sandbox.complete(ref, true, { webhook: false }); // customer paid; the webhook is delayed or lost
    assert.equal((await kit.wallet(u.token)).balanceNgn, 0);
    const v1 = await verify(u.token, ref);
    assert.equal(v1.body.outcome, 'SETTLED');
    assert.equal(v1.body.data.status, 'SUCCESS');
    assert.equal((await kit.wallet(u.token)).balanceNgn, 4200);
    const v2 = await verify(u.token, ref);
    assert.equal(v2.body.outcome, 'ALREADY_SETTLED');
    // the late webhook arrives too: still credited exactly once
    await h.sandbox.complete(ref, true, { webhook: true });
    assert.equal((await kit.wallet(u.token)).balanceNgn, 4200);
    assert.equal(await h.prisma.transaction.count({ where: { reference: ref } }), 1);
  });

  it('a signed webhook settles the payment; failed payments are recorded and never credit', async () => {
    const ok = await kit.signup('CUSTOMER');
    const bad = await kit.signup('CUSTOMER');
    const a = await h.call('POST', '/api/wallet/topup', { token: ok.token, body: { amountNgn: 1000, gateway: 'PAYSTACK' } });
    const b = await h.call('POST', '/api/wallet/topup', { token: bad.token, body: { amountNgn: 1000, gateway: 'PAYSTACK' } });
    await h.sandbox.complete(a.body.payment.reference, true);
    await h.sandbox.complete(b.body.payment.reference, false);
    assert.equal((await kit.wallet(ok.token)).balanceNgn, 1000);
    assert.equal((await kit.wallet(bad.token)).balanceNgn, 0);
    assert.equal((await payment(b.body.payment.reference)).status, 'FAILED');
    const v = await verify(bad.token, b.body.payment.reference);
    assert.equal(v.body.data.status, 'FAILED');
    assert.equal((await h.call('GET', `/api/payments/${b.body.payment.reference}`, { token: bad.token })).body.data.authorizationUrl, null, 'no checkout link for a closed payment');
  });

  it('amount or currency mismatch is never credited', async () => {
    const u = await kit.signup('CUSTOMER');
    const r = await h.call('POST', '/api/wallet/topup', { token: u.token, body: { amountNgn: 5000, gateway: 'PAYSTACK' } });
    const ref = r.body.payment.reference;
    h.sandbox.txs.get(ref).amount = 100; // provider reports far less than we asked for
    await h.sandbox.complete(ref, true, { webhook: false });
    const v = await verify(u.token, ref);
    assert.equal(v.body.outcome, 'MISMATCH');
    assert.equal((await kit.wallet(u.token)).balanceNgn, 0);
    const p = await payment(ref);
    assert.equal(p.status, 'FAILED');
    assert.equal(p.failureReason, 'AMOUNT_OR_CURRENCY_MISMATCH');
  });

  it('payments are private: other users get 404; lists are scoped; business members share their business payments', async () => {
    const a = await kit.signup('CUSTOMER');
    const b = await kit.signup('CUSTOMER');
    const r = await h.call('POST', '/api/wallet/topup', { token: a.token, body: { amountNgn: 1500, gateway: 'PAYSTACK' } });
    const ref = r.body.payment.reference;
    assert.equal((await h.call('GET', `/api/payments/${ref}`, { token: b.token })).status, 404);
    assert.equal((await verify(b.token, ref)).status, 404);
    assert.equal((await h.call('GET', '/api/payments', { token: b.token })).body.data.length, 0);
    assert.equal((await h.call('GET', '/api/payments', { token: a.token })).body.data.length, 1);
    const owner = await h.login('merchant@swiftsend.test');
    const staff = await h.login('staff@swiftsend.test');
    const t = await h.call('POST', '/api/wallet/topup', { token: owner.token, body: { amountNgn: 2000, gateway: 'PAYSTACK' } });
    assert.equal((await h.call('GET', `/api/payments/${t.body.payment.reference}`, { token: staff.token })).status, 200);
    assert.equal((await h.call('GET', `/api/payments/${t.body.payment.reference}`, { token: a.token })).status, 404);
    // riders / unauthenticated cannot list payments
    assert.equal((await h.call('GET', '/api/payments')).status, 401);
    assert.equal((await h.call('GET', '/api/payments', { token: (await h.login('tunde.adeyemi@swiftsend.test')).token })).status, 403);
    // finance sees all
    const fin = await h.login('finance@swiftsend.test');
    assert.equal((await h.call('GET', `/api/admin/payments?limit=100`, { token: fin.token })).status, 200);
    assert.equal((await h.call('GET', `/api/admin/payments`, { token: a.token })).status, 403);
  });

  it('provider outage on initialize fails cleanly (502) and leaves a FAILED payment, nothing credited', async () => {
    const u = await kit.signup('CUSTOMER');
    h.sandbox.config.fault.initialize = 500;
    try {
      const r = await h.call('POST', '/api/wallet/topup', { token: u.token, body: { amountNgn: 2500, gateway: 'PAYSTACK' } });
      assert.equal(r.status, 502);
      assert.equal(r.body.error, 'GATEWAY_ERROR');
    } finally { h.sandbox.config.fault.initialize = null; }
    const rows = await h.prisma.payment.findMany({ where: { userId: u.user.id } });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].status, 'FAILED');
    assert.equal((await kit.wallet(u.token)).balanceNgn, 0);
  });

  it('unknown provider and unavailable provider are refused', async () => {
    const u = await kit.signup('CUSTOMER');
    const r = await h.call('POST', '/api/wallet/topup', { token: u.token, body: { amountNgn: 2500, gateway: 'FLUTTERWAVE' } });
    assert.equal(r.status, 503); // registered but not configured: cannot succeed
    assert.equal((await kit.wallet(u.token)).balanceNgn, 0);
    assert.equal((await h.call('POST', '/api/webhooks/nopay', { body: {} })).status, 404);
  });

  it('every payment and ledger step is auditable', async () => {
    const sa = await h.login('ops@swiftsend.test');
    const actions = async (a: string) => (await h.call('GET', `/api/admin/audit-logs?action=${a}&limit=100`, { token: sa.token })).body.data as any[];
    assert.ok((await actions('PAYMENT_INITIATED')).length > 0);
    assert.ok((await actions('PAYMENT_SUCCESS')).length > 0);
    assert.ok((await actions('PAYMENT_FAILED')).length > 0);
    assert.ok((await actions('PAYMENT_AMOUNT_MISMATCH')).length > 0);
    assert.ok((await actions('WALLET_TOPUP')).length > 0);
    const success = (await actions('PAYMENT_SUCCESS'))[0];
    assert.ok(success.actorId && success.newValues.reference);
  });
});

describe('Paying for a delivery by card', () => {
  it('card delivery waits for the provider: PAYMENT_PENDING, no rider, no escrow; the signed webhook then dispatches it exactly once', async () => {
    const c = await kit.signup('CUSTOMER');
    const out = await cardDelivery(c.token);
    assert.equal(out.data.canonicalStatus, 'PAYMENT_PENDING');
    assert.equal(out.data.paymentStatus, 'PENDING');
    assert.equal(out.data.riderId, undefined);
    assert.match(out.payment.authorizationUrl, /\/pay\/SS-DLV-/);
    assert.equal(out.data.payment.reference, out.payment.reference);
    assert.equal(await h.prisma.dispatchAssignment.count({ where: { deliveryId: out.data.id } }), 0);

    await h.sandbox.complete(out.payment.reference, true);
    const d = await kit.get(c.token, out.data.id);
    assert.equal(d.canonicalStatus, 'RIDER_ASSIGNED');
    assert.equal(d.paymentStatus, 'HELD_IN_ESCROW');
    assert.equal(d.paymentGateway, 'PAYSTACK');
    assert.equal(d.paymentReference, out.payment.reference);
    assert.equal((await payment(out.payment.reference)).status, 'SUCCESS');
    // duplicate webhook + verify + a replay: no second dispatch
    await h.sandbox.complete(out.payment.reference, true);
    await verify(c.token, out.payment.reference);
    assert.equal(await h.prisma.dispatchAssignment.count({ where: { deliveryId: out.data.id } }), 1);
    const hist = await h.prisma.deliveryMilestone.findMany({ where: { deliveryId: out.data.id }, orderBy: { recordedAt: 'asc' } });
    assert.deepEqual(hist.map((m) => m.status), ['DRAFT', 'QUOTED', 'CONFIRMED', 'PAYMENT_PENDING', 'PAID', 'SEARCHING_FOR_RIDER', 'RIDER_ASSIGNED']);
  });

  it('a card delivery is not dispatched by a verify of an unpaid payment, nor after a failed payment (retry allowed)', async () => {
    const c = await kit.signup('CUSTOMER');
    const out = await cardDelivery(c.token);
    assert.equal((await verify(c.token, out.payment.reference)).body.outcome, 'STILL_PENDING');
    await h.sandbox.complete(out.payment.reference, false);
    assert.equal((await kit.get(c.token, out.data.id)).canonicalStatus, 'PAYMENT_PENDING');
    assert.equal(await h.prisma.dispatchAssignment.count({ where: { deliveryId: out.data.id } }), 0);
    // retry: a new payment attempt for the same delivery
    const retry = await h.call('POST', `/api/deliveries/${out.data.id}/pay`, { token: c.token, body: { method: 'PAYSTACK' } });
    assert.equal(retry.status, 200);
    assert.notEqual(retry.body.payment.reference, out.payment.reference);
    // retrying again returns the same open payment rather than piling up new ones
    const again = await h.call('POST', `/api/deliveries/${out.data.id}/pay`, { token: c.token, body: { method: 'PAYSTACK' } });
    assert.equal(again.body.payment.reference, retry.body.payment.reference);
    await h.sandbox.complete(retry.body.payment.reference, true);
    assert.equal((await kit.get(c.token, out.data.id)).canonicalStatus, 'RIDER_ASSIGNED');
  });

  it('only the owner can pay a delivery, and a paid delivery cannot be paid again', async () => {
    const c = await kit.signup('CUSTOMER');
    const other = await kit.signup('CUSTOMER');
    const out = await cardDelivery(c.token);
    assert.equal((await h.call('POST', `/api/deliveries/${out.data.id}/pay`, { token: other.token, body: { method: 'PAYSTACK' } })).status, 404);
    await h.sandbox.complete(out.payment.reference, true);
    const r = await h.call('POST', `/api/deliveries/${out.data.id}/pay`, { token: c.token, body: { method: 'PAYSTACK' } });
    assert.equal(r.status, 409);
    assert.equal(r.body.error, 'NOT_AWAITING_PAYMENT');
  });

  it('a pending delivery can be paid from the wallet instead', async () => {
    const c = await kit.signup('CUSTOMER');
    await kit.topup(c.token, 20_000);
    const out = await cardDelivery(c.token);
    const r = await h.call('POST', `/api/deliveries/${out.data.id}/pay`, { token: c.token, body: { method: 'WALLET' } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.canonicalStatus, 'RIDER_ASSIGNED');
    assert.equal(r.body.data.paymentGateway, 'WALLET_NGN');
    assert.equal((await kit.wallet(c.token)).escrowLockedNgn, out.data.pricing.totalFareNgn);
  });

  it('completing a card-paid delivery pays the rider from the held funds, once', async () => {
    const c = await kit.signup('CUSTOMER');
    const out = await cardDelivery(c.token);
    await h.sandbox.complete(out.payment.reference, true);
    const d = await kit.get(c.token, out.data.id);
    const riderTok = await kit.riderToken(d.riderId);
    await kit.toInTransit(riderTok, d.id);
    const before = (await h.prisma.wallet.findFirst({ where: { user: { rider: { id: d.riderId } } } }))!.balanceNgn.toNumber();
    const otp = (await kit.get(c.token, d.id)).deliveryOtp;
    assert.equal((await h.call('POST', `/api/deliveries/${d.id}/verify-otp`, { token: riderTok, body: { otp } })).status, 200);
    const after = (await h.prisma.wallet.findFirst({ where: { user: { rider: { id: d.riderId } } } }))!.balanceNgn.toNumber();
    assert.equal(after - before, d.pricing.riderPayoutNgn);
    assert.equal((await kit.get(c.token, d.id)).paymentStatus, 'RELEASED_TO_RIDER');
    assert.equal(await h.prisma.transaction.count({ where: { deliveryId: d.id, type: 'RIDER_PAYOUT' } }), 1);
    assert.equal(await h.prisma.refund.count({ where: { payment: { deliveryId: d.id } } }), 0);
  });
});

describe('Refunds', () => {
  it('cancelling a card-paid delivery before pickup refunds through the provider exactly once', async () => {
    const c = await kit.signup('CUSTOMER');
    const out = await cardDelivery(c.token);
    await h.sandbox.complete(out.payment.reference, true);
    const before = h.sandbox.refunds.length;
    const [a, b] = await Promise.all([kit.status(c.token, out.data.id, 'CANCELLED', 'changed my mind'), kit.status(c.token, out.data.id, 'CANCELLED', 'changed my mind')]);
    assert.deepEqual([a.status, b.status].sort(), [200, 409]);
    // the refund request is recorded in the same transaction as the cancellation; the provider call follows
    assert.equal(await h.prisma.refund.count({ where: { payment: { reference: out.payment.reference } } }), 1);
    const { processDueRefunds } = await import('../modules/payments/payment.service');
    await waitFor(async () => (await h.prisma.refund.findFirst({ where: { payment: { reference: out.payment.reference }, status: 'SUCCESS' } })));
    await processDueRefunds();
    await processDueRefunds(); // running the worker again must not refund again
    assert.equal(h.sandbox.refunds.length - before, 1);
    assert.equal((await kit.get(c.token, out.data.id)).paymentState, 'REFUNDED_TO_MERCHANT');
    const p = await payment(out.payment.reference);
    assert.equal(p.status, 'REFUNDED');
    assert.equal(p.refundedNgn.toNumber(), out.data.pricing.totalFareNgn);
    const receipt = (await h.call('GET', `/api/deliveries/${out.data.id}/receipt`, { token: c.token })).body.data;
    assert.equal(receipt.payment.refundedNgn, out.data.pricing.totalFareNgn);
    // the rider job was released
    assert.equal((await h.prisma.rider.findUniqueOrThrow({ where: { id: (await h.prisma.delivery.findUniqueOrThrow({ where: { id: out.data.id } })).riderId! } })).status, 'AVAILABLE_ONLINE');
  });

  it('asynchronous provider refunds complete on the signed refund webhook', async () => {
    const c = await kit.signup('CUSTOMER');
    const out = await cardDelivery(c.token);
    await h.sandbox.complete(out.payment.reference, true);
    h.sandbox.config.refundMode = 'pending';
    try {
      await kit.status(c.token, out.data.id, 'CANCELLED');
      const r = await waitFor(async () => (await h.prisma.refund.findFirst({ where: { payment: { reference: out.payment.reference }, providerRefundId: { not: null } } })));
      assert.equal(r.status, 'PENDING');
      assert.equal((await kit.get(c.token, out.data.id)).paymentState, 'REFUND_PENDING');
    } finally { h.sandbox.config.refundMode = 'processed'; }
    const state = h.sandbox.refunds[h.sandbox.refunds.length - 1];
    // provider finishes processing and notifies us
    const sandboxUrl = process.env.PAYSTACK_BASE_URL!;
    const ev = await fetch(`${sandboxUrl}/__control/refund-event`, { method: 'POST', body: JSON.stringify({ id: state.id }) });
    assert.equal(ev.status, 200);
    assert.equal((await h.prisma.refund.findFirstOrThrow({ where: { payment: { reference: out.payment.reference } } })).status, 'SUCCESS');
    assert.equal((await kit.get(c.token, out.data.id)).paymentState, 'REFUNDED_TO_MERCHANT');
  });

  it('provider failure on refund is retried with backoff, never lost, never duplicated', async () => {
    const c = await kit.signup('CUSTOMER');
    const out = await cardDelivery(c.token);
    await h.sandbox.complete(out.payment.reference, true);
    const before = h.sandbox.refunds.length;
    h.sandbox.config.fault.refund = 503;
    const { processDueRefunds } = await import('../modules/payments/payment.service');
    try {
      await kit.status(c.token, out.data.id, 'CANCELLED');
      await processDueRefunds();
      // cancelling also starts a refund attempt after commit; keep the fault on until that attempt has failed
      await eventually(() => h.prisma.refund.findFirst({ where: { payment: { reference: out.payment.reference } } }), (r) => Boolean(r?.lastError));
    } finally { h.sandbox.config.fault.refund = null; }
    const r1 = await h.prisma.refund.findFirstOrThrow({ where: { payment: { reference: out.payment.reference } } });
    assert.equal(r1.status, 'PENDING');
    assert.equal(r1.attempts, 1);
    assert.ok(r1.lastError);
    assert.equal(h.sandbox.refunds.length, before);
    await processDueRefunds(); // not due yet: backoff respected
    assert.equal((await h.prisma.refund.findUniqueOrThrow({ where: { id: r1.id } })).attempts, 1);
    await h.prisma.refund.update({ where: { id: r1.id }, data: { nextAttemptAt: new Date(Date.now() - 1000) } }); // time passes
    await processDueRefunds();
    assert.equal((await h.prisma.refund.findUniqueOrThrow({ where: { id: r1.id } })).status, 'SUCCESS');
    assert.equal(h.sandbox.refunds.length - before, 1);
  });

  it('a payment that arrives after the delivery was cancelled is refunded automatically', async () => {
    const c = await kit.signup('CUSTOMER');
    const out = await cardDelivery(c.token);
    assert.equal((await kit.status(c.token, out.data.id, 'CANCELLED')).status, 200);
    const before = h.sandbox.refunds.length;
    await h.sandbox.complete(out.payment.reference, true); // customer paid at the last second
    assert.equal((await payment(out.payment.reference)).status, 'SUCCESS');
    assert.equal((await kit.get(c.token, out.data.id)).canonicalStatus, 'CANCELLED', 'a cancelled delivery is never revived');
    const { processDueRefunds } = await import('../modules/payments/payment.service');
    await processDueRefunds();
    // the refund is sent by the after-commit worker and confirmed by the provider's (asynchronous) refund webhook: wait for the end state
    for (let i = 0; i < 100 && ((await payment(out.payment.reference)).status !== 'REFUNDED' || h.sandbox.refunds.length - before < 1); i++) await new Promise((r) => setTimeout(r, 50));
    assert.equal(h.sandbox.refunds.length - before, 1, 'exactly one refund was requested at the provider');
    assert.equal((await payment(out.payment.reference)).status, 'REFUNDED');
    assert.equal(await h.prisma.dispatchAssignment.count({ where: { deliveryId: out.data.id } }), 0);
  });

  it('unpaid deliveries expire; wallet-paid cancellation refunds to the wallet', async () => {
    const c = await kit.signup('CUSTOMER');
    const out = await cardDelivery(c.token);
    await h.prisma.delivery.update({ where: { id: out.data.id }, data: { updatedAt: new Date(Date.now() - 3 * 3_600_000) } });
    const { expireUnpaidDeliveries } = await import('../modules/deliveries/delivery.service');
    assert.ok((await expireUnpaidDeliveries()) >= 1);
    const d = await kit.get(c.token, out.data.id);
    assert.equal(d.canonicalStatus, 'CANCELLED');
    assert.equal((await h.prisma.delivery.findUniqueOrThrow({ where: { id: out.data.id } })).cancellationReason, 'payment timeout');

    await kit.topup(c.token, 10_000);
    await kit.freeRiders();
    const w = (await kit.create(c.token)).body.data;
    await kit.status(c.token, w.id, 'CANCELLED');
    const wal = await kit.wallet(c.token);
    assert.equal(wal.balanceNgn, 10_000);
    assert.equal(wal.escrowLockedNgn, 0);
  });

  it('admin refunds: finance only, bounded by the amount paid, auditable', async () => {
    const c = await kit.signup('CUSTOMER');
    const out = await cardDelivery(c.token);
    await h.sandbox.complete(out.payment.reference, true);
    const ref = out.payment.reference;
    const total = out.data.pricing.totalFareNgn;
    const fin = await h.login('finance@swiftsend.test');
    assert.equal((await h.call('POST', `/api/admin/payments/${ref}/refund`, { token: c.token, body: { reason: 'please' } })).status, 403);
    assert.equal((await h.call('POST', `/api/admin/payments/${ref}/refund`, { token: (await h.login('dispatch@swiftsend.test')).token, body: { reason: 'nope nope' } })).status, 403);
    assert.equal((await h.call('POST', `/api/admin/payments/${ref}/refund`, { token: fin.token, body: { reason: 'x' } })).status, 400, 'reason required');
    const part = await h.call('POST', `/api/admin/payments/${ref}/refund`, { token: fin.token, body: { amountNgn: 500, reason: 'goodwill gesture' } });
    assert.equal(part.status, 202, JSON.stringify(part.body));
    assert.equal((await payment(ref)).status, 'PARTIALLY_REFUNDED');
    const tooMuch = await h.call('POST', `/api/admin/payments/${ref}/refund`, { token: fin.token, body: { amountNgn: total, reason: 'too much' } });
    assert.equal(tooMuch.status, 409);
    assert.equal(tooMuch.body.error, 'REFUND_EXCEEDS_PAYMENT');
    const rest = await h.call('POST', `/api/admin/payments/${ref}/refund`, { token: fin.token, body: { reason: 'refund the remainder' } });
    assert.equal(rest.status, 202);
    assert.equal((await payment(ref)).status, 'REFUNDED');
    assert.equal((await payment(ref)).refundedNgn.toNumber(), total);
    const sa = await h.login('ops@swiftsend.test');
    const logs = (await h.call('GET', '/api/admin/audit-logs?action=REFUND_REQUESTED&limit=100', { token: sa.token })).body.data as any[];
    assert.ok(logs.some((l) => l.actorId === fin.user.id));
    const unpaid = await kit.signup('CUSTOMER');
    const pending = await cardDelivery(unpaid.token);
    assert.equal((await h.call('POST', `/api/admin/payments/${pending.payment.reference}/refund`, { token: fin.token, body: { reason: 'not paid yet' } })).status, 409);
  });

  it('the provider webhook can only act on payments we created, with a valid signature', async () => {
    const forged = JSON.stringify({ event: 'charge.success', data: { id: 1, reference: 'SS-DLV-NOTREAL', amount: 99999900, currency: 'NGN' } });
    const sig = crypto.createHmac('sha512', 'sk_test_harness_secret').update(forged).digest('hex');
    const r = await h.call('POST', '/api/webhooks/paystack', { raw: forged, headers: { 'x-paystack-signature': sig } });
    assert.equal(r.body.outcome, 'UNKNOWN_REFERENCE');
    assert.equal((await h.call('POST', '/api/webhooks/paystack', { raw: forged, headers: { 'x-paystack-signature': 'bad' } })).status, 401);
    void rnd;
  });
});
