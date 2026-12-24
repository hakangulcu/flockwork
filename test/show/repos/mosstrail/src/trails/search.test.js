import assert from 'node:assert/strict';
import { test } from 'node:test';
import { searchTrails } from './search.js';
import { allTrails } from './trails.js';

const found = (question) => searchTrails(allTrails(), question).map((t) => t.id);

test('finds a trail by the start of its words', () => {
  assert.deepEqual(found('rid lo'), ['ridge-loop']);
  assert.deepEqual(found('lower valley'), ['heron-lake', 'chapel-way']);
});

test('does not mind accents and capitals', () => {
  assert.deepEqual(found('CAFE'), ['cafe-cote']);
});

test('finds nothing for an empty question', () => {
  assert.deepEqual(found('  '), []);
});
