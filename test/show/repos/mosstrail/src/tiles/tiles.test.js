import assert from 'node:assert/strict';
import { test } from 'node:test';
import { routeOf } from '../route/route.js';
import { trailOf } from '../trails/trails.js';
import { createCache } from './cache.js';
import { pictureFor } from './show.js';
import { tilesOf } from './tiles.js';

test('a route lies on a few tiles, each named once', () => {
  const tiles = tilesOf(routeOf(trailOf('ridge-loop')));
  assert.equal(new Set(tiles).size, tiles.length);
  assert.match(tiles[0], /^14\/\d+\/\d+$/);
});

test('the oldest tile leaves a full cache', () => {
  const cache = createCache(2);
  for (const tile of ['a', 'b', 'c']) cache.put(tile, tile);
  assert.deepEqual([cache.has('a'), cache.has('b'), cache.has('c')], [false, true, true]);
});

test('without a signal a new tile is a white square', async () => {
  const load = async () => {
    throw new Error('no signal');
  };
  assert.equal(await pictureFor('14/1/2', createCache(), load), null);
});
