import { ShopError } from '../errors.js';

// `available` is what can still be sold. Items of open orders are already taken off.

// Takes the items of an order off the stock. All or nothing: it checks every line before it changes one.
export function reserve(store, lines) {
  for (const { sku, quantity } of lines) {
    const item = store.getItem(sku);
    if (item.available < quantity) {
      throw new ShopError('out-of-stock', `Only ${item.available} of ${item.name} left, not ${quantity}`);
    }
  }
  for (const { sku, quantity } of lines) change(store, sku, -quantity);
}

// The only way back into stock, for cancelled orders and for returns. Call it once for each item that comes back.
export function putBack(store, lines) {
  for (const { sku, quantity } of lines) change(store, sku, quantity);
}

// New items from the supplier.
export function receive(store, sku, quantity) {
  if (!Number.isInteger(quantity) || quantity < 1) throw new ShopError('bad-quantity', 'A delivery has at least one item');
  return change(store, sku, quantity);
}

function change(store, sku, difference) {
  const item = store.getItem(sku);
  return store.saveItem({ ...item, available: item.available + difference });
}
