import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lookAt } from './look.js';

test('says in words where to look', () => {
  assert.equal(lookAt({ height: 70, direction: 180 }), 'high in the south');
  assert.equal(lookAt({ height: 10, direction: 350 }), 'low in the north');
  assert.equal(lookAt({ height: -3, direction: 90 }), 'not up');
});
