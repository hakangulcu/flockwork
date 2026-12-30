// To which of the user's groups on the map a new chat belongs. It is looked at once, when the chat comes onto the map, and by facts only: no
// model is asked. The first of these that says something counts:
// 1. a chat of the group leads it, or started it;
// 2. it works in the same worktree, which is not the main folder;
// 3. it has the same pull request.
// Where that points to two groups it goes into none. That two chats talk says nothing. What the user did himself always wins, and a chat
// that was here before the first group stays where it is.
import { CHAT } from '../shared/arranged.js';
import type { Chat, Id, Project, Task } from '../shared/protocol.js';
import type { GitPlace } from './repos.js';

export interface Seen {
  chat(id: Id | null | undefined): Chat | undefined; // on the map
  task(id: Id): Task | undefined;
  inTask(id: Id): Iterable<Chat>; // the chats that are in this one, also those that left the map because they are older
}

export interface BelongsDeps extends Seen {
  project(id: Id): Project | undefined;
  chats(): Iterable<Chat>; // with the ones that left it because they are older
  tasks(): Iterable<Task>;
  worktreesOf(task: Task): string[];
  placeOf(folder: string): Promise<GitPlace | null>;
  starters(): Promise<void>; // the app has looked who started the chats of the Claude app
  put(project: Project, key: string, group: Id): void;
  log(line: string): void;
}

// Which one of Project.places it is, as the map has it: a task stands for the chat that leads it. Null: it goes where another chat of
// its task goes.
export function keyOf(seen: Seen, chat: Chat): string | null {
  const task = openTask(seen, chat);
  return !task ? CHAT + chat.id : leadIn(seen, task.id)?.id === chat.id ? task.id : null;
}
// The chat of a task for which the task stands on the map.
export function leadIn(seen: Pick<Seen, 'chat' | 'inTask'>, taskId: Id): Chat | undefined {
  for (const c of seen.inTask(taskId)) if (!c.parentId || seen.chat(c.parentId)?.taskId !== taskId) return c;
  return undefined;
}
export function groupOf(seen: Seen, project: Project, chat: Chat): Id | null {
  const task = openTask(seen, chat);
  const id = task ? task.groupId : project.inGroup?.[CHAT + chat.id];
  return project.groups?.some((g) => g.id === id) ? id! : null;
}
function openTask(seen: Seen, chat: Chat): Task | undefined {
  const task = seen.task(chat.taskId ?? '');
  return task?.status === 'open' ? task : undefined;
}

const pullKey = (p: { repo: string; number: number }): string => `${p.repo.toLowerCase()}#${p.number}`;

export class Belongs {
  constructor(private readonly deps: BelongsDeps) {}

  private readonly looking = new Set<Set<string>>(); // for each look that runs: the keys that the user moved since it began

  // The user moved these himself.
  byHand(keys: Iterable<string>): void {
    for (const moved of this.looking.size ? this.looking : []) for (const key of keys) moved.add(key);
  }

  // Called once in the life of a chat.
  async came({ id, projectId }: Chat): Promise<void> {
    const { deps } = this;
    if (!deps.project(projectId)?.groups?.length) return;
    const moved = new Set<string>();
    this.looking.add(moved);
    try {
      await new Promise(setImmediate); // what the app read of it is there then
      if (deps.chat(id)?.found === 'claude_app') await deps.starters();
      const [chat, project] = [deps.chat(id), deps.project(projectId)];
      if (!chat || !project || chat.projectId !== projectId || !this.freeKey(project, chat)) return;
      const group = await this.find(project, chat);
      // The user may have put it somewhere meanwhile, or taken the group away.
      const key = deps.chat(id) === chat && deps.project(projectId) === project && this.freeKey(project, chat);
      if (key && !moved.has(key) && project.groups?.some((g) => g.id === group)) deps.put(project, key, group!);
    } catch (err) {
      deps.log(`looking to which group a new chat belongs failed: ${err instanceof Error ? err.name : 'error'}`);
    } finally {
      this.looking.delete(moved);
    }
  }

  // Null: it is in a group, or the user said that it is in none.
  private freeKey(project: Project, chat: Chat): string | null {
    const key = keyOf(this.deps, chat);
    return key && !groupOf(this.deps, project, chat) && !project.free?.none?.includes(key) ? key : null;
  }

  private async find(project: Project, chat: Chat): Promise<Id | null> {
    const { deps } = this;
    // Who is led stands beside the one that leads, also when that one is in no group.
    const lead = deps.chat(chat.parentId);
    if (lead?.projectId === project.id) return groupOf(deps, project, lead);
    const others = [...deps.chats()].filter((c) => c.projectId === project.id && c.id !== chat.id);
    const starter = others.find((c) => c.id === chat.startedBy?.chatId);
    const its = starter && groupOf(deps, project, starter);
    if (its) return its;

    const tasks = [...deps.tasks()].filter((t) => t.projectId === project.id && t.status === 'open');
    const own = tasks.find((t) => t.id === chat.taskId);
    const inGroups = [
      ...tasks.map((t) => ({ group: t.groupId, folders: deps.worktreesOf(t), pulls: t.pull ? [t.pull] : [] })),
      ...others.map((c) => ({ group: groupOf(deps, project, c), folders: [c.cwd], pulls: c.pulls ?? [] })),
    ].filter((x) => x.group);
    const only = (hits: typeof inGroups): Id | null | undefined => {
      const groups = new Set(hits.map((x) => x.group!));
      return groups.size > 1 ? null : [...groups][0];
    };

    const places = new Map<string, Promise<GitPlace | null>>();
    const place = (folder: string) => places.get(folder) ?? places.set(folder, deps.placeOf(folder)).get(folder)!;
    const worktrees = async (folders: readonly string[]) => (await Promise.all(folders.map(place))).flatMap((p) => (p && p.worktreePath !== p.repoPath ? [p.worktreePath] : []));
    const here = new Set(await worktrees([chat.cwd, ...(own ? deps.worktreesOf(own) : [])]));
    if (here.size) {
      const same = await Promise.all(inGroups.map(async (x) => (await worktrees(x.folders)).some((w) => here.has(w))));
      const found = only(inGroups.filter((_, i) => same[i]));
      if (found !== undefined) return found;
    }
    const pulls = new Set([...(chat.pulls ?? []), ...(own?.pull ? [own.pull] : [])].map(pullKey));
    return only(inGroups.filter((x) => x.pulls.some((p) => pulls.has(pullKey(p))))) ?? null;
  }
}
