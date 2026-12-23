import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { cancelOrder, placeOrder } from '../orders/orders.js';
import { recordPayment } from '../payments/payments.js';
import { refundOrder } from '../payments/refunds.js';
import { sampleShop } from '../sample.js';
import { changeCustomer, findOrAddCustomer, forgetCustomer } from './customers.js';
import { amountSpent, ordersOf } from './history.js';

let store, mara;
beforeEach(() => ({ store, mara } = sampleShop()));

test('a customer can be changed, and forgotten without losing the orders', () => {
  const order = placeOrder(store, { customerId: mara.id, lines: [{ sku: 'MUG-BLUE', quantity: 2 }] });
  assert.equal(changeCustomer(store, mara.id, { city: 'Antwerp' }).name, 'Mara Berg');
  assert.throws(() => changeCustomer(store, mara.id, { email: 'mara.berg' }), { code: 'bad-email' });
  assert.deepEqual(forgetCustomer(store, mara.id), { id: mara.id, name: 'Former customer', email: null, city: null });
  assert.deepEqual(ordersOf(store, mara.id).map((o) => o.id), [order.id]);
});

test('a known e-mail is the same customer, however it is written', () => {
  assert.equal(findOrAddCustomer(store, { name: 'M. Berg', email: 'Mara.Berg@example.com', city: 'Ghent' }).id, mara.id);
  assert.notEqual(findOrAddCustomer(store, { name: 'Ida Holm', email: 'ida.holm@example.com', city: 'Bremen' }).id, mara.id);
});

test('money that was paid back is not spent', () => {
  for (const quantity of [1, 2]) {
    const order = placeOrder(store, { customerId: mara.id, lines: [{ sku: 'LAMP-ALVA', quantity }] });
    recordPayment(store, order.id, { method: 'card', amount: 4900 * quantity });
  }
  const [newest] = ordersOf(store, mara.id);
  cancelOrder(store, newest.id);
  refundOrder(store, newest.id);
  assert.equal(amountSpent(store, mara.id), 14700 - 4900 * newest.lines[0].quantity);
});
