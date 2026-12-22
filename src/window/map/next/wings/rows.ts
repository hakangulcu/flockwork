// How many rows the list of those that finished may have: the size of the map is chosen without it (camera.ts), then it gets the rows
// that still have room, down to none. Without a list the card counts them. Counted when the map is fitted, when a height or a place on
// it changed and when another chat unfolds: a count lays the map out several times, so there are few of them.
import { SMALL, fitted, anew } from './camera';
import { isCut } from './edge';
import { layout } from './layout';
import { MIN, level, one, type Chat, type Model } from './model';
import { ground } from '../hands/places';
import { half } from './paths';

const [SPARE, SURE] = [60, 600]; // a row comes back when so many px more are free, and still are after so many ms
const APART = 250; // ms between two counts while the day goes on

// What stands on the map with so many rows, and how large that would be.
// from: what the map remembered before the first try, so that no try changes who stands above whom for the next one.
function sizeWith(m: Model, rows: number, from: Model['laid'], spare = 0): number {
  [m.rows, m.laid] = [rows, from];
  layout(m);
  if (m.beyond.length) layout(m); // a chat of another project gives way to the list
  anew(m);
  return fitted(m, spare)[0];
}
// Says for each number of rows whether it costs nothing: no word, and no card its place where he put one somewhere.
function costs(m: Model, from: Model['laid']): (rows: number, spare?: number) => boolean {
  const alone = sizeWith(m, 0, from);
  if (isCut(m)) return (rows) => rows === 0; // it is larger than the window already
  const least = Math.min(alone, SMALL) - 0.0005;
  // What he placed is never pushed, and nobody comes up against it: above such a card the list has only the room that is free.
  const put = m.chats.filter((c) => m.places.has(c.id)).map((c) => [c, c.X, c.Y] as const);
  const gives = (c: Chat) => Math.abs(c.Y - (m.laid?.own.get(c.id) ?? c.Y));
  const given = m.places.size ? m.chats.map((c) => [c, gives(c)] as const) : [];
  return (rows, spare) =>
    sizeWith(m, rows, from, spare) >= least && put.every(([c, x, y]) => Math.abs(c.X - x) + Math.abs(c.Y - y) < 0.5) && given.every(([c, was]) => gives(c) < was + 0.5);
}
function most(m: Model, from: number, fits: (rows: number) => boolean): number {
  let n = from;
  while (n > 0 && !fits(n)) n--;
  return n;
}
// The map is fitted: nothing on it moves, all of it is new.
export function countRows(m: Model, from = m.laid): void {
  [m.rowsOf, m.lost, m.free, m.recount] = [m.unfolded, -Infinity, null, false];
  const rows = m.unfolded ? most(m, level(m, 'list'), costs(m, from)) : 0;
  if (rows !== m.rows || !m.unfolded) sizeWith(m, rows, from); // else it was laid out so just now
  note(m);
}

// What came or went, and the height each card will have: this is known at once, also while the map still glides there.
function newsOf(m: Model): string {
  const c = m.byId.get(m.unfolded ?? '');
  const last = c?.is === 'chat' ? c.done[0]?.id : '';
  return [m.VW, m.VH, m.unfolded, last, ...m.chats.map((q) => `${q.id},${Math.round(q.t.h)},${q.done.length},${q.agents.length}`)].join('|');
}
// And where it all stands: this is another one in each frame while the map glides.
function keyOf(m: Model): string {
  const px = (v: number) => Math.round(v * 10);
  return [m.top.right, m.top.bottom, m.level, m.KF, m.now - m.lost >= MIN, ...m.chats.map((c) => [c.X, c.Y, c.U, c.D, c.ext.L, c.ext.R].map(px).join())].join('|');
}
const note = (m: Model) => (m.counted = { news: newsOf(m), key: keyOf(m), now: m.now, clock: m.clock });
// Whether it is worth a count now. It keeps the map drawing while one has to wait.
function due(m: Model): boolean {
  const same = m.counted.news === newsOf(m);
  if (m.still === 0 && same) return false; // it glides: once more when it stands
  if (same && m.free === null && m.counted.key === keyOf(m)) return (m.recount = false);
  const waits = m.fresh || Math.max(m.now - m.counted.now, m.clock - m.counted.clock) < APART; // the frame in which news came has enough to do
  m.fresh = false;
  if (waits) m.moving = true;
  return !waits;
}

// While the day goes on. A row that has no room any more goes at the next count; one comes back a minute later at the earliest.
export function recountRows(m: Model): void {
  if (m.byName) return;
  if (m.rowsOf === m.unfolded && !due(m)) return;
  m.recount = false;
  note(m);
  if (m.rowsOf !== m.unfolded) {
    const rows = m.unfolded ? asIfStill(m, () => most(m, level(m, 'list'), costs(m, m.laid))) : 0;
    [m.rowsOf, m.rows, m.lost, m.free] = [m.unfolded, rows, -Infinity, null];
    return;
  }
  const c = m.byId.get(m.unfolded ?? '');
  if (c?.is !== 'chat' || !c.done.length) return;
  const [had, top] = [Math.min(m.rows, level(m, 'list')), level(m, 'list')];
  const rested = m.now - m.lost >= MIN;
  const [rows, more] = asIfStill(m, () => {
    const fits = costs(m, m.laid);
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

// How far down there is room under a card now: up to 12 above what is drawn below it. What he holds lies over the words.
export function roofOf(m: Model, c: Chat): number {
  const [H, r, low] = [half(m), one(m, 'him-r'), c.y + c.h! / 2];
  const all = [
    ...m.chats.filter((q) => q !== c && q.vis > 0.05 && (!m.hand.has(q.id) || m.hand.has(c.id))).flatMap((q) => ground(m, q).map((b) => [q.x + b[0], q.y + b[1], q.x + b[2], q.y + b[3]] as const)),
    ...m.bunches.map(({ frame: f }) => [f.x, f.y, f.x + 2 * H, f.y + m.head] as const),
    [m.him.x - r, m.him.y - r, m.him.x + r, m.him.y + r] as const,
  ];
  return Math.min(...all.filter(([x0, , x1, y1]) => x0 < c.x + H && x1 > c.x - H && y1 > low).map(([, y0]) => y0)) - 12;
}

// Lays the map as it would stand at rest, and puts all back: what glides goes on gliding from where it is.
export function asIfStill<T>(m: Model, look: () => T): T {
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
