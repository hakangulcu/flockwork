// The arithmetic of a map that the user arranges: the frames of groups, making room, and how far the map can be moved. Pure,
// in px of the map at full size. `rem` is the size of the text: the space between things grows with it.
//
// Nothing ever lies over something else. What the user put down stays there, and what is in its way steps aside, by the
// shortest way and no further than it must; a group does so as a whole.
import type { Rect, Room, View } from './layout';

export interface Spot {
  x: number;
  y: number;
}
export interface Area extends Rect {
  id: string;
  group: string | null;
}
export interface Group {
  id: string;
  at: Spot | null; // while it is empty
}

const GAP = 1.6; // between areas, and between them and the frame of a group. This and the next ones in rem
const SIDE = 1.1; // from the frame of a group to its tasks
const HEAD = 2.8; // the same above them, where its name is
const EMPTY = { w: 24, h: 12 };
const TITLE = 2; // how far down the middle of a task's title is, at the most
const SIGHT = 8; // so much of the work stays in sight
const NEAR = 0.5; // px: so much nearer than the gap is no fault

/* ---------- groups ---------- */

export function frameOf(group: Group, areas: readonly Area[], rem: number): Rect {
  const own = areas.filter((a) => a.group === group.id);
  if (!own.length) return { ...(group.at ?? { x: 0, y: 0 }), w: EMPTY.w * rem, h: EMPTY.h * rem };
  const b = around(own);
  return { x: b.x - SIDE * rem, y: b.y - HEAD * rem, w: b.w + 2 * SIDE * rem, h: b.h + (HEAD + SIDE) * rem };
}

// The group that a task held by the pointer would come into: the middle of its title is in the frame. The frames are those
// without that task, so that it can leave its own.
export function groupUnder(task: Rect, frames: ReadonlyMap<string, Rect>, rem: number): string | null {
  const [x, y] = [task.x + task.w / 2, task.y + Math.min(TITLE * rem, task.h / 2)];
  return [...frames].find(([, f]) => x > f.x && x < f.x + f.w && y > f.y && y < f.y + f.h)?.[0] ?? null;
}

/* ---------- making room ---------- */

export interface Moved {
  areas: Record<string, Spot>;
  groups: Record<string, Spot>; // empty ones
}

// Where all that has to step aside goes. `first`: the area or group that was put down, which stays; without one, after a
// card grew, what is higher up stays. First the tasks of each group make room for each other, then the groups and the areas
// outside them.
export function makeRoom(areas: readonly Area[], groups: readonly Group[], rem: number, first: string | null = null): Moved {
  const moved: Moved = { areas: {}, groups: {} };
  const now = new Map(areas.map((a) => [a.id, { ...a, group: groups.some((g) => g.id === a.group) ? a.group : null }]));
  const inside = (id: string | null) => [...now.values()].filter((a) => a.group === id);
  const move = (id: string, { x, y }: Spot) => {
    now.set(id, { ...now.get(id)!, x, y });
    moved.areas[id] = { x, y };
  };

  for (const g of groups) for (const [id, to] of apart(inside(g.id), GAP * rem, first)) move(id, to);
  const units = [...groups.map((g) => ({ id: g.id, ...frameOf(g, [...now.values()], rem) })), ...inside(null)];
  const holder = (first && now.get(first)?.group) ?? first;
  for (const [id, to] of apart(units, GAP * rem, holder)) {
    const from = units.find((u) => u.id === id)!;
    if (now.has(id)) move(id, to);
    else if (!inside(id).length) moved.groups[id] = to;
    else for (const a of inside(id)) move(a.id, { x: a.x + to.x - from.x, y: a.y + to.y - from.y });
  }
  return moved;
}

// The boxes that have to move, and where to. Each is placed once, so this ends: what lies over a placed one goes to the
// nearest free place, and may there push away one that is not placed yet.
function apart(boxes: readonly (Rect & { id: string })[], gap: number, first: string | null): Map<string, Spot> {
  const left = [...boxes].sort((a, b) => Number(b.id === first) - Number(a.id === first) || a.y - b.y || a.x - b.x);
  const placed: Rect[] = [];
  const out = new Map<string, Spot>();
  while (left.length) {
    const hit = left.findIndex((l) => placed.some((p) => over(l, p, gap)));
    const box = left.splice(Math.max(0, hit), 1)[0]!;
    const to = hit < 0 ? box : freeSpot(box, placed, gap);
    if (to !== box) out.set(box.id, to);
    placed.push({ ...box, x: to.x, y: to.y });
  }
  return out;
}

// The free place nearest to a box that lies over something: there it is just the gap away from one or two others.
function freeSpot(box: Rect, taken: readonly Rect[], gap: number): Spot {
  const xs = [box.x, ...taken.flatMap((t) => [t.x + t.w + gap, t.x - gap - box.w])];
  const ys = [box.y, ...taken.flatMap((t) => [t.y + t.h + gap, t.y - gap - box.h])];
  let best: Spot | null = null;
  let least = Infinity;
  for (const y of ys) {
    for (const x of xs) {
      const far = Math.abs(x - box.x) + Math.abs(y - box.y);
      if (far < least && !taken.some((t) => over({ ...box, x, y }, t, gap))) [best, least] = [{ x, y }, far];
    }
  }
  return best!; // beside all of them there is always room
}

const over = (a: Rect, b: Rect, gap: number) => a.x + a.w + gap - NEAR > b.x && b.x + b.w + gap - NEAR > a.x && a.y + a.h + gap - NEAR > b.y && b.y + b.h + gap - NEAR > a.y;

/* ---------- what is new ---------- */

// A place for a task or a group that has none, where it covers nothing: of all places beside or below something, the one
// with which all of the map shows the largest in this window (no larger than full size), the highest of these and then the
// one furthest left.
export function newSpot(size: { w: number; h: number }, taken: readonly Rect[], room: Room, rem: number): Spot {
  if (!taken.length) return { x: 0, y: 0 };
  const gap = GAP * rem;
  const map = around(taken);
  const xs = [...new Set(taken.flatMap((t) => [t.x, t.x + t.w + gap]))].sort((a, b) => a - b);
  const ys = [...new Set(taken.flatMap((t) => [t.y, t.y + t.h + gap]))].sort((a, b) => a - b);
  let best: Spot | null = null;
  let most = 0;
  for (const y of ys) {
    for (const x of xs) {
      const box = { x, y, ...size };
      const all = around([map, box]);
      const scale = Math.min(1, room.width / all.w, room.height / all.h);
      if ((!best || scale > most + 1e-6) && !taken.some((t) => over(box, t, gap))) [best, most] = [{ x, y }, scale];
    }
  }
  return best!; // below the lowest one there is always room
}

/* ---------- moving the map ---------- */

// Any way the user likes, as long as a corner of the work stays in sight: of an area, not of the empty space between.
export function keepInSight(v: View, things: readonly Rect[], room: Room, rem: number): View {
  const [ex, ey] = [Math.min(SIGHT * rem, room.width / 2), Math.min(SIGHT * rem, room.height / 2)];
  let best = v;
  let least = Infinity;
  for (const t of things) {
    const tx = Math.min(room.width - ex - t.x * v.scale, Math.max(ex - (t.x + t.w) * v.scale, v.tx));
    const ty = Math.min(room.height - ey - t.y * v.scale, Math.max(ey - (t.y + t.h) * v.scale, v.ty));
    const far = Math.hypot(tx - v.tx, ty - v.ty);
    if (far < least) [best, least] = [{ ...v, tx, ty }, far];
  }
  return best;
}

function around(rects: readonly Rect[]): Rect {
  const [x, y] = [Math.min(...rects.map((r) => r.x)), Math.min(...rects.map((r) => r.y))];
  return { x, y, w: Math.max(...rects.map((r) => r.x + r.w)) - x, h: Math.max(...rects.map((r) => r.y + r.h)) - y };
}
