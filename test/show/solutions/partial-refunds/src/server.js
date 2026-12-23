import { createServer } from 'node:http';
import { json } from 'node:stream/consumers';
import { ordersOf } from './customers/history.js';
import { ShopError } from './errors.js';
import { cancelOrder, placeOrder, shipOrder } from './orders/orders.js';
import { orderTotal, paidPerLine } from './orders/totals.js';
import { recordPayment } from './payments/payments.js';
import { quantityReturned, refundItems, refundOrder } from './payments/refunds.js';
import { sampleShop } from './sample.js';
import { searchOrders } from './search/search.js';

const routes = [
  ['GET', /^\/orders$/, (store, _, { query }) => searchOrders(store, query.get('search') ?? '').map(orderView)],
  ['POST', /^\/orders$/, (store, _, { body }) => orderView(placeOrder(store, body))],
  ['GET', /^\/orders\/([\w-]+)$/, (store, id) => orderView(store.getOrder(id))],
  ['POST', /^\/orders\/([\w-]+)\/payments$/, (store, id, { body }) => orderView(recordPayment(store, id, body))],
  ['POST', /^\/orders\/([\w-]+)\/ship$/, (store, id) => orderView(shipOrder(store, id))],
  ['POST', /^\/orders\/([\w-]+)\/cancel$/, (store, id) => orderView(cancelOrder(store, id))],
  ['POST', /^\/orders\/([\w-]+)\/refund$/, (store, id) => orderView(refundOrder(store, id))],
  ['POST', /^\/orders\/([\w-]+)\/returns$/, (store, id, { body }) => orderView(refundItems(store, id, body.items))],
  ['GET', /^\/customers\/(\w+)\/orders$/, (store, id) => ordersOf(store, id).map(orderView)],
];

// What the web shop gets to see of an order: the amounts are worked out here, so that no page has to do it. All in cents.
function orderView(order) {
  const paid = paidPerLine(order);
  const lines = order.lines.map((line, i) => ({ ...line, paid: paid[i], returned: quantityReturned(order, line.sku) }));
  return { ...order, lines, total: orderTotal(order) };
}

// Answers one request. It knows nothing of the network, so tests can call it.
export function answer(store, method, address, body = {}) {
  const url = new URL(address, 'http://shop');
  for (const [verb, pattern, act] of routes) {
    const match = verb === method && pattern.exec(url.pathname);
    if (!match) continue;
    try {
      return { status: 200, body: act(store, match[1], { body, query: url.searchParams }) };
    } catch (error) {
      if (!(error instanceof ShopError)) throw error;
      return { status: error.code === 'not-found' ? 404 : 400, body: { code: error.code, message: error.message } };
    }
  }
  return { status: 404, body: { code: 'no-such-page', message: `Nothing answers ${method} ${url.pathname}` } };
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) {
  const { store } = sampleShop();
  createServer(async (request, response) => {
    const send = (status, body) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    try {
      const body = request.method === 'POST' ? await json(request) : {};
      const { status, body: result } = answer(store, request.method, request.url, body);
      send(status, result);
    } catch (error) {
      console.error(error);
      send(error instanceof SyntaxError ? 400 : 500, { code: 'failed', message: 'The request could not be answered' });
    }
  }).listen(4000, '127.0.0.1', () => console.log('Shop API on http://127.0.0.1:4000'));
}
