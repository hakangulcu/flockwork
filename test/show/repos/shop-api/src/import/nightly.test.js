import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { orderTotal } from '../orders/totals.js';
import { sampleShop } from '../sample.js';
import { parseAmount } from './amounts.js';
import { runNightlyImport } from './nightly.js';

const row = (number, price) => ({
  number,
  placedAt: '2026-11-16T18:20:00.000Z',
  customer: { name: 'Lotte Maas', email: 'lotte.maas@example.com', city: 'Breda' },
  lines: [{ sku: 'LAMP-ALVA', quantity: 2, price }],
  discount: '5.00',
  shipping: '4.95',
});

test('amounts become cents, and anything unclear is refused', () => {
  assert.equal(parseAmount('1204.50'), 120450);
  assert.equal(parseAmount('49'), 4900);
  for (const text of ['', '49.5', '-3.00', '€49.00']) assert.throws(() => parseAmount(text), { code: 'bad-amount' });
});

test('good orders come in paid, bad ones are left out and logged', (t) => {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'nightly-import-'));
  t.after(() => rmSync(folder, { recursive: true }));
  const { store } = sampleShop();
  const files = [{ shop: 'shop-nl', orders: [row('NL-1', '47.50'), row('NL-2', 'free'), row('NL-1', '47.50')] }];

  const { imported, leftOut } = runNightlyImport(store, files, { folder });

  assert.equal(imported, 1);
  assert.equal(store.getOrder('NL-1').status, 'paid');
  assert.equal(orderTotal(store.getOrder('NL-1')), 9495);
  assert.deepEqual(leftOut.map((entry) => entry.order.number), ['NL-2']);
  const log = readFileSync(path.join(folder, 'import.log'), 'utf8');
  assert.match(log, /WARN {2}shop-nl: NL-2 left out: "free" is not an amount/);
  assert.match(log, /shop-nl: NL-1 is here already, skipped/);
  assert.match(log, /done: 1 imported, 1 left out/);
});
