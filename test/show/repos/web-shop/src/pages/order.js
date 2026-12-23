import { formatDate, formatPrice } from '../format.js';
import { html } from '../html.js';
import { layout } from '../layout.js';

export const STATUS = {
  new: 'Waiting for your payment',
  paid: 'We are packing it',
  shipped: 'Sent',
  returned: 'Sent back',
  cancelled: 'Cancelled',
};

// One order in detail. It takes an order as the Shop API sends it.
export function orderPage(order) {
  return layout(
    `Order ${order.id}`,
    html`<p class="status">${STATUS[order.status]}</p>
      <p>Placed on ${formatDate(order.placedAt)}${order.shippedAt && html`, sent on ${formatDate(order.shippedAt)}`}</p>
      <table class="lines">
        <thead>
          <tr><th>Item</th><th>Quantity</th><th>Price</th><th>Total</th></tr>
        </thead>
        <tbody>${order.lines.map(orderLine)}</tbody>
        <tfoot>
          ${order.discount > 0 && amountRow('Discount', -order.discount)}
          ${amountRow('Shipping', order.shipping)}
          ${amountRow('Total', order.total)}
        </tfoot>
      </table>`,
  );
}

function orderLine(line) {
  return html`
          <tr>
            <td>${line.name}</td>
            <td class="number">${line.quantity}</td>
            <td class="number">${formatPrice(line.price)}</td>
            <td class="number">${formatPrice(line.price * line.quantity)}</td>
          </tr>`;
}

function amountRow(name, cents) {
  return html`<tr><th colspan="3">${name}</th><td class="number">${formatPrice(cents)}</td></tr>`;
}
