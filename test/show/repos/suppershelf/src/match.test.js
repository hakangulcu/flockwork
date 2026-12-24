import assert from 'node:assert/strict';
import { test } from 'node:test';
import { recipes } from '../data/recipes.js';
import { shelf } from '../data/shelf.js';
import { cookable } from './match.js';

test('offers only what can be cooked now', () => {
  const ids = cookable(recipes, shelf).map((r) => r.id);
  assert.deepEqual([...ids].sort(), ['carrot-salad', 'potato-pan', 'spinach-omelette', 'tomato-soup']);
});

test('offers nothing from an empty shelf', () => {
  assert.deepEqual(cookable(recipes, []), []);
});
