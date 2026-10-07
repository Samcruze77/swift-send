import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import { signWebhook, verifyWebhook, verifyPaystackSignature } from './webhookSignature';

const body = JSON.stringify({ event: 'delivery.delivered', id: 'del_1' });

test('round trip verifies', () => {
  assert.equal(verifyWebhook('s3cret', body, signWebhook('s3cret', body)), true);
});

test('tampered body, wrong secret, missing or malformed header fail', () => {
  const h = signWebhook('s3cret', body);
  assert.equal(verifyWebhook('s3cret', body + ' ', h), false);
  assert.equal(verifyWebhook('other', body, h), false);
  assert.equal(verifyWebhook('s3cret', body, undefined), false);
  assert.equal(verifyWebhook('s3cret', body, 'garbage'), false);
});

test('stale timestamps are rejected (replay protection)', () => {
  const h = signWebhook('s3cret', body, 1000);
  assert.equal(verifyWebhook('s3cret', body, h, 300, 2000), false);
  assert.equal(verifyWebhook('s3cret', body, h, 300, 1100), true);
});

test('paystack signature', () => {
  const sig = crypto.createHmac('sha512', 'sk').update(body).digest('hex');
  assert.equal(verifyPaystackSignature('sk', body, sig), true);
  assert.equal(verifyPaystackSignature('sk', body, 'bad'), false);
  assert.equal(verifyPaystackSignature('', body, sig), false);
});
