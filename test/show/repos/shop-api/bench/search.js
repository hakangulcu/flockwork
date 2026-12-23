// Measures the search as the support team uses it: 20 questions to a shop with 20,000 orders.
import { performance } from 'node:perf_hooks';
import { addCustomer } from '../src/customers/customers.js';
import { placeOrder } from '../src/orders/orders.js';
import { searchOrders } from '../src/search/search.js';
import { createStore } from '../src/store.js';

const ORDERS = 20_000;
const FIRST = ['Mara', 'Jonas', 'Lotte', 'Emil', 'Ida', 'René', 'Sofia', 'Anton', 'Clara', 'Hugo', 'Zoë', 'Milan'];
const LAST = ['Berg', 'Vidal', 'Maas', 'Holm', 'Keller', 'Dumont', 'Lindqvist', 'Novak', 'Peeters', 'Rossi', 'Sommer'];
const CITIES = ['Ghent', 'Utrecht', 'Bremen', 'Lyon', 'Antwerp', 'Breda', 'Liège', 'Aachen'];
const THINGS = ['Desk lamp', 'Wall shelf', 'Stoneware mug', 'Wool blanket', 'Side table', 'Linen cushion', 'Glass vase'];
const MODELS = ['Alva', 'Nora', 'Oak', 'Fjord', 'Blue', 'Terra', 'Sand', 'Ash', 'Moss'];

function bigShop() {
  const store = createStore();
  const skus = THINGS.flatMap((thing) =>
    MODELS.map((model) => {
      const sku = `${thing.split(' ')[1]}-${model}`.toUpperCase();
      return store.saveItem({ sku, name: `${thing} ${model}`, price: 1500 + sku.length * 450, available: 1e6 }).sku;
    }),
  );
  for (let i = 0; i < 4_000; i++) {
    const [first, last] = [FIRST[i % FIRST.length], LAST[i % LAST.length]];
    addCustomer(store, { name: `${first} ${last}`, email: `${first}.${last}.${i}@example.com`, city: CITIES[i % CITIES.length] });
  }
  const customers = store.allCustomers();
  for (let i = 0; i < ORDERS; i++) {
    const lines = [];
    for (let n = 0; n <= i % 6; n++) lines.push({ sku: skus[(i * 7 + n * 11) % skus.length], quantity: 1 + (i % 2) });
    const placedAt = new Date(Date.UTC(2026, 0, 1) + i * 25 * 60_000);
    placeOrder(store, { customerId: customers[(i * 13) % customers.length].id, lines, shipping: 495 }, placedAt);
  }
  return store;
}

const questions = [
  '4711', 'desk lamp berg', 'lindqvist', 'zoe rossi', 'wool blanket nora', 'clara.novak', 'stoneware mug ghent', 'new liege vase',
  '18020', 'hugo peeters', 'side table keller', 'emil holm', 'linen cushion moss', 'rene dumont', 'wall shelf oak lyon', '20500',
  'new sofia', 'desk lamp fjord peeters', 'glass vase ash bremen', 'milan 2026-11',
];

const store = bigShop();
searchOrders(store, 'warm up'); // the first search is not counted

const start = performance.now();
for (const question of questions) searchOrders(store, question);
const took = performance.now() - start;

const time = took >= 1000 ? `${(took / 1000).toFixed(1)} s` : `${took.toFixed(0)} ms`;
const each = took / questions.length;
const count = ORDERS.toLocaleString('en-GB');
console.log(`${questions.length} searches in ${count} orders: ${time} (${each.toFixed(each < 10 ? 1 : 0)} ms each)`);
