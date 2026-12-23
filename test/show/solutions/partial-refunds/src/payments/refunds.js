import { ShopError } from '../errors.js';
import { sum } from '../money.js';
import { returnsAreOpen } from '../orders/returns.js';
import { withStatus } from '../orders/status.js';
import { paidPerLine } from '../orders/totals.js';
import { putBack } from '../stock/stock.js';
import { amountPaid } from './payments.js';

export function amountRefunded(order) {
  return sum(order.refunds.map((refund) => refund.amount));
}

// How many pieces of an item came back already.
export function quantityReturned(order, sku) {
  const items = order.refunds.flatMap((refund) => refund.items).filter((item) => item.sku === sku);
  return sum(items.map((item) => item.quantity));
}

// Pays back a whole order, or what is left of it, with the shipping: one that the customer sent back,
// or one that was cancelled after payment.
export function refundOrder(store, orderId, now = new Date()) {
  const order = store.getOrder(orderId);
  const left = itemsLeft(order);
  if (left.length === 0) throw new ShopError('already-refunded', `Order ${order.id} was paid back already`);
  if (amountPaid(order) === 0) throw new ShopError('not-paid', `Order ${order.id} was never paid`);
  if (order.status !== 'cancelled') return refundItems(store, orderId, left, now);

  // A cancelled order gave its items back when it was cancelled. Doing it here again would invent stock.
  const refund = { items: left, amount: amountPaid(order), at: now.toISOString() };
  return store.saveOrder({ ...order, refunds: [refund] });
}

// Pays back some items of an order that was shipped, for example [{ sku: 'MUG-BLUE', quantity: 1 }].
// The customer gets exactly what was paid for them, after the discount. The shipping is paid back only when
// nothing of the order is left with the customer. Then the order is "returned"; until then it stays "shipped".
export function refundItems(store, orderId, items, now = new Date()) {
  const order = store.getOrder(orderId);
  const returned = withStatus(order, 'returned');
  if (!returnsAreOpen(order, now)) throw new ShopError('too-late', `Order ${order.id} can no longer be sent back`);
  checkItems(order, items);

  const back = items.map(({ sku, quantity }) => ({ sku, quantity }));
  const complete = sum(back.map((item) => item.quantity)) === sum(itemsLeft(order).map((item) => item.quantity));
  const amount = sum(back.map((item) => paidFor(order, item))) + (complete ? order.shipping : 0);
  const refunds = [...order.refunds, { items: back, amount, at: now.toISOString() }];

  putBack(store, back);
  return store.saveOrder({ ...(complete ? returned : order), refunds });
}

function itemsLeft(order) {
  return order.lines
    .map(({ sku, quantity }) => ({ sku, quantity: quantity - quantityReturned(order, sku) }))
    .filter((item) => item.quantity > 0);
}

// What was paid for the next pieces of a line. A line of 3 pieces for 10.00 cannot be split evenly, so this takes the
// difference of two rounded running totals: whatever comes back when, all pieces together give what the line cost.
function paidFor(order, { sku, quantity }) {
  const i = order.lines.findIndex((line) => line.sku === sku);
  const paid = paidPerLine(order)[i];
  const upTo = (pieces) => Math.round((paid * pieces) / order.lines[i].quantity);
  const before = quantityReturned(order, sku);
  return upTo(before + quantity) - upTo(before);
}

function checkItems(order, items) {
  if (!Array.isArray(items) || items.length === 0) throw new ShopError('no-lines', 'Choose at least one item to send back');
  if (new Set(items.map((item) => item.sku)).size < items.length) {
    throw new ShopError('double-line', 'Name each item only once');
  }
  const left = new Map(itemsLeft(order).map((item) => [item.sku, item.quantity]));
  for (const { sku, quantity } of items) {
    if (!Number.isInteger(quantity) || quantity < 1) {
      throw new ShopError('bad-quantity', `The quantity of ${sku} must be 1 or more`);
    }
    if (quantity > (left.get(sku) ?? 0)) {
      throw new ShopError('too-many', `Only ${left.get(sku) ?? 0} of ${sku} can still come back from order ${order.id}`);
    }
  }
}
