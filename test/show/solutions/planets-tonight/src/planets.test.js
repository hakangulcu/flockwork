import assert from 'node:assert/strict';
import { test } from 'node:test';
import { planets } from '../data/planets.js';
import { planetsTonight } from './planets.js';

test('says where the planets stand', () => {
  assert.deepEqual(planetsTonight(planets, 50, 12), ['Venus: low in the west', 'Jupiter: halfway up in the west']);
});

test('says so when there is none', () => {
  assert.deepEqual(planetsTonight([], 50, 12), ['No planet is up now']);
});
