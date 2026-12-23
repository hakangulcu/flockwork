import { formatPrice } from '../format.js';
import { html } from '../html.js';
import { layout } from '../layout.js';

export function cartPage(cart) {
  if (cart.lines.length === 0) return layout('Cart', html`<p>Your cart is empty.</p>`);
  const total = cart.lines.reduce((sum, line) => sum + line.price * line.quantity, 0);
  const short = cart.lines.some((line) => line.quantity > line.available);
  return layout(
    'Cart',
    html`<table class="lines">
        <tbody>${cart.lines.map(cartLine)}</tbody>
        <tfoot><tr><th colspan="2">Total without shipping</th><td class="number">${formatPrice(total)}</td></tr></tfoot>
      </table>
      ${short
        ? html`<p class="notice">Change the marked items before you order.</p>`
        : html`<a class="button" href="/checkout">Go to payment</a>`}`,
  );
}

function cartLine(line) {
  const left = line.available === 0 ? 'Sold out' : `Only ${line.available} left`;
  return html`
          <tr>
            <td>${line.name} ${line.quantity > line.available && html`<strong class="short">${left}</strong>`}</td>
            <td class="number">${line.quantity}</td>
            <td class="number">${formatPrice(line.price * line.quantity)}</td>
          </tr>`;
}
