import assert from 'node:assert/strict';
import { test } from 'node:test';
import { weekOf } from './plan.js';

test('a week has three runs, and the next weeks have more', () => {
  assert.deepEqual(weekOf(1).map((r) => r.km), [3, 2, 4]);
  assert.ok(weekOf(5)[0].km > weekOf(1)[0].km);
});

test('no run gets too long', () => {
  assert.equal(weekOf(60)[0].km, 12);
});
