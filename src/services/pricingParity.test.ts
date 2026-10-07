// The booking form's on-screen estimate must equal the price the server charges (the server is authoritative,
// but a customer must never see one number and be charged another).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LAGOS_ZONES } from '../constants/lagosZones';
import { calculateDeliveryFare, calculateDeliveryFee } from './pricingEngine';

test('client estimate equals the engine/server price for every zone pair, with and without express', () => {
  for (const a of LAGOS_ZONES) {
    for (const b of LAGOS_ZONES) {
      for (const isExpress of [false, true]) {
        for (const weight of [1, 2.5, 9]) {
          const client = calculateDeliveryFee({ pickupLat: a.lat, pickupLng: a.lng, dropoffLat: b.lat, dropoffLng: b.lng, packageWeightKg: weight, isExpress });
          const server = calculateDeliveryFare({ pickupZoneId: a.id, dropoffZoneId: b.id, weightKg: weight, isExpress });
          assert.equal(client.totalFareNgn, server.totalFareNgn, `${a.id}->${b.id} express=${isExpress} ${weight}kg`);
        }
      }
    }
  }
});
