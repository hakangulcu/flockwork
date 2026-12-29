// The ways to the page of Switches: from the head of a map, from Home, and from the end of a task that is ready. There is none for
// a project where they are off, nor in the earlier look, which does not have the page.
import { createContext, useContext } from 'react';
import type { Id } from '../../shared/protocol';
import { readyTasks, type Merges, type ReadyTask } from '../home';
import type { Model } from '../model';
import { isReady } from '../verdict';
import { switchesOn } from './on';
import './switches.css';

export interface Ways {
  model: Model;
  ready: ReadonlyMap<Id, readonly ReadyTask[]>; // of each project, those whose verdict is that they are ready
  at: Id | null; // the page of this one shows
  open(projectId: Id): void;
}
// Counted once, for all of them: by the same verdict as the rows of Home.
export function readyIn(model: Model, merges: Merges): Ways['ready'] {
  const ready = new Map<Id, ReadyTask[]>();
  for (const r of merges.size ? readyTasks(model, merges).filter(isReady) : [])
    if (switchesOn(model, r.projectId) && model.task(r.taskId)?.baseBranch === model.project(r.projectId)?.baseBranch) ready.set(r.projectId, [...(ready.get(r.projectId) ?? []), r]);
  return ready;
}
export const WaysTo = createContext<Ways | null>(null);

const toDo = (ready: readonly ReadyTask[]) => `${ready.length} ready to ${ready.every((r) => r.push) ? 'push' : 'merge'}`;

// In the head of a project's map.
export function ToSwitches({ project }: { project: Id }) {
  const ways = useContext(WaysTo);
  if (!ways || !switchesOn(ways.model, project)) return null;
  const ready = ways.ready.get(project) ?? [];
  if (!ready.length && !ways.model.app.mixes?.some((m) => m.projectId === project && m.folder && !m.off)) return null;
  return (
    <button type="button" className="c-link" title="See them together in one running product, before you merge" onClick={() => ways.open(project)}>
      {ready.length ? toDo(ready) : 'Switches'}
    </button>
  );
}

// On Home, beside the head of what is still to merge: only the project with the most, and only when there are two to see together.
export function MostReady() {
  const ways = useContext(WaysTo);
  const [most] = [...(ways?.ready ?? [])].sort(([, a], [, b]) => b.length - a.length);
  if (!most || most[1].length < 2) return null;
  return (
    <button type="button" className="c-link" title={`${toDo(most[1])} in ${ways!.model.project(most[0])!.name}: see them in one running product, before you merge`} onClick={() => ways!.open(most[0])}>
      See them together
    </button>
  );
}

// At the end of a task that is ready, when others are too.
export function SeeTogether({ task }: { task: Id }) {
  const ways = useContext(WaysTo);
  const project = ways?.model.task(task)?.projectId;
  const ready = (project && ways!.ready.get(project)) || [];
  const others = ready.length - 1;
  if (!project || others < 1 || ways!.at === project || !ready.some((r) => r.taskId === task)) return null;
  return (
    <p className="t-quiet">
      <button type="button" className="s-link mx-see" onClick={() => ways!.open(project)}>
        See it together with {others} {others === 1 ? 'other' : 'others'}
      </button>
    </p>
  );
}
