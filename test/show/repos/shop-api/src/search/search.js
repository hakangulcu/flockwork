import { orderText, plain, wordsOf } from './words.js';

// Finds orders for the support team, the newest first. Every word of the question must be the start of a word in the order.
export function searchOrders(store, question, { limit = 20 } = {}) {
  const asked = wordsOf(question);
  if (asked.length === 0) return [];
  return store
    .allOrders()
    .filter((order) => {
      const words = wordsOf(orderText(order, store.getCustomer(order.customerId)));
      return asked.every((start) => words.some((word) => isStartOf(start, word)));
    })
    .sort((a, b) => b.placedAt.localeCompare(a.placedAt))
    .slice(0, limit);
}

function isStartOf(start, word) {
  return plain(word).startsWith(plain(start));
}
