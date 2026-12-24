import assert from 'node:assert/strict';
import { test } from 'node:test';
import { routeOf } from '../route/route.js';
import { trailOf } from '../trails/trails.js';
import { createCache } from './cache.js';
import { keepRoute } from './keep.js';
import { pictureFor } from './show.js';
import { tilesOf } from './tiles.js';

const route = routeOf(trailOf('ridge-loop'));
const noSignal = async () => {
  throw new Error('no signal');
};

test('a kept route shows its map without a signal', async () => {
  const cache = createCache();
  await keepRoute(route, cache, async (tile) => `picture of ${tile}`);
  for (const tile of tilesOf(route)) assert.equal(await pictureFor(tile, cache, noSignal), `picture of ${tile}`);
});

test('a tile that did not load is asked for again', async () => {
  const cache = createCache();
  assert.equal((await keepRoute(route, cache, noSignal)).kept, 0);
  const [tile] = tilesOf(route);
  assert.equal(await pictureFor(tile, cache, async () => 'picture'), 'picture');
});
