import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyDelay } from '../src/modules/support/delays.js';

const now = 1_800_000_000_000;
const ago = (min) => new Date(now - min * 60_000);
const order = (status, minutesInStage, extra = {}) => ({
  status,
  createdAt: ago(minutesInStage + 5),
  history: [{ status, at: ago(minutesInStage) }],
  ...extra,
});
const codes = (input) => classifyDelay({ now, ...input }).reasons.map((r) => r.code);

test('each stage has its own reason once it takes too long', () => {
  assert.deepEqual(codes({ order: order('PLACED', 12) }), ['AWAITING_PAYMENT']);
  assert.deepEqual(codes({ order: order('PLACED', 8, { paidAt: ago(6) }) }), ['RESTAURANT_NOT_ACCEPTING']);
  assert.deepEqual(codes({ order: order('ACCEPTED', 25) }), ['KITCHEN_SLOW']);
  assert.deepEqual(codes({ order: order('READY', 5) }), ['NO_RIDER_NEARBY']);
  assert.deepEqual(codes({ order: order('READY', 5), offers: [{ status: 'EXPIRED' }] }), ['RIDERS_NOT_ACCEPTING']);
  assert.deepEqual(codes({ order: order('READY', 20, { riderId: 'r', assignedAt: ago(16) }), riderOnline: true }), ['RIDER_SLOW_TO_PICKUP']);
  assert.deepEqual(codes({ order: order('PICKED_UP', 35, { riderId: 'r' }), riderOnline: false }), ['DELIVERY_SLOW', 'RIDER_LOCATION_STALE']);
});

test('on time means no reasons and not late', () => {
  const result = classifyDelay({ now, order: order('ACCEPTED', 10) });
  assert.deepEqual(result.reasons, []);
  assert.equal(result.late, false);
  assert.equal(result.minutes_since_placed, 15);
});

test('a slow order with no single cause is still late', () => {
  assert.equal(classifyDelay({ now, order: order('ACCEPTED', 10, { createdAt: ago(50) }) }).late, true);
});

test('finished orders: delivered late is late, cancelled is not', () => {
  const delivered = { status: 'DELIVERED', createdAt: ago(60), history: [{ status: 'DELIVERED', at: ago(5) }] };
  assert.equal(classifyDelay({ now, order: delivered }).late, true);
  assert.equal(classifyDelay({ now, order: { ...delivered, status: 'CANCELLED' } }).late, false);
});
