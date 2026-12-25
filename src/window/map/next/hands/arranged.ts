// The places and groups that a project keeps (shared/arranged.ts, the same as on the earlier map), as those of chats. A task is
// where the chat that leads it is, and it is in a group with that one; every other chat has a place of its own by chat:<id>.
import { CHAT, type Arrange } from '../../../../shared/arranged';
import type { Id, Project, Task } from '../../../../shared/protocol';
import { lastOf, pairOf, whoBuilds } from '../../../both/words';
import type { Model } from '../../../model';
import { REM } from '../../arrange';
import { leadOf } from './menu';
import { PAIR, type Arranged } from './places';

const taskOf = (model: Model, id: Id): Id | null => {
  const t = model.task(model.chat(id)?.taskId ?? null);
  return t?.status === 'open' ? t.id : null;
};
export const keyOf = (model: Model, id: Id): string => {
  const task = taskOf(model, id);
  return task && leadOf(model, task)?.id === id ? task : CHAT + id;
};
// A chat within a task that somebody else leads is in the group of that one, wherever it stands.
const joins = (model: Model, id: Id): boolean => !taskOf(model, id) || !keyOf(model, id).startsWith(CHAT);

// Two tasks that build two answers to one question stand below each other, with the question above them. The app makes this group and
// keeps it nowhere: as soon as he puts one of the two somewhere himself, his order counts.
const pairsOf = (model: Model, project: Project, inHis: (id: Id) => boolean): Arranged['groups'] =>
  model.tasks.flatMap((t) => {
    const two = t.projectId === project.id && !t.pair?.made ? pairOf(model, t) : null;
    if (!two) return [];
    const chats = two.flatMap((x) => whoBuilds(x) ?? []);
    return chats.length === 2 && chats.every((id, i) => model.chat(id) && !project.places?.[keyOf(model, id)] && !inHis(leadOf(model, two[i]!.id)?.id ?? id)) ? [{ id: PAIR + t.id, name: lastOf(two[0].pair.question), chats }] : [];
  });

export function arrangedOf(model: Model, project: Project, tasks: readonly Task[]): Arranged {
  const chats = model.chats.filter((c) => c.projectId === project.id);
  const groupOf = new Map(tasks.map((t) => [t.id, t.groupId ?? null]));
  const own = chats.filter((c) => joins(model, c.id));
  const into = (id: Id) => {
    const key = keyOf(model, id);
    return project.inGroup?.[key] ?? groupOf.get(key) ?? null;
  };
  return {
    places: new Map(chats.flatMap((c): [Id, { x: number; y: number }][] => {
      const p = project.places?.[keyOf(model, c.id)];
      return p ? [[c.id, { x: p.x * REM, y: p.y * REM }]] : [];
    })),
    groups: [
      ...pairsOf(model, project, (id) => (project.groups ?? []).some((g) => g.id === into(id))),
      ...(project.groups ?? []).map((g) => ({ id: g.id, name: g.name, chats: own.filter((c) => into(c.id) === g.id).map((c) => c.id) })),
    ],
    joins: new Set(own.map((c) => c.id)),
  };
}

// What the map says of chats, as the engine takes it.
export function toKeep(model: Model, act: Arrange): Arrange {
  const by = <T>(all: Record<Id, T> | undefined, ok = (_: Id) => true) => Object.fromEntries(Object.entries(all ?? {}).filter(([id]) => ok(id)).map(([id, v]) => [keyOf(model, id), v]));
  return { ...act, places: by(act.places), tasks: by(act.tasks, (id) => joins(model, id)) };
}
