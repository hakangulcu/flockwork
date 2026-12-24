// The picture for a tile: from the phone if it is there, else from the network. Without a signal: null, a white square.
export async function pictureFor(tile, cache, load) {
  if (cache.has(tile)) return cache.get(tile);
  try {
    const picture = await load(tile);
    cache.put(tile, picture);
    return picture;
  } catch {
    return null;
  }
}
