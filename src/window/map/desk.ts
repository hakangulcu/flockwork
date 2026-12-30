// What the user does to the map of a project. It shows at once, before the engine has kept it. When the engine refuses it, or is
// away, all stands where it was. Every act can be taken back, one after the other, until the window closes.
import { arrange, removeGroup, renameGroup, tidy, type Arrange } from '../../shared/arranged';
import type { FreeAct, Id, Project, Task, WindowCommandBody } from '../../shared/protocol';
import { standOf, stillThere, takeBack, type Change } from './arrange';
import type { Kept } from './layout';
import type { View } from './view';

export type Run = (body: WindowCommandBody, done?: string | false) => Promise<unknown>;

// How the map stood before an act: also what the app itself had put somewhere. view: where it was seen from, when the act
// changed that too.
export interface Before {
  projectId: Id;
  kept: Kept;
  view?: View;
}
export interface Act extends Before, Change {
  nr: number;
  made?: readonly Id[]; // the groups that were made with it
}
export interface Shown {
  project: Project;
  tasks: Task[];
}
const MOST = 50;

export class Desk {
  private ahead: Shown | null = null; // of what the engine has said
  private acts: Act[] = [];
  private nr = 0;
  private open = 0; // commands without an answer
  private refused = new Map<Id, Before>(); // how a map stood before the first of them that was refused

  // changed: the map has to be drawn again. back: it has to stand as it did then.
  constructor(
    private run: Run,
    private changed: () => void,
    private back: (to: Before) => void,
  ) {}

  get busy(): boolean {
    return this.open > 0;
  }
  now(project: Project, tasks: Task[]): Shown {
    return this.ahead?.project.id === project.id ? this.ahead : { project, tasks };
  }

  // Each of these resolves to true once the engine has kept it.
  put(on: Shown, act: Arrange, kept: Kept, said?: string, made?: readonly Id[]): Promise<boolean> {
    const what = stillThere(on.project, on.tasks, act); // what left while the user held something
    return this.do(on, { type: 'arrange_map', projectId: on.project.id, ...what }, (p, t) => arrange(p, t, what), { kept, ...(made ? { made } : {}) }, said);
  }
  // free: of the free map.
  tidy(on: Shown, kept: Kept, view: View, free = false): Promise<boolean> {
    return this.do(on, { type: 'tidy_map', projectId: on.project.id, ...(free ? { free } : {}) }, (p) => tidy(p, free), { kept, view });
  }
  // Where the app itself put something on the free map (FreeAct.first). It is no act of his, so there is nothing to take back.
  first(on: Shown, free: FreeAct, kept: Kept, said?: string): Promise<boolean> {
    const what: Arrange = { free: { ...free, first: true } };
    return this.send(on, { type: 'arrange_map', projectId: on.project.id, ...what }, (p, t) => arrange(p, t, what), { projectId: on.project.id, kept }, () => {}, said);
  }
  rename(on: Shown, groupId: Id, name: string, kept: Kept): Promise<boolean> {
    return this.do(on, { type: 'rename_group', projectId: on.project.id, groupId, name }, (p) => renameGroup(p, groupId, name), { kept });
  }
  remove(on: Shown, groupId: Id, kept: Kept, said: string): Promise<boolean> {
    return this.do(on, { type: 'remove_group', projectId: on.project.id, groupId }, (p, t) => removeGroup(p, t, groupId), { kept }, said);
  }

  // The engine has made a new group: it can be taken back as any other act.
  made(on: Shown, groupId: Id, kept: Kept): void {
    const was = standOf(on.project, on.tasks);
    this.acts = [...this.acts, { projectId: on.project.id, kept, was, is: was, nr: ++this.nr, made: [groupId] }].slice(-MOST);
  }

  last(projectId: Id): Act | undefined {
    return this.acts.findLast((a) => a.projectId === projectId);
  }
  has(act: Act): boolean {
    return this.acts.includes(act); // it was not taken back
  }
  // Takes back the last act on this map, or one on any map with all that came after it there. `kept` and `view`: how it stands
  // now, should the engine refuse that. Null: there is nothing to take back.
  undo(on: Shown, now: Omit<Before, 'projectId'>, which?: Act): { to: Before; done: Promise<boolean> } | null {
    const { id } = on.project;
    for (;;) {
      const first = which ?? this.last(id);
      if (!first || !this.acts.includes(first)) return null;
      const all = this.acts.filter((a) => a.projectId === id && a.nr >= first.nr);
      this.acts = this.acts.filter((a) => !all.includes(a));
      const act = takeBack(all, on.project, on.tasks);
      const again = () => (this.acts = [...this.acts, ...all].sort((a, b) => a.nr - b.nr));
      const before = { projectId: id, kept: now.kept, ...(first.view ? { view: now.view } : {}) };
      // The groups made with it go again, but for one into which somebody put something since.
      const made = all.flatMap((a) => a.made ?? []);
      const remove = (from: Shown, undone: () => void): Promise<boolean>[] =>
        made
          .filter((g) => from.project.groups?.some((x) => x.id === g) && !from.tasks.some((t) => t.groupId === g) && !Object.values(from.project.inGroup ?? {}).includes(g))
          .map((g, i) => this.send(i ? this.ahead! : from, { type: 'remove_group', projectId: id, groupId: g }, (p, t) => removeGroup(p, t, g), before, i ? () => {} : undone));
      const back = act && this.send(on, { type: 'arrange_map', projectId: id, ...act }, (p, t) => arrange(p, t, act), before, again);
      const done = back ? [back, ...remove(this.ahead!, () => {})] : remove(on, again);
      if (done.length) return { to: first, done: Promise.all(done).then((all) => all.every(Boolean)) };
      if (which) return null; // others changed all of it since
    }
  }

  private do(on: Shown, body: WindowCommandBody, change: (p: Project, t: Task[]) => unknown, before: Omit<Before, 'projectId'> & Pick<Act, 'made'>, said?: string): Promise<boolean> {
    const was = standOf(on.project, on.tasks);
    const to = { ...before, projectId: on.project.id };
    const act: Act = { ...to, was, is: was, nr: ++this.nr };
    const done = this.send(on, body, change, to, () => (this.acts = this.acts.filter((a) => a !== act)), said);
    act.is = standOf(this.ahead!.project, this.ahead!.tasks);
    this.acts = [...this.acts, act].slice(-MOST);
    return done;
  }

  private async send(on: Shown, body: WindowCommandBody, change: (p: Project, t: Task[]) => unknown, before: Before, undone: () => void, said?: string): Promise<boolean> {
    const next = { project: { ...on.project }, tasks: on.tasks.map((t) => ({ ...t })) };
    change(next.project, next.tasks);
    this.ahead = next;
    this.open++;
    this.changed();
    const ok = await this.run(body, said).then(
      () => true,
      () => false, // run() has said why
    );
    this.open--;
    if (!ok) {
      undone();
      if (!this.refused.has(before.projectId)) this.refused.set(before.projectId, before);
    }
    if (!this.open) {
      this.ahead = null;
      for (const to of this.refused.values()) this.back(to);
      this.refused.clear();
      this.changed();
    }
    return ok;
  }
}

// What the app itself placed is told to the engine once. When it refused that, or the way there broke, it is told again as soon as `on` is
// another one, the connection and what the engine keeps, and never before: so nothing is sent again and again.
export class Teller<T> {
  private told = '';
  private refused: string | null = null;
  constructor(private send: (what: T) => Promise<boolean>, private failed: () => void) {}
  // The engine is about to forget it all: also the same places are told once more.
  forget(): void {
    this.told = '';
  }
  tell(what: T, on: string): void {
    const text = JSON.stringify(what);
    if (text === this.told || on === this.refused) return;
    this.told = text;
    void this.send(what).then((ok) => {
      if (ok) return;
      [this.told, this.refused] = ['', on];
      this.failed();
    });
  }
}
