import { ShopError } from '../errors.js';

// Reads an amount from the file of a country shop, such as "1204.50", and gives cents.
// It is strict on purpose: an amount that is guessed wrong is worse than an order that waits a day.
export function parseAmount(text) {
  const match = /^(\d+)(?:\.(\d{2}))?$/.exec(text);
  if (!match) throw new ShopError('bad-amount', `"${text}" is not an amount`);
  const [, euros, cents = '00'] = match;
  return Number(euros) * 100 + Number(cents);
}
