import { ShopError } from '../errors.js';
import { putBack, reserve } from '../stock/stock.js';
import { withStatus } from './status.js';
import { linesTotal } from './totals.js';

// Places an order and reserves its items. Prices are copied into the lines, because they may change in the shop later.
// The country shops send their own number, date and prices.
export function placeOrder(store, wish, now = new Date()) {
  store.getCustomer(wish.customerId);
  const lines = wish.lines.map(({ sku, quantity, price }) => {
    const item = store.getItem(sku);
    return { sku, name: item.name, quantity, price: price ?? item.price };
  });
  checkLines(lines);

  const order = {
    id: wish.id ?? store.nextOrderId(),
    customerId: wish.customerId,
    placedAt: wish.placedAt ?? now.toISOString(),
    shippedAt: null,
    status: 'new',
    lines,
    discount: wish.discount ?? 0,
    shipping: wish.shipping ?? 0,
    payments: [],
    refunds: [],
  };
  if (order.discount > linesTotal(order)) throw new ShopError('bad-discount', 'The discount is more than the items cost');

  reserve(store, lines);
  return store.saveOrder(order);
}

export function shipOrder(store, orderId, now = new Date()) {
  const order = withStatus(store.getOrder(orderId), 'shipped');
  return store.saveOrder({ ...order, shippedAt: now.toISOString() });
}

// Cancels an order that was not shipped yet and frees its items. If it was paid, refundOrder pays the money back.
export function cancelOrder(store, orderId) {
  const order = withStatus(store.getOrder(orderId), 'cancelled');
  putBack(store, order.lines);
  return store.saveOrder(order);
}

function checkLines(lines) {
  if (lines.length === 0) throw new ShopError('no-lines', 'An order needs at least one item');
  for (const line of lines) {
    if (!Number.isInteger(line.quantity) || line.quantity < 1) {
      throw new ShopError('bad-quantity', `The quantity of ${line.sku} must be 1 or more`);
    }
  }
  // Payments and stock find a line by its sku, so an item may be on one line only.
  if (new Set(lines.map((line) => line.sku)).size < lines.length) {
    throw new ShopError('double-line', 'Each item can be on one line only');
  }
}
