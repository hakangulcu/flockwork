import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { cancelOrder, placeOrder, shipOrder } from '../orders/orders.js';
import { orderTotal } from '../orders/totals.js';
import { sampleShop } from '../sample.js';
import { recordPayment } from './payments.js';
import { amountRefunded, refundItems, refundOrder } from './refunds.js';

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

test('some items come back: the customer gets what was paid for them, and only they go into stock', () => {
  const order = paidOrder();
  shipOrder(store, order.id, SHIPPED);
  const after = refundItems(store, order.id, [{ sku: 'MUG-BLUE', quantity: 1 }], IN_TIME);
  assert.equal(after.status, 'shipped');
  assert.equal(amountRefunded(after), 1578); // the mugs cost 52.50, less their 5.17 of the discount
  assert.equal(store.getItem('MUG-BLUE').available, 38);
  assert.equal(store.getItem('LAMP-ALVA').available, 11);
});

test('piece by piece gives the same as all at once, with the shipping at the end', () => {
  const order = paidOrder();
  shipOrder(store, order.id, SHIPPED);
  for (let i = 0; i < 3; i++) refundItems(store, order.id, [{ sku: 'MUG-BLUE', quantity: 1 }], IN_TIME);
  assert.equal(amountRefunded(store.getOrder(order.id)), 4733);
  const returned = refundOrder(store, order.id, IN_TIME);
  assert.equal(returned.status, 'returned');
  assert.equal(amountRefunded(returned), 9645);
  assert.equal(store.getItem('MUG-BLUE').available, 40);
  assert.equal(store.getItem('LAMP-ALVA').available, 12);
});

test('nobody can send back more than was bought, or the same piece twice', () => {
  const order = paidOrder();
  const sendBack = (items, now = IN_TIME) => refundItems(store, order.id, items, now);
  assert.throws(() => sendBack([{ sku: 'MUG-BLUE', quantity: 1 }]), { code: 'wrong-status' });
  shipOrder(store, order.id, SHIPPED);
  sendBack([{ sku: 'MUG-BLUE', quantity: 2 }]);
  assert.throws(() => sendBack([{ sku: 'MUG-BLUE', quantity: 2 }]), { code: 'too-many' });
  assert.throws(() => sendBack([{ sku: 'SHELF-OAK', quantity: 1 }]), { code: 'too-many' });
  assert.throws(() => sendBack([{ sku: 'LAMP-ALVA', quantity: 1 }, { sku: 'LAMP-ALVA', quantity: 1 }]), { code: 'double-line' });
  assert.throws(() => sendBack([{ sku: 'LAMP-ALVA', quantity: -1 }]), { code: 'bad-quantity' });
  assert.throws(() => sendBack([]), { code: 'no-lines' });
  assert.throws(() => sendBack([{ sku: 'LAMP-ALVA', quantity: 1 }], TOO_LATE), { code: 'too-late' });
  assert.equal(store.getItem('MUG-BLUE').available, 39);
  assert.equal(store.getItem('LAMP-ALVA').available, 11);
});
