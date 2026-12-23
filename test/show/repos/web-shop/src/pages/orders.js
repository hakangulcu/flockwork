import { formatDate, formatPrice } from '../format.js';
import { html } from '../html.js';
import { layout } from '../layout.js';
import { STATUS } from './order.js';

// All orders of a customer, in the order in which the Shop API sends them: the newest first.
export function ordersPage(orders) {
  if (orders.length === 0) return layout('My orders', html`<p>You have not ordered anything yet.</p>`);
  return layout(
    'My orders',
    html`<ul class="orders">${orders.map(
      (order) => html`
        <li>
          <a href="/orders/${order.id}">Order ${order.id}</a>
          <span>${formatDate(order.placedAt)}</span>
          <span>${STATUS[order.status]}</span>
          <span class="number">${formatPrice(order.total)}</span>
        </li>`,
    )}</ul>`,
  );
}
