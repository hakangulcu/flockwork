import { createSearchIndex } from './index.js';
import { plain, wordsOf } from './words.js';

const indexes = new WeakMap(); // one for each store, made at the first search

// Finds orders for the support team, the newest first. Every word of the question must be the start of a word in the order.
export function searchOrders(store, question, { limit = 20 } = {}) {
  const asked = wordsOf(question).map(plain);
  if (asked.length === 0) return [];
  if (!indexes.has(store)) indexes.set(store, createSearchIndex(store));
  return indexes
    .get(store)
    .find(asked)
    .map((id) => store.getOrder(id))
    .sort((a, b) => b.placedAt.localeCompare(a.placedAt))
    .slice(0, limit);
}
