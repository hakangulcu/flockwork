// Which task a text is about, as far as it says so itself: what an order to an agent names, or a word to the user. For a lead that has
// many tasks (unheard.ts). A folder, a branch or an id is one task's own. A name can be a word like any other: it counts only where nothing
// of the first kind stands, and says nothing for certain where it stands for two.
import type { Chat, Id, Task } from '../shared/protocol.js';
import { fold } from '../shared/text.js';

type Names = [text: string, tasks: Set<Id>][];

const WORD = /[\p{L}\p{N}]/u;

export class TaskNames {
  private readonly own: Names;
  private readonly names: Names;

  // Of the tasks of one project, with the chats that are in them.
  constructor(tasks: Iterable<Task>, chats: Iterable<Chat>) {
    const [own, names] = [new Map<string, Set<Id>>(), new Map<string, Set<Id>>()];
    const add = (to: typeof own, text: string | null | undefined, id: Id) => {
      const t = fold((text ?? '').trim());
      if (t.length > 1) to.set(t, (to.get(t) ?? new Set()).add(id));
    };
    const ids = new Set<Id>();
    for (const t of tasks) {
      ids.add(t.id);
      for (const x of [t.id, t.branch, t.codeBranch, t.worktreePath, t.codeWorktreePath]) if (x !== t.baseBranch) add(own, x, t.id);
      add(names, t.name, t.id);
      if (t.pull) for (const x of [`#${t.pull.number}`, `pull/${t.pull.number}`, `pull request ${t.pull.number}`, `pr ${t.pull.number}`]) add(names, x, t.id);
    }
    for (const c of chats) {
      if (!c.taskId || !ids.has(c.taskId)) continue;
      add(own, c.id, c.taskId);
      add(names, c.name, c.taskId);
    }
    // The longest first: "Search filter" is not "Search".
    [this.own, this.names] = [own, names].map((m) => [...m].sort((a, b) => b[0].length - a[0].length)) as [Names, Names];
  }

  in(text: string): Set<Id> {
    const own = found(this.own, fold(text));
    return own.size ? own : found(this.names, fold(text));
  }
}

function found(names: Names, text: string): Set<Id> {
  const out = new Set<Id>();
  let left = text;
  for (const [name, tasks] of names) {
    for (let i = left.indexOf(name); i >= 0; i = left.indexOf(name, i + name.length)) {
      const [before, after, next] = [left[i - 1] ?? '', left[i + name.length] ?? '', left[i + name.length + 1] ?? ''];
      if ((WORD.test(before) && WORD.test(name[0]!)) || WORD.test(after) || (/[-_]/.test(after) && WORD.test(next))) continue;
      for (const id of tasks) out.add(id);
      left = `${left.slice(0, i)}${'\0'.repeat(name.length)}${left.slice(i + name.length)}`;
    }
  }
  return out;
}
