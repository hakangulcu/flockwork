import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sampleShop } from './sample.js';
import { answer } from './server.js';

test('an order can be placed, paid, shipped, found and sent back', () => {
  const { store, mara } = sampleShop();
  const lines = [{ sku: 'LAMP-ALVA', quantity: 1 }, { sku: 'MUG-BLUE', quantity: 2 }];
  const placed = answer(store, 'POST', '/orders', { customerId: mara.id, lines, discount: 840, shipping: 495 }).body;
  assert.equal(placed.total, 8055);
  assert.deepEqual(placed.lines.map((line) => line.paid), [4410, 3150]);

  answer(store, 'POST', `/orders/${placed.id}/payments`, { method: 'card', amount: 8055 });
  assert.equal(answer(store, 'POST', `/orders/${placed.id}/ship`).body.status, 'shipped');
  assert.deepEqual(answer(store, 'GET', '/orders?search=berg+shipped').body.map((order) => order.id), [placed.id]);
  const items = [{ sku: 'MUG-BLUE', quantity: 1 }];
  const partly = answer(store, 'POST', `/orders/${placed.id}/returns`, { items }).body;
  assert.equal(partly.refunds[0].amount, 1575);
  assert.deepEqual(partly.lines.map((line) => line.returned), [0, 1]);
  assert.equal(answer(store, 'POST', `/orders/${placed.id}/refund`).body.status, 'returned');
  assert.equal(answer(store, 'GET', `/customers/${mara.id}/orders`).body.length, 1);
});

test('a refused request says why', () => {
  const { store } = sampleShop();
  const missing = { code: 'not-found', message: 'There is no order 77' };
  assert.deepEqual(answer(store, 'GET', '/orders/77'), { status: 404, body: missing });
  assert.equal(answer(store, 'POST', '/orders', { customerId: 'C1', lines: [] }).status, 400);
  assert.equal(answer(store, 'DELETE', '/orders/77').status, 404);
});
