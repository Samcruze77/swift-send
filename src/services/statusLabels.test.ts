// Status wording shared by web and mobile: customers and riders see the same status from opposite sides.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { RIDER_STATUS_LABEL, STATUS_LABEL, statusLabel, paymentLabel, isLocationStale, LOCATION_STALE_MS } from '../../packages/shared/src/status';
import type { DeliveryStatus } from '../../packages/shared/src/types';

describe('status labels by audience', () => {
  it('words the live job for the rider doing it, not as the customer sees it', () => {
    assert.equal(statusLabel('IN_TRANSIT'), 'Out for delivery', 'neutral: the sender reads it too');
    assert.equal(statusLabel('IN_TRANSIT', 'receiver'), 'On the way to you');
    assert.equal(statusLabel('IN_TRANSIT', 'rider'), 'Heading to drop-off');
    assert.equal(statusLabel('RIDER_ACCEPTED', 'rider'), 'Heading to pickup');
    for (const s of Object.keys(RIDER_STATUS_LABEL) as DeliveryStatus[]) {
      assert.notEqual(statusLabel(s, 'rider'), STATUS_LABEL[s], `${s} has its own rider wording`);
      assert.doesNotMatch(statusLabel(s, 'rider'), /\byou\b/i, `${s} rider wording does not address the customer`);
    }
  });

  it('falls back to the shared wording for statuses that read the same to both', () => {
    for (const s of ['DELIVERED', 'CANCELLED', 'FAILED', 'PAID'] as DeliveryStatus[]) assert.equal(statusLabel(s, 'rider'), STATUS_LABEL[s]);
  });

  it('the default wording never addresses the reader as the receiver', () => {
    for (const s of Object.keys(STATUS_LABEL) as DeliveryStatus[]) assert.doesNotMatch(statusLabel(s), /you/i, `${s} default wording`);
  });

  it('payment states read as words, unknown values pass through', () => {
    assert.equal(paymentLabel('HELD_IN_ESCROW'), 'Paid, held until delivery');
    assert.equal(paymentLabel('REFUNDED_TO_MERCHANT'), 'Refunded');
    assert.equal(paymentLabel('SOMETHING_NEW'), 'SOMETHING_NEW');
    assert.equal(paymentLabel(null), '');
  });

  it('a rider position older than the limit is stale; missing or bad timestamps are stale', () => {
    const now = Date.parse('2026-12-07T12:00:00Z');
    assert.equal(isLocationStale(new Date(now - 30_000).toISOString(), now), false);
    assert.equal(isLocationStale(new Date(now - LOCATION_STALE_MS - 1000), now), true);
    assert.equal(isLocationStale('2026-11-26T19:36:00Z', now), true);
    assert.equal(isLocationStale(null, now), true);
    assert.equal(isLocationStale('16:57 WAT', now), true);
  });
});
