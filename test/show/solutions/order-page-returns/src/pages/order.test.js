import assert from 'node:assert/strict';
import { test } from 'node:test';
import { order } from '../sample.js';
import { orderPage } from './order.js';

test('the page shows the items, what they cost and where the order is', () => {
  const page = orderPage(order);
  assert.match(page, /<h1>Order 1042<\/h1>/);
  assert.match(page, /<p class="status">Sent</);
  assert.match(page, /Placed on 10 December 2026, sent on 12 December 2026/);
  assert.match(page, /Desk lamp Alva<\/td>\s*<td class="number">2<\/td>\s*<td class="number">€49\.00<\/td>\s*<td class="number">€98\.00/);
  assert.match(page, /Discount<\/th><td class="number">-€16\.30/);
  assert.match(page, /Total<\/th><td class="number">€229\.10/);
});

test('an order without a discount has no line for it, and one that waits has no day of sending', () => {
  const page = orderPage({ ...order, discount: 0, status: 'new', shippedAt: null });
  assert.doesNotMatch(page, /Discount|sent on/);
  assert.match(page, /Waiting for your payment/);
});

const IN_TIME = { now: new Date('2026-12-20T10:00:00Z') };

test('customers pick the items they send back and see what they get', () => {
  assert.match(orderPage(order, IN_TIME), /<select name="MUG-BLUE">(<option value="\d">\d<\/option>){4}<\/select>/);
  assert.doesNotMatch(orderPage(order, IN_TIME), /You get back/);

  const page = orderPage(order, { ...IN_TIME, picked: { 'LAMP-ALVA': '1' } });
  assert.match(page, /<select name="LAMP-ALVA"><option value="0">0<\/option><option value="1" selected>/);
  assert.match(page, /You get back €45\.68\./);
  assert.match(page, /We pay back the shipping only when you send everything back/);
});

test('nothing can be picked when the 30 days are over', () => {
  assert.doesNotMatch(orderPage(order, { now: new Date('2027-02-01T10:00:00Z') }), /Send items back/);
});
