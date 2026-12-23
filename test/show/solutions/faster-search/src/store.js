import { ShopError } from './errors.js';

// Everything the shop knows, in memory. Records are never changed in place: save a changed copy instead.
// So every change of an order, a customer or an item passes through a save function here.
export function createStore() {
  const orders = new Map();
  const customers = new Map();
  const items = new Map();
  const listeners = { order: [], customer: [] };
  let lastOrder = 1000;
  let lastCustomer = 0;

  const find = (records, id, what) => {
    const record = records.get(id);
    if (!record) throw new ShopError('not-found', `There is no ${what} ${id}`);
    return record;
  };

  // Keeps the record and tells everybody who follows this kind of record.
  const save = (kind, records, record) => {
    records.set(record.id, record);
    for (const listener of listeners[kind]) listener(record);
    return record;
  };

  return {
    // Calls the listener after every save of an "order" or a "customer".
    onSave: (kind, listener) => listeners[kind].push(listener),

    nextOrderId: () => String(++lastOrder),
    nextCustomerId: () => `C${++lastCustomer}`,

    hasOrder: (id) => orders.has(id),
    getOrder: (id) => find(orders, id, 'order'),
    allOrders: () => [...orders.values()],
    saveOrder: (order) => save('order', orders, order),

    getCustomer: (id) => find(customers, id, 'customer'),
    allCustomers: () => [...customers.values()],
    saveCustomer: (customer) => save('customer', customers, customer),

    getItem: (sku) => find(items, sku, 'item'),
    allItems: () => [...items.values()],
    saveItem(item) {
      items.set(item.sku, item);
      return item;
    },
  };
}
