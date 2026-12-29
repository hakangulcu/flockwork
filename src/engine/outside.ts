// Follows chats whose session is open outside the app (Claude, Gemini and Codex), as often as it is opened there.
// - A look every two seconds says which sessions are open outside. Such a chat is read only here and its card shows what
//   the CLI does; it is free again when the session closes there. A session that grew while nobody had it open is read too.
// - Every outside file is only read: new complete lines from a persisted byte offset. Half-written lines, a file that shrank
//   or was replaced, and a compaction lose and double nothing.
// - The app's own turns are in the same file. They are in the transcript already, so the offset goes behind them when a turn
//   of the app ends. What the app and an outside program write at the same time cannot be told apart: that is why the app
//   asks before it starts or writes to a CLI (stillOpenElsewhere), and ends its own idle one when the session opens outside.

import fs, { type FSWatcher } from 'node:fs';
import path from 'node:path';
import { appError } from '../shared/clean.js';
import { agentsAtWork, WAITS_FOR_USER } from '../shared/describe.js';
import type { Account, Chat, EngineEvent, Id, IsoTime, Provider, TranscriptItem } from '../shared/protocol.js';
import { isOrder, parseClaudeLines, TRANSCRIPT_MAX_BYTES, withPulls } from './adapters/claude-history.js';
import { commandsOver, parseClaudePast, readPast } from './adapters/claude-past.js';
import { ClaudeOutsideAgents, type ToldAgents } from './adapters/claude-outside-agents.js';
import { parseCodexLines } from './adapters/codex-log.js';
import { CodexOutsideAgents } from './adapters/codex-outside-agents.js';
import { FAILED_MS, GeminiAgents } from './adapters/gemini-agents.js';
import { parseGeminiLines, type Call } from './adapters/gemini-log.js';
import { AGY_LOG_LINES, TurnLines, type UnreadableLine } from './adapters/unreadable.js';
import { AgentTree } from './agents.js';
import { QUIET_MS, type Adapter, type FollowCursor, type ImportedTranscriptEntry, type OutsideStatus, type Used } from './adapters/types.js';
import type { Store } from './store.js';

const FOLLOW_KEY_PREFIX = 'follow:';
const AGENTS_KEY_PREFIX = 'follow-agents:';
const OWN_RAN = 'own-ran:'; // in front of a chat's id: when the app's own CLI of it ended, for an engine that comes after this one
const DEFAULT_FOLLOW_POLL_MS = 1_000; // behind the file events
const DEFAULT_LOOK_MS = 2_000;
const DEFAULT_DEBOUNCE_MS = 150;
const NO_FILE_MS = 30_000; // a session without a file is looked for again after this
const MOVED_MS = 5_000; // a followed file that is gone is looked for in the other folders again after this
const UNSURE_MS = 5_000; // the look at the open sessions says within this which process has one
const SILENT_MS = 30 * 60_000; // an agy agent that wrote nothing for as long has ended, when nobody knows how old its CLI is
const FIRST_STEPS = 100; // so many of an agy agent that ran before the app found the chat
const TYPED_MS = 3_000; // the engine knows within this that the user typed a prompt on the app's own screen
const AGREE_MS = 1_500; // the session file and what the CLI says of itself agree within this
export const RUNS_BEHIND = 'A background command runs';
export const ASKS = ['AskUserQuestion', 'ExitPlanMode', 'ask_question', 'request_user_input'];
const UNSURE_STEP_MS = 10_000; // a Codex command that began longer ago may wait for the user: its file does not say so
// If a single append burst exceeds this (e.g. long app downtime), jump to the last 2 MB tail.
const MAX_APPEND_READ = 4 * 1024 * 1024;
const SLEEP_GAP_MS = 30_000;

export type ReadLinesResult =
  | { status: 'missing' }
  | { status: 'unchanged'; size: number; mtimeMs: number }
  | { status: 'partial'; size: number; mtimeMs: number }
  | {
      status: 'appended' | 'replaced';
      lines: string[];
      dev: number;
      ino: number;
      offset: number;
      size: number;
      mtimeMs: number;
      truncated: boolean;
      starts?: number[]; // where each line begins, when others in between are left out
    };

// The whole lines of a file up to here, as far back as a transcript is read.
async function linesBefore(file: string, end: number): Promise<string[]> {
  const from = Math.max(0, end - TRANSCRIPT_MAX_BYTES);
  const handle = await fs.promises.open(file, 'r').catch(() => null);
  if (!handle) return [];
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(end - from), 0, end - from, from);
    return buffer.toString('utf8', 0, bytesRead).split('\n').slice(from ? 1 : 0);
  } finally {
    await handle.close();
  }
}

export function loadFollowCursor(store: Store, chatId: Id): FollowCursor | null {
  const raw = store.setting(`${FOLLOW_KEY_PREFIX}${chatId}`);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<FollowCursor>;
    if (!parsed || typeof parsed.file !== 'string' || typeof parsed.offset !== 'number') return null;
    // An older version of the app writes them only into the rest: the larger one of each file is where the app is.
    const apart = JSON.parse(store.setting(`${AGENTS_KEY_PREFIX}${chatId}`) ?? 'null') as FollowCursor['agents'] | null;
    for (const [name, to] of Object.entries(apart ?? {})) parsed.agents = { ...parsed.agents, [name]: Math.max(to, parsed.agents?.[name] ?? 0) };
    return {
      file: parsed.file,
      dev: Number(parsed.dev ?? 0),
      ino: Number(parsed.ino ?? 0),
      offset: Math.max(0, parsed.offset),
      seenKeys: Array.isArray(parsed.seenKeys) ? parsed.seenKeys.filter((k): k is string => typeof k === 'string') : [],
      lastAt: typeof parsed.lastAt === 'string' ? parsed.lastAt : new Date(0).toISOString(),
      inTurn: parsed.inTurn === true,
      step: parsed.step && typeof parsed.step.text === 'string' && typeof parsed.step.since === 'string' ? parsed.step : null,
      ...(Array.isArray(parsed.claudeCalls) ? { claudeCalls: parsed.claudeCalls } : {}),
      ...(Array.isArray(parsed.geminiCalls) ? { geminiCalls: parsed.geminiCalls } : {}),
      ...(Array.isArray(parsed.codexCalls) ? { codexCalls: parsed.codexCalls } : {}),
      ...(typeof parsed.lastActivityMs === 'number' ? { lastActivityMs: parsed.lastActivityMs } : {}),
      ...(Array.isArray(parsed.tasks) ? { tasks: parsed.tasks } : {}),
      ...(parsed.agents && typeof parsed.agents === 'object' ? { agents: parsed.agents } : {}),
      ...(parsed.own ? { own: true } : {}),
      ...(typeof parsed.floor === 'string' ? { floor: parsed.floor } : {}),
      ...(parsed.gate ? { gate: true } : {}),
      ...(typeof parsed.ownTo === 'number' ? { ownTo: parsed.ownTo } : {}),
      ...(Array.isArray(parsed.lines?.odd) ? { lines: parsed.lines } : {}),
      ...(typeof parsed.failed?.text === 'string' && typeof parsed.failed.at === 'string' ? { failed: parsed.failed } : {}),
    };
  } catch {
    return null;
  }
}

// Of each cursor, as every look asks it of every chat, and a cursor names up to 500 lines it has seen.
const floors = new WeakMap<Store, Map<Id, string | null>>();

function floorOf(store: Store, chatId: Id): string | null {
  let known = floors.get(store);
  if (!known) floors.set(store, (known = new Map()));
  let floor = known.get(chatId);
  if (floor === undefined) known.set(chatId, (floor = loadFollowCursor(store, chatId)?.floor ?? null));
  return floor;
}

export function saveFollowCursor(store: Store, chatId: Id, cursor: FollowCursor): void {
  floors.get(store)?.set(chatId, cursor.floor ?? null);
  store.putSetting(`${FOLLOW_KEY_PREFIX}${chatId}`, JSON.stringify(cursor));
  saveAgentOffsets(store, chatId, cursor.agents);
}

// Apart from the rest: while agents work it changes every second, and the rest is ten times as long.
function saveAgentOffsets(store: Store, chatId: Id, agents: FollowCursor['agents']): void {
  const key = `${AGENTS_KEY_PREFIX}${chatId}`;
  const text = JSON.stringify(agents ?? null);
  if ((store.setting(key) ?? 'null') !== text) store.putSetting(key, text);
}

// Filters entries when bringing back a removed chat so already-stored lines are never appended twice.
export function filterFreshImportEntries(
  entries: readonly ImportedTranscriptEntry[],
  lastAt: string | null,
  prevCursor: FollowCursor | null,
  nextCursor: FollowCursor | null | undefined,
): ImportedTranscriptEntry[] {
  if (!entries.length) return [];
  if (prevCursor && nextCursor && entries.some((e) => typeof e.key === 'string')) {
    if (
      prevCursor.file === nextCursor.file &&
      prevCursor.dev === nextCursor.dev &&
      prevCursor.ino === nextCursor.ino &&
      nextCursor.offset <= prevCursor.offset
    ) {
      return [];
    }
    const seen = new Set(prevCursor.seenKeys);
    let lastMatch = -1;
    for (let i = 0; i < entries.length; i++) {
      const k = entries[i]!.key;
      if (k && seen.has(k)) lastMatch = i;
    }
    if (lastMatch >= 0) {
      return entries.slice(lastMatch + 1).filter((e) => !e.key || !seen.has(e.key));
    }
    if (prevCursor.seenKeys.length > 0 && prevCursor.file === nextCursor.file && prevCursor.dev === nextCursor.dev && prevCursor.ino === nextCursor.ino) {
      return entries.filter((e) => !e.key || !seen.has(e.key));
    }
  }
  return entries.filter((e) => !lastAt || e.at > lastAt);
}

// Reads only newly appended complete '\n'-terminated lines from `cursor.offset`,
// or re-reads the tail when the file shrank, was replaced (different dev/ino), or has no cursor yet. claude: the tail goes back
// to the user's last orders.
export async function readNewLines(file: string, cursor: FollowCursor | null, claude = false): Promise<ReadLinesResult> {
  let handle: fs.promises.FileHandle;
  try {
    handle = await fs.promises.open(file, 'r');
  } catch {
    return { status: 'missing' };
  }
  try {
    const st = await handle.stat();
    const sameFile = !!cursor && cursor.file === file && cursor.dev === st.dev && cursor.ino === st.ino;

    if (sameFile && st.size === cursor.offset) {
      return { status: 'unchanged', size: st.size, mtimeMs: st.mtimeMs };
    }

    const goesOn = sameFile && st.size > cursor.offset;
    const from = goesOn ? cursor.offset : 0;
    if (claude && st.size - from > (goesOn ? MAX_APPEND_READ : TRANSCRIPT_MAX_BYTES)) {
      const { end, ...past } = await readPast(handle, from, st.size);
      if (end === from) return { status: 'partial', size: st.size, mtimeMs: st.mtimeMs };
      return { status: goesOn ? 'appended' : 'replaced', ...past, dev: st.dev, ino: st.ino, offset: end, size: st.size, mtimeMs: st.mtimeMs };
    }

    if (sameFile && st.size > cursor.offset) {
      const delta = st.size - cursor.offset;
      const truncated = delta > MAX_APPEND_READ;
      const startPos = truncated ? st.size - TRANSCRIPT_MAX_BYTES : cursor.offset;
      const len = st.size - startPos;
      const buf = Buffer.alloc(len);
      const { bytesRead } = await handle.read(buf, 0, len, startPos);
      const slice = buf.subarray(0, bytesRead);
      const end = slice.lastIndexOf(0x0a) + 1;
      if (end === 0) return { status: 'partial', size: st.size, mtimeMs: st.mtimeMs };
      const lines = slice.subarray(0, end).toString('utf8').split('\n');
      if (lines.length && lines[lines.length - 1] === '') lines.pop();
      if (truncated && lines.length) lines.shift(); // first line may be cut mid-way
      return {
        status: 'appended',
        lines,
        dev: st.dev,
        ino: st.ino,
        offset: startPos + end,
        size: st.size,
        mtimeMs: st.mtimeMs,
        truncated,
      };
    }

    // Replaced (new dev/ino), shrunk (size < offset), or no prior cursor.
    if (st.size === 0) {
      return { status: 'replaced', lines: [], dev: st.dev, ino: st.ino, offset: 0, size: 0, mtimeMs: st.mtimeMs, truncated: false };
    }
    const truncated = st.size > TRANSCRIPT_MAX_BYTES;
    const startPos = truncated ? st.size - TRANSCRIPT_MAX_BYTES : 0;
    const len = st.size - startPos;
    const buf = Buffer.alloc(len);
    const { bytesRead } = await handle.read(buf, 0, len, startPos);
    const slice = buf.subarray(0, bytesRead);
    const end = slice.lastIndexOf(0x0a) + 1;
    if (end === 0) return { status: 'partial', size: st.size, mtimeMs: st.mtimeMs };
    const lines = slice.subarray(0, end).toString('utf8').split('\n');
    if (lines.length && lines[lines.length - 1] === '') lines.pop();
    if (truncated && lines.length) lines.shift();
    return {
      status: 'replaced',
      lines,
      dev: st.dev,
      ino: st.ino,
      offset: startPos + end,
      size: st.size,
      mtimeMs: st.mtimeMs,
      truncated,
    };
  } finally {
    await handle.close();
  }
}

export interface OutsideDeps {
  now(): number;
  closing(): boolean;
  store: Store;
  takesNoWrite(): boolean; // the database, since one failed
  getChat(id: Id): Chat | undefined;
  allChats(): Chat[];
  isDoneTask(taskId: Id | null): boolean;
  getAccount(id: Id): Account | undefined;
  getAdapter(provider: Provider): Adapter | undefined;
  // The chat's own CLI in the app: none, one between turns, or one that works, starts or ends.
  ownCli(chatId: Id): 'none' | 'idle' | 'busy';
  endOwnCli(chat: Chat): void;
  locked(chat: Chat): void; // it is open outside from now on
  freed(chat: Chat): void; // it is not any more: what waited may go
  saveChat(chat: Chat): void;
  emitChat(chat: Chat): void;
  emit(event: EngineEvent): void;
  tellAgents(chat: Chat, tree: AgentTree): void;
  endedAgents(tree: AgentTree, chatId: Id, since?: IsoTime): void; // those the app knows of the last day, into this tree
  appendTranscriptAt(chatId: Id, at: IsoTime, item: TranscriptItem): void;
  markCompacted(chatId: Id): void;
  agentsDid(chat: Chat, steps: readonly Pick<ImportedTranscriptEntry, 'at' | 'item' | 'ran'>[]): void; // new steps of the agents of an outside chat
  wrote(chat: Chat, entries: readonly ImportedTranscriptEntry[], model: string | null, leftOut: boolean): void; // new lines of an outside run, the model they name, and whether there were more in front of them
  moved(chat: Chat): void; // its session file went to another folder
  skipped(chat: Chat, since: IsoTime | null): void; // so much was new that only the end of it was read. since: what was read before ends here
  unreadable(chat: Chat, lines: readonly UnreadableLine[]): void; // of what an outside CLI wrote
  used(chat: Chat, by: readonly Used[]): void; // by its agents (Gemini)
  commandOver(chat: Chat, task: string): void; // one that ran in the background, by the id of its CLI
  log(line: string): void;
}

export interface OutsideOptions {
  followPollMs?: number;
  openElsewhereCheckMs?: number;
  quietMs?: number;
  debounceMs?: number;
}

interface WatchEntry {
  chatId: Id;
  file: string | null;
  cursor: FollowCursor | null;
  watcher: FSWatcher | null;
  watcherIno: number | null;
  seekAt: number; // its file is gone: when to look for it elsewhere again
  debounceTimer: NodeJS.Timeout | null;
  lastStatSize: number;
  lastSign: number; // of the session file
  agentsSign: number; // of its agents: when one last wrote
  status: OutsideStatus | null;
  asks: { sessionId: string; since: IsoTime } | null; // Gemini: the session that asks the user something in the terminal, the chat's own or that of an agent
  waits: boolean; // for the user, or for a command behind its turn or that of its agent: no silence to report
  caughtUp: boolean;
  inFlight: Promise<void> | null;
  next: Promise<void> | null; // the read after it
  force: boolean; // for the next read
  followedAt: number;
  claude: ClaudeOutsideAgents | CodexOutsideAgents | null; // of the CLIs that keep a file for each of their agents
  agentsSince: IsoTime | null; // the chat's own turn is over since then, and its agents go on
  // Gemini: the subagents it started, each in a session of its own, and the chat's `agents` they make.
  agy: AgyAgents | null;
  agyFrom: number; // its file was read up to here before the app followed the chat
  agyLater: ImportedTranscriptEntry[]; // new since then, until those from before are taken up
}

// A chat that is not open outside: where its session file was when it was last read.
interface Known {
  sessionId: string;
  file: string | null;
  size: number;
  mtimeMs: number;
  retryAt: number;
}

// Keeps which lines of a chat ran outside the app (Chat.outside). from null: up to `to`, from where that began.
export function ranOutside(chat: Chat, from: number | null, to: number | null): void {
  const list = [...(chat.outside ?? [])];
  const open = list.at(-1)?.[1] === null ? list.pop()! : null;
  const start = open?.[0] ?? from;
  if (start === null) return;
  chat.outside = to !== null && to < start ? list : [...list, [start, to] as [number, number | null]].slice(-50);
}

interface AgyAgents {
  agents: GeminiAgents;
  tree: AgentTree;
  calls: Map<string, Call>;
  past: ImportedTranscriptEntry[] | null; // what they did before the app followed the chat, while that is read
}

export class OutsideFollower {
  private readonly followPollMs: number;
  private readonly lookMs: number;
  private readonly quietMs: number;
  private readonly debounceMs: number;
  private readonly watched = new Map<Id, WatchEntry>();
  private readonly known = new Map<Id, Known>();
  private readonly ownTurns = new Set<Id>(); // chats whose own turn began and is not marked as over
  private readonly changing = new Map<Id, Promise<unknown>>(); // one change of a chat between open, free and caught up at a time
  private readonly ownAlive = new Set<Id>(); // chats whose own CLI had a turn and has not ended
  private readonly ownRan = new Map<Id, number>(); // when the app's own CLI of a chat was last seen running, or ended (wall clock)
  private followTimer: NodeJS.Timeout | null = null;
  private lookTimer: NodeJS.Timeout | null = null;
  private looking = false;
  private lastTickAt: number;

  constructor(
    private readonly deps: OutsideDeps,
    opts: OutsideOptions = {},
  ) {
    this.followPollMs = opts.followPollMs ?? DEFAULT_FOLLOW_POLL_MS;
    this.lookMs = opts.openElsewhereCheckMs ?? DEFAULT_LOOK_MS;
    this.quietMs = opts.quietMs ?? QUIET_MS;
    this.debounceMs = opts.debounceMs ?? DEFAULT_DEBOUNCE_MS;
    this.lastTickAt = deps.now();
  }

  get watchedCount(): number {
    return this.watched.size;
  }

  // Takes up every chat that was open outside when the app closed, from its saved cursor, and begins to look.
  start(): void {
    if (this.deps.closing()) return;
    for (const chat of this.deps.allChats()) {
      if (this.shouldWatch(chat)) this.watch(chat, { catchUp: true });
    }
    this.lookTimer ??= setInterval(() => void this.look(), this.lookMs);
    this.lookTimer.unref();
  }

  watch(chat: Chat, opts: { cursor?: FollowCursor | null; catchUp?: boolean } = {}): void {
    if (!this.shouldWatch(chat)) return;
    this.stopWatching(chat.id);
    this.known.delete(chat.id);
    if (opts.cursor) saveFollowCursor(this.deps.store, chat.id, opts.cursor);
    const entry = this.entryFor(chat, opts.cursor);
    entry.caughtUp = !opts.catchUp;
    this.watched.set(chat.id, entry);
    this.ensureTimer();
    if (entry.file) this.attachWatcher(entry, entry.file);
    if (entry.cursor && !opts.catchUp) this.applyCardState(chat, entry, entry.cursor);
    void this.pollOne(chat.id);
  }

  stopWatching(chatId: Id): void {
    const entry = this.watched.get(chatId);
    if (!entry) return;
    this.detachWatcher(entry);
    if (entry.debounceTimer) clearTimeout(entry.debounceTimer);
    entry.debounceTimer = null;
    this.watched.delete(chatId);
    if (this.watched.size === 0) this.clearTimer();
    // Its CLI ended or the app follows it no more: nothing tells of its agents any more.
    entry.agy?.agents.close();
    const tree = (entry.agy ?? entry.claude)?.tree;
    const chat = this.deps.getChat(chatId);
    // When the app closes, they work on.
    if (!this.deps.closing() && tree?.stop() && chat) this.deps.tellAgents(chat, tree);
  }

  // A turn of the app begins: what the session file gets from here on is the app's. The session may have no id yet: a new
  // chat's, or the one that a move to another account starts.
  ownTurn(chat: Chat): void {
    this.ownAlive.add(chat.id);
    if (!this.mayFollow(chat) || this.ownTurns.has(chat.id)) return;
    this.ownTurns.add(chat.id);
    const cursor = loadFollowCursor(this.deps.store, chat.id) ?? this.blankCursor();
    if (!cursor.own) saveFollowCursor(this.deps.store, chat.id, { ...cursor, own: true });
  }

  // The app's own CLI of the chat ended: what its session files got until now was written by the app.
  ownCliEnded(chat: Chat): void {
    const now = Date.now();
    this.ownRan.set(chat.id, now);
    this.ownAlive.delete(chat.id);
    try {
      this.deps.store.putSetting(OWN_RAN + chat.id, String(now));
      const cursor = loadFollowCursor(this.deps.store, chat.id);
      if (cursor?.gate && cursor.file) saveFollowCursor(this.deps.store, chat.id, { ...cursor, ownTo: fs.statSync(cursor.file, { throwIfNoEntry: false })?.size ?? 0 });
    } catch (err) {
      this.deps.log(`keeping where a chat's own CLI ended failed: ${appError(err)}`); // the app quits, for example
    }
  }

  // It is over: what is in the file now is in the transcript already. False: that could not be kept, as on a full disk. Until
  // it is, nobody may read the file: the turn would come in a second time, as one from outside.
  ownTurnOver(chat: Chat, starting = false): boolean {
    if (!this.ownTurns.has(chat.id) || (!starting && this.deps.ownCli(chat.id) === 'busy')) return true;
    if (!this.canFollow(chat)) {
      this.ownTurns.delete(chat.id);
      return true;
    }
    if (this.deps.takesNoWrite()) return false; // to try would stop the engine for the time that a write waits, at every look
    this.known.delete(chat.id);
    const file = this.resolveFile(chat);
    let st: fs.Stats | null = null;
    try {
      st = file ? fs.statSync(file) : null;
    } catch {
      // not written yet
    }
    const at = new Date(this.deps.now()).toISOString();
    const cursor: FollowCursor = { ...this.blankCursor(), ...(st && file ? { file, dev: st.dev, ino: st.ino, offset: st.size } : {}), lastAt: at, floor: at, gate: true };
    try {
      this.deps.store.atomic(() => saveFollowCursor(this.deps.store, chat.id, cursor), true);
    } catch (err) {
      this.deps.log(`keeping where a turn of a chat ended failed: ${appError(err)}`); // the look for the others goes on
      return false;
    }
    this.ownTurns.delete(chat.id);
    return true;
  }

  // Asked right before the app starts this chat's CLI or writes to it: two programs must never write one session. Follows
  // the chat when it is open outside; else the transcript has all that was written outside before this returns.
  // starting: the app's own CLI does not run yet, though the chat counts as busy.
  async stillOpenElsewhere(chat: Chat, starting = false): Promise<boolean> {
    if (!chat.sessionId) return chat.openElsewhere;
    if (!starting && this.deps.ownCli(chat.id) === 'busy') return false; // a turn of the app runs in it already
    const account = this.deps.getAccount(chat.accountId);
    const adapter = account ? this.deps.getAdapter(account.provider) : undefined;
    if (!account || !adapter || (!chat.openElsewhere && !this.canFollow(chat))) return chat.openElsewhere;
    const sessionId = chat.sessionId;
    const kept = this.ownTurnOver(chat, starting);
    let open: boolean;
    try {
      open = (await this.openIds(account, adapter, [chat], false, starting)).has(sessionId);
    } catch {
      return chat.openElsewhere;
    }
    if (chat.sessionId !== sessionId || this.deps.closing()) return chat.openElsewhere;
    if (!kept) return open;
    await this.settle(chat, open, starting).catch((err: unknown) => this.deps.log(`following a chat failed: ${appError(err)}`));
    return chat.openElsewhere;
  }

  // Asked anew, for a chat on the map or not. Changes nothing.
  async isOpen(chat: Chat): Promise<boolean> {
    const account = this.deps.getAccount(chat.accountId);
    const adapter = account && this.deps.getAdapter(account.provider);
    return !!adapter && (await this.openIds(account!, adapter, [chat], false)).has(chat.sessionId!);
  }

  // Which sessions are open outside now, one question per account.
  async look(): Promise<void> {
    if (this.looking || this.deps.closing()) return;
    this.looking = true;
    try {
      const byAccount = new Map<Id, Chat[]>();
      for (const chat of this.deps.allChats()) {
        if (!this.canFollow(chat)) {
          this.stopWatching(chat.id);
          continue;
        }
        if (this.deps.ownCli(chat.id) === 'busy') continue;
        if (!this.ownTurnOver(chat)) continue; // also here: a turn that was cut has no end of its own
        byAccount.set(chat.accountId, [...(byAccount.get(chat.accountId) ?? []), chat]);
      }
      for (const [accountId, chats] of byAccount) {
        const account = this.deps.getAccount(accountId);
        const adapter = account ? this.deps.getAdapter(account.provider) : undefined;
        if (!account || !adapter) continue;
        const asked = new Map(chats.map((c) => [c.id, c.sessionId!]));
        let open: ReadonlySet<string>;
        try {
          open = await this.openIds(account, adapter, chats, true);
        } catch (err) {
          this.deps.log(`checking chats open elsewhere for ${account.name} failed: ${appError(err)}`);
          continue;
        }
        for (const chat of chats) {
          if (this.deps.closing()) return;
          if (chat.sessionId !== asked.get(chat.id) || !this.canFollow(chat)) continue;
          await this.settle(chat, open.has(chat.sessionId!), false).catch((err: unknown) => this.deps.log(`following a chat failed: ${appError(err)}`));
        }
      }
    } finally {
      this.looking = false;
    }
  }

  // Polls one watched chat. force: also one that is about to be free.
  pollOne(chatId: Id, opts: { force?: boolean } = {}): Promise<void> {
    const entry = this.watched.get(chatId);
    if (!entry || this.deps.closing()) return Promise.resolve();
    if (opts.force) entry.force = true;
    // One read at a time. All who ask during one get the next: when reads take longer than the time between two, somebody
    // always asks, and still nobody waits for more than two.
    if (!entry.inFlight) return this.read(entry);
    entry.next ??= entry.inFlight.then(() => {
      entry.next = null;
      return this.watched.get(chatId) === entry && !this.deps.closing() ? this.read(entry) : undefined;
    });
    return entry.next;
  }

  private read(entry: WatchEntry): Promise<void> {
    const { force } = entry;
    entry.force = false;
    const run = this.runPoll(entry, force)
      .catch((err: unknown) => this.deps.log(`reading an outside chat failed: ${appError(err)}`))
      .finally(() => (entry.inFlight = null));
    entry.inFlight = run;
    return run;
  }

  shutdown(): void {
    if (this.lookTimer) clearInterval(this.lookTimer);
    this.lookTimer = null;
    for (const id of [...this.watched.keys()]) this.stopWatching(id);
  }

  /* ---------- open, free, caught up ---------- */

  private canFollow(chat: Chat): boolean {
    return !!chat.sessionId && this.mayFollow(chat);
  }

  private mayFollow(chat: Chat): boolean {
    return !this.deps.closing() && !chat.removedAt && !this.deps.isDoneTask(chat.taskId) && !['local', 'grok'].includes(this.deps.getAccount(chat.accountId)?.provider ?? ''); // Grok says nowhere what a chat outside does
  }

  private shouldWatch(chat: Chat): boolean {
    return chat.openElsewhere && this.canFollow(chat);
  }

  // starting: the chat's own CLI does not run yet, though it counts as busy.
  private async openIds(account: Account, adapter: Adapter, chats: Chat[], look: boolean, starting = false): Promise<ReadonlySet<string>> {
    if (!adapter.openElsewhereIds) return new Set((await adapter.listExisting(account)).filter((e) => e.openElsewhere).map((e) => e.sessionId));
    // What the app's own CLI wrote, while it runs and before it ended, is no sign of an outside one.
    const ownUntil = new Map<string, number>();
    const copied = new Map<string, string>();
    for (const c of chats) {
      if (!starting && this.deps.ownCli(c.id) !== 'none') this.ownRan.set(c.id, Date.now());
      if (!this.ownRan.has(c.id)) this.ownRan.set(c.id, Number(this.deps.store.setting(OWN_RAN + c.id)) || 0);
      const floor = floorOf(this.deps.store, c.id);
      const until = Math.max(floor ? Date.parse(floor) : 0, this.ownRan.get(c.id)!);
      // Nor is the copy that a move made. What its CLI wrote before that, it wrote on the other account.
      const copy = account.provider === 'gemini' ? this.deps.store.handoff(c.id)?.geminiCopy?.copied : undefined;
      if (copy) copied.set(c.sessionId!, copy.files);
      if (until > (copy?.at ?? 0)) ownUntil.set(c.sessionId!, until);
    }
    return adapter.openElsewhereIds(account, chats.map((c) => c.sessionId!), { look, ownUntil, copied });
  }

  private settle(chat: Chat, open: boolean, starting: boolean): Promise<void> {
    const run = (this.changing.get(chat.id) ?? Promise.resolve()).then(async () => {
      if (this.deps.closing() || this.deps.getChat(chat.id) !== chat || !chat.sessionId) return;
      if (!starting && this.deps.ownCli(chat.id) === 'busy') return;
      if (open === chat.openElsewhere) return open ? undefined : this.catchUp(chat, starting);
      return open ? this.lock(chat, starting) : this.unlock(chat);
    });
    const settled = run.catch(() => {}).finally(() => {
      if (this.changing.get(chat.id) === settled) this.changing.delete(chat.id);
    });
    this.changing.set(chat.id, settled);
    return run;
  }

  private async lock(chat: Chat, starting: boolean): Promise<void> {
    if (!starting && this.deps.ownCli(chat.id) === 'idle') this.deps.endOwnCli(chat);
    chat.openElsewhere = true;
    ranOutside(chat, this.deps.store.lastSeq(chat.id) + 1, null);
    this.deps.locked(chat);
    this.deps.saveChat(chat);
    this.watch(chat, { catchUp: true });
    await this.pollOne(chat.id);
  }

  // Reads the last outside lines before the chat goes on in the app.
  private async unlock(chat: Chat): Promise<void> {
    await this.pollOne(chat.id, { force: true });
    const cursor = this.watched.get(chat.id)?.cursor;
    // agy's log does not say that a turn is over whose last word the app could not read.
    if (cursor?.inTurn && cursor.lines && !cursor.failed && this.deps.getAccount(chat.accountId)?.provider === 'gemini') this.deps.unreadable(chat, new TurnLines(AGY_LOG_LINES, cursor.lines).ends());
    this.stopWatching(chat.id);
    if (this.deps.getChat(chat.id) !== chat || !chat.openElsewhere || this.deps.closing()) return;
    this.atRest(chat);
    chat.openElsewhere = false;
    ranOutside(chat, null, this.deps.store.lastSeq(chat.id));
    chat.step = null;
    chat.quietSince = null;
    this.deps.freed(chat);
  }

  // What a session got while it was open nowhere we know of: an outside run between two looks, or while the app was closed.
  private async catchUp(chat: Chat, starting: boolean): Promise<void> {
    let known = this.known.get(chat.id);
    if (!known || known.sessionId !== chat.sessionId || (!known.file && Date.now() >= known.retryAt)) {
      known = { sessionId: chat.sessionId!, file: this.resolveFile(chat), size: -1, mtimeMs: 0, retryAt: Date.now() + NO_FILE_MS };
      this.known.set(chat.id, known);
    }
    if (!known.file) return;
    const st = await fs.promises.stat(known.file).catch(() => null);
    if (!st?.isFile()) {
      known.file = null;
      return;
    }
    if (st.size === known.size && st.mtimeMs === known.mtimeMs) return;
    const entry = this.entryFor(chat);
    entry.caughtUp = false;
    if (!(await this.readMain(chat, entry, { starting }))) return;
    this.atRest(chat);
    Object.assign(known, { size: st.size, mtimeMs: st.mtimeMs });
  }

  // Nothing of a closed session runs on.
  private atRest(chat: Chat): void {
    const c = loadFollowCursor(this.deps.store, chat.id);
    if (c?.failed && !c.own) this.endFailed(chat, c);
    else if (c && !c.own && (c.inTurn || c.step || c.tasks?.length)) saveFollowCursor(this.deps.store, chat.id, { ...c, inTurn: false, step: null, tasks: [] });
  }

  // agy ended the turn with an error: only that nothing came after it says so. A later word of the model opens it again.
  private endFailed(chat: Chat, { failed, lines: _lines, ...cursor }: FollowCursor): FollowCursor {
    const next: FollowCursor = { ...cursor, inTurn: false, step: null, geminiCalls: [], tasks: [] };
    this.deps.store.atomic(() => {
      this.deps.appendTranscriptAt(chat.id, failed!.at, { type: 'error', text: failed!.text });
      saveFollowCursor(this.deps.store, chat.id, next);
    });
    return next;
  }

  private entryFor(chat: Chat, given?: FollowCursor | null): WatchEntry {
    const cursor = given !== undefined ? given : this.cursorOf(chat);
    const now = this.deps.now();
    return {
      chatId: chat.id,
      file: cursor?.file || this.resolveFile(chat),
      cursor,
      watcher: null,
      watcherIno: cursor?.ino ?? null,
      seekAt: 0,
      debounceTimer: null,
      lastStatSize: cursor?.offset ?? -1,
      lastSign: cursor ? Math.min(now, Math.max(Date.parse(cursor.lastAt) || 0, cursor.lastActivityMs ?? 0) || now) : now,
      agentsSign: 0,
      status: null,
      asks: null,
      waits: false,
      caughtUp: true,
      inFlight: null,
      next: null,
      force: false,
      followedAt: Date.now(),
      claude: null,
      agentsSince: null,
      agy: null,
      agyFrom: cursor?.offset ?? 0,
      agyLater: [],
    };
  }

  private blankCursor(): FollowCursor {
    return { file: '', dev: 0, ino: 0, offset: 0, seenKeys: [], lastAt: new Date(0).toISOString(), inTurn: false, step: null };
  }

  // Where the app's copy of the session ends. Without an offset in this file, the time of its last line says it.
  private cursorOf(chat: Chat): FollowCursor | null {
    const cursor = loadFollowCursor(this.deps.store, chat.id);
    if (cursor && !cursor.own && (cursor.file === this.resolveFile(chat) || (cursor.file && !this.resolveFile(chat)))) return cursor;
    // The app's own: not marked as over because the app ended in it, in a session the chat went to later, or from before
    // the app kept offsets.
    const last = this.deps.store.lastTranscriptEvents(chat.id, 200).findLast((e) => !['note', 'shell', 'shell_end', 'error'].includes(e.item.type))?.at;
    const floor = !cursor || cursor.own ? last : (cursor.floor ?? last);
    const { gate: _gate, agents: _agents, ...rest } = cursor ?? this.blankCursor();
    if (!floor) return null;
    return { ...rest, ...(cursor?.own ? {} : { file: '', offset: 0 }), floor };
  }

  private resolveFile(chat: Chat): string | null {
    if (!chat.sessionId) return null;
    const account = this.deps.getAccount(chat.accountId);
    const adapter = account ? this.deps.getAdapter(account.provider) : undefined;
    return adapter?.sessionFile?.(account!, chat.sessionId, chat.cwd) ?? null;
  }

  /* ---------- timers and file events ---------- */

  private ensureTimer(): void {
    if (this.followTimer) return;
    this.lastTickAt = this.deps.now();
    this.followTimer = setInterval(() => this.onPollTick(), this.followPollMs);
    this.followTimer.unref();
  }

  private clearTimer(): void {
    if (this.followTimer) clearInterval(this.followTimer);
    this.followTimer = null;
  }

  private onPollTick(): void {
    if (this.deps.closing()) return;
    const now = this.deps.now();
    const slept = now - this.lastTickAt - this.followPollMs;
    this.lastTickAt = now;
    for (const entry of [...this.watched.values()]) {
      if (slept > SLEEP_GAP_MS) {
        entry.lastSign += slept;
        entry.agentsSign += slept;
      }
      const chat = this.deps.getChat(entry.chatId);
      if (!chat || !this.shouldWatch(chat)) {
        this.stopWatching(entry.chatId);
        continue;
      }
      void this.pollOne(entry.chatId);
    }
  }

  private attachWatcher(entry: WatchEntry, file: string): void {
    if (entry.watcher) return;
    try {
      const watcher = fs.watch(file, (eventType) => {
        if (this.deps.closing() || !this.watched.has(entry.chatId)) return;
        if (eventType === 'rename') this.detachWatcher(entry);
        this.scheduleDebouncedPoll(entry);
      });
      watcher.on('error', () => this.detachWatcher(entry));
      watcher.unref();
      entry.watcher = watcher;
    } catch {
      // File may not exist yet; poll timer retries cleanly.
    }
  }

  private detachWatcher(entry: WatchEntry): void {
    if (!entry.watcher) return;
    try {
      entry.watcher.close();
    } catch {
      // already closed
    }
    entry.watcher = null;
  }

  private scheduleDebouncedPoll(entry: WatchEntry): void {
    if (entry.debounceTimer) return;
    entry.debounceTimer = setTimeout(() => {
      entry.debounceTimer = null;
      void this.pollOne(entry.chatId);
    }, this.debounceMs);
    entry.debounceTimer.unref();
  }

  /* ---------- reading ---------- */

  private async runPoll(entry: WatchEntry, force: boolean): Promise<void> {
    const chat = this.deps.getChat(entry.chatId);
    if (!chat || this.deps.closing() || !chat.sessionId || (!force && !this.shouldWatch(chat))) return;
    const account = this.deps.getAccount(chat.accountId);
    if (!account) return;
    await this.readMain(chat, entry, { force });
    if (account.provider !== 'gemini') await this.readAgents(chat, entry);
    else {
      const gaveUp = entry.cursor?.failed && this.watched.get(chat.id) === entry && this.deps.now() - entry.lastSign > FAILED_MS;
      if (gaveUp && !this.deps.closing()) entry.cursor = this.endFailed(chat, entry.cursor!);
      if (!entry.agy) await this.takeUpAgy(chat, entry);
      if (entry.cursor && !entry.cursor.inTurn) entry.agy?.agents.release(chat.sessionId);
      entry.agy?.agents.look();
      entry.asks = this.agyAsks(chat, account, entry);
    }
    entry.status = (await this.deps.getAdapter(account.provider)?.outsideStatus?.(chat.sessionId).catch(() => null)) ?? null;
    if (entry.cursor && this.watched.get(chat.id) === entry && !this.deps.closing()) this.applyCardState(chat, entry, entry.cursor);
  }

  // A call without a result yet runs, or waits for the user's permission: agy's log does not say which.
  private agyAsks({ sessionId }: Chat, account: Account, { cursor, agy }: WatchEntry): WatchEntry['asks'] {
    const call = cursor?.inTurn ? cursor.geminiCalls?.[0] : undefined;
    const open = [
      ...(call ? [{ sessionId: sessionId!, since: call.since }] : []),
      ...(agy?.agents.unanswered ?? []).map((a) => ({ sessionId: a.id, since: new Date(a.at).toISOString() })),
    ];
    const waiting = open.length ? this.deps.getAdapter('gemini')?.waitForUser?.(account, open.map((o) => o.sessionId)) : undefined;
    return open.find((o) => waiting?.has(o.sessionId)) ?? null;
  }

  // Brings the transcript up to the end of the session file. False: not now.
  private async readMain(chat: Chat, entry: WatchEntry, opts: { force?: boolean; starting?: boolean }): Promise<boolean> {
    const followed = this.watched.get(chat.id) === entry;
    const sessionId = chat.sessionId!;
    const provider = this.deps.getAccount(chat.accountId)?.provider;
    entry.file ??= this.resolveFile(chat);
    const file = entry.file;
    if (!file || !provider) return false;
    const st = await fs.promises.stat(file).catch(() => null);
    if (!st || !st.isFile()) {
      this.detachWatcher(entry);
      this.seek(chat, entry, file);
      return false;
    }
    if (followed) {
      if (entry.watcherIno !== null && entry.watcherIno !== st.ino) this.detachWatcher(entry);
      entry.watcherIno = st.ino;
      if (!entry.watcher) this.attachWatcher(entry, file);
    }
    const caughtUp = entry.caughtUp;

    // Fast path when quiet: one stat, zero bytes read, zero SQLite writes.
    if (entry.cursor && st.dev === entry.cursor.dev && st.ino === entry.cursor.ino && st.size === entry.lastStatSize) {
      entry.caughtUp = true;
      return true;
    }
    const prev = entry.cursor;
    const read = await readNewLines(file, prev?.file ? prev : null, provider === 'claude');
    const late = () => this.deps.closing() || chat.sessionId !== sessionId || (followed && !opts.force && this.watched.get(chat.id) !== entry);
    if (late()) return false;
    if (read.status === 'missing') {
      this.detachWatcher(entry);
      return false;
    }
    if (read.status === 'unchanged' || read.status === 'partial') {
      if (read.status === 'partial' && read.size !== entry.lastStatSize) entry.lastSign = caughtUp ? this.deps.now() : Math.min(this.deps.now(), read.mtimeMs);
      entry.lastStatSize = read.size;
      entry.caughtUp = true;
      return true;
    }

    const mode = read.status === 'appended' ? 'append' : 'replace';
    const state = { lastAt: prev?.file || prev?.floor ? prev.lastAt : new Date(read.mtimeMs).toISOString(), inTurn: prev?.inTurn ?? false, step: prev?.step ?? null, seenKeys: prev?.seenKeys ?? [], lines: prev?.lines };
    const place = { file, dev: read.dev, ino: read.ino, offset: read.offset, lastActivityMs: read.mtimeMs, ...(prev?.agents ? { agents: prev.agents } : {}) };
    let parsed: { entries: ImportedTranscriptEntry[]; unreadable: { at: string; n: number; line: UnreadableLine }[]; lastTurnAt: string | null; model: string | null };
    let next: FollowCursor;
    let costUsd: number | null = null;
    let contextTokens: number | null | undefined = undefined;
    let compacted = false;
    let { pulls } = chat;
    if (provider === 'claude') {
      const from = { ...state, calls: prev?.claudeCalls ?? [] };
      const p = read.starts ? await parseClaudePast(read.lines, from, mode) : parseClaudeLines(read.lines, from, mode);
      if (read.starts && late()) return false;
      const { calls, ...now } = p.state;
      parsed = p;
      next = { ...place, ...now, claudeCalls: calls };
      ({ costUsd, compacted } = p);
      pulls = withPulls(chat.pulls, p.pulls, sessionId);
      if (p.contextTokens !== null || p.compacted) contextTokens = p.contextTokens;
    } else if (provider === 'codex') {
      const p = parseCodexLines(read.lines, { ...state, calls: prev?.codexCalls ?? [] }, mode, chat.cwd);
      const { calls, ...now } = p.state;
      parsed = p;
      next = { ...place, ...now, codexCalls: calls };
      ({ compacted } = p);
      if (p.contextTokens !== null || p.compacted) contextTokens = p.contextTokens;
    } else {
      const p = parseGeminiLines(read.lines, sessionId, { ...state, calls: prev?.geminiCalls ?? [], tasks: prev?.tasks ?? [], failed: prev?.failed }, mode, undefined, new Date(read.mtimeMs).toISOString());
      const { calls, ...now } = p.state;
      parsed = p;
      next = { ...place, ...now, geminiCalls: calls };
    }

    // Leaves out what the app wrote itself.
    let fresh = parsed.entries;
    let { unreadable } = parsed;
    if (prev?.floor) {
      const { floor, gate } = prev;
      const ownTo = gate ? loadFollowCursor(this.deps.store, chat.id)?.ownTo : undefined; // the CLI can have ended during this read
      const prompt = gate && mode === 'append' ? fresh.findIndex((e) => e.item.type === 'user_text' && !e.item.within) : -1;
      if (gate || prev.own || mode === 'replace') {
        fresh = fresh.filter((e, i) => e.at > floor || (prompt >= 0 && i >= prompt));
        if (mode === 'replace') unreadable = unreadable.filter((u) => u.at > floor);
        else {
          // They have no time of their own, but a place in the file. Until the app's own CLI has ended, that says nothing yet.
          if (unreadable.length && !fresh.length && this.ownAlive.has(chat.id) && this.deps.ownCli(chat.id) !== 'idle') return false;
          let to = read.offset;
          const starts = read.starts ?? read.lines.map((l) => Buffer.byteLength(l) + 1).reverse().map((bytes) => (to -= bytes)).reverse();
          unreadable = unreadable.filter((u) => starts[u.n]! >= (ownTo ?? 0));
        }
      }
      next.floor = floor;
      if (gate && !fresh.length) Object.assign(next, { gate, ...(ownTo === undefined ? {} : { ownTo }) });
    }
    if (!followed) {
      const own = opts.starting ? 'none' : this.deps.ownCli(chat.id);
      if (own === 'busy') return false; // a turn of the app began meanwhile
      if (own === 'idle' && fresh.length) {
        // The app's own CLI has the session open too. A prompt that is not the app's came from outside: that CLI does not
        // know it and would go on from before it.
        if (!fresh.some((e) => e.item.type === 'user_text' && !e.item.within)) fresh = [];
        else if (chat.runs === 'screen' && Date.now() - read.mtimeMs < TYPED_MS) return false;
        else this.deps.endOwnCli(chat);
      }
      if (own === 'idle' && !fresh.length) unreadable = []; // the app's own CLI wrote them, and has said so
    }
    // The same of a turn that failed.
    if (next.failed && !prev?.failed && !fresh.length && (!followed || (prev?.floor && next.failed.at <= prev.floor))) delete next.failed;

    const leftOut = read.truncated && fresh.length > 0 && (mode === 'append' || (!!prev?.floor && fresh.length === parsed.entries.length));
    // Transcript, cost and cursor in one transaction, so a crash never doubles a line.
    this.deps.store.atomic(() => {
      if (leftOut) {
        this.deps.appendTranscriptAt(chat.id, fresh[0]!.at, { type: 'note', text: 'Earlier messages from this outside chat were left out.' });
      }
      for (const e of fresh) this.deps.appendTranscriptAt(chat.id, e.at, e.item);
      if (costUsd !== null) this.deps.store.putSessionCost(sessionId, Math.max(this.deps.store.sessionCost(sessionId) ?? 0, costUsd));
      this.deps.unreadable(chat, unreadable.map((u) => u.line));
      if (compacted) this.deps.markCompacted(chat.id);
      saveFollowCursor(this.deps.store, chat.id, next);
    });
    entry.cursor = next;
    entry.lastStatSize = read.size;
    entry.caughtUp = true;
    const now = this.deps.now();
    entry.lastSign = caughtUp ? now : Math.min(now, Math.max(Date.parse(next.lastAt) || 0, read.mtimeMs) || now);

    const lastTurnAt = fresh.length ? parsed.lastTurnAt : null;
    if ((contextTokens !== undefined && chat.contextTokens !== contextTokens) || (lastTurnAt && chat.lastTurnAt !== lastTurnAt) || chat.pulls !== pulls) {
      if (contextTokens !== undefined) chat.contextTokens = contextTokens;
      if (lastTurnAt) chat.lastTurnAt = lastTurnAt;
      if (pulls) chat.pulls = pulls;
      this.deps.saveChat(chat);
    }
    if (fresh.length) this.deps.wrote(chat, fresh, parsed.model, leftOut);
    if (read.truncated && !prev?.own) this.deps.skipped(chat, prev?.file ? prev.lastAt : null);
    // Behind the lines above: what began and ended among them is over.
    if (provider === 'claude') for (const task of commandsOver(read.lines)) this.deps.commandOver(chat, task);
    if (provider === 'gemini') for (const { id } of prev?.tasks ?? []) if (!next.tasks?.some((t) => t.id === id)) this.deps.commandOver(chat, id);
    if (followed) entry.claude?.heard(read.lines, parsed.entries);
    if (followed && provider === 'gemini') {
      if (fresh.length) this.agyStarts(chat, entry, fresh);
      if (entry.agy) this.agyCanceled(chat, entry.agy, read.lines);
    }
    return true;
  }

  // The CLI moves the file of a session that goes on in another folder. The next read goes on where the last one ended.
  private seek(chat: Chat, entry: WatchEntry, gone: string): void {
    if (Date.now() < entry.seekAt) return;
    entry.seekAt = Date.now() + MOVED_MS;
    const file = this.resolveFile(chat);
    if (!file || file === gone) return;
    entry.file = file;
    if (entry.cursor) {
      entry.cursor = { ...entry.cursor, file };
      saveFollowCursor(this.deps.store, chat.id, entry.cursor);
    }
    this.deps.moved(chat);
  }

  // agy writes what each subagent does into the log of a session of its own, which the result of the call that
  // started it names.
  private agyStarts(chat: Chat, entry: WatchEntry, fresh: readonly ImportedTranscriptEntry[]): void {
    const { agy } = entry;
    if (!agy) return void entry.agyLater.push(...fresh);
    for (const { item } of fresh) {
      if (item.type === 'user_text' && agy.tree.shown) {
        agy.tree.nextMessage();
        this.deps.tellAgents(chat, agy.tree);
      }
      this.agyItem(chat, agy, item);
    }
  }

  private agyItem(chat: Chat, agy: AgyAgents, item: TranscriptItem): void {
    if (item.type === 'tool_call' && item.name === 'invoke_subagent') agy.calls.set(item.callId, { callId: item.callId, name: item.name, args: (item.input ?? {}) as Call['args'] });
    if (agy.tree.follow(item) && !agy.past) this.deps.tellAgents(chat, agy.tree);
    const call = item.type === 'tool_result' ? agy.calls.get(item.callId) : undefined;
    if (!call || item.type !== 'tool_result') return;
    agy.calls.delete(item.callId);
    agy.agents.started(chat.sessionId!, call, item.text, item.ok);
  }

  // The user canceled an agent: only a message to the session says so.
  private agyCanceled(chat: Chat, agy: AgyAgents, lines: readonly string[]): void {
    for (const l of lines) if (l.includes('has been explicitly canceled')) agy.agents.told(chat.sessionId!, l.replaceAll('\\"', '"'));
  }

  // Those that the session started before the app followed it, and that still work, with what they do now. What has ended
  // is history, but the transcript gets the end of an agent that it has as working, and what that one did till then.
  private async takeUpAgy(chat: Chat, entry: WatchEntry): Promise<void> {
    const file = entry.cursor?.file;
    if (!file) return;
    const adapter = this.deps.getAdapter('gemini');
    const since = adapter?.openSince ? adapter.openSince(chat.sessionId!) : 0;
    if (since === null && Date.now() - entry.followedAt < UNSURE_MS) return;
    let at = new Date(this.deps.now()).toISOString();
    const tree = new AgentTree(() => (agy.past ? (agents.when ?? at) : new Date(this.deps.now()).toISOString()));
    const brain = path.resolve(file, '../../../..'); // <brain>/<session>/.system_generated/logs/transcript_full.jsonl
    const follows = () => this.watched.get(chat.id) === entry && !this.deps.closing();
    const agents = new GeminiAgents(brain, 'orchestrator', (item) => {
      const now = this.deps.getChat(chat.id);
      if (!now || !follows()) return;
      const changed = tree.follow(item);
      if (agy.past) return void agy.past.push({ at: agents.when ?? at, item });
      this.deps.appendTranscriptAt(now.id, new Date(this.deps.now()).toISOString(), item);
      if (changed) this.deps.tellAgents(now, tree);
    }, (line) => follows() && !agy.past && this.deps.unreadable(chat, [line]), (when) => this.agentsWrote(entry, when), (by) => follows() && this.deps.used(chat, by));
    agents.since = since ?? Date.now() - SILENT_MS;
    const agy: AgyAgents = { agents, tree, calls: new Map(), past: [] };
    entry.agy = agy;

    const lines = await linesBefore(file, entry.agyFrom);
    if (!follows()) return;
    const blank = { lastAt: at, inTurn: false, step: null, calls: [], tasks: [], seenKeys: [] };
    for (const e of parseGeminiLines(lines, chat.sessionId!, blank, 'replace').entries) {
      if (isOrder(e)) tree.nextMessage();
      if (e.item.type !== 'tool_call' && e.item.type !== 'tool_result') continue;
      ({ at } = e);
      this.agyItem(chat, agy, e.item);
      if (e.item.type === 'tool_result') await new Promise(setImmediate); // an agent's log is read as a whole
      if (!follows()) return;
    }
    this.agyCanceled(chat, agy, lines);
    at = new Date(this.deps.now()).toISOString();
    agents.past();
    const { past } = agy;
    agy.past = null;
    // One that was done before the app ever saw it is history. What the app knew stays while the others work, and what was stopped.
    const told = this.deps.store.agentLines(chat.id);
    tree.nextMessage(undefined, (a) => a.state !== 'done' || told.states.has(a.callId));
    if (past!.length) this.agyPast(chat, past!, told);
    this.deps.endedAgents(tree, chat.id);
    if (tree.shown) this.deps.tellAgents(chat, tree);
    this.agyStarts(chat, entry, entry.agyLater.splice(0));
  }

  private agyPast(chat: Chat, past: readonly ImportedTranscriptEntry[], { steps, states }: ReturnType<Store['agentLines']>): void {
    const ends = new Map(past.flatMap((e) => (e.item.type === 'subagent' ? [[e.item.callId, e] as const] : [])));
    const by = new Map(past.flatMap(({ item }) => (item.type === 'tool_call' ? [[item.callId, item.subagentOf!] as const] : [])));
    this.deps.store.atomic(() => {
      for (const [callId, last] of ends) {
        const told = states.get(callId);
        const works = last.item.type === 'subagent' && last.item.status === 'started';
        const known = told === 'started';
        if (!known && !works) continue;
        const missing = past.filter(({ item }) => (item.type === 'tool_call' || item.type === 'tool_result') && by.get(item.callId) === callId && !steps.has(`${item.type} ${item.callId}`));
        for (const e of [...(known ? [] : [last]), ...(told ? missing : missing.slice(-FIRST_STEPS)), ...(works ? [] : [last])]) this.deps.appendTranscriptAt(chat.id, e.at, e.item);
      }
    });
  }

  treeOf(chatId: Id): AgentTree | undefined {
    const entry = this.watched.get(chatId);
    return (entry?.agy ?? entry?.claude)?.tree;
  }

  // Claude keeps files of its own about each subagent, beside the session file; in Codex each has a session file.
  private async readAgents(chat: Chat, entry: WatchEntry): Promise<void> {
    const { cursor } = entry;
    if (!cursor?.file) return;
    const codex = this.deps.getAccount(chat.accountId)?.provider === 'codex';
    const adapter = this.deps.getAdapter(codex ? 'codex' : 'claude');
    const since = adapter?.openSince ? adapter.openSince(chat.sessionId!) : 0;
    if (since === null && Date.now() - entry.followedAt < UNSURE_MS) return;
    const first = entry.claude?.file !== cursor.file;
    if (first) entry.claude = codex ? new CodexOutsideAgents(cursor.file) : new ClaudeOutsideAgents(cursor.file, () => this.toldAgents(chat.id));
    const claude = entry.claude!;
    const { entries, unreadable, offsets, changed } = await claude.look(since ?? 0, cursor.agents, cursor.floor ?? null);
    if (this.deps.closing() || this.watched.get(chat.id) !== entry) return;
    const known = cursor.agents;
    if (entries.length || unreadable.length || !known || Object.keys(offsets).some((name) => offsets[name] !== known[name])) {
      this.deps.store.atomic(() => {
        for (const e of entries) this.deps.appendTranscriptAt(chat.id, e.at, e.item);
        this.deps.unreadable(chat, unreadable);
        saveAgentOffsets(this.deps.store, chat.id, offsets);
      });
      entry.cursor = { ...cursor, agents: offsets };
    }
    this.deps.agentsDid(chat, entries);
    this.agentsWrote(entry, claude.wroteMs);
    if (first) this.deps.endedAgents(claude.tree, chat.id, claude.lastOrder);
    if (changed) this.deps.tellAgents(chat, claude.tree);
  }

  private agentsWrote(entry: WatchEntry, at: number): void {
    entry.agentsSign = Math.max(entry.agentsSign, Math.min(this.deps.now(), at || 0));
  }

  private toldAgents(chatId: Id): ToldAgents {
    const { calls, states } = this.deps.store.agentsTold(chatId);
    const ends: ToldAgents['ends'] = new Map();
    for (const { callId, status, at, stopped, text } of states) {
      if (status === 'started') ends.delete(callId);
      else if (status !== 'progress') ends.set(callId, { at: Date.parse(at), status: stopped ? 'stopped' : (status as 'done' | 'failed'), text });
    }
    return {
      calls,
      agents: new Map(states.flatMap((s) => (s.status === 'progress' ? [] : [[s.callId, s.status] as const]))),
      runs: new Map(states.flatMap((s) => (s.agentId?.startsWith('wf_') ? [[s.agentId, s.callId] as const] : []))),
      ends,
    };
  }

  /* ---------- the card ---------- */

  private applyCardState(chat: Chat, entry: WatchEntry, cursor: FollowCursor): void {
    if (!chat.openElsewhere) return;
    const now = this.deps.now();
    const { status } = entry;
    // The two are not written at the same moment: the newer one counts, and what the CLI says once the file rests.
    const older = status ? Date.parse(cursor.lastAt) - status.at : 0;
    const rests = now - entry.lastSign >= AGREE_MS;
    const says = status && (older <= 0 || (rests && (status.state === 'busy' || !cursor.inTurn || older < 1_000))) ? status.state : null;
    const since = status && new Date(status.at).toISOString();
    // Of an agent that was killed, failed or ended without a word, the chat gets no message: what became of it stands with the agents.
    const tasks = (cursor.tasks ?? []).filter((t) => !entry.agy?.agents.over(t.id));
    const behind = tasks.at(-1);
    const asks = (cursor.inTurn && [...(cursor.claudeCalls ?? []), ...(cursor.geminiCalls ?? []), ...(cursor.codexCalls ?? [])].find((c) => ASKS.includes(c.name))) || entry.asks;
    entry.waits = false;
    let step: Chat['step'] = null;
    if (says === 'waiting' || (asks && says !== 'idle')) {
      entry.waits = true;
      step = { text: WAITS_FOR_USER, since: says === 'waiting' ? since! : asks ? asks.since : cursor.lastAt };
    } else if (says === 'shell') {
      entry.waits = true;
      step = { text: RUNS_BEHIND, since: since! };
    } else if (says !== 'idle' && (cursor.inTurn || says === 'busy')) {
      step = (cursor.inTurn && cursor.step) || { text: 'Thinking', since: cursor.inTurn ? cursor.lastAt : since! };
    } else if (says !== 'idle' && behind) {
      // A command (<session>/task-<n>) says nothing until its end; an agent writes, unless it waits for a command itself.
      entry.waits = tasks.some((t) => t.id.includes('/') || entry.agy?.agents.waits(t.id));
      step = { text: behind.text, since: behind.since };
    }
    if (step && step === cursor.step && cursor.codexCalls?.some((c) => !c.behind) && now - Date.parse(step.since) >= UNSURE_STEP_MS) step = { ...step, text: `${step.text}, or waiting for your yes in its terminal` };
    // Its own turn is over, and it works as long as its agents do. The CLI calls that busy.
    const agents = entry.claude?.tree.working ?? 0;
    entry.agentsSince = agents && says !== 'waiting' && (!cursor.inTurn || !step) ? (entry.agentsSince ?? cursor.lastAt) : null;
    if (entry.agentsSince) {
      entry.waits = false;
      step = { text: agentsAtWork(agents), since: entry.agentsSince };
    }
    const state: Chat['state'] = step ? 'working' : 'idle';
    // What its agents wrote is not known before the first look at them.
    const looked = !cursor.file || !!entry.claude || !!entry.agy;
    const sign = Math.max(entry.lastSign, entry.agentsSign);
    const quiet: IsoTime | null = step && !entry.waits && looked && now - sign >= this.quietMs ? new Date(sign).toISOString() : null;

    const moved = chat.state !== state;
    const changed = chat.step?.text !== step?.text || chat.step?.since !== step?.since || chat.quietSince !== quiet;
    chat.state = state;
    chat.step = step;
    chat.quietSince = quiet;
    if (moved) this.deps.saveChat(chat);
    else if (changed) this.deps.emitChat(chat);
  }
}
