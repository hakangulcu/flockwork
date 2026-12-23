import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { recordPayment } from '../payments/payments.js';
import { sampleShop } from '../sample.js';
import { cancelOrder, placeOrder, shipOrder } from './orders.js';
import { returnsAreOpen } from './returns.js';
import { orderTotal, paidPerLine } from './totals.js';

let store, mara;
beforeEach(() => ({ store, mara } = sampleShop()));

const place = (lines, more = {}) => placeOrder(store, { customerId: mara.id, lines, ...more });

test('an order copies name and price, and reserves the items', () => {
  const order = place([{ sku: 'LAMP-ALVA', quantity: 2 }], { shipping: 495 });
  assert.deepEqual(order.lines, [{ sku: 'LAMP-ALVA', name: 'Desk lamp Alva', quantity: 2, price: 4900 }]);
  assert.equal(order.status, 'new');
  assert.equal(orderTotal(order), 10295);
  assert.equal(store.getItem('LAMP-ALVA').available, 10);
});

test('an order that cannot be right is refused, and nothing is reserved', () => {
  assert.throws(() => place([]), { code: 'no-lines' });
  assert.throws(() => place([{ sku: 'LAMP-ALVA', quantity: 0 }]), { code: 'bad-quantity' });
  assert.throws(() => place([{ sku: 'LAMP-ALVA', quantity: 1 }, { sku: 'LAMP-ALVA', quantity: 1 }]), { code: 'double-line' });
  assert.throws(() => place([{ sku: 'MUG-BLUE', quantity: 1 }], { discount: 1800 }), { code: 'bad-discount' });
  assert.equal(store.getItem('LAMP-ALVA').available, 12);
  assert.equal(store.getItem('MUG-BLUE').available, 40);
});

test('every line carries its share of the discount', () => {
  const order = place([{ sku: 'SHELF-OAK', quantity: 1 }, { sku: 'MUG-BLUE', quantity: 3 }], { discount: 1000, shipping: 495 });
  assert.deepEqual(paidPerLine(order), [12189, 4961]);
  assert.equal(12189 + 4961 + 495, orderTotal(order));
});

test('cancelling puts the items back into stock', () => {
  const order = place([{ sku: 'BLANKET-NORA', quantity: 3 }]);
  assert.equal(store.getItem('BLANKET-NORA').available, 5);
  assert.equal(cancelOrder(store, order.id).status, 'cancelled');
  assert.equal(store.getItem('BLANKET-NORA').available, 8);
  assert.throws(() => cancelOrder(store, order.id), { code: 'wrong-status' });
});

test('returns are open for 30 days after shipping', () => {
  const order = place([{ sku: 'MUG-BLUE', quantity: 1 }]);
  recordPayment(store, order.id, { method: 'card', amount: 1750 });
  assert.equal(returnsAreOpen(store.getOrder(order.id)), false);
  const shipped = shipOrder(store, order.id, new Date('2026-11-02T10:00:00Z'));
  assert.equal(returnsAreOpen(shipped, new Date('2026-12-02T09:00:00Z')), true);
  assert.equal(returnsAreOpen(shipped, new Date('2026-12-02T11:00:00Z')), false);
});
