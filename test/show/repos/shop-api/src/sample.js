import { addCustomer } from './customers/customers.js';
import { createStore } from './store.js';

// A small shop to try things in: the tests and `npm start` use it.
export function sampleShop() {
  const store = createStore();
  store.saveItem({ sku: 'LAMP-ALVA', name: 'Desk lamp Alva', price: 4900, available: 12 });
  store.saveItem({ sku: 'SHELF-OAK', name: 'Oak wall shelf', price: 12900, available: 5 });
  store.saveItem({ sku: 'MUG-BLUE', name: 'Stoneware mug, blue', price: 1750, available: 40 });
  store.saveItem({ sku: 'BLANKET-NORA', name: 'Wool blanket Nora', price: 8995, available: 8 });
  const mara = addCustomer(store, { name: 'Mara Berg', email: 'mara.berg@example.com', city: 'Ghent' });
  const jonas = addCustomer(store, { name: 'Jonas Vidal', email: 'jonas.vidal@example.com', city: 'Utrecht' });
  return { store, mara, jonas };
}
