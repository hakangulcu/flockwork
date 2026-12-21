// Shows the chats that are open on this Mac outside the app (Claude, also in its app, and agy) by themselves, in the project
// of the folder they run in. Only a view: nothing here starts a turn, writes to a CLI's file or sends a message to a chat.
// - A look every two seconds reads the list of processes and what the CLIs say of themselves. A session that nobody sits at
//   (claude -p, a program) is left out.
// - A chat found once is followed like any outside chat (outside.ts), which also says when it is closed there. It leaves the
//   map 30 minutes later, or at once when its terminal went on with another session (/clear, /resume). Opened again, it is
//   the same chat. 14 days after it was closed the app drops its copy, unless it holds more than the CLI's file does.
// - What the user took out of the app, a chat or a project, is not found again.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { appError } from '../shared/clean.js';
import type { Account, Chat, Id, Project } from '../shared/protocol.js';
import { realPath, type Process } from './adapters/common.js';
import type { Adapter, DescribedSession, OpenSession } from './adapters/types.js';
import { gitPlace, inTempFolder } from './repos.js';

const LOOK_MS = 2_000;
const CLOSED_STAYS_MS = 30 * 60_000;
const COPY_KEPT_MS = 14 * 24 * 60 * 60_000;
const NO_PLACE_MS = 30_000; // a session that has no place in the app is looked at again after this

type Known = OpenSession & { accountId: Id; sessionId: string };

export interface FinderDeps {
  home: string;
  now(): number;
  closing(): boolean;
  on(): boolean; // the switch in Setup
  processes(): Promise<Process[]>;
  accounts(): Account[];
  adapterOf(account: Account): Adapter | undefined;
  foundChats(): Chat[]; // on the map
  leftChats(): Chat[]; // found ones that are not
  holds(accountId: Id, sessionId: string): boolean; // a chat of the app, or one the user took out of it
  goneWorktree(cwd: string): string | null | undefined; // the repository of a task whose worktree held this folder; null: not known; undefined: it held none
  removedProjectAt(folder: string): Project | undefined;
  // Puts it on the map, or back on it: in the user's project that holds it, else in a found one for `folder`.
  show(session: Known, chat: DescribedSession, folder: string): Promise<Chat | null>;
  shown(chat: Chat, session: Known): Promise<void>; // it is on the map and open now
  leave(chats: Chat[]): void;
  closed(chat: Chat): void; // one off the map is not open now
  drop(chat: Chat): boolean; // the app's copy; false: it stays, for what only the app has of it
  pastMessages(chat: Chat): Promise<void>;
  log(line: string): void;
}

export class ChatFinder {
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  private readonly openIn = new Map<string, string>(); // process -> the session it had open at the last look
  private readonly noPlace = new Map<string, number>(); // session -> when to look at it again
  private readonly kept = new Set<Id>(); // off the map, and never dropped
  private readonly failed = new Set<string>(); // what was logged already

  constructor(
    private readonly deps: FinderDeps,
    private readonly lookMs = LOOK_MS,
  ) {}

  start(): void {
    this.timer ??= setInterval(() => void this.look(), this.lookMs);
    this.timer.unref();
    void this.look();
  }

  shutdown(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  // The user turned the switch.
  switched(): void {
    this.noPlace.clear();
    for (const c of this.deps.leftChats()) c.closedAt = null; // it did not look meanwhile: the 14 days begin now
    if (this.deps.on()) void this.look();
    else this.deps.leave(this.deps.foundChats());
  }

  look(): Promise<void> {
    if (this.deps.closing()) return Promise.resolve();
    return (this.running ??= this.lookNow()
      .catch((err: unknown) => void this.logOnce(`looking for open chats failed: ${appError(err)}`))
      .finally(() => (this.running = null)));
  }

  private async lookNow(): Promise<void> {
    this.clearUp();
    if (!this.deps.on()) return;
    const byProvider = new Map<Adapter, Account[]>();
    for (const account of this.deps.accounts()) {
      const adapter = this.deps.adapterOf(account);
      if (adapter?.openSessions) byProvider.set(adapter, [...(byProvider.get(adapter) ?? []), account]);
    }
    if (!byProvider.size) return;
    const processes = await this.deps.processes();
    if (!processes.length) return;
    const fresh: Chat[] = [];
    for (const [adapter, accounts] of byProvider) {
      let open: OpenSession[];
      try {
        open = await adapter.openSessions!(accounts, processes);
      } catch (err) {
        this.logOnce(`looking for open ${accounts[0]!.provider} chats failed: ${appError(err)}`);
        continue;
      }
      if (!this.goesOn()) return;
      const all = new Set(open.map((s) => s.sessionId));
      open = open.filter((s) => !s.headless);
      this.leaveReplaced(accounts, open);
      const seen = new Set<string>();
      for (const s of open) {
        if (!s.sessionId || !s.accountId || seen.has(s.sessionId)) continue;
        seen.add(s.sessionId);
        const chat = await this.found(adapter, s as Known).catch((err: unknown) => this.logOnce(`showing an open chat failed: ${appError(err)}`));
        if (!this.goesOn()) return;
        if (chat) fresh.push(chat);
      }
      this.dropOld(this.deps.leftChats().filter((c) => accounts.some((a) => a.id === c.accountId) && !all.has(c.sessionId)));
    }
    // Once all of them are here: a message belongs to two.
    for (const chat of fresh) if (this.goesOn()) await this.deps.pastMessages(chat);
  }

  private goesOn(): boolean {
    return !this.deps.closing() && this.deps.on();
  }

  // The new chat, if there is one now.
  private async found(adapter: Adapter, s: Known): Promise<Chat | null> {
    const here = this.deps.foundChats().find((c) => c.accountId === s.accountId && c.sessionId === s.sessionId);
    if (here) {
      await this.deps.shown(here, s);
      return null;
    }
    const key = `${s.accountId} ${s.sessionId}`;
    if ((this.noPlace.get(key) ?? 0) > this.deps.now() || this.deps.holds(s.accountId, s.sessionId)) return null;
    const account = this.deps.accounts().find((a) => a.id === s.accountId);
    const chat = account && (await adapter.describeSession?.(account, s));
    if (!chat) return null; // nothing is written yet
    const folder = await this.folderOf(chat.cwd);
    if (!folder) {
      this.noPlace.set(key, this.deps.now() + NO_PLACE_MS);
      return null;
    }
    return this.goesOn() ? this.deps.show(s, chat, folder) : null;
  }

  // The repository of a folder, also when that is a worktree of it, else the folder itself; the nearest one that is still
  // there. Null: no place for a project.
  private async folderOf(cwd: string): Promise<string | null> {
    const home = realPath(this.deps.home);
    const repo = this.deps.goneWorktree(cwd);
    if (repo !== undefined) return repo && !this.deps.removedProjectAt(repo) ? repo : null;
    let dir = path.resolve(cwd);
    let real: string | null;
    while (!(real = await fs.realpath(dir).catch(() => null))) dir = path.dirname(dir);
    const folder = (await gitPlace(real, home))?.repoPath ?? real;
    return inTempFolder(folder, home) || this.deps.removedProjectAt(folder) ? null : folder;
  }

  // A terminal that goes on with another session has left the one before.
  private leaveReplaced(accounts: Account[], open: OpenSession[]): void {
    const provider = accounts[0]!.provider;
    const now = new Map(open.map((s) => [`${provider} ${s.pid}`, s.sessionId]));
    const left = [...this.openIn].filter(([key, sessionId]) => now.has(key) && now.get(key) !== sessionId && !open.some((s) => s.sessionId === sessionId)).map(([, sessionId]) => sessionId);
    for (const key of this.openIn.keys()) if (key.startsWith(`${provider} `)) this.openIn.delete(key);
    for (const [key, sessionId] of now) if (sessionId) this.openIn.set(key, sessionId);
    if (left.length) this.deps.leave(this.deps.foundChats().filter((c) => left.includes(c.sessionId!) && accounts.some((a) => a.id === c.accountId)));
  }

  private clearUp(): void {
    const now = this.deps.now();
    const accounts = new Set(this.deps.accounts().map((a) => a.id));
    const gone = this.deps.foundChats().filter((c) => !accounts.has(c.accountId) || this.deps.holds(c.accountId, c.sessionId!) || (c.closedAt && now - Date.parse(c.closedAt) >= CLOSED_STAYS_MS));
    if (gone.length) this.deps.leave(gone);
    if (this.deps.on()) this.dropOld(this.deps.leftChats().filter((c) => !accounts.has(c.accountId)));
  }

  // Chats off the map that are not open now.
  private dropOld(chats: Chat[]): void {
    for (const c of chats) {
      if (!c.closedAt) this.deps.closed(c);
      else if (!this.kept.has(c.id) && this.deps.now() - Date.parse(c.closedAt) >= COPY_KEPT_MS && !this.deps.drop(c)) this.kept.add(c.id);
    }
  }

  private logOnce(line: string): null {
    if (!this.failed.has(line)) this.deps.log(line);
    this.failed.add(line);
    return null;
  }
}
