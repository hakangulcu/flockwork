import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { changeCustomer, forgetCustomer } from '../customers/customers.js';
import { cancelOrder, placeOrder } from '../orders/orders.js';
import { sampleShop } from '../sample.js';
import { searchOrders } from './search.js';

let store, lamp, mugs, shelf;
beforeEach(() => {
  const shop = sampleShop();
  store = shop.store;
  const place = (customer, sku, day) =>
    placeOrder(store, { customerId: customer.id, lines: [{ sku, quantity: 1 }] }, new Date(`2026-11-${day}T09:00:00Z`));
  lamp = place(shop.mara, 'LAMP-ALVA', '03');
  mugs = place(shop.mara, 'MUG-BLUE', '09');
  shelf = place(shop.jonas, 'SHELF-OAK', '05');
});

const found = (question, options) => searchOrders(store, question, options).map((order) => order.id);

test('orders are found by number, customer, e-mail, item, status and day', () => {
  assert.deepEqual(found(shelf.id), [shelf.id]);
  assert.deepEqual(found('jonas.vidal@example.com'), [shelf.id]);
  assert.deepEqual(found('stoneware'), [mugs.id]);
  assert.deepEqual(found('new ghent'), [mugs.id, lamp.id]);
  assert.deepEqual(found('2026-11-05'), [shelf.id]);
});

test('every word must be the start of a word in the order', () => {
  assert.deepEqual(found('BERG lam'), [lamp.id]);
  assert.deepEqual(found('berg shelf'), []);
  assert.deepEqual(found('amp'), []);
  assert.deepEqual(found('  '), []);
});

test('accents and capitals make no difference', () => {
  changeCustomer(store, shelf.customerId, { name: 'Zoë Vidal', city: 'Liège' });
  assert.deepEqual(found('zoe liege'), [shelf.id]);
  assert.deepEqual(found('ZOË LIÈGE'), [shelf.id]);
});

test('the newest orders come first, and no more than asked for', () => {
  assert.deepEqual(found('example'), [mugs.id, shelf.id, lamp.id]);
  assert.deepEqual(found('example', { limit: 2 }), [mugs.id, shelf.id]);
});

test('the search follows every change of an order and of its customer', () => {
  assert.deepEqual(found('cancelled'), []); // from here on there is an index
  cancelOrder(store, mugs.id);
  assert.deepEqual(found('cancelled'), [mugs.id]);
  assert.deepEqual(found('new berg'), [lamp.id]);

  const blanket = placeOrder(store, { customerId: shelf.customerId, lines: [{ sku: 'BLANKET-NORA', quantity: 1 }] });
  assert.deepEqual(found('nora vidal'), [blanket.id]);

  changeCustomer(store, lamp.customerId, { name: 'Mara Claes' });
  assert.deepEqual(found('claes'), [mugs.id, lamp.id]);
  forgetCustomer(store, lamp.customerId);
  assert.deepEqual(found('mara'), []);
});
