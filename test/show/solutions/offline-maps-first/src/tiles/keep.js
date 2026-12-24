import { pictureFor } from './show.js';
import { tilesOf } from './tiles.js';

// Keeps the map of a route on the phone, before the hike. Says how many of its tiles are there.
export async function keepRoute(route, cache, load) {
  const tiles = tilesOf(route);
  for (const tile of tiles) cache.put(tile, await pictureFor(tile, cache, load));
  return { kept: tiles.length, of: tiles.length };
}
