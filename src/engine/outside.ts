// Follows imported chats that are still running outside Orchestrator (Claude and Gemini).
// Read only on every outside file: tails new complete JSONL lines from a persisted byte offset,
// handles half-written lines, file shrinks/replacements and in-session compaction without duplicates,
// updates card working/idle/step/quiet state, and unlocks chats automatically when they close outside.

import fs, { type FSWatcher } from 'node:fs';
import { appError } from '../shared/clean.js';
import type { Account, Chat, Id, IsoTime, Provider, TranscriptItem } from '../shared/protocol.js';
import { parseClaudeLines, TRANSCRIPT_MAX_BYTES } from './adapters/claude-history.js';
import { parseGeminiLines } from './adapters/gemini-log.js';
import { QUIET_MS, type Adapter, type FollowCursor, type ImportedTranscriptEntry } from './adapters/types.js';
import type { Store } from './store.js';

const FOLLOW_KEY_PREFIX = 'follow:';
const DEFAULT_FOLLOW_POLL_MS = 1_500;
const DEFAULT_RECHECK_MS = 10_000;
const DEFAULT_DEBOUNCE_MS = 150;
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
    };

export function loadFollowCursor(store: Store, chatId: Id): FollowCursor | null {
  const raw = store.setting(`${FOLLOW_KEY_PREFIX}${chatId}`);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<FollowCursor>;
    if (!parsed || typeof parsed.file !== 'string' || typeof parsed.offset !== 'number') return null;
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
      ...(typeof parsed.lastActivityMs === 'number' ? { lastActivityMs: parsed.lastActivityMs } : {}),
    };
  } catch {
    return null;
  }
}

export function saveFollowCursor(store: Store, chatId: Id, cursor: FollowCursor): void {
  store.putSetting(`${FOLLOW_KEY_PREFIX}${chatId}`, JSON.stringify(cursor));
}

export function dropFollowCursor(store: Store, chatId: Id): void {
  store.deleteSetting(`${FOLLOW_KEY_PREFIX}${chatId}`);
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
// or re-reads the tail when the file shrank, was replaced (different dev/ino), or has no cursor yet.
export async function readNewLines(file: string, cursor: FollowCursor | null): Promise<ReadLinesResult> {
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
  getChat(id: Id): Chat | undefined;
  allChats(): Chat[];
  isDoneTask(taskId: Id | null): boolean;
  getAccount(id: Id): Account | undefined;
  getAdapter(provider: Provider): Adapter | undefined;
  saveChat(chat: Chat): void;
  emitChat(chat: Chat): void;
  appendTranscriptAt(chatId: Id, at: IsoTime, item: TranscriptItem): void;
  markCompacted(chatId: Id): void;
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
  debounceTimer: NodeJS.Timeout | null;
  lastStatSize: number;
  lastSign: number;
  caughtUp: boolean;
  inFlight: Promise<void> | null;
  rerun: boolean;
  rerunForce: boolean;
  unlocking: Promise<void> | null;
}

export class OutsideFollower {
  private readonly followPollMs: number;
  private readonly recheckMs: number;
  private readonly quietMs: number;
  private readonly debounceMs: number;
  private readonly watched = new Map<Id, WatchEntry>();
  private followTimer: NodeJS.Timeout | null = null;
  private recheckTimer: NodeJS.Timeout | null = null;
  private checkingElsewhere = false;
  private lastTickAt: number;

  constructor(
    private readonly deps: OutsideDeps,
    opts: OutsideOptions = {},
  ) {
    this.followPollMs = opts.followPollMs ?? DEFAULT_FOLLOW_POLL_MS;
    this.recheckMs = opts.openElsewhereCheckMs ?? DEFAULT_RECHECK_MS;
    this.quietMs = opts.quietMs ?? QUIET_MS;
    this.debounceMs = opts.debounceMs ?? DEFAULT_DEBOUNCE_MS;
    this.lastTickAt = deps.now();
  }

  get watchedCount(): number {
    return this.watched.size;
  }

  // Starts watching every active openElsewhere chat loaded at startup, catching up from saved cursors.
  start(): void {
    if (this.deps.closing()) return;
    for (const chat of this.deps.allChats()) {
      if (this.shouldWatch(chat)) this.watch(chat, { catchUp: true });
    }
  }

  watch(chat: Chat, opts: { cursor?: FollowCursor | null; catchUp?: boolean } = {}): void {
    if (!this.shouldWatch(chat)) return;
    this.stopWatching(chat.id);
    const storedCursor = opts.cursor !== undefined ? opts.cursor : loadFollowCursor(this.deps.store, chat.id);
    if (opts.cursor) saveFollowCursor(this.deps.store, chat.id, opts.cursor);
    const file = storedCursor?.file ?? this.resolveFile(chat);
    const now = this.deps.now();
    const initialSign = storedCursor
      ? Math.min(now, Math.max(Date.parse(storedCursor.lastAt) || 0, storedCursor.lastActivityMs ?? 0) || now)
      : now;
    const entry: WatchEntry = {
      chatId: chat.id,
      file,
      cursor: storedCursor,
      watcher: null,
      watcherIno: storedCursor?.ino ?? null,
      debounceTimer: null,
      lastStatSize: storedCursor?.offset ?? -1,
      lastSign: initialSign,
      caughtUp: !opts.catchUp,
      inFlight: null,
      rerun: false,
      rerunForce: false,
      unlocking: null,
    };
    this.watched.set(chat.id, entry);
    this.ensureTimers();
    if (file) this.attachWatcher(entry, file);
    if (storedCursor && !opts.catchUp) this.applyCardState(chat, entry, storedCursor);
    if (opts.catchUp) void this.pollOne(chat.id);
  }

  stopWatching(chatId: Id): void {
    const entry = this.watched.get(chatId);
    if (!entry) return;
    this.detachWatcher(entry);
    if (entry.debounceTimer) clearTimeout(entry.debounceTimer);
    entry.debounceTimer = null;
    this.watched.delete(chatId);
    if (this.watched.size === 0) this.clearTimers();
  }

  // Called once a chat runs inside the app so a later remove + re-import does not reuse a stale outside offset.
  onInAppTurn(chatId: Id): void {
    dropFollowCursor(this.deps.store, chatId);
  }

  // Checks one chat right before a write/settings mutation; drains and unlocks it if it closed outside.
  async stillOpenElsewhere(chat: Chat): Promise<boolean> {
    if (!chat.openElsewhere) return false;
    const account = this.deps.getAccount(chat.accountId);
    const adapter = account ? this.deps.getAdapter(account.provider) : undefined;
    if (!account || !adapter || !chat.sessionId) return true;
    try {
      if (adapter.openElsewhereIds) {
        const open = await adapter.openElsewhereIds(account, [chat.sessionId]);
        if (open.has(chat.sessionId)) return true;
      } else {
        const existing = await adapter.listExisting(account);
        if (existing.find((e) => e.sessionId === chat.sessionId)?.openElsewhere) return true;
      }
    } catch {
      return true;
    }
    await this.unlock(chat);
    return false;
  }

  // Batches open-elsewhere checks per account; does nothing when no chats are watched.
  async recheckAll(): Promise<void> {
    if (this.checkingElsewhere || this.deps.closing() || this.watched.size === 0) return;
    this.checkingElsewhere = true;
    try {
      const byAccount = new Map<Id, Chat[]>();
      for (const chatId of [...this.watched.keys()]) {
        const chat = this.deps.getChat(chatId);
        if (!chat || !this.shouldWatch(chat)) {
          this.stopWatching(chatId);
          continue;
        }
        const list = byAccount.get(chat.accountId) ?? [];
        list.push(chat);
        byAccount.set(chat.accountId, list);
      }

      for (const [accountId, chats] of byAccount) {
        if (this.deps.closing()) return;
        const account = this.deps.getAccount(accountId);
        const adapter = account ? this.deps.getAdapter(account.provider) : undefined;
        if (!account || !adapter) continue;
        let openIds: ReadonlySet<string>;
        try {
          if (adapter.openElsewhereIds) {
            openIds = await adapter.openElsewhereIds(
              account,
              chats.map((c) => c.sessionId!).filter(Boolean),
            );
          } else {
            const listed = await adapter.listExisting(account);
            openIds = new Set(listed.filter((e) => e.openElsewhere).map((e) => e.sessionId));
          }
        } catch (err) {
          this.deps.log(`checking chats open elsewhere for ${account.name} failed: ${appError(err)}`);
          continue;
        }
        for (const chat of chats) {
          if (this.deps.closing() || !chat.openElsewhere || !chat.sessionId) continue;
          if (!openIds.has(chat.sessionId)) await this.unlock(chat);
        }
      }
    } finally {
      this.checkingElsewhere = false;
    }
  }

  // Forces a poll of one watched chat (used internally on unlock and available for deterministic checks).
  pollOne(chatId: Id, opts: { force?: boolean } = {}): Promise<void> {
    const entry = this.watched.get(chatId);
    if (!entry || this.deps.closing()) return Promise.resolve();
    if (opts.force) entry.rerunForce = true;
    if (entry.inFlight) {
      entry.rerun = true;
      return entry.inFlight;
    }
    const run = (async () => {
      let force = !!opts.force;
      for (;;) {
        entry.rerun = false;
        entry.rerunForce = false;
        await this.runPoll(entry, force);
        if (!entry.rerun || this.deps.closing() || !this.watched.has(chatId)) break;
        force = entry.rerunForce;
      }
    })().finally(() => {
      entry.inFlight = null;
    });
    entry.inFlight = run;
    return run;
  }

  shutdown(): void {
    this.clearTimers();
    for (const entry of this.watched.values()) {
      this.detachWatcher(entry);
      if (entry.debounceTimer) clearTimeout(entry.debounceTimer);
      entry.debounceTimer = null;
    }
    this.watched.clear();
  }

  /* ---------- internals ---------- */

  private shouldWatch(chat: Chat): boolean {
    return !this.deps.closing() && chat.openElsewhere && !chat.removedAt && !!chat.sessionId && !this.deps.isDoneTask(chat.taskId);
  }

  private resolveFile(chat: Chat): string | null {
    if (!chat.sessionId) return null;
    const account = this.deps.getAccount(chat.accountId);
    const adapter = account ? this.deps.getAdapter(account.provider) : undefined;
    return adapter?.sessionFile?.(account!, chat.sessionId, chat.cwd) ?? null;
  }

  private ensureTimers(): void {
    if (!this.followTimer) {
      this.lastTickAt = this.deps.now();
      this.followTimer = setInterval(() => this.onPollTick(), this.followPollMs);
      this.followTimer.unref();
    }
    if (!this.recheckTimer) {
      this.recheckTimer = setInterval(() => void this.recheckAll(), this.recheckMs);
      this.recheckTimer.unref();
    }
  }

  private clearTimers(): void {
    if (this.followTimer) {
      clearInterval(this.followTimer);
      this.followTimer = null;
    }
    if (this.recheckTimer) {
      clearInterval(this.recheckTimer);
      this.recheckTimer = null;
    }
  }

  private onPollTick(): void {
    if (this.deps.closing()) return;
    const now = this.deps.now();
    const slept = now - this.lastTickAt - this.followPollMs;
    this.lastTickAt = now;
    for (const entry of [...this.watched.values()]) {
      if (slept > SLEEP_GAP_MS) entry.lastSign += slept;
      const chat = this.deps.getChat(entry.chatId);
      if (!chat || !this.shouldWatch(chat)) {
        this.stopWatching(entry.chatId);
        continue;
      }
      this.checkQuietOne(chat, entry, now);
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

  private async runPoll(entry: WatchEntry, force: boolean): Promise<void> {
    const chat = this.deps.getChat(entry.chatId);
    if (!chat || this.deps.closing() || (!force && !this.shouldWatch(chat))) return;
    const account = this.deps.getAccount(chat.accountId);
    if (!account || !chat.sessionId) return;

    if (!entry.file) {
      entry.file = this.resolveFile(chat);
      if (!entry.file) return;
    }
    const file = entry.file;
    const st = await fs.promises.stat(file).catch(() => null);
    if (!st || !st.isFile()) {
      this.detachWatcher(entry);
      return;
    }
    if (entry.watcherIno !== null && entry.watcherIno !== st.ino) {
      this.detachWatcher(entry);
    }
    entry.watcherIno = st.ino;
    if (!entry.watcher) this.attachWatcher(entry, file);

    // Fast path when quiet: one stat, zero bytes read, zero SQLite writes.
    if (!force && entry.cursor && st.dev === entry.cursor.dev && st.ino === entry.cursor.ino && st.size === entry.lastStatSize) {
      if (!entry.caughtUp) {
        entry.caughtUp = true;
        this.applyCardState(chat, entry, entry.cursor);
      } else {
        this.checkQuietOne(chat, entry, this.deps.now());
      }
      return;
    }

    const read = await readNewLines(file, entry.cursor);
    if (this.deps.closing() || (!force && !this.watched.has(entry.chatId))) return;

    if (read.status === 'missing') {
      this.detachWatcher(entry);
      return;
    }
    if (read.status === 'unchanged') {
      entry.lastStatSize = read.size;
      if (!entry.caughtUp && entry.cursor) {
        entry.caughtUp = true;
        this.applyCardState(chat, entry, entry.cursor);
      }
      return;
    }
    if (read.status === 'partial') {
      const grew = read.size !== entry.lastStatSize;
      entry.lastStatSize = read.size;
      if (grew) {
        entry.lastSign = entry.caughtUp ? this.deps.now() : Math.min(this.deps.now(), read.mtimeMs);
        if (chat.quietSince) {
          chat.quietSince = null;
          this.deps.emitChat(chat);
        }
      }
      entry.caughtUp = true;
      return;
    }

    const mode = read.status === 'appended' ? 'append' : 'replace';
    const prev = entry.cursor;
    const baseLastAt = prev?.lastAt ?? new Date(read.mtimeMs).toISOString();
    let newEntries: ImportedTranscriptEntry[];
    let nextCursor: FollowCursor;
    let costUsd: number | null = null;
    let contextTokens: number | null | undefined = undefined;
    let compacted = false;
    let lastTurnAt: string | null = null;

    if (account.provider === 'claude') {
      const parsed = parseClaudeLines(
        read.lines,
        {
          lastAt: baseLastAt,
          inTurn: prev?.inTurn ?? false,
          step: prev?.step ?? null,
          calls: prev?.claudeCalls ?? [],
          seenKeys: prev?.seenKeys ?? [],
        },
        mode,
      );
      newEntries = parsed.entries;
      costUsd = parsed.costUsd;
      compacted = parsed.compacted;
      if (parsed.contextTokens !== null) contextTokens = parsed.contextTokens;
      else if (parsed.compacted) contextTokens = null;
      lastTurnAt = parsed.lastTurnAt;
      nextCursor = {
        file,
        dev: read.dev,
        ino: read.ino,
        offset: read.offset,
        seenKeys: parsed.state.seenKeys,
        lastAt: parsed.state.lastAt,
        inTurn: parsed.state.inTurn,
        step: parsed.state.step,
        claudeCalls: parsed.state.calls,
        lastActivityMs: read.mtimeMs,
      };
    } else {
      const parsed = parseGeminiLines(
        read.lines,
        chat.sessionId,
        {
          lastAt: baseLastAt,
          inTurn: prev?.inTurn ?? false,
          step: prev?.step ?? null,
          calls: prev?.geminiCalls ?? [],
          seenKeys: prev?.seenKeys ?? [],
        },
        mode,
      );
      newEntries = parsed.entries;
      lastTurnAt = parsed.lastTurnAt;
      nextCursor = {
        file,
        dev: read.dev,
        ino: read.ino,
        offset: read.offset,
        seenKeys: parsed.state.seenKeys,
        lastAt: parsed.state.lastAt,
        inTurn: parsed.state.inTurn,
        step: parsed.state.step,
        geminiCalls: parsed.state.calls,
        lastActivityMs: read.mtimeMs,
      };
    }

    // Commit transcript additions, cost watermark, and cursor in one transaction so crashes never duplicate lines.
    this.deps.store.atomic(() => {
      if (read.truncated && read.status === 'appended') {
        this.deps.appendTranscriptAt(chat.id, newEntries[0]?.at ?? nextCursor.lastAt, {
          type: 'note',
          text: 'Earlier messages from this outside chat were left out.',
        });
      }
      for (const e of newEntries) this.deps.appendTranscriptAt(chat.id, e.at, e.item);
      if (costUsd !== null && chat.sessionId) {
        this.deps.store.putSessionCost(chat.sessionId, Math.max(this.deps.store.sessionCost(chat.sessionId) ?? 0, costUsd));
      }
      if (compacted) this.deps.markCompacted(chat.id);
      saveFollowCursor(this.deps.store, chat.id, nextCursor);
    });

    entry.cursor = nextCursor;
    entry.lastStatSize = read.size;
    const now = this.deps.now();
    if (!entry.caughtUp) {
      entry.caughtUp = true;
      entry.lastSign = Math.min(now, Math.max(Date.parse(nextCursor.lastAt) || 0, read.mtimeMs) || now);
    } else if (newEntries.length > 0 || read.lines.length > 0) {
      entry.lastSign = now;
    }

    this.applyCardState(chat, entry, nextCursor, { contextTokens, lastTurnAt });
  }

  private applyCardState(
    chat: Chat,
    entry: WatchEntry,
    cursor: FollowCursor,
    extra: { contextTokens?: number | null; lastTurnAt?: string | null } = {},
  ): void {
    if (!chat.openElsewhere) return;
    const now = this.deps.now();
    const nextState: Chat['state'] = cursor.inTurn ? 'working' : 'idle';
    const nextStep: Chat['step'] = cursor.inTurn ? (cursor.step ?? { text: 'Thinking', since: cursor.lastAt }) : null;
    const nextQuiet: IsoTime | null =
      cursor.inTurn && now - entry.lastSign >= this.quietMs ? new Date(entry.lastSign).toISOString() : null;

    let persist = false;
    let emit = false;
    if (chat.state !== nextState) {
      chat.state = nextState;
      persist = true;
    }
    if (extra.contextTokens !== undefined && chat.contextTokens !== extra.contextTokens) {
      chat.contextTokens = extra.contextTokens;
      persist = true;
    }
    if (extra.lastTurnAt && chat.lastTurnAt !== extra.lastTurnAt) {
      chat.lastTurnAt = extra.lastTurnAt;
      persist = true;
    }
    if (chat.step?.text !== nextStep?.text || chat.step?.since !== nextStep?.since) {
      chat.step = nextStep;
      emit = true;
    }
    if (chat.quietSince !== nextQuiet) {
      chat.quietSince = nextQuiet;
      emit = true;
    }
    if (persist) this.deps.saveChat(chat);
    else if (emit) this.deps.emitChat(chat);
  }

  private checkQuietOne(chat: Chat, entry: WatchEntry, now: number): void {
    if (!chat.openElsewhere || chat.state !== 'working') return;
    if (now - entry.lastSign < this.quietMs) return;
    if (chat.quietSince) return;
    chat.quietSince = new Date(entry.lastSign).toISOString();
    this.deps.emitChat(chat);
  }

  // Drains any last outside lines before opening the chat for in-app use.
  private unlock(chat: Chat): Promise<void> {
    const entry = this.watched.get(chat.id);
    if (entry?.unlocking) return entry.unlocking;
    const run = (async () => {
      if (entry) await this.pollOne(chat.id, { force: true }).catch(() => {});
      this.stopWatching(chat.id);
      const current = this.deps.getChat(chat.id);
      if (!current || !current.openElsewhere || this.deps.closing()) return;
      current.openElsewhere = false;
      current.state = 'idle';
      current.step = null;
      current.quietSince = null;
      this.deps.saveChat(current);
    })();
    if (entry) entry.unlocking = run;
    return run;
  }
}
