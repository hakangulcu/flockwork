// What says the same as before stays the same object, so that only what changed is drawn again.
const SOON = 30_000;
// The last sign of life says the same for half a minute: a new one alone changes nothing that one sees.
export function same(a: unknown, b: unknown, key = ''): boolean {
  if (Object.is(a, b)) return true;
  if (key === 'lastAt' && typeof a === 'string' && typeof b === 'string') return Math.abs(Date.parse(a) - Date.parse(b)) < SOON;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b || Array.isArray(a) !== Array.isArray(b)) return false;
  const [x, y] = [a as Record<string, unknown>, b as Record<string, unknown>];
  const keys = Object.keys(x);
  return keys.length === Object.keys(y).length && keys.every((k) => k in y && same(x[k], y[k], k));
}

// Those that say the same as before are the same objects; and all of them together the same list.
export function kept<T extends { id: string }>(now: T[], was: readonly T[] = []): T[] {
  const old = new Map(was.map((x) => [x.id, x]));
  const out = now.map((x) => {
    const o = old.get(x.id);
    return o && same(o, x) ? o : x;
  });
  return out.length === was.length && out.every((x, i) => x === was[i]) ? (was as T[]) : out;
}
