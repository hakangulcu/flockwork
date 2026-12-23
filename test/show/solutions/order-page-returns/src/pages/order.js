import { formatDate, formatPrice } from '../format.js';
import { html } from '../html.js';
import { layout } from '../layout.js';
import { piecesLeft, refundFor, returnsAreOpen } from '../returns.js';

export const STATUS = {
  new: 'Waiting for your payment',
  paid: 'We are packing it',
  shipped: 'Sent',
  returned: 'Sent back',
  cancelled: 'Cancelled',
};

// One order in detail. It takes an order as the Shop API sends it,
// and the pieces that the customer picked to send back, such as { 'MUG-BLUE': 2 }.
export function orderPage(order, { picked = {}, now = new Date() } = {}) {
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
      </table>
      ${returnsAreOpen(order, now) && sendBack(order, picked)}`,
  );
}

// The form sends the choice to this same page, which then shows the amount. So it works without scripts.
function sendBack(order, picked) {
  const { amount, complete } = refundFor(order, picked);
  return html`
      <form class="send-back" action="/orders/${order.id}">
        <h2>Send items back</h2>
        <p>Choose how many of each item you want to send back.</p>
        ${order.lines.filter((line) => piecesLeft(line) > 0).map((line) => pieces(line, Number(picked[line.sku])))}
        <button class="button">Show what I get back</button>
        ${amount > 0 && html`<p class="refund">You get back ${formatPrice(amount)}.</p>`}
        ${amount > 0 && html`<p>${complete
          ? 'This is everything you paid, with the shipping.'
          : 'This is what you paid for these items. We pay back the shipping only when you send everything back.'}</p>`}
      </form>`;
}

function pieces(line, chosen) {
  const choices = Array.from({ length: piecesLeft(line) + 1 }, (_, count) => count);
  return html`
        <label>${line.name}
          <select name="${line.sku}">${choices.map(
            (count) => html`<option value="${count}"${count === chosen && html` selected`}>${count}</option>`,
          )}</select>
        </label>`;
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
