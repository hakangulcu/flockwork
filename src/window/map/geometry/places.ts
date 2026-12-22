// Places that stay. What was there does not move because something comes, grows a little or goes: a newcomer takes free ground
// near the one who started it. Only what has no room any more steps aside, and only `tidy` puts all of it in order.
//
// Everything here is worked out for leaders above those they lead; for `right`, x and y are exchanged on the way in and out.
import type { Body, Ground, Move, Places, Rect, Size, Spot, Talk, Ties } from './types';

export const GROUND: Ground = { gap: 56, spare: 24, flow: 'down', aspect: 1.8 };

const NEAR = 0.01; // px: so much nearer is no fault
const nearer = (a: Rect, b: Rect, by: number) => a.x + a.w + by - NEAR > b.x && b.x + b.w + by - NEAR > a.x && a.y + a.h + by - NEAR > b.y && b.y + b.h + by - NEAR > a.y;

export function settle(bodies: readonly Body[], ties: Ties, before: Places = {}, ground: Partial<Ground> = {}): Places {
  return turned(bodies, before, ground, (all, was, g) => settled(all, ties, was, g));
}

// All of it in order again; the user's own places stay. `moves`: from where to where, for what changed.
export function tidy(bodies: readonly Body[], ties: Ties, before: Places = {}, ground: Partial<Ground> = {}): { places: Places; moves: Move[] } {
  const places = turned(bodies, before, ground, (all, was, g) => {
    const now = settled(all, ties, {}, g, was);
    if (all.some((b) => b.at)) return now;
    // Laid over what was there, so that most of it moves little.
    const both = all.filter((b) => was[b.id]);
    const middle = (of: (id: string) => number) => Math.round(both.map((b) => of(b.id)).sort((a, b) => a - b)[both.length >> 1] ?? 0);
    const dx = middle((id) => was[id]!.x + was[id]!.w / 2 - now[id]!.x - now[id]!.w / 2);
    const dy = middle((id) => was[id]!.y - now[id]!.y);
    return Object.fromEntries(Object.entries(now).map(([id, r]) => [id, { ...r, x: r.x + dx, y: r.y + dy }]));
  });
  const { order } = familyOf(bodies, ties);
  const moves = order.flatMap((id): Move[] => {
    const [from, to] = [before[id], places[id]!];
    return from && (from.x !== to.x || from.y !== to.y) ? [{ id, from, to }] : [];
  });
  return { places, moves };
}

const flip = <R extends Rect>(r: R): R => ({ ...r, x: r.y, y: r.x, w: r.h, h: r.w });
const flipAll = (all: Places): Places => Object.fromEntries(Object.entries(all).map(([id, r]) => [id, flip(r)]));

function turned(bodies: readonly Body[], before: Places, ground: Partial<Ground>, f: (all: readonly Body[], was: Places, g: Ground) => Places): Places {
  const g = { ...GROUND, ...ground };
  if (g.flow === 'down') return f(bodies, before, g);
  const all = bodies.map((b): Body => ({ id: b.id, w: b.h, h: b.w, ...(b.at && { at: { x: b.at.y, y: b.at.x } }) }));
  return flipAll(f(all, flipAll(before), { ...g, aspect: 1 / g.aspect }));
}

/* ---------- who belongs to whom ---------- */

interface Family {
  leader: Map<string, string>;
  led: Map<string, string[]>;
  order: string[]; // leaders before those they lead
}

// One leader each, the first that is named, and nobody leads their own leader.
function familyOf(bodies: readonly Body[], ties: Ties): Family {
  const here = new Set(bodies.map((b) => b.id));
  const leader = new Map<string, string>();
  const led = new Map<string, string[]>();
  for (const { from, to } of ties.leads) {
    if (!here.has(from) || !here.has(to) || leader.has(to)) continue;
    let up: string | undefined = from;
    while (up !== undefined && up !== to) up = leader.get(up);
    if (up === to) continue;
    leader.set(to, from);
    led.set(from, [...(led.get(from) ?? []), to]);
  }
  const order: string[] = [];
  const add = (id: string) => (order.push(id), led.get(id)?.forEach(add));
  for (const id of here) if (!leader.has(id)) add(id);
  return { leader, led, order };
}

/* ---------- free ground ---------- */

// The upper left corner wants to be at x and y, the more the higher the pull.
interface Pull extends Spot {
  px: number;
  py: number;
}
interface Wish {
  pulls: readonly Pull[];
  below: number; // not higher than this
  above: number; // and its lower edge not lower than this
}

// The best free place for something of this size, `rx` away from everything at its sides, and `ry` above and below. The cost of x and that of y do not depend on
// each other, so the first free place in the order of both is the best one of its row. Null: none between `below` and `above`.
function findGround({ w, h }: Size, { pulls, below, above }: Wish, taken: readonly Rect[], rx: number, ry: number): Rect | null {
  const costs = (at: number[], cost: (v: number) => number) => [...new Set(at)].map((v) => [v, cost(v)] as const).sort((a, b) => a[1] - b[1] || a[0] - b[0]);
  const xs = costs(
    [...pulls.map((p) => Math.round(p.x)), ...taken.flatMap((t) => [Math.ceil(t.x + t.w + rx), Math.floor(t.x - rx - w)])],
    (x) => pulls.reduce((sum, p) => sum + p.px * Math.abs(x - p.x), 0),
  );
  const ys = costs(
    [...pulls.map((p) => Math.round(p.y)), ...taken.flatMap((t) => [Math.ceil(t.y + t.h + ry), Math.floor(t.y - ry - h)]), ...[below, above - h].filter(Number.isFinite)],
    (y) => pulls.reduce((sum, p) => sum + p.py * Math.abs(y - p.y), 0),
  ).filter(([y]) => y >= below - NEAR && y + h <= above + NEAR);
  let best: Rect | null = null;
  let least = Infinity;
  for (const [y, cy] of ys) {
    if (cy >= least) break;
    const row = taken.filter((t) => t.y < y + h + ry - NEAR && y < t.y + t.h + ry - NEAR);
    for (const [x, cx] of xs) {
      if (cx + cy >= least) break;
      if (row.some((t) => t.x < x + w + rx - NEAR && x < t.x + t.w + rx - NEAR)) continue;
      [best, least] = [{ x, y, w, h }, cx + cy];
      break;
    }
  }
  return best;
}

/* ---------- all of it ---------- */

// A leader with all that it leads, as one piece.
interface Block extends Size {
  at: Map<string, Rect>; // seen from its corner
}

function settled(bodies: readonly Body[], ties: Ties, before: Places, g: Ground, order: Places = before): Places {
  const by = new Map(bodies.map((b) => [b.id, b]));
  const family = familyOf(bodies, ties);
  const { leader, led } = family;
  const talks = ties.talks.filter((t) => t.from !== t.to && by.has(t.from) && by.has(t.to));
  const room = g.gap + g.spare;
  const now = new Map<string, Rect>();
  const near = (r: Rect) => [...now.values()].some((o) => nearer(r, o, g.gap));

  // Who was there stays, the user's own places before all.
  for (const b of by.values()) if (b.at) now.set(b.id, { x: b.at.x, y: b.at.y, w: b.w, h: b.h });
  const stay = [...by.values()].filter((b) => !b.at && before[b.id]);
  const grew = (b: Body) => b.w > before[b.id]!.w || b.h > before[b.id]!.h;
  const others = stay.filter((b) => !grew(b));
  for (const b of stay.filter(grew)) {
    // It grows to the side where there is room.
    const o = before[b.id]!;
    const of = others.map((k) => ({ ...before[k.id]!, w: k.w, h: k.h }));
    const [dx, dy] = [b.w - o.w, b.h - o.h];
    const ways = [0, 0.5, 1].flatMap((i) => [0, 0.5, 1].map((j) => ({ x: Math.round(o.x - Math.max(0, dx) * i), y: Math.round(o.y - Math.max(0, dy) * j), w: b.w, h: b.h })));
    const free = ways.find((r) => !near(r) && !of.some((k) => nearer(r, k, g.gap))) ?? ways.find((r) => !near(r));
    if (free) now.set(b.id, free);
  }
  for (const b of others) {
    const r = { x: before[b.id]!.x, y: before[b.id]!.y, w: b.w, h: b.h };
    if (!near(r)) now.set(b.id, r);
  }

  // A place for one, or for a block of them: under its leader, over those it leads already, near those it talks with.
  const put = (w: number, h: number, at: ReadonlyMap<string, Rect>, home?: Rect) => {
    const pulls: Pull[] = [];
    let [below, above] = [-Infinity, Infinity];
    for (const [id, r] of at) {
      const up = now.get(leader.get(id) ?? '');
      if (up && (!home || home.y >= up.y + up.h)) {
        below = Math.max(below, Math.ceil(up.y + up.h + room - r.y));
        if (!home) pulls.push({ x: up.x + up.w / 2 - r.x - r.w / 2, y: up.y + up.h + room - r.y, px: 1, py: 1.2 });
      }
      for (const k of led.get(id) ?? []) {
        const d = now.get(k);
        if (!d || (home && home.y + home.h > d.y)) continue;
        above = Math.min(above, Math.floor(d.y - room - r.y - r.h + h));
        if (!home) pulls.push({ x: d.x + d.w / 2 - r.x - r.w / 2, y: d.y - room - r.y - r.h, px: 1, py: 1.2 });
      }
    }
    if (home) pulls.push({ x: home.x, y: home.y, px: 1, py: 1 });
    else {
      const most = Math.max(1, ...talks.map((t) => t.much ?? 1));
      for (const t of talks) {
        for (const [a, b] of [[t.from, t.to], [t.to, t.from]] as const) {
          const [r, o] = [at.get(a), now.get(b)];
          const much = 0.2 + (0.6 * (t.much ?? 1)) / most;
          if (r && o) pulls.push({ x: o.x + o.w / 2 - r.x - r.w / 2, y: o.y + o.h / 2 - r.y - r.h / 2, px: much / Math.max(1, g.aspect), py: much / Math.max(1, 1 / g.aspect) });
        }
      }
      // And all of it together, in the form of the window.
      const all = boundsOf([...now.values()]);
      pulls.push({ x: Math.round(all.x + all.w / 2 - w / 2), y: Math.round(all.y + all.h / 2 - h / 2), px: 0.1 / Math.sqrt(g.aspect), py: 0.1 * Math.sqrt(g.aspect) });
    }
    const taken = [...now.values()];
    const words = Math.max(room, ...talks.flatMap((t) => (!home && at.has(t.from) !== at.has(t.to) ? [t.room ?? 0] : [])));
    const [rx, ry] = g.flow === 'down' ? [words, room] : [room, words];
    const spot = findGround({ w, h }, { pulls, below, above }, taken, rx, ry) ?? findGround({ w, h }, { pulls, below, above: Infinity }, taken, rx, ry)!;
    for (const [id, r] of at) now.set(id, { ...r, x: spot.x + r.x, y: spot.y + r.y });
  };

  // Those who have no room any more step aside, no further than they must.
  for (const { id, w, h } of stay) if (!now.has(id)) put(w, h, new Map([[id, { x: 0, y: 0, w, h }]]), before[id]);

  // The newcomers: each with all it leads, the largest first, then who has most to do with those that stand already.
  const fresh = (id: string) => !now.has(id);
  const roots = family.order.filter((id) => fresh(id) && !(leader.has(id) && fresh(leader.get(id)!)));
  const free = new Set(family.order.filter(fresh));
  const rows = sideBySide(roots, led, free, talks, order);
  const blocks = roots.map((id) => ({ id, ...blockOf(id, by, rows, talks, g) }));
  const tied = (b: Block) => {
    let sum = 0;
    for (const t of talks) if ((b.at.has(t.from) && now.has(t.to)) || (b.at.has(t.to) && now.has(t.from))) sum += t.much ?? 1;
    for (const id of b.at.keys()) if (now.has(leader.get(id) ?? '') || led.get(id)?.some((k) => now.has(k))) sum += 1e6;
    return sum;
  };
  const left = blocks.map((b, i) => ({ b, i }));
  while (left.length) {
    let best = 0;
    let most: readonly [number, number] = [-1, -1];
    for (const [k, { b }] of left.entries()) {
      const much = [tied(b), b.w * b.h] as const;
      if (much[0] > most[0] || (much[0] === most[0] && much[1] > most[1])) [best, most] = [k, much];
    }
    const { b } = left.splice(best, 1)[0]!;
    put(b.w, b.h, b.at);
  }
  return Object.fromEntries(bodies.map((b) => [b.id, now.get(b.id)!]));
}

function boundsOf(all: readonly Rect[]): Rect {
  if (!all.length) return { x: 0, y: 0, w: 0, h: 0 };
  let [x, y, r, b] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const o of all) [x, y, r, b] = [Math.min(x, o.x), Math.min(y, o.y), Math.max(r, o.x + o.w), Math.max(b, o.y + o.h)];
  return { x, y, w: r - x, h: b - y };
}

// The leader over the middle, those it leads in as many rows as fill the window best.
function blockOf(id: string, by: ReadonlyMap<string, Body>, rows: ReadonlyMap<string, readonly string[]>, talks: readonly Talk[], g: Ground): Block {
  const { w, h } = by.get(id)!;
  const room = g.gap + g.spare;
  const row = (rows.get(id) ?? []).map((k) => blockOf(k, by, rows, talks, g));
  if (!row.length) return { w, h, at: new Map([[id, { x: 0, y: 0, w, h }]]) };
  // Between two who talk there is room for their words, where a line between them goes across.
  const words = (a: string, b: string) => Math.max(room, ...talks.flatMap((t) => ((t.from === a && t.to === b) || (t.from === b && t.to === a) ? [t.room ?? 0] : [])));
  const after = (a: Block, b: Block) => (g.flow === 'down' ? words(first(a), first(b)) : room);
  const wide = (r: readonly Block[]) => r.reduce((sum, b, i) => sum + Math.ceil(b.w) + (i ? after(r[i - 1]!, b) : 0), 0);
  const deep = g.flow === 'down' ? room : Math.max(...row.map((k) => words(id, first(k))));
  let best: { rows: Block[][]; w: number; h: number } | null = null;
  let least = Infinity;
  for (let n = 1; n <= Math.ceil(Math.sqrt(row.length)); n++) {
    const rows = inRows(row, n, room, wide(row));
    const size = { w: Math.max(w, ...rows.map((r) => wide(r))), h: h + rows.reduce((sum, r) => sum + deep + Math.max(...r.map((b) => b.h)), 0) };
    const cost = Math.max(size.w / g.aspect, size.h) * (1 + 0.08 * (n - 1));
    if (cost < least) [best, least] = [{ rows, ...size }, cost];
  }
  const at = new Map([[id, { x: Math.round((best!.w - w) / 2), y: 0, w, h }]]);
  let y = h + deep;
  for (const r of best!.rows) {
    let x = Math.round((best!.w - wide(r)) / 2);
    for (const [i, b] of r.entries()) {
      if (i) x += after(r[i - 1]!, b);
      for (const [k, o] of b.at) at.set(k, { ...o, x: x + o.x, y: y + o.y });
      x += Math.ceil(b.w);
    }
    y += Math.ceil(Math.max(...r.map((b) => b.h)) + deep);
  }
  const size = boundsOf([...at.values()]);
  return { w: size.w, h: size.h, at };
}

const first = (b: Block) => b.at.keys().next().value!; // the leader of all in it

// In `n` rows of about the same width, in their order.
function inRows(all: readonly Block[], n: number, room: number, long: number): Block[][] {
  const most = long / n;
  const rows: Block[][] = [[]];
  let x = 0;
  all.forEach((b, i) => {
    if (x + b.w / 2 > most * rows.length && rows.length < n && rows.at(-1)!.length && all.length - i >= 1) rows.push([]);
    rows.at(-1)!.push(b);
    x += b.w + room;
  });
  return rows;
}

// In which order those stand that someone leads: first as they stood, or came. Then they change places as long as those who
// talk come nearer to each other by it. From the top down, so that one who talks with somebody far to the left stands left.
function sideBySide(roots: readonly string[], led: ReadonlyMap<string, string[]>, free: ReadonlySet<string>, talks: readonly Talk[], order: Places): Map<string, string[]> {
  const rows = new Map<string, string[]>();
  const up = new Map<string, string>();
  const under = new Map<string, string[]>(); // all below one, and itself
  const place = new Map<string, number>(); // in its row
  const x = (id: string) => (order[id] ? order[id].x + order[id].w / 2 : Infinity);
  const collect = (id: string): string[] => {
    const kids = (led.get(id) ?? []).filter((k) => free.has(k)).map((k, i) => ({ k, i, x: x(k) }));
    const row = kids.sort((a, b) => (a.x === b.x ? a.i - b.i : a.x - b.x)).map(({ k }) => k);
    rows.set(id, row);
    row.forEach((k, i) => (up.set(k, id), place.set(k, i)));
    const all = [id, ...row.flatMap(collect)];
    under.set(id, all);
    return all;
  };
  roots.forEach(collect);
  const ties = new Map<string, { to: string; much: number }[]>();
  const tie = (from: string, to: string, much: number) => {
    const l = ties.get(from);
    if (l) l.push({ to, much });
    else ties.set(from, [{ to, much }]);
  };
  for (const t of talks) if (under.has(t.from) && under.has(t.to)) tie(t.from, t.to, t.much ?? 1), tie(t.to, t.from, t.much ?? 1);
  const line = (id: string) => {
    const l = [id];
    for (let at = up.get(id); at !== undefined; at = up.get(at)) l.push(at);
    return l.reverse();
  };
  // -1: `b` stands further left than `a`, where their lines of leaders part.
  const side = (a: string, b: string) => {
    const [p, q] = [line(a), line(b)];
    let i = 0;
    while (i < p.length && p[i] === q[i]) i++;
    return i && i < p.length && i < q.length ? Math.sign(place.get(q[i]!)! - place.get(p[i]!)!) : 0;
  };
  const arrange = (id: string): void => {
    const row = rows.get(id)!;
    const n = row.length;
    const where = new Map(row.flatMap((k, i) => under.get(k)!.map((m) => [m, i] as const)));
    const much = row.map(() => new Float64Array(n));
    const pull = new Float64Array(n); // to the right
    let any = false;
    for (const [m, i] of n > 1 ? where : []) {
      for (const t of ties.get(m) ?? []) {
        const j = where.get(t.to);
        if (j === i) continue;
        any = true;
        if (j !== undefined) much[i]![j]! += t.much;
        else pull[i]! += t.much * side(m, t.to);
      }
    }
    if (any) {
      const at = row.map((_, i) => i); // who stands there
      let changed = true;
      for (let pass = 0; changed && pass < 6; pass++) {
        changed = false;
        for (let i = 0; i < n; i++) {
          for (let j = i + 1; j < n; j++) {
            const [a, b] = [much[at[i]!]!, much[at[j]!]!];
            let gain = (pull[at[i]!]! - pull[at[j]!]!) * (j - i);
            for (let k = 0; k < n; k++) if (k !== i && k !== j) gain += (a[at[k]!]! - b[at[k]!]!) * (Math.abs(i - k) - Math.abs(j - k));
            if (gain <= 1e-9) continue;
            [at[i], at[j]] = [at[j]!, at[i]!];
            changed = true;
          }
        }
      }
      rows.set(id, at.map((i) => row[i]!));
      rows.get(id)!.forEach((k, i) => place.set(k, i));
    }
    rows.get(id)!.forEach(arrange);
  };
  roots.forEach(arrange);
  return rows;
}
