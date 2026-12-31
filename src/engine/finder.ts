// Shows the chats that are open on this Mac outside the app (Claude, also in its app, and agy) by themselves, in the project
// of the folder they run in. Only a view: nothing here starts a turn, writes to a CLI's file or sends a message to a chat.
// - A look every two seconds, or every second while a chat works, reads the list of processes and what the CLIs say of
//   themselves. A session that nobody sits at (claude -p, a program) is left out, unless a chat of the app started it
//   (started.ts): then it stands under that chat, in its project and task, wherever it runs.
// - A chat found once is followed like any outside chat (outside.ts), which also says when it is closed there. It leaves the
//   map 30 minutes later (one of the Claude app not while its question to the user is open), or at once when its terminal went on with another session (/clear, /resume). Opened again, it is
//   the same chat. 14 days after it was closed the app drops its copy, unless it holds more than the CLI's file does.
// - What the user took out of the app, a chat or a project, is not found again.
import { existsSync, promises as fs, statSync } from 'node:fs';
import path from 'node:path';
import { appError } from '../shared/clean.js';
import type { Account, Chat, Id, Project } from '../shared/protocol.js';
import { endedAsking } from '../shared/says.js';
import { realPath, type Process } from './adapters/common.js';
import type { Adapter, DescribedSession, OpenSession } from './adapters/types.js';
import { gitPlace, inTempFolder } from './repos.js';
import type { ProcessTable } from './process-table.js';
import type { StartedChats } from './started.js';

const LOOK_MS = 2_000;
export const CLOSED_STAYS_MS = 30 * 60_000;
const COPY_KEPT_MS = 14 * 24 * 60 * 60_000;
const NO_PLACE_MS = 30_000; // a session that has no place in the app is looked at again after this
const FIRST_MS = 60_000; // so long others wait for the first look, at most
const LATE_MS = 30_000; // a run that ended before its file could be read is looked for this long

type Known = OpenSession & { accountId: Id; sessionId: string };

export interface FinderDeps {
  home: string;
  now(): number;
  closing(): boolean;
  on(): boolean; // the switch in Setup
  busy(): boolean; // a chat works: it may start another one, which can be over in seconds
  started: StartedChats;
  processes: ProcessTable;
  accounts(): Account[];
  adapterOf(account: Account): Adapter | undefined;
  foundChats(): Chat[]; // on the map
  leftChats(): Chat[]; // found ones that are not
  chatWith(accountId: Id, sessionId: string): Chat | undefined; // on the map
  holds(sessionId: string): boolean; // a chat of the app, or one the user took out of it
  held(): ReadonlySet<string | null>; // all the sessions that `holds` says yes to
  goneWorktree(cwd: string): string | null | undefined; // the repository of a task whose worktree held this folder; null: not known; undefined: it held none
  removedProjectAt(folder: string): Project | undefined;
  // Puts it on the map, or back on it: where the chat that started it is, else in the user's project that holds it, else in
  // a found one for the folder.
  show(session: Known, chat: DescribedSession, place: string | Chat): Promise<Chat | null>;
  shown(chat: Chat, session: Known): Promise<void>; // it is on the map and open now
  leave(chats: Chat[]): void;
  closed(chat: Chat): void; // one off the map is not open now
  drop(chat: Chat): boolean; // the app's copy; false: it stays, for what only the app has of it
  sessions(open: readonly OpenSession[], processes: readonly Process[]): void; // all that this look saw, once those that show are on the map
  pastMessages(): Promise<void>; // of all found chats whose past is not read yet, whoever brought them in
  log(line: string): void;
}

export class ChatFinder {
  private timer: NodeJS.Timeout | null = null;
  private skipped = false; // every second look, while nothing works
  private running: Promise<void> | null = null;
  reads = false; // the first look goes on: with many chats open it takes a while
  private readonly openIn = new Map<string, string>(); // process -> the session it had open at the last look
  private readonly noPlace = new Map<string, number>(); // session -> when to look at it again
  private readonly kept = new Set<Id>(); // off the map, and never dropped
  private readonly placed = new Set<Id>(); // on the map, and its folder is known to be the one it runs in now
  private readonly unplaced = new Map<Id, { since: number; again: number }>(); // the others: when to look again
  private readonly failed = new Set<string>(); // what was logged already
  // Runs whose session is not on the map yet, by process: some are over before their file is there.
  private readonly late = new Map<string, { s: OpenSession & { sessionId: string }; process: Process; adapter: Adapter; until: number }>();

  constructor(
    private readonly deps: FinderDeps,
    private readonly lookMs = LOOK_MS,
  ) {}

  // Settles when the first look is over, or takes too long: what waits for it goes on then.
  async start(): Promise<void> {
    this.timer ??= setInterval(() => {
      this.skipped = !this.skipped && !this.deps.busy();
      if (!this.skipped) void this.look();
    }, this.lookMs / 2);
    this.timer.unref();
    this.reads = this.deps.on();
    await Promise.race([this.look(), new Promise((resolve) => setTimeout(resolve, FIRST_MS).unref())]);
    this.reads = false;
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
    else {
      this.late.clear();
      this.deps.leave(this.deps.foundChats());
      void this.deps.started.settle(null);
    }
  }

  // Its session went on in another folder.
  moved(id: Id): void {
    this.placed.delete(id);
    this.unplaced.delete(id);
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
    const processes = await this.deps.processes(byProvider);
    if (!processes.length) return;
    const { started } = this.deps;
    await started.cutKnown;
    await started.findLeft(processes);
    if (!this.goesOn()) return;
    const byPid = new Map(processes.map((p) => [p.pid, p]));
    const all: { adapter: Adapter; s: OpenSession }[] = [];
    for (const [adapter, accounts] of byProvider) {
      let open: OpenSession[];
      try {
        open = await adapter.openSessions!(accounts, processes, started.belowCli(processes));
      } catch (err) {
        this.logOnce(`looking for open ${accounts[0]!.provider} chats failed: ${appError(err)}`);
        continue;
      }
      if (!this.goesOn()) return;
      this.leaveReplaced(accounts, open.filter((s) => !s.headless));
      all.push(...open.map((s) => ({ adapter, s })));
      const now = new Set(open.map((s) => s.sessionId));
      this.dropOld(this.deps.leftChats().filter((c) => accounts.some((a) => a.id === c.accountId) && !now.has(c.sessionId)));
    }
    started.look(processes, all.map(({ s }) => s));
    const depth = (s: OpenSession) => (byPid.has(s.pid) ? started.depth(byPid.get(s.pid)!) : 0);
    // A chat before those that it started, and at first the ones that wrote last: they are what the user looks for.
    const wrote = new Map(this.reads ? all.map(({ adapter, s }) => [s, this.wroteAt(adapter, s)]) : []);
    all.sort((a, b) => depth(a.s) - depth(b.s) || (wrote.get(b.s) ?? 0) - (wrote.get(a.s) ?? 0));

    for (const { adapter, s } of all) {
      const p = byPid.get(s.pid);
      const caller = p ? started.callerOf(p, s.accountId) : null;
      if (!s.sessionId || (s.headless && !caller && !(p && started.mayBeLeft(p)))) continue;
      const known = { ...s, sessionId: s.sessionId };
      if (s.headless) this.late.set(`${p!.pid} ${p!.startedAt}`, { s: known, process: p!, adapter, until: Date.now() + LATE_MS });
      if (s.accountId && (caller || !s.headless)) await this.take(adapter, { ...known, accountId: s.accountId }, p, caller);
      if (!this.goesOn()) return;
    }
    await this.takeLate(byPid);
    if (!this.goesOn()) return;
    this.deps.sessions(all.map(({ s }) => s), processes);
    await started.settle(processes);
    // Once all of them are here: a message belongs to two.
    await this.deps.pastMessages();
  }

  private wroteAt(adapter: Adapter, s: OpenSession): number {
    const account = this.deps.accounts().find((a) => a.id === s.accountId);
    const file = account && s.sessionId && adapter.sessionFile?.(account, s.sessionId, s.cwd);
    return (file && statSync(file, { throwIfNoEntry: false })?.mtimeMs) || 0;
  }

  private goesOn(): boolean {
    return !this.deps.closing() && this.deps.on();
  }

  // Shows one session, with what the chat that started it asked it.
  private async take(adapter: Adapter, s: Known, p: Process | undefined, caller: Chat | null): Promise<void> {
    const { started, chatWith } = this.deps;
    await this.found(adapter, s, caller).catch((err: unknown) => this.logOnce(`showing an open chat failed: ${appError(err)}`));
    if (!this.goesOn()) return;
    const shown = chatWith(s.accountId, s.sessionId);
    if (!shown || !p || !s.headless) return;
    started.ran(shown, p);
    this.late.delete(`${p.pid} ${p.startedAt}`);
  }

  // The runs that ended before they were on the map: their session files say whose they are.
  private async takeLate(byPid: ReadonlyMap<number, Process>): Promise<void> {
    for (const [key, { s, process, adapter, until }] of this.late) {
      if (byPid.get(process.pid)?.startedAt === process.startedAt) continue;
      if (Date.now() > until) this.late.delete(key);
      const accounts = this.deps.accounts().filter((a) => this.deps.adapterOf(a) === adapter);
      const owner = s.accountId ?? accounts.find((a) => existsSync(adapter.sessionFile?.(a, s.sessionId, s.cwd) ?? ''))?.id;
      const caller = owner ? this.deps.started.callerOf(process, owner) : null;
      if (owner && caller) await this.take(adapter, { ...s, accountId: owner }, process, caller);
      if (!this.goesOn()) return;
    }
  }

  private async found(adapter: Adapter, s: Known, caller: Chat | null): Promise<void> {
    const here = this.deps.foundChats().find((c) => c.accountId === s.accountId && c.sessionId === s.sessionId);
    if (here) {
      await this.deps.shown(here, s);
      if (!this.placed.has(here.id)) await this.place(adapter, here, s);
      return;
    }
    const key = `${s.accountId} ${s.sessionId}`;
    if ((!caller && (this.noPlace.get(key) ?? 0) > this.deps.now()) || this.deps.holds(s.sessionId)) return;
    const account = this.deps.accounts().find((a) => a.id === s.accountId);
    const chat = account && (await adapter.describeSession?.(account, s));
    if (!chat) return; // nothing is written yet
    const place = caller ?? (await this.folderOf(chat.cwd));
    if (!place) {
      this.noPlace.set(key, this.deps.now() + NO_PLACE_MS);
      return;
    }
    const shown = this.goesOn() ? await this.deps.show(s, chat, place) : null;
    if (shown && !chat.unplaced) this.placed.add(shown.id);
  }

  // A chat on the map stands in the project of the folder that its session is in now, and goes on here in that folder. One
  // that a chat started stays with that chat. The file can go there some time before a line in it names the folder: until
  // then it is looked at again, less and less often.
  private async place(adapter: Adapter, here: Chat, s: Known): Promise<void> {
    const now = Date.now();
    const { since, again } = this.unplaced.get(here.id) ?? { since: now, again: 0 };
    if (now < again) return;
    this.placed.add(here.id);
    this.unplaced.delete(here.id);
    const account = this.deps.accounts().find((a) => a.id === s.accountId);
    const chat = here.parentId ? null : account && (await adapter.describeSession?.(account, s));
    if (chat?.unplaced) {
      this.placed.delete(here.id);
      this.unplaced.set(here.id, { since, again: now + Math.min(now - since, NO_PLACE_MS) });
      return;
    }
    if (!chat || chat.cwd === here.cwd) return;
    const folder = await this.folderOf(chat.cwd);
    if (folder && this.goesOn() && this.deps.foundChats().includes(here)) await this.deps.show(s, chat, folder);
  }

  // The repository of a folder, also when that is a worktree of it, else the folder itself; the nearest one that is still
  // there. Null: no place for a project.
  async folderOf(cwd: string): Promise<string | null> {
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
    const found = this.deps.foundChats();
    const held = found.length ? this.deps.held() : new Set<string | null>(); // at once for all: that asks every chat
    const gone = found.filter((c) => !accounts.has(c.accountId) || held.has(c.sessionId) || (c.closedAt && now - Date.parse(c.closedAt) >= CLOSED_STAYS_MS && !endedAsking(c)));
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
