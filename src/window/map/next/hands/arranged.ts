// The places and groups that a project keeps (shared/arranged.ts, the same as on the earlier map), as those of chats. A task is
// where the chat that leads it is, and it is in a group with that one; every other chat has a place of its own by chat:<id>.
import { CHAT, type Arrange } from '../../../../shared/arranged';
import type { FreeAct, Id, Project, Task } from '../../../../shared/protocol';
import { lastOf, pairOf, whoBuilds } from '../../../both/words';
import type { Model } from '../../../model';
import { REM } from '../../arrange';
import { leadOf } from './menu';
import { PAIR, type Arranged, type Free } from './places';

const taskOf = (model: Model, id: Id): Id | null => {
  const t = model.task(model.chat(id)?.taskId ?? null);
  return t?.status === 'open' ? t.id : null;
};
export const keyOf = (model: Model, id: Id): string => {
  const task = taskOf(model, id);
  return task && leadOf(model, task)?.id === id ? task : CHAT + id;
};
// A chat within a task that somebody else leads is in the group of that one, wherever it stands.
export const joins = (model: Model, id: Id): boolean => !taskOf(model, id) || !keyOf(model, id).startsWith(CHAT);

// Two tasks that build two answers to one question stand below each other, with the question above them. The app makes this group and
// keeps it nowhere: as soon as he puts one of the two somewhere himself, his order counts.
const pairsOf = (model: Model, project: Project, apart: (a: Id, b: Id) => boolean): Arranged['groups'] =>
  model.tasks.flatMap((t) => {
    const two = t.projectId === project.id && !t.pair?.made ? pairOf(model, t) : null;
    if (!two) return [];
    const chats = two.flatMap((x) => whoBuilds(x) ?? []);
    const [a, b] = two.map((x, i) => leadOf(model, x.id)?.id ?? chats[i]!) as [Id, Id];
    return chats.length === 2 && chats.every((id) => model.chat(id)) && !apart(a, b) ? [{ id: PAIR + t.id, name: lastOf(two[0].pair.question), chats }] : [];
  });

export function arrangedOf(model: Model, project: Project, tasks: readonly Task[]): Arranged {
  const chats = model.chats.filter((c) => c.projectId === project.id);
  const free = freeOf(model, project, tasks, chats);
  return {
    places: new Map(chats.flatMap((c): [Id, { x: number; y: number }][] => {
      const p = free ? free.cards.get(c.id) : project.places?.[keyOf(model, c.id)];
      return p ? [[c.id, free ? { x: p.x, y: p.y } : { x: p.x * REM, y: p.y * REM }]] : [];
    })),
    groups: pairsOf(model, project, (a, b) => (free ? free.cards.has(a) || free.cards.has(b) || free.of.get(a) !== free.of.get(b) : [a, b].some((id) => project.places?.[keyOf(model, id)]))),
    joins: new Set(chats.filter((c) => joins(model, c.id)).map((c) => c.id)),
    ...(free ? { free } : {}),
  };
}

// The free map, as soon as the project has a group: chats instead of keys, and px.
function freeOf(model: Model, project: Project, tasks: readonly Task[], chats: readonly { id: Id }[]): Free | undefined {
  if (!project.groups?.length) return undefined;
  const { names = {}, cards = {}, order = {}, none = [] } = project.free ?? {};
  const by = new Map(chats.map((c) => [keyOf(model, c.id), c.id]));
  const groupOf = new Map(tasks.map((t) => [t.id, t.groupId ?? null]));
  const there = new Set(project.groups.map((g) => g.id));
  const px = (p: { x: number; y: number }) => ({ x: p.x * REM, y: p.y * REM });
  const ids = (keys: readonly string[]) => keys.flatMap((k) => by.get(k) ?? []);
  return {
    tasks: project.groups.map(({ id, name }) => ({ id, name })),
    of: new Map(chats.flatMap((c): [Id, Id][] => {
      const key = joins(model, c.id) ? keyOf(model, c.id) : taskOf(model, c.id)!; // one whom another chat of its branch leads is where that one is
      const id = project.inGroup?.[key] ?? groupOf.get(key);
      return id && there.has(id) ? [[c.id, id]] : [];
    })),
    none: new Set(ids(none)),
    names: new Map(Object.entries(names).map(([id, { turn = 0, mid, ...at }]) => [id, { ...px(at), turn, mid: mid && by.has(mid.chat) ? { id: by.get(mid.chat)!, y: mid.y * REM } : null }])),
    cards: new Map(Object.entries(cards).flatMap(([k, c]) => (by.has(k) ? [[by.get(k)!, { ...px(c), of: c.of }] as const] : []))),
    order: new Map(Object.entries(order).map(([id, keys]) => [id, ids(keys)])),
  };
}

// What the map says of chats, as the engine takes it.
export function toKeep(model: Model, act: Arrange): Arrange {
  const by = <T>(all: Record<Id, T> | undefined, ok = (_: Id) => true) => Object.fromEntries(Object.entries(all ?? {}).filter(([id]) => ok(id)).map(([id, v]) => [keyOf(model, id), v]));
  return { ...act, places: by(act.places), tasks: by(act.tasks, (id) => joins(model, id)), ...(act.free ? { free: freeToKeep(model, act.free) } : {}) };
}
export function freeToKeep(model: Model, { names, cards, order, ...rest }: FreeAct): FreeAct {
  const all = <T, U>(of: Record<string, T>, f: (v: T) => U): Record<string, U> => Object.fromEntries(Object.entries(of).map(([k, v]) => [k, f(v)]));
  return {
    ...rest,
    ...(names ? { names: all(names, (n) => n && (n.mid ? { ...n, mid: { ...n.mid, chat: keyOf(model, n.mid.chat) } } : n)) } : {}),
    ...(cards ? { cards: Object.fromEntries(Object.entries(cards).map(([id, c]) => [keyOf(model, id), c])) } : {}),
    ...(order ? { order: all(order, (ids) => ids && ids.map((id) => keyOf(model, id))) } : {}),
  };
}
