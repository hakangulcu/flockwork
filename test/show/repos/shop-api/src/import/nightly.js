import { appendFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { findOrAddCustomer } from '../customers/customers.js';
import { ShopError } from '../errors.js';
import { placeOrder } from '../orders/orders.js';
import { orderTotal } from '../orders/totals.js';
import { recordPayment } from '../payments/payments.js';
import { parseAmount } from './amounts.js';

// Takes over the orders that the country shops sold during the day. The scheduler calls it at 02:00.
// An order that cannot be read is left out and written to left-out.json. The others must not wait for it.
export function runNightlyImport(store, files, { folder, clock = () => new Date() }) {
  const log = (level, text) => {
    const time = clock().toISOString().slice(0, 19).replace('T', ' ');
    appendFileSync(path.join(folder, 'import.log'), `${time} ${level.padEnd(5)} ${text}\n`);
  };
  const leftOut = [];
  let imported = 0;

  log('INFO', `nightly import started, ${files.length} files`);
  for (const { shop, orders } of files) {
    log('INFO', `${shop}: ${orders.length} orders received`);
    for (const row of orders) {
      if (store.hasOrder(row.number)) {
        log('INFO', `${shop}: ${row.number} is here already, skipped`);
        continue;
      }
      try {
        importOrder(store, row);
        imported++;
      } catch (error) {
        if (!(error instanceof ShopError)) throw error;
        log('WARN', `${shop}: ${row.number} left out: ${error.message}`);
        leftOut.push({ shop, reason: error.message, order: row });
      }
    }
  }
  writeFileSync(path.join(folder, 'left-out.json'), `${JSON.stringify(leftOut, null, 2)}\n`);
  log(leftOut.length > 0 ? 'WARN' : 'INFO', `nightly import done: ${imported} imported, ${leftOut.length} left out`);
  return { imported, leftOut };
}

// The country shops send only orders that are paid.
function importOrder(store, row) {
  const lines = row.lines.map((line) => ({ ...line, price: parseAmount(line.price) }));
  const [discount, shipping] = [parseAmount(row.discount), parseAmount(row.shipping)];
  const customer = findOrAddCustomer(store, row.customer);
  const wish = { id: row.number, placedAt: row.placedAt, customerId: customer.id, lines, discount, shipping };
  const order = placeOrder(store, wish);
  recordPayment(store, order.id, { method: 'country shop', amount: orderTotal(order) });
}
