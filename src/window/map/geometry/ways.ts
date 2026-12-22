// The ways between the bodies, and which of them each line takes: short, with few bends and few crossings.
//
// The edges of all bodies cut the map into columns and rows. A line goes from the middle of one cell to the next, so here it
// is only decided between which bodies it runs. Where exactly, beside the others that go the same way: `apart.ts`.
import type { Flow, Line, Pt, Rect } from './types';


const BEND = 45; // px that a line rather goes further than to bend once more,
const CROSS = 170; // to cross another one,
const JOIN = 6; // to take a way where another one goes,
const FULL = 400; // or to take one that has no room left
const ASIDE = 0.25; // of the way from the middle of a side to where it begins
const WRONG = 90; // to leave a leader, or reach one it leads, at another side than the one between them
const TAKEN = 14; // for another line at the same side of a body
const OUTSIDE = 48; // the lane around everything

export interface Leg {
  down: boolean; // straight down or up; else straight across
  lane: number; // the column it runs in; the row when it goes across
  from: number; // the rows it goes through, in its direction; else the columns
  to: number;
}
export type Side = 0 | 1 | 2 | 3; // right, bottom, left, top
export interface Path {
  legs: Leg[]; // across and down in turn
  out: Side; // of the body where it begins
  into: Side; // and of the one where it ends
}
export interface Box extends Rect {
  far: Rect; // with the room around it that lines keep free
}
export const INSET = 8; // lines begin so far from the corners of a body

export function boxesOf(bodies: readonly Rect[], clear: number): Box[] {
  const n = bodies.length;
  const m = bodies.map(() => [clear, clear, clear, clear]);
  // Between two that stand close there is still a way.
  for (let i = 0; i < n; i++) {
    const a = bodies[i]!;
    for (let j = i + 1; j < n; j++) {
      const b = bodies[j]!;
      const dx = Math.max(b.x - a.x - a.w, a.x - b.x - b.w);
      const dy = Math.max(b.y - a.y - a.h, a.y - b.y - b.h);
      const d = Math.max(dx, dy);
      if (d >= 2.5 * clear || d <= 0) continue;
      const side = dx >= dy ? (b.x > a.x ? 0 : 2) : b.y > a.y ? 1 : 3;
      const keep = Math.min(clear, d * 0.4);
      m[i]![side] = Math.min(m[i]![side]!, keep);
      m[j]![(side + 2) % 4] = Math.min(m[j]![(side + 2) % 4]!, keep);
    }
  }
  return bodies.map((b, i) => {
    const [r, d, l, t] = m[i] as [number, number, number, number];
    return { x: b.x, y: b.y, w: b.w, h: b.h, far: { x: b.x - l, y: b.y - t, w: b.w + l + r, h: b.h + t + d } };
  });
}

// The lanes of one direction: between every two edges that follow each other.
function lanesOf(edges: number[]): { lo: Float64Array; hi: Float64Array; mid: Float64Array } {
  const s = Float64Array.from(edges).sort();
  const lo = [s[0]! - OUTSIDE];
  const hi = [s[0]!];
  for (let i = 1; i < s.length; i++) if (s[i]! - s[i - 1]! >= 0.5) lo.push(s[i - 1]!), hi.push(s[i]!);
  lo.push(s.at(-1)!);
  hi.push(s.at(-1)! + OUTSIDE);
  return { lo: Float64Array.from(lo), hi: Float64Array.from(hi), mid: Float64Array.from(lo, (v, i) => (v + hi[i]!) / 2) };
}

// The first lane that ends behind `v`.
export function laneAt(hi: Float64Array, v: number): number {
  let a = 0;
  let b = hi.length - 1;
  while (a < b) {
    const m = (a + b) >> 1;
    if (hi[m]! > v) b = m;
    else a = m + 1;
  }
  return a;
}

interface Gate {
  node: number;
  side: Side;
  down: boolean; // how the line goes through it
  cost: number;
}

export class Ways {
  readonly xs: ReturnType<typeof lanesOf>;
  readonly ys: ReturnType<typeof lanesOf>;
  readonly nx: number;
  readonly ny: number;
  private readonly shut: Uint8Array;
  // For each cell, the free run of columns (for lines that go down) or rows (across) that it is in: how many lines go there.
  private readonly runDown: Int32Array;
  private readonly runOver: Int32Array;
  private readonly holds: number[] = [];
  private readonly has: number[] = [];
  private readonly passDown: Uint8Array; // lines that go straight on through a cell
  private readonly passOver: Uint8Array;
  private readonly sides: Uint16Array; // lines at each side of each body
  // of the search; a cell counts only where `seen` is the number of this search
  private readonly cost: Float64Array;
  private readonly prev: Int32Array;
  private readonly seen: Int32Array;
  private readonly goal: Int32Array;
  private readonly goalCost: Float64Array;
  private tick = 0;
  private heapCost = new Float64Array(4096);
  private heapNode = new Int32Array(4096);

  constructor(
    readonly boxes: readonly Box[],
    apart: number,
    private readonly flow: Flow,
  ) {
    this.xs = lanesOf(boxes.flatMap(({ far }) => [far.x, far.x + far.w]));
    this.ys = lanesOf(boxes.flatMap(({ far }) => [far.y, far.y + far.h]));
    const [nx, ny] = [(this.nx = this.xs.mid.length), (this.ny = this.ys.mid.length)];
    const n = nx * ny;
    this.shut = new Uint8Array(n);
    for (const { far } of boxes) {
      const i2 = laneAt(this.xs.hi, far.x + far.w - 0.51);
      const j2 = laneAt(this.ys.hi, far.y + far.h - 0.51);
      for (let i = laneAt(this.xs.hi, far.x + 0.5); i <= i2; i++) this.shut.fill(1, i * ny + laneAt(this.ys.hi, far.y + 0.5), i * ny + j2 + 1);
    }
    this.runDown = new Int32Array(n);
    this.runOver = new Int32Array(n);
    const run = (of: Int32Array, lanes: { lo: Float64Array; hi: Float64Array }, count: number, other: number, node: (k: number, o: number) => number) => {
      for (let o = 0; o < other; o++) {
        for (let k = 0; k < count; k++) {
          if (this.shut[node(k, o)]) continue;
          const first = k;
          const id = this.holds.length;
          while (k < count && !this.shut[node(k, o)]) of[node(k++, o)] = id;
          const open = first === 0 || k === count;
          this.holds.push(open ? 1e6 : 1 + Math.floor((lanes.hi[k - 1]! - lanes.lo[first]!) / apart));
          this.has.push(0);
        }
      }
    };
    run(this.runDown, this.xs, nx, ny, (i, j) => i * ny + j);
    run(this.runOver, this.ys, ny, nx, (j, i) => i * ny + j);
    this.passDown = new Uint8Array(n);
    this.passOver = new Uint8Array(n);
    this.sides = new Uint16Array(boxes.length * 4);
    this.cost = new Float64Array(2 * n);
    this.prev = new Int32Array(2 * n);
    this.seen = new Int32Array(2 * n);
    this.goal = new Int32Array(2 * n);
    this.goalCost = new Float64Array(2 * n);
  }

  // Counts a line in, or out again.
  mark({ legs, out, into }: Path, a: number, b: number, by: 1 | -1): void {
    const { ny } = this;
    legs.forEach((l, k) => {
      const [p, q] = [Math.min(l.from, l.to), Math.max(l.from, l.to)];
      const pass = l.down ? this.passDown : this.passOver;
      const run = l.down ? this.runDown : this.runOver;
      let last = -1;
      for (let o = p; o <= q; o++) {
        const node = l.down ? l.lane * ny + o : o * ny + l.lane;
        // the ends of the whole line go straight on, into its bodies
        if ((o > p && o < q) || (k === 0 && o === l.from) || (k === legs.length - 1 && o === l.to)) pass[node]! += by;
        if (run[node] !== last) this.has[(last = run[node]!)]! += by;
      }
    });
    this.sides[a * 4 + out]! += by;
    this.sides[b * 4 + into]! += by;
  }

  // The lane that runs along a side of a body.
  private beside(b: number, side: Side): number {
    const { far } = this.boxes[b]!;
    const hi = side % 2 ? this.ys.hi : this.xs.hi;
    if (side < 2) return laneAt(hi, (side ? far.y + far.h : far.x + far.w) + 0.5);
    return laneAt(hi, (side === 3 ? far.y : far.x) - 0.51);
  }

  // Where a line can leave a body: every lane that meets one of its sides.
  private gates(b: number, kind: Line['kind'], leads: boolean): Gate[] {
    const { x, y, w, h } = this.boxes[b]!;
    const { ny } = this;
    const out: Gate[] = [];
    const right = this.flow === 'down' ? (leads ? 1 : 3) : leads ? 0 : 2;
    for (let side = 0 as Side; side < 4; side++) {
      const down = side % 2 === 1;
      const along = down ? this.xs : this.ys;
      const [p, long] = down ? [x, w] : [y, h];
      const inset = Math.min(INSET, long / 4);
      const o = this.beside(b, side);
      const has = this.sides[b * 4 + side]!;
      const lines = Math.max(1, Math.floor((long - 2 * inset) / 8));
      const base = (kind === 'leads' ? (side === right ? 0 : WRONG) : 0) + has * TAKEN + (has >= lines ? FULL : 0);
      const last = laneAt(along.hi, p + long - inset - 1);
      for (let k = laneAt(along.hi, p + inset + 1); k <= last; k++) {
        const node = down ? k * ny + o : o * ny + k;
        if (this.shut[node]) continue;
        const middle = p + long / 2;
        const off = Math.max(0, along.lo[k]! - middle, middle - along.hi[k]!);
        out.push({ node, side, down, cost: base + off * ASIDE });
      }
    }
    return out;
  }

  // The best way from one body to another, or null when there is none.
  find(a: number, b: number, kind: Line['kind']): Path | null {
    const { nx, ny, shut, cost, prev, seen, goal, goalCost, passDown, passOver, runDown, runOver, has, holds } = this;
    const [mx, my] = [this.xs.mid, this.ys.mid];
    const tick = ++this.tick;
    const goals = this.gates(b, kind, false);
    if (!goals.length) return null;
    let [x1, y1, x2, y2, least] = [Infinity, Infinity, -Infinity, -Infinity, Infinity];
    for (const g of goals) {
      const [x, y] = [mx[(g.node / ny) | 0]!, my[g.node % ny]!];
      [x1, y1, x2, y2, least] = [Math.min(x1, x), Math.min(y1, y), Math.max(x2, x), Math.max(y2, y), Math.min(least, g.cost)];
      for (const d of [0, 1]) {
        const s = g.node * 2 + d;
        const c = g.cost + (d === Number(g.down) ? 0 : BEND);
        if (goal[s] !== tick || c < goalCost[s]!) [goal[s], goalCost[s]] = [tick, c];
      }
    }
    // The least that is still to go: to the frame around all places where it can arrive.
    const rest = (i: number, j: number, down: number) => {
      const [x, y] = [mx[i]!, my[j]!];
      const dx = x < x1 ? x1 - x : x > x2 ? x - x2 : 0;
      const dy = y < y1 ? y1 - y : y > y2 ? y - y2 : 0;
      return dx + dy + ((down ? dx : dy) > 0 ? BEND : 0) + least;
    };
    let [hc, hs] = [this.heapCost, this.heapNode];
    let hn = 0;
    const push = (c: number, s: number) => {
      if (hn === hc.length) {
        const [c2, s2] = [new Float64Array(hn * 2), new Int32Array(hn * 2)];
        c2.set(hc), s2.set(hs);
        [hc, hs] = [this.heapCost, this.heapNode] = [c2, s2];
      }
      let i = hn++;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (hc[p]! <= c) break;
        hc[i] = hc[p]!;
        hs[i] = hs[p]!;
        i = p;
      }
      hc[i] = c;
      hs[i] = s;
    };
    const reach = (s: number, c: number, from: number) => {
      if (seen[s] === tick && cost[s]! <= c) return;
      seen[s] = tick;
      cost[s] = c;
      prev[s] = from;
      const node = s >> 1;
      push(c + rest((node / ny) | 0, node % ny, s & 1) - c * 1e-7, s);
    };
    const starts = this.gates(a, kind, true);
    for (const g of starts) reach(g.node * 2 + Number(g.down), g.cost, -1);
    let best = Infinity;
    let end = -1;
    while (hn) {
      const f = hc[0]!;
      const s = hs[0]!;
      if (f - 1e-3 >= best) break;
      hn--;
      if (hn) {
        const [c, t] = [hc[hn]!, hs[hn]!];
        let i = 0;
        for (;;) {
          let l = 2 * i + 1;
          if (l >= hn) break;
          if (l + 1 < hn && hc[l + 1]! < hc[l]!) l++;
          if (hc[l]! >= c) break;
          hc[i] = hc[l]!;
          hs[i] = hs[l]!;
          i = l;
        }
        hc[i] = c;
        hs[i] = t;
      }
      const down = s & 1;
      const node = s >> 1;
      const i = (node / ny) | 0;
      const j = node % ny;
      const c = cost[s]!;
      if (f > c + rest(i, j, down) - c * 1e-7 + 1e-6) continue; // an old entry
      const cross = (down ? passOver : passDown)[node]! * CROSS; // when it goes straight on
      if (goal[s] === tick) {
        const total = c + goalCost[s]! + cross;
        if (total < best) [best, end] = [total, s];
      }
      for (let d = 0; d < 4; d++) {
        const nd = d & 1; // 0: right, 1: down, 2: left, 3: up
        const step = d < 2 ? 1 : -1;
        const [ni, nj] = nd ? [i, j + step] : [i + step, j];
        if (ni < 0 || nj < 0 || ni >= nx || nj >= ny) continue;
        const next = ni * ny + nj;
        if (shut[next]) continue;
        const long = nd ? Math.abs(my[nj]! - my[j]!) : Math.abs(mx[ni]! - mx[i]!);
        const run = (nd ? runDown : runOver)[next]!;
        const others = has[run]!;
        reach(next * 2 + nd, c + long + (nd === down ? cross : BEND) + ((nd ? passDown : passOver)[next] ? JOIN : 0) + (others >= holds[run]! ? FULL : 0), s);
      }
    }
    if (end < 0) return null;
    const nodes: number[] = [];
    for (let s = end; s >= 0; s = prev[s]!) nodes.push(s);
    nodes.reverse();
    // Together what goes straight on. The last bend can lie right before the body.
    const legs: Leg[] = [];
    const add = (down: boolean, node: number) => {
      const [i, j] = [(node / ny) | 0, node % ny];
      const l = legs.at(-1);
      if (l?.down === down) l.to = down ? j : i;
      else legs.push({ down, lane: down ? i : j, from: l ? l.lane : down ? j : i, to: down ? j : i });
    };
    for (const s of nodes) add((s & 1) === 1, s >> 1);
    const gate = (all: Gate[], s: number) => {
      const here = all.filter((g) => g.node === s >> 1);
      return here.find((g) => g.down === ((s & 1) === 1)) ?? here[0]!;
    };
    const into = gate(goals, end);
    add(into.down, end >> 1);
    return { legs, out: gate(starts, nodes[0]!).side, into: into.side };
  }

  // The lanes that a line runs in that was drawn before, from body `a` to `b`. Nothing stands in its way.
  pathOf(pts: readonly Pt[], a: number, b: number): Path {
    const legs = pts.slice(1).map((q, k): Leg => {
      const p = pts[k]!;
      const down = p[0] === q[0];
      const [own, other] = down ? [this.xs.hi, this.ys.hi] : [this.ys.hi, this.xs.hi];
      const [i, o] = down ? [0, 1] : [1, 0];
      return { down, lane: laneAt(own, p[i]!), from: laneAt(other, p[o]!), to: laneAt(other, q[o]!) };
    });
    const [out, into] = [sideTo(pts[0]!, pts[1]!), sideTo(pts.at(-1)!, pts.at(-2)!)];
    legs[0]!.from = this.beside(a, out);
    legs.at(-1)!.to = this.beside(b, into);
    return { legs, out, into };
  }
}

export const sideTo = (p: Pt, q: Pt): Side => (p[0] === q[0] ? (q[1] > p[1] ? 1 : 3) : q[0] > p[0] ? 0 : 2);
