import assert from 'node:assert/strict';
import { test } from 'node:test';
import { searchTrails } from './search.js';

test('reads the words of a trail once, however often it is searched', () => {
  let reads = 0;
  const trail = { name: 'Fox hill', region: 'Upper valley', get about() { reads++; return 'Short and steep'; } };
  const list = [trail];
  for (const question of ['fox', 'steep', 'lake']) searchTrails(list, question);
  assert.equal(reads, 1);
});
