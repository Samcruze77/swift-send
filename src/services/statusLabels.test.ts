// Status wording shared by web and mobile: customers and riders see the same status from opposite sides.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { RIDER_STATUS_LABEL, STATUS_LABEL, statusLabel } from '../../packages/shared/src/status';
import type { DeliveryStatus } from '../../packages/shared/src/types';

describe('status labels by audience', () => {
  it('words the live job for the rider doing it, not as the customer sees it', () => {
    assert.equal(statusLabel('IN_TRANSIT'), 'On the way to you');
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
});
