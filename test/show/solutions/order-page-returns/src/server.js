import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { cartPage } from './pages/cart.js';
import { orderPage } from './pages/order.js';
import { ordersPage } from './pages/orders.js';
import { cart, olderOrder, order } from './sample.js';

// Shows the pages with sample data, for work on them.
const css = readFileSync(new URL('../styles/shop.css', import.meta.url));
const orders = [order, olderOrder];

createServer((request, response) => {
  const { pathname, searchParams } = new URL(request.url, 'http://shop');
  const send = (type, body, status = 200) => response.writeHead(status, { 'content-type': `${type}; charset=utf-8` }).end(body);

  if (pathname === '/shop.css') return send('text/css', css);
  if (pathname === '/cart') return send('text/html', cartPage(cart));
  if (pathname === '/' || pathname === '/orders') return send('text/html', ordersPage(orders));
  const wanted = orders.find(({ id }) => pathname === `/orders/${id}`);
  if (wanted) return send('text/html', orderPage(wanted, { picked: Object.fromEntries(searchParams) }));
  send('text/plain', 'This page does not exist.', 404);
}).listen(4100, '127.0.0.1', () => console.log('Web shop on http://127.0.0.1:4100'));
