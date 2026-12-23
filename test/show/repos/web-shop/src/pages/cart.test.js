import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cart, olderOrder, order } from '../sample.js';
import { cartPage } from './cart.js';
import { ordersPage } from './orders.js';

test('a cart that can be sent leads to the payment', () => {
  const page = cartPage({ lines: [cart.lines[0]] });
  assert.match(page, /Total without shipping<\/th><td class="number">€129\.00/);
  assert.match(page, /Go to payment/);
});

test('an item that is short is marked and stops the order', () => {
  const page = cartPage(cart);
  assert.match(page, /Only 3 left/);
  assert.doesNotMatch(page, /Go to payment/);
});

test('an empty cart and a customer without orders get a sentence, not an empty table', () => {
  assert.match(cartPage({ lines: [] }), /Your cart is empty/);
  assert.match(ordersPage([]), /You have not ordered anything yet/);
});

test('the list of orders links to each one', () => {
  const page = ordersPage([order, olderOrder]);
  assert.match(page, /href="\/orders\/1042"/);
  assert.match(page, /28 October 2026<\/span>\s*<span>Cancelled/);
});
