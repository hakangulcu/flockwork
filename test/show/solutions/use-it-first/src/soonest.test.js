import assert from 'node:assert/strict';
import { test } from 'node:test';
import { recipes } from '../data/recipes.js';
import { shelf } from '../data/shelf.js';
import { cookable } from './match.js';

test('offers first what uses the food that keeps the shortest', () => {
  assert.deepEqual(cookable(recipes, shelf).map((r) => r.id), ['spinach-omelette', 'carrot-salad', 'tomato-soup', 'potato-pan']);
});
