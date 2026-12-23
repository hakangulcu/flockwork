import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { cancelOrder, placeOrder, shipOrder } from '../orders/orders.js';
import { orderTotal } from '../orders/totals.js';
import { sampleShop } from '../sample.js';
import { recordPayment } from './payments.js';
import { amountRefunded, refundOrder } from './refunds.js';

const SHIPPED = new Date('2026-11-02T10:00:00Z');
const IN_TIME = new Date('2026-11-20T10:00:00Z');
const TOO_LATE = new Date('2026-12-20T10:00:00Z');

let store, mara;
beforeEach(() => ({ store, mara } = sampleShop()));

function paidOrder() {
  const lines = [{ sku: 'LAMP-ALVA', quantity: 1 }, { sku: 'MUG-BLUE', quantity: 3 }];
  const order = placeOrder(store, { customerId: mara.id, lines, discount: 1000, shipping: 495 });
  return recordPayment(store, order.id, { method: 'card', amount: orderTotal(order) });
}

test('a whole order that comes back is paid back with the shipping', () => {
  const order = paidOrder();
  shipOrder(store, order.id, SHIPPED);
  const returned = refundOrder(store, order.id, IN_TIME);
  assert.equal(returned.status, 'returned');
  assert.equal(amountRefunded(returned), 9645);
  assert.equal(store.getItem('LAMP-ALVA').available, 12);
  assert.equal(store.getItem('MUG-BLUE').available, 40);
});

test('nothing is paid back twice', () => {
  const order = paidOrder();
  shipOrder(store, order.id, SHIPPED);
  refundOrder(store, order.id, IN_TIME);
  assert.throws(() => refundOrder(store, order.id, IN_TIME), { code: 'already-refunded' });
  assert.equal(store.getItem('MUG-BLUE').available, 40);
});

test('a cancelled order is paid back, but its items went into stock before', () => {
  const order = paidOrder();
  cancelOrder(store, order.id);
  assert.equal(amountRefunded(refundOrder(store, order.id)), 9645);
  assert.equal(store.getItem('LAMP-ALVA').available, 12);
});

test('an order cannot come back after 30 days, or before it was shipped', () => {
  const order = paidOrder();
  assert.throws(() => refundOrder(store, order.id, IN_TIME), { code: 'wrong-status' });
  shipOrder(store, order.id, SHIPPED);
  assert.throws(() => refundOrder(store, order.id, TOO_LATE), { code: 'too-late' });
  assert.equal(store.getOrder(order.id).refunds.length, 0);
});
