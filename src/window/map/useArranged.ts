// What the user arranged on the map of a project, and what they do to it (desk.ts).
import { useMemo, useRef, useState } from 'react';
import type { Arrange } from '../../shared/arranged';
import type { FreeAct, Id, Project, TaskGroup } from '../../shared/protocol';
import type { Model } from '../model';
import { arrangedOf } from './arrange';
import { Desk, type Act, type Before, type Run, type Shown } from './desk';
import type { Kept } from './layout';
import type { View } from './view';

const NONE = { groups: [], placed: {} };

// onBack: the engine refused something, and the map has to stand as it did before.
export function useArranged(model: Model, project: Project | undefined, run: Run, onBack: (to: Before) => void) {
  const of = (p: Project): Shown => ({ project: p, tasks: model.tasks.filter((t) => t.projectId === p.id && (t.status === 'open' || t.status === 'suggested')) });
  const here = useMemo(() => project && of(project), [model.tasks, project]); // eslint-disable-line react-hooks/exhaustive-deps
  const [, setDraws] = useState(0);
  const calls = useRef({ run, onBack });
  calls.current = { run, onBack };
  const [desk] = useState(() => new Desk((body, said) => calls.current.run(body, said), () => setDraws((n) => n + 1), (to) => calls.current.onBack(to)));
  const now = here && desk.now(here.project, here.tasks);
  const map = () => desk.now(here!.project, here!.tasks); // with what was done since it was drawn

  const key = JSON.stringify(now && [now.project.groups, now.project.places, now.project.inGroup, now.tasks.map((t) => [t.id, t.groupId])]);
  return {
    now, // the project and its tasks as he has them
    busy: desk.busy, // what the user did here is on its way to the engine
    arranged: useMemo(() => (now ? arrangedOf(now.project, now.tasks) : NONE), [key]), // eslint-disable-line react-hooks/exhaustive-deps
    // Resolves to what can be taken back; null: it was refused, or for Tidy up there was nothing to do.
    put(act: Arrange, kept: Kept, said?: string, made?: readonly Id[]): Promise<Act | null> {
      const on = map();
      const done = desk.put(on, act, kept, said, made);
      const it = desk.last(on.project.id)!;
      return done.then((ok) => (ok ? it : null));
    },
    tidy(kept: Kept, view: View, free = false): Promise<Act | null> {
      const on = map();
      if (free ? !on.project.free : !Object.keys(on.project.places ?? {}).length && !on.project.groups?.some((g) => g.at)) return Promise.resolve(null);
      const done = desk.tidy(on, kept, view, free);
      const act = desk.last(on.project.id)!;
      return done.then((ok) => (ok ? act : null));
    },
    // Where the app itself put something on the free map: nothing to take back.
    first: (free: FreeAct, kept: Kept, said?: string) => desk.first(map(), free, kept, said),
    has: (act: Act) => desk.has(act),
    // The last act on this map, or one on any map with all that came after it there.
    undo(kept: Kept, view: View | undefined, which?: Act) {
      const there = which ? model.project(which.projectId) : here?.project;
      return there ? desk.undo(there.id === here?.project.id ? map() : desk.now(there, of(there).tasks), { kept, ...(view ? { view } : {}) }, which) : null;
    },
    make: (kept: Kept) => {
      const names = new Set(map().project.groups?.map((g) => g.name));
      let n = 1;
      while (names.has(`Group ${n}`)) n++;
      const on = map();
      return (run({ type: 'make_group', projectId: on.project.id, name: `Group ${n}`, place: null }) as Promise<TaskGroup>).then((g) => (desk.made(on, g.id, kept), g));
    },
    rename(id: Id, name: string, kept: Kept) {
      if (map().project.groups?.some((g) => g.id === id)) void desk.rename(map(), id, name, kept);
    },
    remove(id: Id, kept: Kept, stays = 'its tasks stay') {
      const name = map().project.groups?.find((g) => g.id === id)?.name;
      if (name !== undefined) void desk.remove(map(), id, kept, `${name} is removed, ${stays}. ⌘Z brings it back.`);
    },
  };
}
