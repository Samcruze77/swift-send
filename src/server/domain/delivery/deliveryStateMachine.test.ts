import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DELIVERY_STATUSES, TERMINAL_STATUSES, InvalidTransitionError, assertTransition,
  allowedNextStatuses, canTransition, normalizeLegacyStatus,
  type DeliveryStatus, type TransitionActor,
} from './deliveryStateMachine';

test('happy path is walkable end to end with correct actors', () => {
  const path: Array<[DeliveryStatus, DeliveryStatus, TransitionActor]> = [
    ['DRAFT', 'QUOTED', 'CUSTOMER'], ['QUOTED', 'CONFIRMED', 'CUSTOMER'],
    ['CONFIRMED', 'PAYMENT_PENDING', 'CUSTOMER'], ['PAYMENT_PENDING', 'PAID', 'SYSTEM'],
    ['PAID', 'SEARCHING_FOR_RIDER', 'SYSTEM'], ['SEARCHING_FOR_RIDER', 'RIDER_ASSIGNED', 'SYSTEM'],
    ['RIDER_ASSIGNED', 'RIDER_ACCEPTED', 'RIDER'], ['RIDER_ACCEPTED', 'ARRIVED_AT_PICKUP', 'RIDER'],
    ['ARRIVED_AT_PICKUP', 'PICKED_UP', 'RIDER'], ['PICKED_UP', 'IN_TRANSIT', 'RIDER'],
    ['IN_TRANSIT', 'ARRIVED_AT_DESTINATION', 'RIDER'], ['ARRIVED_AT_DESTINATION', 'DELIVERED', 'RIDER'],
  ];
  for (const [f, t, a] of path) assert.doesNotThrow(() => assertTransition(f, t, a), `${f}->${t}`);
});

test('invalid jumps are rejected', () => {
  assert.throws(() => assertTransition('DRAFT', 'DELIVERED', 'ADMIN'), InvalidTransitionError);
  assert.throws(() => assertTransition('PAID', 'IN_TRANSIT', 'RIDER'), InvalidTransitionError);
  assert.throws(() => assertTransition('DELIVERED', 'IN_TRANSIT', 'ADMIN'), InvalidTransitionError);
});

test('actor restrictions: customers cannot mark delivered or pay themselves', () => {
  assert.equal(canTransition('ARRIVED_AT_DESTINATION', 'DELIVERED', 'CUSTOMER'), false);
  assert.equal(canTransition('PAYMENT_PENDING', 'PAID', 'CUSTOMER'), false);
  assert.equal(canTransition('RIDER_ASSIGNED', 'RIDER_ACCEPTED', 'RIDER'), true);
  assert.equal(canTransition('RIDER_ASSIGNED', 'RIDER_ACCEPTED', 'CUSTOMER'), false);
});

test('riders cannot cancel; cancelled is terminal; only admins resolve disputes', () => {
  assert.equal(canTransition('RIDER_ACCEPTED', 'CANCELLED', 'RIDER'), false);
  assert.deepEqual(allowedNextStatuses('CANCELLED'), []);
  assert.ok(TERMINAL_STATUSES.includes('CANCELLED'));
  assert.deepEqual(allowedNextStatuses('DISPUTED', 'CUSTOMER'), []);
  assert.ok(allowedNextStatuses('DISPUTED', 'ADMIN').includes('DELIVERED'));
});

test('every transition target is a known status', () => {
  for (const s of DELIVERY_STATUSES) for (const t of allowedNextStatuses(s)) assert.ok(DELIVERY_STATUSES.includes(t));
});

test('legacy UI statuses normalise to canonical ones', () => {
  assert.equal(normalizeLegacyStatus('PENDING_ASSIGNMENT'), 'SEARCHING_FOR_RIDER');
  assert.equal(normalizeLegacyStatus('DELIVERED'), 'DELIVERED');
  assert.equal(normalizeLegacyStatus('nonsense'), undefined);
});
