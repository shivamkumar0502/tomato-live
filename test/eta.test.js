import test from 'node:test';
import assert from 'node:assert/strict';
import { distanceKm, estimateEta } from '../src/modules/tracking/eta.js';

const restaurant = { lat: 12.9716, lng: 77.5946 };
const home = { lat: 12.9716, lng: 77.6146 }; // about 2.2 km east
const now = 1_800_000_000_000;

test('distance between two known points', () => {
  assert.ok(Math.abs(distanceKm(restaurant, home) - 2.17) < 0.02);
  assert.equal(distanceKm(home, home), 0);
});

test('no number without a rider, a location or a drop point', () => {
  const base = { status: 'READY', pickup: restaurant, drop: home, now };
  assert.equal(estimateEta({ ...base }).reason, 'NO_RIDER_YET');
  assert.equal(estimateEta({ ...base, riderId: 'r' }).reason, 'RIDER_LOCATION_UNKNOWN');
  assert.equal(estimateEta({ ...base, riderId: 'r', rider: restaurant, drop: null }).reason, 'NO_DROP_LOCATION');
  assert.equal(estimateEta({ ...base, status: 'CANCELLED' }).eta_seconds, null);
  assert.equal(estimateEta({ ...base, status: 'DELIVERED' }).eta_seconds, 0);
});

test('before pickup the trip includes the restaurant; the estimate falls as the rider moves', () => {
  const far = { lat: 12.99, lng: 77.5946 };
  const toRestaurant = estimateEta({ status: 'READY', riderId: 'r', rider: far, pickup: restaurant, drop: home, now });
  assert.equal(toRestaurant.phase, 'TO_RESTAURANT');
  const atRestaurant = estimateEta({ status: 'READY', riderId: 'r', rider: restaurant, pickup: restaurant, drop: home, now });
  assert.ok(atRestaurant.eta_seconds < toRestaurant.eta_seconds);

  // 2.17 km x 1.3 at 20 km/h is about 8.5 minutes.
  const picked = estimateEta({ status: 'PICKED_UP', riderId: 'r', rider: restaurant, pickup: restaurant, drop: home, now });
  assert.equal(picked.phase, 'TO_CUSTOMER');
  assert.ok(Math.abs(picked.eta_seconds - 508) < 5, String(picked.eta_seconds));
  assert.equal(picked.eta_at.getTime(), now + picked.eta_seconds * 1000);
});
