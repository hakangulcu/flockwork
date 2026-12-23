import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { placeOrder } from '../orders/orders.js';
import { sampleShop } from '../sample.js';
import { recordPayment } from './payments.js';

let store, order;
beforeEach(() => {
  const shop = sampleShop();
  store = shop.store;
  order = placeOrder(store, { customerId: shop.mara.id, lines: [{ sku: 'LAMP-ALVA', quantity: 1 }], shipping: 495 });
});

test('an order is paid when the last part has come in', () => {
  assert.equal(recordPayment(store, order.id, { method: 'gift card', amount: 2000 }).status, 'new');
  const paid = recordPayment(store, order.id, { method: 'card', amount: 3395 });
  assert.equal(paid.status, 'paid');
  assert.equal(paid.payments.length, 2);
});

test('a payment that is not right is refused', () => {
  assert.throws(() => recordPayment(store, order.id, { method: 'card', amount: 5396 }), { code: 'too-much' });
  assert.throws(() => recordPayment(store, order.id, { method: 'card', amount: 53.95 }), { code: 'bad-amount' });
  recordPayment(store, order.id, { method: 'card', amount: 5395 });
  assert.throws(() => recordPayment(store, order.id, { method: 'card', amount: 5395 }), { code: 'wrong-status' });
});
