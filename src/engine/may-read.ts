// What a question to a model may hold, on an account that is not the chat's own (sort.ts): a chat, and the name of a group on the map. An
// account reads a chat when no wall stands between them and the chat's own rules allow the account and the model. A name can come from
// others too, so the app keeps from now on
// - who was ever in a group: its name stands for all of them, also for those that were removed or left it;
// - who ever led or started a chat: its name and its first words can come from that one, also when that one has gone.
// Both are settings, which no window gets. Where the app does not know whose words they are, it says no as soon as a wall or a rule
// stands anywhere that this account could run into.
import { CHAT, isChat } from '../shared/arranged.js';
import { usedAccount, type Account, type Chat, type Id, type Project, type Task } from '../shared/protocol.js';
import { isMap, isText, listOf, saved } from './saved.js';
import type { Store } from './store.js';

const HAD = 'groups-had:'; // and the id of a project: by group, the keys (Project.places) that were ever in it
const OPENED = 'opened-by:'; // and the id of a chat: who led or started it
const UNKNOWN = '?';
const AT_ONCE_MS = 2_000; // between a message and the line of it in the file of the one that got it

export interface MayReadDeps {
  store: Store;
  chats(): Iterable<Chat>; // also removed ones, and those that left the map
  tasks(): Iterable<Task>; // all of them
  chatsOf(task: Task): Chat[]; // who is or was in it
  callersOf(chatId: Id): Id[]; // who ran it with a command
  separate(accountId: Id): boolean;
  wall(accountId: Id, chat: Chat): boolean;
  refuses(chat: Chat, account: Account, model: string): boolean; // the rules of the chat
  anyLimit(accountId: Id): boolean; // a wall or a rule stands somewhere
}
export interface Reader {
  account: Account;
  model: string;
}

export class MayRead {
  private readonly openers = new Map<Id, readonly string[]>(); // as it is on the disk

  constructor(private readonly deps: MayReadDeps) {}

  // Groups from before the app kept this may have had others.
  start(projects: Iterable<Project>): void {
    for (const p of projects) if (!this.deps.store.setting(HAD + p.id)) this.keepGroups(p, [UNKNOWN]);
  }

  // Before and after each change of who is in a group.
  keepGroups(project: Project, before: readonly string[] = []): void {
    if (!project.groups?.length) return;
    const { store, tasks } = this.deps;
    const was = store.setting(HAD + project.id);
    const had = this.had(project.id);
    const now = [...[...tasks()].flatMap((t): [string, Id][] => (t.projectId === project.id && t.groupId ? [[t.id, t.groupId]] : [])), ...Object.entries(project.inGroup ?? {})];
    const stay = new Set([...project.groups.map((g) => g.id), ...(project.free?.gone ?? [])]);
    const next = Object.fromEntries([...stay].map((id) => [id, [...new Set([...(had[id] ?? before), ...now.flatMap(([key, g]) => (g === id ? [key] : []))])]]));
    const text = JSON.stringify(next);
    if (text !== was) store.putSetting(HAD + project.id, text);
  }
  private had(projectId: Id): Record<Id, string[]> {
    const all = saved(this.deps.store, HAD + projectId);
    return isMap(all) ? Object.fromEntries(Object.entries(all).map(([id, keys]) => [id, listOf(keys, isText)])) : {};
  }

  // Whenever a chat is written.
  keepOpeners(chat: Chat): void {
    const ids = [chat.parentId, chat.startedBy?.chatId].flatMap((id) => id ?? []);
    if (!ids.length && !chat.startedBy && chat.found !== 'command') return;
    const was = this.openersOf(chat.id);
    if (ids.length ? ids.every((id) => was.includes(id)) : was.length) return;
    const next = ids.length ? [...new Set([...was.filter((id) => id !== UNKNOWN), ...ids])] : [UNKNOWN];
    this.deps.store.putSetting(OPENED + chat.id, JSON.stringify(next));
    this.openers.set(chat.id, next);
  }
  private openersOf(chatId: Id): readonly string[] {
    const known = this.openers.get(chatId) ?? listOf(saved(this.deps.store, OPENED + chatId), isText);
    this.openers.set(chatId, known);
    return known;
  }

  // Its lines, whoever wrote them.
  chat(by: Reader, chat: Chat): boolean {
    const { deps } = this;
    return !deps.separate(usedAccount(chat) ?? '') && !deps.wall(by.account.id, chat) && !deps.refuses(chat, by.account, by.model);
  }

  // Its name and first words, which can be those of the one that opened it.
  name(by: Reader, chat: Chat): boolean {
    const { store, callersOf } = this.deps;
    const first = store.firstWritten(chat.id);
    // Of a line from outside only the messages of that time say who wrote it: in the file it is the user's.
    const wrote = first && !first.item.messageId ? [first.item.from, ...store.sendersUpTo(chat.id, new Date(Date.parse(first.at) + AT_ONCE_MS).toISOString())] : [];
    const ids = [...this.openersOf(chat.id), ...callersOf(chat.id), ...wrote].filter((id) => id !== 'user' && id !== 'app');
    return this.chat(by, chat) && this.all(by, ids);
  }

  private all(by: Reader, ids: Iterable<Id>): boolean {
    const known = new Map([...this.deps.chats()].map((c) => [c.id, c]));
    return [...ids].every((id) => (known.has(id) ? this.chat(by, known.get(id)!) : !this.deps.anyLimit(by.account.id)));
  }

  // The name of a group: he can have written it with any of them before his eyes.
  group(by: Reader, project: Project, groupId: Id): boolean {
    const { deps } = this;
    this.keepGroups(project);
    const tasks = new Map([...deps.tasks()].map((t) => [t.id, t]));
    const chats = [...deps.chats()];
    const ids = new Set<Id>();
    const add = (id: Id) => {
      if (ids.has(id)) return;
      ids.add(id);
      const c = chats.find((x) => x.id === id);
      for (const led of chats) if (led.parentId === id) add(led.id);
      const task = tasks.get(c?.taskId ?? '');
      if (task) for (const other of deps.chatsOf(task)) add(other.id);
    };
    for (const key of this.had(project.id)[groupId] ?? [UNKNOWN]) {
      const task = tasks.get(key);
      if (task) for (const c of deps.chatsOf(task)) add(c.id);
      else add(isChat(key) ? key.slice(CHAT.length) : UNKNOWN);
    }
    return this.all(by, ids);
  }
}
