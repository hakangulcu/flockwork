// The arithmetic of a map that the user arranges: what one act of theirs moves, how it is taken back, and how far the map can
// be moved. Pure, in px of the map at full size; the engine keeps places in rem.
//
// What the user puts down stays there, and what is in its way steps aside, by the shortest way and no further than it must;
// a group does so as a whole. With the first act all of the map becomes the user's: everything stays where they saw it.
import { isChat, type Arrange } from '../../shared/arranged';
import type { Id, Place, Project, Task } from '../../shared/protocol';
import { CLOSE, GAP, GROUP, LANE, PAD, bounds, frameOf, type Arranged, type Board, type MapArea, type Rect } from './layout';
import type { Room, View } from './view';

export interface Spot {
  x: number;
  y: number;
}

export const REM = 14; // px: the map is laid out for text of this size
const SIGHT = 112; // px on the screen: so much of the work stays in sight
const NEAR = 0.5; // px: so much nearer is no fault

const px = ({ x, y }: Place): Spot => ({ x: x * REM, y: y * REM });
const rem = (of: Record<string, Spot | null>): Record<string, Place | null> => Object.fromEntries(Object.entries(of).map(([k, p]) => [k, p && { x: p.x / REM, y: p.y / REM }]));

// As layout.ts takes it. `tasks`: those that the map shows.
export function arrangedOf(project: Project, tasks: readonly Task[]): Required<Arranged> {
  const chats = new Set(Object.values(project.inGroup ?? {}));
  const groups = (project.groups ?? []).filter((g) => !chats.has(g.id) || tasks.some((t) => t.groupId === g.id)); // one with chats only shows on the painted map
  const places = [...Object.entries(project.places ?? {}).filter(([k]) => !isChat(k)), ...groups.flatMap((g): [string, Place][] => (g.at ? [[g.id, g.at]] : []))];
  return { groups: groups.map((g) => ({ id: g.id, name: g.name, tasks: tasks.filter((t) => t.groupId === g.id).map((t) => t.id) })), placed: Object.fromEntries(places.map(([k, p]) => [k, px(p)])) };
}

/* ---------- groups ---------- */

const inGroup = (b: Board, key: string) => b.groups.find((g) => g.tasks.includes(key));
const areasIn = (b: Board, keys: readonly string[]) => b.areas.filter((a) => keys.includes(a.key));

// The frames while a task is held: its own one stands around the others, or stays as it was when there is none.
export const framesWithout = (b: Board, key: string): Map<string, Rect> =>
  new Map(
    b.groups.map((g) => {
      const others = areasIn(b, g.tasks.filter((k) => k !== key));
      return [g.id, others.length < g.tasks.length && others.length ? frameOf(others) : { x: g.x, y: g.y, w: g.w, h: g.h }];
    }),
  );

// The group that a held task comes into: the pointer is in its frame, or the middle of the task's title.
export function groupUnder(task: Rect, pointer: Spot, frames: ReadonlyMap<string, Rect>): string | null {
  const title = { x: task.x + task.w / 2, y: task.y + Math.min(PAD + 12, task.h / 2) };
  for (const p of [pointer, title]) for (const [id, f] of frames) if (p.x > f.x && p.x < f.x + f.w && p.y > f.y && p.y < f.y + f.h) return id;
  return null;
}

// Where a task goes that comes into a group, or leaves it, without being dragged: beside or below the ones in it, and to the
// nearest free place outside.
export function wayInto(b: Board, id: string, key: string): Spot {
  const g = b.groups.find((x) => x.id === id)!;
  const own = areasIn(b, g.tasks.filter((k) => k !== key));
  if (!own.length) return { x: g.x + GROUP.pad, y: g.y + GROUP.head };
  const task = b.areas.find((a) => a.key === key)!;
  const { x, y, w, h } = bounds(own);
  return w + GAP + task.w > 2 * (h + LANE + task.h) ? { x, y: y + h + LANE } : { x: x + w + GAP, y };
}
export function wayOut(b: Board, key: string): Spot {
  const grouped = new Set(b.groups.flatMap((g) => g.tasks));
  return freeSpot(b.areas.find((a) => a.key === key)!, [...framesWithout(b, key).values(), ...b.areas.filter((a) => a.key !== key && !grouped.has(a.key))]);
}

/* ---------- one act of the user ---------- */

// Puts an area down at a place, in a group or in none, or a group with all that is in it. `b`: the map as it shows, `placed`:
// what the user placed before. Returns what the engine has to know, or null when that is not on the map any more.
export function putDown(b: Board, placed: Readonly<Record<string, Spot>>, id: string, to: Spot, group: string | null = null): Arrange | null {
  const whole = b.groups.find((g) => g.id === id);
  const area = b.areas.find((a) => a.key === id);
  if (!whole && !area) return null;
  const was = area && inGroup(b, id);
  const groupOf = new Map(b.groups.flatMap((g) => g.tasks.map((k) => [k, g.id] as const)));
  if (group) groupOf.set(id, group);
  else if (area) groupOf.delete(id);

  // The folded areas that the user never placed stay the app's: it finds them another place.
  const now = new Map(b.areas.filter((a) => a.key === id || !a.slim || placed[a.key] || groupOf.has(a.key)).map((a) => [a.key, { id: a.key, x: a.x, y: a.y, w: a.w, h: a.h }]));
  const corner = new Map(b.groups.map((g): [string, Spot] => [g.id, { x: g.x, y: g.y }])); // of the frames of empty ones
  const move = (key: string, dx: number, dy: number) => {
    if (corner.has(key)) corner.set(key, { x: corner.get(key)!.x + dx, y: corner.get(key)!.y + dy });
    for (const [k, a] of now) if (k === key || groupOf.get(k) === key) now.set(k, { ...a, x: a.x + dx, y: a.y + dy });
  };
  const start = whole ?? area!;
  move(id, to.x - start.x, to.y - start.y);

  const inside = (g: string) => [...now.values()].filter((a) => groupOf.get(a.id) === g);
  for (const g of b.groups) for (const [k, dx, dy] of apart(inside(g.id), id)) move(k, dx, dy);
  const frames = b.groups.map((g) => ({ id: g.id, ...(inside(g.id).length ? frameOf(inside(g.id)) : { ...corner.get(g.id)!, w: GROUP.w, h: GROUP.h }) }));
  for (const [k, dx, dy] of apart([...frames, ...[...now.values()].filter((a) => !groupOf.has(a.id))], group ?? id)) move(k, dx, dy);

  // One that the user placed and that something else pushed for a while goes back there later, unless that is taken now.
  const shown = new Map(b.areas.map((a) => [a.key, a]));
  const moved = [...now.values()].filter((a) => a.x !== shown.get(a.id)!.x || a.y !== shown.get(a.id)!.y);
  const keeps = (a: Rect & { id: string }) => !!placed[a.id] && !moved.includes(a) && !moved.some((m) => tooNear(m, { ...a, ...placed[a.id]! }));
  const empty = b.groups.filter((g) => !inside(g.id).length);
  return {
    places: rem(Object.fromEntries([...now.values()].filter((a) => a.id === id || !keeps(a)).map((a) => [a.id, { x: a.x, y: a.y }]))),
    groups: rem(Object.fromEntries(empty.map((g) => [g.id, corner.get(g.id)!]))),
    tasks: area && (was?.id ?? null) !== group ? { [id]: group } : {},
  };
}

/* ---------- taking it back ---------- */

// How the user has the map: what an act changes of it, and only that, is taken back.
export interface Stand {
  places: Record<string, Place | null>;
  tasks: Record<Id, Id | null>; // the group each is in
  groups: Record<Id, { name: string; at: Place | null } | null>;
}
export const standOf = (project: Project, tasks: readonly Task[]): Stand => ({
  places: { ...project.places },
  tasks: { ...Object.fromEntries(tasks.map((t) => [t.id, t.groupId ?? null])), ...project.inGroup }, // and chats outside a task
  groups: Object.fromEntries((project.groups ?? []).map((g) => [g.id, { name: g.name, at: g.at }])),
});
export interface Change {
  was: Stand;
  is: Stand;
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

// Takes changes back, the newest first, on the map as it is now. What something else changed since stays as it is: a place, a
// group or its name is only given back while it is the one that the act left. Null: nothing of them is left.
export function takeBack(changes: readonly Change[], project: Project, tasks: readonly Task[]): Arrange | null {
  const from = standOf(project, tasks);
  const to = structuredClone(from);
  for (const { was, is } of changes.toReversed()) {
    for (const [k, p] of changed(was.places, is.places)) if (same(to.places[k] ?? null, is.places[k] ?? null)) to.places[k] = p;
    for (const [k, g] of changed(was.groups, is.groups)) {
      const [now, old] = [to.groups[k] ?? null, is.groups[k] ?? null];
      if (!g || !now) {
        if (g && !old) to.groups[k] = { ...g }; // it had gone
      } else if (old) to.groups[k] = { name: now.name === old.name ? g.name : now.name, at: same(now.at, old.at) ? g.at : now.at };
    }
    for (const [k, g] of changed(was.tasks, is.tasks)) if ((k in to.tasks || isChat(k)) && (to.tasks[k] ?? null) === (is.tasks[k] ?? null) && (!g || to.groups[g])) to.tasks[k] = g;
  }
  const known = (k: string) => k in from.tasks || isChat(k) || k.endsWith(`:${project.id}`);
  const groups = changed(to.groups, from.groups).flatMap(([k, g]) => (g ? [[k, g] as const] : []));
  const left = changed(to.tasks, from.tasks).flatMap(([k]) => (from.tasks[k] && to.groups[from.tasks[k]!] ? [from.tasks[k]!] : [])); // their frames go back, too
  const act: Arrange = {
    places: Object.fromEntries(changed(to.places, from.places).filter(([k]) => known(k))),
    tasks: Object.fromEntries(changed(to.tasks, from.tasks)),
    groups: Object.fromEntries([...left.map((k) => [k, to.groups[k]!.at] as const), ...groups.map(([k, g]) => [k, g.at] as const)]),
    names: Object.fromEntries(groups.filter(([k, g]) => g.name !== from.groups[k]?.name).map(([k, g]) => [k, g.name])),
  };
  return Object.values(act).some((x) => Object.keys(x).length) ? act : null;
}
// What is another one there than here, as it is there.
function changed<T>(there: Record<string, T>, here: Record<string, T>): [string, T | null][] {
  return [...new Set([...Object.keys(there), ...Object.keys(here)])].filter((k) => !same(there[k] ?? null, here[k] ?? null)).map((k) => [k, there[k] ?? null]);
}

// An act without what has left the map since it was made up.
export function stillThere(project: Project, tasks: readonly Task[], act: Arrange): Arrange {
  const task = { has: (k: string) => isChat(k) || tasks.some((t) => t.id === k) };
  const group = new Set([...(project.groups ?? []).map((g) => g.id), ...Object.keys(act.names ?? {})]);
  const only = <T>(all: Record<string, T> | undefined, ok: (k: string, v: T) => boolean) => Object.fromEntries(Object.entries(all ?? {}).filter(([k, v]) => ok(k, v)));
  return {
    places: only(act.places, (k) => k.endsWith(`:${project.id}`) || task.has(k)),
    groups: only(act.groups, (k) => group.has(k)),
    tasks: only(act.tasks, (k, g) => task.has(k) && (g === null || group.has(g))),
    ...(act.names ? { names: act.names } : {}),
  };
}

/* ---------- while something is held ---------- */

// The map stands still then, but only its places do: what has left it since, or has no agents any more, is not drawn.
export function stillOn(b: Board, areas: readonly MapArea[]): Board {
  const now = new Map(areas.map((a) => [a.key, a]));
  const only = <T>(all: Record<string, T>, ids: ReadonlySet<string>) => Object.fromEntries(Object.entries(all).filter(([k]) => ids.has(k)));
  const everyone = new Set(areas.flatMap((a) => a.chats.map((c) => c.id)));
  return {
    ...b,
    areas: b.areas.flatMap((box) => {
      const a = now.get(box.key);
      if (!a) return [];
      const chats = new Set(a.chats.map((c) => c.id));
      return [{ ...box, cards: only(box.cards, chats), trees: only(box.trees, new Set(a.trees?.map((t) => t.id))), hidden: box.hidden.filter((id) => chats.has(id)), boss: box.boss.filter((l) => chats.has(l.from) && chats.has(l.to)) }];
    }),
    groups: b.groups.map((g) => ({ ...g, tasks: g.tasks.filter((k) => now.has(k)) })),
    links: b.links.filter((l) => everyone.has(l.from) && everyone.has(l.to)),
  };
}

/* ---------- making room ---------- */

const tooNear = (a: Rect, b: Rect) => a.x + a.w + CLOSE - NEAR > b.x && b.x + b.w + CLOSE - NEAR > a.x && a.y + a.h + CLOSE - NEAR > b.y && b.y + b.h + CLOSE - NEAR > a.y;

// The boxes that have to move, and how far. `first` stays, then what is higher up. Each is placed once, so this ends: what is
// too near to a placed one goes to the nearest free place, and may there push away one that is not placed yet.
function apart(boxes: readonly (Rect & { id: string })[], first: string): [string, number, number][] {
  const left = [...boxes].sort((a, b) => Number(b.id === first) - Number(a.id === first) || a.y - b.y || a.x - b.x);
  const placed: Rect[] = [];
  const out: [string, number, number][] = [];
  while (left.length) {
    const hit = left.findIndex((l) => placed.some((p) => tooNear(l, p)));
    const box = left.splice(Math.max(0, hit), 1)[0]!;
    const to = hit < 0 ? box : freeSpot(box, placed);
    if (to !== box) out.push([box.id, to.x - box.x, to.y - box.y]);
    placed.push({ ...box, x: to.x, y: to.y });
  }
  return out;
}

// The free place nearest to a box that lies over something, as far from its neighbours as the app itself puts them.
function freeSpot(box: Rect, taken: readonly Rect[]): Spot {
  const xs = [box.x, ...taken.flatMap((t) => [t.x + t.w + GAP, t.x - GAP - box.w])];
  const ys = [box.y, ...taken.flatMap((t) => [t.y + t.h + LANE, t.y - LANE - box.h])];
  let best: Spot | null = null;
  let least = Infinity;
  for (const y of ys) {
    for (const x of xs) {
      const far = Math.abs(x - box.x) + Math.abs(y - box.y);
      if (far < least && !taken.some((t) => tooNear({ ...box, x, y }, t))) [best, least] = [{ x, y }, far];
    }
  }
  return best!; // beside all of them there is always room
}

/* ---------- moving the map ---------- */

// Any way the user likes, as long as a corner of the work stays in sight: of an area, not of the empty space between.
export function keepInSight(v: View, things: readonly Rect[], room: Room): View {
  const [ex, ey] = [Math.min(SIGHT, room.width / 2), Math.min(SIGHT, room.height / 2)];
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
