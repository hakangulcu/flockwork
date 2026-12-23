import { ShopError } from '../errors.js';
import { formatMoney, sum } from '../money.js';
import { withStatus } from '../orders/status.js';
import { orderTotal } from '../orders/totals.js';

export function amountPaid(order) {
  return sum(order.payments.map((payment) => payment.amount));
}

// Records money that came in. An order can be paid in parts, for example with a gift card and a bank card;
// it becomes "paid" with the last one.
export function recordPayment(store, orderId, { method, amount }, now = new Date()) {
  const order = store.getOrder(orderId);
  const open = orderTotal(order) - amountPaid(order);
  if (order.status !== 'new') throw new ShopError('wrong-status', `Order ${order.id} takes no payment, it is ${order.status}`);
  if (!Number.isInteger(amount) || amount <= 0) throw new ShopError('bad-amount', 'A payment must be more than zero');
  if (amount > open) throw new ShopError('too-much', `Only ${formatMoney(open)} of order ${order.id} is still open`);

  const payment = { method, amount, at: now.toISOString() };
  const paid = { ...order, payments: [...order.payments, payment] };
  return store.saveOrder(amount === open ? withStatus(paid, 'paid') : paid);
}
