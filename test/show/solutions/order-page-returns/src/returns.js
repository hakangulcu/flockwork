const DAY = 24 * 60 * 60 * 1000;
const RETURN_DAYS = 30; // the same as in the Shop API

export function returnsAreOpen(order, now = new Date()) {
  return order.status === 'shipped' && now - new Date(order.shippedAt) <= RETURN_DAYS * DAY;
}

// How many pieces of a line the customer still has. `returned` is missing as long as nothing came back.
export function piecesLeft(line) {
  return line.quantity - (line.returned ?? 0);
}

// What the customer gets back for the picked pieces, in cents. `picked` has a quantity for each sku.
// It is the same rule as in the Shop API, which pays the money: the price after the discount, split to the cent,
// and the shipping only when nothing of the order is left with the customer.
export function refundFor(order, picked) {
  let amount = 0;
  let kept = 0;
  for (const line of order.lines) {
    const left = piecesLeft(line);
    const pieces = Math.min(Math.max(Math.trunc(picked[line.sku]) || 0, 0), left);
    const upTo = (count) => Math.round((line.paid * count) / line.quantity);
    const before = line.quantity - left;
    amount += upTo(before + pieces) - upTo(before);
    kept += left - pieces;
  }
  const complete = kept === 0;
  return { amount: complete ? amount + order.shipping : amount, complete };
}
