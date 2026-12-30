// "Sort into tasks…": what he asked in this window, by project, and what he changed of the answer. Only his press asks (sortNow): what is
// drawn never does, and after a restart nothing of it is left. It stays here while he looks at one of the chats, or goes elsewhere.
import { OTHER } from '../../shared/arranged';
import type { Id, SortProposal, Sorting, TaskGroup } from '../../shared/protocol';
import type { Connection } from '../state/client';

export interface Part {
  id: Id; // the task that is there, or the one that is made
  name: string;
  isNew: boolean;
  chats: readonly Id[];
}
export interface Answer {
  from: SortProposal;
  tasks: readonly Part[]; // as he has them now
  stays: readonly Id[]; // in Other chats
  kept: readonly Id[]; // of these: he said so himself
}
export type Sort = { of: string } & ( // of: the chats that were in no task when he pressed
  | { is: 'reads'; sorting: Sorting | null } // null: nobody was asked yet, as the engine looks who may read them
  | { is: 'no'; says: string; again: boolean; sorting: Sorting | null }
  | { is: 'answer'; sorting: Sorting; answer: Answer }
);

const sorts = new Map<Id, Sort>();
const listeners = new Set<() => void>();
export const onSorts = (f: () => void): (() => void) => (listeners.add(f), () => void listeners.delete(f));
export const sortOf = (projectId: Id): Sort | null => sorts.get(projectId) ?? null;
export function setSort(projectId: Id, to: Sort | null): void {
  if (to) sorts.set(projectId, to);
  else sorts.delete(projectId);
  listeners.forEach((f) => f());
}

// loose: the chats that are in no task now. While one reads nobody is asked again, nor for the same chats while their answer waits for him.
export async function sortNow(conn: Pick<Connection, 'send'>, projectId: Id, loose: readonly Id[], again = false): Promise<void> {
  const of = [...loose].sort().join();
  const was = sorts.get(projectId);
  if (was?.is === 'reads' || (!again && was?.is === 'answer' && was.of === of)) return;
  let now: Sort = { of, is: 'reads', sorting: null };
  // He left it meanwhile, or asked anew: then this is nobody's answer.
  const to = (next: Sort): boolean => {
    if (sorts.get(projectId) !== now) return false;
    setSort(projectId, (now = next));
    return true;
  };
  setSort(projectId, now);
  let sorting: Sorting | null = null;
  try {
    sorting = (await conn.send({ type: 'can_sort', projectId })) as Sorting;
    if (!sorting.can) return void to({ of, is: 'no', says: sorting.says, again: false, sorting });
    if (!to({ of, is: 'reads', sorting })) return;
    const from = (await conn.send({ type: 'sort_chats', projectId })) as SortProposal;
    const tasks = from.tasks.map((t): Part => ({ id: t.groupId ?? crypto.randomUUID(), name: t.name, isNew: !t.groupId, chats: t.chats }));
    to({ of, is: 'answer', sorting, answer: { from, tasks, stays: from.rest, kept: [] } });
  } catch (err) {
    to({ of, is: 'no', says: err instanceof Error ? err.message : 'The question failed.', again: true, sorting });
  }
}

/* ---------- what he changes of it ---------- */

// to: a task, OTHER, or null for a new one, which gets this id and name.
export function moved(a: Answer, chat: Id, to: Id | null, made: Pick<Part, 'id' | 'name'>, groups: readonly TaskGroup[]): Answer {
  const without = a.tasks.map((t) => ({ ...t, chats: t.chats.filter((c) => c !== chat) }));
  const id = to ?? made.id;
  const there = groups.find((g) => g.id === id);
  const all = id === OTHER || without.some((t) => t.id === id) ? without : [...without, { ...made, ...(there ? { id, name: there.name } : {}), isNew: !there, chats: [] }];
  return {
    ...a,
    tasks: all.map((t) => (t.id === id ? { ...t, chats: [...t.chats, chat] } : t)).filter((t) => t.chats.length),
    stays: [...a.stays.filter((c) => c !== chat), ...(id === OTHER ? [chat] : [])],
    kept: [...a.kept.filter((c) => c !== chat), ...(id === OTHER ? [chat] : [])],
  };
}
export const called = (a: Answer, id: Id, name: string): Answer => ({ ...a, tasks: a.tasks.map((t) => (t.id === id ? { ...t, name } : t)) });

// The answer as it can still be done: who left the project, went into a task or was put somewhere since is not moved, nor into a task that
// is gone. gone: so many are left out for that.
export function stillOf(a: Answer, loose: ReadonlySet<Id>, groups: readonly TaskGroup[]): Answer & { gone: number } {
  const [there, over] = [new Set(groups.map((g) => g.id)), a.tasks.filter((t) => !t.isNew && !groups.some((g) => g.id === t.id))];
  const of = (ids: readonly Id[]) => ids.filter((id) => loose.has(id));
  const tasks = a.tasks.filter((t) => t.isNew || there.has(t.id)).map((t) => ({ ...t, chats: of(t.chats) }));
  const stays = of([...a.stays, ...over.flatMap((t) => t.chats)]);
  const all = [...a.tasks.flatMap((t) => t.chats), ...a.stays];
  return { ...a, tasks: tasks.filter((t) => t.chats.length), stays, kept: of(a.kept), gone: all.length - of(all).length };
}

/* ---------- its words ---------- */

const some = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
export function makes(tasks: readonly Part[]): string {
  const made = tasks.filter((t) => t.isNew).length;
  const chats = tasks.reduce((n, t) => n + t.chats.length, 0);
  return made || !chats ? `Make ${made === 0 ? 'tasks' : some(made, 'task')}` : `Move ${some(chats, 'chat')}`;
}
// count: of the chats that go into one, with those that they lead.
export function madeOf(tasks: readonly Part[], count: (t: Part) => number): string {
  const [made, filled] = [tasks.filter((t) => t.isNew), tasks.filter((t) => !t.isNew)];
  const sum = (all: readonly Part[]) => all.reduce((n, t) => n + count(t), 0);
  const into = filled.length === 1 ? filled[0]!.name : some(filled.length, 'task');
  return [made.length ? `${some(made.length, 'task')} made from ${some(sum(made), 'chat')}` : '', filled.length ? `${some(sum(filled), 'chat')} moved into ${into}` : ''].filter(Boolean).join(', ');
}
