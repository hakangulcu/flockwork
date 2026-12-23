import { sum } from '../money.js';
import { amountPaid } from '../payments/payments.js';
import { amountRefunded } from '../payments/refunds.js';

// All orders of a customer, the newest first.
export function ordersOf(store, customerId) {
  return store
    .allOrders()
    .filter((order) => order.customerId === customerId)
    .sort((a, b) => b.placedAt.localeCompare(a.placedAt));
}

// What a customer has spent, less what was paid back.
export function amountSpent(store, customerId) {
  return sum(ordersOf(store, customerId).map((order) => amountPaid(order) - amountRefunded(order)));
}
