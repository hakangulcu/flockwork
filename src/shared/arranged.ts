// How the user arranged a project's map: where its areas stand, and the groups of its tasks. Pure, for the engine and the
// demo: each function checks a command as a whole before it changes the project and the tasks it is given.
// `tasks` are those that the map shows: the open and the suggested ones of the project.
import type { FreeAct, FreeMap, FreeName, Id, Place, Project, Task, TaskGroup, WindowCommandBody } from './protocol.js';

export type Arrange = Omit<Extract<WindowCommandBody, { type: 'arrange_map' }>, 'type' | 'projectId'>;

const FAR = 100_000; // rem, any way: nobody gets there by hand
const GROUPS = 200; // in a project
const GONE = 2 * GROUPS; // so many of the last ones keep their order also when they are removed

// A chat outside a task has a place and a group of its own, by this and its id.
export const CHAT = 'chat:';
export const isChat = (key: string): boolean => key.startsWith(CHAT);
// On the free map: the chats that are in no group (FreeMap).
export const OTHER = 'other';
// For a name that he puts down now (FreeName.turn).
export const nextTurn = (project: Project): number => 1 + Math.max(0, ...Object.values(project.free?.names ?? {}).map((n) => n.turn ?? 0));
const only = <T>(all: Readonly<Record<string, T>> | undefined, ok: (key: string, value: T) => boolean): Record<string, T> => Object.fromEntries(Object.entries(all ?? {}).filter(([k, v]) => ok(k, v)));

// Returns the tasks that came into a group or left one. chats: those of the project; one that has left it leaves nothing behind.
export function arrange(project: Project, tasks: readonly Task[], what: Arrange, chats?: ReadonlySet<Id>): Task[] {
  const there = (key: string) => !chats || !isChat(key) || chats.has(key.slice(CHAT.length));
  const { places, groups, tasks: into, names } = { places: only(what.places, there), groups: what.groups ?? {}, tasks: only(what.tasks, there), names: what.names ?? {} };
  const known = new Map(tasks.map((t) => [t.id, t]));
  const loose = [`lone:${project.id}`, `term:${project.id}`];
  for (const id of [...Object.keys(places).filter((k) => !loose.includes(k)), ...Object.keys(into)]) {
    if (!isChat(id) && !known.has(id)) throw new Error(`Nothing was moved: there is no branch ${id} on the map of "${project.name}".`);
  }
  // Of groups: one that had gone comes back by its name, and any other one gets a new one.
  const all = (project.groups ?? []).map((g) => (g.id in names ? { ...g, name: names[g.id]! } : g));
  for (const [id, name] of Object.entries(names)) if (!all.some((g) => g.id === id)) all.push({ id, name, at: null });
  const made = project.free?.gone ?? [];
  const nr = (g: TaskGroup) => (made.includes(g.id) ? made.indexOf(g.id) : made.length);
  all.sort((a, b) => nr(a) - nr(b));
  roomFor(project, all.length);
  for (const id of [...Object.keys(groups), ...Object.values(into)]) if (id !== null) groupOf({ ...project, groups: all }, id);
  const at = Object.fromEntries(Object.entries(places).map(([id, p]) => [id, placeOf(p)]));
  const frames = Object.fromEntries(Object.entries(groups).map(([id, p]) => [id, placeOf(p)]));
  const free = freeAfter(project, (key) => (isChat(key) ? there(key) : known.has(key)), all, into, (key) => (key in into ? into[key] : (known.get(key)?.groupId ?? project.inGroup?.[key])) ?? null, what.free);

  if (free) project.free = free;
  else delete project.free;
  if (Object.keys(names).length) project.groups = all;
  const moved = tasks.filter((t) => t.id in into && (t.groupId ?? null) !== into[t.id]);
  regroup(project, tasks, frames, () => {
    for (const t of moved) t.groupId = into[t.id]!;
    project.places = only({ ...project.places, ...at }, (k, p) => p !== null && there(k)) as Record<string, Place>;
    const inGroup = only({ ...project.inGroup, ...only(into, isChat) }, (k, g) => g !== null && there(k)) as Record<string, Id>;
    if (project.inGroup || Object.keys(inGroup).length) project.inGroup = inGroup;
  });
  return moved;
}

export function makeGroup(project: Project, id: Id, name: string, at: Place | null): TaskGroup {
  const group: TaskGroup = { id, name, at: placeOf(at) };
  roomFor(project, (project.groups?.length ?? 0) + 1);
  project.groups = [...(project.groups ?? []), group];
  return group;
}

export function renameGroup(project: Project, id: Id, name: string): void {
  groupOf(project, id);
  project.groups = project.groups!.map((g) => (g.id === id ? { ...g, name } : g));
}

// Returns the tasks that were in it.
export function removeGroup(project: Project, tasks: readonly Task[], id: Id): Task[] {
  groupOf(project, id);
  const own = tasks.filter((t) => t.groupId === id);
  for (const t of own) t.groupId = null;
  const { free } = project;
  if (free || project.groups!.length > 1) {
    const ids = project.groups!.map((g) => g.id);
    const all = [...new Set([...(free?.gone ?? []), ...ids])];
    const gone = all.filter((g, i) => ids.includes(g) || i >= all.length - GONE);
    project.free = lean({ ...free, names: only(free?.names, (g) => g !== id), cards: only(free?.cards, (_, c) => c.of !== id), order: only(free?.order, (g) => g !== id), gone });
  }
  project.groups = project.groups!.filter((g) => g.id !== id);
  if (!project.groups.length) unplace(project);
  if (project.inGroup) project.inGroup = only(project.inGroup, (_, g) => g !== id);
  return own;
}

export function tidy(project: Project, free = false): void {
  if (free) return unplace(project);
  project.places = {};
  project.groups = project.groups?.map((g) => ({ ...g, at: null }));
}

// All places of the free map are forgotten: by Tidy up, and with the last group, or the chats in none kept theirs and the next first group
// was placed around it, far away.
function unplace(project: Project): void {
  if (project.free) project.free = lean({ ...project.free, names: {}, cards: {}, order: {} });
}

// The chats of a task: the one for which its id stands on the map, and all of them.
export interface ItsChats {
  lead: Id | null;
  all: readonly Id[];
}

// One that is finished or dismissed, so not among `tasks` any more. In a project with groups its chats stay where they are: they are in its
// group by themselves then, and the one that leads takes its place and its row. Else it leaves nothing behind. False: nothing changed.
export function leaveMap(project: Project, tasks: readonly Task[], task: Task, its: ItsChats = { lead: null, all: [] }): boolean {
  const stands = () => JSON.stringify([project.free, project.places, project.inGroup]);
  const was = stands();
  const stay = its.lead && project.groups?.length ? its.all.map((id) => CHAT + id) : [];
  const { groupId } = task;
  if (stay.length) {
    const inGroup = { ...only(project.inGroup, (key) => !stay.includes(key)), ...(groupId ? Object.fromEntries(stay.map((key) => [key, groupId])) : {}) };
    if (project.inGroup || groupId) project.inGroup = inGroup;
    if (project.free) project.free = rekeyed(project.free, task.id, CHAT + its.lead!, stay);
  }
  if (project.free) project.free = without(project.free, (key) => key !== task.id);
  if (!groupId && !project.places?.[task.id]) return stands() !== was;
  regroup(project, [...tasks, task], {}, () => {
    if (stay.length) project.places = rekeyedIn(project.places, task.id, CHAT + its.lead!);
    task.groupId = null;
    project.places = Object.fromEntries(Object.entries(project.places ?? {}).filter(([id]) => id !== task.id));
  });
  return true;
}

// It is opened again, and among `tasks`: it stands for its chats again, where these are now.
export function comeBack(project: Project, tasks: readonly Task[], task: Task, its: ItsChats): void {
  if (!its.lead || !project.groups?.length) return;
  const [lead, stay] = [CHAT + its.lead, its.all.map((id) => CHAT + id)];
  regroup(project, tasks, {}, () => {
    task.groupId = project.inGroup?.[lead] ?? null;
    if (project.inGroup) project.inGroup = only(project.inGroup, (key) => !stay.includes(key));
    project.places = rekeyedIn(project.places, lead, task.id);
  });
  if (project.free) project.free = lean({ ...rekeyed(project.free, lead, task.id), none: rekeyed(project.free, lead, task.id).none?.filter((key) => !stay.includes(key)) });
}

const rekeyedIn = <T>(all: Readonly<Record<string, T>> | undefined, from: string, to: string): Record<string, T> => Object.fromEntries(Object.entries(all ?? {}).map(([key, v]) => [key === from ? to : key, v]));
// all: those that stand for it in `none`, where each chat is named.
function rekeyed(free: FreeMap, from: string, to: string, all: readonly string[] = [to]): FreeMap {
  const key = (k: string) => (k === from ? to : k);
  return {
    ...free,
    names: Object.fromEntries(Object.entries(free.names ?? {}).map(([id, n]) => [id, n.mid ? { ...n, mid: { ...n.mid, chat: key(n.mid.chat) } } : n])),
    cards: rekeyedIn(free.cards, from, to),
    order: Object.fromEntries(Object.entries(free.order ?? {}).map(([id, keys]) => [id, keys.map(key)])),
    none: free.none?.flatMap((k) => (k === from ? all : [k])),
  };
}

/* ---------- the free map ---------- */

// has: the chat with this key is on the map. all: the groups after the act. in: the group that a chat is in then.
function freeAfter(project: Project, has: (key: string) => boolean, all: readonly TaskGroup[], into: Readonly<Record<string, Id | null>>, groupIn: (key: string) => Id | null, act: FreeAct = {}): FreeMap | undefined {
  const was = project.free;
  if (!was && !all.length) return undefined;
  const { first } = act;
  const chat = (key: string) => {
    if (!has(key) && !first && !isChat(key)) throw new Error(`Nothing was moved: there is no branch ${key} on the map of "${project.name}".`);
    return has(key);
  };
  const group = (id: string) => {
    const there = id === OTHER || all.some((g) => g.id === id);
    if (!there && !first) groupOf({ ...project, groups: [...all] }, id);
    return there;
  };
  const left = (key: string, of: string) => key in into && (into[key] ?? OTHER) !== of;
  const { names, cards, order, none, ...rest } = without(was ?? {}, has, left) as Required<FreeMap>;
  const free = { names: { ...names }, cards: { ...cards }, order: { ...order }, none: new Set(none) };

  for (const [id, n] of Object.entries(act.names ?? {})) {
    if (!group(id)) continue;
    const old = free.names[id];
    const name = n && nameOf(first ? { ...(old ?? n), mid: old?.mid ?? n.mid } : n);
    if (name?.mid && (!has(name.mid.chat) || left(name.mid.chat, id))) delete name.mid;
    if (name) free.names[id] = name;
    else if (!first) delete free.names[id];
  }
  for (const [key, c] of Object.entries(act.cards ?? {})) {
    if (!chat(key) || (first && free.cards[key]) || (c && !group(c.of))) continue;
    if (c) free.cards[key] = { ...placeOf(c)!, of: c.of };
    else delete free.cards[key];
  }
  for (const [id, keys] of Object.entries(act.order ?? {})) {
    if (!group(id)) continue;
    let list = [...new Set(keys ?? [])].filter(chat);
    if (first) list = [...(free.order[id] ?? []), ...list.filter((key) => !free.order[id]?.includes(key))];
    for (const [other, all] of Object.entries(free.order)) free.order[other] = all.filter((key) => !list.includes(key));
    free.order[id] = list;
  }
  for (const [key, to] of Object.entries(into)) if (to !== null) free.none.delete(key);
    else if (all.length) free.none.add(key);
  for (const [key, yes] of Object.entries(act.none ?? {})) if (!chat(key) || !yes) free.none.delete(key);
    else if (groupIn(key) === null) free.none.add(key);
  // Whose first group stands on the free map at once never had another map of them.
  const said = rest.said || act.said || (!project.groups?.length && act.names);
  const next = lean({ ...rest, ...free, none: [...free.none], ...(said ? { said: true } : {}) });
  return Object.keys(next).length ? next : undefined;
}

// Without the chats that are not on the map any more, and those that left a group.
function without(free: FreeMap, has: (key: string) => boolean, left: (key: string, of: string) => boolean = () => false): FreeMap {
  const stays = (key: string, of: string) => has(key) && !left(key, of);
  return lean({
    ...free,
    names: Object.fromEntries(Object.entries(free.names ?? {}).map(([id, { mid, ...n }]) => [id, mid && stays(mid.chat, id) ? { ...n, mid } : n])),
    cards: only(free.cards, (key, c) => stays(key, c.of)),
    order: Object.fromEntries(Object.entries(free.order ?? {}).map(([id, keys]) => [id, keys.filter((key) => stays(key, id))])),
    none: free.none?.filter(has),
  });
}
// Without what is empty, so that a project keeps only what there is.
function lean(free: FreeMap): FreeMap {
  const order = only(free.order, (_, keys) => keys.length > 0);
  return Object.fromEntries(Object.entries({ ...free, order }).filter(([, v]) => v === true || (v && Object.keys(v).length))) as FreeMap;
}

function nameOf({ turn, mid, ...at }: FreeName): FreeName {
  if (turn !== undefined && (!Number.isSafeInteger(turn) || turn < 1)) throw new Error('Nothing was moved: the turn of a name is a whole number from 1.');
  return { ...placeOf(at)!, ...(turn ? { turn } : {}), ...(mid ? { mid: { chat: String(mid.chat), y: placeOf({ x: 0, y: mid.y })!.y } } : {}) };
}

// Only an empty group has a place of its own. One whose last task leaves stays where that task was, unless `frames` says
// where.
function regroup(project: Project, tasks: readonly Task[], frames: Record<Id, Place | null>, change: () => void): void {
  const was = new Map(tasks.flatMap((t): [Id, Place][] => (t.groupId && project.places?.[t.id] ? [[t.groupId, project.places[t.id]!]] : [])));
  change();
  const full = new Set(tasks.map((t) => t.groupId));
  project.groups = project.groups?.map((g) => ({ ...g, at: full.has(g.id) ? null : g.id in frames ? frames[g.id]! : (g.at ?? was.get(g.id) ?? null) }));
}

function groupOf(project: Project, id: Id): TaskGroup {
  const group = project.groups?.find((g) => g.id === id);
  if (!group) throw new Error(`That group is not on the map of "${project.name}" any more.`);
  return group;
}

function roomFor(project: Project, groups: number): void {
  if (groups > GROUPS) throw new Error(`"${project.name}" has ${GROUPS} groups already: remove one first.`);
}

function placeOf(p: Place | null): Place | null {
  if (p === null) return null;
  if (!Number.isFinite(p?.x) || !Number.isFinite(p?.y)) throw new Error('Nothing was moved: a place on the map is two numbers.');
  if (Math.abs(p.x) > FAR || Math.abs(p.y) > FAR) throw new Error('Nothing was moved: that place is too far out.');
  return { x: p.x, y: p.y };
}
