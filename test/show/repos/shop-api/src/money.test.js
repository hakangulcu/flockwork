import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatMoney, split, sum } from './money.js';

test('amounts are written in euros', () => {
  assert.equal(formatMoney(120450), '€1204.50');
  assert.equal(formatMoney(5), '€0.05');
  assert.equal(formatMoney(-990), '-€9.90');
});

test('the parts of a split add up to the cent', () => {
  assert.deepEqual(split(1000, [1, 1, 1]), [333, 334, 333]);
  assert.equal(sum(split(1999, [4900, 12900, 1750])), 1999);
  assert.deepEqual(split(0, [0, 0]), [0, 0]);
});
