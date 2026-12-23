import assert from 'node:assert/strict';
import { test } from 'node:test';
import { refundFor, returnsAreOpen } from './returns.js';
import { order } from './sample.js';

test('customers get what they paid for the picked pieces', () => {
  assert.deepEqual(refundFor(order, {}), { amount: 0, complete: false });
  assert.deepEqual(refundFor(order, { 'LAMP-ALVA': 1 }), { amount: 4568, complete: false });
  assert.deepEqual(refundFor(order, { 'MUG-BLUE': 3, 'BLANKET-NORA': 1 }), { amount: 13279, complete: false });
});

test('the shipping is in it only when everything comes back', () => {
  const all = { 'LAMP-ALVA': 2, 'MUG-BLUE': 3, 'BLANKET-NORA': 1 };
  assert.deepEqual(refundFor(order, all), { amount: order.total, complete: true });
});

test('nobody gets money for more pieces than they still have', () => {
  const lines = order.lines.map((line) => (line.sku === 'MUG-BLUE' ? { ...line, returned: 2 } : line));
  assert.equal(refundFor({ ...order, lines }, { 'MUG-BLUE': 3 }).amount, 4894 - 3263);
  assert.equal(refundFor(order, { 'LAMP-ALVA': -1, 'SHELF-OAK': 1, 'MUG-BLUE': 'two' }).amount, 0);
});

test('returns are open for 30 days, and only for an order that was sent', () => {
  assert.equal(returnsAreOpen(order, new Date('2027-01-11T07:00:00Z')), true);
  assert.equal(returnsAreOpen(order, new Date('2027-01-11T08:00:00Z')), false);
  assert.equal(returnsAreOpen({ ...order, status: 'paid', shippedAt: null }), false);
});
