// How many rows the list of those that finished may have: the size of the map is chosen without it (camera.ts), then it gets the rows
// that still have room, down to none. Without a list the card counts them. Counted when the map is fitted, when something on it
// changed and when another chat unfolds, never in each frame.
import { SMALL, fitted, anew } from './camera';
import { layout } from './layout';
import { MIN, level, type Model } from './model';

const [SPARE, SURE] = [60, 600]; // a row comes back when so many px more are free, and still are after so many ms

// What stands on the map with so many rows, and how large that would be.
function sizeWith(m: Model, rows: number, spare = 0): number {
  m.rows = rows;
  layout(m);
  if (m.beyond.length) layout(m); // a chat of another project gives way to the list
  anew(m);
  return fitted(m, spare)[0];
}
// Says for each number of rows whether it costs nothing: no word, and no card that he put somewhere its place.
function costs(m: Model): (rows: number, spare?: number) => boolean {
  const alone = sizeWith(m, 0);
  if (!m.all && alone < SMALL) return (rows) => rows === 0; // it is larger than the window already
  const least = Math.min(alone, SMALL) - 0.0005;
  const put = m.chats.filter((c) => m.places.has(c.id)).map((c) => [c, c.X, c.Y] as const);
  return (rows, spare) => sizeWith(m, rows, spare) >= least && put.every(([c, x, y]) => Math.abs(c.X - x) + Math.abs(c.Y - y) < 0.5);
}
function most(m: Model, from: number, fits: (rows: number) => boolean): number {
  let n = from;
  while (n > 0 && !fits(n)) n--;
  return n;
}
// The map is fitted: nothing on it moves, all of it is new.
export function countRows(m: Model): void {
  [m.rowsOf, m.lost, m.free, m.recount] = [m.unfolded, -Infinity, null, false];
  m.rows = m.unfolded ? most(m, level(m, 'list'), costs(m)) : 0;
  sizeWith(m, m.rows);
}

// While the day goes on. A row that has no room any more goes at once; one comes back a minute later at the earliest.
export function recountRows(m: Model): void {
  m.recount = false;
  if (m.rowsOf !== m.unfolded) {
    const rows = m.unfolded ? asIfStill(m, () => most(m, level(m, 'list'), costs(m))) : 0;
    [m.rowsOf, m.rows, m.lost, m.free] = [m.unfolded, rows, -Infinity, null];
    return;
  }
  const c = m.byId.get(m.unfolded ?? '');
  if (c?.is !== 'chat' || !c.done.length) return;
  const [had, top] = [Math.min(m.rows, level(m, 'list')), level(m, 'list')];
  const rested = m.now - m.lost >= MIN;
  const [rows, more] = asIfStill(m, () => {
    const fits = costs(m);
    const n = most(m, had, fits);
    return [n, n === had && n < top && rested && fits(n + 1, SPARE)] as const;
  });
  if (rows < had) m.lost = m.now;
  m.free = more ? (m.free ?? m.now) : null;
  const next = more && m.now - m.free! >= SURE ? rows + 1 : rows;
  if (next === m.rows) return;
  if (next > rows) m.free = null;
  else m.loose = 1.2; // the map takes back the room of the list
  m.rows = next;
}

// Lays the map as it would stand at rest, and puts all back: what glides goes on gliding from where it is.
function asIfStill<T>(m: Model, look: () => T): T {
  const all: object[] = [m, m.him, ...m.chats, ...m.agents, ...m.chats.flatMap((c) => c.parts), ...m.bunches, ...m.beyond, ...m.talks.values()];
  const inner = m.chats.flatMap((c) => [c.ext, c.bow, c.lev, c.low]);
  const was = [...all, ...inner].map((o) => [o, { ...o }] as const);
  try {
    m.alive = false;
    return look();
  } finally {
    for (const [o, before] of was) {
      for (const key of Object.keys(o)) if (!(key in before)) delete (o as Record<string, unknown>)[key];
      Object.assign(o, before);
    }
  }
}
