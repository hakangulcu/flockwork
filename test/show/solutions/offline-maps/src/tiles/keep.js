import { pictureFor } from './show.js';
import { tilesOf } from './tiles.js';

// Keeps the map of a route on the phone, before the hike. Says how many of its tiles are there: a tile that did not load is not
// kept, so that the map asks for it again when there is a signal.
export async function keepRoute(route, cache, load) {
  const tiles = tilesOf(route);
  for (const tile of tiles) await pictureFor(tile, cache, load);
  return { kept: tiles.filter((tile) => cache.has(tile)).length, of: tiles.length };
}
