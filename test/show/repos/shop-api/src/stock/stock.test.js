import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { placeOrder } from '../orders/orders.js';
import { sampleShop } from '../sample.js';
import { itemsToReorder } from './reorder.js';
import { putBack, receive, reserve } from './stock.js';

let store, mara;
beforeEach(() => ({ store, mara } = sampleShop()));

test('if one item is short, nothing is reserved', () => {
  const lines = [{ sku: 'LAMP-ALVA', quantity: 1 }, { sku: 'SHELF-OAK', quantity: 6 }];
  assert.throws(() => reserve(store, lines), { code: 'out-of-stock', message: 'Only 5 of Oak wall shelf left, not 6' });
  assert.equal(store.getItem('LAMP-ALVA').available, 12);
});

test('items come back from orders and from the supplier', () => {
  reserve(store, [{ sku: 'SHELF-OAK', quantity: 5 }]);
  putBack(store, [{ sku: 'SHELF-OAK', quantity: 2 }]);
  receive(store, 'SHELF-OAK', 10);
  assert.equal(store.getItem('SHELF-OAK').available, 12);
});

test('an item is ordered again when a month like the last one would empty it', () => {
  placeOrder(store, { customerId: mara.id, lines: [{ sku: 'SHELF-OAK', quantity: 4 }] }, new Date('2026-11-10T09:00:00Z'));
  placeOrder(store, { customerId: mara.id, lines: [{ sku: 'MUG-BLUE', quantity: 6 }] }, new Date('2026-11-12T09:00:00Z'));
  const expected = [{ sku: 'SHELF-OAK', name: 'Oak wall shelf', missing: 3 }];
  assert.deepEqual(itemsToReorder(store, new Date('2026-11-20T09:00:00Z')), expected);
  assert.deepEqual(itemsToReorder(store, new Date('2027-01-20T09:00:00Z')), []);
});
