// The curves of the map: from a chat to its agents, from him to the leads and on to those they lead, between two that talk.
import { WINGS, ahead, calm, clamp, lerp, one, talkOf, wide, type Agent, type Chat, type Half, type Model, type Talk, type Trip } from './model';
import { width } from './text';
import { doing, talkRoom } from './world';
import { groundOf, type Track } from './tracks';
import { asIsle, inOneRow, nameGround } from './free';

export type Curve = [number, number, number, number, number, number, number, number]; // of Bézier: from, two hands, to
export const at = (p: Curve, u: number): [number, number] => {
  const v = 1 - u;
  const [a, b, c, d] = [v * v * v, 3 * v * v * u, 3 * v * u * u, u * u * u];
  return [a * p[0] + b * p[2] + c * p[4] + d * p[6], a * p[1] + b * p[3] + c * p[5] + d * p[7]];
};
const back = (s: Curve): Curve => [s[6], s[7], s[4], s[5], s[2], s[3], s[0], s[1]];
export const reversed = (l: readonly Curve[]): Curve[] => l.map(back).reverse();
export function part(s: Curve, u: number): Curve {
  const p = (i: number, j: number) => lerp(s[i]!, s[j]!, u);
  const [ax, ay, bx, by, cx, cy] = [p(0, 2), p(1, 3), p(2, 4), p(3, 5), p(4, 6), p(5, 7)];
  const [dx, dy, ex, ey] = [lerp(ax, bx, u), lerp(ay, by, u), lerp(bx, cx, u), lerp(by, cy, u)];
  return [s[0], s[1], ax, ay, dx, dy, lerp(dx, ex, u), lerp(dy, ey, u)];
}

// A card grows with its letters.
export const half = (m: Model): number => (wide(m, 'card-w') / 2) * m.Z;
export const hisX = (m: Model): number => m.hisX ?? m.him.x; // where he is drawn, and his lines start
export const hisY = (m: Model): number => m.hisY ?? m.him.y;
// Where his lines go to several chats: to more than three along a trunk.
export const forkX = (m: Model, x = hisX(m)): number => x + m.v['him-r'][0]! + (m.roots.length > 3 ? 44 : 0);
// Where a line comes in: the middle of its card, or higher when that is closed at the edge of the window.
export const lineY = (c: Chat): number => c.shut?.enter ?? c.y;
// Its upper edge, as it is seen: a line that comes from above ends there, and none begins beside it higher than that.
const upperOf = (c: Chat): number => c.opens ?? c.y - c.h! / 2;
export const winged = (m: Model, c: Chat, side: 'L' | 'R'): boolean => c.ext[side] > half(m) + 5;
// How far behind the middle of a chat the ground of those it leads begins. To one alone the line does not bend, so it stands closer.
export function reach(m: Model, q: Chat): number {
  const bare = half(m) + wide(m, 'kids-bare') * Math.max(1, m.Z / 1.25);
  return Math.max(q.ext.R + wide(m, 'kids-wing') * (ahead(q) > 1 ? 1 : 0.45), q.big && !winged(m, q, 'R') ? bare : lerp(bare, 0, q.open));
}

export function agentCurve(m: Model, a: Agent): Curve {
  if (a.up && a.chat.open > 0.5 && !calm(m, a.chat)) return [a.up.x, a.up.y, a.up.x + 2 * a.sg, lerp(a.up.y, a.y, 0.8), lerp(a.up.x, a.x, 0.2), a.y, a.x, a.y];
  const c = a.chat;
  const h = c.h ?? 0;
  const [x0, y0] = [c.x + lerp(half(m), a.sg * half(m), c.open), clamp(c.y + clamp((a.y - c.y) * 0.12, -h * 0.36, h * 0.36), (c.opens ?? -Infinity) + 8, c.shut?.enter ?? Infinity)];
  const d = a.x - x0;
  return [x0, y0, x0 + d * 0.62, y0, a.x - d * 0.55, a.y, a.x, a.y];
}

// A straight trunk and a bend. early: it bends at the start, so that words can stand on the level of the chat.
// x: the middle of what it goes to, cy: how high it comes in there. lead: whose line it is; null: his.
function fork(m: Model, px: number, py: number, x: number, cy: number, lead: Chat | null, early: boolean): Curve[] {
  const cl = x - half(m);
  const straight = (x0: number, y: number, x1: number): Curve => [x0, y, lerp(x0, x1, 0.33), y, lerp(x0, x1, 0.67), y, x1, y];
  if (Math.abs(cy - py) < 1) return [straight(px, py, cl)];
  if (early) {
    const q = px + Math.min(wide(m, 'fork'), (cl - px) * 0.85);
    return [[px, py, (px + q) / 2, py, (px + q) / 2, cy, q, cy], straight(q, cy, cl)];
  }
  // All of a row bend at the same place. One that stands farther right goes on at its own height, and not behind those before it.
  const first = Math.min(cl, ...(lead?.kids ?? []).filter((q) => !q.away && q.vis > 0.3).map((q) => q.x - half(m)), ...(lead?.jobs ?? []).filter((t) => t.vis > 0.3).map((t) => t.x - half(m)));
  const e = first > px + 20 ? first : cl;
  const f = e - Math.min(wide(m, 'fork'), (e - px) * 0.8);
  return [straight(px, py, f), [f, py, (f + e) / 2, py, (f + e) / 2, cy, e, cy], ...(cl - e > 1 ? [straight(e, cy, cl)] : [])];
}
// From him to several chats goes one trunk along all of them, with a branch to each.
function trunk(m: Model, c: Chat): Curve[] {
  const [px, py, cy] = [hisX(m) + m.v['him-r'][0]!, hisY(m), lineY(c)];
  const line = (x0: number, y0: number, x1: number, y1: number): Curve => [x0, y0, lerp(x0, x1, 0.33), lerp(y0, y1, 0.33), lerp(x0, x1, 0.67), lerp(y0, y1, 0.67), x1, y1];
  const cl = c.x - half(m);
  if (Math.abs(cy - py) < 1) return [line(px, py, cl, py)];
  const t = px + Math.min(44, (cl - px) / 3);
  const r = Math.min(22, Math.abs(cy - py) / 2, t - px);
  const s = cy > py ? 1 : -1;
  return [line(px, py, t - r, py), [t - r, py, t - r / 2, py, t, py + (s * r) / 2, t, py + s * r], line(t, py + s * r, t, cy - s * r), [t, cy - s * r, t, cy - (s * r) / 2, t + r / 2, cy, t + r, cy], line(t + r, cy, cl, cy)];
}
const straight = (x0: number, y0: number, x1: number, y1: number): Curve => [x0, y0, lerp(x0, x1, 0.33), lerp(y0, y1, 0.33), lerp(x0, x1, 0.67), lerp(y0, y1, 0.67), x1, y1];

type Pt = [x: number, y: number];
type Box = readonly [x0: number, y0: number, x1: number, y1: number];
const boxOf = (m: Model, q: Chat, more: number): Box => [q.x - half(m) - more, q.y - q.h! / 2 - more, q.x + half(m) + more, q.y + q.h! / 2 + more];
// With its agents, and what each team is for above them and below.
const wingsOf = (m: Model, q: Chat): Box => {
  const words = q.agents.length ? 76 : 4;
  // A long name can reach beyond the room of its wing.
  const [l, r] = WINGS.map((w) => Math.max(q.ext[w], ...(calm(m, q) ? [] : q.agents.filter((a) => a.side === w && !a.listed).map((a) => a.rx + 15 + Math.min(a.nw, width(m, a.name, one(m, 'type-words'), 600))))));
  return [q.x - l! - 4, q.y - q.U - words, q.x + r! + 4, q.y + q.D + words];
};

// Nothing hangs on that edge of its card: no list, no chat of another project.
const bare = (q: Chat, edge: Half): boolean => q.card[edge] <= Math.max(q.h!, q.kept) / 2 + 5;
const listOf = (m: Model, q: Chat): Box[] => (bare(q, 'dn') ? [] : [[q.x - half(m), q.y + q.h! / 2, q.x + half(m), q.y + q.card.dn]]);
// The list under its card, and the names on its wings above and below its own level: along that its lines go out.
const namesOf = (m: Model, q: Chat): Box[] => {
  const list = listOf(m, q);
  if (!q.agents.length || q.open <= 0.5) return list;
  const [l, t, r, d] = wingsOf(m, q);
  const names = WINGS.filter((w) => winged(m, q, w)).flatMap((w): Box[] => {
    const [x0, x1] = w === 'L' ? [l, q.x - half(m)] : [q.x + half(m), r];
    return [[x0, t, x1, lineY(q) - 8], [x0, q.y + 8, x1, d]];
  });
  return [...list, ...names];
};

// The dots of a closed wing, and the words that say how many they are.
const dotsOf = (m: Model, q: Chat): Box[] => {
  if (q.open > 0.5 || !q.foldW) return [];
  const [x, high] = [q.x + half(m), Math.max(9, q.foldH + 4)];
  return [[x + 34, q.y - high, Math.max(q.x + q.ext.R, x + q.foldW), q.y + (ahead(q) ? q.foldH + 26 : high)]];
};
// The ground of each large team, with its name: which of them shows words there changes with the news.
const teamsOf = (m: Model, q: Chat, from: number): Box[] =>
  q.parts.filter((p) => p.list.some((a) => a.app > 0.5 && !a.listed)).map((p) => {
    const near = Math.min(...p.list.map((a) => a.rx)) + from;
    const [x0, x1] = p.side === 'L' ? [q.x - q.ext.L, q.x - near] : [q.x + near, q.x + q.ext.R];
    const title = p.goesOn ? 0 : 50 * m.Z;
    return p.half === 'up' ? [x0, q.y - p.head - title - 9, x1, q.y - p.head + p.len! + 9] : [x0, q.y + p.head, x1, q.y + p.head + title + p.len! + 9];
  });
// All that a line goes around beside a card: the list, and each name only where it stands now, with what it does and the name of its
// team. Beside a short name a line may run.
// from: how far from the dot that begins; under 0: with the dot.
const eachOf = (m: Model, q: Chat, from = 10): Box[] => {
  if (q.open <= 0.5) return [...listOf(m, q), ...dotsOf(m, q)];
  if (calm(m, q)) return [...listOf(m, q), ...teamsOf(m, q, from)];
  const names = q.agents.filter((a) => !a.listed && a.app > 0.5 && a.w! > 0.5).map((a): Box => {
    const [side, sg] = a.side === 'L' ? (['L', -1] as const) : (['R', 1] as const);
    const team = a.head ? 62 : q.groups.length && a === q.up[side].at(-1) ? 38 : 0;
    const long = 20 + Math.min(a.nw, width(m, a.name, one(m, 'type-words'), 600));
    const end = doing(a) || team ? Math.max(long, q.ext[side] - sg * (a.x - q.x)) : long;
    const [x0, x1, high] = [a.x + sg * from, a.x + sg * end, a.hp! / 2];
    return [Math.min(x0, x1), a.y - high - team, Math.max(x0, x1), a.y + high];
  });
  return [...listOf(m, q), ...names];
};

const BEHIND = 5000; // so much longer may a way be that does not run behind something
interface Way {
  points: Pt[];
  cost: number;
}
// Both are asked for thousands of ways in a frame while something moves: no box is taken apart into names here.
function long(p: readonly Pt[]): number {
  let sum = 0;
  for (let i = 1; i < p.length; i++) sum += Math.abs(p[i]![0] - p[i - 1]![0]) + Math.abs(p[i]![1] - p[i - 1]![1]) + 60;
  return sum;
}
function meets(all: readonly Box[], [p, q]: Pt, [u, v]: Pt): Box[] {
  const [x1, x2, y1, y2] = [Math.min(p, u), Math.max(p, u), Math.min(q, v), Math.max(q, v)];
  return all.filter((o) => x1 < o[2] && x2 > o[0] && y1 < o[3] && y2 > o[1]);
}
const met = (all: readonly Box[], p: readonly Pt[]): Box[] => p.slice(1).flatMap((q, i) => meets(all, p[i]!, q));

// Where the lines run that were there before a talk: no piece of it lies on them. To cross them is allowed.
interface Runs {
  level: Box[];
  upright: Box[];
  slant: [x: number, y: number, u: number, v: number][]; // the pieces of bends, from and to
}
const none = (): Runs => ({ level: [], upright: [], slant: [] });
const [LIES, BESIDE, SHORT] = [3000, 12, 16]; // so much longer may a way be that does not; px to a line beside it; what may touch
function runsOf(way: readonly Curve[], to = none()): Runs {
  for (const s of way) {
    const n = [2, 4, 6].every((i) => Math.abs(s[i]! - s[0]) < 0.5) || [3, 5, 7].every((i) => Math.abs(s[i]! - s[1]) < 0.5) ? 1 : 16;
    if (n > 1 && Math.abs(s[6] - s[0]) + Math.abs(s[7] - s[1]) < 50 && Math.abs(s[2] - s[0]) < 50) continue; // a round corner
    let [x, y] = [s[0], s[1]];
    for (let i = 1; i <= n; i++) {
      const [u, v] = at(s, i / n);
      const [w, h] = [Math.abs(u - x), Math.abs(v - y)];
      if (w + h > 0.5 && Math.min(w, h) <= 0.3 * Math.max(w, h)) (w > h ? to.level : to.upright).push([Math.min(x, u), Math.min(y, v), Math.max(x, u), Math.max(y, v)]);
      if (n > 1) to.slant.push([x, y, u, v]);
      [x, y] = [u, v];
    }
  }
  return to;
}
// How much of it lies there.
function shared(all: Runs, { level, upright }: Runs): number {
  let sum = 0;
  for (const b of level) for (const o of all.level) if (b[1] < o[3] + BESIDE && b[3] > o[1] - BESIDE) sum += Math.max(0, Math.min(b[2], o[2]) - Math.max(b[0], o[0]));
  for (const b of upright) for (const o of all.upright) if (b[0] < o[2] + BESIDE && b[2] > o[0] - BESIDE) sum += Math.max(0, Math.min(b[3], o[3]) - Math.max(b[1], o[1]));
  return sum;
}
// The same between bends, whatever their direction.
function follows({ slant }: Runs, its: Runs): number {
  let sum = 0;
  for (const [x, y, u, v] of its.slant) {
    const long = Math.hypot(u - x, v - y);
    const near = (o: Runs['slant'][number]) => {
      const [dx, dy] = [o[2] - o[0], o[3] - o[1]];
      const other = Math.hypot(dx, dy);
      const [px, py] = [(x + u) / 2 - (o[0] + o[2]) / 2, (y + v) / 2 - (o[1] + o[3]) / 2];
      return Math.abs(px) + Math.abs(py) < BESIDE + long + other && Math.abs((u - x) * dy - (v - y) * dx) < 0.3 * long * other && Math.abs(px * dy - py * dx) < BESIDE * other && Math.abs(px * dx + py * dy) < ((long + other) / 2) * other;
    };
    if (slant.some(near)) sum += long;
  }
  return sum;
}
const isFree = (runs: Runs, way: readonly Curve[]): boolean => {
  const its = runsOf(way);
  return shared(runs, its) <= SHORT && follows(runs, its) <= SHORT;
};
function lies(all: Runs | undefined, p: readonly Pt[]): number {
  if (!all) return 0;
  const its = none();
  for (let i = 1; i < p.length; i++) {
    const [[x, y], [u, v]] = [p[i - 1]!, p[i]!];
    (Math.abs(u - x) > Math.abs(v - y) ? its.level : its.upright).push([Math.min(x, u), Math.min(y, v), Math.max(x, u), Math.max(y, v)]);
  }
  const sum = shared(all, its);
  return sum > SHORT ? LIES + Math.min(1000, sum) : 0;
}
// Where a talk leaves its card and comes in: beside the middle, there his line and those of the leads do. off: how far, on the side
// towards the other one, or below when both stand at one height.
function level(c: Chat, to: Chat, off: number): number {
  const down = Math.abs(lineY(to) - lineY(c)) < 40 || lineY(to) > lineY(c);
  return clamp(lineY(c) + (down ? off : -off), Math.min(lineY(c), upperOf(c) + 8), Math.max(lineY(c), (c.shut?.y1 ?? c.y + c.h! / 2) - 8));
}
const OFF = [[20, 20], [33, 20], [20, 33], [33, 33], [0, 20], [20, 0], [0, 0]] as const; // the first that is free

// Straight lines from point to point, with round corners.
function bent(all: readonly Pt[]): Curve[] {
  const p = all.filter((q, i) => !i || Math.abs(q[0] - all[i - 1]![0]) + Math.abs(q[1] - all[i - 1]![1]) > 0.5);
  const turns = p.filter((q, i) => !i || i === p.length - 1 || Math.abs((q[0] - p[i - 1]![0]) * (p[i + 1]![1] - q[1]) - (q[1] - p[i - 1]![1]) * (p[i + 1]![0] - q[0])) > 0.5);
  const out: Curve[] = [];
  let [x, y] = turns[0]!;
  for (let i = 1; i < turns.length; i++) {
    const [[px, py], [qx, qy], next] = [turns[i - 1]!, turns[i]!, turns[i + 1]];
    const long = Math.hypot(qx - px, qy - py);
    const far = next ? Math.hypot(next[0] - qx, next[1] - qy) : 0;
    const r = Math.min(22, long / 2, far / 2);
    const [ex, ey] = [qx - ((qx - px) / long) * r, qy - ((qy - py) / long) * r];
    out.push(straight(x, y, ex, ey));
    if (!next) break;
    [x, y] = [qx + ((next[0] - qx) / far) * r, qy + ((next[1] - qy) / far) * r];
    out.push([ex, ey, (ex + qx) / 2, (ey + qy) / 2, (x + qx) / 2, (y + qy) / 2, x, y]);
  }
  return out;
}

// To a chat that he moved. A line behind another card would come out of that one and say something untrue, and one through the
// names of agents makes them hard to read: the line gives way. The way beside the cards stays while it meets none of them; else
// the shortest of all that are free. To a chat that it leads no line goes out at the left: there the orders come in.
function around(m: Model, y0: number, c: Chat, from: Chat | null): Curve[] {
  return search(m, y0, lineY(c), c, from)[0];
}
// The same for a talk: the best of all places where it can leave and come in. The second is what it still meets.
function aside(m: Model, a: Chat, b: Chat, runs: Runs): [Curve[], number] {
  let best: [Curve[], number] = [[], Infinity];
  // Among all that stands on the map only when nothing near is free: that takes long.
  for (const far of [false, true])
    for (const [out, into] of far ? OFF.slice(0, 1) : OFF) {
      const found = search(m, level(a, b, out), level(b, a, into), b, a, runs, far);
      if (found[1] < best[1]) best = found;
      if (found[1] < LIES) return found;
    }
  return best;
}
function search(m: Model, y0: number, cy: number, c: Chat, from: Chat | null, runs?: Runs, far = true): [Curve[], number] {
  // A card counts twice among its wings and with its dots: behind it is worse than through its names.
  const stands = (q: Chat): Box[] => {
    const card = boxOf(m, q, 4);
    if (q.open > 0.5) return runs ? [card, ...eachOf(m, q, -10)] : [wingsOf(m, q), card];
    const dots = dotsOf(m, q)[0];
    const both = dots && ([card[0], Math.min(card[1], dots[1]), dots[2], Math.max(card[3], dots[3])] as const);
    return [...listOf(m, q), ...(both ? [both, card] : [card])];
  };
  const others = [...m.chats.filter((q) => q !== c && q !== from && q.vis > 0.3).flatMap(stands), ...jobsIn(m, c), ...(m.isles ? nameGround(m) : []), ...m.bunches.map((g): Box => [g.frame.x, g.frame.y + 6, g.frame.x + 2 * half(m), g.frame.y + m.head - 10])];
  const down = from && plumb(m, from, c, others);
  if (down && (!runs || isFree(runs, [down]))) return [[down], 0];
  const its = (q: Chat) => (runs ? eachOf(m, q, -10) : namesOf(m, q));
  const names = [...its(c), ...(from ? its(from) : [])];
  const way = beside(m, y0, cy, c, from, others, [], false, runs, far);
  if (way.cost < (runs ? LIES : BEHIND) && !met(names, way.points).length) return [bent(way.points), way.cost];
  const ways = [names.length ? beside(m, y0, cy, c, from, others, names, false, runs, far) : way];
  if (from) ways.push(...corners(m, from, c, y0, cy, [...others, ...names], runs));
  if (c.parent !== from) ways.push(beside(m, y0, cy, c, from, others, names, true, runs, far));
  const best = ways.reduce((p, q) => (q.cost < p.cost ? q : p));
  return [bent(best.points), best.cost];
}
// One stands over the other: straight from edge to edge, where there is room for what they say.
function plumb(m: Model, a: Chat, b: Chat, others: readonly Box[]): Curve | null {
  const [upper, lower] = a.y < b.y ? [a, b] : [b, a];
  const [x, y0, y1] = [Math.max(a.x, b.x) - half(m) + 34, upper.y + upper.h! / 2, lower.y - lower.h! / 2];
  const t = talkOf(m, a, b);
  if (x > Math.min(a.x, b.x) + half(m) - 34 || y1 - y0 < Math.max(28, t ? talkRoom(m, t) * 0.9 : 0)) return null;
  if (!bare(upper, 'dn') || !bare(lower, 'up') || met(others, [[x, y0], [x, y1]]).length) return null;
  return a === upper ? straight(x, y0, x, upperOf(b)) : straight(x, upperOf(a), x, y0);
}
// Around one corner: out at the lower or upper edge and in at the side, or out at the side and in at the edge, there also just
// behind the names.
function corners(m: Model, a: Chat, b: Chat, y0: number, y1: number, others: readonly Box[], runs?: Runs): Way[] {
  const H = half(m);
  const [s, d] = [b.x > a.x ? 1 : -1, b.y > a.y ? 1 : -1];
  const all = [...others, boxOf(m, a, -1), boxOf(m, b, -1)];
  const [xa, xb, ya, yb] = [a.x + s * (H - 34), b.x - s * (H - 34), d > 0 ? a.y + a.h! / 2 : upperOf(a), d > 0 ? upperOf(b) : b.y + b.h! / 2];
  const ways: Pt[][] = [];
  if (bare(a, d > 0 ? 'dn' : 'up') && d * (y1 - ya) > 30 && s * (b.x - s * H - xa) > 30) ways.push([[xa, ya], [xa, y1], [b.x - s * H, y1]]);
  if (bare(b, d > 0 ? 'up' : 'dn') && d * (yb - y0) > 30)
    for (const x of [xb, ...others.map(([l, , r]) => (s > 0 ? r + 13 : l - 13))]) if (Math.abs(x - b.x) <= H - 33 && s * (x - a.x) > H + 30) ways.push([[a.x + s * H, y0], [x, y0], [x, yb]]);
  return ways.map((points) => ({ points, cost: long(points) + BEHIND * met(all, points).length + lies(runs, points) }));
}
// Out at the side, along where no card stands, and in at its side. When that is taken it goes over or under what stands there,
// or in from above or below. off: out at the side that turns away from it.
function beside(m: Model, y0: number, cy: number, c: Chat, from: Chat | null, others: readonly Box[], names: readonly Box[], off = false, runs?: Runs, far = true): Way {
  const H = half(m);
  const [mid, wide1] = from ? [from.x, H] : [hisX(m), m.v['him-r'][0]!];
  // Where both stand below each other the line goes out and in at the right.
  const left = c.x + H < mid - wide1;
  const s = left === off ? 1 : -1;
  const same = off || (!left && c.x - H < mid + wide1 + 24);
  const a = mid + s * wide1;
  const b = c.x + (same ? s : -s) * H;
  const side = same ? s : -s; // of the chat where it comes in
  const all = [...others, ...names, boxOf(m, c, -1), ...(from ? [boxOf(m, from, -1)] : [])];
  const edge = s * Math.max(s * a, s * b);
  const last = Math.max(s * edge, ...names.map(([l, , r]) => s * (s > 0 ? r : l))); // where the names end
  const free = (x: number) => (same ? s * (x - edge) >= 28 && s * x <= last + 140 : s * (x - a) >= 14 && s * (b - x) >= 14);
  const first = same ? edge + s * 28 : from ? b - s * Math.min(wide(m, 'fork'), Math.abs(b - a) * 0.8) / 2 : a + Math.min(44, (b - a) / 3);
  const lanes = [...new Set([first, a + s * 17, ...[...others, ...names].flatMap(([l, , r]) => [l - 13, r + 13])].map(Math.round))].filter((x) => s * (x - a) >= 13);
  let [way, least]: [Pt[], number] = [[], Infinity];
  const take = (p: Pt[], lane: number) => {
    // First how long it is: most ways are out by that alone.
    let cost = Math.abs(lane - first) / 10 + long(p);
    for (let i = 1; i < p.length && cost < least; i++) cost += BEHIND * meets(all, p[i - 1]!, p[i]!).length;
    if (cost < least) cost += lies(runs, p);
    if (cost < least) [way, least] = [p, cost];
  };
  for (const t of [first, ...lanes]) if (t === first || free(t)) take([[a, y0], [t, y0], [t, cy], [b, cy]], t);
  const [top, foot] = [c.y - c.h! / 2, c.y + c.h! / 2];
  const hit = met(all, way);
  // On another line: beside that one, further out first.
  if (runs && !hit.length && least >= LIES) {
    const more = [...new Set(runs.upright.flatMap((o) => [o[0] - 13, o[2] + 13]).map(Math.round))].filter((x) => s * (x - a) >= 13 && (!same || s * (x - edge) >= 13));
    for (const t of more.toSorted((p, q) => Math.abs(p - first) - Math.abs(q - first)).slice(0, 40)) take([[a, y0], [t, y0], [t, cy], [b, cy]], t);
  }
  if (!hit.length && least < BEHIND) return { points: way, cost: least };
  const rows = (all: readonly Box[]) => [...new Set(all.flatMap(([, t, , d]) => [t - 8, d + 8, t - 17, d + 17]).map(Math.round))];
  const over = (t: number, row: number, way = side, end = c.x + way * H) => take([[a, y0], [t, y0], [t, row], [end + way * 17, row], [end + way * 17, cy], [end, cy]], t);
  const near = rows([[0, top, 0, foot], ...hit]);
  for (const t of lanes) {
    for (const row of near) over(t, row);
    for (const [row, edge] of [[top - 17, upperOf(c)], [foot + 17, foot]] as const) take([[a, y0], [t, y0], [t, row], [c.x - H + 34, row], [c.x - H + 34, edge]], t);
  }
  // Still behind something: over or under whatever stands on the map, and in at either side, also where a card stands close beside.
  if (far && least >= (runs ? LIES : BEHIND)) for (const t of [...lanes, a + s * 7].toSorted((p, q) => Math.abs(p - a) - Math.abs(q - a)).slice(0, 24)) for (const row of rows(others)) (over(t, row), over(t, row, -side));
  return { points: way, cost: least };
}

// The ground of all jobs, and not that of the one a line goes to.
const jobsIn = (m: Model, to: { id: string }): Box[] => m.jobs.filter((t) => t.id !== to.id && t.vis > 0.3).map((t) => groundOf(m, t));

// He put it there, or it came along with one that he put there.
export const elsewhere = (q: Chat): boolean => q.away || (!!q.parent && elsewhere(q.parent));

const untouched = (m: Model): boolean => !!m.isles || (!m.places.size && !m.bunches.length);

// The way of a lead's line as the app draws it, unless names or a card stand on it. Where he moved something it only gives way to that
// card, and to any other when it goes to a chat that came along with one that he moved.
function past(m: Model, way: Curve[], c: Chat, from: Chat | null): Curve[] {
  const now = known.get(m);
  if (now?.glides && !now.aside.has(c.id)) return way;
  now?.aside.delete(c.id);
  if (!runsInto(m, way, c, from, untouched(m) || elsewhere(c))) return way;
  now?.aside.add(c.id);
  return from ? around(m, lineY(from), c, from) : around(m, hisY(m), c, null);
}
// all: any card and its names, else only those of one that he moved.
function runsInto(m: Model, way: readonly Curve[], c: Chat, from: Chat | null, all: boolean): boolean {
  const there = m.chats.flatMap((q) => (q === c || q === from ? (q.open > 0.5 ? eachOf(m, q) : listOf(m, q)) : q.vis > 0.3 && (all || elsewhere(q)) ? [boxOf(m, q, 2), ...eachOf(m, q)] : []));
  if (m.jobs.length && all) there.push(...jobsIn(m, c));
  const behind = ([x, y]: Pt) => there.some(([l, t, r, d]) => x > l && x < r && y > t && y < d);
  return there.length > 0 && way.some((s) => {
    const n = Math.min(200, Math.ceil((Math.abs(s[6] - s[0]) + Math.abs(s[7] - s[1])) / 8));
    for (let i = 1; i < n; i++) if (behind(at(s, i / n))) return true;
    return false;
  });
}

// A way takes looking for. It is kept until something stands elsewhere. glides: the app puts the cards elsewhere, and on their way
// they only meet by chance: until they stand no other line goes aside than those that did before.
// before: the ways of where all stood just before. In each frame he is first put at his place and then to the edge (seat in edge.ts):
// a map that stands still goes to and fro between the two, and searches for neither again.
interface Known {
  at: string;
  ways: Map<string, Curve[]>;
  glides: boolean;
  aside: Set<string>;
  talks: boolean;
  before?: Known;
}
const known = new WeakMap<Model, Known>();
export function moved(m: Model): void {
  const glides = untouched(m) && (m.chats.some((c) => c.open > 0.02 && c.open < 0.98) || [m.him, ...(m.isles?.all.map((t) => t.him) ?? []), ...m.chats, ...m.jobs].some((o) => Math.abs(o.X - o.x) + Math.abs(o.Y - o.y) > 1));
  const at = [
    glides, m.him.x, m.him.y, m.hisY, ...(m.isles?.all.flatMap((t) => [t.him.x, t.him.y, t.roots.length]) ?? []),
    ...m.chats.flatMap((c) => [c.x, c.y, c.shut?.enter, c.opens, c.h, c.ext.L, c.ext.R, c.U, c.D, c.open > 0.5, c.vis > 0.3, c.away, bare(c, 'up'), bare(c, 'dn')]),
    ...m.chats.flatMap((c) => (c.open > 0.5 && !calm(m, c) ? c.agents.flatMap((a) => [a.name, !!doing(a), a.rx, a.ry, a.hp, a.app > 0.5, a.w! > 0.5, a.listed]) : [])),
    ...m.chats.flatMap((c) => (c.open > 0.5 && calm(m, c) ? c.parts.flatMap((p) => [p.head, p.len, p.list.some((a) => a.app > 0.5 && !a.listed)]) : [])),
    ...m.bunches.flatMap((g) => [g.frame.x, g.frame.y]),
    ...m.jobs.flatMap((t) => [t.id, t.x, t.y, t.vis > 0.3]),
    ...m.talks.keys(),
  ].join();
  const was = known.get(m);
  if (was?.at === at) return;
  const back: Known = was?.before?.at === at ? was.before : { at, ways: new Map(), glides, aside: was?.aside ?? new Set(), talks: false };
  known.set(m, back);
  if (was) [back.before, was.before] = [was, undefined];
}
export function kept(m: Model, id: string, find: () => Curve[]): Curve[] {
  const ways = known.get(m)?.ways;
  let way = ways?.get(id);
  if (!way) ways?.set(id, (way = find()));
  return way ?? find();
}

const isBend = (s: Curve): boolean => Math.abs(s[0] - s[6]) > 0.5 && Math.abs(s[1] - s[7]) > 0.5;
// Without what comes before it the line goes level to its card.
export const lastBend = (way: readonly Curve[]): number => Math.max(0, way.findLastIndex(isBend));
// What a chat has alone of its line begins at the bend where that leaves the trunk, or the line of another chat; so it can have more
// bends before the card. A line without a bend is all its own.
const owns = new WeakMap<readonly Curve[], number>(); // as long as the way itself is kept
export function ownFrom(m: Model, c: Chat, way: readonly Curve[]): number {
  let own = m.hisX === null ? owns.get(way) : undefined;
  if (own === undefined) {
    own = asIsle(m, c, () => findOwn(m, c, way));
    if (m.hisX === null) owns.set(way, own);
  }
  return own;
}
function findOwn(m: Model, c: Chat, way: readonly Curve[]): number {
  let own = lastBend(way);
  for (let i = own - 1; i >= 0; i--) {
    if (!isBend(way[i]!)) continue;
    if (way.slice(i + 1, own).some((s) => isShared(m, c, s))) break;
    own = i;
  }
  return own;
}
// Whether this level or upright piece of its line lies on the trunk or on the line of another chat. One that only crosses it does not.
function isShared(m: Model, c: Chat, s: Curve): boolean {
  if (!c.parent && m.roots.length > 3 && Math.abs(s[0] - s[6]) < 1 && Math.abs(s[0] - forkX(m)) < 2) return true;
  const long = Math.hypot(s[6] - s[0], s[7] - s[1]);
  if (long < 1) return false; // nothing stands between its two bends: one point that touches another line is no piece
  const n = Math.ceil(long / 3);
  const lines = [...m.chats.filter((q) => q !== c && (q.parent || q.his) && q.vis > 0.3).map((q) => () => leadCurves(m, q)), ...m.jobs.filter((t) => t.vis > 0.3).map((t) => () => jobCurves(m, t))];
  for (const line of lines) {
    const others = line().filter((o) => Math.min(o[0], o[6]) < Math.max(s[0], s[6]) + 3 && Math.max(o[0], o[6]) > Math.min(s[0], s[6]) - 3 && Math.min(o[1], o[7]) < Math.max(s[1], s[7]) + 3 && Math.max(o[1], o[7]) > Math.min(s[1], s[7]) - 3);
    if (!others.length) continue;
    for (let i = 0, run = 0; i <= n; i++) {
      const p = at(s, n ? i / n : 0);
      run = others.some((o) => touches(o, p)) ? run + 1 : 0;
      if (run > Math.min(4, n)) return true;
    }
  }
  return false;
}
function touches(s: Curve, [x, y]: Pt): boolean {
  const n = isBend(s) ? 12 : 1;
  let [a, b] = [s[0], s[1]];
  for (let i = 1; i <= n; i++) {
    const [p, q] = i === n ? [s[6], s[7]] : at(s, i / n);
    const [dx, dy] = [p - a, q - b];
    const u = clamp(((x - a) * dx + (y - b) * dy) / (dx * dx + dy * dy || 1), 0, 1);
    if (Math.hypot(a + u * dx - x, b + u * dy - y) < 2.5) return true;
    [a, b] = [p, q];
  }
  return false;
}
// While he slides along the left edge his lines change with each move of the map, and nobody keeps them.
export const leadCurves = (m: Model, c: Chat): Curve[] => (m.hisX !== null && !c.parent ? lead(m, c) : kept(m, c.id, () => asIsle(m, c, () => lead(m, c))));
function lead(m: Model, c: Chat): Curve[] {
  const x = hisX(m) + m.v['him-r'][0]!;
  const [p, y] = [c.parent, c.parent ? lineY(c.parent) : hisY(m)];
  if (c.away) return around(m, y, c, p);
  return past(m, p ? fork(m, p.x + half(m), y, c.x, lineY(c), p, false) : m.roots.length > 3 ? trunk(m, c) : fork(m, x, y, c.x, lineY(c), null, true), c, p);
}
// The line to a job comes in where its own line begins. It goes around what stands in its way, as that to a card does.
// To the small card that stands for a chat of another task (focus.ts).
export function smallWay(m: Model, here: Chat, { id, dx, dy, direct, corner }: { id: string; dx: number; dy: number; direct: boolean; corner: boolean }, high: number): Curve[] {
  const H = half(m);
  return kept(m, `small ${id} ${here.id} ${Math.round(dx)} ${Math.round(dy)}`, () => {
    const [x0, x1, y] = [here.x + H, here.x + dx - H, here.y + dy];
    if (corner) {
      const [x, down, r] = [x0 - 20, Math.sign(dy), 14];
      return [straight(x, here.y + (down * here.h!) / 2, x, y - down * r), [x, y - down * r, x, y - (down * r) / 2, x + r / 2, y, x + r, y], straight(x + r, y, x1, y)];
    }
    if (direct && Math.abs(dx) < 1) return [straight(here.x - H + 34, here.y + (Math.sign(dy) * here.h!) / 2, here.x - H + 34, y - (Math.sign(dy) * high) / 2)];
    if (direct) {
      const d = (x1 - x0) / 2;
      return [[x0, lineY(here), x0 + d, lineY(here), x1 - d, y, x1, y]];
    }
    const end = { id: `small ${id}`, parent: null, away: true, x: here.x + dx, y, vis: 1, h: high, kept: 0, card: { up: high / 2, dn: high / 2 }, U: high / 2, D: high / 2, ext: { L: H, R: H }, open: 0, foldW: 0, foldH: 0, kids: [], jobs: [], agents: [], shut: null, opens: null, bow: { L: H, R: H } } as unknown as Chat;
    return talk(m, here, end, none());
  });
}
export const jobCurves = (m: Model, t: Track): Curve[] => kept(m, t.id, () => past(m, fork(m, t.lead.x + half(m), lineY(t.lead), t.x, t.y, t.lead, false), asEnd(m, t), t.lead));
// So it is an end of a line: as wide as a card, and as high as the line.
function asEnd(m: Model, { id, lead, x, y, vis }: Track): Chat {
  const H = half(m);
  return { id, parent: lead, away: false, x, y, vis, h: 4, kept: 0, card: { up: 2, dn: 2 }, U: 2, D: 2, ext: { L: H, R: H }, open: 0, foldW: 0, foldH: 0, kids: [], jobs: [], agents: [], shut: null, opens: null } as unknown as Chat;
}

export function talkCurves(m: Model, a: Chat, b: Chat): Curve[] {
  if (a.parent === b) return reversed(leadCurves(m, a));
  if (b.parent === a) return leadCurves(m, b);
  // Who wrote last changes nothing about the way.
  if (a.id > b.id) return reversed(talkCurves(m, b, a));
  const now = known.get(m);
  if (now && !now.talks) for (const [key, way] of talkWays(m)) now.ways.set(key, way);
  if (now) now.talks = true;
  return now?.ways.get(`${a.id}|${b.id}`) ?? talkWays(m).get(`${a.id}|${b.id}`) ?? talk(m, a, b, none());
}
// All talks, by when each began: one after the other they keep off the lines that are there, and no new message changes that.
function talkWays(m: Model): Map<string, Curve[]> {
  const out = new Map<string, Curve[]>();
  const runs = none();
  for (const c of m.chats) if ((c.parent || c.his) && c.vis > 0.3) runsOf(leadCurves(m, c), runs);
  for (const t of m.jobs) if (t.vis > 0.3) runsOf(jobCurves(m, t), runs);
  const began = (t: Talk) => t.list[0]?.at ?? t.last;
  for (const t of [...m.talks.values()].sort((p, q) => began(p) - began(q) || (p.key < q.key ? -1 : 1))) {
    if (t.a.parent === t.b || t.b.parent === t.a) continue;
    const [a, b] = t.a.id < t.b.id ? [t.a, t.b] : [t.b, t.a];
    const way = talk(m, a, b, runs);
    out.set(t.key, way);
    if (a.vis > 0.3 && b.vis > 0.3) runsOf(way, runs);
  }
  return out;
}
// As the app draws it when that way is free.
function talk(m: Model, a: Chat, b: Chat, runs: Runs): Curve[] {
  const [id, now] = [`${a.id}|${b.id}`, known.get(m)];
  const row = inOneRow(m, a, b);
  const next = Math.abs(row.indexOf(a) - row.indexOf(b)) === 1;
  const own = inLine(m, a, b) || !(a.away || b.away || next) ? OFF.map((off) => direct(m, a, b, off)) : [];
  if (own.length && now?.glides && !now.aside.has(id)) return own[0]!;
  now?.aside.delete(id);
  let clear: Curve[] | null = null; // of names and cards
  for (const way of own) {
    if (runsInto(m, way, b, a, true)) continue;
    if (isFree(runs, way)) return way;
    clear ??= way;
  }
  now?.aside.add(id);
  const [way, cost] = aside(m, a, b, runs);
  return cost >= LIES && clear ? clear : way;
}
function direct(m: Model, a: Chat, b: Chat, off: readonly [number, number]): Curve[] {
  if (inLine(m, a, b)) {
    const x = a.x - half(m) + 34;
    return [b.y > a.y ? straight(x, a.y + a.h! / 2, x, upperOf(b)) : straight(x, upperOf(a), x, b.y + b.h! / 2)];
  }
  const row = inOneRow(m, a, b);
  return betweenTwo(m, a, b, Math.abs(row.indexOf(a) - row.indexOf(b)), off);
}
// One stands exactly below the other, nobody between them, and there is room for what they say also where he put one of them.
export function inLine(m: Model, a: Chat, b: Chat): boolean {
  const H = half(m);
  const t = talkOf(m, a, b);
  if (Math.abs(a.x - b.x) > 1) return false;
  if ((a.away || b.away) && Math.abs(a.y - b.y) - (a.h! + b.h!) / 2 < (t ? talkRoom(m, t) * 0.9 : 0)) return false;
  return !m.chats.some((q) => q !== a && q !== b && q.vis > 0.3 && Math.abs(q.x - a.x) < 2 * H && (q.y - a.y) * (q.y - b.y) < 0);
}
// apart: how many steps in their row; 0: they are not in one.
function betweenTwo(m: Model, a: Chat, b: Chat, apart: number, [out, into]: readonly [number, number]): Curve[] {
  const H = half(m);
  if (Math.abs(a.x - b.x) < 40) {
    const s = winged(m, a, 'R') || winged(m, b, 'R') ? -1 : 1;
    const [x0, x1, q] = [a.x + s * H, b.x + s * H, 60 + apart * 16];
    const [y0, y1] = [level(a, b, out || 20), level(b, a, into || 20)];
    return [[x0, y0, x0 + s * q, y0, x1 + s * q, y1, x1, y1]];
  }
  const s = b.x > a.x ? 1 : -1;
  const [x0, x1] = [a.x + s * H, b.x - s * H];
  const [y0, y1] = [level(a, b, out), level(b, a, into)];
  return [[x0, y0, lerp(x0, x1, 0.5), y0, lerp(x0, x1, 0.5), y1, x1, y1]];
}

// The way of what is on its way.
export function tripCurves(m: Model, p: Trip['path']): Curve[] {
  if ('result' in p) return [back(agentCurve(m, p.result)), ...(p.result.up && !calm(m, p.result.chat) ? [back(agentCurve(m, p.result.up))] : [])];
  if ('order' in p) return leadCurves(m, p.order);
  if ('back' in p) return reversed(leadCurves(m, p.back));
  const t = talkOf(m, p.from, p.to);
  const l = t ? talkCurves(m, t.a, t.b) : talkCurves(m, p.from, p.to);
  return !t || t.a === p.from ? l : reversed(l);
}
