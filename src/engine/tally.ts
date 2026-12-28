// What each chat, task and account used (use.ts) and whether each task moves (progress.ts), for the window: kept on the
// disk, and sent every few seconds when something changed. The engine tells it what the CLIs report; the rest it hears from
// the engine's own events. Nothing here reads a transcript.
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { setImmediate as breath } from 'node:timers/promises';
import type { DatabaseSync, StatementSync } from 'node:sqlite';
import { usedAccount, type Chat, type ChatNews, type EngineEvent, type Id, type Provider, type Task, type TaskProgress, type UseState } from '../shared/protocol.js';
import type { ImportedTranscriptEntry, LoneUsage, TurnUsage, Used } from './adapters/types.js';
import { appError } from '../shared/clean.js';
import { agentNews } from './agent-files.js';
import { Progress, progressOf, type Kept, type Stall } from './progress.js';
import type { Store } from './store.js';
import { isMap, isNumber, isText, listOf, saved } from './saved.js';
import { KEPT_MS, SLOT_MS, UseBook, bookedOn, type Mark, type UseRow } from './use.js';
import { lookInto } from './within-reach.js';
import { git } from './worktrees.js';

const SEND_MS = 3_000;
const TICK_MS = 60_000;
const AGENTS_MS = 15_000; // between two looks at the files of the agents
const AGENTS_FOR_MS = 30 * 60_000; // for so long after the last sign of a chat or its agents
const ASK_GIT_MS = 5 * 60_000; // whether a task that looks stalled changed a file after all
const FEW = 500; // rows that are read or written at once; of more, each piece takes about WORK_MS, with a pause behind it
const WORK_MS = 8;
const PRUNE_MS = 86_400_000;
const LATE = 'useLate '; // the settings with rows of a long past that are not written yet
const CUT = 'useCut'; // the chats that the end of the app cut in a turn whose replies are known
const MAX_FILES = 500; // of one worktree that are looked at

export interface TallyDeps {
  store: Store;
  now(): number;
  chat(id: Id): Chat | undefined; // also one that was removed
  chats(): Iterable<Chat>;
  tasks: ReadonlyMap<Id, Task>;
  provider(accountId: Id): Provider | undefined;
  sessionFile(accountId: Id, sessionId: string, cwd: string): string | null; // of a chat, where its CLI keeps it
  emit(event: EngineEvent): void;
  log?(line: string): void;
  busy?(): boolean; // the engine reads the open chats for the first time: the files of the agents wait
}

// A session whose agents may still write. A chat that moved has two for a while: what they use is of the account it ran on.
interface Source {
  chat: ChatNews;
  accountId: Id;
  sessionId: string;
  cwd: string;
  until: number;
  file: string | null; // null: not found yet
  findAt: number;
}

type Row = Record<string, unknown>;
type Line = Omit<UseRow, 'chatId' | 'taskId' | 'accountId'>;
const orNull = (v: unknown): number | null => (v === null ? null : Number(v));
const rowOf = (r: Row): UseRow => ({
  id: String(r.id),
  chatId: String(r.chat_id),
  taskId: r.task_id === null ? null : String(r.task_id),
  accountId: String(r.account_id),
  at: Number(r.at),
  input: orNull(r.input),
  output: orNull(r.output),
  cached: orNull(r.cached),
  cost: orNull(r.cost),
  fixed: !!r.fixed,
  agent: r.agent === null ? null : String(r.agent),
});

const isUseRow = (v: unknown): v is UseRow => isMap(v) && isText(v.id) && isText(v.chatId) && isText(v.accountId) && isNumber(v.at);
const rowOfUsed = (u: Used): Line => ({ ...u, at: Date.parse(u.at), cost: null, fixed: false });
// Something was used, and nobody says how much.
const gap = (id: string, at: number): Line => ({ id, at, input: null, output: null, cached: null, cost: null, fixed: true });

export class Tally {
  private readonly use: UseBook;
  private readonly progress: Progress;
  private readonly stalls = new Map<Id, Stall>();
  private readonly asked = new Map<Id, number>(); // when git was asked about a task last
  private readonly sent = new Map<string, string>();
  private readonly ticker: NodeJS.Timeout;
  private sender: NodeJS.Timeout | null = null;
  private closed = false;
  private readonly keepLast: StatementSync;
  private readonly sources = new Map<string, Source>();
  private readonly looker: NodeJS.Timeout;
  private looking = false;
  private readonly places = new Map<Id, { taskId: Id | null; since: number }[]>(); // the tasks of each chat, the last one last
  private readonly live = new Map<Id, { accountId: Id | null; whole: boolean; by: Map<string, Used> }>(); // the replies of the turns that run. whole: with all of their output, which a CLI without a screen tells only at the end
  private loaded = false;
  private pruning = false;
  private readonly late: { key: string; rows: UseRow[] }[] = [];
  private readonly began: number; // counting: what the app's own chats used before is not known, so neither is their agents' part told
  private readonly readTo: StatementSync;
  private readonly keepRead: StatementSync;

  constructor(private readonly deps: TallyDeps) {
    const { db } = deps.store;
    const now = deps.now();
    const get = db.prepare('SELECT * FROM used WHERE id = ?');
    const put = db.prepare('INSERT OR REPLACE INTO used (id, chat_id, account_id, at, input, output, cached, cost, fixed, agent, task_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    const mark = db.prepare('INSERT OR REPLACE INTO limit_marks (account_id, period, data) VALUES (?, ?, ?)');
    const work = db.prepare('INSERT INTO worked (chat_id, task_id, account_id, slot, ms) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO UPDATE SET ms = ms + excluded.ms');
    this.keepLast = db.prepare('INSERT OR REPLACE INTO task_progress (task_id, data) VALUES (?, ?)');
    this.use = new UseBook(
      {
        get: (id) => {
          const r = get.get(id);
          return r && rowOf(r);
        },
        put: (r) => void put.run(r.id, r.chatId, r.accountId, r.at, r.input, r.output, r.cached, r.cost, r.fixed ? 1 : 0, r.agent ?? null, r.taskId),
        mark: (m) => void mark.run(m.accountId, m.window, JSON.stringify(m)),
        work: (of, accountId, slot, ms) => void work.run(of.chatId, of.taskId ?? '', accountId, slot, ms),
      },
      now,
    );
    for (const r of db.prepare('SELECT data FROM limit_marks').all() as Row[]) this.use.loadMark(JSON.parse(String(r.data)) as Mark);
    this.load();
    for (const r of db.prepare(`SELECT key FROM settings WHERE key LIKE '${LATE}%'`).all() as Row[]) this.writeLate(String(r.key), listOf(saved(deps.store, String(r.key)), isUseRow));
    const kept = (db.prepare('SELECT task_id, data FROM task_progress').all() as Row[]).map((r) => [String(r.task_id), JSON.parse(String(r.data)) as Kept] as const);
    this.progress = new Progress((id) => deps.chat(id), kept.filter(([id]) => deps.tasks.has(id)) as [Id, Kept][], (taskId, chatId, since) => void this.askHead(taskId, chatId, since));
    this.readTo = db.prepare('SELECT read_to FROM agent_files WHERE file = ?');
    this.keepRead = db.prepare('INSERT OR REPLACE INTO agent_files (file, read_to, at) VALUES (?, ?, ?)');
    this.began = Number(deps.store.setting('useSince') ?? now);
    if (this.began === now) deps.store.putSetting('useSince', String(now));
    // What agents outside wrote while the app was closed.
    for (const c of deps.chats()) this.placesOf(c);
    for (const c of deps.chats()) if (Date.parse(c.lastTurnAt ?? c.createdAt) > now - KEPT_MS) this.watch(c, now + 2 * AGENTS_MS);
    this.looker = setInterval(() => void this.look(), AGENTS_MS);
    this.looker.unref();
    this.ticker = setInterval(() => this.tick(), TICK_MS);
    this.ticker.unref();
  }

  /* ---------- what the CLIs report ---------- */

  // The end of a turn that the app ran. how: a command that the CLI ran without a model uses nothing.
  turn(chat: ChatNews, u: TurnUsage, how: 'model' | 'command' | 'limit'): void {
    if (u.inputTokens === null && u.outputTokens === null) return how === 'command' ? void this.live.delete(chat.id) : this.cut(chat, how === 'limit');
    this.live.delete(chat.id);
    const at = this.deps.now();
    const of = { chatId: chat.id, taskId: this.taskAt(chat, at), accountId: bookedOn(usedAccount(chat)), at };
    this.deps.store.atomic(() => {
      this.use.add({ ...of, id: `turn ${chat.id} ${at}`, input: u.inputTokens, output: u.outputTokens, cached: u.cacheReadTokens, cost: u.costUsd, fixed: true }, at);
      this.use.claim(u.replies ?? [], of);
    });
    this.soon();
  }

  // A turn that ended without a number: it was stopped, or its CLI ended, or does not report. The replies that the CLI told
  // of count; without one the sum has a gap. At a limit a Claude chat without a reply was refused at once, and used nothing.
  cut(chat: ChatNews, limit = false): void {
    if (this.closed) return;
    const told = this.live.get(chat.id);
    this.live.delete(chat.id);
    if (told) this.add(chat, told.accountId, [...told.by.values()].map(rowOfUsed));
    if (told ? told.whole : limit && this.deps.provider(chat.accountId) === 'claude') return;
    const at = this.deps.now();
    this.add(chat, usedAccount(chat), [gap(`turn ${chat.id} ${at}`, at)]);
  }

  // A chat whose turn was cut by the end of the app, or of its engine.
  cutByEnd(chats: readonly Chat[]): void {
    const { store } = this.deps;
    const known = listOf(saved(store, CUT), isText);
    for (const c of chats) if (!known.includes(c.id)) this.cut(c);
    store.putSetting(CUT, '[]');
  }

  // A question of the app's own to a model, for a task or a branch without one: no chat used it, so it has a name of its own. Null: nobody knows how much.
  own(name: string, taskId: Id | null, accountId: Id, u: LoneUsage | null): void {
    const row = { id: `own ${randomUUID()}`, chatId: `app:${name}`, taskId, accountId, at: this.deps.now() };
    this.write([{ ...row, input: u?.input ?? null, output: u?.output ?? null, cached: u?.cached ?? null, cost: u?.costUsd ?? null, fixed: true }]);
  }

  // Told while they work: by a chat, whose turn's end says it all again, or by the agents of a Gemini chat, in the app or outside.
  used(chat: ChatNews, by: readonly Used[]): void {
    for (const u of by) {
      if (u.agent) continue;
      const live = this.live.get(chat.id) ?? { accountId: usedAccount(chat), whole: chat.runs === 'screen', by: new Map<string, Used>() };
      this.live.set(chat.id, live);
      live.by.set(u.id, { ...u, at: live.by.get(u.id)?.at ?? u.at });
    }
    this.add(chat, usedAccount(chat), by.filter((u) => u.agent).map(rowOfUsed));
  }

  // Read from the file of such a chat. leftOut: there was more in front of it. accountId: whose limits it used; null: nobody knows.
  read(chat: ChatNews, entries: readonly ImportedTranscriptEntry[], leftOut = false, accountId: Id | null = usedAccount(chat)): void {
    if (entries.length) this.watch(chat, this.deps.now() + 2 * AGENTS_MS); // its agents have files of their own, and it may never work again
    const rows = new Map<string, Line>();
    for (const [i, { at: when, item, key, use }] of entries.entries()) {
      const at = Date.parse(when);
      if (use) rows.set(use.id, { ...use, at, cost: null, fixed: false });
      else if (item.type === 'assistant_text') {
        const id = `line ${chat.sessionId} ${key ?? i} ${when}`;
        rows.set(id, gap(id, at));
      }
    }
    const first = Date.parse(entries[0]?.at ?? '');
    if (leftOut && first) rows.set('', gap(`left out ${chat.sessionId} ${first}`, first));
    this.add(chat, accountId, [...rows.values()]);
  }

  private add(chat: ChatNews, accountId: Id | null, rows: readonly Line[]): void {
    if (!rows.length) return;
    const all = rows.map((r) => ({ ...r, chatId: chat.id, taskId: this.taskAt(chat, r.at), accountId: bookedOn(accountId) }));
    if (all.length <= FEW) return this.write(all);
    const key = `${LATE}${randomUUID()}`;
    this.deps.store.putSetting(key, JSON.stringify(all)); // the caller goes on as if they were written
    this.writeLate(key, all);
  }

  private write(rows: readonly UseRow[]): void {
    const now = this.deps.now();
    let news = false;
    this.deps.store.atomic(() => {
      for (const r of rows) news = this.use.add(r, now) || news;
    });
    if (news) this.soon();
  }

  // The past of a chat can be ten thousand replies. What is written twice after a kill counts once, by its id.
  private writeLate(key: string, rows: UseRow[]): void {
    this.late.push({ key, rows });
    if (this.late.length === 1) void this.writesLate();
  }

  private async writesLate(): Promise<void> {
    for (let n = 0; this.late.length; ) {
      await breath();
      if (this.closed) return;
      const { key, rows } = this.late[0]!;
      const kept = this.tryTo(() => {
        for (const since = performance.now(); n < rows.length && performance.now() - since < WORK_MS; n += 50) this.write(rows.slice(n, n + 50));
        if (n >= rows.length) this.deps.store.db.prepare('DELETE FROM settings WHERE key = ?').run(key);
      });
      if (kept && n < rows.length) continue;
      this.late.shift(); // not kept: its setting is still there, and the next start of the app writes it
      n = 0;
    }
  }

  // What a timer or the end of the app writes. On a full disk that fails, and nothing may end with it.
  private tryTo(write: () => void): boolean {
    try {
      write();
      return true;
    } catch (err) {
      this.deps.log?.(`keeping what the chats used failed: ${appError(err)}`);
      return false;
    }
  }

  /* ---------- what was kept ---------- */

  // Until all of it is here no sum is told: it would be too small.
  private load(): void {
    const db = this.deps.store.asItIs();
    const oldest = this.deps.now() - KEPT_MS;
    this.inPieces(db, this.kept(db, oldest), () => {
      this.loaded = true;
      this.soon();
      void this.prune();
    });
  }

  private *kept(db: DatabaseSync, oldest: number): Generator<void> {
    for (const r of db.prepare('SELECT * FROM worked WHERE slot >= ?').iterate(Math.floor(oldest / SLOT_MS)) as Iterable<Row>)
      yield this.use.loadWork({ chatId: String(r.chat_id), taskId: String(r.task_id) || null }, String(r.account_id), Number(r.slot), Number(r.ms));
    for (const r of db.prepare('SELECT * FROM used').iterate() as Iterable<Row>) yield Number(r.at) < oldest ? undefined : this.use.load(rowOf(r));
  }

  // The first few at once: mostly that is all.
  private inPieces(db: DatabaseSync, work: Iterator<void>, done: () => void): void {
    const go = (more: (n: number) => boolean): void => {
      for (let n = 0; !this.closed; n++) {
        if (work.next().done) break;
        if (!more(n)) return void setImmediate(piece);
      }
      db.close();
      if (!this.closed) done();
    };
    const piece = () => {
      const since = performance.now();
      go((n) => n % 20 !== 19 || performance.now() - since < WORK_MS);
    };
    go((n) => n < FEW);
  }

  // Once a day, what is too old.
  private async prune(): Promise<void> {
    if (!this.loaded || this.pruning || this.deps.now() - Number(this.deps.store.setting('usePruned') ?? 0) < PRUNE_MS) return;
    this.pruning = true;
    await this.dropOld()
      .catch((err: unknown) => this.deps.log?.(`dropping what is too old failed: ${appError(err)}`)) // again at the next tick
      .finally(() => (this.pruning = false));
  }

  private async dropOld(): Promise<void> {
    const { store } = this.deps;
    const now = this.deps.now();
    const [some, files, worked] = [
      store.db.prepare('DELETE FROM used WHERE id = ?'),
      store.db.prepare('DELETE FROM agent_files WHERE at < ?'),
      store.db.prepare('DELETE FROM worked WHERE slot < ?'),
    ];
    files.run(now - KEPT_MS);
    worked.run(Math.floor((now - KEPT_MS) / SLOT_MS));
    const old: string[] = [];
    const db = store.asItIs();
    const look = function* (): Generator<void> {
      for (const r of db.prepare('SELECT id, at FROM used').iterate() as Iterable<Row>) yield void (Number(r.at) < now - KEPT_MS && old.push(String(r.id)));
    };
    await new Promise<void>((resolve) => this.inPieces(db, look(), resolve));
    for (let n = 0; n < old.length; n += 100) {
      if (this.closed) return;
      store.atomic(() => old.slice(n, n + 100).forEach((id) => some.run(id)));
      await breath();
    }
    if (!this.closed) store.putSetting('usePruned', String(now));
  }

  /* ---------- the task that it was for ---------- */

  // What a chat did before it came into a task is not of that task, and what it did in it stays there. One that the app found
  // at work in a task counts from the beginning of the task.
  private taskAt(chat: ChatNews, at: number): Id | null {
    return this.placesOf(chat).findLast((p) => p.since <= at)?.taskId ?? null;
  }

  private placesOf(chat: ChatNews): { taskId: Id | null; since: number }[] {
    const places = this.places.get(chat.id);
    if (!places) {
      const since = Date.parse((chat.found && this.deps.tasks.get(chat.taskId ?? '')?.createdAt) || chat.createdAt);
      const first = [{ taskId: chat.taskId, since: since || 0 }];
      this.places.set(chat.id, first);
      return first;
    }
    if (places.at(-1)!.taskId !== chat.taskId) places.push({ taskId: chat.taskId, since: this.deps.now() });
    return places;
  }

  /* ---------- the agents of Claude chats ---------- */

  private watch(chat: ChatNews, until: number): void {
    const { id, accountId, sessionId, cwd } = chat;
    if (!sessionId || this.deps.provider(accountId) === 'gemini') return;
    const key = `${id} ${accountId} ${sessionId}`;
    const known = this.sources.get(key);
    if (known) known.until = Math.max(known.until, until);
    else this.sources.set(key, { chat, accountId, sessionId, cwd, until, file: null, findAt: 0 });
  }

  private async look(): Promise<void> {
    if (this.looking || this.deps.busy?.()) return;
    this.looking = true;
    for (const [key, s] of this.sources) {
      if (this.closed) break;
      const now = this.deps.now();
      const chat = this.deps.chat(s.chat.id) ?? s.chat;
      if (!s.file && now >= s.findAt) {
        s.file = this.deps.sessionFile(s.accountId, s.sessionId, s.cwd);
        s.findAt = now + TICK_MS;
      }
      if (s.file) await this.readAgents(s, chat, s.file).catch(() => {}); // a file that went away under it: again at the next look
      if (now > s.until && !(chat.state === 'working' && chat.sessionId === s.sessionId)) this.sources.delete(key);
      await breath();
    }
    this.looking = false;
  }

  private async readAgents(s: Source, chat: ChatNews, file: string): Promise<void> {
    const outside = !!chat.found || chat.openElsewhere;
    const from = outside || chat.outside?.length ? 0 : this.began;
    for await (const news of agentNews(file, (f) => Number(this.readTo.get(f)?.read_to ?? 0), Math.max(from, this.deps.now() - KEPT_MS))) {
      if (this.closed) return;
      s.until = Math.max(s.until, this.deps.now() + AGENTS_FOR_MS);
      // What they cost is in the cost of the chat's turns, where the app gets one.
      const rows = news.by.map((u) => ({ ...u, at: Date.parse(u.at), cost: outside ? null : 0, fixed: false })).filter((r) => r.at >= from);
      this.deps.store.atomic(() => {
        this.add(chat, chat.found ? usedAccount(chat) : s.accountId, rows);
        this.keepRead.run(news.file, news.to, this.deps.now());
      });
    }
  }

  /* ---------- the engine's events ---------- */

  hears(e: EngineEvent): void {
    if (this.closed || e.type === 'use') return;
    const now = this.deps.now();
    if (e.type === 'chat') {
      const { id, taskId, state, removedAt, leftAt } = e.chat;
      this.placesOf(e.chat);
      if (removedAt || leftAt) this.progress.forget(id);
      if (state === 'working') this.watch(e.chat, now + AGENTS_FOR_MS);
      if (this.use.sees({ chatId: id, taskId }, bookedOn(usedAccount(e.chat)), state === 'working' && !removedAt && !leftAt, now)) this.soon();
    } else if (e.type === 'limits') {
      this.use.limits(e.limits, now);
      this.soon();
    } else {
      const taskId = this.progress.hears(e);
      if (taskId) this.moved(taskId);
    }
  }

  private moved(taskId: Id): void {
    this.stalls.delete(taskId);
    this.soon();
  }

  private tick(): void {
    const now = this.deps.now();
    this.tryTo(() => this.deps.store.atomic(() => this.use.tick(now)));
    void this.prune();
    const working = new Map<Id, Chat[]>();
    for (const c of this.deps.chats()) if (c.taskId && c.state === 'working') working.set(c.taskId, [...(working.get(c.taskId) ?? []), c]);
    for (const taskId of new Set([...working.keys(), ...this.progress.known()])) {
      const task = this.deps.tasks.get(taskId);
      const stall = task?.status === 'open' ? this.progress.stall(taskId, working.get(taskId) ?? [], now) : null;
      if (!stall) {
        this.stalls.delete(taskId);
        this.asked.delete(taskId);
      } else if (now - (this.asked.get(taskId) ?? 0) >= ASK_GIT_MS) {
        this.asked.set(taskId, now);
        void this.askGit(task!, working.get(taskId)!, stall);
      } else if (this.stalls.has(taskId)) this.stalls.set(taskId, stall);
    }
    this.soon();
  }

  // A file can change without an edit of a chat, by a command for example: git says so. When it cannot say, nobody is accused.
  private async askGit(task: Task, chats: readonly Chat[], stall: Stall): Promise<void> {
    const folders = new Set([task.codeWorktreePath, task.worktreePath, ...chats.map((c) => c.cwd)].filter((f): f is string => !!f));
    let last: Kept | null = null;
    for (const folder of folders) {
      const found = await lastChange(folder).catch(() => 'unknown' as const);
      if (found === 'unknown') {
        this.stalls.delete(task.id);
        return;
      }
      if (found && found.at > (last?.at ?? 0)) last = found;
    }
    if (this.closed) return;
    if (last && last.at > stall.since) {
      if (this.progress.made(task.id, last.at, last.kind, last.text)) this.moved(task.id);
    } else if ((this.progress.last(task.id)?.at ?? 0) <= stall.since) {
      this.stalls.set(task.id, stall);
      this.soon();
    }
  }

  // A commit can be a quiet one: the head of the repository is newer than the command that may have made it.
  private async askHead(taskId: Id, chatId: Id, since: number): Promise<void> {
    const cwd = this.deps.chat(chatId)?.cwd;
    const head = cwd ? await headOf(cwd).catch(() => null) : null;
    if (!this.closed && head && head.at >= Math.floor(since / 1000) * 1000 && this.progress.made(taskId, head.at, head.kind, head.text)) this.moved(taskId);
  }

  /* ---------- to the window ---------- */

  state(): { use?: UseState; progress: TaskProgress[] } {
    return {
      ...(this.loaded ? { use: this.use.state(this.deps.now()) } : {}),
      progress: [...this.progress.known()].flatMap((id) => {
        const last = this.progress.last(id);
        const stall = this.stalls.get(id) ?? null;
        return this.deps.tasks.has(id) && (last || stall || this.sent.has(`progress ${id}`)) ? [progressOf(id, last, stall)] : [];
      }),
    };
  }

  private soon(): void {
    if (this.sender || this.closed) return;
    this.sender = setTimeout(() => this.send(), SEND_MS);
    this.sender.unref();
  }

  private send(): void {
    this.sender = null;
    const { use = { chats: [], tasks: [], accounts: [] }, progress } = this.state();
    const fresh = <T>(kind: string, list: readonly T[], id: (x: T) => Id): T[] =>
      list.filter((x) => {
        const [key, text] = [`${kind} ${id(x)}`, JSON.stringify(x)];
        if (this.sent.get(key) === text) return false;
        this.sent.set(key, text);
        return true;
      });
    const chats = fresh('chat', use.chats, (x) => x.chatId);
    const tasks = fresh('task', use.tasks, (x) => x.taskId);
    const accounts = fresh('account', use.accounts, (x) => x.accountId);
    const moved = fresh('progress', progress, (x) => x.taskId);
    if (moved.length) this.keep(moved);
    if (chats.length || tasks.length || accounts.length || moved.length) this.deps.emit({ type: 'use', use: { chats, tasks, accounts }, progress: moved });
  }

  private keep(moved: readonly TaskProgress[]): void {
    const write = () => {
      for (const { taskId } of moved) {
        const last = this.progress.last(taskId);
        if (last) this.keepLast.run(taskId, JSON.stringify(last));
      }
    };
    this.tryTo(() => this.deps.store.atomic(write));
  }

  shutdown(): void {
    if (this.closed) return;
    const { store } = this.deps;
    const write = () => {
      this.use.tick(this.deps.now());
      const cut: Id[] = [];
      for (const [id, told] of this.live) {
        const chat = this.deps.chat(id);
        if (!chat) continue;
        this.write([...told.by.values()].map(rowOfUsed).map((r) => ({ ...r, chatId: id, taskId: this.taskAt(chat, r.at), accountId: bookedOn(told.accountId) })));
        if (told.whole) cut.push(id);
      }
      store.putSetting(CUT, JSON.stringify(cut));
    };
    this.tryTo(() => store.atomic(write));
    this.keep(this.state().progress);
    this.closed = true;
    clearInterval(this.ticker);
    clearInterval(this.looker);
    if (this.sender) clearTimeout(this.sender);
  }
}

async function headOf(folder: string): Promise<Kept | null> {
  const log = await git(folder, ['log', '-1', '--no-show-signature', '--format=%ct %s']);
  const [, seconds, subject = ''] = /^(\d+) ?(.*)/.exec(log.out) ?? [];
  return log.ok && seconds ? { at: Number(seconds) * 1000, kind: 'commit', text: subject } : null;
}

// The newest change in a folder's repository: its last commit, or a file that is not committed. Null: there is none.
export async function lastChange(folder: string): Promise<Kept | null> {
  const [head, status] = await Promise.all([
    headOf(folder),
    lookInto(folder, {}).then((look) => look(['status', '--porcelain', '-z', '--no-renames', '--untracked-files=all'])),
  ]);
  if (!status.ok) throw new Error('git does not say');
  let last = head;
  const top = (await git(folder, ['rev-parse', '--show-toplevel'])).out;
  const files = status.raw.split('\0').filter(Boolean).slice(0, MAX_FILES).map((l) => l.slice(3));
  const times = await Promise.all(
    files.map(async (file) => {
      const full = path.join(top, file);
      // Of a file that is gone the folder has the time.
      return { file, at: (await stat(full).catch(() => stat(path.dirname(full)).catch(() => null)))?.mtimeMs ?? 0 };
    }),
  );
  for (const { file, at } of times) if (at > (last?.at ?? 0)) last = { at, kind: 'file', text: path.basename(file) };
  return last;
}
