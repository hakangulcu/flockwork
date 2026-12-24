import assert from 'node:assert/strict';
import { test } from 'node:test';
import { recipes } from '../data/recipes.js';
import { shelf } from '../data/shelf.js';
import { missingFor } from './shopping.js';

test('says what is missing for a recipe', () => {
  assert.deepEqual(missingFor(recipes.find((r) => r.id === 'pea-risotto'), shelf), ['rice', 'peas']);
});
