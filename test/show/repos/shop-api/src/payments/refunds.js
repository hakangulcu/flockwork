import { ShopError } from '../errors.js';
import { sum } from '../money.js';
import { returnsAreOpen } from '../orders/returns.js';
import { withStatus } from '../orders/status.js';
import { putBack } from '../stock/stock.js';
import { amountPaid } from './payments.js';

export function amountRefunded(order) {
  return sum(order.refunds.map((refund) => refund.amount));
}

// Pays back a whole order, with the shipping: one that the customer sent back, or one that was cancelled after payment.
export function refundOrder(store, orderId, now = new Date()) {
  const order = store.getOrder(orderId);
  if (order.refunds.length > 0) throw new ShopError('already-refunded', `Order ${order.id} was paid back already`);
  if (amountPaid(order) === 0) throw new ShopError('not-paid', `Order ${order.id} was never paid`);

  const refund = { amount: amountPaid(order), at: now.toISOString() };
  const refunded = { ...order, refunds: [refund] };

  // A cancelled order gave its items back when it was cancelled. Doing it here again would invent stock.
  if (order.status === 'cancelled') return store.saveOrder(refunded);

  const returned = withStatus(refunded, 'returned');
  if (!returnsAreOpen(order, now)) throw new ShopError('too-late', `Order ${order.id} can no longer be sent back`);
  putBack(store, order.lines);
  return store.saveOrder(returned);
}
