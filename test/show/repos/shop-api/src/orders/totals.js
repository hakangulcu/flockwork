import { split, sum } from '../money.js';

export function linesTotal(order) {
  return sum(order.lines.map((line) => line.price * line.quantity));
}

export function orderTotal(order) {
  return linesTotal(order) - order.discount + order.shipping;
}

// What the customer really paid for each line. The discount belongs to the whole order, so every line
// carries its share of it. Without the shipping, the results add up to the total of the order.
export function paidPerLine(order) {
  const full = order.lines.map((line) => line.price * line.quantity);
  const discounts = split(order.discount, full);
  return full.map((amount, i) => amount - discounts[i]);
}
