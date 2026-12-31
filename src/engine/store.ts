// The engine's state on disk: node:sqlite, versioned with user_version and ordered migrations.
// Records are stored as JSON next to the few columns that queries need.

import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { setImmediate as breath } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { isLong, packed, unpacked } from './packed.js';
import {
  NOT_FOUND,
  type Account,
  type ChatAgent,
  type AccountLimits,
  type BranchLook,
  type Chat,
  type Id,
  type IsoTime,
  type Message,
  type PairCount,
  type Project,
  type RuleScope,
  type RuleSet,
  type SlashCommand,
  type Task,
  type TranscriptEvent,
  type TranscriptItem,
} from '../shared/protocol.js';
import { copyBefore, copyThere, dropOldCopies, newerData } from './store-copy.js';
import { NEWEST_MESSAGES, stillWaits } from '../shared/messages.js';
import type { AsideItem, GeminiSessionFingerprint } from './adapters/gemini-common.js';
import type { CodeFacts } from './handover-facts.js';

// It joins its parts only when it is told to (search.ts): by itself it does a lot of that at once.
export const SEARCH_TEXT = `
  CREATE VIRTUAL TABLE IF NOT EXISTS search_text USING fts5 (text, tokenize = 'trigram case_sensitive 1', content = '', contentless_delete = 1, detail = none);
  INSERT INTO search_text (search_text, rank) VALUES ('automerge', 0), ('crisismerge', 1000);
`;

const SENTENCE = '<newerData>'; // stands for it in a migration

// Each entry moves the schema one version up. Append only; never edit a shipped migration.
const MIGRATIONS: string[] = [
  `
  CREATE TABLE accounts (id TEXT PRIMARY KEY, key TEXT NOT NULL UNIQUE, data TEXT NOT NULL);
  CREATE TABLE projects (id TEXT PRIMARY KEY, data TEXT NOT NULL);
  CREATE TABLE tasks (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, data TEXT NOT NULL);
  CREATE TABLE chats (id TEXT PRIMARY KEY, data TEXT NOT NULL);
  CREATE TABLE messages (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    to_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    status TEXT NOT NULL,
    data TEXT NOT NULL
  );
  CREATE INDEX messages_to_status ON messages (to_id, status);
  CREATE TABLE pairs (a TEXT NOT NULL, b TEXT NOT NULL, round_trips INTEGER NOT NULL, PRIMARY KEY (a, b));
  CREATE TABLE rules (scope TEXT PRIMARY KEY, data TEXT NOT NULL);
  CREATE TABLE transcript (
    chat_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    at TEXT NOT NULL,
    item TEXT NOT NULL,
    PRIMARY KEY (chat_id, seq)
  );
  `,
  // The last limits each account reported, so a restart shows them "as of" their time.
  `
  CREATE TABLE limits (account_id TEXT PRIMARY KEY, data TEXT NOT NULL);
  `,
  // The last running cost total each Claude session reported, so a resumed chat's first turn costs only what it adds.
  `
  CREATE TABLE session_costs (session_id TEXT PRIMARY KEY, total REAL NOT NULL);
  `,
  // The CLIs that run: an engine that died leaves them behind, and the next one ends them.
  `
  CREATE TABLE processes (
    pid INTEGER PRIMARY KEY,
    chat_id TEXT NOT NULL,
    started_at TEXT NOT NULL,
    engine_pid INTEGER NOT NULL,
    engine_started_at TEXT NOT NULL
  );
  `,
  // From here on 'queued' means that the chat will read it. Older versions never sent these again after a quit.
  `
  UPDATE messages SET status = 'dropped', data = json_set(data, '$.status', 'dropped')
    WHERE status = 'queued' AND kind NOT IN ('ask', 'tell', 'note');
  `,
  // What the user chose in Setup for the whole app.
  `
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `,
  // The rules each chat was last told, as ruleLines() writes them.
  `
  CREATE TABLE told_rules (chat_id TEXT PRIMARY KEY, text TEXT NOT NULL);
  `,
  // Pending account/folder handover state (staged fork copy and/or handover brief), kept out of snapshots.
  `
  CREATE TABLE chat_handoff (chat_id TEXT PRIMARY KEY, data TEXT NOT NULL);
  `,
  // For the trail of an order (trail.ts): where the turns of a chat begin and end, its agents, what it sent when, and the
  // answers.
  `
  CREATE INDEX IF NOT EXISTS transcript_turns ON transcript (chat_id, seq) WHERE json_extract(item, '$.type') IN ('user_text', 'turn_end');
  CREATE INDEX IF NOT EXISTS transcript_agents ON transcript (chat_id, json_extract(item, '$.callId'), seq) WHERE json_extract(item, '$.type') = 'subagent';
  CREATE INDEX IF NOT EXISTS messages_from ON messages (json_extract(data, '$.from'), json_extract(data, '$.at'));
  CREATE INDEX IF NOT EXISTS messages_reply ON messages (json_extract(data, '$.replyTo')) WHERE json_extract(data, '$.replyTo') IS NOT NULL;
  `,
  // What the chats used (use.ts) and how their tasks moved (progress.ts), of the last days: tally.ts.
  `
  CREATE TABLE IF NOT EXISTS used (
    id TEXT PRIMARY KEY, chat_id TEXT NOT NULL, account_id TEXT NOT NULL, at INTEGER NOT NULL,
    input INTEGER, output INTEGER, cached INTEGER, cost REAL, fixed INTEGER NOT NULL, agent TEXT, task_id TEXT
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS agent_files (file TEXT PRIMARY KEY, read_to INTEGER NOT NULL, at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS worked (
    chat_id TEXT NOT NULL, task_id TEXT NOT NULL, account_id TEXT NOT NULL, slot INTEGER NOT NULL, ms INTEGER NOT NULL, PRIMARY KEY (chat_id, task_id, account_id, slot)
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS limit_marks (account_id TEXT NOT NULL, period TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (account_id, period));
  CREATE TABLE IF NOT EXISTS task_progress (task_id TEXT PRIMARY KEY, data TEXT NOT NULL);
  `,
  // For the search in all chats (search.ts), which fills them by itself. search_text has no words, only which three letters
  // stand in which piece.
  `
  CREATE TABLE IF NOT EXISTS search_pieces (
    id INTEGER PRIMARY KEY,
    chat_id TEXT NOT NULL,
    to_seq INTEGER NOT NULL,
    at TEXT NOT NULL,
    size INTEGER NOT NULL,
    lines TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS search_pieces_chat ON search_pieces (chat_id, to_seq);
  ${SEARCH_TEXT}
  `,
  // Versions that only know the schemas up to 9 do not look at the number. But they write each account at their start,
  // before all else, with an INSERT also for one that is there: this stops them there. putAccount does not do that.
  `
  CREATE TRIGGER IF NOT EXISTS accounts_older_version BEFORE INSERT ON accounts WHEN EXISTS (SELECT 1 FROM accounts WHERE id = NEW.id)
    BEGIN SELECT RAISE(ABORT, '${SENTENCE}'); END;
  `,
  // What came of the looks at pushed branches, and every commit that had its one look, which is never forgotten (unheard-branches.ts).
  // sum: of what the commit changes, so that the same change on another base is known again.
  `
  CREATE TABLE IF NOT EXISTS branch_looks (id TEXT PRIMARY KEY, chat_id TEXT NOT NULL, at TEXT NOT NULL, data TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS branch_tried (commit_id TEXT PRIMARY KEY, sum TEXT NOT NULL, at TEXT NOT NULL) WITHOUT ROWID;
  `,
];

export interface ForkHandoff {
  sourceAccountId: Id;
  sourceSessionId: string;
  sourcePath: string | null; // original .jsonl, never deleted by this app
  stagedPath: string | null; // staged copy written by this app, deleted once forked or cancelled
  forkedSessionId?: string; // new session id emitted by the CLI; kept until its .jsonl is on disk
}

export interface ForkPlan {
  sourcePath: string;
  stagedPath: string;
  ino: number; // of the copy: another file there is not the app's
}

export interface GeminiLeftSession {
  accountHome: string; // realPath of agyHome where this chat left an older copy
  sessionId: string;
  fingerprint: GeminiSessionFingerprint;
}

export interface GeminiCopyPlan {
  sourceAccountId: Id;
  sourceSessionId: string;
  sourceDbPath: string;
  copiedDbPath: string;
  copiedBrainPath: string | null;
  aside: AsideItem[];
}

// What a stored brief is built from, to build it again when the chat gets it.
export interface BriefSource {
  fromAccountId: Id;
  srcAccountId: Id; // whose session file holds the full history
  srcSessionId: string | null;
  why: 'user' | 'limit';
  code?: CodeFacts; // what git said of the chat's worktree when it moved
}

export interface GeminiCopyHandoff {
  sourceAccountId: Id;
  sourceSessionId: string;
  sourceDbPath: string; // original conversations/<id>.db, never deleted by this app
  copiedDbPath: string; // copied DB written by this app; removed only on fallback/re-move
  copiedBrainPath: string | null; // copied brain/<id> written by this app; removed only on fallback/re-move
  aside?: AsideItem[]; // older untouched copy of this chat set aside at destination; restored on fallback, deleted on tookUp/remove
  copied?: { at: number; files: string }; // when the copy was whole, and how its lock file and logs stood then (geminiFilesSign)
  fallbackBrief: string; // factual summary used if agy cannot open the copied conversation
  briefSource?: BriefSource;
}

export interface ChatHandoff {
  fork?: ForkHandoff;
  forkPlan?: ForkPlan; // saved before a move puts the copy of a Claude session in its place; undone if the engine crashed mid-move
  geminiCopy?: GeminiCopyHandoff;
  geminiPlan?: GeminiCopyPlan; // write-ahead plan saved before moving/copying files; undone if engine crashed mid-move
  geminiLeft?: GeminiLeftSession[]; // older copies this chat left behind on Gemini accounts it moved away from
  brief?: string;
  briefSource?: BriefSource; // missing on briefs stored before it
}

export function scopeKey(scope: RuleScope): string {
  if (scope.level === 'app') return 'app';
  if (scope.level === 'project') return `project:${scope.projectId}`;
  return `task:${scope.taskId}`;
}

// A chat's CLI and the engine that runs it. startedAt as processStart() gives it, or, of a setup command until
// ps has said it, the time when the number was kept (ISO): it ran then.
export interface ChatPid {
  pid: number;
  chatId: Id;
  startedAt: string;
  engine: { pid: number; startedAt: string };
}

type Row = Record<string, unknown>;
const PACK_MS = 5; // a transaction with more to pack leaves the rest for after it
const WAL_BYTES = 8 * 1024 * 1024; // the file of the newest writes is cut to this after a burst; by itself it never gets smaller
// The ids of what a command of one chat asked another begin so (started.ts).
export const RUN_ID = 'run-';
const AHEAD = 'ahead:'; // and the id of a chat that is not there yet, whose lines are
const ENDED_AGENT = 'agent-ended:'; // and the ids of its chat and of the agent
const AHEAD_MS = 8; // of writing before the engine may do something else
export const pastKey = (chatId: Id): string => `past-messages:${chatId}`; // setting: what a chat wrote before the app had it is read
const FROM = "json_extract(data, '$.from')";

const parse = <T>(row: Row | undefined): T | undefined => (row ? (JSON.parse(String(row.data)) as T) : undefined);

// Another program holds the database: nothing of the transaction was done.
export class NotBegun extends Error {}

const BUSY_MS = 2000; // how long a write waits for another program
const ROOM = 200_000; // characters: more than the start of a turn writes

export class Store {
  readonly db: DatabaseSync;
  readonly unreadable = new Map<Id, 'project' | 'task' | 'chat'>(); // rows that the lists left out
  onLost: (err: unknown) => void = () => {}; // a transaction was not kept: the disk is full, for example
  readonly written = new Set<Id>(); // chats with new lines, until the search has read them
  private readonly file: string;
  updated: string | null = null; // what was done with the data of an older version, for the log
  private inAtomic = false;
  private keepNow = false; // this transaction holds something that must not be lost
  private readonly hot = new Map<string, StatementSync>(); // to compile one costs as much as to run it
  private lastItem: { item: TranscriptItem; text: string } | null = null; // the line that was written last
  private packedMs = 0; // spent on packing in this transaction
  private readonly toPack: { chatId: Id; seq: number; item: TranscriptItem }[] = []; // stored as they are, for want of time
  private readonly seqs = new Map<Id, number>(); // the last line of each transcript, also one that was not kept: the window has it

  // NORMAL: a write does not wait for the disk, so the engine does not stand still while the disk is busy. An end of the
  // app, also a kill, loses nothing. A power cut or a crash of macOS can take the last writes, always the newest ones and
  // never a part of a transaction: a chat then reads a message twice. What must not be lost waits for the disk (keep).
  constructor(dataDir: string) {
    mkdirSync(dataDir, { recursive: true });
    this.file = path.join(dataDir, 'orchestrator.db');
    this.db = new DatabaseSync(this.file);
    try {
      this.db.exec(`PRAGMA busy_timeout = ${BUSY_MS}`);
      if (this.schemaVersion > MIGRATIONS.length) throw new Error(newerData(copyThere(dataDir, MIGRATIONS.length)));
      this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
      this.db.exec(`PRAGMA journal_size_limit = ${WAL_BYTES};`);
      this.migrate(this.file);
      // Lines that never got their chat. To look for them in the transcripts takes long when the file is not in memory yet.
      if (this.settingsFrom(AHEAD).length) this.db.exec(`DELETE FROM transcript WHERE chat_id IN (SELECT substr(key, ${AHEAD.length + 1}) FROM settings WHERE key LIKE '${AHEAD}%'); DELETE FROM settings WHERE key LIKE '${AHEAD}%'`);
      dropOldCopies(dataDir);
    } catch (err) {
      this.db.close();
      throw err;
    }
  }

  get schemaVersion(): number {
    const row = this.db.prepare('PRAGMA user_version').get() as Row;
    return Number(row.user_version);
  }

  // All steps or none: an update that is cut leaves the data as it was, and the next start does it again.
  private migrate(file: string): void {
    if (this.schemaVersion === MIGRATIONS.length) return;
    this.db.exec('PRAGMA wal_checkpoint(TRUNCATE); BEGIN IMMEDIATE'); // all of it in the one file, and nobody else writes
    try {
      const from = this.schemaVersion;
      if (from && from < MIGRATIONS.length) {
        this.updated = `data of an older version (${from}) updated to ${MIGRATIONS.length}`;
        try {
          this.updated += `; as it was: ${copyBefore(file, from)}`;
        } catch (err) {
          this.updated += `; no copy of it as it was: ${(err as Error).message}`; // the update needs none
        }
      }
      const sentence = newerData(from ? copyThere(path.dirname(file), from) : null);
      for (let v = from; v < MIGRATIONS.length; v++) this.db.exec(`${MIGRATIONS[v]!.replace(SENTENCE, sentence)}; PRAGMA user_version = ${v + 1}`);
      this.db.exec('COMMIT');
    } catch (err) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK'); // SQLite may have done it, as on a full disk
      throw err;
    }
  }

  // All as it is now, to read in pieces while the engine writes on. Whoever takes it closes it.
  asItIs(): DatabaseSync {
    const db = new DatabaseSync(this.file, { readOnly: true });
    db.exec('BEGIN');
    db.prepare('SELECT 1 FROM settings LIMIT 1').get(); // it begins with the first read
    return db;
  }

  close(): void {
    this.db.close();
  }

  // A statement that runs with every step of a chat, or for each chat at a start. Not for one that is iterated: there is one of each.
  private every(sql: string): StatementSync {
    let known = this.hot.get(sql);
    if (!known) this.hot.set(sql, (known = this.db.prepare(sql)));
    return known;
  }

  // Waits until the disk has all that was written so far: a write that waits takes those before it with it, and this one
  // changes nothing. Not Node's fsync, which also empties the drive's own cache, 20 ms and more each time.
  keep(): void {
    if (this.inAtomic) return void (this.keepNow = true);
    this.keepNow = false;
    this.db.exec(`PRAGMA synchronous = FULL; PRAGMA user_version = ${this.schemaVersion}; PRAGMA synchronous = NORMAL;`);
  }

  // Writes that belong together: an engine that dies in between leaves all of them or none. An error undoes nothing, as
  // the engine's memory keeps what was done before it. alone: with nobody else writing from its first step on, so that a
  // database that is busy stops all of it (NotBegun) and not a part.
  atomic<T>(write: () => T, alone = false): T {
    if (this.inAtomic) return write();
    if (alone) {
      try {
        this.every('BEGIN IMMEDIATE').run();
      } catch (err) {
        this.onLost(err);
        throw new NotBegun((err as Error).message);
      }
    } else this.every('BEGIN').run();
    this.packedMs = 0;
    this.inAtomic = true;
    let result: T;
    try {
      result = write();
    } catch (err) {
      try {
        this.commit(err);
      } catch {
        // the first error says what went wrong
      }
      throw err;
    }
    this.commit();
    return result;
  }

  // On a full disk the commit is what fails. SQLite may have taken the whole transaction back before it, for `first`.
  private commit(first?: unknown): void {
    this.inAtomic = false;
    try {
      if (!this.db.isTransaction) throw first ?? new Error('SQLite took the transaction back.');
      this.every('COMMIT').run();
    } catch (err) {
      this.keepNow = false;
      if (this.db.isTransaction) this.db.exec('ROLLBACK'); // else no other could begin
      this.onLost(err);
      throw err;
    }
    if (this.keepNow) this.keep();
  }

  // After a write that failed: does it take one again? It waits for nobody.
  takes(): boolean {
    const { db } = this;
    try {
      db.exec('PRAGMA busy_timeout = 0');
      // Two transactions: one that also drops the row writes nothing of it.
      db.exec(`BEGIN IMMEDIATE; INSERT OR REPLACE INTO settings (key, value) VALUES ('room', zeroblob(${ROOM})); COMMIT; DELETE FROM settings WHERE key = 'room'`);
      return true;
    } catch {
      if (db.isTransaction) db.exec('ROLLBACK');
      return false;
    } finally {
      db.exec(`PRAGMA busy_timeout = ${BUSY_MS}`);
    }
  }

  // One row that cannot be read keeps none of the others from the user. It stays as it is.
  private readable<T extends { id: Id }>(kind: 'project' | 'task' | 'chat'): T[] {
    return (this.db.prepare(`SELECT id, data FROM ${kind}s ORDER BY rowid`).all() as Row[]).flatMap((row) => {
      try {
        const read = parse<T>(row);
        if (read && read.id === row.id) return [read];
      } catch {
        // cut off, for example
      }
      this.unreadable.set(String(row.id), kind);
      return [];
    });
  }

  /* accounts: the key (provider + config folder) keeps an account's id stable when the user renames it */

  accountIdForKey(key: string): Id | undefined {
    const row = this.db.prepare('SELECT id FROM accounts WHERE key = ?').get(key) as Row | undefined;
    return row ? String(row.id) : undefined;
  }

  // Every account the app ever had, by its ID and key: also those that accounts.json does not list any more.
  accountKeys(): { id: Id; key: string }[] {
    return (this.db.prepare('SELECT id, key FROM accounts').all() as Row[]).map((r) => ({ id: String(r.id), key: String(r.key) }));
  }

  // Not one INSERT with ON CONFLICT: that is how the database knows an older version.
  putAccount(key: string, account: Account): void {
    const data = JSON.stringify(account);
    if (this.db.prepare('UPDATE accounts SET key = ?, data = ? WHERE id = ?').run(key, data, account.id).changes) return;
    this.db.prepare('INSERT INTO accounts (id, key, data) VALUES (?, ?, ?)').run(account.id, key, data);
  }

  setting(key: string): string | undefined {
    const row = this.every('SELECT value FROM settings WHERE key = ?').get(key) as Row | undefined;
    return row ? String(row.value) : undefined;
  }

  putSetting(key: string, value: string): void {
    this.every('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(key, value);
  }

  dropSetting(key: string): void {
    this.every('DELETE FROM settings WHERE key = ?').run(key);
  }

  settingsFrom(prefix: string): { key: string; value: string }[] {
    return (this.db.prepare('SELECT key, value FROM settings WHERE key >= ? AND key < ?').all(prefix, `${prefix}\uffff`) as Row[]).map((r) => ({ key: String(r.key), value: String(r.value) }));
  }

  // The agents that ended (ended-agents.ts), each under its chat; a time alone: its list had no room for that one.
  endedAgents(): { chatId: Id; id: Id; kept: ChatAgent | IsoTime }[] {
    return this.settingsFrom(ENDED_AGENT).flatMap(({ value }) => {
      try {
        const { chatId, kept, id } = JSON.parse(value) as { chatId: Id; id: Id; kept: ChatAgent | IsoTime };
        const end = typeof kept === 'string' ? kept : kept.endedAt;
        return typeof chatId === 'string' && typeof id === 'string' && typeof end === 'string' ? [{ chatId, id, kept }] : [];
      } catch {
        return []; // a damaged one is left out
      }
    });
  }

  putEndedAgent(chatId: Id, id: Id, kept: ChatAgent | IsoTime): void {
    this.putSetting(`${ENDED_AGENT}${chatId}:${id}`, JSON.stringify({ chatId, id, kept }));
  }

  dropEndedAgent(chatId: Id, id: Id): void {
    this.every('DELETE FROM settings WHERE key = ?').run(`${ENDED_AGENT}${chatId}:${id}`);
  }

  /* the looks at pushed branches */

  listBranchLooks(): BranchLook[] {
    return (this.db.prepare('SELECT data FROM branch_looks ORDER BY at DESC, rowid DESC').all() as Row[]).flatMap((r) => parse<BranchLook>(r) ?? []);
  }

  putBranchLook(look: BranchLook): void {
    this.db.prepare('INSERT INTO branch_looks (id, chat_id, at, data) VALUES (?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET data = excluded.data').run(look.id, look.chatId, look.at, JSON.stringify(look));
  }

  dropBranchLook(id: Id): void {
    this.db.prepare('DELETE FROM branch_looks WHERE id = ?').run(id);
  }

  // Did this commit have its look, or another one with the same change?
  branchTried(commit: string, sum = ''): boolean {
    return !!this.db.prepare("SELECT 1 FROM branch_tried WHERE commit_id = ? OR (sum = ? AND sum <> '')").get(commit, sum);
  }

  putBranchTried(commit: string, sum: string, at: IsoTime): void {
    this.db.prepare('INSERT OR IGNORE INTO branch_tried (commit_id, sum, at) VALUES (?, ?, ?)').run(commit, sum, at);
  }

  /* projects, tasks, chats: in the order they came into the app, so a write keeps the row (no REPLACE) */

  listProjects(): Project[] {
    return this.readable('project');
  }

  putProject({ jobs: _, ...project }: Project): void {
    this.db.prepare('INSERT INTO projects (id, data) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data').run(project.id, JSON.stringify(project));
  }

  deleteProject(id: Id): void {
    this.db.prepare('DELETE FROM projects WHERE id = ?').run(id);
  }

  listTasks(): Task[] {
    return this.readable('task');
  }

  putTask(task: Task): void {
    this.db
      .prepare('INSERT INTO tasks (id, project_id, data) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET project_id = excluded.project_id, data = excluded.data')
      .run(task.id, task.projectId, JSON.stringify(task));
  }

  // Many have the same slash commands: these share one list, as a list is never changed, only replaced.
  listChats(): Chat[] {
    const chats = this.readable<Chat>('chat');
    const lists: SlashCommand[][] = [];
    for (const chat of chats) {
      if (!chat.commands?.length) continue;
      const known = lists.find((l) => l.length === chat.commands.length && isDeepStrictEqual(l, chat.commands));
      if (known) chat.commands = known;
      else lists.push(chat.commands);
    }
    return chats;
  }

  putChat(chat: Chat): void {
    const { agents: _, agentsFrom: _from, agentsMore: _more, both: _both, watched: _watched, terminal: _terminal, ...kept } = chat; // ended-agents.ts keeps those that ended
    this.every('INSERT INTO chats (id, data) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data').run(chat.id, JSON.stringify(kept));
  }

  // The app's copy of a chat, with all that it wrote and got.
  deleteChat(id: Id): void {
    this.seqs.delete(id);
    this.atomic(() => {
      this.db.prepare('DELETE FROM transcript WHERE chat_id = ?').run(id);
      this.db.prepare("DELETE FROM messages WHERE to_id = ? OR json_extract(data, '$.from') = ?").run(id, id);
      this.db.prepare('DELETE FROM settings WHERE key IN (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(`follow:${id}`, `follow-agents:${id}`, `own-ran:${id}`, `untitled:${id}`, `titled:${id}`, `held:${id}`, `ran-outside:${id}`, `from:${id}`, `watched:${id}`, pastKey(id));
      this.db.prepare('DELETE FROM settings WHERE key >= ? AND key < ?').run(`${ENDED_AGENT}${id}:`, `${ENDED_AGENT}${id};`);
      this.db.prepare('DELETE FROM chats WHERE id = ?').run(id);
    });
  }

  // A chat and a task that were being made and are not to be (both.ts).
  forgetMade(chatId: Id, taskId: Id): void {
    this.atomic(() => {
      if (chatId) {
        this.deleteChat(chatId);
        this.dropHandoff(chatId);
        this.dropSetting(AHEAD + chatId);
        this.db.prepare('DELETE FROM told_rules WHERE chat_id = ?').run(chatId);
      }
      this.db.prepare('DELETE FROM tasks WHERE id = ?').run(taskId);
      this.db.prepare('DELETE FROM rules WHERE scope = ?').run(scopeKey({ level: 'task', taskId }));
    });
  }

  // Who the chat wrote with: chats, 'user' or 'app'. Not what a command of one chat asked another: the CLI's files have it.
  wroteWith(id: Id): string[] {
    const rows = this.db.prepare(`SELECT DISTINCT json_extract(data, '$.from') AS a, to_id AS b FROM messages WHERE (to_id = ? OR json_extract(data, '$.from') = ?) AND id NOT LIKE '${RUN_ID}%'`).all(id, id) as Row[];
    return rows.map((r) => String(r.a === id ? r.b : r.a)).filter((other) => !other.startsWith(NOT_FOUND));
  }

  // The chats with a message that the app made: all but what two chats in terminals told each other (peers.ts) and what a
  // command of one asked another (started.ts).
  usedChats(): Set<Id> {
    const rows = this.db
      .prepare(`SELECT json_extract(data, '$.from') AS a, to_id AS b FROM messages WHERE NOT (kind = 'tell' AND json_extract(data, '$.reason') IS NULL AND json_extract(data, '$.from') NOT IN ('user', 'app')) AND id NOT LIKE '${RUN_ID}%'`)
      .all() as Row[];
    return new Set(rows.flatMap((r) => [String(r.a), String(r.b)]));
  }

  toldRules(chatId: Id): string | undefined {
    const row = this.every('SELECT text FROM told_rules WHERE chat_id = ?').get(chatId) as Row | undefined;
    return row ? String(row.text) : undefined;
  }

  putToldRules(chatId: Id, text: string): void {
    this.db.prepare('INSERT OR REPLACE INTO told_rules (chat_id, text) VALUES (?, ?)').run(chatId, text);
  }

  handoff(chatId: Id): ChatHandoff | undefined {
    return parse<ChatHandoff>(this.every('SELECT data FROM chat_handoff WHERE chat_id = ?').get(chatId) as Row | undefined);
  }

  putHandoff(chatId: Id, handoff: ChatHandoff): void {
    this.db.prepare('INSERT OR REPLACE INTO chat_handoff (chat_id, data) VALUES (?, ?)').run(chatId, JSON.stringify(handoff));
    if (handoff.geminiPlan || handoff.forkPlan) this.keep(); // it says how to undo what is about to be done to files
  }

  dropHandoff(chatId: Id): void {
    this.db.prepare('DELETE FROM chat_handoff WHERE chat_id = ?').run(chatId);
  }

  /* messages */

  putMessage(message: Message): void {
    this
      .every(
        `INSERT INTO messages (id, to_id, kind, status, data) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET to_id = excluded.to_id, status = excluded.status, data = excluded.data`,
      )
      .run(message.id, message.to, message.kind, message.status, JSON.stringify(message));
    if (message.status === 'queued') this.keep(); // its sender hears that it goes to the chat
  }

  getMessage(id: Id): Message | undefined {
    return parse<Message>(this.every('SELECT data FROM messages WHERE id = ?').get(id) as Row | undefined);
  }

  // When a chat first gave another one work, and that one got it.
  firstWork(from: Id, to: Id): IsoTime | null {
    const r = this.every("SELECT MIN(json_extract(data, '$.at')) AS at FROM messages WHERE to_id = ? AND status IN ('delivered', 'answered') AND json_extract(data, '$.from') = ? AND json_extract(data, '$.kind') IN ('ask', 'tell')").get(to, from) as Row;
    return r.at === null ? null : String(r.at);
  }

  // Who had written to this chat by then.
  sendersUpTo(to: Id, at: IsoTime): Id[] {
    return (this.every(`SELECT DISTINCT ${FROM} AS sender FROM messages WHERE to_id = ? AND json_extract(data, '$.at') <= ?`).all(to, at) as Row[]).map((r) => String(r.sender));
  }

  // The newest `limit` messages before `beforeId` (or the newest overall), oldest first. Not a shell command's output: the
  // window shows that in its chat only.
  messagesBefore(beforeId: Id | null, limit: number): Message[] {
    const rows = (
      beforeId
        ? this.db
            .prepare("SELECT data FROM messages WHERE seq < (SELECT seq FROM messages WHERE id = ?) AND kind <> 'shell' ORDER BY seq DESC LIMIT ?")
            .all(beforeId, limit)
        : this.db.prepare("SELECT data FROM messages WHERE kind <> 'shell' ORDER BY seq DESC LIMIT ?").all(limit)
    ) as Row[];
    return rows.map((r) => parse<Message>(r)!).reverse();
  }

  // The newest ones, and before them the older ones that still wait, oldest first.
  newestMessages(): Message[] {
    const newest = this.messagesBefore(null, NEWEST_MESSAGES);
    if (newest.length < NEWEST_MESSAGES) return newest;
    const before = this.db
      .prepare("SELECT data FROM messages WHERE seq < (SELECT seq FROM messages WHERE id = ?) AND (status = 'queued' OR (status = 'delivered' AND kind = 'ask')) ORDER BY seq")
      .all(newest[0]!.id) as Row[];
    return [...before.map((r) => parse<Message>(r)!).filter(stillWaits), ...newest];
  }

  countMessages(): number {
    return Number((this.db.prepare("SELECT COUNT(*) AS n FROM messages WHERE kind <> 'shell'").get() as Row).n);
  }

  messagesTo(toId: Id, kind: Message['kind'], status: Message['status']): Message[] {
    return (
      this.every('SELECT data FROM messages WHERE to_id = ? AND kind = ? AND status = ? ORDER BY seq').all(toId, kind, status) as Row[]
    ).map((r) => parse<Message>(r)!);
  }

  // Everything a chat has not read yet, in the order it was sent.
  queuedTo(toId: Id): Message[] {
    return (this.every("SELECT data FROM messages WHERE to_id = ? AND status = 'queued' ORDER BY seq").all(toId) as Row[]).map((r) => parse<Message>(r)!);
  }

  // The newest message of one of these kinds to a chat.
  lastMessageTo(toId: Id, kinds: Message['kind'][]): Message | undefined {
    const marks = kinds.map(() => '?').join(', ');
    return parse<Message>(
      this.db.prepare(`SELECT data FROM messages WHERE to_id = ? AND kind IN (${marks}) ORDER BY seq DESC LIMIT 1`).get(toId, ...kinds) as Row | undefined,
    );
  }

  // The newest `limit` messages that gave a chat something to do and that it has read, newest first: the user's and other
  // chats' asks.
  lastAskedOf(toId: Id, limit: number): Message[] {
    const rows = this
      .every("SELECT data FROM messages WHERE to_id = ? AND status IN ('delivered', 'answered') AND kind IN ('user', 'ask') ORDER BY seq DESC LIMIT ?")
      .all(toId, limit) as Row[];
    return rows.map((r) => parse<Message>(r)!);
  }

  messagesWithStatus(statuses: Message['status'][]): Message[] {
    const marks = statuses.map(() => '?').join(', ');
    return (
      this.db.prepare(`SELECT data FROM messages WHERE status IN (${marks}) ORDER BY seq`).all(...statuses) as Row[]
    ).map((r) => parse<Message>(r)!);
  }

  sessionCost(sessionId: string): number | undefined {
    const row = this.db.prepare('SELECT total FROM session_costs WHERE session_id = ?').get(sessionId) as Row | undefined;
    return row ? Number(row.total) : undefined;
  }

  putSessionCost(sessionId: string, total: number): void {
    this.db.prepare('INSERT INTO session_costs (session_id, total) VALUES (?, ?) ON CONFLICT (session_id) DO UPDATE SET total = excluded.total').run(sessionId, total);
  }

  /* the chats' CLIs */

  listProcesses(): ChatPid[] {
    return (this.db.prepare('SELECT * FROM processes').all() as Row[]).map((r) => ({
      pid: Number(r.pid),
      chatId: String(r.chat_id),
      startedAt: String(r.started_at),
      engine: { pid: Number(r.engine_pid), startedAt: String(r.engine_started_at) },
    }));
  }

  putProcess(p: ChatPid): void {
    this.db
      .prepare('INSERT OR REPLACE INTO processes (pid, chat_id, started_at, engine_pid, engine_started_at) VALUES (?, ?, ?, ?, ?)')
      .run(p.pid, p.chatId, p.startedAt, p.engine.pid, p.engine.startedAt);
  }

  dropProcess(pid: number): void {
    this.db.prepare('DELETE FROM processes WHERE pid = ?').run(pid);
  }

  /* pairs */

  listPairs(): PairCount[] {
    return (this.db.prepare('SELECT a, b, round_trips FROM pairs').all() as Row[]).map((r) => ({
      a: String(r.a),
      b: String(r.b),
      roundTrips: Number(r.round_trips),
    }));
  }

  addRoundTrip(x: Id, y: Id): PairCount {
    const [a, b] = x < y ? [x, y] : [y, x];
    this.db
      .prepare('INSERT INTO pairs (a, b, round_trips) VALUES (?, ?, 1) ON CONFLICT(a, b) DO UPDATE SET round_trips = round_trips + 1')
      .run(a, b);
    const row = this.db.prepare('SELECT round_trips FROM pairs WHERE a = ? AND b = ?').get(a, b) as Row;
    return { a, b, roundTrips: Number(row.round_trips) };
  }

  // How much each chat wrote to each other one, and when first and last (links.ts).
  wrote(): { from: Id; to: Id; n: number; first: IsoTime; last: IsoTime }[] {
    return (
      this.db
        .prepare(
          `SELECT ${FROM} AS a, to_id AS b, COUNT(*) AS n, MIN(json_extract(data, '$.at')) AS first, MAX(json_extract(data, '$.at')) AS last FROM messages
           WHERE kind NOT IN ('note', 'shell') AND ${FROM} NOT IN ('user', 'app', to_id) AND to_id NOT IN ('user', 'app') AND to_id NOT LIKE '${NOT_FOUND}%' AND ${FROM} NOT LIKE '${NOT_FOUND}%' GROUP BY a, b`,
        )
        .all() as Row[]
    ).map((r) => ({ from: String(r.a), to: String(r.b), n: Number(r.n), first: String(r.first), last: String(r.last) }));
  }

  /* account limits */

  listLimits(): AccountLimits[] {
    return (this.db.prepare('SELECT data FROM limits').all() as Row[]).map((r) => parse<AccountLimits>(r)!);
  }

  putLimits(limits: AccountLimits): void {
    this.db.prepare('INSERT OR REPLACE INTO limits (account_id, data) VALUES (?, ?)').run(limits.accountId, JSON.stringify(limits));
  }

  deleteLimits(accountId: Id): void {
    this.db.prepare('DELETE FROM limits WHERE account_id = ?').run(accountId);
  }

  /* rules */

  listRules(): RuleSet[] {
    return (this.db.prepare('SELECT data FROM rules').all() as Row[]).map((r) => parse<RuleSet>(r)!);
  }

  putRules(rules: RuleSet): void {
    this.db.prepare('INSERT OR REPLACE INTO rules (scope, data) VALUES (?, ?)').run(scopeKey(rules.scope), JSON.stringify(rules));
  }

  /* transcript */

  appendTranscript(chatId: Id, at: string, item: TranscriptItem): TranscriptEvent {
    const seq = this.lastSeq(chatId) + 1;
    const { text, plain } = this.writeLine(chatId, seq, at, item);
    this.seqs.set(chatId, seq);
    this.lastItem = plain ? { item, text } : null;
    this.written.add(chatId);
    return { chatId, seq, at, item };
  }

  // Every line goes in here, a long result packed.
  private writeLine(chatId: Id, seq: number, at: string, item: TranscriptItem): { text: string; plain: boolean } {
    const since = performance.now();
    const wait = this.inAtomic && this.packedMs >= PACK_MS && isLong(item);
    const { text, plain, later } = wait ? { text: JSON.stringify(item), plain: true } : packed(item);
    this.packedMs += performance.now() - since;
    this.every('INSERT INTO transcript (chat_id, seq, at, item) VALUES (?, ?, ?, ?)').run(chatId, seq, at, text);
    // An engine that dies before that has it unpacked.
    void later?.then((short) => this.db.isOpen && this.putPacked(chatId, seq, short)).catch(() => {});
    if (wait && this.toPack.push({ chatId, seq, item }) === 1) setImmediate(() => this.packSome());
    return { text, plain };
  }

  // The past of a chat that is about to come into the app can be thousands of lines: they are written before it is there, in
  // short stretches. Gives the id that the chat must get, and `arrived` belongs into the same transaction.
  async linesAhead(lines: readonly { at: string; item: TranscriptItem }[]): Promise<Id> {
    const id = randomUUID();
    this.putSetting(AHEAD + id, '');
    for (let n = 0; n < lines.length; await breath()) {
      this.atomic(() => {
        for (const since = performance.now(); n < lines.length && performance.now() - since < AHEAD_MS; n++) this.writeLine(id, n + 1, lines[n]!.at, lines[n]!.item);
      });
    }
    return id;
  }

  arrived(chatId: Id): void {
    this.written.add(chatId);
    this.db.prepare('DELETE FROM settings WHERE key = ?').run(AHEAD + chatId);
  }

  private putPacked(chatId: Id, seq: number, text: string): void {
    this.every('UPDATE transcript SET item = ? WHERE chat_id = ? AND seq = ?').run(text, chatId, seq);
  }

  // A piece in each round of the event loop.
  private packSome(): void {
    if (!this.db.isOpen) return;
    const until = performance.now() + PACK_MS;
    try {
      this.atomic(() => {
        while (this.toPack.length && performance.now() < until) {
          const { chatId, seq, item } = this.toPack.shift()!;
          const { text, later } = packed(item);
          if (later) void later.then((short) => this.db.isOpen && this.putPacked(chatId, seq, short)).catch(() => {});
          else this.putPacked(chatId, seq, text);
        }
      });
    } catch {
      this.toPack.length = 0; // a full disk: these lines stay as they are
    }
    if (this.toPack.length) setImmediate(() => this.packSome());
  }

  // A line as JSON. The one that was just written is there already.
  itemText(item: TranscriptItem): string {
    return this.lastItem?.item === item ? this.lastItem.text : JSON.stringify(item);
  }

  lastSeq(chatId: Id): number {
    let seq = this.seqs.get(chatId);
    if (seq === undefined) {
      seq = Number((this.every('SELECT COALESCE(MAX(seq), 0) AS s FROM transcript WHERE chat_id = ?').get(chatId) as Row).s);
      this.seqs.set(chatId, seq);
    }
    return seq;
  }

  // The chat's newest transcript item, or its newest of one type. The user's shell commands are no part of its turns.
  lastTranscriptItem<T extends TranscriptItem['type']>(chatId: Id, type?: T): Extract<TranscriptItem, { type: T }> | undefined {
    const row = (
      type
        ? this.every("SELECT item FROM transcript WHERE chat_id = ? AND json_extract(item, '$.type') = ? ORDER BY seq DESC LIMIT 1").get(chatId, type)
        : this.every("SELECT item FROM transcript WHERE chat_id = ? AND json_extract(item, '$.type') NOT IN ('shell', 'shell_end') ORDER BY seq DESC LIMIT 1").get(chatId)
    ) as Row | undefined;
    return row ? (unpacked(String(row.item)) as Extract<TranscriptItem, { type: T }>) : undefined;
  }

  // Did the chat, or an agent of its, ever call one of these tools?
  calledTool(chatId: Id, names: readonly string[]): boolean {
    return !!this.db
      .prepare(
        `SELECT 1 FROM transcript WHERE chat_id = ? AND json_extract(item, '$.type') = 'tool_call' AND json_extract(item, '$.name') IN (${names.map(() => '?').join(', ')}) LIMIT 1`,
      )
      .get(chatId, ...names);
  }

  // Does the chat's transcript have this message?
  showsMessage(chatId: Id, messageId: Id): boolean {
    return !!this.db
      .prepare("SELECT 1 FROM transcript WHERE chat_id = ? AND json_extract(item, '$.type') IN ('user_text', 'turn_end') AND json_extract(item, '$.messageId') = ? LIMIT 1")
      .get(chatId, messageId);
  }

  // The newest `limit` messages of one kind to a chat, oldest first.
  lastMessagesTo(toId: Id, kind: Message['kind'], limit: number): Message[] {
    const rows = this.db.prepare('SELECT data FROM messages WHERE to_id = ? AND kind = ? ORDER BY seq DESC LIMIT ?').all(toId, kind, limit) as Row[];
    return rows.map((r) => parse<Message>(r)!).reverse();
  }

  transcriptAfter(chatId: Id, afterSeq: number, limit = 2000): TranscriptEvent[] {
    return (
      this.db
        .prepare('SELECT seq, at, item FROM transcript WHERE chat_id = ? AND seq > ? ORDER BY seq LIMIT ?')
        .all(chatId, afterSeq, limit) as Row[]
    ).map((r) => ({ chatId, seq: Number(r.seq), at: String(r.at), item: unpacked(String(r.item)) }));
  }

  // The messages that were given to the chat and after which it went on itself, not only an agent of it: it may have read
  // them. Written so that SQLite takes the index of the turns.
  messagesPassed(chatId: Id): Set<Id> {
    const ofType = (types: string) => `chat_id = ? AND json_extract(item, '$.type') IN (${types})`;
    const rows = this
      .every(`SELECT json_extract(item, '$.messageId') AS id FROM transcript WHERE ${ofType("'user_text', 'turn_end'")} AND json_extract(item, '$.type') = 'user_text' AND seq < (SELECT max(seq) FROM transcript WHERE ${ofType("'assistant_text', 'tool_call', 'thinking'")} AND json_extract(item, '$.subagentOf') IS NULL)`)
      .all(chatId, chatId) as Row[];
    return new Set(rows.flatMap((r) => (r.id ? [String(r.id)] : [])));
  }

  // The permission requests since the end of the chat's last turn that nothing closed.
  openPermissions(chatId: Id): string[] {
    const ofType = (type: string) => `chat_id = ? AND json_extract(item, '$.type') = '${type}'`;
    const since = `seq > (SELECT COALESCE(MAX(seq), 0) FROM transcript WHERE ${ofType('turn_end')} AND json_extract(item, '$.type') IN ('user_text', 'turn_end'))`;
    const id = `json_extract(item, '$.requestId')`;
    const rows = this
      .every(`SELECT ${id} AS id FROM transcript WHERE ${ofType('permission_request')} AND ${since} AND ${id} NOT IN (SELECT ${id} FROM transcript WHERE ${ofType('permission_closed')} AND ${since})`)
      .all(chatId, chatId, chatId, chatId) as Row[];
    return rows.map((r) => String(r.id));
  }

  // What the transcript of a chat has of its agents: their calls and results ("<type> <call id>"), and the last state of each.
  agentLines(chatId: Id): { steps: Set<string>; states: Map<string, string> } {
    const rows = this.db
      .prepare(`SELECT json_extract(item, '$.type') AS type, json_extract(item, '$.callId') AS id, json_extract(item, '$.status') AS status FROM transcript WHERE chat_id = ? AND json_extract(item, '$.type') IN ('tool_call', 'tool_result', 'subagent') ORDER BY seq`)
      .all(chatId) as Row[];
    return {
      steps: new Set(rows.flatMap((r) => (r.type === 'subagent' ? [] : [`${r.type} ${r.id}`]))),
      states: new Map(rows.flatMap((r) => (r.type === 'subagent' ? [[String(r.id), String(r.status)] as const] : []))),
    };
  }

  // The calls of a chat that started agents, and all that its transcript says of these since, oldest first.
  agentsTold(chatId: Id): { calls: Set<string>; states: { callId: string; status: string; agentId: string | null; at: IsoTime; stopped: boolean; text: string }[] } {
    const of = (key: string) => `json_extract(item, '$.${key}')`;
    const calls = this.db.prepare(`SELECT ${of('callId')} AS id FROM transcript WHERE chat_id = ? AND ${of('type')} = 'tool_call' AND ${of('name')} IN ('Agent', 'Task')`).all(chatId) as Row[];
    const states = this.db
      .prepare(`SELECT at, ${of('callId')} AS callId, ${of('status')} AS status, ${of('agentId')} AS agentId, ${of('stopped')} AS stopped, ${of('text')} AS text FROM transcript WHERE chat_id = ? AND ${of('type')} = 'subagent' ORDER BY seq`)
      .all(chatId) as Row[];
    return {
      calls: new Set(calls.map((r) => String(r.id))),
      states: states.map((r) => ({ callId: String(r.callId), status: String(r.status), agentId: r.agentId === null ? null : String(r.agentId), at: String(r.at), stopped: !!r.stopped, text: String(r.text ?? '') })),
    };
  }

  // What says how a chat stands, of the lines after this one, oldest first: its newest texts with all between them that is no
  // call, the user's last orders, and the last lines of all kinds. Only the beginning of the others is read, as a result can
  // be long.
  saidSince(chatId: Id, after: number): TranscriptEvent[] {
    const orders = this.db
      .prepare("SELECT seq FROM transcript WHERE chat_id = ? AND seq > ? AND json_extract(item, '$.type') IN ('user_text', 'turn_end') AND json_extract(item, '$.from') = 'user' ORDER BY seq DESC LIMIT 3")
      .all(chatId, after) as Row[];
    const seqs = new Set(orders.map((r) => Number(r.seq)));
    const heads = this.db.prepare('SELECT seq, substr(item, 1, 40) AS head FROM transcript WHERE chat_id = ? AND seq > ? ORDER BY seq DESC LIMIT 2000').iterate(chatId, after) as Iterable<Row>;
    let n = 0;
    let texts = 0;
    for (const { seq, head } of heads) {
      const type = /^\{"type":"(\w+)"/.exec(String(head))?.[1] ?? '';
      if (n++ < 40 || !['tool_call', 'tool_result', 'thinking', 'subagent'].includes(type)) seqs.add(Number(seq));
      if (type === 'assistant_text' && ++texts >= 15) break;
    }
    const one = this.db.prepare('SELECT seq, at, item FROM transcript WHERE chat_id = ? AND seq = ?');
    const rows = [...seqs].sort((a, b) => a - b).map((seq) => one.get(chatId, seq) as Row);
    return rows.map((r) => ({ chatId, seq: Number(r.seq), at: String(r.at), item: unpacked(String(r.item)) }));
  }

  // What says how far its plan is, of the lines after this one up to that one, oldest first: the calls of these tools with their answers, also
  // to a call from before (callId), the notes, and behind the last of these calls what tells when its turns ended and began.
  planLines(chatId: Id, after: number, upTo: number, tools: readonly string[], callId?: string): TranscriptEvent[] {
    const rows = this.db
      .prepare(
        `WITH lines AS MATERIALIZED (
           SELECT seq, at, item, json_extract(item, '$.type') AS type, json_extract(item, '$.callId') AS call, json_extract(item, '$.subagentOf') AS agent FROM transcript
           WHERE chat_id = ? AND seq > ? AND seq <= ? AND json_extract(item, '$.type') IN ('tool_call', 'tool_result', 'note', 'user_text', 'assistant_text', 'turn_end', 'error')
         ), calls AS (SELECT seq, call FROM lines WHERE type = 'tool_call' AND agent IS NULL AND json_extract(item, '$.name') IN (${tools.map(() => '?').join(', ')}))
         SELECT seq, at, item FROM lines WHERE type = 'note' OR call = ? OR call IN (SELECT call FROM calls)
           OR (type <> 'tool_result' AND agent IS NULL AND seq > (SELECT COALESCE(MAX(seq), ?) FROM calls)) ORDER BY seq`,
      )
      .all(chatId, after, upTo, ...tools, callId ?? '', callId ? after : Number.MAX_SAFE_INTEGER) as Row[];
    return rows.map((r) => ({ chatId, seq: Number(r.seq), at: String(r.at), item: unpacked(String(r.item)) }));
  }

  // The first thing the user or another chat wrote to it.
  firstOrder(chatId: Id): string | null {
    return this.firstWritten(chatId)?.item.text ?? null;
  }
  firstWritten(chatId: Id): { at: IsoTime; item: Extract<TranscriptItem, { type: 'user_text' }> } | null {
    const row = this.db
      .prepare("SELECT at, item FROM transcript WHERE chat_id = ? AND json_extract(item, '$.type') IN ('user_text', 'turn_end') AND json_extract(item, '$.type') = 'user_text' ORDER BY seq LIMIT 1")
      .get(chatId) as Row | undefined;
    return row ? { at: String(row.at), item: unpacked(String(row.item)) as Extract<TranscriptItem, { type: 'user_text' }> } : null;
  }

  // The newest `limit` transcript events of a chat, oldest first.
  lastTranscriptEvents(chatId: Id, limit: number): TranscriptEvent[] {
    return (
      this.db
        .prepare('SELECT seq, at, item FROM transcript WHERE chat_id = ? ORDER BY seq DESC LIMIT ?')
        .all(chatId, limit) as Row[]
    )
      .map((r) => ({ chatId, seq: Number(r.seq), at: String(r.at), item: unpacked(String(r.item)) }))
      .reverse();
  }

  // What a chat asked others between two times, oldest first; of more than `limit` the newest. to null: up to now.
  asksOf(chatId: Id, from: IsoTime, to: IsoTime | null, limit: number): Message[] {
    return (
      this.every(`SELECT data FROM messages WHERE ${FROM} = ? AND json_extract(data, '$.at') >= ? AND json_extract(data, '$.at') < ? AND kind = 'ask' ORDER BY json_extract(data, '$.at') DESC, seq DESC LIMIT ?`).all(chatId, from, to ?? '9', limit) as Row[]
    )
      .map((r) => parse<Message>(r)!)
      .reverse();
  }

  // The chats that a chat has answered since then, in the order of its answers.
  answeredBy(chatId: Id, since: IsoTime): Id[] {
    return (this.every(`SELECT to_id FROM messages WHERE ${FROM} = ? AND json_extract(data, '$.at') >= ? AND kind = 'answer' ORDER BY json_extract(data, '$.at'), seq`).all(chatId, since) as Row[]).map((r) => String(r.to_id));
  }

  // When a turn of the chat ended for the first time since then. The type is asked as the index transcript_turns has it.
  firstEnd(chatId: Id, since: IsoTime): IsoTime | null {
    const r = this.every("SELECT at FROM transcript WHERE chat_id = ? AND json_extract(item, '$.type') IN ('user_text', 'turn_end') AND json_extract(item, '$.type') = 'turn_end' AND at >= ? ORDER BY seq LIMIT 1").get(chatId, since) as Row | undefined;
    return r ? String(r.at) : null;
  }

  answerTo(messageId: Id): Message | undefined {
    return parse<Message>(this.every("SELECT data FROM messages WHERE json_extract(data, '$.replyTo') = ? AND kind = 'answer' ORDER BY seq LIMIT 1").get(messageId) as Row | undefined);
  }

  // The newest `limit` messages to or from a chat (excluding shell output), oldest first.
  recentMessagesOf(chatId: Id, limit: number): Message[] {
    return (
      this.db
        .prepare("SELECT data FROM messages WHERE (to_id = ? OR json_extract(data, '$.from') = ?) AND kind <> 'shell' ORDER BY seq DESC LIMIT ?")
        .all(chatId, chatId, limit) as Row[]
    )
      .map((r) => parse<Message>(r)!)
      .reverse();
  }
}
