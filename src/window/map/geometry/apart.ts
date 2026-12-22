// Where exactly each line runs: beside the others that take the same way, never on them, and in the order in which they
// cross least. No leg leaves the room between the bodies that its way goes through.
import { headsOf, INSET, type Box, type Leg, type Path } from './ways';
import type { Pt } from './types';

export interface Track {
  path: Path;
  a: number; // the bodies it joins
  b: number;
  was: readonly Pt[] | null; // where it ran before
  free: boolean; // whether it may leave that
  words: number; // how much room its words need above it and below; 0: it has none
}
interface Part {
  t: number; // its line
  k: number; // which leg of it
  leg: Leg;
  at: number; // x when it goes down, else y
  want: number;
  lo: number;
  hi: number;
  room: number; // that it keeps to the next one, for its words
  p: number; // from where to where it goes, the lower number first
  q: number;
}

const WIDE = 220; // in a way wider than this a line does not look for the middle
const KINK = 28; // px
const CLOSE = 0.7; // of the distance that they should have
const ROUNDS = 4;

export interface Laid {
  pts: Pt[][];
  close: { line: number; leg: Leg }[]; // legs that run much closer to another one than they should, as there was no room
}

export function setApart(tracks: readonly Track[], boxes: readonly Box[], xs: Float64Array, ys: Float64Array, apart: number): Laid {
  const lines = tracks.map((t, i) => t.path.legs.map((leg, k): Part => {
    const mid = (leg.down ? xs : ys)[leg.lane]!;
    const at = t.was ? t.was[k]![leg.down ? 0 : 1] : mid;
    return { t: i, k, leg, at, want: at, lo: 0, hi: 0, room: 0, p: 0, q: 0 };
  }));
  const all = lines.flat();
  // The words go on the longest leg that goes across.
  lines.forEach((legs, i) => {
    if (!tracks[i]!.words || tracks[i]!.was) return;
    const long = (s: Part) => (s.leg.down ? -1 : Math.abs(xs[s.leg.from]! - xs[s.leg.to]!));
    legs.reduce((a, b) => (long(b) > long(a) ? b : a)).room = tracks[i]!.words;
  });
  const sets = [all.filter((s) => s.leg.down), all.filter((s) => !s.leg.down)];
  const dirs = tracks.map((t) => directions(t.path));

  const edge = (i: number, last: boolean) => {
    const t = tracks[i]!;
    const [box, side] = last ? [boxes[t.b]!, t.path.into] : [boxes[t.a]!, t.path.out];
    return side === 0 ? box.x + box.w : side === 1 ? box.y + box.h : side === 2 ? box.x : box.y;
  };
  // How long it is now, and how far it can move aside.
  const measure = (s: Part) => {
    const mine = lines[s.t]!;
    const { a, b } = tracks[s.t]!;
    const [first, last] = [s.k === 0, s.k === mine.length - 1];
    const from = first ? edge(s.t, false) : mine[s.k - 1]!.at;
    const to = last ? edge(s.t, true) : mine[s.k + 1]!.at;
    [s.p, s.q] = from < to ? [from, to] : [to, from];
    let [lo, hi] = [-Infinity, Infinity];
    const { down } = s.leg;
    for (let i = 0; i < boxes.length; i++) {
      if ((first && i === a) || (last && i === b)) {
        const { x, y, w, h } = boxes[i]!;
        const [o, long] = down ? [x, w] : [y, h];
        const inset = Math.min(INSET, long / 4);
        [lo, hi] = [Math.max(lo, Math.ceil(o + inset)), Math.min(hi, Math.floor(o + long - inset))];
        continue;
      }
      const { far } = boxes[i]!;
      const o = down ? far.y : far.x;
      if (o >= s.q - 0.01 || o + (down ? far.h : far.w) <= s.p + 0.01) continue;
      const side = down ? far.x : far.y;
      const deep = down ? far.w : far.h;
      if (side + deep / 2 < s.at) lo = Math.max(lo, side + deep);
      else hi = Math.min(hi, side);
    }
    s.lo = Math.ceil(lo) <= hi ? Math.ceil(lo) : lo;
    s.hi = Math.floor(hi) >= s.lo ? Math.floor(hi) : hi;
  };
  // At the middle of a body's side, else in the middle of its way.
  const wish = (s: Part) => {
    const t = tracks[s.t]!;
    if (t.was) return;
    const middle = (i: number) => (s.leg.down ? boxes[i]!.x + boxes[i]!.w / 2 : boxes[i]!.y + boxes[i]!.h / 2);
    const long = (i: number) => (s.leg.down ? boxes[i]!.w : boxes[i]!.h);
    const [first, last] = [s.k === 0, s.k === t.path.legs.length - 1];
    if (first && last) s.want = middle(long(t.a) < long(t.b) ? t.a : t.b);
    else if (first) s.want = middle(t.a);
    else if (last) s.want = middle(t.b);
    else if (s.hi - s.lo <= WIDE) s.want = (s.lo + s.hi) / 2;
    s.want = Math.round(s.want);
  };

  sets.forEach((set) => {
    set.forEach(measure);
    set.forEach(wish);
    const order = inOrder(set, tracks, dirs);
    solve(order, (s, o) => s.t !== o.t && touch(s.leg, o.leg), tracks, apart);
  });
  for (let round = 1; round < ROUNDS; round++) {
    let moved = false;
    all.forEach(measure);
    lines.forEach(unkink);
    for (const set of sets) {
      set.forEach(measure);
      const was = set.map((s) => s.at);
      const order = set.map((s, i) => [s, i] as const).sort((a, b) => a[0].at - b[0].at || a[1] - b[1]).map(([s]) => s);
      solve(order, (s, o) => s.t !== o.t && s.p < o.q + apart && o.p < s.q + apart, tracks, apart);
      moved ||= set.some((s, i) => s.at !== was[i]);
    }
    if (!moved) break;
  }
  all.forEach(measure);
  const close = new Set<Part>();
  for (const set of sets) {
    for (const [i, s] of set.entries()) {
      for (let j = i + 1; j < set.length; j++) {
        const o = set[j]!;
        if (Math.abs(s.at - o.at) < apart * CLOSE && s.t !== o.t && s.p < o.q && o.p < s.q) close.add(s).add(o);
      }
    }
  }
  const pts = lines.map((legs, i) => {
    const point = (s: Part, along: number): Pt => (s.leg.down ? [s.at, along] : [along, s.at]);
    const pts = legs.map((s, k) => point(s, k ? legs[k - 1]!.at : edge(i, false)));
    pts.push(point(legs.at(-1)!, edge(i, true)));
    return straight(pts);
  });
  return { pts, close: [...close].map(({ t, leg }) => ({ line: t, leg })) };
}

// Two legs of a line that run on almost in one, with a small step between them: rather straight on, where both can.
function unkink(line: readonly Part[]): void {
  for (let k = 0; k + 2 < line.length; k++) {
    const [a, b] = [line[k]!, line[k + 2]!];
    if (Math.abs(a.at - b.at) > KINK) continue;
    const [lo, hi] = [Math.max(a.lo, b.lo), Math.min(a.hi, b.hi)];
    if (lo <= hi) a.want = b.want = Math.min(hi, Math.max(lo, k ? b.want : a.want));
  }
}

// Without the points in the middle of a straight part.
export function straight(pts: readonly Pt[]): Pt[] {
  const out: Pt[] = [];
  for (const p of pts) {
    const a = out.at(-1);
    if (a && a[0] === p[0] && a[1] === p[1]) continue;
    const b = out.at(-2);
    if (a && b && ((b[0] === a[0] && a[0] === p[0]) || (b[1] === a[1] && a[1] === p[1]))) out.pop();
    out.push(p);
  }
  return out;
}

/* ---------- who runs on which side of whom ---------- */

const touch = (a: Leg, b: Leg) => Math.max(Math.min(a.from, a.to), Math.min(b.from, b.to)) <= Math.min(Math.max(a.from, a.to), Math.max(b.from, b.to));

// 1: to the right, or down.
const directions = (path: Path) => headsOf(path).map((h) => (h < 2 ? 1 : -1));

// By lanes, and in the same lane so that they do not cross where they part.
function inOrder(set: readonly Part[], tracks: readonly Track[], dirs: readonly number[][]): Part[] {
  const lanes = new Map<number, Part[]>();
  for (const s of set) {
    const l = lanes.get(s.leg.lane);
    if (l) l.push(s);
    else lanes.set(s.leg.lane, [s]);
  }
  return [...lanes.keys()].sort((a, b) => a - b).flatMap((lane) => {
    const left = lanes.get(lane)!;
    if (left.length < 2) return left;
    const n = left.length;
    const after = left.map(() => [] as number[]); // who has to come later
    const waits = new Int32Array(n);
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const [a, b] = [left[i]!, left[j]!];
        if (a.t === b.t || !touch(a.leg, b.leg)) continue;
        const kept = tracks[a.t]!.was && tracks[b.t]!.was;
        const c = (kept ? Math.sign(a.at - b.at) : 0) || compare(a, b, tracks, dirs);
        if (c < 0) after[i]!.push(j), waits[j]!++;
        else if (c > 0) after[j]!.push(i), waits[i]!++;
      }
    }
    const done = new Uint8Array(n);
    return left.map(() => {
      let next = -1;
      for (let i = 0; i < n; i++) if (!done[i] && (next < 0 || waits[i]! < waits[next]!)) next = i;
      done[next] = 1;
      for (const j of after[next]!) waits[j]!--;
      return left[next]!;
    });
  });
}

// Two legs in the same lane: follows both to where they part. Less than 0: `a` is further left, or up.
function compare(a: Part, b: Part, tracks: readonly Track[], dirs: readonly number[][]): number {
  if (a.t > b.t) return -compare(b, a, tracks, dirs);
  const dir = dirs[a.t]![a.k]!;
  for (const way of [1, -1]) {
    const side = follow(a, b, way, tracks, dirs);
    if (side) return side * (a.leg.down ? -dir * way : dir * way);
  }
  return 0;
}

// Goes with `a`, on (`way` 1) or back. 1: `a` runs at the right hand of `b`, seen in that direction.
function follow(a: Part, b: Part, way: number, tracks: readonly Track[], dirs: readonly number[][]): number {
  const [la, lb] = [tracks[a.t]!.path.legs, tracks[b.t]!.path.legs];
  const [da, db] = [dirs[a.t]!, dirs[b.t]!];
  let [i, j] = [a.k, b.k];
  const same = da[i]! === db[j]! ? way : -way; // which way that is for `b`
  for (;;) {
    const head = da[i]! * way;
    const ends = (l: Leg, on: number) => (on > 0 ? l.to : l.from);
    const [ea, eb] = [ends(la[i]!, way), ends(lb[j]!, same)];
    const turn = (l: readonly Leg[], d: readonly number[], k: number, on: number) => (l[k + on] ? (l[k]!.down ? -1 : 1) * head * d[k + on]! * on : 0);
    const [ta, tb] = [turn(la, da, i, way), turn(lb, db, j, same)];
    if (ea !== eb) return (eb - ea) * head > 0 ? ta : -tb;
    if (ta !== tb) return Math.sign(ta - tb);
    if (!ta) return 0;
    i += way;
    j += same;
  }
}

/* ---------- places next to each other ---------- */

// `order`: from left to right. Those that go side by side get `apart` between them; where there is not so much room, the ones
// that stand there together move closer. Lines that were there stay, unless there is no room for a new one then.
function solve(order: readonly Part[], beside: (a: Part, b: Part) => boolean, tracks: readonly Track[], apart: number): void {
  const n = order.length;
  // Two that were there keep what they have between them.
  const gapOf = (a: Part, b: Part) => {
    const kept = Number(!!tracks[a.t]!.was) + Number(!!tracks[b.t]!.was);
    return kept === 2 ? Math.min(apart, Math.max(0, b.at - a.at)) : kept ? apart : Math.max(apart, a.room, b.room);
  };
  const left = order.map(() => [] as number[]); // who runs left of it,
  const gaps = order.map(() => [] as number[]); // and how far away
  for (let j = 1; j < n; j++) {
    for (let i = 0; i < j; i++) if (beside(order[i]!, order[j]!)) left[j]!.push(i), gaps[j]!.push(gapOf(order[i]!, order[j]!));
  }
  const lo = new Float64Array(n);
  const hi = new Float64Array(n);
  const by = new Int32Array(n); // which of `left` keeps it from standing further left
  const loose = new Uint8Array(n);
  for (let i = 0; i < n; i++) loose[i] = Number(tracks[order[i]!.t]!.free);
  for (let i = 0; i < n; i++) {
    const s = order[i]!;
    lo[i] = loose[i] ? s.lo : s.at;
    hi[i] = loose[i] ? s.hi : s.at;
    by[i] = -1;
    left[i]!.forEach((k, x) => {
      const v = lo[k]! + gaps[i]![x]!;
      if (v > lo[i]!) [lo[i], by[i]] = [v, x];
    });
    if (lo[i]! <= hi[i]! + 1e-6) continue;
    // No room. The row of lines that press on it from the left, back to the one that cannot move:
    let first = i;
    let freed = -1;
    let count = 0;
    for (let k = i; ; k = left[k]![by[k]!]!) {
      if (!loose[k]) loose[k] = 1, (freed = k); // first those that were there have to make room
      first = k;
      if (by[k]! < 0) break;
      count++;
    }
    if (freed < 0) {
      // then all of them move closer.
      if (!count) continue;
      const each = Math.floor((hi[i]! - lo[first]!) / count);
      // Less than nothing: they stand on the wrong sides of each other. Rather that than a line through a body.
      for (let k = i; by[k]! >= 0; k = left[k]![by[k]!]!) gaps[k]![by[k]!] = each < 0 ? -Infinity : Math.min(gaps[k]![by[k]!]!, each);
      i = first - 1;
    } else i = freed - 1;
  }
  for (let i = n - 1; i >= 0; i--) left[i]!.forEach((k, x) => (hi[k] = Math.min(hi[k]!, hi[i]! - gaps[i]![x]!)));
  // From the left as far left as they like, and the same from the right: half way between, a bundle lies around its middle.
  const a = new Float64Array(n);
  const b = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    a[i] = b[i] = Math.min(hi[i]!, Math.max(lo[i]!, order[i]!.want));
    left[i]!.forEach((k, x) => (a[i] = Math.min(hi[i]!, Math.max(a[i]!, a[k]! + gaps[i]![x]!))));
  }
  for (let i = n - 1; i >= 0; i--) left[i]!.forEach((k, x) => (b[k] = Math.max(lo[k]!, Math.min(b[k]!, b[i]! - gaps[i]![x]!))));
  for (let i = 0; i < n; i++) if (loose[i]) order[i]!.at = Math.floor((a[i]! + b[i]!) / 2);
}
