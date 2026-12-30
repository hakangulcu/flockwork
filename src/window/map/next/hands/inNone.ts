// The chats in no task that "Sort into tasks…" is about, as the engine counts them (src/engine/sort.ts): in no task, not put there by his
// hand, and led by nobody here, as who is led goes with the one that leads. also: those too that he put into none himself, for Add chats…
import type { Arrange } from '../../../../shared/arranged';
import type { Chat, Id, Project, Task, TaskGroup } from '../../../../shared/protocol';
import type { Model } from '../../../model';
import { madeOf, stillOf, type Answer } from '../../../side/sorting';
import { joins, keyOf } from './arranged';

export function looseIn(model: Model, project: Project, tasks: readonly Task[], also?: 'by hand'): Chat[] {
  const groups = new Set(project.groups?.map((g) => g.id));
  const by = new Map(tasks.map((t) => [t.id, t]));
  const none = new Set(project.free?.none);
  return model.chats.filter((c) => {
    if (c.projectId !== project.id || model.chat(c.parentId)?.projectId === project.id) return false;
    const task = by.get(c.taskId ?? '') ?? model.task(c.taskId);
    if (task && (task.status !== 'open' || !joins(model, c.id))) return false;
    const key = keyOf(model, c.id);
    return !groups.has((task ? task.groupId : project.inGroup?.[key]) ?? '') && (!!also || !none.has(key));
  });
}
// Those that it leads, and those that they lead.
export function ledBy(model: Model, id: Id): Chat[] {
  const project = model.chat(id)?.projectId;
  const all: Chat[] = [];
  for (let ids = new Set([id]); ids.size; ) {
    const next = model.chats.filter((c) => ids.has(c.parentId ?? '') && c.projectId === project && c.id !== id && !all.includes(c));
    all.push(...next);
    ids = new Set(next.map((c) => c.id));
  }
  return all;
}

// All that he takes of the answer, as one act, with whom each of them leads. A chat that is loose no more stays where it is. ids: of the tasks
// that are new. Null: nothing is left to do.
export function intoTasks(model: Model, answer: Answer, loose: readonly Chat[], groups: readonly TaskGroup[]): { act: Arrange; ids: Id[]; text: string } | null {
  const { tasks, kept } = stillOf(answer, new Set(loose.map((c) => c.id)), groups);
  if (!tasks.length) return null;
  const all = (id: Id) => [id, ...ledBy(model, id).map((c) => c.id)];
  return {
    act: {
      names: Object.fromEntries(tasks.filter((t) => t.isNew || t.name !== groups.find((g) => g.id === t.id)!.name).map((t) => [t.id, t.name])),
      tasks: Object.fromEntries([...tasks.flatMap((t) => t.chats.flatMap(all).map((id) => [id, t.id] as const)), ...kept.flatMap(all).map((id) => [id, null] as const)]),
      ...(groups.length ? {} : { free: { said: true as const } }), // he had none before that the app would place anew
    },
    ids: tasks.flatMap((t) => (t.isNew ? [t.id] : [])),
    text: madeOf(tasks, (t) => t.chats.flatMap(all).length),
  };
}
// These chats into that task, each with whom it leads: the app puts them behind those that are there.
export function added(model: Model, ids: readonly Id[], task: Id, name: string): { act: Arrange; text: string } {
  const all = ids.flatMap((id) => [id, ...ledBy(model, id).map((c) => c.id)]);
  return { act: { tasks: Object.fromEntries(all.map((id) => [id, task])) }, text: `${all.length === 1 ? `${model.chat(all[0]!)?.name} is` : `${all.length} chats are`} now in ${name}` };
}
