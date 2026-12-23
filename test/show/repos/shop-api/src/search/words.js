export function wordsOf(text) {
  return text.split(/[^\p{L}\p{M}\p{N}]+/u).filter((word) => word !== '');
}

// A word without accents and capitals, so that "Liège" is found with "liege".
export function plain(word) {
  return word.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

// Everything the support team can search an order by. The day is written like 2026-11-03.
export function orderText(order, customer) {
  const items = order.lines.map((line) => `${line.name} ${line.sku}`);
  const day = order.placedAt.slice(0, 10);
  return [order.id, order.status, day, customer.name, customer.email, customer.city, ...items].filter(Boolean).join(' ');
}
