import { ShopError } from './errors.js';

// Everything the shop knows, in memory. Records are never changed in place: save a changed copy instead.
// So every change of an order, a customer or an item passes through a save function here.
export function createStore() {
  const orders = new Map();
  const customers = new Map();
  const items = new Map();
  let lastOrder = 1000;
  let lastCustomer = 0;

  const find = (records, id, what) => {
    const record = records.get(id);
    if (!record) throw new ShopError('not-found', `There is no ${what} ${id}`);
    return record;
  };

  return {
    nextOrderId: () => String(++lastOrder),
    nextCustomerId: () => `C${++lastCustomer}`,

    hasOrder: (id) => orders.has(id),
    getOrder: (id) => find(orders, id, 'order'),
    allOrders: () => [...orders.values()],
    saveOrder(order) {
      orders.set(order.id, order);
      return order;
    },

    getCustomer: (id) => find(customers, id, 'customer'),
    allCustomers: () => [...customers.values()],
    saveCustomer(customer) {
      customers.set(customer.id, customer);
      return customer;
    },

    getItem: (sku) => find(items, sku, 'item'),
    allItems: () => [...items.values()],
    saveItem(item) {
      items.set(item.sku, item);
      return item;
    },
  };
}
