// The map's layout and line routing, ported from the approved prototype (design/prototype.html).
// Pure: takes plain data, returns boxes and polylines.
//
// Chats sit by who opened whom: a chat's children under it, siblings side by side, every shared chat
// that heads its own chats as a tree of its own. A chat with many helpers shows them in a grid.
// Lines keep the prototype's shapes where those are clear of other cards; a line that would cross a
// card it does not connect is routed around the cards instead, and each label sits on its own line
// where it covers no card, header or other label: where no line has room for it, the label's place is
// found first and the line drawn through it.
// Which row and column a card has depends on chats and tasks only (placeMap), never on a chat's state, its agents or on
// what else is open in the window; a card with much room for its agents only pushes down what is below it. Message lines
// are drawn on top (routeMap). A map laid out before keeps its places (Kept).

export type Pt = [number, number];

export interface MapChat {
  id: string;
  project: string;
  task: string | null; // an open task, or null for a shared chat
  parent: string | null;
  foot: number; // the room its agents take under the card: up to AGENTS_FOOT hangs into the gap below it and moves nothing
}

export interface MapMsg {
  id: string;
  a: string; // from chat id
  b: string; // to chat id
  order: number; // newer is larger
  lw?: number; // width of its label on the map, in px; the widest label when not given
}

export interface MapInput {
  view: string; // 'all' or a project id
  projects: { id: string }[];
  tasks: { id: string; project: string }[]; // open tasks only, in display order
  chats: MapChat[]; // live chats only (not in a done task)
  suggested: { id: string; project: string }[]; // suggested tasks
  folded?: readonly string[]; // open tasks folded into summary cards
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
  root?: boolean;
  proj?: boolean;
  port?: boolean;
  suggest?: boolean;
  folded?: boolean;
  reg?: Box;
  foot?: number; // room that what hangs under a card takes
}

export interface Region extends Box {
  t: string; // task id
  folded?: boolean;
}

export interface MapPair<M extends MapMsg = MapMsg> {
  k: string;
  from: string;
  to: string;
  m: M; // the newest message of the pair
  n: number;
}

export interface Route<M extends MapMsg = MapMsg> {
  p: MapPair<M>;
  pts: Pt[];
  px: number; // the label's centre, on the line
  py: number;
  lw: number; // the label's width
  ar: string;
}

export interface Layout<M extends MapMsg = MapMsg> {
  pos: Record<string, Box>; // chat ids, 'proj:<id>', 'port:<id>', 'sug:<id>'
  regs: Region[];
  rs: Route<M>[];
  boss: Pt[][]; // a line from each master down to each chat it manages
  x0: number;
  y0: number;
  w: number;
  h: number;
  n: number;
}

// Where a view's cards are: the boxes in each row, by key, and every card's place. Also remembers boxes that are gone,
// so that an Undo brings them back where they were.
export interface Kept {
  rows: string[][];
  grid: string; // the sizes of its grids (gridOf)
  at: Record<string, Pt>; // as if no chat had agents
  folded?: string[]; // sorted folded task ids when this layout was kept
}

// How a project is packed: the widest row of boxes, and the columns of a grid of helpers and of lone chats.
export interface Shape {
  wrap: number;
  leaf: number;
  single: number;
  stack: boolean; // a task's lone chats under its trees, not beside them
}

export const W = 256;
export const FOLD_W = 400;
export const FOLD_H = 124;
export const PROJ_W = 360;
export const PORT_H = 48;
export const SUGGEST_H = 152;
export const SUGGEST_W = 320;
export const LABEL_H = 24;
export const LABEL_W = 224; // the widest label (CSS max-width)
const GX = 40; // between sibling trees
const GY = 80; // from a chat down to its chats
const LGX = 40; // between columns of a grid
const LGY = 56; // between rows of a grid of helpers
const SGX = 88; // between lone chats: room for a label on a line between two of them
const SGY = 56; // between rows of lone chats
const PAD = 20;
const LOW = 54; // under a task's cards: room for what hangs under the lowest
const HEAD = 52; // a task region's header and the room under it
export const RHEAD = 44; // the drawn header: task name and branch
export const AGENTS_FOOT = 50; // the room for agents that every gap under a card has
const NODE_H = 116;
const M = 6; // lines keep this far from cards they do not connect

export const key = (a: string, b: string) => (a < b ? a + '|' + b : b + '|' + a);

export function projH(input: MapInput, projectId: string): number {
  const tasks = input.tasks.filter((t) => t.project === projectId).length;
  const lone = input.chats.some((c) => c.project === projectId && !c.task) ? 1 : 0;
  return 164 + 32 * Math.max(1, tasks + lone);
}

// Which two boxes a message connects in this view, or null when it is not drawn.
export function ends(input: MapInput, m: MapMsg, chat: (id: string) => MapChat | undefined): [string, string] | null {
  const a = chat(m.a);
  const b = chat(m.b);
  if (!a || !b) return null;
  if (input.view === 'all') return a.project === b.project ? null : ['proj:' + a.project, 'proj:' + b.project];
  if (a.project !== input.view && b.project !== input.view) return null;
  const folded = input.folded?.length ? new Set(input.folded) : null;
  const end = (c: MapChat) => (c.project !== input.view ? 'port:' + c.project : c.task && folded?.has(c.task) ? 'task:' + c.task : c.id);
  const ea = end(a);
  const eb = end(b);
  return ea === eb ? null : [ea, eb];
}

// One line per pair of boxes, newest first; only the six newest unless `all`.
export function pairs<M extends MapMsg>(input: MapInput, msgs: M[], all = false): MapPair<M>[] {
  const byId = new Map(input.chats.map((c) => [c.id, c]));
  const chat = (id: string) => byId.get(id);
  const map = new Map<string, MapPair<M>>();
  for (const m of [...msgs].sort((x, y) => x.order - y.order)) {
    const e = ends(input, m, chat);
    if (!e) continue;
    const k = key(e[0], e[1]);
    const o = map.get(k);
    map.set(k, { k, from: e[0], to: e[1], m, n: (o?.n ?? 0) + 1 });
  }
  const l = [...map.values()].sort((x, y) => y.m.order - x.m.order);
  return all ? l : l.slice(0, 6);
}

/* ---------- boxes ---------- */

interface Item {
  w: number;
  h: number;
  key: string; // the same box in the next layout
  put: (x: number, y: number) => void;
}

interface Placed {
  pos: Record<string, Box>;
  regs: Region[];
  n: number;
}

const chunk = <T>(l: T[], n: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < l.length; i += n) out.push(l.slice(i, i + n));
  return out;
};


// The height a card takes: more than its own once its agents need more than the gap below it.
const tall = (c: MapChat) => NODE_H + Math.max(0, c.foot - AGENTS_FOOT);
const tallest = (l: MapChat[]) => Math.max(...l.map(tall));

interface Forest {
  roots: MapChat[];
  kids: (id: string) => MapChat[];
  size: (c: MapChat) => { w: number; h: number };
  place: (c: MapChat, x: number, y: number, put: (c: MapChat, x: number, y: number, top: boolean) => void) => void;
}

// One group of chats (a task, or the shared chats) as trees: children under their chat, side by side;
// more than `leaf` children that head no chats of their own go in a grid of `leaf` columns.
function forest(group: MapChat[], leaf: number): Forest {
  const ids = new Set(group.map((c) => c.id));
  const kidsOf = new Map<string, MapChat[]>();
  for (const c of group)
    if (c.parent && ids.has(c.parent) && c.parent !== c.id) {
      const l = kidsOf.get(c.parent);
      if (l) l.push(c);
      else kidsOf.set(c.parent, [c]);
    }
  const none: MapChat[] = [];
  const kids = (id: string) => kidsOf.get(id) ?? none;
  // Chats whose master is not in the group, and any left in a loop of masters, head a tree.
  const reach = new Set<string>();
  const walk = (c: MapChat) => {
    const stack = [c];
    while (stack.length) {
      const x = stack.pop()!;
      if (reach.has(x.id)) continue;
      reach.add(x.id);
      stack.push(...kids(x.id));
    }
  };
  const roots = group.filter((c) => !c.parent || !ids.has(c.parent));
  roots.forEach(walk);
  for (const c of group) if (!reach.has(c.id)) (roots.push(c), walk(c));
  const grid = (c: MapChat) => {
    const k = kids(c.id);
    return k.length > leaf && k.every((x) => !kids(x.id).length) ? leaf : 0;
  };
  const memo = new Map<string, { w: number; h: number }>();
  const size = (c: MapChat, seen = new Set<string>()): { w: number; h: number } => {
    const hit = memo.get(c.id);
    if (hit) return hit;
    seen.add(c.id);
    const k = kids(c.id).filter((x) => !seen.has(x.id));
    let s: { w: number; h: number };
    if (!k.length) s = { w: W, h: tall(c) };
    else if (grid(c)) {
      const g = grid(c);
      const rows = chunk(k, g);
      s = { w: g * W + (g - 1) * LGX, h: tall(c) + GY + rows.reduce((t, x) => t + tallest(x), 0) + LGY * (rows.length - 1) };
    } else {
      const ks = k.map((x) => size(x, seen));
      s = {
        w: Math.max(W, ks.reduce((t, x) => t + x.w, 0) + GX * (k.length - 1)),
        h: tall(c) + GY + Math.max(...ks.map((x) => x.h)),
      };
    }
    memo.set(c.id, s);
    return s;
  };
  const place = (root: MapChat, x0: number, y0: number, put: (c: MapChat, x: number, y: number, top: boolean) => void) => {
    const done = new Set<string>(); // each chat is placed once, also in a loop of masters
    const go = (c: MapChat, x: number, y: number, top: boolean) => {
      if (done.has(c.id)) return;
      done.add(c.id);
      const s = size(c);
      put(c, x + (s.w - W) / 2, y, top);
      const k = kids(c.id).filter((x1) => !done.has(x1.id));
      const ky = y + tall(c) + GY;
      const g = grid(c);
      if (g) {
        const n = Math.min(k.length, g);
        const gx0 = x + (s.w - (n * W + (n - 1) * LGX)) / 2;
        let ry = ky;
        for (const row of chunk(k, g)) {
          row.forEach((x1, j) => {
            done.add(x1.id);
            put(x1, gx0 + j * (W + LGX), ry, false);
          });
          ry += tallest(row) + LGY;
        }
        return;
      }
      const kw = k.reduce((t, x1) => t + size(x1).w, 0) + GX * (k.length - 1);
      let kx = x + (s.w - kw) / 2;
      for (const x1 of k) {
        go(x1, kx, ky, false);
        kx += size(x1).w + GX;
      }
    };
    go(root, x0, y0, true);
  };
  return { roots, kids, size: (c) => size(c), place };
}

// Chats that head no chats, in rows of `single`.
function loneGrid(lone: MapChat[], single: number) {
  const rows = chunk(lone, Math.max(1, single));
  const cols = Math.min(lone.length, Math.max(1, single));
  return {
    w: cols * W + (cols - 1) * SGX,
    h: rows.reduce((t, x) => t + tallest(x), 0) + SGY * (rows.length - 1),
    put: (x: number, y: number, node: (c: MapChat, x: number, y: number) => void) => {
      for (const row of rows) {
        row.forEach((c, j) => node(c, x + j * (W + SGX), y));
        y += tallest(row) + SGY;
      }
    },
  };
}

interface Prep {
  input: MapInput;
  groups: { task: string | null; chats: MapChat[] }[];
  forests: (leaf: number) => Forest[];
}

function prepare(input: MapInput): Prep {
  const groups: Prep['groups'] = [];
  if (input.view !== 'all') {
    const byTask = new Map<string | null, MapChat[]>();
    for (const c of input.chats) {
      if (c.project !== input.view) continue;
      const l = byTask.get(c.task);
      if (l) l.push(c);
      else byTask.set(c.task, [c]);
    }
    for (const t of input.tasks) if (t.project === input.view) groups.push({ task: t.id, chats: byTask.get(t.id) ?? [] });
    groups.push({ task: null, chats: byTask.get(null) ?? [] });
  }
  const cache = new Map<number, Forest[]>();
  const forests = (leaf: number) => {
    let f = cache.get(leaf);
    if (!f) cache.set(leaf, (f = groups.map((g) => forest(g.chats, leaf))));
    return f;
  };
  return { input, groups, forests };
}

// The boxes of a view as items to pack in rows. Chats only: lines and the ports for other projects
// come later, so cards keep their places as messages come and go.
function items(prep: Prep, shape: Shape): { items: Item[]; out: Placed } {
  const { input } = prep;
  const out: Placed = { pos: {}, regs: [], n: 0 };
  const pos = out.pos;
  const list: Item[] = [];
  const node = (c: MapChat, x: number, y: number, root: boolean, reg?: Box): Box => (pos[c.id] = { x, y, w: W, h: NODE_H, root, reg, foot: c.foot });

  if (input.view === 'all') {
    for (const p of input.projects) {
      const h = projH(input, p.id);
      list.push({
        key: 'proj:' + p.id,
        w: PROJ_W,
        h,
        put: (x, y) => {
          const o: Box = (pos['proj:' + p.id] = {
            x,
            y,
            w: PROJ_W,
            h,
            root: true,
            proj: true,
          });
          o.reg = o;
        },
      });
    }
    out.n = list.length;
    return { items: list, out };
  }

  const folded = input.folded?.length ? new Set(input.folded) : null;
  const fs = prep.forests(shape.leaf);
  prep.groups.forEach((g, gi) => {
    const f = fs[gi]!;
    const trees = f.roots.filter((c) => f.kids(c.id).length);
    const lone = f.roots.filter((c) => !f.kids(c.id).length);
    if (g.task === null) {
      // Shared chats: a chat with chats under it is a tree of its own; the others sit together in a grid.
      for (const c of trees) {
        const s = f.size(c);
        list.push({
          key: 'tree:' + c.id,
          w: s.w,
          h: s.h,
          put: (x, y) =>
            f.place(c, x, y, (k, kx, ky, top) => {
              const o = node(k, kx, ky, top);
              if (top) o.reg = o;
            }),
        });
      }
      if (lone.length) {
        const gr = loneGrid(lone, shape.single);
        list.push({
          key: 'lone',
          w: gr.w,
          h: gr.h,
          put: (x, y) =>
            gr.put(x, y, (c, cx1, cy1) => {
              const o = node(c, cx1, cy1, true);
              o.reg = o;
            }),
        });
      }
      return;
    }
    // A task: folded into a fixed-size summary card, or its trees side by side and its lone chats in a grid.
    // Without chats it is as large as with one, so the first chat moves nothing.
    const tid = g.task;
    if (folded?.has(tid)) {
      list.push({
        key: 'task:' + tid,
        w: FOLD_W,
        h: FOLD_H,
        put: (x, y) => {
          const r: Region = { t: tid, x, y, w: FOLD_W, h: FOLD_H, folded: true };
          out.regs.push(r);
          const o: Box = (pos['task:' + tid] = { x, y, w: FOLD_W, h: FOLD_H, root: true, folded: true });
          o.reg = o;
        },
      });
      return;
    }
    const tw = trees.reduce((s, c) => s + f.size(c).w, 0) + GX * Math.max(0, trees.length - 1);
    const th = trees.length ? Math.max(...trees.map((c) => f.size(c).h)) : 0;
    const gr = lone.length ? loneGrid(lone, shape.single) : null;
    const stack = !!gr && trees.length > 0 && shape.stack;
    const cw = !gr ? tw || W : !trees.length ? gr.w : stack ? Math.max(tw, gr.w) : tw + GX + gr.w;
    const ch = !gr ? th || NODE_H : !trees.length ? gr.h : stack ? th + SGY + gr.h : Math.max(th, gr.h);
    const w = Math.max(FOLD_W, cw + PAD * 2);
    const h = HEAD + ch + LOW;
    list.push({
      key: 'task:' + tid,
      w,
      h,
      put: (x, y) => {
        const r: Region = { t: tid, x, y, w, h };
        out.regs.push(r);
        let rx = x + PAD; // from the left, so that more chats move none of these
        for (const c of trees) {
          f.place(c, rx, y + HEAD, (k, kx, ky, top) => node(k, kx, ky, top, r));
          rx += f.size(c).w + GX;
        }
        if (gr) {
          const gx = x + PAD + (trees.length && !stack ? tw + GX : 0);
          gr.put(gx, y + HEAD + (stack ? th + SGY : 0), (c, cx1, cy1) => node(c, cx1, cy1, true, r));
        }
      },
    });
  });
  // A suggested task waits for one click to start.
  for (const s of input.suggested.filter((s) => s.project === input.view)) {
    list.push({
      key: 'sug:' + s.id,
      w: SUGGEST_W,
      h: SUGGEST_H,
      put: (x, y) => {
        const o: Box = (pos['sug:' + s.id] = {
          x,
          y,
          w: SUGGEST_W,
          h: SUGGEST_H,
          root: true,
          suggest: true,
        });
        o.reg = o;
      },
    });
  }
  out.n = list.length;
  return { items: list, out };
}

const gaps = (input: MapInput) => (input.view === 'all' ? { gx: 250, gy: 70 } : { gx: 72, gy: 56 });

// Rows of boxes, each row as wide as `wrap` at most.
function wrapped(input: MapInput, list: Item[], wrap: number): Item[][] {
  const { gx } = gaps(input);
  const rows: Item[][] = [];
  let rw = 0;
  for (const it of list) {
    const row = rows.at(-1);
    if (row && rw + gx + it.w <= wrap + 0.5) {
      rw += gx + it.w;
      row.push(it);
    } else {
      rw = it.w;
      rows.push([it]);
    }
  }
  return rows;
}

// The size of the rows under each other; places their boxes when `put`.
function pack(input: MapInput, rows: Item[][], put = false): { w: number; h: number } {
  const { gx, gy } = gaps(input);
  let y = 0;
  let w = 0;
  for (const row of rows) {
    let x = 0;
    for (const r of row) {
      if (put) r.put(x, y);
      x += r.w + gx;
    }
    w = Math.max(w, x - gx);
    y += Math.max(...row.map((r) => r.h)) + gy;
  }
  return { w, h: Math.max(0, y - gy) };
}

function place(input: MapInput, out: Placed, rows: Item[][]): void {
  out.regs.length = 0;
  pack(input, rows, true);
}

// Every packing worth trying: grid widths for helpers and lone chats, lone chats of a task beside or
// under its trees, and row widths.
function shapesOf(prep: Prep): { shape: Shape; list: Item[]; out: Placed }[] {
  const { input } = prep;
  const out: { shape: Shape; list: Item[]; out: Placed }[] = [];
  const base = prep.forests(Infinity);
  let many = 0;
  let lone = 0;
  let both = false;
  base.forEach((f, gi) => {
    let l = 0;
    let t = 0;
    for (const c of f.roots)
      if (f.kids(c.id).length) t++;
      else l++;
    lone = Math.max(lone, l);
    if (prep.groups[gi]!.task !== null && l && t) both = true;
  });
  const kidCount = new Map<string, number>();
  for (const g of prep.groups) for (const c of g.chats) if (c.parent) kidCount.set(c.parent, (kidCount.get(c.parent) ?? 0) + 1);
  for (const v of kidCount.values()) many = Math.max(many, v);
  const leafs = many > 3 ? [3, 4, 5, 6, Infinity] : [Infinity];
  const singles = lone > 1 ? [1, 2, 3, 4, 6].filter((s) => s <= lone) : [1];
  const stacks = both ? [false, true] : [false];
  const { gx } = gaps(input);
  for (const leaf of leafs)
    for (const single of singles)
      for (const stack of stacks) {
        const { items: list, out: placed } = items(prep, {
          wrap: 0,
          leaf,
          single,
          stack,
        });
        const ws = new Set<number>();
        let w = -gx;
        for (const it of list.slice(0, 8)) {
          w += gx + it.w;
          ws.add(w);
        }
        if (!list.length) ws.add(0);
        for (const wrap of ws) out.push({ shape: { wrap, leaf, single, stack }, list, out: placed });
      }
  return out;
}

export function shapes(input: MapInput): Shape[] {
  return shapesOf(prepare(input)).map((x) => x.shape);
}

/* ---------- lines ---------- */

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const cx = (n: Box) => n.x + n.w / 2;
const bot = (n: Box) => n.y + n.h + (n.foot ?? 0); // lines leave a card below its agents
const grow = (r: Rect, m: number): Rect => ({
  x: r.x - m,
  y: r.y - m,
  w: r.w + 2 * m,
  h: r.h + 2 * m,
});
// A card and what hangs under it.
const solid = (b: Box): Rect => ({
  x: b.x,
  y: b.y,
  w: b.w,
  h: b.h + (b.foot ?? 0),
});
const hits = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

// A straight segment that passes through the inside of a rectangle.
function cuts(p: Pt, q: Pt, r: Rect): boolean {
  const x1 = Math.min(p[0], q[0]);
  const x2 = Math.max(p[0], q[0]);
  const y1 = Math.min(p[1], q[1]);
  const y2 = Math.max(p[1], q[1]);
  return x1 < r.x + r.w && x2 > r.x && y1 < r.y + r.h && y2 > r.y;
}

export function crosses(pts: Pt[], rs: Rect[]): boolean {
  for (let i = 1; i < pts.length; i++) for (const r of rs) if (cuts(pts[i - 1]!, pts[i]!, r)) return true;
  return false;
}

// Rectangles in buckets, to find the few near a point or a line quickly.
class Grid {
  readonly rs: Rect[] = [];
  readonly tag: string[] = [];
  private readonly cells = new Map<number, number[]>();
  private readonly seen: number[] = [];
  private tick = 0;
  private static readonly S = 192;
  add(r: Rect, tag: string): void {
    const i = this.rs.length;
    this.rs.push(r);
    this.tag.push(tag);
    this.seen.push(0);
    this.each(r, (k) => {
      const l = this.cells.get(k);
      if (l) l.push(i);
      else this.cells.set(k, [i]);
      return false;
    });
  }
  private each(r: Rect, f: (k: number) => boolean): boolean {
    const S = Grid.S;
    const x1 = Math.floor(r.x / S);
    const x2 = Math.floor((r.x + r.w) / S);
    const y1 = Math.floor(r.y / S);
    const y2 = Math.floor((r.y + r.h) / S);
    for (let x = x1; x <= x2; x++) for (let y = y1; y <= y2; y++) if (f((x + 50_000) * 100_000 + (y + 50_000))) return true;
    return false;
  }
  // Calls `f` once for each rectangle in a bucket that `q` touches, until `f` says to stop.
  some(q: Rect, f: (i: number) => boolean): boolean {
    const t = ++this.tick;
    return this.each(q, (k) => {
      const l = this.cells.get(k);
      if (!l) return false;
      for (const i of l) {
        if (this.seen[i] === t) continue;
        this.seen[i] = t;
        if (f(i)) return true;
      }
      return false;
    });
  }
}

const segRect = (p: Pt, q: Pt): Rect => ({
  x: Math.min(p[0], q[0]),
  y: Math.min(p[1], q[1]),
  w: Math.abs(q[0] - p[0]),
  h: Math.abs(q[1] - p[1]),
});

// Whether the line runs through a box or header other than `own`, kept `m` away from them.
function hitsAny(g: Grid, pts: Pt[], own: string[], m: number): boolean {
  for (let i = 1; i < pts.length; i++) {
    const p = pts[i - 1]!;
    const q = pts[i]!;
    if (g.some(grow(segRect(p, q), m + 1), (k) => !own.includes(g.tag[k]!) && cuts(p, q, grow(g.rs[k]!, m)))) return true;
  }
  return false;
}

interface Port {
  p: Pt;
  d: Pt; // outwards
}

const ports4 = (b: Box): Port[] => [
  { p: [cx(b), bot(b)], d: [0, 1] },
  { p: [cx(b), b.y], d: [0, -1] },
  { p: [b.x + b.w, b.y + b.h / 2], d: [1, 0] },
  { p: [b.x, b.y + b.h / 2], d: [-1, 0] },
];

const DX = [1, 0, -1, 0];
const DY = [0, 1, 0, -1];
const dirOf = (d: Pt) => (d[0] > 0 ? 0 : d[1] > 0 ? 1 : d[0] < 0 ? 2 : 3);
const STUB = M + 10;
const BEND = 40;
const r2 = (v: number) => Math.round(v * 2) / 2;

// Sorted lanes: one between every two neighbouring edges, the window's sides, and the given extras.
function lanes(edges: number[], lo: number, hi: number, extra: number[]): number[] {
  const s = [lo, hi, ...edges.filter((v) => v > lo && v < hi)].sort((a, b) => a - b);
  const out: number[] = [lo, hi];
  for (let i = 1; i < s.length; i++) if (s[i]! - s[i - 1]! > 0.01) out.push((s[i]! + s[i - 1]!) / 2);
  for (const v of extra) if (v >= lo && v <= hi) out.push(v);
  const r = out.map(r2).sort((a, b) => a - b);
  return r.filter((v, i) => !i || v !== r[i - 1]);
}

// First index with l[i] > v (strict), by binary search.
function above(l: number[], v: number): number {
  let a = 0;
  let b = l.length;
  while (a < b) {
    const m = (a + b) >> 1;
    if (l[m]! > v) b = m;
    else a = m + 1;
  }
  return a;
}

// The shortest line with few bends from one of `from` to one of `to` that keeps M clear of every box
// and header in `g` and of `extra`, running in the middle of the gaps between them. It looks near the
// ends first and further out only when it must. Null when there is none.
function orth(from: Port[], to: Port[], g: Grid, extra: Rect[], world: Rect): Pt[] | null {
  const stub = (p: Port): Pt => [p.p[0] + p.d[0] * STUB, p.p[1] + p.d[1] * STUB];
  const ss = [...from, ...to].map(stub);
  const bx = Math.min(...ss.map((p) => p[0]));
  const by = Math.min(...ss.map((p) => p[1]));
  const box: Rect = {
    x: bx,
    y: by,
    w: Math.max(...ss.map((p) => p[0])) - bx,
    h: Math.max(...ss.map((p) => p[1])) - by,
  };
  const x0 = Math.min(world.x, box.x);
  const y0 = Math.min(world.y, box.y);
  const outer = grow(
    {
      x: x0,
      y: y0,
      w: Math.max(world.x + world.w, box.x + box.w) - x0,
      h: Math.max(world.y + world.h, box.y + box.h) - y0,
    },
    80,
  );
  // Near the two ends first; failing that, everywhere.
  for (const m of [140, Infinity]) {
    const near = grow(box, m);
    const last = !Number.isFinite(m) || (near.x <= outer.x && near.y <= outer.y && near.x + near.w >= outer.x + outer.w && near.y + near.h >= outer.y + outer.h);
    const win = last ? outer : near;
    const r = search(from, to, stub, g, extra, win);
    if (r || last) return r;
  }
  return null;
}

function search(from: Port[], to: Port[], stub: (p: Port) => Pt, g: Grid, extra: Rect[], win: Rect): Pt[] | null {
  const obs: Rect[] = [];
  g.some(win, (k) => (obs.push(grow(g.rs[k]!, M)), false));
  for (const r of extra) if (hits(r, win)) obs.push(grow(r, M));
  const ss = [...from, ...to].map(stub);
  const xs = lanes(
    obs.flatMap((r) => [r.x, r.x + r.w]),
    win.x,
    win.x + win.w,
    ss.map((p) => r2(p[0])),
  );
  const ys = lanes(
    obs.flatMap((r) => [r.y, r.y + r.h]),
    win.y,
    win.y + win.h,
    ss.map((p) => r2(p[1])),
  );
  const nx = xs.length;
  const ny = ys.length;
  const blocked = new Uint8Array(nx * ny);
  for (const r of obs) {
    const i1 = above(xs, r.x);
    const i2 = above(xs, r.x + r.w - 1e-9);
    const j1 = above(ys, r.y);
    const j2 = above(ys, r.y + r.h - 1e-9);
    for (let i = i1; i < i2; i++) {
      if (xs[i]! >= r.x + r.w) break;
      for (let j = j1; j < j2; j++) if (ys[j]! < r.y + r.h) blocked[i * ny + j] = 1;
    }
  }
  const idx = (v: number, l: number[]) => {
    const i = above(l, r2(v) - 0.01);
    return i < l.length && l[i] === r2(v) ? i : -1;
  };
  const N = nx * ny * 4;
  const cost = new Float64Array(N).fill(Infinity);
  const prev = new Int32Array(N).fill(-1);
  // A binary heap of states by cost plus the distance still to go (A*).
  let cap = 1024;
  let hk = new Float64Array(cap);
  let hs = new Int32Array(cap);
  let hn = 0;
  const push = (c: number, s: number) => {
    if (hn === cap) {
      cap *= 2;
      const k2 = new Float64Array(cap);
      k2.set(hk);
      hk = k2;
      const s2 = new Int32Array(cap);
      s2.set(hs);
      hs = s2;
    }
    let i = hn++;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (hk[p]! <= c) break;
      hk[i] = hk[p]!;
      hs[i] = hs[p]!;
      i = p;
    }
    hk[i] = c;
    hs[i] = s;
  };
  const pop = (): number => {
    const top = hs[0]!;
    hn--;
    if (hn > 0) {
      const lk = hk[hn]!;
      const ls = hs[hn]!;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        if (l >= hn) break;
        const m = l + 1 < hn && hk[l + 1]! < hk[l]! ? l + 1 : l;
        if (hk[m]! >= lk) break;
        hk[i] = hk[m]!;
        hs[i] = hs[m]!;
        i = m;
      }
      hk[i] = lk;
      hs[i] = ls;
    }
    return top;
  };
  const goal = new Map<number, Port>();
  const gx: number[] = [];
  const gy: number[] = [];
  for (const t of to) {
    const s = stub(t);
    const i = idx(s[0], xs);
    const j = idx(s[1], ys);
    if (i >= 0 && j >= 0 && !blocked[i * ny + j]) {
      goal.set(i * ny + j, t);
      gx.push(xs[i]!);
      gy.push(ys[j]!);
    }
  }
  if (!goal.size) return null;
  // The least still to go: the distance, and a bend when the goal is not straight ahead.
  const h = (x: number, y: number) => {
    let b = Infinity;
    for (let k = 0; k < gx.length; k++) {
      const dx = Math.abs(gx[k]! - x);
      const dy = Math.abs(gy[k]! - y);
      b = Math.min(b, dx + dy + (dx > 0.1 && dy > 0.1 ? BEND : 0));
    }
    return b;
  };
  // cost so far plus the least still to go; on a tie, the state further along first
  const key = (c: number, i: number, j: number) => c + h(xs[i]!, ys[j]!) - c * 1e-7;
  const sid = (i: number, j: number, d: number) => ((i * ny + j) << 2) | d;
  for (const f of from) {
    const s = stub(f);
    const i = idx(s[0], xs);
    const j = idx(s[1], ys);
    if (i < 0 || j < 0 || blocked[i * ny + j]) continue;
    const id = sid(i, j, dirOf(f.d));
    if (STUB < cost[id]!) {
      cost[id] = STUB;
      push(key(STUB, i, j), id);
    }
  }
  let best = Infinity;
  let end = -1;
  let endPort: Port | null = null;
  while (hn) {
    const f0 = hk[0]!;
    if (f0 >= best) break;
    const s = pop();
    const d = s & 3;
    const cell = s >> 2;
    const i = Math.floor(cell / ny);
    const j = cell % ny;
    const c = cost[s]!;
    if (f0 > key(c, i, j) + 1e-9) continue; // an old entry
    const gp = goal.get(cell);
    if (gp) {
      const total = c + STUB + (d === dirOf([-gp.d[0], -gp.d[1]]) ? 0 : BEND);
      if (total < best) {
        best = total;
        end = s;
        endPort = gp;
      }
    }
    for (let nd = 0; nd < 4; nd++) {
      if (nd === (d + 2) % 4) continue;
      const ni = i + DX[nd]!;
      const nj = j + DY[nd]!;
      if (ni < 0 || nj < 0 || ni >= nx || nj >= ny || blocked[ni * ny + nj]) continue;
      const nc = c + Math.abs(xs[ni]! - xs[i]!) + Math.abs(ys[nj]! - ys[j]!) + (nd === d ? 0 : BEND);
      const id = sid(ni, nj, nd);
      if (nc < cost[id]!) {
        cost[id] = nc;
        prev[id] = s;
        push(key(nc, ni, nj), id);
      }
    }
  }
  if (end < 0 || !endPort) return null;
  const path: Pt[] = [];
  for (let s = end; s >= 0; s = prev[s]!) {
    const cell = s >> 2;
    path.push([xs[Math.floor(cell / ny)]!, ys[cell % ny]!]);
  }
  path.reverse();
  const start = from.find((f) => {
    const s = stub(f);
    return Math.abs(r2(s[0]) - path[0]![0]) < 0.6 && Math.abs(r2(s[1]) - path[0]![1]) < 0.6;
  })!;
  return simplify([start.p, ...path, endPort.p]);
}

// Drops repeated points and points in the middle of a straight run.
function simplify(pts: Pt[]): Pt[] {
  const out: Pt[] = [];
  for (const p of pts) {
    const a = out[out.length - 1];
    if (a && Math.abs(a[0] - p[0]) < 0.5 && Math.abs(a[1] - p[1]) < 0.5) continue;
    const b = out[out.length - 2];
    // a is dropped only on a straight run that keeps its direction, not where the line turns back
    const v = a && b && Math.abs(b[0] - a[0]) < 0.5 && Math.abs(a[0] - p[0]) < 0.5 && (a[1] - b[1]) * (p[1] - a[1]) >= 0;
    const h = a && b && Math.abs(b[1] - a[1]) < 0.5 && Math.abs(a[1] - p[1]) < 0.5 && (a[0] - b[0]) * (p[0] - a[0]) >= 0;
    if (v || h) out.pop();
    out.push(p);
  }
  return out;
}

const onLine = (pts: Pt[], c: Pt) =>
  pts.slice(1).some((q, i) => {
    const p = pts[i]!;
    return c[0] >= Math.min(p[0], q[0]) - 0.5 && c[0] <= Math.max(p[0], q[0]) + 0.5 && c[1] >= Math.min(p[1], q[1]) - 0.5 && c[1] <= Math.max(p[1], q[1]) + 0.5;
  });

// Points along a line, nearest first to the point `at` (0 its start, 1 its end) of the way along it.
function along(pts: Pt[], at: number): Pt[] {
  const seg = pts.slice(1).map((q, i) => Math.abs(q[0] - pts[i]![0]) + Math.abs(q[1] - pts[i]![1]));
  const total = seg.reduce((s, x) => s + x, 0);
  const step = Math.max(6, total / 240);
  const out: { c: Pt; d: number }[] = [];
  let run = 0;
  seg.forEach((len, i) => {
    const a = pts[i]!;
    const b = pts[i + 1]!;
    for (let t = 0; t <= len; t += step) {
      const f = len ? t / len : 0;
      out.push({
        c: [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f],
        d: Math.abs(run + t - total * at),
      });
    }
    run += len;
  });
  return out.sort((x, y) => x.d - y.d).map((x) => x.c);
}

const labelRect = (c: Pt, w: number): Rect => ({
  x: c[0] - w / 2 - 3,
  y: c[1] - LABEL_H / 2 - 3,
  w: w + 6,
  h: LABEL_H + 6,
});
const widths = (lw: number) => [...new Set([lw, Math.min(lw, 150), Math.min(lw, 110), Math.min(lw, 98), Math.min(lw, 72)])];

// The label's centre and width: on its own line, covering no card, header or other label. The preferred
// point first, then the free point nearest `at` along the line; a narrower label (its text is cut short)
// when the full one fits nowhere.
function label(pts: Pt[], lw: number, free: (r: Rect) => boolean, prefer: Pt, at: number): { c: Pt; w: number; ok: boolean } {
  const cands = [...(onLine(pts, prefer) ? [prefer] : []), ...along(pts, at)];
  for (const w of widths(lw)) {
    const c = cands.find((x) => free(labelRect(x, w)));
    if (c) return { c, w, ok: true };
  }
  return { c: cands[0] ?? prefer, w: Math.min(lw, 72), ok: false };
}

// Free places for a label of width `w` near `near`, nearest first, with room for a line to run
// straight through it from both sides.
function spots(near: Pt, w: number, free: (r: Rect) => boolean, inside: Rect, max = 4, reach = 1500): Pt[] {
  const S = 24;
  const out: Pt[] = [];
  const spare: Pt[] = []; // outside the boxes: the map grows for these, so only when there is no other
  const room = (c: Pt): Rect => ({
    x: c[0] - w / 2 - STUB - M - 1,
    y: c[1] - LABEL_H / 2 - 3,
    w: w + 2 * (STUB + M + 1),
    h: LABEL_H + 6,
  });
  const x0 = Math.round(near[0]);
  const y0 = Math.round(near[1]);
  for (let k = 0; k * S <= reach && out.length < max; k++) {
    const ring: Pt[] = [];
    if (!k) ring.push([x0, y0]);
    for (let t = -k; t <= k && k; t++) {
      ring.push([x0 + t * S, y0 - k * S], [x0 + t * S, y0 + k * S]);
      if (Math.abs(t) < k) ring.push([x0 - k * S, y0 + t * S], [x0 + k * S, y0 + t * S]);
    }
    ring.sort((p, q) => Math.hypot(p[0] - x0, p[1] - y0) - Math.hypot(q[0] - x0, q[1] - y0));
    for (const c of ring) {
      if (out.length >= max) break;
      const r = room(c);
      const within = r.x >= inside.x && r.y >= inside.y && r.x + r.w <= inside.x + inside.w && r.y + r.h <= inside.y + inside.h;
      if (!within && (spare.length >= max || k * S > 3 * Math.max(inside.w, inside.h))) continue;
      if (free(r)) (within ? out : spare).push(c);
    }
    if (!out.length && spare.length >= max && k * S > Math.max(inside.w, inside.h)) break;
  }
  return [...out, ...spare];
}

// The prototype's line for a pair, and where it put the label; null where it has no line for one.
function classic<M extends MapMsg>(
  pos: Record<string, Box>,
  regs: Box[],
  p: MapPair<M>,
  chat: (id: string) => MapChat | undefined,
  st: { trunk: Record<string, number>; lev: Record<string, number>; g: number },
): { pts: Pt[]; px: number; py: number; ar: string } | null {
  const a = pos[p.from]!;
  const b = pos[p.to]!;
  const ca = chat(p.from);
  const cb = chat(p.to);
  if (ca && cb && (ca.parent === cb.id || cb.parent === ca.id)) {
    const down = cb.parent === ca.id;
    const P = down ? a : b;
    const K = down ? b : a;
    if (P.foot) return null; // no room for its trunks between its agents and its chats: around the cards
    const pid = down ? ca.id : cb.id;
    const d = cx(K) - cx(P);
    const s = Math.abs(d) < 4 ? 0 : Math.sign(d);
    const k = (st.trunk[pid + s] = (st.trunk[pid + s] ?? -1) + 1);
    const o = 8 + 7 * k;
    const m = bot(P) + 38 - o;
    const side = st.trunk[pid + 1] != null ? -10 : 10;
    const pts: Pt[] = s
      ? [
          [cx(P) + s * o, bot(P)],
          [cx(P) + s * o, m],
          [cx(K) + s * 10, m],
          [cx(K) + s * 10, K.y],
        ]
      : [
          [cx(P) + side, bot(P)],
          [cx(K) + side, K.y],
        ];
    return {
      pts: down ? pts : pts.reverse(),
      px: cx(K) + (s ? s * 10 : side),
      py: K.y - 20,
      ar: down ? '↓' : '↑',
    };
  }
  const right = cx(b) > cx(a);
  if (ca && cb && ca.task && ca.task === cb.task && ca.parent && ca.parent === cb.parent) {
    const k = (st.lev[ca.task] = (st.lev[ca.task] ?? -1) + 1);
    const y = Math.max(bot(a), bot(b)) + 46 + 32 * k;
    return {
      pts: [
        [cx(a) + 64, bot(a)],
        [cx(a) + 64, y],
        [cx(b) + 64, y],
        [cx(b) + 64, bot(b)],
      ],
      px: (cx(a) + cx(b)) / 2 + 64,
      py: y,
      ar: right ? '→' : '←',
    };
  }
  const ra = a.reg;
  const rb = b.reg;
  if (!ra || !rb) return null;
  const off = (st.g++ % 4) * 10;
  if (a.proj && Math.abs(cx(a) - cx(b)) < 4) {
    const dn = b.y > a.y;
    const x = cx(a) + off;
    const pts: Pt[] = dn
      ? [
          [x, bot(a)],
          [x, b.y],
        ]
      : [
          [x, a.y],
          [x, bot(b)],
        ];
    return {
      pts,
      px: x,
      py: (pts[0]![1] + pts[1]![1]) / 2,
      ar: dn ? '↓' : '↑',
    };
  }
  const exit = (n: Box, gx: number): Pt[] =>
    n.root
      ? [
          [gx > cx(n) ? n.x + n.w : n.x, n.y + n.h / 2 + off],
          [gx, n.y + n.h / 2 + off],
        ]
      : [
          [cx(n) + (gx > cx(n) ? 84 : -84), bot(n)],
          [cx(n) + (gx > cx(n) ? 84 : -84), n.reg!.y + n.reg!.h - 12],
          [gx, n.reg!.y + n.reg!.h - 12],
        ];
  const L = ra.x + ra.w <= rb.x;
  const R = rb.x + rb.w <= ra.x;
  let pts: Pt[] | undefined;
  if (L || R) {
    const lo = L ? ra.x + ra.w : rb.x + rb.w;
    const hi = L ? rb.x : ra.x;
    const near = regs.filter((r) => r !== ra && r !== rb);
    const via = (gx: number) => [...exit(a, gx), ...exit(b, gx).reverse()];
    pts = [(lo + hi) / 2 + off - 10, hi - 40 - off, lo + 26 + off].map(via).find(
      (q) =>
        !crosses(
          q,
          near.map((r) => grow(r, 8)),
        ),
    );
    if (!pts) {
      const yb = Math.max(ra.y + ra.h, rb.y + rb.h, ...near.map((r) => r.y + r.h)) + 24 + off;
      const ga = L ? ra.x + ra.w + 26 + off : ra.x - 26 - off;
      const gb = L ? rb.x - 26 - off : rb.x + rb.w + 26 + off;
      pts = [...exit(a, ga), [ga, yb], [gb, yb], ...exit(b, gb).reverse()];
    }
  } else {
    const gx = Math.max(ra.x + ra.w, rb.x + rb.w) + 26 + off;
    pts = [...exit(a, gx), ...exit(b, gx).reverse()];
  }
  const mid = longest(pts);
  return { pts, px: mid[0], py: mid[1], ar: right ? '→' : '←' };
}

// The middle of the longest segment, preferring short horizontal ones (the prototype's label spot).
function longest(pts: Pt[]): Pt {
  let best = -1;
  let out: Pt = pts[0]!;
  for (let i = 1; i < pts.length; i++) {
    const w = Math.abs(pts[i]![0] - pts[i - 1]![0]);
    const l = w + Math.abs(pts[i]![1] - pts[i - 1]![1]) + (w > 200 ? 1e4 : 0);
    if (l > best) {
      best = l;
      out = [(pts[i]![0] + pts[i - 1]![0]) / 2, (pts[i]![1] + pts[i - 1]![1]) / 2];
    }
  }
  return out;
}

// The boxes of a view and where they are, with the line from each master to each chat it manages.
// It does not depend on messages: lines for those are drawn on top of it (routeMap).
export interface Board {
  pos: Record<string, Box>;
  regs: Region[];
  boss: Pt[][];
  n: number;
  kept: Kept; // for the next layout of this view
}

// Every box and task header, to keep lines and labels off them.
function cardGrid(pos: Record<string, Box>, regs: Region[]): Grid {
  const g = new Grid();
  for (const [k, b] of Object.entries(pos)) g.add(solid(b), k);
  // Folded tasks are already in `pos` as full solid cards under `task:<id>`, so do not double-add their header.
  for (const r of regs) if (!r.folded) g.add({ x: r.x, y: r.y, w: r.w, h: RHEAD }, 'head:' + r.t);
  return g;
}

function worldOf(pos: Record<string, Box>, regs: Region[]): Rect {
  const rs = [...Object.values(pos).map(solid), ...regs];
  if (!rs.length) return { x: 0, y: 0, w: 400, h: 200 };
  const x = Math.min(...rs.map((r) => r.x));
  const y = Math.min(...rs.map((r) => r.y));
  return {
    x,
    y,
    w: Math.max(...rs.map((r) => r.x + r.w)) - x,
    h: Math.max(...rs.map((r) => r.y + r.h)) - y,
  };
}

function bossLines(input: MapInput, pos: Record<string, Box>, g: Grid, world: Rect): Pt[][] {
  const folded = input.folded?.length ? new Set(input.folded) : null;
  const byId = new Map(input.chats.map((c) => [c.id, c]));
  const endOf = (c: MapChat) => (c.task && folded?.has(c.task) ? 'task:' + c.task : c.id);
  const seen = new Set<string>();
  const boss: Pt[][] = [];
  for (const c of input.chats) {
    if (!c.parent) continue;
    const p = byId.get(c.parent);
    if (!p) continue;
    const toKey = endOf(c);
    const fromKey = endOf(p);
    if (toKey === fromKey) continue; // internal to a folded task
    const pairKey = `${fromKey}>${toKey}`;
    if (seen.has(pairKey)) continue; // one line per (master, folded task)
    const n = pos[toKey];
    const b = pos[fromKey];
    if (!n || !b || b.proj || b.port) continue;
    seen.add(pairKey);
    const x = cx(b);
    const y = bot(b);
    const X = cx(n);
    const bus = y + (b.foot ? 8 : 38);
    const pref: Pt[] =
      Math.abs(X - x) < 2
        ? [
            [x, y],
            [X, n.y],
          ]
        : [
            [x, y],
            [x, bus],
            [X, bus],
            [X, n.y],
          ];
    // The prototype's line where it is clear: a chat under its master, in the same tree.
    if (n.y >= bus + 12 && !hitsAny(g, pref, [toKey, fromKey], M - 2)) {
      boss.push(pref);
      continue;
    }
    // A master that staffs a task, or a loop of masters after a hand-over: around the cards.
    const side = (k: Box): Port[] => [
      { p: [k.x + k.w, k.y + k.h / 2], d: [1, 0] },
      { p: [k.x, k.y + k.h / 2], d: [-1, 0] },
    ];
    const r = orth([{ p: [x, y], d: [0, 1] }, ...side(b)], [{ p: [X, n.y], d: [0, -1] }, ...side(n)], g, [], world);
    boss.push(r ?? pref);
  }
  return boss;
}

const foldedKey = (folded?: readonly string[]) => (folded?.length ? [...new Set(folded)].sort().join('\0') : '');

function boardOf(input: MapInput, placed: Placed, kept: Kept): Board {
  return { ...placed, kept, boss: bossLines(input, placed.pos, cardGrid(placed.pos, placed.regs), worldOf(placed.pos, placed.regs)) };
}

function keptOf(input: MapInput, placed: Placed, rows: string[][], grid: string, was?: Kept): Kept {
  const folded = input.folded?.length ? [...new Set(input.folded)].sort() : undefined;
  return {
    rows,
    grid,
    at: { ...was?.at, ...Object.fromEntries(Object.entries(placed.pos).map(([k, b]): [string, Pt] => [k, [b.x, b.y]])) },
    ...(folded ? { folded } : {}),
  };
}

// Lines for the messages on a board, each with its label; boxes for chats of other projects that
// message this one go in a column to the right.
export function routeMap<M extends MapMsg>(input: MapInput, board: Board, ps: MapPair<M>[]): Layout<M> {
  const pos: Record<string, Box> = { ...board.pos };
  const { regs } = board;
  const ports = [...new Set(ps.flatMap((p) => [p.from, p.to]).filter((e) => e.startsWith('port:')))];
  if (ports.length) {
    const w0 = worldOf(board.pos, regs);
    let y = w0.y;
    const x = Object.keys(board.pos).length ? w0.x + w0.w + gaps(input).gx : 0;
    for (const k of ports) {
      const o: Box = (pos[k] = {
        x,
        y,
        w: W,
        h: PORT_H,
        root: true,
        port: true,
      });
      o.reg = o;
      y += PORT_H + 44;
    }
  }
  const byId = new Map(input.chats.map((c) => [c.id, c]));
  const chat = (id: string) => byId.get(id);
  const g = cardGrid(pos, regs);
  const world = worldOf(pos, regs);
  const labels = new Grid();
  const free = (r: Rect) => !g.some(r, (k) => hits(r, g.rs[k]!)) && !labels.some(r, (k) => hits(r, labels.rs[k]!));

  const rs: Route<M>[] = [];
  const st = {
    trunk: {} as Record<string, number>,
    lev: {} as Record<string, number>,
    g: 0,
  };
  const obstacles = [...regs.filter((r) => !r.folded), ...Object.values(pos).filter((b) => b.suggest || b.folded)];
  // Lines between a chat and its master first, nearest first, as the prototype stacks their trunks.
  const order = ps
    .map((p) => ({ p, a: pos[p.from], b: pos[p.to] }))
    .filter((x): x is { p: MapPair<M>; a: Box; b: Box } => !!x.a && !!x.b)
    .map((x) => {
      const ca = chat(x.p.from);
      const cb = chat(x.p.to);
      const pc = !!ca && !!cb && (ca.parent === cb.id || cb.parent === ca.id);
      return { ...x, pc, d: pc ? Math.abs(cx(x.a) - cx(x.b)) : Infinity };
    })
    .sort((x, y) => x.d - y.d);
  for (const { p, a, b, pc } of order) {
    const lw = Math.min(LABEL_W, p.m.lw ?? LABEL_W);
    const own = [p.from, p.to];
    const down = pc && chat(p.to)?.parent === p.from;
    const up = pc && !down;
    const K = down ? b : a; // the managed chat, for a line between a chat and its master
    const at = pc ? (down ? 0.85 : 0.15) : 0.5;
    const ar = pc ? (down ? '↓' : '↑') : cx(b) > cx(a) ? '→' : '←';
    const routed = (exact: boolean) => {
      const from: Port[] = exact && down ? [{ p: [cx(a) + 10, bot(a)], d: [0, 1] }] : exact && up ? [{ p: [cx(a) + 10, a.y], d: [0, -1] }] : ports4(a);
      const to: Port[] = exact && down ? [{ p: [cx(b) + 10, b.y], d: [0, -1] }] : exact && up ? [{ p: [cx(b) + 10, bot(b)], d: [0, 1] }] : ports4(b);
      const pts = orth(from, to, g, [], world);
      if (!pts) return null;
      const end = down ? pts[pts.length - 1]! : pts[0]!;
      const prefer: Pt = pc ? [end[0], K.y - 20] : longest(pts);
      return { pts, px: prefer[0], py: prefer[1], ar };
    };
    // The prototype's line if it is clear, else one around the cards.
    const tries = [() => classic(pos, obstacles, p, chat, st), ...(pc ? [() => routed(true)] : []), () => routed(false)];
    let pick: {
      r: { pts: Pt[]; ar: string };
      l: { c: Pt; w: number; ok: boolean };
    } | null = null;
    for (const t of tries) {
      const r = t();
      // not through another card, nor back through its own two
      if (!r || hitsAny(g, r.pts, own, M - 2) || crosses(r.pts, [grow(solid(a), -1), grow(solid(b), -1)])) continue;
      const l = label(r.pts, lw, free, [r.px, r.py], at);
      if (!pick || (l.ok && !pick.l.ok)) pick = { r, l };
      if (l.ok) break;
    }
    // No room for the label on those: find room for it first, and draw the line through it.
    if (!pick?.l.ok) {
      const mid: Pt = [(cx(a) + cx(b)) / 2, (a.y + a.h / 2 + b.y + b.h / 2) / 2];
      search: for (const w of [...new Set([lw, Math.min(lw, 110), Math.min(lw, 72)])])
        for (const c of spots(mid, w, free, world)) {
          const box: Rect = {
            x: c[0] - w / 2,
            y: c[1] - LABEL_H / 2,
            w,
            h: LABEL_H,
          };
          const l: Port = { p: [box.x, c[1]], d: [-1, 0] };
          const r: Port = { p: [box.x + w, c[1]], d: [1, 0] };
          // Through the label from left to right or from right to left, whichever is shorter.
          let best: { pts: Pt[]; len: number; ltr: boolean } | null = null;
          for (const ltr of [true, false]) {
            const h1 = orth(ports4(a), [ltr ? l : r], g, [box], world);
            const h2 = h1 && orth([ltr ? r : l], ports4(b), g, [box], world);
            if (!h1 || !h2) continue;
            const pts = simplify([...h1, ...h2]);
            const len = pts.slice(1).reduce((t, q, i) => t + Math.abs(q[0] - pts[i]![0]) + Math.abs(q[1] - pts[i]![1]), 0);
            if (!best || len < best.len) best = { pts, len, ltr };
          }
          if (!best) continue;
          pick = {
            r: { pts: best.pts, ar: pc ? ar : best.ltr ? '→' : '←' },
            l: { c, w, ok: true },
          };
          break search;
        }
    }
    if (!pick) {
      const q: Pt[] = [
        [cx(a), a.y + a.h / 2],
        [cx(b), b.y + b.h / 2],
      ];
      pick = {
        r: { pts: q, ar },
        l: label(q, lw, free, [(q[0]![0] + q[1]![0]) / 2, (q[0]![1] + q[1]![1]) / 2], 0.5),
      };
    }
    const { r, l } = pick;
    labels.add({ x: l.c[0] - l.w / 2, y: l.c[1] - LABEL_H / 2, w: l.w, h: LABEL_H }, p.k);
    rs.push({ p, pts: r.pts, px: l.c[0], py: l.c[1], lw: l.w, ar: r.ar });
  }

  const xs: number[] = [];
  const ys: number[] = [];
  for (const r of [...Object.values(pos).map(solid), ...regs]) {
    xs.push(r.x, r.x + r.w);
    ys.push(r.y, r.y + r.h);
  }
  for (const l of [...rs.map((r) => r.pts), ...board.boss])
    for (const q of l) {
      xs.push(q[0]);
      ys.push(q[1]);
    }
  for (const r of rs) {
    xs.push(r.px - r.lw / 2, r.px + r.lw / 2);
    ys.push(r.py - LABEL_H, r.py + LABEL_H);
  }
  if (!xs.length) {
    xs.push(0, 400);
    ys.push(0, 200);
  }
  const lo = (l: number[]) => l.reduce((m, v) => (v < m ? v : m), Infinity);
  const hi = (l: number[]) => l.reduce((m, v) => (v > m ? v : m), -Infinity);
  const x0 = lo(xs);
  const y0 = lo(ys);
  return {
    pos,
    regs,
    rs,
    boss: board.boss,
    x0,
    y0,
    w: hi(xs) - x0,
    h: hi(ys) - y0,
    n: board.n + (ports.length ? 1 : 0),
  };
}

const gridOf = ({ leaf, single, stack }: Shape) => `${leaf}/${single}/${stack}`;
const keysOf = (rows: Item[][]) => rows.map((r) => r.map((i) => i.key));

function placeShape(input: MapInput, prep: Prep, shape: Shape): Board {
  const { items: list, out } = items(prep, shape);
  const rows = wrapped(input, list, shape.wrap);
  place(input, out, rows);
  return boardOf(input, out, keptOf(input, out, keysOf(rows), gridOf(shape)));
}

export interface Area {
  width: number;
  height: number;
}

const fitOf = (l: { w: number; h: number }, box: Area) => Math.min((box.width - 48) / l.w, (box.height - 76) / l.h);

// How large a packing shows in the area, with room for labels on lines that leave the boxes.
const fitsAt = (input: MapInput, rows: Item[][], box: Area) => {
  const e = pack(input, rows);
  return e.w ? fitOf({ w: e.w + 40, h: e.h + 24 }, box) : 1;
};

// A map the user knows is laid out anew only when that shows it clearly larger.
const WORTH_IT = 0.7;

// The places of every card. `box` is the room the window has for the map, whatever else is open in it. With `kept` the
// cards stay where they were, as far as they can; otherwise it tries the packings and takes the one that shows the map
// largest, and among those that all fit at full size the most compact one.
export function placeMap(input: MapInput, box: Area, kept?: Kept): Board {
  // Chosen as if no chat had agents, so that these never send a card to another row or column.
  const bare = { ...input, chats: input.chats.map((c) => (c.foot ? { ...c, foot: 0 } : c)) };
  const { shape, kept: next } = arrange(bare, box, kept);
  const { items: list, out } = items(prepare(input), shape);
  const byKey = new Map(list.map((i) => [i.key, i]));
  place(input, out, next.rows.map((r) => r.flatMap((k) => byKey.get(k) ?? [])).filter((r) => r.length));
  return boardOf(input, out, next);
}

type Arranged = { shape: Shape; kept: Kept };

function arrange(input: MapInput, box: Area, kept?: Kept): Arranged {
  const prep = prepare(input);
  const all = shapesOf(prep);
  let best: { shape: Shape; out: Placed; rows: Item[][] } | null = null;
  let score: [number, number] = [-1, -1];
  for (const x of all) {
    const rows = wrapped(input, x.list, x.shape.wrap);
    const f = fitsAt(input, rows, box);
    const sc: [number, number] = [Math.min(1, f), f];
    if (sc[0] > score[0] + 0.001 || (Math.abs(sc[0] - score[0]) <= 0.001 && sc[1] > score[1] + 0.001)) {
      best = { ...x, rows };
      score = sc;
    }
  }
  // Folding/unfolding known tasks keeps every item in its exact row, order and grid instead of reshuffling.
  const known = kept ? new Set(kept.rows.flat()) : null;
  const foldOnly = !!kept && foldedKey(input.folded) !== foldedKey(kept.folded) && !!all[0]?.list.every((i) => known!.has(i.key));
  const same = kept && stay(input, all, kept, box, foldOnly ? 0 : score[0] * WORTH_IT, foldOnly);
  if (same) return same;
  if (!best) {
    const shape = { wrap: Infinity, leaf: Infinity, single: 1, stack: false };
    return { shape, kept: placeShape(input, prep, shape).kept };
  }
  place(input, best.out, best.rows);
  return { shape: best.shape, kept: keptOf(input, best.out, keysOf(best.rows), gridOf(best.shape)) };
}

// The layout that moves the fewest cards from where they were, and those the least: each box in the row it was in, new
// ones where they push the fewest away. Undefined when no such layout shows at `min` or larger.
function stay(input: MapInput, all: { shape: Shape; list: Item[]; out: Placed }[], kept: Kept, box: Area, min: number, foldOnly = false): Arranged | undefined {
  type Try = { shape: Shape; grid: string; out: Placed; items: Map<string, Item>; rows: string[][] };
  const boxesOf = (t: Try) => t.rows.map((r) => r.flatMap((k) => t.items.get(k) ?? [])).filter((r) => r.length);
  // The cards that move, whether the grids change, how far the cards move in all, and how large the map shows; null
  // when too small.
  const costOf = (t: Try): number[] | null => {
    const f = fitsAt(input, boxesOf(t), box);
    if (Math.min(1, f) < min) return null;
    place(input, t.out, boxesOf(t));
    let moved = 0;
    let far = 0;
    for (const [k, b] of Object.entries(t.out.pos)) {
      const was = kept.at[k];
      const d = was ? Math.hypot(b.x - was[0], b.y - was[1]) : 0;
      if (d > 0.5) moved++;
      far += d;
    }
    const gridDiff = t.grid === kept.grid ? 0 : 1;
    return foldOnly ? [gridDiff, moved, far, -f] : [moved, gridDiff, far, -f];
  };
  const bestOf = (tries: Try[]): Try | undefined => {
    let best: { t: Try; cost: number[] } | undefined;
    for (const t of tries) {
      const cost = costOf(t);
      if (!cost) continue;
      const i = best ? cost.findIndex((v, n) => Math.abs(v - best!.cost[n]!) > 0.001) : 0;
      if (!best || (i >= 0 && cost[i]! < best.cost[i]!)) best = { t, cost };
    }
    return best?.t;
  };
  const known = new Set(kept.rows.flat());
  // The sizes of the grids first, with the new boxes at the end; then the best place for each new box.
  let best = bestOf(
    [...new Map(all.map((x) => [x.list, x])).values()].flatMap(({ shape, list, out }) => {
      const grid = gridOf(shape);
      const items = new Map(list.map((i) => [i.key, i]));
      const fresh = list.filter((i) => !known.has(i.key)).map((i) => i.key);
      return [
        { shape, grid, out, items, rows: [...kept.rows, ...fresh.map((k) => [k])] },
        { shape, grid, out, items, rows: [...kept.rows.slice(0, -1), [...(kept.rows.at(-1) ?? []), ...fresh]] },
      ];
    }),
  );
  if (!best) return;
  for (const k of [...best.items.keys()].filter((k) => !known.has(k)).slice(0, 4)) {
    const now: Try = best;
    const rest = now.rows.map((r) => r.filter((x) => x !== k)).filter((r) => r.length);
    const at: string[][][] = [
      ...rest.map((_, i) => rest.map((r, j) => (j === i ? [...r, k] : r))), // at the end of a row
      ...[...rest, null].map((_, i) => [...rest.slice(0, i), [k], ...rest.slice(i)]), // or in one of its own
    ];
    best = bestOf([now, ...at.map((rows) => ({ ...now, rows }))]) ?? now;
  }
  place(input, best.out, boxesOf(best)); // the boxes were last placed for another try
  return { shape: best.shape, kept: keptOf(input, best.out, best.rows, best.grid, kept) };
}

export function build<M extends MapMsg>(input: MapInput, ps: MapPair<M>[], shape: Shape): Layout<M> {
  return routeMap(input, placeShape(input, prepare(input), shape), ps);
}

export function chooseLayout<M extends MapMsg>(input: MapInput, ps: MapPair<M>[], box: Area): Layout<M> {
  return routeMap(input, placeMap(input, box), ps);
}

// An SVG path through the points with rounded corners.
export function round(input: Pt[], r = 8): string {
  const pts = input.filter((p, i) => !i || Math.hypot(p[0] - input[i - 1]![0], p[1] - input[i - 1]![1]) > 0.5);
  let d = `M${pts[0]}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    const c = pts[i + 1]!;
    const u = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const v = Math.hypot(c[0] - b[0], c[1] - b[1]);
    const q = Math.min(r, u / 2, v / 2);
    d += `L${b[0] + ((a[0] - b[0]) * q) / u} ${b[1] + ((a[1] - b[1]) * q) / u}Q${b} ${b[0] + ((c[0] - b[0]) * q) / v} ${b[1] + ((c[1] - b[1]) * q) / v}`;
  }
  return d + `L${pts[pts.length - 1]}`;
}

export interface View {
  scale: number;
  tx: number;
  ty: number;
}

// Scale and offset that fit the map in the area. `whole` (the Fit button): everything, however small; otherwise cards
// stay readable (74 % at least) and the map starts at its top left corner.
export function fitTransform(L: Layout, box: Area, whole = false): View {
  const scale = Math.max(whole ? 0.2 : 0.74, Math.min(1, (box.width - 48) / L.w, (box.height - 76) / L.h));
  const w = L.w * scale;
  const h = L.h * scale;
  const tx = w > box.width - 32 ? 16 : (box.width - w) / 2;
  const ty = h > box.height - 60 ? 16 : Math.max(16, (box.height - 36 - h) / 2);
  return { scale, tx: tx - L.x0 * scale, ty: ty - L.y0 * scale };
}

const onScreen = (b: Rect, v: View): Rect => ({ x: b.x * v.scale + v.tx, y: b.y * v.scale + v.ty, w: b.w * v.scale, h: b.h * v.scale });

// Pans only as far as needed to show a box in the area, and not at all when it is in sight already.
export function reveal(v: View, b: Rect, box: Area): View {
  const r = onScreen(b, v);
  const by = (at: number, size: number, room: number, end: number) =>
    at >= 0 && at + size <= room ? 0 : at < 16 || size > room - 16 - end ? 16 - at : room - end - size - at;
  return { ...v, tx: v.tx + by(r.x, r.w, box.width, 16), ty: v.ty + by(r.y, r.h, box.height, 48) }; // 48: clear of the zoom buttons
}

// Whether the view can stay as it is after the map changed: all of it is in sight, or zooming out would not show more
// and some of it is.
export function stillGood(L: Layout, box: Area, v: View, whole = false): boolean {
  const all = onScreen({ x: L.x0, y: L.y0, w: L.w, h: L.h }, v);
  if (all.x >= 0 && all.y >= 0 && all.x + all.w <= box.width && all.y + all.h <= box.height) return true;
  return fitTransform(L, box, whole).scale > v.scale - 0.001 && Object.values(L.pos).some((b) => hits(onScreen(b, v), { x: 0, y: 0, w: box.width, h: box.height }));
}
