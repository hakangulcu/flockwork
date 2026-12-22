// What each chat, task and account used (use.ts) and whether each task moves (progress.ts), for the window: kept on the
// disk, and sent every few seconds when something changed. The engine tells it what the CLIs report; the rest it hears from
// the engine's own events. Nothing here reads a transcript.
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { setImmediate as breath } from 'node:timers/promises';
import type { StatementSync } from 'node:sqlite';
import { usedAccount, type Chat, type ChatNews, type EngineEvent, type Id, type Provider, type Task, type TaskProgress, type UseState } from '../shared/protocol.js';
import type { ImportedTranscriptEntry, TurnUsage, Used } from './adapters/types.js';
import { agentNews } from './agent-files.js';
import { Progress, progressOf, type Kept, type Stall } from './progress.js';
import type { Store } from './store.js';
import { KEPT_MS, SLOT_MS, UseBook, bookedOn, type Cell, type Mark, type UseRow } from './use.js';
import { git } from './worktrees.js';

const SEND_MS = 3_000;
const TICK_MS = 60_000;
const AGENTS_MS = 15_000; // between two looks at the files of the agents
const AGENTS_FOR_MS = 30 * 60_000; // for so long after the last sign of a chat or its agents
const ASK_GIT_MS = 5 * 60_000; // whether a task that looks stalled changed a file after all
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
type Line = Omit<UseRow, 'chatId' | 'accountId'>;
const orNull = (v: unknown): number | null => (v === null ? null : Number(v));
const rowOf = (r: Row): UseRow => ({
  id: String(r.id),
  chatId: String(r.chat_id),
  accountId: String(r.account_id),
  at: Number(r.at),
  input: orNull(r.input),
  output: orNull(r.output),
  cached: orNull(r.cached),
  cost: orNull(r.cost),
  fixed: !!r.fixed,
  agent: r.agent === null ? null : String(r.agent),
});

// What was kept, by the slots of use.ts. A reply that a turn has claimed says nothing of its own.
function* cellsOf({ db }: Store): Generator<{ chatId: Id; accountId: Id; slot: number; used: Partial<Cell> }> {
  const of = (r: Row) => ({ chatId: String(r.chat_id), accountId: String(r.account_id), slot: Number(r.slot) });
  const none = 'input IS NULL AND output IS NULL';
  const used = db.prepare(`SELECT chat_id, account_id, at / ${SLOT_MS} AS slot, sum(input) AS input, sum(output) AS output, sum(cached) AS cached, total(cost) AS cost,
    max(NOT (${none})) AS told, max(${none}) AS gaps, max(cost IS NULL AND NOT (${none})) AS unpriced, group_concat(DISTINCT agent) AS agents
    FROM used WHERE NOT (fixed = 1 AND input IS 0 AND output IS 0) GROUP BY 1, 2, 3`);
  for (const r of used.iterate() as Iterable<Row>) {
    yield { ...of(r), used: { told: !!r.told, input: Number(r.input ?? 0), output: Number(r.output ?? 0), cached: orNull(r.cached), cost: Number(r.cost), gaps: !!r.gaps, unpriced: !!r.unpriced, agents: r.agents ? new Set(String(r.agents).split(',')) : null } };
  }
  for (const r of db.prepare('SELECT * FROM worked').iterate() as Iterable<Row>) yield { ...of(r), used: { ms: Number(r.ms) } };
}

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
  private readonly began: number; // counting: what the app's own chats used before is not known, so neither is their agents' part told
  private readonly readTo: StatementSync;
  private readonly keepRead: StatementSync;

  constructor(private readonly deps: TallyDeps) {
    const { db } = deps.store;
    const now = deps.now();
    db.prepare('DELETE FROM used WHERE at < ?').run(now - KEPT_MS);
    db.prepare('DELETE FROM agent_files WHERE at < ?').run(now - KEPT_MS);
    db.prepare('DELETE FROM worked WHERE slot < ?').run(Math.floor((now - KEPT_MS) / SLOT_MS));
    const get = db.prepare('SELECT * FROM used WHERE id = ?');
    const put = db.prepare('INSERT OR REPLACE INTO used (id, chat_id, account_id, at, input, output, cached, cost, fixed, agent) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    const mark = db.prepare('INSERT OR REPLACE INTO limit_marks (account_id, period, data) VALUES (?, ?, ?)');
    const work = db.prepare('INSERT INTO worked (chat_id, account_id, slot, ms) VALUES (?, ?, ?, ?) ON CONFLICT DO UPDATE SET ms = ms + excluded.ms');
    this.keepLast = db.prepare('INSERT OR REPLACE INTO task_progress (task_id, data) VALUES (?, ?)');
    this.use = new UseBook(
      {
        get: (id) => {
          const r = get.get(id);
          return r && rowOf(r);
        },
        put: (r) => void put.run(r.id, r.chatId, r.accountId, r.at, r.input, r.output, r.cached, r.cost, r.fixed ? 1 : 0, r.agent ?? null),
        mark: (m) => void mark.run(m.accountId, m.window, JSON.stringify(m)),
        work: (chatId, accountId, slot, ms) => void work.run(chatId, accountId, slot, ms),
      },
      now,
    );
    const marks = (db.prepare('SELECT data FROM limit_marks').all() as Row[]).map((r) => JSON.parse(String(r.data)) as Mark);
    this.use.load(cellsOf(deps.store), marks);
    const kept = (db.prepare('SELECT task_id, data FROM task_progress').all() as Row[]).map((r) => [String(r.task_id), JSON.parse(String(r.data)) as Kept] as const);
    this.progress = new Progress((id) => deps.chat(id), kept.filter(([id]) => deps.tasks.has(id)) as [Id, Kept][]);
    this.readTo = db.prepare('SELECT read_to FROM agent_files WHERE file = ?');
    this.keepRead = db.prepare('INSERT OR REPLACE INTO agent_files (file, read_to, at) VALUES (?, ?, ?)');
    this.began = Number(deps.store.setting('useSince') ?? now);
    if (this.began === now) deps.store.putSetting('useSince', String(now));
    // What agents outside wrote while the app was closed.
    for (const c of deps.chats()) if (Date.parse(c.lastTurnAt ?? c.createdAt) > now - KEPT_MS) this.watch(c, now + 2 * AGENTS_MS);
    this.looker = setInterval(() => void this.look(), AGENTS_MS);
    this.looker.unref();
    this.ticker = setInterval(() => this.tick(), TICK_MS);
    this.ticker.unref();
  }

  /* ---------- what the CLIs report ---------- */

  // The end of a turn that the app ran. spoke: a model worked in it, so a CLI that reports what it uses would say so.
  turn(chat: ChatNews, u: TurnUsage, spoke: boolean): void {
    const none = u.inputTokens === null && u.outputTokens === null;
    if (none && !spoke) return;
    const at = this.deps.now();
    const of = { chatId: chat.id, accountId: bookedOn(usedAccount(chat)), at };
    this.deps.store.atomic(() => {
      this.use.add({ ...of, id: `turn ${chat.id} ${at}`, input: u.inputTokens, output: u.outputTokens, cached: u.cacheReadTokens, cost: u.costUsd, fixed: true }, at);
      this.use.claim(u.replies ?? [], of);
    });
    this.soon();
  }

  // By the agents of a Gemini chat, in the app or outside.
  used(chat: ChatNews, by: readonly Used[]): void {
    this.add(chat, usedAccount(chat), by.map((u) => ({ ...u, at: Date.parse(u.at), cost: null, fixed: false })));
  }

  // Read from the file of such a chat. accountId: whose limits it used; null: nobody knows.
  read(chat: ChatNews, entries: readonly ImportedTranscriptEntry[], accountId: Id | null = usedAccount(chat)): void {
    const rows = new Map<string, Line>();
    for (const [i, { at: when, item, key, use }] of entries.entries()) {
      const at = Date.parse(when);
      if (use) rows.set(use.id, { ...use, at, cost: null, fixed: false });
      else if (item.type === 'assistant_text') {
        const id = `line ${chat.sessionId} ${key ?? i} ${when}`;
        rows.set(id, { id, at, input: null, output: null, cached: null, cost: null, fixed: true });
      }
    }
    this.add(chat, accountId, [...rows.values()]);
  }

  private add(chat: ChatNews, accountId: Id | null, rows: readonly Line[]): void {
    if (!rows.length) return;
    const now = this.deps.now();
    let news = false;
    this.deps.store.atomic(() => {
      for (const r of rows) news = this.use.add({ ...r, chatId: chat.id, accountId: bookedOn(accountId) }, now) || news;
    });
    if (news) this.soon();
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
    if (this.looking) return;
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
      const { id, state, removedAt, leftAt } = e.chat;
      if (removedAt || leftAt) this.progress.forget(id);
      if (state === 'working') this.watch(e.chat, now + AGENTS_FOR_MS);
      if (this.use.sees(id, bookedOn(usedAccount(e.chat)), state === 'working' && !removedAt && !leftAt, now)) this.soon();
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
    this.deps.store.atomic(() => this.use.tick(now));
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

  /* ---------- to the window ---------- */

  state(): { use: UseState; progress: TaskProgress[] } {
    return {
      use: this.use.state(this.deps.now(), (id) => this.deps.chat(id)?.taskId ?? null),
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
    const { use, progress } = this.state();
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
    this.deps.store.atomic(() => {
      for (const { taskId } of moved) {
        const last = this.progress.last(taskId);
        if (last) this.keepLast.run(taskId, JSON.stringify(last));
      }
    });
  }

  shutdown(): void {
    if (this.closed) return;
    this.deps.store.atomic(() => this.use.tick(this.deps.now()));
    this.keep(this.state().progress);
    this.closed = true;
    clearInterval(this.ticker);
    clearInterval(this.looker);
    if (this.sender) clearTimeout(this.sender);
  }
}

// The newest change in a folder's repository: its last commit, or a file that is not committed. Null: there is none.
export async function lastChange(folder: string): Promise<Kept | null> {
  const [log, status] = await Promise.all([
    git(folder, ['log', '-1', '--no-show-signature', '--format=%ct %s']),
    git(folder, ['status', '--porcelain', '-z', '--no-renames', '--untracked-files=all']),
  ]);
  if (!status.ok) throw new Error('git does not say');
  let last: Kept | null = null;
  const [, seconds, subject = ''] = /^(\d+) ?(.*)/.exec(log.out) ?? [];
  if (log.ok && seconds) last = { at: Number(seconds) * 1000, kind: 'commit', text: subject };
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
