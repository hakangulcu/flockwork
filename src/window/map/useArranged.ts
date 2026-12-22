// What the user arranged on the map of a project, and what they do to it. A change shows at once, before the engine has kept it;
// when the engine refuses it, all stands where it was. What is done can be taken back, one act after the other, until the
// window closes.
import { useMemo, useRef, useState } from 'react';
import { arrange, removeGroup, renameGroup, tidy } from '../../shared/arranged';
import type { Id, Project, Task, TaskGroup, WindowCommandBody } from '../../shared/protocol';
import type { Model } from '../model';
import { arrangedOf, stillThere, undoOf, type Arrange } from './arrange';
import type { Kept } from './layout';
import type { View } from './view';

export type Run = (body: WindowCommandBody, done?: string | false) => Promise<unknown>;

// How to take an act back, and how the map stood before it. view: where it was seen from, when the act changed that too.
export interface Undo {
  projectId: Id;
  act: Arrange;
  kept: Kept;
  view?: View;
}
const MOST = 50;
const NONE = { groups: [], placed: {} };

export function useArranged(model: Model, project: Project | undefined, run: Run) {
  const tasksOf = (id: Id | undefined) => model.tasks.filter((t) => t.projectId === id && (t.status === 'open' || t.status === 'suggested'));
  const tasks = useMemo(() => tasksOf(project?.id), [model.tasks, project?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const [ahead, setAhead] = useState<{ project: Project; tasks: Task[] } | null>(null);
  const undos = useRef<Undo[]>([]);
  const sent = useRef(0);
  const now = project && (ahead?.project.id === project.id ? ahead : { project, tasks });
  const latest = useRef(now);
  latest.current = now;

  const send = (body: WindowCommandBody, change: (p: Project, t: Task[]) => unknown, said?: string) => {
    const next = { project: { ...latest.current!.project }, tasks: latest.current!.tasks.map((t) => ({ ...t })) };
    change(next.project, next.tasks);
    latest.current = next;
    setAhead(next);
    const mine = ++sent.current;
    const done = () => mine === sent.current && setAhead(null);
    run(body, said).then(done, done);
  };
  const put = (act: Arrange, said?: string) => send({ type: 'arrange_map', projectId: latest.current!.project.id, ...act }, (p, t) => arrange(p, t, act), said);
  const remember = (act: Arrange, kept: Kept, view?: View): Undo => {
    const { project: p, tasks: t } = latest.current!;
    const undo = { projectId: p.id, act: undoOf(p, t, act), kept, view };
    undos.current = [...undos.current, undo].slice(-MOST);
    return undo;
  };

  const key = JSON.stringify(now && [now.project.groups, now.project.places, now.tasks.map((t) => [t.id, t.groupId])]);
  return {
    arranged: useMemo(() => (now ? arrangedOf(now.project, now.tasks) : NONE), [key]), // eslint-disable-line react-hooks/exhaustive-deps
    // Without what left the map while the user held something.
    act(what: Arrange, kept: Kept, said?: string) {
      const act = stillThere(latest.current!.project, latest.current!.tasks, what);
      remember(act, kept);
      put(act, said);
    },
    // Null: there is nothing to tidy.
    tidy(kept: Kept, view: View): Undo | null {
      const { project: p } = latest.current!;
      const places = { ...p.places };
      if (!Object.keys(places).length && !p.groups?.some((g) => g.at)) return null;
      const undo = remember({ places }, kept, view);
      send({ type: 'tidy_map', projectId: p.id }, tidy);
      return undo;
    },
    // Takes back the last act on this map, or one on any map with all that came after it. Null: there is none.
    undo(which = undos.current.findLast((u) => u.projectId === latest.current?.project.id)): Undo | null {
      const at = which ? undos.current.indexOf(which) : -1;
      if (at < 0) return null;
      const { projectId, act } = which!;
      undos.current = undos.current.filter((u, i) => i < at || u.projectId !== projectId);
      const there = model.projects.find((p) => p.id === projectId);
      if (latest.current?.project.id === projectId) put(stillThere(latest.current.project, latest.current.tasks, act));
      else if (there) run({ type: 'arrange_map', projectId, ...stillThere(there, tasksOf(projectId), act) }).catch(() => {});
      return which!;
    },
    make: () => {
      const names = new Set(latest.current!.project.groups?.map((g) => g.name));
      let n = 1;
      while (names.has(`Group ${n}`)) n++;
      return run({ type: 'make_group', projectId: latest.current!.project.id, name: `Group ${n}`, place: null }) as Promise<TaskGroup>;
    },
    rename: (groupId: Id, name: string) => send({ type: 'rename_group', projectId: latest.current!.project.id, groupId, name }, (p) => renameGroup(p, groupId, name)),
    remove: (groupId: Id) => send({ type: 'remove_group', projectId: latest.current!.project.id, groupId }, (p, t) => removeGroup(p, t, groupId)),
  };
}
