import { sum } from '../money.js';

const DAY = 24 * 60 * 60 * 1000;

// How many of an item were sold in the last 30 days.
export function soldLately(store, sku, now = new Date()) {
  const since = new Date(now - 30 * DAY).toISOString();
  const orders = store.allOrders().filter((order) => order.placedAt >= since && order.status !== 'cancelled');
  return sum(orders.flatMap((order) => order.lines.filter((line) => line.sku === sku).map((line) => line.quantity)));
}

// What to order from the suppliers: every item that would run out within a month at the pace of the last one.
export function itemsToReorder(store, now = new Date()) {
  return store
    .allItems()
    .map((item) => ({ sku: item.sku, name: item.name, missing: soldLately(store, item.sku, now) - item.available }))
    .filter((item) => item.missing > 0)
    .sort((a, b) => b.missing - a.missing);
}
