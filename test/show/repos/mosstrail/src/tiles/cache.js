// Keeps tiles on the phone. When it is full, the oldest goes.
export function createCache(most = 500) {
  const kept = new Map();
  return {
    has: (tile) => kept.has(tile),
    get: (tile) => kept.get(tile) ?? null,
    put(tile, picture) {
      kept.delete(tile);
      kept.set(tile, picture);
      if (kept.size > most) kept.delete(kept.keys().next().value);
    },
    get size() {
      return kept.size;
    },
  };
}
