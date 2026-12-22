// Where everything on the map stands, and the lines between. Pure: takes plain data, returns boxes and lines.
//
// The window's width makes a few equal columns, and the map is laid out for them at full size: a longer map scrolls, it
// never shrinks. A task is an area with the tree of its chats; the chats outside tasks stand in areas of their own. An area
// takes as many columns as its tree needs, and stands as high up and as far left as it fits, in the order the areas have.
// Quiet and folded ones are slim lines, together at the end.
//
// The map stays put. An event never moves an area (`hold`): the one it is about uses the room it has, down to the next one
// below, and what does not fit is told in its card or its last line. One that folds leaves its place empty. One that opens
// goes back there, or to where it moves nothing. Only a chat that comes in anew, and what the user opens, may push down what
// stands below the area. The map is put in order again, in the same order, when the user asks for all of it (Fit, fold all),
// takes back what they opened, or was away for a while.

import { route, simplify, type Scene } from './lines';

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
  feet: readonly number[]; // the heights its agents can be drawn in under the card, the best first; none: no agents
  quiet: boolean; // nothing goes on in it: outside a task it has no card, and is only counted
}

export interface MapArea {
  key: string;
  kind: 'task' | 'loose' | 'offer'; // loose: chats outside tasks. offer: a suggested task
  slim: boolean;
  all?: boolean; // loose: the user wants to see its quiet chats too
  chosen?: string; // loose: a chat that has a card whatever it does, because the user opened it
  chats: MapChat[];
  trees?: { id: string; depths: number[] }[]; // agents the user unfolded, below all cards: how deep each line stands
}

/* ---------- what comes out ---------- */

export interface Card extends Rect {
  foot: number; // the room its agents have under it
  fx: number; // where that begins, and how wide it is
  fw: number;
}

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
  cards: Record<string, Card>;
  boss: Boss[];
  trees: Record<string, Tree>;
  hidden: string[]; // its chats without a card
}

// Where things were: a map is learned by heart.
export interface Kept {
  cols: number;
  order: string[]; // of all areas
  slots: Record<string, Slot>; // the areas drawn in full
  slims: Record<string, { i: number; y: number }>;
  gone: Record<string, Slot>; // where areas stood that are slim or away now
  rooms: Record<string, number>; // what the agents of a chat got
  shown: Record<string, string[]>; // of a loose area: the chats with a card, in their order
  saw: Record<string, string>; // what each area was laid out for: without news it stays as it is
}
export interface Slot {
  m: number; // its first column
  s: number; // how many
  y: number;
  h: number;
}

export interface Board {
  areas: AreaBox[];
  links: Boss[]; // from a chat to one it manages in another area
  w: number;
  h: number;
  kept: Kept; // for the next layout of this view
}

export const EDGE = 40; // between the map and the edge of the window
export const GAP = 24; // between areas
export const PAD = 20;
export const CARD_H = 64;
export const HEAD_H = 24;
const TREE_Y = PAD + HEAD_H + 20;
const BAND_H = 32; // the last line of an area: what can be done, or what its chats write to others
const TAIL = 16 + BAND_H + 16;
const SLIM_H = 56;
const OFFER_H = 156;
const COL = 172; // about how wide a column is, with the gap after it
const LEAST = 188; // the narrowest card
const MOST = 4; // cards side by side in one tree; more go in a second row
export const G = 16; // between cards
const GY = 32; // from a card down to the ones it manages
const CHAIN = 24; // the same, where they stand under each other
const INDENT = 24;
export const LINE = 28; // an agent
const TREE_HEAD = 48; // the title of an unfolded tree of agents, and the room around it
const TREE_COL = 240;
const BUS = 12; // the line to a card comes from this far above it
const STRETCH = 96; // an area reaches down to the one below when that is no further than this
const DENSE = 2 * LEAST + G + 2 * PAD + GAP; // the least room for two cards side by side in an area

// Most tasks take three columns and the chats outside tasks two: one left over would stay empty.
export const columnsOf = (width: number) => {
  const n = Math.max(3, Math.round((width - 2 * EDGE + GAP) / COL));
  return n % 3 === 1 ? n - 1 : n;
};
const slimsOf = (cols: number) => Math.max(1, Math.round((cols * COL) / 460));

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
interface Hang {
  w: number; // the columns that the chats under it take; 0: there are none
  foot: boolean; // its agents are right under it: it stands over the middle of what it has, and nothing of others under it
}

function spread(row: readonly Hang[]): Spread {
  const at: number[] = [];
  const under: number[] = [];
  let card = 0; // how far the cards go, and what is under them
  let low = 0;
  for (const k of row) {
    const w = Math.max(1, k.w);
    let x = card;
    let u = x;
    if (k.foot) {
      u = Math.max(low, card + 0.5 - w / 2);
      x = u + w / 2 - 0.5;
    } else if (k.w) {
      u = Math.max(low, x + 0.5 - w / 2);
      x = Math.max(x, u);
    }
    at.push(x);
    under.push(u);
    card = x + 1;
    if (k.w || k.foot) low = u + w;
  }
  const last = row.length - 1;
  const over = low - card;
  if (over > 0 && row[last]!.w && !row[last]!.foot) {
    // The last one's chats move to the left, under the cards before it, as far as nothing is there.
    const free = under[last]! - Math.max(0, ...row.map((k, i) => (i < last && (k.w || k.foot) ? under[i]! + Math.max(1, k.w) : 0)));
    const by = Math.min(over, free);
    under[last]! -= by;
    low -= by;
  }
  const w = Math.max(card, low);
  // And each over the middle of its own, where the next one leaves room.
  for (let i = last; i >= 0; i--) if (row[i]!.w && !row[i]!.foot) at[i] = Math.max(at[i]!, Math.min(under[i]! + row[i]!.w / 2 - 0.5, (at[i + 1] ?? w) - 1));
  return { at, under, w };
}

// The chats under one in rows of at most `most` columns. Single cards alone make even rows: five are three and two.
class Rows {
  private readonly memo = new Map<Node, Hang>();
  constructor(
    private readonly cap: number,
    private readonly foot: (id: string) => boolean,
  ) {}
  hang(n: Node): Hang {
    let h = this.memo.get(n);
    if (!h) this.memo.set(n, (h = { w: n.kids.length ? this.width(n.kids) : 0, foot: this.foot(n.c.id) }));
    return h;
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

type Inside = Pick<AreaBox, 'cards' | 'boss' | 'trees' | 'h'>;

export const innerOf = (w: number) => w - 2 * PAD;
const fitting = (w: number) => Math.max(1, Math.floor((innerOf(w) + G) / (LEAST + G)));

// The cards of an area that is `w` wide, at its own corner (0, 0).
function inside(a: MapArea, chats: readonly MapChat[], w: number, room: (id: string) => number): Inside {
  const cards: Inside['cards'] = {};
  const trees: Inside['trees'] = {};
  const boss: Boss[] = [];
  if (a.kind === 'offer') return { cards, boss, trees, h: OFFER_H };
  const roots = forest(chats);
  // `left`, `fw`: where its agents stand, which leave room for the line down to the chats it manages.
  const put = (n: Node, x: number, y: number, cw: number, left = 0, fw = cw - left) => (cards[n.c.id] = { x, y, w: cw, h: CARD_H, foot: room(n.c.id), fx: x + left, fw });

  // Under each other: a chat that manages one has it straight below, more stand a step to the right on a rail.
  const down = (n: Node, x: number, y: number, cw: number): number => {
    const c = put(n, x, y, cw, n.kids.length ? INDENT : 0);
    let end = y + CARD_H + c.foot;
    if (n.kids.length === 1 && !c.foot) {
      const k = n.kids[0]!;
      const mid = x + cw / 2;
      boss.push({ from: n.c.id, to: k.c.id, pts: [[mid, y + CARD_H], [mid, end + CHAIN]] });
      return down(k, x, end + CHAIN, cw);
    }
    const step = cw - INDENT >= 160 ? INDENT : 0;
    for (const k of n.kids) {
      const ky = end + G;
      const rail = step ? x + INDENT / 2 : x - PAD / 2;
      boss.push({ from: n.c.id, to: k.c.id, pts: [...(step ? [[rail, y + CARD_H] as Pt] : [[x, y + CARD_H / 2] as Pt, [rail, y + CARD_H / 2] as Pt]), [rail, ky + CARD_H / 2], [x + step, ky + CARD_H / 2]] });
      end = down(k, x + step, ky, cw - step);
    }
    return end;
  };

  const most = Math.min(MOST, fitting(w));
  const rows = new Rows(most, (id) => room(id) > 0);
  const units = a.kind === 'loose' ? Math.min(fitting(w), Math.max(1, roots.length)) : Math.min(most, rows.width(roots));
  const cw = (innerOf(w) + G) / units - G;
  let bottom = TREE_Y;
  if (a.kind === 'loose' || units === 1) {
    const ends = Array.from({ length: units }, () => TREE_Y - G);
    roots.forEach((n, i) => (ends[i % units] = down(n, PAD + (i % units) * (cw + G), ends[i % units]! + G, cw)));
    bottom = Math.max(...ends);
  } else {
    const X = (u: number) => PAD + u * (cw + G);
    // The rows of what one chat manages, in `width` columns from `u`. Returns where they end.
    const hangUnder = (kids: Node[], u: number, width: number, y: number, by?: { id: string; from: Pt }): number => {
      const all = rows.of(kids);
      const sides: [number, number][] = []; // what the rows so far cover, from left to right
      let top = y;
      for (const { row, at, under, w: used } of all) {
        const left = u + (all.length === 1 ? (width - used) / 2 : 0);
        const covers: [number, number][] = [];
        let low = top;
        row.forEach((k, i) => {
          const { w: kw } = rows.hang(k);
          // The line goes down from its middle, and its agents hang at the right of that, over the half column that is free
          // there. Over one chat only there is none: then the line goes down at the right of them.
          const c = kw >= 2 ? put(k, X(left + at[i]!), top, cw, cw / 2 + G, cw - G / 2) : put(k, X(left + at[i]!), top, cw, 0, kw ? cw - 2 * G : cw);
          const end = top + CARD_H + c.foot;
          covers.push([c.x, c.x + cw]);
          low = Math.max(low, end);
          if (kw) {
            const from: Pt = [c.foot && kw < 2 ? c.x + cw - G : c.x + cw / 2, top + CARD_H];
            low = Math.max(low, hangUnder(k.kids, left + under[i]!, kw, end + GY, { id: k.c.id, from }));
            covers.push([X(left + under[i]!), X(left + under[i]! + kw) - G]);
          }
          if (by) {
            const x = c.x + cw / 2;
            const pts: Pt[] = [by.from, [by.from[0], y - BUS]];
            if (sides.length) {
              // To a lower row through the nearest gap in the rows above it.
              const gaps = [by.from[0], ...sides.flatMap(([l, e]) => [l - G / 2, e + G / 2])].filter((g) => sides.every(([l, e]) => g < l || g > e));
              const g = gaps.reduce((b, v) => (Math.abs(v - by.from[0]) < Math.abs(b - by.from[0]) ? v : b));
              pts.push([g, y - BUS], [g, top - BUS]);
            }
            boss.push({ from: by.id, to: k.c.id, pts: simplify([...pts, [x, top - BUS], [x, top]]) });
          }
        });
        sides.push(...covers);
        top = low + GY;
      }
      return top - GY;
    };
    bottom = hangUnder(roots, 0, units, TREE_Y);
  }
  bottom = Math.max(bottom, TREE_Y + CARD_H);
  for (const t of a.trees ?? []) {
    const cols = Math.max(1, Math.floor((innerOf(w) - 2 * G + G) / (TREE_COL + G)));
    const { starts, most: rows } = columnsIn(t.depths, cols);
    const h = TREE_HEAD + rows * LINE + 12;
    trees[t.id] = { x: PAD, y: bottom + G, w: innerOf(w), h, starts };
    bottom += G + h;
  }
  return { cards, boss, trees, h: bottom + TAIL };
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

interface Taken extends Slot {
  key: string;
  a: number; // from and to, as parts of the map's width
  b: number;
  slim: boolean;
}

const over = (a: { a: number; b: number }, b: { a: number; b: number }) => a.a < b.b - 1e-6 && b.a < a.b - 1e-6;

class Plan {
  readonly taken: Taken[] = [];
  constructor(
    readonly cols: number,
    readonly width: number, // of the map, without its edges
  ) {}
  px(s: number): number {
    return s * ((this.width + GAP) / this.cols) - GAP;
  }
  full(key: string, slot: Slot): Taken {
    const t = { key, ...slot, a: slot.m / this.cols, b: (slot.m + slot.s) / this.cols, slim: false };
    this.taken.push(t);
    return t;
  }
  slim(key: string, i: number, y: number): Taken {
    const n = slimsOf(this.cols);
    const t = { key, m: i, s: 1, y, h: SLIM_H, a: i / n, b: (i + 1) / n, slim: true };
    this.taken.push(t);
    return t;
  }
  free(m: number, s: number, y: number, h: number): boolean {
    const span = { a: m / this.cols, b: (m + s) / this.cols };
    return this.taken.every((t) => !over(t, span) || t.y >= y + h + GAP || t.y + t.h + GAP <= y);
  }
  // As high up as it fits, and there as far left.
  find(s: number, h: number): { m: number; y: number } {
    const ys = [...new Set([0, ...this.taken.map((t) => t.y + t.h + GAP)])].sort((a, b) => a - b);
    for (const y of ys) for (let m = 0; m + s <= this.cols; m++) if (this.free(m, s, y, h)) return { m, y };
    return { m: 0, y: ys.at(-1)! };
  }
  // How far an area can reach down without touching another one.
  reach(t: Taken): number {
    return Math.min(Infinity, ...this.taken.filter((o) => o !== t && o.y >= t.y + t.h && over(o, t)).map((o) => o.y - GAP - t.y));
  }
  push(t: Taken): void {
    for (const o of this.taken)
      if (o !== t && over(o, t) && o.y >= t.y && o.y < t.y + t.h + GAP) {
        o.y = t.y + t.h + GAP;
        this.push(o);
      }
  }
  get bottom(): number {
    return Math.max(0, ...this.taken.map((t) => t.y + t.h));
  }
}

// How many columns an area takes: those that its cards need side by side.
function spanOf(a: MapArea, chats: readonly MapChat[], plan: Plan, room: (id: string) => number): number {
  const least = Math.min(2, plan.cols);
  if (a.kind === 'offer') return least;
  const cap = Math.min(MOST, fitting(plan.px(plan.cols)));
  const n = a.kind === 'loose' ? Math.min(cap, Math.ceil(chats.filter((c) => !chats.some((p) => p.id === c.parent)).length / 6)) : new Rows(cap, (id) => room(id) > 0).width(forest(chats));
  for (let s = least; s < plan.cols; s++) if (fitting(plan.px(s)) >= n) return s;
  return plan.cols;
}

// How many buttons, of these widths and in this order, stand on the last line of an area that has `room` for them: all, or as
// many as leave place for "…". The first one always does, cut if it must. name: what the name after them takes at least, 0: none.
const DOTS_W = 32;
export const NAME_W = 72;
export function fitsIn(widths: readonly number[], room: number, name: number): number {
  let n = widths.length;
  const takes = () => widths.slice(0, n).reduce((sum, w) => sum + w + 8, n < widths.length ? DOTS_W : -8) + (name && name + 8);
  while (n > 1 && takes() > room) n--;
  return n;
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

// Where that makes the map clearly shorter it has narrower columns, three to a task.
export function placeMap(areas: readonly MapArea[], width: number, kept?: Kept, hold = false): Board {
  const [wide, dense] = [columnsOf(width), Math.max(3, 3 * Math.floor((width - 2 * EDGE + GAP) / DENSE))];
  if (kept && hold && (kept.cols === wide || kept.cols === dense)) return placeIn(kept.cols, areas, width, kept, true);
  const [first, other] = kept?.cols === dense ? [dense, wide] : [wide, dense];
  const a = placeIn(first, areas, width, kept, false);
  if (first === other) return a;
  const b = placeIn(other, areas, width, kept, false);
  return b.h < 0.9 * a.h ? b : a;
}

function placeIn(cols: number, areas: readonly MapArea[], width: number, kept: Kept | undefined, hold: boolean): Board {
  const plan = new Plan(cols, Math.max(width - 2 * EDGE, cols * 140));
  const was = hold ? kept : undefined;
  const byKey = new Map(areas.map((a) => [a.key, a]));
  const known = new Set(kept?.order);
  const order = [...(kept?.order ?? []), ...areas.filter((a) => !known.has(a.key)).map((a) => a.key)].slice(-500);
  const list = order.flatMap((k) => byKey.get(k) ?? []);
  const got: Record<string, number> = { ...was?.rooms };
  const shown: Record<string, string[]> = {};
  const saw = Object.fromEntries(list.map((a) => [a.key, JSON.stringify([byHand(a), a.trees, a.chats])]));
  const room = (id: string) => got[id] ?? 0;
  const drawn = (a: MapArea) => (a.kind === 'loose' ? shown[a.key]!.flatMap((id) => a.chats.find((c) => c.id === id) ?? []) : a.chats);
  const lay = (a: MapArea, s: number) => inside(a, drawn(a), plan.px(s), room);
  const gone = { ...was?.gone };

  const full = list.filter((a) => !a.slim);
  // What was there stands where it was.
  if (was) {
    for (const [k, slot] of Object.entries(was.slots)) byKey.get(k)?.slim === false ? plan.full(k, slot) : (gone[k] = slot);
    for (const [k, p] of Object.entries(was.slims)) if (byKey.get(k)?.slim) plan.slim(k, p.i, p.y);
  }
  for (const a of full) {
    const t = plan.taken.find((x) => x.key === a.key);
    if (!t) {
      if (a.kind === 'loose') shown[a.key] = awake(a);
      for (const c of a.chats) got[c.id] = c.feet[0] ?? 0;
      const s = spanOf(a, drawn(a), plan, room);
      const { h } = lay(a, s);
      const old = gone[a.key];
      if (old && old.h >= h && plan.free(old.m, old.s, old.y, old.h)) plan.full(a.key, old);
      else plan.full(a.key, { ...plan.find(s, h), s, h });
      delete gone[a.key];
      continue;
    }
    const lacks = !!a.chosen && !was!.shown[a.key]!.includes(a.chosen);
    if (was!.saw[a.key] === saw[a.key] && !lacks) {
      if (a.kind === 'loose') shown[a.key] = was!.shown[a.key]!;
      continue;
    }
    // It keeps the room it has, and uses what is free below it. What the user opens gets all it needs.
    const opened = lacks || JSON.parse(was!.saw[a.key]!)[0] !== byHand(a);
    const most = opened ? Infinity : Math.max(t.h, plan.reach(t));
    const fits = () => lay(a, t.s).h <= most;
    if (a.kind === 'loose') {
      const ids = new Map(a.chats.map((c) => [c.id, c]));
      const cards = (shown[a.key] = was!.shown[a.key]!.filter((id) => ids.has(id)));
      const knew = new Set((JSON.parse(was!.saw[a.key]!)[2] as MapChat[]).map((c) => c.id));
      for (const id of awake(a)) {
        if (cards.includes(id)) continue;
        // Where a quiet one stood, else after the others, else it is told in the last line. One that comes in anew always has a card.
        const at = lacks || (ids.get(id)!.parent && ids.has(ids.get(id)!.parent!)) ? -1 : cards.findIndex((x) => ids.get(x)!.quiet && !a.all && !a.chats.some((c) => c.parent === x || (c.id === x && c.parent && ids.has(c.parent))));
        const before = [...cards];
        if (at < 0) cards.push(id);
        else {
          cards[at] = id;
          got[id] = 0;
        }
        if (knew.has(id) && !fits()) cards.splice(0, Infinity, ...before);
      }
    }
    // A new chat may take the room of agents: first of those that ended.
    for (const c of a.chats) if (got[c.id] && !c.feet.length && !fits()) got[c.id] = 0;
    for (const c of a.chats) if (got[c.id] && !fits()) got[c.id] = 0;
    // Agents that come take room below their chat, but push no card to another column.
    const sides = () => JSON.stringify(Object.values(lay(a, t.s).cards).map((c) => c.x));
    const stood = sides();
    for (const c of drawn(a)) {
      const had = room(c.id);
      for (const r of c.feet) {
        if (r <= had) break;
        got[c.id] = r;
        if (fits() && sides() === stood) break;
        got[c.id] = had;
      }
    }
    t.h = Math.max(t.h, lay(a, t.s).h);
    plan.push(t);
  }
  if (!was)
    for (const t of [...plan.taken]) {
      const reach = plan.reach(t);
      const more = (reach < Infinity ? reach : plan.bottom - t.y) - t.h;
      if (more > 0 && more <= STRETCH) t.h += more;
    }
  // The slim ones after everything else, in free places among those that are there first.
  const n = slimsOf(cols);
  for (const a of list) {
    if (!a.slim || plan.taken.some((t) => t.key === a.key)) continue;
    const slims = plan.taken.filter((t) => t.slim);
    const last = Math.max(-1, ...slims.map((t) => t.y));
    const row = [...new Set(slims.map((t) => t.y))].sort((x, y) => x - y);
    const at = row.flatMap((y) => Array.from({ length: n }, (_, i) => ({ i, y }))).find((p) => !slims.some((t) => t.y === p.y && t.m === p.i) && plan.taken.every((t) => !over(t, { a: p.i / n, b: (p.i + 1) / n }) || t.y >= p.y + SLIM_H + GAP || t.y + t.h + GAP <= p.y));
    plan.slim(a.key, at?.i ?? 0, at?.y ?? (plan.taken.length ? Math.max(plan.bottom, last + SLIM_H) + GAP : 0));
  }

  const slots: Kept['slots'] = {};
  const slims: Kept['slims'] = {};
  const boxes = list.map((a): AreaBox => {
    const t = plan.taken.find((x) => x.key === a.key)!;
    if (t.slim) {
      slims[a.key] = { i: t.m, y: t.y };
      const w = (plan.width + GAP) / n;
      return { key: a.key, kind: a.kind, slim: true, x: t.m * w, y: t.y, w: w - GAP, h: SLIM_H, cards: {}, boss: [], trees: {}, hidden: a.chats.map((c) => c.id) };
    }
    slots[a.key] = { m: t.m, s: t.s, y: t.y, h: t.h };
    const x = t.m * ((plan.width + GAP) / cols);
    const { cards, boss, trees } = lay(a, t.s);
    for (const c of Object.values(cards)) (c.x += x), (c.fx += x), (c.y += t.y);
    for (const c of Object.values(trees)) (c.x += x), (c.y += t.y);
    return {
      key: a.key,
      kind: a.kind,
      slim: false,
      x,
      y: t.y,
      w: plan.px(t.s),
      h: t.h,
      cards,
      trees,
      boss: boss.map((l) => ({ ...l, pts: l.pts.map((p): Pt => [p[0] + x, p[1] + t.y]) })),
      hidden: a.chats.filter((c) => !cards[c.id]).map((c) => c.id),
    };
  });
  const ids = new Set(areas.flatMap((a) => a.chats.map((c) => c.id)));
  const board: Board = {
    areas: boxes,
    links: [],
    w: plan.width,
    h: plan.bottom,
    kept: { cols, order, slots, slims, gone, rooms: Object.fromEntries(Object.entries(got).filter(([id, r]) => r && ids.has(id))), shown, saw },
  };
  board.links = linksOf(board, areas);
  return board;
}

/* ---------- for the lines ---------- */

export const headOf = (a: Rect): Rect => ({ x: a.x + PAD, y: a.y, w: a.w - 2 * PAD, h: PAD + HEAD_H });
export const bandOf = (a: Rect): Rect => ({ x: a.x + PAD, y: a.y + a.h - 16 - BAND_H, w: a.w - 2 * PAD, h: BAND_H });

// A card, and its agents.
const solid = (c: Card): Rect[] => [c, ...(c.foot ? [{ x: c.fx, y: c.y + c.h, w: c.fw, h: c.foot }] : [])];
export function sceneOf(b: Board): Scene {
  const cards = Object.assign({}, ...b.areas.map((a) => a.cards)) as Scene['cards'];
  const texts = b.areas.flatMap((a) => (a.slim || a.kind === 'offer' ? [a] : [headOf(a), bandOf(a)]));
  return { cards, solids: [...Object.values(cards).flatMap(solid), ...b.areas.flatMap((a) => Object.values(a.trees)), ...texts], lines: [...b.areas.flatMap((a) => a.boss), ...b.links].map((l) => l.pts), borders: b.areas.filter((a) => !a.slim), world: { x: 0, y: 0, w: b.w, h: b.h } };
}

// A chat whose master has its card in another area: a line between the two.
function linksOf(b: Board, areas: readonly MapArea[]): Boss[] {
  const pairs = areas.flatMap((a) => a.chats.filter((c) => c.parent !== null && !a.chats.some((o) => o.id === c.parent)).map((c) => [c.parent!, c.id] as const));
  if (!pairs.length) return [];
  return route(sceneOf(b), pairs).flatMap((pts, i) => (pts ? [{ from: pairs[i]![0], to: pairs[i]![1], pts }] : []));
}
