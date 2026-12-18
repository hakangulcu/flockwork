// The map's layout and line routing, ported from the approved prototype (design/prototype.html).
// Pure: takes plain data, returns boxes and polylines.
//
// Chats sit by who opened whom: a chat's children under it, siblings side by side, every shared chat
// that heads its own chats as a tree of its own. A chat with many helpers shows them in a grid.
// Lines keep the prototype's shapes where those are clear of other cards; a line that would cross a
// card it does not connect is routed around the cards instead, and each label sits on its own line
// where it covers no card, header or other label.

export type Pt = [number, number];

export interface MapChat {
  id: string;
  project: string;
  task: string | null; // an open task, or null for a shared chat
  parent: string | null;
  tall: boolean; // the card shows a permission box
  subs: number; // chips under the card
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
  reg?: Box;
  foot?: number; // room the chips under a card take
}

export interface Region extends Box {
  t: string; // task id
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

// How a project is packed: the widest row of boxes, and the columns of a grid of helpers and of lone chats.
export interface Shape {
  wrap: number;
  leaf: number;
  single: number;
}

export const W = 252;
export const PROJ_W = 330;
export const PORT_H = 44;
export const SUGGEST_H = 112;
export const SUGGEST_W = 300;
export const LABEL_H = 21;
export const LABEL_W = 224; // the widest label (CSS max-width)
const GX = 40; // between sibling trees
const GY = 88; // from a chat down to its chats
const LGX = 40; // between columns of a grid
const LGY = 60; // between rows of a grid of helpers
const SGX = 96; // between lone chats: room for a label on a line between two of them
const SGY = 48; // between rows of lone chats
const PAD = 20;
const HEAD = 52; // a task region's header and the room under it
const RHEAD = 34; // the drawn header: task name and branch
const FOOT = 26; // chips under a card
const M = 6; // lines keep this far from cards they do not connect

export const nodeH = (c: MapChat) => 106 + (c.tall ? 28 : 0);
export const key = (a: string, b: string) => (a < b ? a + '|' + b : b + '|' + a);

export function projH(input: MapInput, projectId: string): number {
  const tasks = input.tasks.filter((t) => t.project === projectId).length;
  const lone = input.chats.some((c) => c.project === projectId && !c.task) ? 1 : 0;
  return 126 + 22 * Math.max(1, tasks + lone);
}

// Which two boxes a message connects in this view, or null when it is not drawn.
export function ends(input: MapInput, m: MapMsg, chat: (id: string) => MapChat | undefined): [string, string] | null {
  const a = chat(m.a);
  const b = chat(m.b);
  if (!a || !b) return null;
  if (input.view === 'all') return a.project === b.project ? null : ['proj:' + a.project, 'proj:' + b.project];
  if (a.project !== input.view && b.project !== input.view) return null;
  return [a.project === input.view ? a.id : 'port:' + a.project, b.project === input.view ? b.id : 'port:' + b.project];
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
  mid?: boolean;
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

// One group of chats (a task, or the shared chats) as trees: children under their chat, side by side;
// more than `leaf` children that head no chats of their own go in a grid of `leaf` columns.
function forest(group: MapChat[], leaf: number) {
  const ids = new Set(group.map((c) => c.id));
  const kidsOf = new Map<string, MapChat[]>();
  for (const c of group) if (c.parent && ids.has(c.parent) && c.parent !== c.id) kidsOf.set(c.parent, [...(kidsOf.get(c.parent) ?? []), c]);
  const kids = (id: string) => kidsOf.get(id) ?? [];
  // Chats whose master is not in the group, and any left in a loop of masters, head a tree.
  const reach = new Set<string>();
  const walk = (c: MapChat) => {
    if (reach.has(c.id)) return;
    reach.add(c.id);
    kids(c.id).forEach(walk);
  };
  const roots = group.filter((c) => !c.parent || !ids.has(c.parent));
  roots.forEach(walk);
  for (const c of group) if (!reach.has(c.id)) (roots.push(c), walk(c));
  const foot = (c: MapChat) => (c.subs ? FOOT : 0);
  const grid = (c: MapChat) => {
    const k = kids(c.id);
    return k.length > leaf && k.every((x) => !kids(x.id).length) ? leaf : 0;
  };
  const rowH = (row: MapChat[]) => Math.max(...row.map((x) => nodeH(x) + foot(x)));
  const memo = new Map<string, { w: number; h: number }>();
  const size = (c: MapChat, seen = new Set<string>()): { w: number; h: number } => {
    const hit = memo.get(c.id);
    if (hit) return hit;
    seen.add(c.id);
    const k = kids(c.id).filter((x) => !seen.has(x.id));
    let s: { w: number; h: number };
    if (!k.length) s = { w: W, h: nodeH(c) + foot(c) };
    else if (grid(c)) {
      const g = grid(c);
      const rows = chunk(k, g);
      s = { w: Math.max(W, g * W + (g - 1) * LGX), h: nodeH(c) + GY + rows.reduce((t, r) => t + rowH(r), 0) + LGY * (rows.length - 1) };
    } else {
      const ks = k.map((x) => size(x, seen));
      s = { w: Math.max(W, ks.reduce((t, x) => t + x.w, 0) + GX * (k.length - 1)), h: nodeH(c) + GY + Math.max(...ks.map((x) => x.h)) };
    }
    memo.set(c.id, s);
    return s;
  };
  const done = new Set<string>(); // each chat is placed once, also in a loop of masters
  const place = (c: MapChat, x: number, y: number, put: (c: MapChat, x: number, y: number, top: boolean) => void, top = true) => {
    if (done.has(c.id)) return;
    done.add(c.id);
    const s = size(c);
    put(c, x + (s.w - W) / 2, y, top);
    const k = kids(c.id).filter((x1) => !done.has(x1.id));
    const ky = y + nodeH(c) + GY;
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
        ry += rowH(row) + LGY;
      }
      return;
    }
    const kw = k.reduce((t, x1) => t + size(x1).w, 0) + GX * (k.length - 1);
    let kx = x + (s.w - kw) / 2;
    for (const x1 of k) {
      place(x1, kx, ky, put, false);
      kx += size(x1).w + GX;
    }
  };
  return { roots, kids, size, place };
}

function items(input: MapInput, ps: MapPair[], leaf: number, single: number): { items: Item[]; out: Placed } {
  const out: Placed = { pos: {}, regs: [], n: 0 };
  const pos = out.pos;
  const list: Item[] = [];
  const byId = new Map(input.chats.map((c) => [c.id, c]));
  const node = (c: MapChat, x: number, y: number, root: boolean, reg?: Box): Box =>
    (pos[c.id] = { x, y, w: W, h: nodeH(c), root, reg, foot: c.subs ? FOOT : 0 });

  if (input.view === 'all') {
    for (const p of input.projects) {
      const h = projH(input, p.id);
      list.push({
        w: PROJ_W,
        h,
        put: (x, y) => {
          const o: Box = (pos['proj:' + p.id] = { x, y, w: PROJ_W, h, root: true, proj: true });
          o.reg = o;
        },
      });
    }
    out.n = list.length;
    return { items: list, out };
  }

  const cs = input.chats.filter((c) => c.project === input.view);
  for (const t of input.tasks.filter((t) => t.project === input.view)) {
    const mine = cs.filter((c) => c.task === t.id);
    if (!mine.length) continue;
    const f = forest(mine, leaf);
    // Lanes under the trees for messages between chats with the same master.
    const n = ps.filter((p) => {
      const a = byId.get(p.from);
      const b = byId.get(p.to);
      return a && b && a.task === t.id && a.parent && a.parent === b.parent;
    }).length;
    const tw = f.roots.reduce((s, c) => s + f.size(c).w, 0) + GX * (f.roots.length - 1);
    const w = Math.max(380, tw + PAD * 2);
    const h = HEAD + Math.max(...f.roots.map((c) => f.size(c).h)) + (n ? 46 + 32 * n : PAD);
    list.push({
      w,
      h,
      put: (x, y) => {
        const r: Region = { t: t.id, x, y, w, h };
        out.regs.push(r);
        let rx = x + (w - tw) / 2;
        for (const c of f.roots) {
          f.place(c, rx, y + HEAD, (k, kx, ky, top) => node(k, kx, ky, top, r));
          rx += f.size(c).w + GX;
        }
      },
    });
  }

  // Shared chats: a chat with chats under it is a tree of its own; the others sit together in a grid.
  const shared = cs.filter((c) => !c.task);
  const f = forest(shared, leaf);
  const lone = f.roots.filter((c) => !f.kids(c.id).length);
  for (const c of f.roots.filter((c) => f.kids(c.id).length)) {
    const s = f.size(c);
    list.push({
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
    const rows = chunk(lone, Math.max(1, single));
    const rh = (row: MapChat[]) => Math.max(...row.map((c) => nodeH(c) + (c.subs ? FOOT : 0)));
    const cols = Math.min(lone.length, Math.max(1, single));
    list.push({
      w: cols * W + (cols - 1) * SGX,
      h: rows.reduce((s, r) => s + rh(r), 0) + SGY * (rows.length - 1),
      mid: true,
      put: (x, y) => {
        for (const row of rows) {
          row.forEach((c, j) => {
            const o = node(c, x + j * (W + SGX), y, true);
            o.reg = o;
          });
          y += rh(row) + SGY;
        }
      },
    });
  }
  const ports = [...new Set(ps.flatMap((p) => [p.from, p.to]).filter((e) => e.startsWith('port:')))];
  if (ports.length)
    list.push({
      w: W,
      h: ports.length * PORT_H + 44 * (ports.length - 1),
      mid: true,
      put: (x, y) => {
        for (const k of ports) {
          const o: Box = (pos[k] = { x, y, w: W, h: PORT_H, root: true, port: true });
          o.reg = o;
          y += PORT_H + 44;
        }
      },
    });
  // A suggested task waits for one click to start.
  for (const s of input.suggested.filter((s) => s.project === input.view)) {
    list.push({
      w: SUGGEST_W,
      h: SUGGEST_H,
      mid: true,
      put: (x, y) => {
        const o: Box = (pos['sug:' + s.id] = { x, y, w: SUGGEST_W, h: SUGGEST_H, root: true, suggest: true });
        o.reg = o;
      },
    });
  }
  out.n = list.length;
  return { items: list, out };
}

const gaps = (input: MapInput) => (input.view === 'all' ? { gx: 250, gy: 70 } : { gx: 72, gy: 40 });

// Rows of boxes, each row as wide as `wrap` at most.
function pack(input: MapInput, list: Item[], wrap: number): void {
  const { gx, gy } = gaps(input);
  let y = 0;
  let i = 0;
  while (i < list.length) {
    const row = [list[i++]!];
    let w = row[0]!.w;
    while (i < list.length && w + gx + list[i]!.w <= wrap + 0.5) {
      w += gx + list[i]!.w;
      row.push(list[i++]!);
    }
    const rh = Math.max(...row.map((r) => r.h));
    let x = 0;
    for (const r of row) {
      r.put(x, r.mid && row.length > 1 ? y + (rh - r.h) / 2 : y);
      x += r.w + gx;
    }
    y += rh + gy;
  }
}

function place(input: MapInput, ps: MapPair[], shape: Shape): Placed {
  const { items: list, out } = items(input, ps, shape.leaf, shape.single);
  pack(input, list, shape.wrap);
  return out;
}

// Every packing worth trying: grid widths for helpers and lone chats, and row widths.
export function shapes(input: MapInput, ps: MapPair[]): Shape[] {
  const out: Shape[] = [];
  const cs = input.view === 'all' ? [] : input.chats.filter((c) => c.project === input.view);
  const many = Math.max(0, ...cs.map((c) => cs.filter((k) => k.parent === c.id).length));
  const lone = cs.filter((c) => !c.task && !cs.some((k) => k.parent === c.id) && !(c.parent && cs.some((p) => p.id === c.parent && !p.task))).length;
  const leafs = many > 3 ? [3, 4, 5, 6, Infinity] : [Infinity];
  const singles = lone > 1 ? [1, 2, 3, 4, 6].filter((s) => s <= lone) : [1];
  const { gx } = gaps(input);
  for (const leaf of leafs)
    for (const single of singles) {
      const { items: list } = items(input, ps, leaf, single);
      const ws = new Set<number>();
      let w = -gx;
      for (const it of list.slice(0, 8)) {
        w += gx + it.w;
        ws.add(w);
      }
      if (!list.length) ws.add(0);
      for (const wrap of ws) out.push({ wrap, leaf, single });
    }
  return out;
}

/* ---------- lines ---------- */

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const cx = (n: Box) => n.x + n.w / 2;
const bot = (n: Box) => n.y + n.h;
const grow = (r: Rect, m: number): Rect => ({ x: r.x - m, y: r.y - m, w: r.w + 2 * m, h: r.h + 2 * m });
// A card and the chips under it.
const solid = (b: Box): Rect => ({ x: b.x, y: b.y, w: b.w, h: b.h + (b.foot ?? 0) });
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

interface Port {
  p: Pt;
  d: Pt; // outwards
}

const ports4 = (b: Box): Port[] => [
  { p: [cx(b), bot(b) + (b.foot ?? 0)], d: [0, 1] },
  { p: [cx(b), b.y], d: [0, -1] },
  { p: [b.x + b.w, b.y + b.h / 2], d: [1, 0] },
  { p: [b.x, b.y + b.h / 2], d: [-1, 0] },
];

const DX = [1, 0, -1, 0];
const DY = [0, 1, 0, -1];
const dirOf = (d: Pt) => (d[0] > 0 ? 0 : d[1] > 0 ? 1 : d[0] < 0 ? 2 : 3);

// The shortest line with few bends from one of `from` to one of `to` that keeps clear of `obs`,
// running in the middle of the gaps between boxes. Null when there is none.
// `wide`: keep this much further from other cards than from its own two, to leave room for a label.
function orth(from: Port[], to: Port[], obs: Rect[], own: Rect[], wide = 0): Pt[] | null {
  const STUB = M + 10;
  const BEND = 40;
  const stub = (p: Port): Pt => [p.p[0] + p.d[0] * STUB, p.p[1] + p.d[1] * STUB];
  const all = [...from, ...to];
  const inner = [...obs.map((r) => grow(r, M + wide)), ...own.map((r) => grow(r, M))];
  const ex = [...obs, ...own].flatMap((r) => [r.x, r.x + r.w]);
  const ey = [...obs, ...own].flatMap((r) => [r.y, r.y + r.h]);
  const lo = (l: number[]) => Math.min(...l);
  const hi = (l: number[]) => Math.max(...l);
  const px = all.map((p) => stub(p)[0]);
  const py = all.map((p) => stub(p)[1]);
  const out = 80 + 2 * wide;
  ex.push(lo([...ex, ...px]) - out, hi([...ex, ...px]) + out);
  ey.push(lo([...ey, ...py]) - out, hi([...ey, ...py]) + out);
  const lanes = (e: number[], extra: number[]) => {
    const s = [...new Set(e)].sort((a, b) => a - b);
    const mids = s.slice(1).map((v, i) => (v + s[i]!) / 2);
    return [...new Set([...mids, ...extra].map((v) => Math.round(v * 2) / 2))].sort((a, b) => a - b);
  };
  const xs = lanes(ex, px);
  const ys = lanes(ey, py);
  const nx = xs.length;
  const ny = ys.length;
  const at = (i: number, j: number): Pt => [xs[i]!, ys[j]!];
  const free = (p: Pt) => !inner.some((r) => p[0] > r.x && p[0] < r.x + r.w && p[1] > r.y && p[1] < r.y + r.h);
  // Per cell: 1 free, 2 blocked; per cell and direction (right, down): 1 open, 2 blocked. 0 = not known yet.
  const cellMemo = new Int8Array(nx * ny);
  const stepMemo = new Int8Array(nx * ny * 2);
  const freeCell = (i: number, j: number) => {
    const k = i * ny + j;
    if (!cellMemo[k]) cellMemo[k] = free(at(i, j)) ? 1 : 2;
    return cellMemo[k] === 1;
  };
  const openStep = (i: number, j: number, ni: number, nj: number) => {
    const a = Math.min(i, ni);
    const b = Math.min(j, nj);
    const k = ((a * ny + b) << 1) | (ni !== i ? 0 : 1);
    if (!stepMemo[k]) stepMemo[k] = inner.some((r) => cuts(at(i, j), at(ni, nj), r)) ? 2 : 1;
    return stepMemo[k] === 1;
  };
  const idx = (v: number, l: number[]) => l.indexOf(Math.round(v * 2) / 2);
  const N = nx * ny * 4;
  const cost = new Float64Array(N).fill(Infinity);
  const prev = new Int32Array(N).fill(-1);
  const heap: [number, number][] = [];
  const push = (c: number, s: number) => {
    heap.push([c, s]);
    let i = heap.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heap[p]![0] <= heap[i]![0]) break;
      [heap[p], heap[i]] = [heap[i]!, heap[p]!];
      i = p;
    }
  };
  const pop = (): [number, number] => {
    const top = heap[0]!;
    const last = heap.pop()!;
    if (heap.length) {
      heap[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < heap.length && heap[l]![0] < heap[m]![0]) m = l;
        if (r < heap.length && heap[r]![0] < heap[m]![0]) m = r;
        if (m === i) break;
        [heap[m], heap[i]] = [heap[i]!, heap[m]!];
        i = m;
      }
    }
    return top;
  };
  const sid = (i: number, j: number, d: number) => ((i * ny + j) << 2) | d;
  for (const f of from) {
    const s = stub(f);
    const i = idx(s[0], xs);
    const j = idx(s[1], ys);
    if (i < 0 || j < 0 || !free(s)) continue;
    const id = sid(i, j, dirOf(f.d));
    if (STUB < cost[id]!) {
      cost[id] = STUB;
      push(STUB, id);
    }
  }
  const goal = new Map<number, Port>();
  for (const t of to) {
    const s = stub(t);
    const i = idx(s[0], xs);
    const j = idx(s[1], ys);
    if (i >= 0 && j >= 0 && free(s)) goal.set(i * ny + j, t);
  }
  let best = Infinity;
  let end = -1;
  let endPort: Port | null = null;
  while (heap.length) {
    const [c, s] = pop();
    if (c > cost[s]! || c >= best) continue;
    const d = s & 3;
    const cell = s >> 2;
    const i = Math.floor(cell / ny);
    const j = cell % ny;
    const g = goal.get(cell);
    if (g) {
      const total = c + STUB + (d === dirOf([-g.d[0], -g.d[1]]) ? 0 : BEND);
      if (total < best) {
        best = total;
        end = s;
        endPort = g;
      }
    }
    for (let nd = 0; nd < 4; nd++) {
      if (nd === (d + 2) % 4) continue;
      const ni = i + DX[nd]!;
      const nj = j + DY[nd]!;
      if (ni < 0 || nj < 0 || ni >= nx || nj >= ny) continue;
      if (!freeCell(ni, nj) || !openStep(i, j, ni, nj)) continue;
      const p = at(i, j);
      const q = at(ni, nj);
      const nc = c + Math.abs(q[0] - p[0]) + Math.abs(q[1] - p[1]) + (nd === d ? 0 : BEND);
      const id = sid(ni, nj, nd);
      if (nc < cost[id]!) {
        cost[id] = nc;
        prev[id] = s;
        push(nc, id);
      }
    }
  }
  if (end < 0 || !endPort) return null;
  const path: Pt[] = [];
  for (let s = end; s >= 0; s = prev[s]!) {
    const cell = s >> 2;
    path.push(at(Math.floor(cell / ny), cell % ny));
  }
  path.reverse();
  const start = from.find((f) => {
    const s = stub(f);
    return Math.abs(s[0] - path[0]![0]) < 0.6 && Math.abs(s[1] - path[0]![1]) < 0.6;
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
    if (a && b && ((Math.abs(b[0] - a[0]) < 0.5 && Math.abs(a[0] - p[0]) < 0.5) || (Math.abs(b[1] - a[1]) < 0.5 && Math.abs(a[1] - p[1]) < 0.5))) out.pop();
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
  const out: { c: Pt; d: number }[] = [];
  let run = 0;
  seg.forEach((len, i) => {
    const a = pts[i]!;
    const b = pts[i + 1]!;
    for (let t = 0; t <= len; t += 6) {
      const f = len ? t / len : 0;
      out.push({ c: [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f], d: Math.abs(run + t - total * at) });
    }
    run += len;
  });
  return out.sort((x, y) => x.d - y.d).map((x) => x.c);
}

// The label's centre and width: on its own line, covering no card, header or other label. The preferred
// point first, then the free point nearest `at` along the line; a narrower label (its text is cut short)
// when the full one fits nowhere.
function label(pts: Pt[], lw: number, avoid: Rect[], prefer: Pt, at: number): { c: Pt; w: number; ok: boolean } {
  const ok = (c: Pt, w: number) => {
    const r: Rect = { x: c[0] - w / 2 - 3, y: c[1] - LABEL_H / 2 - 3, w: w + 6, h: LABEL_H + 6 };
    return !avoid.some((x) => hits(r, x));
  };
  const cands = [...(onLine(pts, prefer) ? [prefer] : []), ...along(pts, at)];
  for (const w of [...new Set([lw, Math.min(lw, 150), Math.min(lw, 110), Math.min(lw, 98), Math.min(lw, 72)])]) {
    const c = cands.find((x) => ok(x, w));
    if (c) return { c, w, ok: true };
  }
  return { c: cands[0] ?? prefer, w: Math.min(lw, 72), ok: false };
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
    return { pts: down ? pts : pts.reverse(), px: cx(K) + (s ? s * 10 : side), py: K.y - 20, ar: down ? '↓' : '↑' };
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
    return { pts, px: x, py: (pts[0]![1] + pts[1]![1]) / 2, ar: dn ? '↓' : '↑' };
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
    pts = [(lo + hi) / 2 + off - 10, hi - 40 - off, lo + 26 + off].map(via).find((q) => !crosses(q, near.map((r) => grow(r, 8))));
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

function finish<M extends MapMsg>(input: MapInput, ps: MapPair<M>[], placed: Placed): Layout<M> {
  const { pos, regs } = placed;
  const byId = new Map(input.chats.map((c) => [c.id, c]));
  const chat = (id: string) => byId.get(id);
  const boxes = Object.entries(pos);
  const heads: Rect[] = regs.map((r) => ({ x: r.x, y: r.y, w: r.w, h: RHEAD }));
  // What a line must not cross: every card it does not connect, and the task headers.
  const blocks = (...own: Box[]) => [...boxes.filter(([, b]) => !own.includes(b)).map(([, b]) => grow(solid(b), M - 2)), ...heads];
  const everything = (...own: Box[]) => [...boxes.map(([, b]) => (own.includes(b) ? b : solid(b))), ...heads];

  const boss: Pt[][] = [];
  for (const c of input.chats) {
    const n = pos[c.id];
    const b = c.parent ? pos[c.parent] : undefined;
    if (!n || !b || b.proj || b.port) continue;
    const x = cx(b);
    const y = bot(b);
    const X = cx(n);
    const pref: Pt[] =
      Math.abs(X - x) < 2
        ? [
            [x, y],
            [X, n.y],
          ]
        : [
            [x, y],
            [x, y + 38],
            [X, y + 38],
            [X, n.y],
          ];
    const others = everything(n, b).filter((r) => r !== n && r !== b);
    boss.push(crosses(pref, blocks(n, b)) ? (orth([{ p: [x, y], d: [0, 1] }], [{ p: [X, n.y], d: [0, -1] }], others, [n, b]) ?? pref) : pref);
  }

  const rs: Route<M>[] = [];
  const placedLabels: Rect[] = [];
  const st = { trunk: {} as Record<string, number>, lev: {} as Record<string, number>, g: 0 };
  const obstacles = [...regs, ...Object.values(pos).filter((b) => b.suggest)];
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
    const down = pc && chat(p.to)?.parent === p.from;
    const up = pc && !down;
    const K = down ? b : a; // the managed chat, for a line between a chat and its master
    const at = pc ? (down ? 0.85 : 0.15) : 0.5;
    const own = [solid(a), solid(b)];
    const others = everything(a, b).filter((r) => r !== a && r !== b);
    const routed = (wide: number) => {
      const from: Port[] = down ? [{ p: [cx(a) + 10, bot(a) + (a.foot ?? 0)], d: [0, 1] }] : up ? [{ p: [cx(a) + 10, a.y], d: [0, -1] }] : ports4(a);
      const to: Port[] = down ? [{ p: [cx(b) + 10, b.y], d: [0, -1] }] : up ? [{ p: [cx(b) + 10, bot(b) + (b.foot ?? 0)], d: [0, 1] }] : ports4(b);
      const pts = orth(from, to, others, own, wide);
      if (!pts) return null;
      const end = down ? pts[pts.length - 1]! : pts[0]!;
      const prefer: Pt = pc ? [end[0], K.y - 20] : longest(pts);
      return { pts, px: prefer[0], py: prefer[1], ar: pc ? (down ? '↓' : '↑') : cx(b) > cx(a) ? '→' : '←' };
    };
    // The prototype's line if it is clear, else one around the cards, else one with room for its label.
    const tries = [() => classic(pos, obstacles, p, chat, st), () => routed(0), () => routed(LABEL_H + 16)];
    let pick: { r: { pts: Pt[]; px: number; py: number; ar: string }; l: { c: Pt; w: number; ok: boolean } } | null = null;
    for (const t of tries) {
      const r = t();
      if (!r || crosses(r.pts, blocks(a, b))) continue;
      const l = label(r.pts, lw, [...everything(), ...placedLabels], [r.px, r.py], at);
      if (!pick || (l.ok && !pick.l.ok)) pick = { r, l };
      if (l.ok) break;
    }
    if (!pick) {
      const q: Pt[] = [
        [cx(a), a.y + a.h / 2],
        [cx(b), b.y + b.h / 2],
      ];
      const r = { pts: q, px: (q[0]![0] + q[1]![0]) / 2, py: (q[0]![1] + q[1]![1]) / 2, ar: cx(b) > cx(a) ? '→' : '←' };
      pick = { r, l: label(q, lw, [...everything(), ...placedLabels], [r.px, r.py], 0.5) };
    }
    const { r, l } = pick;
    placedLabels.push({ x: l.c[0] - l.w / 2, y: l.c[1] - LABEL_H / 2, w: l.w, h: LABEL_H });
    rs.push({ p, pts: r.pts, px: l.c[0], py: l.c[1], lw: l.w, ar: r.ar });
  }

  const xs: number[] = [];
  const ys: number[] = [];
  for (const r of [...Object.values(pos).map(solid), ...regs]) {
    xs.push(r.x, r.x + r.w);
    ys.push(r.y, r.y + r.h);
  }
  for (const l of [...rs.map((r) => r.pts), ...boss])
    for (const p of l) {
      xs.push(p[0]);
      ys.push(p[1]);
    }
  for (const r of rs) {
    xs.push(r.px - r.lw / 2, r.px + r.lw / 2);
    ys.push(r.py - LABEL_H, r.py + LABEL_H);
  }
  if (!xs.length) {
    xs.push(0, 400);
    ys.push(0, 200);
  }
  const x0 = Math.min(...xs);
  const y0 = Math.min(...ys);
  return { pos, regs, rs, boss, x0, y0, w: Math.max(...xs) - x0, h: Math.max(...ys) - y0, n: placed.n };
}

export function build<M extends MapMsg>(input: MapInput, ps: MapPair<M>[], shape: Shape): Layout<M> {
  return finish(input, ps, place(input, ps, shape));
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

export interface Area {
  width: number;
  height: number;
}

const fitOf = (l: { w: number; h: number }, box: Area) => Math.min((box.width - 48) / l.w, (box.height - 76) / l.h);

const extent = (p: Placed) => {
  const rs = [...Object.values(p.pos).map(solid), ...p.regs];
  if (!rs.length) return { w: 400, h: 200 };
  const x0 = Math.min(...rs.map((r) => r.x));
  const y0 = Math.min(...rs.map((r) => r.y));
  // Room for labels on lines that leave the boxes.
  return { w: Math.max(...rs.map((r) => r.x + r.w)) - x0 + 40, h: Math.max(...rs.map((r) => r.y + r.h)) - y0 + 24 };
};

// Tries the packings and keeps the one that shows the map largest in the area; among those that all
// fit at full size, the most compact one.
export function chooseLayout<M extends MapMsg>(input: MapInput, ps: MapPair<M>[], box: Area): Layout<M> {
  let best: Placed | null = null;
  let score: [number, number] = [-1, -1];
  for (const s of shapes(input, ps)) {
    const p = place(input, ps, s);
    const f = fitOf(extent(p), box);
    const sc: [number, number] = [Math.min(1, f), f];
    if (sc[0] > score[0] + 0.001 || (Math.abs(sc[0] - score[0]) <= 0.001 && sc[1] > score[1] + 0.001)) {
      best = p;
      score = sc;
    }
  }
  return finish(input, ps, best ?? place(input, ps, { wrap: Infinity, leaf: Infinity, single: 1 }));
}

// Scale and offset that fit the map in the area; a selected box stays in view when it does not fit.
export function fitTransform(L: Layout, box: Area, sel?: Box): { scale: number; tx: number; ty: number } {
  const scale = Math.max(0.74, Math.min(1, (box.width - 48) / L.w, (box.height - 76) / L.h));
  const w = L.w * scale;
  const h = L.h * scale;
  const hold = (v: number, size: number, room: number) => Math.max(room - size - 16, Math.min(16, v));
  let tx =
    w > box.width - 32 ? hold(sel ? box.width / 2 - (sel.x + sel.w / 2 - L.x0) * scale : 16, w, box.width) : (box.width - w) / 2;
  let ty =
    h > box.height - 60
      ? hold(sel ? box.height / 2 - (sel.y + sel.h / 2 - L.y0) * scale : 16, h, box.height - 36)
      : Math.max(16, (box.height - 36 - h) / 2);
  tx -= L.x0 * scale;
  ty -= L.y0 * scale;
  return { scale, tx, ty };
}
