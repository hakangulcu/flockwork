// The lines of the map: each in the gaps between everything, with few bends. Pure.
import type { Pt, Rect } from './layout';

const NEAR = 5; // lines keep this far from what they do not connect: between cards,
const FAR = 11; // and between areas, where there is room for it
const stubOf = (m: number) => m + 1; // straight on from an edge: no more than half of the gap to the next one
const BEND = 40;
const CROSS = 60; // what it costs a line to cross another one, or to run on it

const grow = (r: Rect, m: number): Rect => ({ x: r.x - m, y: r.y - m, w: r.w + 2 * m, h: r.h + 2 * m });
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
  private readonly cells = new Map<number, number[]>();
  private readonly seen: number[] = [];
  private tick = 0;
  private static readonly S = 192;
  add(r: Rect): void {
    const i = this.rs.length;
    this.rs.push(r);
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

interface Port {
  p: Pt;
  d: Pt; // outwards
}

const DX = [1, 0, -1, 0];
const DY = [0, 1, 0, -1];
const dirOf = (d: Pt) => (d[0] > 0 ? 0 : d[1] > 0 ? 1 : d[0] < 0 ? 2 : 3);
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

// The shortest line with few bends from one of `from` to one of `to` that keeps `m` clear of everything in `g`, in the middle
// of the gaps between, and that crosses few of `lines`. It looks near the ends first and further out only when it must.
// Null when there is none.
function orth(from: Port[], to: Port[], g: Grid, lines: Grid, world: Rect, m: number): Pt[] | null {
  const far = stubOf(m);
  const stub = (p: Port): Pt => [p.p[0] + p.d[0] * far, p.p[1] + p.d[1] * far];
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
  for (const by of [140, Infinity]) {
    const near = grow(box, by);
    const last = !Number.isFinite(by) || (near.x <= outer.x && near.y <= outer.y && near.x + near.w >= outer.x + outer.w && near.y + near.h >= outer.y + outer.h);
    const win = last ? outer : near;
    const r = search(from, to, stub, g, lines, win, m);
    if (r || last) return r;
  }
  return null;
}

function search(from: Port[], to: Port[], stub: (p: Port) => Pt, g: Grid, lines: Grid, win: Rect, m: number): Pt[] | null {
  const obs: Rect[] = [];
  g.some(win, (k) => (obs.push(grow(g.rs[k]!, m)), false));
  const edges = [...obs];
  lines.some(win, (k) => (edges.push(lines.rs[k]!), false)); // a lane on each side of every line, none on it
  const ss = [...from, ...to].map(stub);
  const xs = lanes(
    edges.flatMap((r) => [r.x, r.x + r.w]),
    win.x,
    win.x + win.w,
    ss.map((p) => r2(p[0])),
  );
  const ys = lanes(
    edges.flatMap((r) => [r.y, r.y + r.h]),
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
    if (cost[id]! > 0) {
      cost[id] = 0;
      push(key(0, i, j), id);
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
      const total = c + (d === dirOf([-gp.d[0], -gp.d[1]]) ? 0 : BEND);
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
      const step = segRect([xs[i]!, ys[j]!], [xs[ni]!, ys[nj]!]);
      const nc = c + step.w + step.h + (nd === d ? 0 : BEND) + (lines.some(step, (k) => hits(grow(step, 0.1), lines.rs[k]!)) ? CROSS : 0);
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
export function simplify(pts: Pt[]): Pt[] {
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

export interface Scene {
  cards: Record<string, Rect>; // what a line joins: chats, or whole areas
  solids: Rect[]; // the cards and all text: no line goes through
  lines: Pt[][]; // what is drawn already
  borders: Rect[]; // of the areas: a line crosses as few as it can, so it runs between them
  world: Rect;
}

// Where a line can leave a card: the middle of its sides first, then beside that; above and below clear of the line to
// its master.
function ports(c: Rect, used: Set<string>): Port[] {
  const y = c.y + c.h / 2;
  const all: [string, Pt, Pt][] = [];
  for (const [i, d] of [0, 16, -16].entries()) all.push([`l${i}`, [c.x, y + d], [-1, 0]], [`r${i}`, [c.x + c.w, y + d], [1, 0]]);
  for (const f of [0.25, 0.75]) all.push([`t${f}`, [c.x + c.w * f, c.y], [0, -1]], [`b${f}`, [c.x + c.w * f, c.y + c.h], [0, 1]]);
  const free = all.filter(([, p]) => !used.has(at(p)));
  // One middle at a time: a second line of this card starts beside the first.
  return free.filter(([k]) => !/[12]$/.test(k) || !free.some(([m]) => m === k[0] + '0')).map(([, p, d]) => ({ p, d }));
}

// And an area: above or below the chat at `x`, a second line beside the first.
function edges(c: Rect, x: number, used: Set<string>): Port[] {
  const mid = Math.max(c.x + 24, Math.min(c.x + c.w - 24, x));
  const steps = [0, 16, -16, 32, -32, 48, -48].map((d) => mid + d).filter((v) => v > c.x + 8 && v < c.x + c.w - 8);
  const out: Port[] = [];
  for (const [y, d] of [[c.y, -1], [c.y + c.h, 1]] as const) {
    const free = steps.find((v) => !used.has(at([v, y])));
    if (free !== undefined) out.push({ p: [free, y], d: [0, d] });
  }
  return out;
}

const at = (p: Pt) => `${r2(p[0])},${r2(p[1])}`;

// x: where the two chats stand, for a line between their areas.
export type Pair = readonly [from: string, to: string, x?: readonly [number, number]];

// A line between the two cards of every pair, in the gaps between everything. Null where there is no way.
export function route(s: Scene, pairs: readonly Pair[]): (Pt[] | null)[] {
  const g = new Grid();
  for (const r of s.solids) g.add(r);
  const lines = new Grid();
  const draw = (pts: Pt[]) => pts.slice(1).forEach((q, i) => lines.add(grow(segRect(pts[i]!, q), 1)));
  s.lines.forEach(draw);
  for (const { x, y, w, h } of s.borders) for (const r of [{ x, y, w, h: 0 }, { x, y: y + h, w, h: 0 }, { x, y, w: 0, h }, { x: x + w, y, w: 0, h }]) lines.add(r);
  const used = new Set<string>();
  return pairs.map(([a, b, x]) => {
    const from = s.cards[a];
    const to = s.cards[b];
    if (!from || !to || from === to) return null;
    const way = (m: number, out: Port[], into: Port[]) => orth(out, into, g, lines, s.world, m);
    const [out, into] = x ? [edges(from, x[0], used), edges(to, x[1], used)] : [[], []];
    // Where two areas stand too close for a line below them, it goes from side to side.
    const pts = (x && (way(FAR, out, into) ?? way(NEAR, out, into))) ?? way(NEAR, ports(from, used), ports(to, used));
    if (pts) {
      draw(pts);
      for (const p of [pts[0]!, pts.at(-1)!]) used.add(at(p));
    }
    return pts;
  });
}

/* ---------- the texts on them ---------- */

export interface Label<S> {
  pts: readonly Pt[]; // the line it belongs to
  sizes: readonly S[]; // the best first
  solids: readonly Rect[]; // what it may not cover
}
const AIR = 7.5; // around a text: 8 px, and what is lost where a line runs on half a pixel
const STEP = 8;
// Where it stands to a point of its line, in halves of its size: over it first, else beside it.
const ON_STEEP = [[0, 0], [1, 0], [-1, 0]] as const;
const ON_FLAT = [[0, 0], [0, 1], [0, -1], [1, 0], [-1, 0], [1, 1], [-1, 1], [1, -1], [-1, -1]] as const;

// A place on its line for every text, in the best size that has one, as near to the middle as it goes, else hanging from it:
// over nothing solid and over no other text. Null: there is no room at all.
export function labels<S extends { w: number; h: number }>(all: readonly Label<S>[], lines: readonly (readonly Pt[])[]): ((S & Rect) | null)[] {
  const done: Rect[] = [];
  const segments = (pts: readonly Pt[]) => pts.slice(1).map((q, i) => segRect(pts[i]!, q));
  const others = lines.map((pts) => [pts, segments(pts)] as const);
  return all.map((l) => {
    const length = segments(l.pts).reduce((sum, r) => sum + r.w + r.h, 0);
    const crossed = others.flatMap(([pts, rs]) => (pts === l.pts ? [] : rs));
    for (const size of l.sizes) {
      const { w, h } = size;
      let best: Rect | null = null;
      let least = Infinity;
      let gone = 0;
      for (const [i, q] of l.pts.slice(1).entries()) {
        const p = l.pts[i]!;
        const long = Math.abs(q[0] - p[0]) + Math.abs(q[1] - p[1]);
        const flat = Math.abs(q[0] - p[0]) > Math.abs(q[1] - p[1]);
        for (let d = 0; d <= long; d += STEP) {
          const [x, y] = [p[0] + ((q[0] - p[0]) * d) / (long || 1), p[1] + ((q[1] - p[1]) * d) / (long || 1)];
          for (const [aside, down] of flat ? ON_FLAT : ON_STEEP) {
            const r = { x: x + ((aside - 1) * w) / 2, y: y + ((down - 1) * h) / 2, w, h };
            const cost = Math.abs(gone + d - length / 2) + (aside || down ? 80 : 0);
            if (cost >= least || [...done, ...l.solids].some((o) => hits(grow(r, AIR), o))) continue;
            const all = cost + CROSS * crossed.filter((o) => hits(r, grow(o, 0.5))).length;
            if (all < least) [best, least] = [r, all];
          }
        }
        gone += long;
      }
      if (best) {
        done.push(best);
        return { ...size, ...best };
      }
    }
    return null;
  });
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
