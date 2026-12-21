import test from 'node:test';
import assert from 'node:assert/strict';
import { ORDER_STATUSES } from '../src/models/index.js';
import { checkTransition } from '../src/modules/orders/stateMachine.js';

const ready = (status) => ({ status, paidAt: new Date(), riderId: 'r1' });

test('out of all 36 status pairs, exactly the 7 legal ones pass', () => {
  const legal = [];
  for (const from of ORDER_STATUSES) {
    for (const to of ORDER_STATUSES) {
      try {
        checkTransition(ready(from), to, 'admin');
        legal.push(`${from}>${to}`);
      } catch (err) {
        assert.equal(err.code, 'ILLEGAL_TRANSITION');
      }
    }
  }
  assert.deepEqual(legal.sort(), [
    'ACCEPTED>CANCELLED', 'ACCEPTED>READY', 'PICKED_UP>DELIVERED', 'PLACED>ACCEPTED',
    'PLACED>CANCELLED', 'READY>CANCELLED', 'READY>PICKED_UP',
  ]);
});

test('role, payment and rider rules', () => {
  const code = (order, to, role) => {
    try {
      checkTransition(order, to, role);
      return 'OK';
    } catch (err) {
      return err.code;
    }
  };
  assert.equal(code(ready('PLACED'), 'CANCELLED', 'customer'), 'OK');
  assert.equal(code(ready('ACCEPTED'), 'CANCELLED', 'customer'), 'FORBIDDEN');
  assert.equal(code(ready('PLACED'), 'ACCEPTED', 'customer'), 'FORBIDDEN');
  assert.equal(code({ status: 'PLACED', paidAt: null }, 'ACCEPTED', 'admin'), 'PAYMENT_REQUIRED');
  assert.equal(code({ status: 'READY', riderId: null }, 'PICKED_UP', 'admin'), 'NO_RIDER');
});
