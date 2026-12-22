// Where everything on the map stands, and what is linked to what. Pure: takes plain data, returns boxes and lines.
//
// A task is an area with the tree of its chats, as large as what is in it; the chats outside tasks stand in areas of their
// own, and areas can stand together in a group, in a frame. What the user placed stands there. The rest the app puts in rows,
// in the order the areas have, and of all lengths of a row it takes the one that shows the most in this window. Quiet and
// folded areas are slim, and come last.
//
// The map stays put. An event moves no area (`hold`): the one it is about uses the room it has, down to the next one below,
// and what does not fit is said shorter on its cards. Only what needs the user, a chat that comes in anew and what the user
// opens may push down what stands below, no further than it must. A new area takes a free place. The map is put in order
// again, in the same order, when the user asks for it, takes back what they opened, or was away for a while.
import { route, simplify, type Scene } from './lines';
import { MARGIN, scaleOf, type Room } from './view';
import { linesIn, widthOf } from './words';

export type Pt = [number, number];

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/* ---------- what goes in ---------- */

export interface MapChat {
  id: string;
  parent: string | null;
  heights: readonly number[]; // that its card can have, the best first: the lower ones say less
  quiet: boolean; // nothing goes on in it: outside a task it has no card, and is only counted
  needs?: boolean; // the user: it has a card in any case
}

export interface MapArea {
  key: string;
  name: string;
  kind: 'task' | 'loose' | 'offer'; // loose: chats outside tasks. offer: a suggested task
  slim: boolean;
  all?: boolean; // loose: the user wants to see its quiet chats too
  chosen?: string; // loose: a chat that has a card whatever it does, because the user opened it
  chats: MapChat[];
  trees?: { id: string; name: string; depths: number[] }[]; // agents the user unfolded, below all cards: how deep each line stands
}

// What the user arranged: groups of tasks, and the upper left corner of what stands where they put it, by the key of an area,
// or by the id of a group that has no tasks yet.
export interface MapGroup {
  id: string;
  name: string;
  tasks: readonly string[]; // the keys of their areas
}
export interface Arranged {
  groups?: readonly MapGroup[];
  placed?: Readonly<Record<string, { x: number; y: number }>>;
}

/* ---------- what comes out ---------- */

export interface Tree extends Rect {
  starts: number[]; // the first line of each column
}

export interface Boss {
  from: string; // the chat that manages, or started, the other
  to: string;
  pts: Pt[];
}

export interface AreaBox extends Rect {
  key: string;
  kind: MapArea['kind'];
  slim: boolean;
  head: number; // how high its title is
  cards: Record<string, Rect>;
  boss: Boss[];
  trees: Record<string, Tree>;
  hidden: string[]; // its chats without a card
}

export interface GroupBox extends Rect {
  id: string;
  name: string;
  tasks: string[]; // that are on the map
}

// Where things were: a map is learned by heart.
export interface Kept {
  order: string[]; // of all areas
  row: number; // how long a row was
  places: Record<string, Rect & { slim: boolean }>;
  groupOf: Record<string, string>;
  rooms: Record<string, number>; // how high the card of a chat is
  shown: Record<string, string[]>; // of a loose area: the chats with a card, in their order
  saw: Record<string, string>; // what each area was laid out for: without news it stays as it is
}

// Its corner is not always 0: the user can put something further up or to the left.
export interface Board extends Rect {
  areas: AreaBox[];
  groups: GroupBox[];
  links: Boss[]; // from the area of a chat to that of one it manages there
  kept: Kept; // for the next layout of this view
}

export const GAP = 24; // between areas side by side
export const LANE = 56; // between one area and the next below: lines run there, with their texts
export const CLOSE = 16; // the same between slim ones, and to what the user placed
export const PAD = 16;
export const CARD_W = 200;
export const HEAD_H = 24; // a line of a title
const UNDER_HEAD = 12;
const NOTE_H = 32; // the line for its quiet chats, or for a task without any
const SLIM_H = 56;
const OFFER = { w: 336, h: 156 };
const LEAST = 264; // the narrowest area
const STATE_W = 156; // what stands beside the title of a task
const DOTS = 36; // the menu beside any title
const MOST = 4; // cards side by side in one tree; more go in a second row
export const G = 12; // between cards
const GY = 28; // from a card down to the ones it manages
const BUS = 14; // the line to a card comes from this far above it
export const LINE = 44; // an agent in an unfolded tree: its name, and under it what it does
const TREE_COL = 340; // most names stand whole
export const GROUP = { head: 44, pad: 16, w: 336, h: 168 }; // its title, the room around its tasks, and how large it is without any

/* ---------- an area ---------- */

interface Node {
  c: MapChat;
  kids: Node[];
}

// The chats of an area as trees. One whose master is not in it heads a tree, and so does one left in a loop of masters.
function forest(chats: readonly MapChat[]): Node[] {
  const byId = new Map(chats.map((c): [string, Node] => [c.id, { c, kids: [] }]));
  const roots: Node[] = [];
  const top = new Map<string, boolean>(); // whether going up from it ends at a root
  const ends = (n: Node): boolean => {
    const path: Node[] = [];
    const on = new Set<string>();
    let at: Node | undefined = n;
    let ok = true;
    while (at && !top.has(at.c.id)) {
      if (on.has(at.c.id)) {
        ok = false;
        break;
      }
      on.add(at.c.id);
      path.push(at);
      at = at.c.parent === null ? undefined : byId.get(at.c.parent);
    }
    if (at && top.has(at.c.id)) ok = true;
    for (const p of path) top.set(p.c.id, ok);
    if (!ok) roots.push(n); // the first of a loop heads it
    return ok;
  };
  const looped = new Set<string>();
  for (const n of byId.values()) if (!ends(n)) looped.add(n.c.id);
  for (const n of byId.values()) {
    const up = n.c.parent === null || looped.has(n.c.id) ? undefined : byId.get(n.c.parent);
    if (up && up !== n) up.kids.push(n);
    else if (!roots.includes(n)) roots.push(n);
  }
  const at = new Map(chats.map((c, i) => [c.id, i]));
  return roots.sort((a, b) => at.get(a.c.id)! - at.get(b.c.id)!);
}

// Where the cards of a row stand, in columns from its left edge, and where what hangs under each. A chat without anything
// under it may stand over what hangs under its neighbour, so a row is no wider than it must be.
interface Spread {
  at: number[]; // the cards
  under: number[]; // the left edge of what is under each
  w: number;
}

// `hangs`: the columns that the chats under each take; 0: there are none.
function spread(hangs: readonly number[]): Spread {
  const at: number[] = [];
  const under: number[] = [];
  let card = 0; // how far the cards go, and what is under them
  let low = 0;
  for (const k of hangs) {
    let x = card;
    let u = x;
    if (k) {
      u = Math.max(low, x + 0.5 - k / 2);
      x = Math.max(x, u);
      low = u + k;
    }
    at.push(x);
    under.push(u);
    card = x + 1;
  }
  const last = hangs.length - 1;
  const over = low - card;
  if (over > 0 && hangs[last]) {
    // The last one's chats move to the left, under the cards before it, as far as nothing is there.
    const free = under[last]! - Math.max(0, ...hangs.map((k, i) => (i < last && k ? under[i]! + k : 0)));
    const by = Math.min(over, free);
    under[last]! -= by;
    low -= by;
  }
  const w = Math.max(card, low);
  // And each over the middle of its own, where the next one leaves room.
  for (let i = last; i >= 0; i--) if (hangs[i]) at[i] = Math.max(at[i]!, Math.min(under[i]! + hangs[i]! / 2 - 0.5, (at[i + 1] ?? w) - 1));
  return { at, under, w };
}

// The chats under one in rows of at most `cap` columns. Single cards alone make even rows: five are three and two.
class Rows {
  private readonly memo = new Map<Node, number>();
  constructor(private readonly cap: number) {}
  hang(n: Node): number {
    let w = this.memo.get(n);
    if (w === undefined) this.memo.set(n, (w = n.kids.length ? this.width(n.kids) : 0));
    return w;
  }
  width(kids: readonly Node[]): number {
    return Math.max(1, ...this.of(kids).map((r) => r.w));
  }
  of(kids: readonly Node[]): (Spread & { row: Node[] })[] {
    const single = kids.every((k) => !k.kids.length);
    const most = single && kids.length > this.cap ? Math.ceil(kids.length / Math.ceil(kids.length / this.cap)) : this.cap;
    const rows: (Spread & { row: Node[] })[] = [];
    for (const k of kids) {
      const last = rows.at(-1);
      const more = last && spread([...last.row, k].map((x) => this.hang(x)));
      if (last && more!.w <= most) rows[rows.length - 1] = { ...more!, row: [...last.row, k] };
      else rows.push({ ...spread([this.hang(k)]), row: [k] });
    }
    return rows;
  }
}

export const innerOf = (w: number) => w - 2 * PAD;
// So many columns that a tree has about the shape of the window, and stands side by side in it.
function treeCols(lines: number, room: Room): number {
  const most = Math.max(1, Math.floor((room.width - 2 * PAD - 2 * CLOSE - G) / (TREE_COL + G)));
  return Math.min(most, Math.max(1, Math.round(Math.sqrt((lines * LINE * room.width) / (room.height * (TREE_COL + G))))));
}
const cardsWide = (n: number) => n * (CARD_W + G) - G;
const fitting = (w: number) => Math.max(1, Math.floor((innerOf(w) + G) / (CARD_W + G)));

// A name takes two lines before it is cut.
const besideTitle = (a: MapArea) => 2 * PAD + (a.kind === 'task' ? STATE_W : DOTS);
const headOf = (a: MapArea, w: number) => HEAD_H * Math.min(2, linesIn(a.name, 'title', w - besideTitle(a)));

// How wide an area is that has room for what is in it. The chats outside tasks stand in as many columns as leave the least
// room empty, and wider than high.
function widthOfArea(a: MapArea, chats: readonly MapChat[], room: Room): number {
  if (a.kind === 'offer') return OFFER.w;
  const roots = forest(chats);
  const agents = Math.max(0, ...(a.trees ?? []).map((t) => treeCols(t.depths.length, room)));
  const whole = Math.ceil(widthOf(a.name, 'title') * 1.02) + besideTitle(a);
  let title = Math.min(whole, 344);
  while (title < Math.min(whole, 444) && linesIn(a.name, 'title', title - besideTitle(a)) > 2) title += 20;
  const wide = (cap: number) => Math.max(LEAST, title, cardsWide(new Rows(cap).width(roots)) + 2 * PAD, agents * (TREE_COL + G) + G + 2 * PAD);
  if (a.kind !== 'loose') return wide(MOST);
  const best = new Map(chats.map((c) => [c.id, c.heights[0]!]));
  const score = (w: number) => {
    const { h } = inside(a, chats, w, (id) => best.get(id)!);
    return w * h * (1 + Math.abs(Math.log(w / h / 2)));
  };
  return [...new Set([1, 2, 3, MOST].map(wide))].map((w) => [w, score(w)] as const).reduce((x, y) => (y[1] < x[1] ? y : x))[0];
}

type Inside = Pick<AreaBox, 'cards' | 'boss' | 'trees' | 'head' | 'h'>;

// The cards of an area that is `w` wide, at its own corner (0, 0).
function inside(a: MapArea, chats: readonly MapChat[], w: number, high: (id: string) => number): Inside {
  const cards: Inside['cards'] = {};
  const trees: Inside['trees'] = {};
  const boss: Boss[] = [];
  const head = a.kind === 'offer' ? HEAD_H : headOf(a, w);
  if (a.kind === 'offer') return { cards, boss, trees, head, h: OFFER.h };
  const top = PAD + head + UNDER_HEAD;
  let bottom = top - UNDER_HEAD;
  if (chats.length) {
    const rows = new Rows(Math.min(MOST, fitting(w)));
    const roots = forest(chats);
    const units = rows.width(roots);
    const left = a.kind === 'loose' ? PAD : (w - cardsWide(units)) / 2;
    const X = (u: number) => left + u * (CARD_W + G);
    // The rows of what one chat manages, in `width` columns from `u`, each row in their middle. Returns where they end.
    const hang = (kids: Node[], u: number, width: number, y: number, by?: { id: string; from: Pt }): number => {
      const sides: [number, number][] = []; // what the rows so far cover, from left to right
      let at = y;
      for (const { row, at: xs, under, w: used } of rows.of(kids)) {
        const from = u + (a.kind === 'loose' && !by ? 0 : (width - used) / 2);
        const covers: [number, number][] = [];
        const h = Math.max(...row.map((k) => high(k.c.id))); // the cards of a row are as high as the highest
        let low = at + h;
        row.forEach((k, i) => {
          const x = X(from + xs[i]!);
          const mid = x + CARD_W / 2;
          cards[k.c.id] = { x, y: at, w: CARD_W, h };
          covers.push([x, x + CARD_W]);
          const kw = rows.hang(k);
          if (kw) {
            low = Math.max(low, hang(k.kids, from + under[i]!, kw, at + h + GY, { id: k.c.id, from: [mid, at + h] }));
            covers.push([X(from + under[i]!), X(from + under[i]! + kw) - G]);
          }
          if (!by) return;
          const pts: Pt[] = [by.from, [by.from[0], y - BUS]];
          if (sides.length) {
            // To a lower row through the nearest gap in the rows above it.
            const gaps = [by.from[0], ...sides.flatMap(([l, e]) => [l - G / 2, e + G / 2])].filter((g) => sides.every(([l, e]) => g < l || g > e));
            const g = gaps.reduce((b, v) => (Math.abs(v - by.from[0]) < Math.abs(b - by.from[0]) ? v : b));
            pts.push([g, y - BUS], [g, at - BUS]);
          }
          boss.push({ from: by.id, to: k.c.id, pts: simplify([...pts, [mid, at - BUS], [mid, at]]) });
        });
        sides.push(...covers);
        at = low + (by ? GY : a.kind === 'loose' ? G : GY);
      }
      return at - (by ? GY : a.kind === 'loose' ? G : GY);
    };
    bottom = hang(roots, 0, units, top);
  }
  for (const t of a.trees ?? []) {
    const cols = Math.max(1, Math.floor((innerOf(w) - G) / (TREE_COL + G)));
    const { starts, most } = columnsIn(t.depths, cols);
    const h = 12 + 20 * linesIn(t.name, 'name', innerOf(w) - 80) + 28 + most * LINE + 8;
    trees[t.id] = { x: PAD, y: bottom + G, w: innerOf(w), h, starts };
    bottom += G + h;
  }
  if (!a.chats.length || a.all || chats.length < a.chats.length) bottom += (chats.length ? 4 : 0) + NOTE_H - 8;
  return { cards, boss, trees, head, h: bottom + PAD };
}

// The lines of a tree in columns of about the same length: every column begins with one of the first level, unless that
// makes them much longer.
export function columnsIn(depths: readonly number[], cols: number): { starts: number[]; most: number } {
  const n = depths.length;
  const even = Math.ceil(n / cols);
  for (let most = even; most <= even * 1.5; most++) {
    const starts = [0];
    while (n - starts.at(-1)! > most) {
      let at = starts.at(-1)! + most;
      while (at > starts.at(-1)! && depths[at]) at--;
      if (at === starts.at(-1)) break;
      starts.push(at);
    }
    if (n - starts.at(-1)! <= most && starts.length <= cols) return { starts, most };
  }
  return { starts: Array.from({ length: Math.ceil(n / Math.max(1, even)) }, (_, i) => i * even), most: even };
}

/* ---------- the areas ---------- */

// An area, or a group with the areas in it.
interface Box extends Rect {
  key: string;
  slim: boolean;
  own: boolean; // the user placed it
  in?: Box[];
}

const across = (a: Rect, b: Rect, by = 0) => a.x < b.x + b.w + by && b.x < a.x + a.w + by;
// How far one stands above the other at least.
const below = (a: Box, b: Box) => (a.own || b.own || (a.slim && b.slim) ? CLOSE : LANE);
const beside = (a: Box, b: Box) => across(a, b, a.own || b.own ? CLOSE : GAP);
const tooNear = (a: Box, b: Box) => beside(a, b) && a.y < b.y + b.h + below(a, b) && b.y < a.y + a.h + below(a, b);

function shift(b: Box, dx: number, dy: number): void {
  b.x += dx;
  b.y += dy;
  for (const x of b.in ?? []) shift(x, dx, dy);
}

export function bounds(all: readonly Rect[]): Rect {
  if (!all.length) return { x: 0, y: 0, w: 0, h: 0 };
  const [x, y] = [Math.min(...all.map((r) => r.x)), Math.min(...all.map((r) => r.y))];
  return { x, y, w: Math.max(...all.map((r) => r.x + r.w)) - x, h: Math.max(...all.map((r) => r.y + r.h)) - y };
}

// The frame of a group around its tasks.
export function frameOf(tasks: readonly Rect[]): Rect {
  const b = bounds(tasks);
  return { x: b.x - GROUP.pad, y: b.y - GROUP.head, w: b.w + 2 * GROUP.pad, h: b.h + GROUP.head + GROUP.pad };
}
const refit = (g: Box) => void (g.in!.length && Object.assign(g, frameOf(g.in!)));

// As high up as it fits, and there as far left, in rows from (x, y) that are `row` long.
function spot(b: Box, taken: readonly Box[], row: number, x = 0, y = 0): Pt {
  const all = [...taken].sort((p, q) => p.y - q.y);
  let best: Pt = [x, Infinity];
  for (const at of new Set([x, ...all.map((o) => o.x + o.w + GAP)])) {
    if (at < x || (at > x && at + b.w > x + row)) continue;
    let top = y;
    const here = { x: at, y: 0, w: b.w, h: b.h };
    for (const o of all) if (across(here, o, GAP) && o.y < top + b.h + below(b, o) && o.y + o.h + below(b, o) > top) top = o.y + o.h + below(b, o);
    if (top < best[1] || (top === best[1] && at < best[0])) best = [at, top];
  }
  return best;
}

// Puts them in rows of this length, one after the other, in the places that are free.
function pack(free: readonly Box[], taken: readonly Box[], row: number, x = 0, y = 0): Box[] {
  const out: Box[] = [];
  for (const f of free) {
    const b = { ...f, ...(f.in ? { in: pack(f.in, [], row - 2 * GROUP.pad) } : {}) };
    if (b.in) refit(b);
    const [to, top] = spot(b, [...taken, ...out], row, x, y);
    shift(b, to - b.x, top - b.y);
    out.push(b);
  }
  return out;
}

// Of all row lengths the one that shows the most in this window.
function inOrder(free: readonly Box[], taken: readonly Box[], room: Room): { boxes: Box[]; row: number } {
  const all = [...free, ...taken].flatMap((b) => b.in ?? b);
  const least = Math.max(...all.map((b) => b.w));
  const ideal = Math.sqrt((all.reduce((sum, b) => sum + (b.w + GAP) * (b.h + LANE), 0) * room.width) / room.height);
  const { x, y } = taken.length ? bounds(taken) : { x: 0, y: 0 };
  let best = { boxes: [] as Box[], row: 0, k: 0 };
  for (let f = 0.7; f < 2.2; f *= 1.06) {
    const row = Math.max(least, ideal * f);
    if (row === best.row) continue;
    const boxes = pack(free, taken, row, x, y);
    const k = scaleOf(bounds([...boxes, ...taken]), room);
    if (k > best.k * 1.001) best = { boxes, row, k };
  }
  return best;
}

// How far an area can reach down without touching another one.
function reach(units: readonly Box[], t: Box): number {
  const next = (list: readonly Box[], b: Box) => Math.min(Infinity, ...list.filter((o) => o !== b && o.y >= b.y + b.h && across(o, b)).map((o) => o.y - below(b, o) - b.y));
  const g = units.find((u) => u.in?.includes(t));
  return g ? Math.min(next(g.in!, t), next(units, g) + g.y - GROUP.pad - t.y) : next(units, t);
}

// What stands too near below it goes further down, and what is below that. In a group first what is in it. What the user
// placed gives way only to another one that they placed.
function push(units: readonly Box[], t: Box): void {
  const down = (list: readonly Box[], b: Box) => {
    for (const o of list)
      if (o !== b && (b.own || !o.own) && beside(o, b) && o.y >= b.y && o.y < b.y + b.h + below(b, o)) {
        shift(o, 0, b.y + b.h + below(b, o) - o.y);
        down(list, o);
      }
  };
  const g = units.find((u) => u.in?.includes(t));
  if (!g) return down(units, t);
  down(g.in!, t);
  refit(g);
  down(units, g);
}

// Then what stands in the way of one that the user placed finds another place.
function settle(all: Box[], row: number, x: number, y: number): void {
  const own = all.filter((b) => b.own);
  for (const b of own.sort((p, q) => p.y - q.y)) push(own, b);
  for (const b of [...all].sort((p, q) => p.y - q.y)) {
    if (b.own || !own.some((o) => tooNear(o, b))) continue;
    const [to, top] = spot(b, all.filter((o) => o !== b), row, x, y);
    shift(b, to - b.x, top - b.y);
  }
}

// The trees of a loose area in which something goes on, whole.
function awake(a: MapArea): string[] {
  if (a.all) return a.chats.map((c) => c.id);
  const ids = (n: Node): string[] => [n.c.id, ...n.kids.flatMap(ids)];
  const busy = (n: Node): boolean => !n.c.quiet || n.kids.some(busy);
  const on = new Set([a.chosen, ...forest(a.chats).filter(busy).flatMap(ids)]);
  return a.chats.filter((c) => on.has(c.id)).map((c) => c.id);
}

// What the user opened in an area.
const byHand = (a: MapArea) => `${a.all ?? false} ${(a.trees ?? []).map((t) => t.id).join()}`;

export function placeMap(areas: readonly MapArea[], room: Room, { groups = [], placed = {} }: Arranged = {}, kept?: Kept, hold = false): Board {
  const was = hold ? kept : undefined;
  const byKey = new Map(areas.map((a) => [a.key, a]));
  const known = new Set(kept?.order);
  const order = [...(kept?.order ?? []), ...areas.filter((a) => !known.has(a.key)).map((a) => a.key)].slice(-500);
  const all = order.flatMap((k) => byKey.get(k) ?? []);
  const list = [...all.filter((a) => !a.slim), ...all.filter((a) => a.slim)];
  const got: Record<string, number> = { ...was?.rooms };
  const shown: Record<string, string[]> = {};
  const saw = Object.fromEntries(list.map((a) => [a.key, JSON.stringify([byHand(a), a.trees, a.chats, a.name])]));
  const drawn = (a: MapArea) => (a.kind === 'loose' ? shown[a.key]!.flatMap((id) => a.chats.find((c) => c.id === id) ?? []) : a.chats);
  const lay = (a: MapArea, w: number) => inside(a, drawn(a), w, (id) => got[id] ?? 0);
  const stood = (a: MapArea) => (was?.places[a.key]?.slim === a.slim ? was.places[a.key] : undefined);

  const boxOf = new Map<string, Box>();
  for (const a of list) {
    const old = stood(a);
    if (a.kind === 'loose' && !a.slim) shown[a.key] = old ? was!.shown[a.key]! : awake(a);
    if (!old) for (const c of a.chats) got[c.id] = c.heights[0]!;
    const w = old?.w ?? (a.slim ? LEAST : widthOfArea(a, drawn(a), room));
    boxOf.set(a.key, { key: a.key, slim: a.slim, own: !!placed[a.key], x: 0, y: 0, w, h: old?.h ?? (a.slim ? SLIM_H : lay(a, w).h) });
  }

  // Areas, and the groups with those that are in them.
  const inGroup = new Map(groups.flatMap((g) => g.tasks.map((k) => [k, g] as const)));
  const groupOf = Object.fromEntries(list.flatMap((a) => (inGroup.has(a.key) ? [[a.key, inGroup.get(a.key)!.id]] : [])));
  const blocks: Box[] = [];
  const group = (g: MapGroup) => blocks.find((b) => b.key === g.id) ?? (blocks.push({ key: g.id, slim: false, own: !!placed[g.id], x: 0, y: 0, w: GROUP.w, h: GROUP.h, in: [] }), blocks.at(-1)!);
  for (const a of list) {
    const g = inGroup.get(a.key);
    if (g) group(g).in!.push(boxOf.get(a.key)!);
    else blocks.push(boxOf.get(a.key)!);
  }
  groups.forEach(group);

  // What the user placed, and with `hold` all that was there, stands where it was: `units`. The rest is `free`. One that came
  // into a group or left it has no place yet, unless the user gave it one, or the group itself has gone.
  const isGroup = new Set(groups.map((g) => g.id));
  const at = (key: string) => placed[key] ?? (was?.groupOf[key] === groupOf[key] || (!groupOf[key] && !isGroup.has(was!.groupOf[key]!)) ? was?.places[key] : undefined);
  const stand = (b: Box, to: { x: number; y: number }) => (shift(b, to.x - b.x, to.y - b.y), b);
  const units: Box[] = [];
  let free: Box[] = [];
  const late: [Box, Box][] = [];
  const grown = new Set<Box>(list.filter((a) => was?.places[a.key] && !stood(a)).map((a) => boxOf.get(a.key)!)); // or folded
  for (const b of blocks) {
    if (!b.in?.length) {
      if (at(b.key)) units.push(stand(b, at(b.key)!));
      else free.push(b);
      continue;
    }
    const there = b.in.filter((x) => at(x.key)).map((x) => stand(x, at(x.key)!));
    if (!there.length) {
      free.push(b);
      continue;
    }
    // In it what opened and has no room any more comes in again.
    const stay = there.filter((x) => x.own || !grown.has(x) || !there.some((o) => o !== x && tooNear(o, x)));
    if (stay.length < there.length || there.some((x) => grown.has(x))) grown.add(b);
    if (!stay.length) {
      free.push(b);
      continue;
    }
    late.push(...b.in.filter((x) => !stay.includes(x)).map((x): [Box, Box] => [b, x]));
    b.in = stay;
    b.own = stay.some((x) => x.own);
    refit(b);
    units.push(b);
  }
  // What opened and has no room where it stood finds another place.
  free = blocks.filter((b) => free.includes(b) || (units.includes(b) && !b.own && grown.has(b) && units.some((o) => o !== b && tooNear(o, b))));
  for (const b of free) if (units.includes(b)) units.splice(units.indexOf(b), 1);
  // A task that comes into a group which stands: where the frame then touches nothing, else below the others.
  for (const [g, b] of late) {
    const { x, y, w, h } = bounds(g.in!);
    const tries: Pt[] = [spot(b, g.in!, w, x, y), [x + w + GAP, y], [x, y + h + LANE]];
    const clear = ([bx, by]: Pt) => units.every((o) => o === g || !tooNear({ ...g, ...frameOf([...g.in!, { ...b, x: bx, y: by }]) }, o));
    const [bx, by] = tries.find(clear) ?? tries[2]!;
    g.in!.push(stand(b, { x: bx, y: by }));
    refit(g);
    if (units.includes(g)) push(units, g);
  }
  free.sort((a, b) => Number(a.slim) - Number(b.slim));
  const { x, y, w } = bounds(units);
  let row = Math.max(was?.row ?? 0, w);
  if (free.length && was) units.push(...pack(free, units, row, x, y));
  else if (free.length) {
    const best = inOrder(free, units, room);
    units.push(...best.boxes);
    row = best.row;
  }
  for (const b of units.flatMap((u) => u.in ?? u)) boxOf.set(b.key, b);

  // Agents that the user unfolds get columns for their names: as wide as what stands beside them leaves, or gives way.
  for (const a of list) {
    const t = boxOf.get(a.key)!;
    if (!a.trees?.length || !stood(a) || (JSON.parse(was!.saw[a.key]!) as [string])[0] === byHand(a)) continue;
    const g = units.find((u) => u.in?.includes(t));
    const free = (list: readonly Box[], b: Box, pad: number) => list.filter((o) => o !== b && o.x >= b.x + b.w && o.y < b.y + b.h + below(b, o) && o.y + o.h + below(b, o) > b.y && (o.y < b.y || (o.own && !b.own))).map((o) => o.x - (b.own || o.own ? CLOSE : GAP) - pad - t.x);
    t.w = Math.max(t.w, Math.min(widthOfArea(a, drawn(a), room), ...free(g ? g.in! : units, t, 0), ...(g ? free(units, g, GROUP.pad) : [])));
    if (g) refit(g);
  }
  // One that the event is about keeps the room it has, and uses what is free below it. What the user opens, what needs the
  // user and a chat that comes in anew get all they need.
  for (const a of list) {
    const t = boxOf.get(a.key)!;
    if (a.slim || !stood(a)) continue;
    const lacks = !!a.chosen && !shown[a.key]!.includes(a.chosen);
    if (was!.saw[a.key] === saw[a.key] && !lacks) continue;
    const [hand, , before] = JSON.parse(was!.saw[a.key]!) as [string, unknown, MapChat[]];
    const opened = lacks || hand !== byHand(a);
    const most = opened ? Infinity : Math.max(t.h, reach(units, t));
    const fits = () => lay(a, t.w).h <= most;
    if (a.kind === 'loose') {
      const ids = new Map(a.chats.map((c) => [c.id, c]));
      const cards = (shown[a.key] = was!.shown[a.key]!.filter((id) => ids.has(id)));
      const knew = new Set(before.map((c) => c.id));
      for (const id of awake(a)) {
        if (cards.includes(id)) continue;
        // Where a quiet one stood, else after the others, else it is only counted. One that comes in anew always has a card, and
        // so does one that needs the user.
        const place = lacks || (ids.get(id)!.parent && ids.has(ids.get(id)!.parent!)) ? -1 : cards.findIndex((o) => ids.get(o)!.quiet && !a.all && !a.chats.some((c) => c.parent === o || (c.id === o && c.parent && ids.has(c.parent))));
        const had = [...cards];
        if (place < 0) cards.push(id);
        else cards[place] = id;
        got[id] = Math.max(got[id] ?? 0, ids.get(id)!.heights.at(-1)!);
        if (knew.has(id) && !ids.get(id)!.needs && !fits()) cards.splice(0, Infinity, ...had);
      }
    }
    // A card gets no lower than it was, unless another one needs the room.
    const cards = drawn(a);
    for (const c of cards) got[c.id] = Math.max(got[c.id] ?? 0, c.heights.at(-1)!);
    for (const c of cards) if (!fits()) got[c.id] = c.heights.at(-1)!;
    for (const c of cards)
      for (const h of c.heights) {
        const had = got[c.id]!;
        if (h <= had) break;
        got[c.id] = h;
        if (fits()) break;
        got[c.id] = had;
      }
    t.h = Math.max(t.h, lay(a, t.w).h);
    push(units, t);
  }
  for (const g of units) {
    if (!g.in?.some((b) => b.own)) continue;
    const b = bounds(g.in);
    settle(g.in, b.w, b.x, b.y);
    refit(g);
  }
  if (units.some((b) => b.own)) settle(units, row, x, y);

  const boxes = list.map((a): AreaBox => {
    const t = boxOf.get(a.key)!;
    const rect = { x: t.x, y: t.y, w: t.w, h: t.h };
    if (a.slim) return { key: a.key, kind: a.kind, slim: true, ...rect, head: SLIM_H, cards: {}, boss: [], trees: {}, hidden: a.chats.map((c) => c.id) };
    const { cards, boss, trees, head } = lay(a, t.w);
    for (const r of [...Object.values(cards), ...Object.values(trees)]) (r.x += t.x), (r.y += t.y);
    return {
      key: a.key,
      kind: a.kind,
      slim: false,
      ...rect,
      head,
      cards,
      trees,
      boss: boss.map((l) => ({ ...l, pts: l.pts.map((p): Pt => [p[0] + t.x, p[1] + t.y]) })),
      hidden: a.chats.filter((c) => !cards[c.id]).map((c) => c.id),
    };
  });
  const names = new Map(groups.map((g) => [g.id, g.name]));
  const board: Board = {
    ...bounds(units),
    areas: boxes,
    groups: units.flatMap((u) => (u.in ? { id: u.key, name: names.get(u.key)!, tasks: u.in.map((b) => b.key), x: u.x, y: u.y, w: u.w, h: u.h } : [])),
    links: [],
    kept: {
      order,
      row,
      places: Object.fromEntries([...boxOf.values(), ...units.filter((u) => u.in && !u.in.length)].map((b) => [b.key, { x: b.x, y: b.y, w: b.w, h: b.h, slim: b.slim }])),
      groupOf,
      rooms: Object.fromEntries(areas.flatMap((a) => a.chats.flatMap((c) => (got[c.id] ? [[c.id, got[c.id]!] as const] : [])))),
      shown,
      saw,
    },
  };
  board.links = linksOf(board, areas);
  return board;
}

/* ---------- for the lines ---------- */

const titleOf = (r: Rect, head: number): Rect => ({ x: r.x + PAD, y: r.y, w: r.w - 2 * PAD, h: PAD + head });

// Inside one area, from card to card.
export function sceneOf(a: AreaBox): Scene {
  const note = a.hidden.length ? [{ x: a.x + PAD, y: a.y + a.h - PAD - NOTE_H, w: innerOf(a.w), h: NOTE_H }] : [];
  return { cards: a.cards, solids: [...Object.values(a.cards), ...Object.values(a.trees), titleOf(a, a.head), ...note], lines: a.boss.map((l) => l.pts), borders: [], world: a };
}

// Between the areas, from edge to edge: over no title of a group, and not above all of them, where the map ends.
export function betweenOf(b: Board): Scene {
  const titles = b.groups.map((g): Rect => ({ x: g.x + GROUP.pad, y: g.y, w: Math.min(g.w - 2 * GROUP.pad, widthOf(g.name, 'title') + 80), h: GROUP.head - 8 }));
  return { cards: Object.fromEntries(b.areas.map((a) => [a.key, a])), solids: [...b.areas, ...titles, { x: b.x - 200, y: b.y - 200, w: b.w + 400, h: 200 }], lines: b.links.map((l) => l.pts), borders: b.groups, world: b };
}

// Where a chat stands from side to side: a line to its area ends above or below it.
export function middles(b: Board): (chat: string, area: string) => number {
  const areas = new Map(b.areas.map((a) => [a.key, a]));
  return (chat, area) => {
    const a = areas.get(area);
    const r = a?.cards[chat] ?? a;
    return r ? r.x + r.w / 2 : 0;
  };
}

// A chat whose master has its card in another area: a line between the two areas.
function linksOf(b: Board, areas: readonly MapArea[]): Boss[] {
  const of = new Map(areas.flatMap((a) => a.chats.map((c) => [c.id, a.key] as const)));
  const pairs = areas.flatMap((a) => a.chats.flatMap((c) => (c.parent !== null && of.has(c.parent) && of.get(c.parent) !== a.key ? [{ from: c.parent, to: c.id }] : [])));
  if (!pairs.length) return [];
  const middle = middles(b);
  const lines = route(betweenOf(b), pairs.map((p) => [of.get(p.from)!, of.get(p.to)!, [middle(p.from, of.get(p.from)!), middle(p.to, of.get(p.to)!)]] as const));
  return lines.flatMap((pts, i) => (pts ? [{ ...pairs[i]!, pts }] : []));
}
