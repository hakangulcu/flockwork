// The ways between the bodies, and which of them each line takes: short, with few bends and few crossings.
//
// The edges of all bodies cut the map into columns and rows. A line goes from the middle of one cell to the next, so here it
// is only decided between which bodies it runs. Where exactly, beside the others that go the same way: `apart.ts`.
import type { Flow, Line, Pt, Rect } from './types';

const BEND = 45; // px that a line rather goes further than to bend once more,
const CROSS = 170; // to cross another one,
const JOIN = 6; // to take a way where another one goes,
const FULL = 400; // or to take one that has no room left
const SQUEEZE = 150; // for each piece of a lane with more lines than it is wide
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

// The lanes of one direction. Between every two edges that follow each other there could be one, but only those count where
// most is free, after a body ends and before the next begins, and those where most bodies overlap: there a straight line
// can join two of them. What lies between two such lanes is never less free than the one of them that is less so.
class Lanes {
  readonly lo: number[] = [];
  readonly hi: number[] = [];
  readonly mid: Float64Array;
  readonly holds: Float64Array; // how many lines run in it side by side, wherever they go
  private readonly edges: number[] = [];
  private readonly of: number[] = []; // the lane for what lies before each edge, and behind the last one

  constructor(spans: readonly { from: number; to: number; middle: number; long: number }[], apart: number) {
    const all = [...spans.map((s) => [s.from, 1] as const), ...spans.map((s) => [s.to, 2] as const)].sort((a, b) => a[0] - b[0]);
    const kinds: number[] = []; // 1: something begins there, 2: ends, 3: both
    for (const [v, kind] of all) {
      if (this.edges.length && v - this.edges.at(-1)! < 0.5) kinds[kinds.length - 1]! |= kind;
      else this.edges.push(v), kinds.push(kind);
    }
    const { edges } = this;
    const n = edges.length;
    const lane = (i: number): [number, number] => [i ? edges[i - 1]! : edges[0]! - OUTSIDE, i < n ? edges[i]! : edges[n - 1]! + OUTSIDE];
    const keep = new Uint8Array(n + 1);
    for (let i = 0; i <= n; i++) keep[i] = Number(!i || i === n || (kinds[i - 1]! & 2 && kinds[i]! & 1) || (kinds[i - 1]! & 1 && kinds[i]! & 2));
    for (const { from, to, middle, long } of spans) {
      let [has, at] = [false, 0];
      for (let i = this.first(from + 0.5); i <= n && lane(i)[0] < to - 0.5; i++) {
        const [l, h] = lane(i);
        if (l <= middle) at = i;
        has ||= keep[i] === 1 && l < middle + long / 4 && h > middle - long / 4;
      }
      if (!has) keep[at] = 1;
    }
    for (let i = 0; i <= n; i++) {
      if (keep[i]) this.lo.push(lane(i)[0]), this.hi.push(lane(i)[1]);
      this.of.push(keep[i] ? this.lo.length - 1 : -1);
    }
    // The others belong to the freer one beside them.
    for (let i = 1; i < n; i++) if (this.of[i]! < 0 && kinds[i]! & 1) this.of[i] = this.of[i - 1]!;
    for (let i = n - 1; i > 0; i--) if (this.of[i]! < 0) this.of[i] = this.of[i + 1]!;
    this.mid = Float64Array.from(this.lo, (v, i) => (v + this.hi[i]!) / 2);
    this.holds = Float64Array.from(this.lo, (v, i) => (!i || i === this.lo.length - 1 ? 1e6 : 1 + Math.floor((this.hi[i]! - v) / apart)));
  }
  private first(v: number): number {
    let [a, b] = [0, this.edges.length];
    while (a < b) {
      const m = (a + b) >> 1;
      if (this.edges[m]! > v) b = m;
      else a = m + 1;
    }
    return a;
  }
  at(v: number): number {
    return this.of[this.first(v)]!;
  }
  // The first lane whose middle is not before `v`.
  from(v: number): number {
    let [a, b] = [0, this.mid.length];
    while (a < b) {
      const m = (a + b) >> 1;
      if (this.mid[m]! >= v) b = m;
      else a = m + 1;
    }
    return a;
  }
}

interface Gate {
  node: number;
  side: Side;
  here: number; // lines that go through it already
  cost: number;
}

export class Ways {
  readonly xs: Lanes;
  readonly ys: Lanes;
  readonly nx: number;
  readonly ny: number;
  private readonly shut: Uint8Array;
  // For each cell, the free run of columns (for lines that go down) or rows (across) that it is in: how many lines go there.
  private readonly runDown: Int32Array;
  private readonly runOver: Int32Array;
  private readonly holds: number[] = [];
  private readonly has: number[] = [];
  // For each cell, how many lines go straight on through it, 0: across, 1: down, and how many bend in it: 2 to 5, for a bend
  // between that side less 2 and the next one round.
  private readonly uses: Uint8Array;
  private readonly narrow: Uint8Array; // cells where lines came too close, for those that go across, and down
  private readonly sides: Uint16Array; // lines at each side of each body
  // of the search; a cell counts only where `seen` is the number of this search
  private readonly cost: Float64Array;
  private readonly prev: Int32Array;
  private readonly seen: Int32Array;
  private readonly goal: Int32Array;
  private readonly goalCost: Float64Array;
  private readonly goalSide: Uint8Array;
  // How many lines run beside this one there: at its left hand, at its right, and those that began beside it, at either.
  private readonly atLeft: Uint8Array;
  private readonly atRight: Uint8Array;
  private readonly atEither: Uint8Array;
  private tick = 0;
  private heapCost = new Float64Array(4096);
  private heapNode = new Int32Array(4096);

  constructor(
    readonly boxes: readonly Box[],
    private readonly apart: number,
    private readonly flow: Flow,
  ) {
    this.xs = new Lanes(boxes.map(({ far, x, w }) => ({ from: far.x, to: far.x + far.w, middle: x + w / 2, long: w })), apart);
    this.ys = new Lanes(boxes.map(({ far, y, h }) => ({ from: far.y, to: far.y + far.h, middle: y + h / 2, long: h })), apart);
    const [nx, ny] = [(this.nx = this.xs.mid.length), (this.ny = this.ys.mid.length)];
    const n = nx * ny;
    this.shut = new Uint8Array(n);
    const inRow = Array.from({ length: ny }, () => [] as [number, number][]); // what stands there, from where to where
    const inColumn = Array.from({ length: nx }, () => [] as [number, number][]);
    for (const { far } of boxes) {
      const [x2, y2] = [far.x + far.w, far.y + far.h];
      const [i1, i2, j1, j2] = [this.xs.from(far.x), this.xs.from(x2), this.ys.from(far.y), this.ys.from(y2)];
      for (let i = i1; i < i2; i++) this.shut.fill(1, i * ny + j1, i * ny + j2), inColumn[i]!.push([far.y, y2]);
      for (let j = j1; j < j2; j++) inRow[j]!.push([far.x, x2]);
    }
    this.runDown = new Int32Array(n);
    this.runOver = new Int32Array(n);
    const runs = (of: Int32Array, lanes: Lanes, stands: [number, number][][], node: (k: number, o: number) => number) => {
      stands.forEach((all, o) => {
        let k = 0;
        let from = -1e6;
        for (const [a, b] of [...all.sort((p, q) => p[0] - q[0]), [1e6, 1e6]] as [number, number][]) {
          const id = this.holds.length;
          for (; k < lanes.mid.length && lanes.mid[k]! < a; k++) if (lanes.mid[k]! > from) of[node(k, o)] = id;
          this.holds.push(1 + Math.floor(Math.max(0, a - from) / apart));
          this.has.push(0);
          from = Math.max(from, b);
        }
      });
    };
    runs(this.runDown, this.xs, inRow, (i, j) => i * ny + j);
    runs(this.runOver, this.ys, inColumn, (j, i) => i * ny + j);
    this.uses = new Uint8Array(n * 6);
    this.narrow = new Uint8Array(n * 2);
    this.sides = new Uint16Array(boxes.length * 4);
    this.cost = new Float64Array(4 * n);
    this.prev = new Int32Array(4 * n);
    this.seen = new Int32Array(4 * n);
    this.goal = new Int32Array(n);
    this.goalCost = new Float64Array(n);
    this.goalSide = new Uint8Array(n);
    this.atLeft = new Uint8Array(4 * n);
    this.atRight = new Uint8Array(4 * n);
    this.atEither = new Uint8Array(4 * n);
  }

  // Counts a line in, or out again.
  mark(path: Path, a: number, b: number, by: 1 | -1): void {
    const { ny } = this;
    const heads = headsOf(path);
    const { legs } = path;
    legs.forEach((l, k) => {
      const run = l.down ? this.runDown : this.runOver;
      const step = l.to < l.from ? -1 : 1;
      const end = k === legs.length - 1;
      let last = -1;
      for (let o = l.from; ; o += step) {
        const node = l.down ? l.lane * ny + o : o * ny + l.lane;
        if (run[node] !== last) this.has[(last = run[node]!)]! += by;
        if (o !== l.to || end) this.uses[node * 6 + turnOf(o === l.from && k ? heads[k - 1]! : heads[k]!, heads[k]!)]! += by;
        if (o === l.to) break;
      }
    });
    this.sides[a * 4 + path.out]! += by;
    this.sides[b * 4 + path.into]! += by;
  }

  // Whether no other line goes through any of its cells: then there is no better way for it.
  alone({ legs }: Path): boolean {
    for (const l of legs) {
      for (let o = Math.min(l.from, l.to); o <= Math.max(l.from, l.to); o++) {
        const u = (l.down ? l.lane * this.ny + o : o * this.ny + l.lane) * 6;
        let lines = 0;
        for (let k = 0; k < 6; k++) lines += this.uses[u + k]!;
        if (lines > 1) return false;
      }
    }
    return true;
  }

  // From now on no line goes here beside another one, if it can.
  avoid(l: Leg): void {
    for (let o = Math.min(l.from, l.to); o <= Math.max(l.from, l.to); o++) this.narrow[(l.down ? l.lane * this.ny + o : o * this.ny + l.lane) * 2 + Number(l.down)] = 1;
  }

  // The lane that runs along a side of a body.
  private beside(b: number, side: Side): number {
    const { far } = this.boxes[b]!;
    const lanes = side % 2 ? this.ys : this.xs;
    const [p, long] = side % 2 ? [far.y, far.h] : [far.x, far.w];
    return side < 2 ? lanes.from(p + long) : lanes.from(p) - 1;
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
      const lines = 1 + Math.floor((long - 2 * inset) / this.apart);
      const base = (kind === 'leads' ? (side === right ? 0 : WRONG) : 0) + has * TAKEN + (has >= lines ? FULL : 0);
      const middle = p + long / 2;
      for (let k = along.from(p - OUTSIDE); k < along.mid.length && along.lo[k]! < p + long - inset - 1; k++) {
        if (along.hi[k]! < p + inset + 1) continue;
        const node = down ? k * ny + o : o * ny + k;
        if (this.shut[node]) continue;
        const off = Math.max(0, along.lo[k]! - middle, middle - along.hi[k]!);
        // Who comes out of the same piece of this side, and whether it is wide enough for one more.
        const u = node * 6;
        const here = this.uses[u + (side & 1)]! + this.uses[u + 2 + (side ^ 2)]! + this.uses[u + 2 + ((side + 1) & 3)]!;
        const wide = Math.min(along.hi[k]!, p + long - inset) - Math.max(along.lo[k]!, p + inset);
        const close = this.narrow[node * 2 + (side & 1)] && this.has[(down ? this.runDown : this.runOver)[node]!];
        out.push({ node, side, here, cost: base + off * ASIDE + (close ? FULL : here && here * this.apart > wide ? 2 * SQUEEZE : 0) });
      }
    }
    return out;
  }

  // The best way from one body to another, or null when there is none.
  find(a: number, b: number, kind: Line['kind']): Path | null {
    const { nx, ny, shut, uses, narrow, cost, prev, seen, goal, goalCost, goalSide, runDown, runOver, has, holds, atLeft, atRight, atEither } = this;
    const [mx, my] = [this.xs.mid, this.ys.mid];
    const [wx, wy] = [this.xs.holds, this.ys.holds];
    const tick = ++this.tick;
    const goals = this.gates(b, kind, false);
    const gx = goals.map((g) => mx[(g.node / ny) | 0]!);
    const gy = goals.map((g) => my[g.node % ny]!);
    const x1 = Math.min(...gx);
    const x2 = Math.max(...gx);
    const y1 = Math.min(...gy);
    const y2 = Math.max(...gy);
    const least = Math.min(...goals.map((g) => g.cost));
    for (const g of goals) [goal[g.node], goalCost[g.node], goalSide[g.node]] = [tick, g.cost, g.side];
    // The least that is still to go: to the frame around all places where it can arrive.
    const rest = (i: number, j: number, d: number) => {
      const x = mx[i]!;
      const y = my[j]!;
      const dx = x < x1 ? x1 - x : x > x2 ? x - x2 : 0;
      const dy = y < y1 ? y1 - y : y > y2 ? y - y2 : 0;
      return dx + dy + ((d & 1 ? dx : dy) > 0 ? BEND : 0) + least;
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
    const key = (c: number, s: number) => c + rest((s >> 2) / ny | 0, (s >> 2) % ny, s & 3) - c * 1e-7; // the one further on first
    const starts = this.gates(a, kind, true);
    for (const g of starts) {
      const s = g.node * 4 + g.side;
      [seen[s], cost[s], prev[s]] = [tick, g.cost, -1];
      [atLeft[s], atRight[s], atEither[s]] = [0, 0, g.here];
      push(key(g.cost, s), s);
    }
    // What it costs to go on from a state, straight (0), to the left hand (-1) or to the right (1): whom it crosses by that,
    // and who runs beside it from there on.
    let l = 0;
    let r = 0;
    let e = 0;
    const turnCost = (s: number, turn: number): number => {
      const d = s & 3; // 0: it goes right, 1: down, 2: left, 3: up
      // Those that go through this cell, seen from this line: who comes the same way and goes to its left hand or its right,
      // who comes from there and goes on ahead, and who goes from hand to hand.
      const u = (s >> 2) * 6;
      const goLeft = uses[u + 2 + (d ^ 2)]!;
      const goRight = uses[u + 2 + ((d + 1) & 3)]!;
      const fromLeft = uses[u + 2 + ((d + 3) & 3)]!;
      const fromRight = uses[u + 2 + d]!;
      const over = uses[u + (d & 1 ^ 1)]!;
      const L = atLeft[s]!;
      const R = atRight[s]!;
      const E = atEither[s]!;
      let cross: number;
      if (!turn) {
        const l1 = Math.min(goLeft, L);
        const r1 = Math.min(goRight, R);
        const e1 = Math.min(E, goLeft - l1 + goRight - r1);
        cross = over + goLeft - l1 + goRight - r1 - e1;
        l = L - l1 + fromLeft;
        r = R - r1 + fromRight;
        e = E - e1;
      } else if (turn < 0) {
        l = Math.min(L, goLeft);
        e = Math.min(E, goLeft - l);
        r = goLeft - l - e + over + fromLeft;
        cross = L - l;
      } else {
        r = Math.min(R, goRight);
        e = Math.min(E, goRight - r);
        l = goRight - r - e + over + fromRight;
        cross = R - r;
      }
      return cross * CROSS + (turn ? BEND : 0) + (l + r + e ? JOIN : 0);
    };
    const faces = [facing(this.boxes[a]!, this.boxes[b]!, false), facing(this.boxes[a]!, this.boxes[b]!, true)];
    let best = Infinity;
    let end = -1;
    while (hn) {
      const f = hc[0]!;
      const s = hs[0]!;
      if (f - 1e-3 >= best) break;
      hn--;
      if (hn) {
        const c = hc[hn]!;
        const t = hs[hn]!;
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
      const c = cost[s]!;
      if (f > key(c, s) + 1e-6) continue; // an old entry
      const node = s >> 2;
      const d = s & 3;
      if (goal[node] === tick && goalSide[node] !== d) {
        const side = goalSide[node]! ^ 2;
        // Straight on all the way from the other body: only where the two stand opposite each other.
        let from = side === d && !faces[d & 1] ? s : -1;
        while (from >= 0 && (from & 3) === d) from = prev[from]!;
        if (side === d && !faces[d & 1] && from < 0) continue;
        const total = c + goalCost[node]! + turnCost(s, side === d ? 0 : ((side - d) & 3) === 1 ? 1 : -1);
        if (total < best) {
          best = total;
          end = s;
        }
      }
      const i = (node / ny) | 0;
      const j = node % ny;
      for (let turn = -1; turn < 2; turn++) {
        const nd = (d + turn + 4) & 3;
        const step = nd < 2 ? 1 : -1;
        const ni = nd & 1 ? i : i + step;
        const nj = nd & 1 ? j + step : j;
        if (ni < 0 || nj < 0 || ni >= nx || nj >= ny) continue;
        const next = ni * ny + nj;
        if (shut[next]) continue;
        const long = nd & 1 ? Math.abs(my[nj]! - my[j]!) : Math.abs(mx[ni]! - mx[i]!);
        const run = (nd & 1 ? runDown : runOver)[next]!;
        let c2 = c + long + turnCost(s, turn);
        const beside = l + r + e;
        if (beside >= (nd & 1 ? wx[ni]! : wy[nj]!)) c2 += SQUEEZE;
        if (has[run]! >= holds[run]! || (has[run] && narrow[next * 2 + (nd & 1)])) c2 += FULL;
        const s2 = next * 4 + nd;
        if (seen[s2] === tick && cost[s2]! <= c2) continue;
        seen[s2] = tick;
        cost[s2] = c2;
        prev[s2] = s;
        atLeft[s2] = l;
        atRight[s2] = r;
        atEither[s2] = e;
        push(key(c2, s2), s2);
      }
    }
    if (end < 0) return null;
    const legs: Leg[] = [];
    const add = (down: boolean, node: number) => {
      const [i, j] = [(node / ny) | 0, node % ny];
      const l = legs.at(-1);
      if (l?.down === down) l.to = down ? j : i;
      else legs.push({ down, lane: down ? i : j, from: l ? l.lane : down ? j : i, to: down ? j : i });
    };
    const states: number[] = [];
    for (let s = end; s >= 0; s = prev[s]!) states.push(s);
    for (const s of states.reverse()) add((s & 1) === 1, s >> 2);
    const into = goalSide[end >> 2] as Side;
    add(into % 2 === 1, end >> 2);
    return { legs, out: (states[0]! & 3) as Side, into };
  }

  // The lanes that a line runs in that was drawn before, from body `a` to `b`. Nothing stands in its way.
  pathOf(pts: readonly Pt[], a: number, b: number): Path {
    const legs = pts.slice(1).map((q, k): Leg => {
      const p = pts[k]!;
      const down = p[0] === q[0];
      const [own, other] = down ? [this.xs, this.ys] : [this.ys, this.xs];
      const [i, o] = down ? [0, 1] : [1, 0];
      return { down, lane: own.at(p[i]!), from: other.at(p[o]!), to: other.at(q[o]!) };
    });
    const [out, into] = [sideTo(pts[0]!, pts[1]!), sideTo(pts.at(-1)!, pts.at(-2)!)];
    legs[0]!.from = this.beside(a, out);
    legs.at(-1)!.to = this.beside(b, into);
    return { legs, out, into };
  }
}

// Whether a straight line down, or across, can join the two, away from their corners.
function facing(a: Rect, b: Rect, down: boolean): boolean {
  const [p, l, q, m] = down ? [a.x, a.w, b.x, b.w] : [a.y, a.h, b.y, b.h];
  const [i, k] = [Math.min(INSET, l / 4), Math.min(INSET, m / 4)];
  return Math.ceil(Math.max(p + i, q + k)) <= Math.floor(Math.min(p + l - i, q + m - k));
}

// Where each leg goes, as a side. The first leaves its body, the last goes into one.
export const headsOf = ({ legs, out, into }: Path): Side[] => legs.map((l, k) => (k === 0 ? out : k === legs.length - 1 ? ((into ^ 2) as Side) : l.down ? (l.to > l.from ? 1 : 3) : l.to > l.from ? 0 : 2));

// What a line does in a cell that it comes into with one heading and leaves with another, as `uses` counts it.
function turnOf(from: number, to: number): number {
  if (from === to) return from & 1;
  const back = from ^ 2;
  return 2 + (((back + 1) & 3) === to ? back : to);
}

export const sideTo = (p: Pt, q: Pt): Side => (p[0] === q[0] ? (q[1] > p[1] ? 1 : 3) : q[0] > p[0] ? 0 : 2);
