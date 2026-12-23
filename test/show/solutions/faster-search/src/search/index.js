import { orderText, plain, wordsOf } from './words.js';

// Knows for each word which orders have it, so that a search does not read the orders.
// It follows the store: a new or changed order, and a customer with a new name, are found at once.
export function createSearchIndex(store) {
  const ordersWith = new Map(); // word -> ids of the orders that have it
  const wordsIn = new Map(); // id of an order -> its words, to take it out again
  const ordersOf = new Map(); // id of a customer -> ids of the orders

  function put(order) {
    for (const word of wordsIn.get(order.id) ?? []) remove(ordersWith, word, order.id);
    const words = new Set(wordsOf(orderText(order, store.getCustomer(order.customerId))).map(plain));
    for (const word of words) add(ordersWith, word, order.id);
    wordsIn.set(order.id, words);
    add(ordersOf, order.customerId, order.id);
  }

  store.allOrders().forEach(put);
  store.onSave('order', put);
  store.onSave('customer', (customer) => {
    for (const id of ordersOf.get(customer.id) ?? []) put(store.getOrder(id));
  });

  return {
    // The ids of the orders that have, for every start, a word that begins with it.
    find(starts) {
      let found = null;
      for (const start of starts) {
        const matches = new Set();
        for (const [word, ids] of ordersWith) {
          if (!word.startsWith(start)) continue;
          for (const id of ids) if (found === null || found.has(id)) matches.add(id);
        }
        found = matches;
      }
      return [...(found ?? [])];
    },
  };
}

function add(sets, key, id) {
  const set = sets.get(key);
  if (set) set.add(id);
  else sets.set(key, new Set([id]));
}

function remove(sets, key, id) {
  const set = sets.get(key);
  set.delete(id);
  if (set.size === 0) sets.delete(key);
}
