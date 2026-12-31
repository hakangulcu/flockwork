// Lists the Claude chats already on this Mac for one account, from the CLI's own files. Read only.
//
// <config>/projects/<folder>/<sessionId>.jsonl holds one chat. Files reach hundreds of MB, so only
// the head (folder, first user message) and the tail (latest title lines, latest model) are read.
// Title lines are appended again and again, so the newest one is always near the end.
// <config>/sessions/<pid>.json lists the chats that run right now (terminal and print mode alike);
// its procStart (the process start time, as `ps -o lstart` prints it in UTC) tells a reused pid apart.
// Headless runs of other tools (entrypoint sdk-cli) in temp folders are left out: on this Mac they
// were most of one account's entries and buried the real chats.

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { setImmediate as breath } from 'node:timers/promises';
import { describeTool } from '../../shared/describe.js';
import { behindNotes, withoutImages, withoutShell } from '../../shared/own-words.js';
import type { Account, ChatPull, ExistingChat, TranscriptItem } from '../../shared/protocol.js';
import { parseClaudePast, readPast, withPastAgents } from './claude-past.js';
import { EDIT_TOOLS, claudeConfigRoot, encodeClaudeFolder, findTranscript, num, toolResult, usedBy } from './claude-common.js';
import { INTERRUPTED_THERE } from '../../shared/cuts.js';
import { onlyBegins, plainName, wordsOf } from '../letters.js';
import { appendSeenKeys, capOutput, capText, expandHome, isPidAlive, lineHash, realPath, runsPrint, sanitizeValue, type Process } from './common.js';
import type { DescribedSession, FollowCursor, ImportedTranscript, ImportedTranscriptEntry, OpenSession, OutsideStatus, PeerLine } from './types.js';
import { CLAUDE_FILE_LINES, NOT_JSON, TurnLines, failedOn, type TurnState, type UnreadableLine } from './unreadable.js';

const HEAD_BYTES = 64 * 1024;
const TAIL_BYTES = 256 * 1024;
export const TRANSCRIPT_MAX_BYTES = 2 * 1024 * 1024;
const TRANSCRIPT_MAX_ITEMS = 10_000; // a day of leading many agents has about 5,000
const TOOL_TEXT_MAX = 4_000;
const TEXT_MAX = 16_000;
const TITLE_CHARS = 80;
const CUT_TITLE_CHARS = 40; // from here on a title that begins the first message is taken for a cut one
const FIRST_CHARS = 400;
const UNTITLED = 'Untitled chat';
const PARALLEL_FILES = 16;
const TEMP_FOLDER = /^\/(private\/)?(tmp|var\/folders)\//;
// What the CLI itself writes as the user.
export const CLI_TAG = /^<(?:command-|local-command-|bash-|ide_|task-notification|system-reminder|artifact-content-|agent-message|cross-session-message|teammate-message|user-memory-input|channel source=)/;
const LIKE_CLI_TAG = /^<[a-z]+(?:[-_][a-z]+)+[ >]/; // how one that is not known here looks
const PASTE_TAG = /<\/?pasted_content id="[^"\n]*">\n?/g; // around a paste of some lines
// A command that runs a prompt. One that only the CLI answers (/model opus) begins with its name instead, and is no order.
const COMMAND = /^<command-message>[^]*?<command-name>(\S+?)<\/command-name>(?:[^]*?<command-args>([^]*)<\/command-args>)?/;
const SEND_MESSAGE = 'SendMessage'; // Claude Code's own tool that writes to another Claude chat
// The tools of the Claude app: an older one that writes too, and the one that starts another session.
const SENDS = /^(?:SendMessage|mcp__.+__send_message)$/;
const STARTS = /^mcp__.+__start_session$/;
// What their results say. `session` names the other one by its id in the Claude app.
const SENT_IN_APP = /\bsession (local_[\w-]+)[^]*\(delivery: (\w+); message_id: ([\w-]+)\)/;
const STARTED_IN_APP = /\(session_id: (local_[\w-]+)/;
// What the CLI writes under a message for the model that gets it: no words of the sender.
const UNDER_MESSAGE = /\s*<artifact-content-authored-by-others\/>[^]*$/;

type Json = Record<string, any>;

// Fast per-account check of which Claude session ids are running in an outside process (reads only sessions/*.json + ps).
// look: one of the regular looks, which shares its read of the folder with the others of the same moment.
export function claudeRunningSessions(account: Account, home: string, ownPids: ReadonlySet<number>, only?: ReadonlySet<string>, look = false): Promise<Set<string>> {
  return runningSessions(recordDirs([account], home), ownPids, only, look);
}

const recordDirs = (accounts: readonly Account[], home: string): string[] => [path.join(home, '.claude', 'sessions'), ...accounts.map((a) => path.join(claudeConfigRoot(a, home), 'sessions'))];

const SEARCH_MS = 30_000; // a session whose file is not in its folder's place is looked for in all folders after this
const owners = new Map<string, { accountId: string; file: string }>(); // process and session -> the account whose folder holds its file
const searched = new Map<string, number>(); // sessions without a file: when all folders were looked through

// The sessions that Claude Code processes outside the app have open now. A record does not say whose the session is (the
// accounts may share the folder of records): the account whose projects folder holds the session file does. Null while that
// is not certain, see ownerOf.
export async function claudeOpenSessions(accounts: readonly Account[], home: string, ownPids: ReadonlySet<number>, processes: readonly Process[]): Promise<OpenSession[]> {
  const byPid = new Map(processes.map((p) => [p.pid, p]));
  const open: OpenSession[] = [];
  for (const r of await sessionRecords(recordDirs(accounts, home), true)) {
    const p = byPid.get(r.pid);
    // Alive: one of the app that ended since the list was read is not in ownPids any more.
    if (!p || ownPids.has(r.pid) || !isPidAlive(r.pid) || (typeof r.procStart === 'string' && squash(r.procStart) !== squash(p.startedAt))) continue;
    checked.set(checkedKey(r), Date.now()); // the look at the chats that the app follows needs no ps of its own
    keepRecord(r);
    const cwd = typeof r.cwd === 'string' ? r.cwd : home;
    const entry = typeof r.entrypoint === 'string' ? r.entrypoint : 'cli';
    open.push({
      pid: r.pid,
      sessionId: r.sessionId,
      accountId: ownerOf(accounts, home, r.sessionId, cwd, p, path.dirname(r.file)),
      cwd,
      name: typeof r.name === 'string' && r.name.trim() ? r.name.trim() : null,
      where: p.tty || entry === 'cli' ? 'terminal' : entry === 'claude-desktop' ? 'claude_app' : 'other_app',
      // A command of a chat inherits what the chat's record says of itself, so its command line and terminal count too.
      headless: (typeof r.kind === 'string' && r.kind !== 'interactive') || entry.startsWith('sdk') || runsPrint(p.command) || (entry === 'cli' && !p.tty),
    });
  }
  return open;
}

// The processes that have a record. Only these can have a session open.
export async function claudeOpenSigns(accounts: readonly Account[], home: string, ownPids: ReadonlySet<number>): Promise<string[]> {
  return (await sessionRecords(recordDirs(accounts, home), true)).filter((r) => !ownPids.has(r.pid) && isPidAlive(r.pid)).map(checkedKey);
}

// Several accounts can have a file of the session: a chat that moves takes a copy with the same id along, which is the newer
// file. The process writes to its own, so the last line says it, once it has written one.
function ownerOf(accounts: readonly Account[], home: string, sessionId: string, cwd: string, p: Process, records: string): string | null {
  const key = `${p.pid} ${p.startedAt} ${sessionId}`;
  const known = owners.get(key);
  if (known && accounts.some((a) => a.id === known.accountId) && fs.existsSync(known.file)) return known.accountId;
  const everywhere = !(Date.now() - (searched.get(sessionId) ?? 0) < SEARCH_MS);
  // Accounts may share the folder of files too. Then the folder of its record says whose it is, unless they share that as well.
  const recorded = accounts.filter((a) => realPath(path.join(claudeConfigRoot(a, home), 'sessions')) === realPath(records));
  const files = new Map<string, { accountId: string; file: string }>();
  for (const a of accounts) {
    const root = claudeConfigRoot(a, home);
    const file = everywhere ? findTranscript(root, sessionId, cwd)?.file : path.join(root, 'projects', encodeClaudeFolder(cwd), `${sessionId}.jsonl`);
    if (file && fs.existsSync(file) && (!files.has(realPath(file)) || (recorded.length === 1 && recorded[0] === a))) files.set(realPath(file), { accountId: a.id, file });
  }
  let [owner] = files.values();
  if (files.size > 1) {
    const [last, next] = [...files.values()].map((f) => ({ ...f, at: lastLineAt(f.file) })).sort((a, b) => b.at - a.at);
    owner = last!.at > next!.at && last!.at >= Date.parse(`${squash(p.startedAt)} UTC`) ? last : undefined;
  } else if (everywhere) searched.set(sessionId, Date.now());
  if (!owner) return null;
  searched.delete(sessionId);
  owners.set(key, { accountId: owner.accountId, file: owner.file });
  return owner.accountId;
}

// The time in the last line that has one; 0: none has.
function lastLineAt(file: string): number {
  const fd = fs.openSync(file, 'r');
  try {
    const { size } = fs.fstatSync(fd);
    const buf = Buffer.alloc(Math.min(size, TAIL_BYTES));
    fs.readSync(fd, buf, 0, buf.length, size - buf.length);
    const at = [...buf.toString('utf8').matchAll(/"timestamp":"([^"]{1,40})"/g)].at(-1)?.[1];
    return Date.parse(at ?? '') || 0;
  } finally {
    fs.closeSync(fd);
  }
}

export async function describeClaudeSession(account: Account, home: string, s: { sessionId: string; cwd: string; name: string | null; headless?: boolean }): Promise<DescribedSession | null> {
  const file = findTranscript(claudeConfigRoot(account, home), s.sessionId, s.cwd)?.file;
  const read = file && (await readChat(file, s.cwd, s.headless).catch(() => null));
  if (!read) return null;
  const { own, first, placed, ...chat } = read;
  const untitled = !own && !first;
  return { accountId: account.id, ...chat, title: untitled && s.name ? s.name : chat.title, openElsewhere: true, ...(untitled ? { untitled } : {}), ...(!own && first ? { byWords: true } : {}), ...(own ? { titled: true } : {}), ...(first ? { first } : {}), ...(placed ? {} : { unplaced: true }) };
}

const recordOf = new Map<string, { file: string; since: number }>(); // session -> the record of the process that has it open, and when that began

function keepRecord(r: Json): void {
  const began = Date.parse(`${r.procStart} UTC`);
  recordOf.set(r.sessionId, { file: r.file, since: Number.isFinite(began) ? began : (num(r.startedAt) ?? 0) });
}

// When the process that has this session open began (ms). Null: not looked at yet.
export const claudeOpenSince = (sessionId: string): number | null => recordOf.get(sessionId)?.since ?? null;

// The CLI keeps in its record what it does: busy, idle, or shell when its turn is over and a command of it runs on. It
// changes without a line in the session file. Older versions do not write it.
export async function claudeOutsideStatus(sessionId: string): Promise<OutsideStatus | null> {
  const file = recordOf.get(sessionId)?.file;
  if (!file) return null;
  try {
    const read = await readRecord(path.dirname(file), path.basename(file));
    if (read?.record.sessionId !== sessionId) return null;
    const { record: r, mtimeMs } = read;
    const said = r.statusUpdatedAt ?? r.updatedAt;
    const at = typeof said === 'number' ? said : Date.parse(String(said));
    const state = r.waitingFor || r.status === 'waiting' ? 'waiting' : r.status;
    return ['busy', 'idle', 'shell', 'waiting'].includes(state) ? { state, at: Number.isFinite(at) ? at : mtimeMs } : null;
  } catch {
    return null; // gone, or half written
  }
}

export async function listClaudeChats(account: Account, home: string, ownPids: ReadonlySet<number>): Promise<ExistingChat[]> {
  const root = account.configDir ? expandHome(account.configDir, home) : path.join(home, '.claude');
  const files = await claudeSessionFiles(path.join(root, 'projects'));
  const running = await runningSessions(recordDirs([account], home), ownPids);

  // Deduplicate by sessionId so a staged fork copy in another folder never appears alongside the original.
  const byId = new Map<string, { chat: ExistingChat; file: string }>();
  let next = 0;
  const worker = async () => {
    while (next < files.length) {
      const file = files[next++]!;
      const read = await readChat(file).catch(() => null);
      if (!read) continue;
      const { own: _own, first: _first, placed: _placed, ...chat } = read;
      const entry: ExistingChat = { accountId: account.id, ...chat, openElsewhere: running.has(chat.sessionId) };
      const prev = byId.get(chat.sessionId);
      if (!prev) {
        byId.set(chat.sessionId, { chat: entry, file });
        continue;
      }
      const isNative = (f: string, cwd: string) => {
        const folder = path.basename(path.dirname(f));
        if (folder === encodeClaudeFolder(cwd)) return true;
        try {
          return folder === encodeClaudeFolder(fs.realpathSync(cwd));
        } catch {
          return false;
        }
      };
      const curNative = isNative(file, chat.cwd);
      const prevNative = isNative(prev.file, prev.chat.cwd);
      if ((curNative && !prevNative) || (curNative === prevNative && entry.lastUsedAt > prev.chat.lastUsedAt)) {
        byId.set(chat.sessionId, { chat: entry, file });
      }
    }
  };
  await Promise.all(Array.from({ length: PARALLEL_FILES }, worker));
  return [...byId.values()].map((v) => v.chat).sort((a, b) => b.lastUsedAt.localeCompare(a.lastUsedAt));
}

export async function claudeSessionFiles(projectsDir: string): Promise<string[]> {
  const folders = await fs.promises.readdir(projectsDir, { withFileTypes: true }).catch(() => []);
  const lists = await Promise.all(
    folders
      .filter((f) => f.isDirectory())
      .map(async (f) => {
        const dir = path.join(projectsDir, f.name);
        const names = await fs.promises.readdir(dir).catch(() => [] as string[]);
        // Subagent transcripts (agent-*.jsonl) are not standalone chats.
        return names.filter((n) => n.endsWith('.jsonl') && !n.startsWith('agent-')).map((n) => path.join(dir, n));
      }),
  );
  return lists.flat();
}

const CHECKED_MS = 60_000;
const checked = new Map<string, number>(); // pid and start time that ps confirmed, and when: no ps at every look

const checkedKey = (r: Json) => `${r.pid} ${r.procStart}`;
const LOOK_SHARED_MS = 500;
const lastRead = new Map<string, { at: number; records: Promise<Json[]> }>(); // by folder
const nextRead = new Map<string, Promise<Json[]>>(); // by folder: one that has not begun yet

const REAL_MS = 60_000;
const realFolders = new Map<string, { ino: number; at: number; real: string }>();

// The folder that this one is or links to, for the regular looks: asked again after a minute, or when another folder or link
// stands there.
async function lookedFolder(dir: string): Promise<string | null> {
  let ino: number;
  try {
    ino = fs.lstatSync(dir).ino;
  } catch {
    return null;
  }
  const before = realFolders.get(dir);
  if (before?.ino === ino && Math.abs(Date.now() - before.at) < REAL_MS) return before.real;
  const real = await fs.promises.realpath(dir).catch(() => null);
  if (real) realFolders.set(dir, { ino, at: Date.now(), real });
  return real;
}

// The records in these folders, each folder once however many accounts link to it. shared: one read for all looks of a moment.
async function sessionRecords(dirs: string[], shared: boolean): Promise<Json[]> {
  const real = await Promise.all(dirs.map((d) => (shared ? lookedFolder(d) : fs.promises.realpath(d).catch(() => null))));
  const lists = await Promise.all(
    [...new Set(real)].map((dir) => {
      if (!dir) return [];
      const last = lastRead.get(dir);
      return shared && last && Math.abs(Date.now() - last.at) < LOOK_SHARED_MS ? last.records : freshRecords(dir);
    }),
  );
  return lists.flat();
}

// A read that begins from now on. All who ask while another one runs share the one after it: when 200 chats start at once,
// a read for each has more files open than macOS lets a process have that starts programs (10,240).
function freshRecords(dir: string): Promise<Json[]> {
  let next = nextRead.get(dir);
  if (!next) {
    next = Promise.resolve(lastRead.get(dir)?.records).then(() => {
      nextRead.delete(dir);
      const records = readRecords(dir);
      lastRead.set(dir, { at: Date.now(), records });
      return records;
    });
    nextRead.set(dir, next);
  }
  return next;
}

// By folder and name: a quiet CLI does not write its record, and there is one for each at every look.
const readBefore = new Map<string, Map<string, { sign: string; record: Json }>>();

// Null: it is gone, could not be read, or is half written.
async function readRecord(dir: string, name: string, before = readBefore.get(dir)): Promise<{ sign: string; record: Json; mtimeMs: number } | null> {
  const file = path.join(dir, name);
  const st = await fs.promises.stat(file).catch(() => null);
  if (!st) return null;
  const sign = `${st.ino} ${st.size} ${st.mtimeMs}`;
  const one = before?.get(name);
  const record = one?.sign === sign ? one.record : await fs.promises.readFile(file, 'utf8').then((t) => JSON.parse(t) as Json).catch(() => null);
  return record && { sign, record, mtimeMs: st.mtimeMs };
}

async function readRecords(dir: string): Promise<Json[]> {
  const names = (await fs.promises.readdir(dir).catch(() => [] as string[])).filter((n) => n.endsWith('.json'));
  const before = readBefore.get(dir);
  const now: NonNullable<typeof before> = new Map();
  const records = await Promise.all(
    names.map(async (name) => {
      const read = await readRecord(dir, name, before);
      if (read) now.set(name, { sign: read.sign, record: read.record });
      const r = read?.record;
      return r && typeof r.sessionId === 'string' && typeof r.pid === 'number' ? { ...r, file: path.join(dir, name) } : null;
    }),
  );
  readBefore.set(dir, now);
  return records.filter((r) => r !== null);
}

async function runningSessions(dirs: string[], ownPids: ReadonlySet<number>, only?: ReadonlySet<string>, look = false): Promise<Set<string>> {
  const running = new Set<string>();
  const live = (await sessionRecords(dirs, look)).filter((e) => (!only || only.has(e.sessionId)) && !ownPids.has(e.pid) && isPidAlive(e.pid));
  const key = checkedKey;
  const unsure = live.filter((e) => !(Date.now() - (checked.get(key(e)) ?? 0) < CHECKED_MS));
  const started = await processStartTimes(unsure.map((e) => e.pid));
  for (const entry of live) {
    if (unsure.includes(entry)) {
      const actual = started.get(entry.pid);
      const recorded = typeof entry.procStart === 'string' ? squash(entry.procStart) : null;
      if (recorded && actual && recorded !== actual) continue;
      checked.set(key(entry), Date.now());
    }
    running.add(entry.sessionId);
    keepRecord(entry);
  }
  return running;
}

// pid -> start time as `ps -o lstart` prints it in UTC; empty when ps fails (then pids are trusted).
function processStartTimes(pids: number[]): Promise<Map<number, string>> {
  if (pids.length === 0) return Promise.resolve(new Map());
  return new Promise((resolve) => {
    execFile(
      'ps',
      ['-o', 'pid=,lstart=', '-p', [...new Set(pids)].join(',')],
      { env: { ...process.env, TZ: 'UTC', LC_ALL: 'C' }, timeout: 5_000 },
      (_error, stdout) => {
        const times = new Map<number, string>();
        for (const line of String(stdout ?? '').split('\n')) {
          const match = /^\s*(\d+)\s+(.+)$/.exec(line);
          if (match) times.set(Number(match[1]), squash(match[2]!));
        }
        resolve(times);
      },
    );
  });
}

function squash(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

// folder: where it runs, for a file that does not say it. asked: for this one, not in a list.
async function readChat(file: string, folder?: string, asked = false): Promise<(Omit<ExistingChat, 'accountId' | 'openElsewhere'> & { own: boolean; first: string | null; placed: boolean }) | null> {
  const handle = await fs.promises.open(file, 'r');
  try {
    const { size, mtime } = await handle.stat();
    let headLines: string[];
    let tailLines: string[];
    if (size <= HEAD_BYTES + TAIL_BYTES) {
      headLines = (await readRange(handle, 0, size)).split('\n');
      tailLines = headLines;
    } else {
      headLines = (await readRange(handle, 0, HEAD_BYTES)).split('\n').slice(0, -1); // the last line is cut
      tailLines = (await readRange(handle, size - TAIL_BYTES, TAIL_BYTES)).split('\n').slice(1); // the first is cut
    }

    let cwd: string | null = null;
    // A session can go on in another folder (/cd, a worktree). Its file goes there too, and its first lines name the old one.
    const isPlace = (c: unknown): c is string => typeof c === 'string' && encodeClaudeFolder(c) === path.basename(path.dirname(file));
    let place: string | null = null;
    let entrypoint: string | null = null;
    let firstMessage: string | null = null;
    let firstPrompt: string | null = null; // with what the app put in front
    for (const line of headLines) {
      const m = parse(line);
      if (!m || m.isSidechain) continue;
      if (!cwd && typeof m.cwd === 'string') cwd = m.cwd;
      if (isPlace(m.cwd)) place = m.cwd;
      if (!entrypoint && typeof m.entrypoint === 'string') entrypoint = m.entrypoint;
      if (!firstMessage) firstMessage = userText(m);
      if (!firstPrompt) firstPrompt = userText(m, true);
      if (cwd && entrypoint && firstMessage) break;
    }

    let customTitle: string | null = null;
    let aiTitle: string | null = null;
    let model: string | null = null;
    for (const line of tailLines) {
      // Most lines are tool output; parse only the few kinds this needs.
      if (!line.includes('"type":"custom-title"') && !line.includes('"type":"ai-title"') && !line.includes('"model"') && !line.includes('"type":"relocated"') && cwd) continue;
      const m = parse(line);
      if (!m || m.isSidechain) continue;
      for (const c of [m.cwd, m.relocatedCwd]) if (isPlace(c)) place = c;
      if (!cwd && typeof m.cwd === 'string') cwd = m.cwd;
      if (m.type === 'custom-title' && m.customTitle) customTitle = String(m.customTitle);
      else if (m.type === 'ai-title' && m.aiTitle) aiTitle = String(m.aiTitle);
      else if (m.type === 'assistant' && typeof m.message?.model === 'string' && m.message.model !== '<synthetic>') {
        model = m.message.model;
      }
    }
    cwd = place ?? cwd ?? folder ?? null;
    if (!cwd) return null;
    if (!asked && entrypoint === 'sdk-cli' && TEMP_FOLDER.test(cwd)) return null;

    // The Claude app writes the beginning of the first message as a title, cut: that is none of its own. A short one without dots
    // is: the user can have typed it. A CLI cuts it from the whole prompt, with the app's notes.
    const cutOff = (t: string) => (t.length >= CUT_TITLE_CHARS || /(\.\.\.|…)\s*$/.test(t)) && [firstMessage, firstPrompt].some((m) => m && onlyBegins(t, m));
    const own = [customTitle, aiTitle].find((t) => t && !cutOff(t));
    return {
      sessionId: path.basename(file, '.jsonl'),
      cwd,
      title: own ?? (firstMessage ? shorten(wordsOf(withoutImages(firstMessage) || firstMessage)) : UNTITLED),
      own: !!own,
      first: firstMessage && firstMessage.slice(0, FIRST_CHARS),
      placed: !!place,
      model,
      lastUsedAt: mtime.toISOString(),
    };
  } finally {
    await handle.close();
  }
}

async function readRange(handle: fs.promises.FileHandle, position: number, length: number): Promise<string> {
  const buffer = Buffer.alloc(length);
  const { bytesRead } = await handle.read(buffer, 0, length, position);
  return buffer.subarray(0, bytesRead).toString('utf8');
}

function parse(line: string): Json | null {
  if (!line.startsWith('{')) return null;
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}

// What the user typed in a line or an attachment: a paste without its tag, a command with its words. Empty: nothing, the
// text is the CLI's own. That can also stand beside the user's, as a part before it. whole: with the notes of the app in front.
function asTyped(content: unknown, of: Json, whole = false): string {
  const known = of.origin?.kind === 'human' || of.entrypoint === 'sdk-cli'; // a person, or a program that may have tags of its own
  const parts: unknown[] = Array.isArray(content) ? content.map((b) => (b?.type === 'text' ? b.text : null)) : [content];
  return parts
    .map((part) => {
      const prompt = typeof part === 'string' ? withoutShell(part).replace(PASTE_TAG, '').trim() : '';
      const text = whole ? prompt : behindNotes(prompt).text;
      const [, command, words] = COMMAND.exec(text) ?? [];
      if (command) return `${command} ${words ?? ''}`.trim();
      return CLI_TAG.test(text) || (!known && LIKE_CLI_TAG.test(text)) ? '' : text;
    })
    .filter(Boolean)
    .join('\n');
}

// The text of a real user message; tool results, compact summaries and meta lines do not count.
function userText(m: Json, whole = false): string | null {
  if (m.type !== 'user' || m.isMeta || m.isSidechain || m.isCompactSummary) return null;
  return asTyped(m.message?.content, m, whole) || null;
}

function shorten(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length <= TITLE_CHARS ? flat : flat.slice(0, TITLE_CHARS - 1).trimEnd() + '…';
}

export interface ClaudeParseState {
  lastAt: string;
  inTurn: boolean;
  step: { text: string; since: string } | null;
  calls: NonNullable<FollowCursor['claudeCalls']>;
  seenKeys: string[];
  lines?: TurnState;
}

export interface ClaudeParseResult {
  entries: ImportedTranscriptEntry[];
  unreadable: { at: string; n: number; line: UnreadableLine }[]; // at: the time of the lines around it; n: which of the lines
  userPrompts: string[];
  model: string | null;
  costUsd: number | null;
  contextTokens: number | null;
  compacted: boolean;
  lastTurnAt: string | null;
  pulls: (ChatPull & { sessionId: string })[]; // each once. sessionId: whose line it is, as a fork has copies of them
  state: ClaudeParseState;
}

// What a `pr-link` line says. Null: of another shape, or not on github.com.
function pullIn({ prNumber: number, prRepository: repo, prUrl: url, sessionId }: Json): ClaudeParseResult['pulls'][number] | null {
  return Number.isInteger(number) && typeof repo === 'string' && /^[\w.-]+\/[\w.-]+$/.test(repo) && url === `https://github.com/${repo}/pull/${number}` && typeof sessionId === 'string' ? { repo, number, url, sessionId } : null;
}

// Those of this session that are new to the chat behind the ones it has: the same list when there are none.
export function withPulls(had: ChatPull[] | undefined, pulls: ClaudeParseResult['pulls'], sessionId: string): ChatPull[] | undefined {
  const more = pulls.flatMap(({ sessionId: of, ...p }) => (of === sessionId && !had?.some((x) => x.url === p.url) ? [p] : []));
  return more.length ? [...(had ?? []), ...more] : had;
}

// Parses complete Claude JSONL lines incrementally, sharing exact formatting between import and live tailing.
export function parseClaudeLines(...of: Parameters<typeof parsingClaude>): ClaudeParseResult {
  const work = parsingClaude(...of);
  for (;;) {
    const r = work.next();
    if (r.done) return r.value;
  }
}

// It stops after each line, so that the engine can do something else in between (parseClaudePast).
export function* parsingClaude(
  lines: readonly string[],
  initial: ClaudeParseState,
  mode: 'append' | 'replace',
  agentOf: string | null = null, // the lines are of the subagent that this call started
): Generator<undefined, ClaudeParseResult> {
  const parsed: { m: Json | null; key: string; n: number }[] = []; // null: not JSON
  for (const [n, raw] of lines.entries()) {
    yield;
    const trimmed = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    const m = parse(trimmed);
    if (!m && !trimmed.trim()) continue;
    const key = typeof m?.uuid === 'string' && m.uuid ? `u:${m.uuid}` : `h:${lineHash(trimmed)}`;
    parsed.push({ m, key, n });
  }

  const seenSet = new Set(initial.seenKeys);
  let lastMatchIdx = -1;
  if (mode === 'replace') {
    for (let i = 0; i < parsed.length; i++) {
      if (seenSet.has(parsed[i]!.key)) lastMatchIdx = i;
    }
  }

  let lastAt = initial.lastAt;
  let inTurn = mode === 'replace' ? false : initial.inTurn;
  let step: { text: string; since: string } | null = mode === 'replace' ? null : initial.step ? { ...initial.step } : null;
  const calls: NonNullable<FollowCursor['claudeCalls']> =
    mode === 'replace' ? [] : initial.calls.map((c) => ({ ...c }));
  const editsInBatch = new Map<string, { name: string; input: Json }>();

  const unreadable: ClaudeParseResult['unreadable'] = [];
  const turn = new TurnLines(CLAUDE_FILE_LINES, mode === 'replace' ? undefined : initial.lines && { ...initial.lines, odd: [...initial.lines.odd] });
  const entries: ImportedTranscriptEntry[] = [];
  const userPrompts: string[] = [];
  const addedKeys: string[] = [];
  let model: string | null = null;
  let costUsd: number | null = null;
  let contextTokens: number | null = null;
  let compacted = false;
  let lastTurnAt: string | null = null;
  const pulls = new Map<string, ClaudeParseResult['pulls'][number]>();

  for (let i = 0; i < parsed.length; i++) {
    yield;
    const { m, key, n } = parsed[i]!;
    let fresh = false;
    try {
      if (m?.type === 'pr-link') {
        const pull = pullIn(m); // the CLI writes the same one again and again
        if (pull) pulls.set(`${pull.sessionId} ${pull.url}`, pull);
        continue;
      }
      if (mode === 'append' && key.startsWith('u:') && seenSet.has(key)) continue;
      const emit = mode === 'append' ? true : i > lastMatchIdx && !seenSet.has(key);
      fresh = emit;
      if (!seenSet.has(key)) {
        seenSet.add(key);
        addedKeys.push(key);
      }
      if (!m) {
        if (emit) unreadable.push({ at: lastAt, n, line: NOT_JSON });
        continue;
      }

      if (m.isSidechain && !agentOf) continue;
      turn.got(m);
      if (m.type === 'cost-state') {
        const c = validCost(m.totalCostUSD);
        if (c !== null) costUsd = c;
        continue;
      }
      if (typeof m.timestamp === 'string' && !Number.isNaN(Date.parse(m.timestamp))) lastAt = new Date(m.timestamp).toISOString();
      const at = lastAt;

      if (m.type === 'system') {
        if (m.subtype === 'compact_boundary') {
          compacted = true;
          contextTokens = num(m.compactMetadata?.postTokens);
        } else if (m.subtype === 'turn_duration' || m.subtype === 'stop_hook_summary') {
          inTurn = false;
          calls.length = 0;
          step = null;
          lastTurnAt = at;
          for (const line of turn.ends()) if (emit) unreadable.push({ at, n, line });
        }
        continue;
      }
      const received = peersIn(m, key);
      for (const peer of received) {
        const peerKey = `p:${peer.msgId}`;
        if (seenSet.has(peerKey)) continue;
        seenSet.add(peerKey);
        addedKeys.push(peerKey);
        if (emit) entries.push({ at, key, item: peerNote(peer), peer });
      }
      if (received.length) continue;
      if (m.isMeta || m.isCompactSummary) continue;

      // What the user typed while the chat worked, and it took between two steps: the only line of it. The turn goes on.
      if (m.type === 'attachment' && m.attachment?.type === 'queued_command') {
        const { origin, isMeta, commandMode = 'prompt', prompt } = m.attachment as Json;
        const text = !isMeta && commandMode === 'prompt' && (origin?.kind ?? 'human') === 'human' ? asTyped(prompt, m.attachment) : '';
        if (text && emit) {
          userPrompts.push(text);
          entries.push({ at, key, item: { type: 'user_text', text: capText(text, TEXT_MAX), from: 'user', within: true } });
        }
        continue;
      }

      if (m.type === 'assistant') {
        const msg = m.message;
        if (!msg) continue;
        if (msg.model === '<synthetic>') {
          turn.said();
          inTurn = false;
          calls.length = 0;
          step = null;
          const why = m.isApiErrorMessage ? fullUserText(msg.content) : ''; // e.g. that the account is at its limit
          if (why && emit) entries.push({ at, key, item: { type: 'error', text: capText(why, TEXT_MAX) } });
          continue;
        }
        if (typeof msg.model === 'string' && msg.model) model = msg.model;
        const u = msg.usage;
        const used = usedBy(msg, at);
        const first = entries.length;
        if (u) {
          const ctx =
            (num(u.input_tokens) ?? 0) +
            (num(u.cache_creation_input_tokens) ?? 0) +
            (num(u.cache_read_input_tokens) ?? 0) +
            (num(u.output_tokens) ?? 0);
          if (ctx > 0) contextTokens = ctx;
        }
        let hadToolUse = false;
        let hadContent = false;
        for (const block of Array.isArray(msg.content) ? msg.content : []) {
          if (block?.type === 'thinking' && typeof block.thinking === 'string' && block.thinking.trim()) {
            hadContent = true;
            if (!calls.length) step = { text: 'Thinking', since: at };
            if (emit) entries.push({ at, key, item: { type: 'thinking', text: capText(block.thinking, TEXT_MAX) } });
          } else if (block?.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
            hadContent = true;
            turn.said();
            if (emit) entries.push({ at, key, item: { type: 'assistant_text', text: capText(block.text, TEXT_MAX), ...(msg.stop_reason === 'tool_use' || calls.length ? { goesOn: true as const } : !msg.stop_reason ? { unsure: true as const } : {}) } });
          } else if (block?.type === 'tool_use' && block.id && block.name) {
            hadToolUse = true;
            turn.said();
            hadContent = true;
            const callId = String(block.id);
            const name = String(block.name);
            const rawInput = (block.input && typeof block.input === 'object' ? block.input : {}) as Json;
            const isEdit = EDIT_TOOLS.includes(name);
            const stepText = describeTool(name, rawInput).slice(0, 200);
            if (isEdit) editsInBatch.set(callId, { name, input: rawInput });
            // The same call can stand twice in the file.
            if (!calls.some((c) => c.callId === callId)) {
              calls.push({
                callId,
                name,
                stepText,
                since: at,
                ...(isEdit ? { edit: true, input: sanitizeValue(rawInput, TEXT_MAX) as Record<string, unknown> } : {}),
                ...(SENDS.test(name) ? { input: sanitizeValue(rawInput, TEXT_MAX) as Record<string, unknown> } : {}),
              });
            }
            step = { text: stepText, since: at };
            if (emit) {
              entries.push({
                at,
                key,
                item: { type: 'tool_call', callId, name, input: sanitizeValue(rawInput, TOOL_TEXT_MAX), subagentOf: agentOf },
                ...(typeof rawInput?.command === 'string' ? { ran: { command: rawInput.command, cwd: typeof m.cwd === 'string' ? m.cwd : null } } : {}),
              });
            }
          }
        }
        if (used) for (const e of entries.slice(first)) e.use = used;
        const stopReason = typeof msg.stop_reason === 'string' ? msg.stop_reason : '';
        if (hadToolUse) {
          inTurn = true;
        } else if ((stopReason === 'end_turn' || stopReason === 'stop_sequence' || stopReason === 'max_tokens') && calls.length === 0) {
          inTurn = false;
          step = null;
          lastTurnAt = at;
        } else if (hadContent) {
          inTurn = true;
          if (!calls.length) step = { text: 'Thinking', since: at };
        }
      } else if (m.type === 'user') {
        const content = m.message?.content;
        const text = fullUserText(content);
        if (m.interruptedMessageId || text.startsWith('[Request interrupted by user')) {
          turn.begins();
          inTurn = false;
          calls.length = 0;
          step = null;
          if (emit) entries.push({ at, key, item: { type: 'note', text: INTERRUPTED_THERE } });
          continue;
        }
        const results = Array.isArray(content) ? content.filter((b) => b?.type === 'tool_result') : [];
        if (results.length) {
          for (const block of results) {
            const id = String(block.tool_use_id ?? '');
            const idx = calls.findIndex((c) => c.callId === id);
            const call = idx >= 0 ? calls.splice(idx, 1)[0] : undefined;
            const edit = editsInBatch.get(id) ?? (call?.edit && call.input ? { name: call.name, input: call.input } : undefined);
            editsInBatch.delete(id);
            if (emit) {
              const stripped = stripBase64Images(block);
              const res = toolResult(stripped, edit, results.length === 1 ? m.toolUseResult : undefined, () => null);
              const done = call && results.length === 1 && !block.is_error;
              const peer = done && SENDS.test(call.name) ? sentPeer(call.name, call.input, m.toolUseResult, res.text) : null;
              const starts = done && STARTS.test(call.name) ? STARTED_IN_APP.exec(res.text)?.[1] : null;
              entries.push({ at, key, item: { ...res, text: capOutput(res.text, TOOL_TEXT_MAX), ...(m.toolUseResult === 'User rejected tool use' ? { refused: true as const } : {}) }, ...(peer ? { peer } : {}), ...(starts ? { starts } : {}) });
              // A workflow starts its agents one after the other: they are found by the name of its run, and belong to this call.
              const run = m.toolUseResult?.taskType === 'local_workflow' ? m.toolUseResult.runId : null;
              if (typeof run === 'string' && results.length === 1) entries.push({ at, key, item: { type: 'subagent', callId: id, status: 'started', description: String(m.toolUseResult.workflowName ?? ''), agentId: run, kind: 'workflow' } });
            }
          }
          inTurn = true;
          step = calls.length ? { text: calls.at(-1)!.stepText, since: calls.at(-1)!.since } : { text: 'Thinking', since: at };
          continue;
        }
        const typed = asTyped(content, m);
        if (!typed) continue;
        turn.begins();
        inTurn = true;
        calls.length = 0;
        step = { text: 'Thinking', since: at };
        if (emit) {
          userPrompts.push(typed);
          entries.push({ at, key, item: { type: 'user_text', text: capText(typed, TEXT_MAX), from: 'user' } });
        }
      }
    } catch (error) {
      // The lines after it still count.
      if (fresh) unreadable.push({ at: lastAt, n, line: failedOn(m?.type, error) });
    }
  }

  return {
    entries,
    unreadable,
    userPrompts,
    model,
    costUsd,
    contextTokens,
    compacted,
    lastTurnAt,
    pulls: [...pulls.values()],
    state: {
      lastAt,
      inTurn,
      step,
      calls,
      seenKeys: appendSeenKeys(initial.seenKeys, addedKeys),
      lines: turn.state,
    },
  };
}

// Reads one Claude session's .jsonl file for import, back to the user's last orders (claude-past.ts). Strictly read only.
export async function readClaudeTranscript(account: Account, home: string, sessionId: string): Promise<ImportedTranscript | null> {
  if (!sessionId || /[/\\]/.test(sessionId) || sessionId === '.' || sessionId === '..' || sessionId.startsWith('agent-')) return null;
  const root = account.configDir ? expandHome(account.configDir, home) : path.join(home, '.claude');
  const file = await findSessionFile(path.join(root, 'projects'), sessionId);
  if (!file) return null;

  const handle = await fs.promises.open(file, 'r');
  try {
    const { size, dev, ino, mtime, mtimeMs } = await handle.stat();
    const baseCursor = (offset: number, state: ClaudeParseState): FollowCursor => ({
      file,
      dev,
      ino,
      offset,
      seenKeys: state.seenKeys,
      lastAt: state.lastAt,
      inTurn: state.inTurn,
      step: state.step,
      claudeCalls: state.calls,
      lastActivityMs: mtimeMs,
    });
    if (size === 0) {
      const empty: ClaudeParseState = { lastAt: mtime.toISOString(), inTurn: false, step: null, calls: [], seenKeys: [] };
      return { entries: [], truncated: false, userPrompts: [], model: null, costUsd: null, cursor: baseCursor(0, empty) };
    }
    // A trailing incomplete line stays unread, so live following picks it up cleanly once terminated.
    const past = await readPast(handle, 0, size);
    let { truncated } = past;
    const parsed = await parseClaudePast(
      past.lines,
      { lastAt: mtime.toISOString(), inTurn: false, step: null, calls: [], seenKeys: [] },
      'replace',
    );
    const entries = await withPastAgents(file, past.lines, parsed.entries);
    if (entries.length > TRANSCRIPT_MAX_ITEMS) {
      truncated = true;
      entries.splice(0, entries.length - TRANSCRIPT_MAX_ITEMS);
    }
    return {
      entries,
      truncated,
      userPrompts: parsed.userPrompts,
      model: parsed.model,
      costUsd: parsed.costUsd,
      contextTokens: parsed.contextTokens,
      pulls: withPulls(undefined, parsed.pulls, sessionId),
      cursor: baseCursor(past.end, parsed.state),
    };
  } finally {
    await handle.close();
  }
}

const CHUNK = 4 * 1024 * 1024;

// The whole lines of a file from its end back, a chunk at a time.
export async function* chunksFromEnd(handle: fs.promises.FileHandle, size: number): AsyncGenerator<Buffer> {
  let tail: Buffer = Buffer.alloc(0); // the end of a line that begins in an earlier chunk
  for (let end = size; end > 0; ) {
    const start = Math.max(0, end - CHUNK);
    const chunk = Buffer.alloc(end - start);
    await handle.read(chunk, 0, chunk.length, start);
    const buf = Buffer.concat([chunk, tail]);
    const cut = start === 0 ? 0 : buf.indexOf(0x0a) + 1;
    end = start;
    if (start > 0 && cut === 0) {
      tail = buf;
      continue;
    }
    tail = buf.subarray(0, cut);
    yield buf.subarray(cut);
  }
}

// What starts a turn: a prompt of the user's or a message of another chat.
export const isOrder = ({ item, peer }: ImportedTranscriptEntry): boolean => (item.type === 'user_text' && !item.within) || peer?.side === 'received';

const ORDER_WITHIN = 64 * 1024 * 1024;
const SAYS_HOW_IT_ENDED = /"type":"(?:user|attachment|queue-operation)"/;

// The last order in a session file, and the lines after it that can say how one of the chat's agents ended. A turn that
// works through agents can go on for hours, far beyond what a chat keeps of its file. And from before that order, what says
// how these workflows ended. Read only.
export async function claudeSinceOrder(file: string, workflows: readonly string[] = []): Promise<string[]> {
  const handle = await fs.promises.open(file, 'r').catch(() => null);
  if (!handle) return [];
  try {
    const lines: string[] = [];
    let open = [...workflows];
    let order = false;
    const { size } = await handle.stat();
    let read = 0;
    for await (const here of chunksFromEnd(handle, size)) {
      for (const line of here.toString('utf8').split('\n').reverse()) {
        read += line.length;
        if (!SAYS_HOW_IT_ENDED.test(line)) continue;
        const of = open.find((id) => line.includes(`<tool-use-id>${id}<`) || line.includes(`"tool_use_id":"${id}"`));
        if (!order || of) lines.push(line);
        open = open.filter((id) => id !== of);
        if (order && !open.length) return lines.reverse();
        if (!order && !line.includes('"type":"queue-operation"') && !line.includes('"type":"tool_result"') && parseClaudeLines([line], BLANK, 'replace').entries.some(isOrder)) {
          order = true;
          if (!open.length) return lines.reverse();
        }
      }
      if (read > ORDER_WITHIN) break;
    }
    return lines.reverse();
  } finally {
    await handle.close();
  }
}

export const BLANK: ClaudeParseState = { lastAt: new Date(0).toISOString(), inTurn: false, step: null, calls: [], seenKeys: [] };

// What stands in the lines of a message to or from another chat, and of the start of one: the call, its result, and what came.
const PEER_LINE = ['"SendMessage"', '__send_message"', '__start_session"', '"msg_id"', 'message_id: ', 'session_id: local_', '"from":"local_'].map((s) => Buffer.from(s));
const IS_LINE = /"type":"(?:user|assistant|attachment)"/; // the CLI also keeps copies of what it asked the model

const LINES_AT_ONCE = 20; // each can hold a whole file

// The lines with one of these words. Most of a file is none of them, so they are looked for before anything becomes text.
export function linesWith(words: readonly Buffer[], buf: Buffer): string[] {
  const at = new Map<number, number>(); // where such a line begins and ends
  for (const word of words) {
    for (let i = buf.indexOf(word); i >= 0; ) {
      const end = buf.indexOf(0x0a, i);
      at.set(buf.lastIndexOf(0x0a, i) + 1, end < 0 ? buf.length : end);
      i = end < 0 ? -1 : buf.indexOf(word, end);
    }
  }
  return [...at].sort(([a], [b]) => a - b).map(([from, to]) => buf.toString('utf8', from, to));
}

// The messages between this session and other Claude chats since a time, and the chats that it started, from the end of its
// file back, a chunk at a time: a day of a long chat can be hundreds of MB, and only these lines of it are parsed. Read only.
export async function readClaudePeers(account: Account, home: string, sessionId: string, sinceMs: number): Promise<ImportedTranscriptEntry[]> {
  const file = findTranscript(claudeConfigRoot(account, home), sessionId)?.file;
  if (!file) return [];
  const handle = await fs.promises.open(file, 'r');
  try {
    const { size, mtimeMs } = await handle.stat();
    if (mtimeMs < sinceMs) return [];
    let lines: string[] = [];
    for await (const here of chunksFromEnd(handle, size)) {
      lines = [...linesWith(PEER_LINE, here).filter((l) => IS_LINE.test(l)), ...lines];
      if (firstTime(here) < sinceMs) break;
    }
    // Some at a time: the engine serves its chats in between.
    const found: ImportedTranscriptEntry[] = [];
    let state: ClaudeParseState = { ...BLANK, lastAt: new Date(mtimeMs).toISOString() };
    for (let i = 0; i < lines.length; i += LINES_AT_ONCE) {
      const parsed = parseClaudeLines(lines.slice(i, i + LINES_AT_ONCE), state, 'append');
      state = parsed.state;
      found.push(...parsed.entries.filter((e) => (e.peer || e.starts) && Date.parse(e.at) >= sinceMs));
      await breath();
    }
    return found;
  } finally {
    await handle.close();
  }
}

const MESSAGE_ID = [Buffer.from('"msg_id":"')];

// The ids of the messages over a local socket that a session sent and got, from the end of its file back to a time, or to
// where the last look at it ended. A text that only quotes such a line has its quotes escaped. Read only.
export async function messageIdsIn(file: string, from: number, sinceMs: number): Promise<{ sent: string[]; received: string[] }> {
  const out = { sent: [] as string[], received: [] as string[] };
  const handle = await fs.promises.open(file, 'r');
  try {
    const { size } = await handle.stat();
    let at = size;
    for await (const here of chunksFromEnd(handle, size)) {
      for (const line of linesWith(MESSAGE_ID, here)) {
        const id = IS_LINE.test(line) && /"msg_id":"([\w-]+)"/.exec(line)?.[1];
        if (id) out[line.includes('"kind":"peer"') ? 'received' : 'sent'].push(Buffer.from(id).toString()); // a string of its own, not a part of the line
      }
      at -= here.length;
      const first = firstTime(here);
      if (at <= from || first < sinceMs) break;
    }
    return out;
  } finally {
    await handle.close();
  }
}

// When the first line with a time in it was written. NaN: none has one.
export function firstTime(lines: Buffer): number {
  const at = lines.indexOf('"timestamp":"');
  return at < 0 ? NaN : Date.parse(lines.toString('latin1', at + 13, at + 37));
}

function validCost(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

// Reads the last valid cost-state totalCostUSD from the tail of a Claude .jsonl file (read only).
// Checks the last 256 KB first, expanding to 2 MB when trailing lines push cost-state further back.
export function readClaudeSessionCost(file: string): number | null {
  let fd: number;
  try {
    fd = fs.openSync(file, 'r');
  } catch {
    return null;
  }
  try {
    const { size } = fs.fstatSync(fd);
    if (size === 0) return null;
    for (const windowBytes of [TAIL_BYTES, TRANSCRIPT_MAX_BYTES]) {
      const len = Math.min(size, windowBytes);
      const pos = size - len;
      const buf = Buffer.alloc(len);
      const bytesRead = fs.readSync(fd, buf, 0, len, pos);
      const lines = buf.subarray(0, bytesRead).toString('utf8').split('\n');
      if (pos > 0) lines.shift(); // first line may be cut mid-way
      for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i]!;
        if (!line.includes('"cost-state"')) continue;
        const m = parse(line);
        if (m?.type === 'cost-state') {
          const c = validCost(m.totalCostUSD);
          if (c !== null) return c;
        }
      }
      if (pos === 0) break;
    }
    return null;
  } catch {
    return null;
  } finally {
    fs.closeSync(fd);
  }
}

async function findSessionFile(projectsDir: string, sessionId: string): Promise<string | null> {
  const folders = await fs.promises.readdir(projectsDir, { withFileTypes: true }).catch(() => []);
  const name = `${sessionId}.jsonl`;
  for (const f of folders) {
    if (!f.isDirectory()) continue;
    const candidate = path.join(projectsDir, f.name, name);
    const stat = await fs.promises.stat(candidate).catch(() => null);
    if (stat?.isFile()) return candidate;
  }
  return null;
}

// What a call that writes to another chat sent, once its result says it went out: over a local socket (the result has an id
// that the other side has too), or through the Claude app (only its words say so).
function sentPeer(tool: string, input: Json | undefined, result: unknown, words: string): PeerLine | null {
  const r = result && typeof result === 'object' ? (result as Json) : null;
  if (!input || !r || r.success === false) return null;
  const text = typeof input.message === 'string' ? input.message : typeof input.content === 'string' ? input.content : '';
  const summary = typeof input.summary === 'string' && input.summary.trim() ? input.summary.trim() : null;
  if (tool !== SEND_MESSAGE || typeof r.msg_id !== 'string' || !r.msg_id) {
    const [, app, delivery, msgId] = SENT_IN_APP.exec(typeof r.message === 'string' ? r.message : words) ?? [];
    return app && msgId && text.trim() ? { msgId, side: 'sent', app, apart: true, ...(delivery === 'delivered' ? {} : { waits: true as const }), summary, text: text.trim() } : null;
  }
  const to = typeof input.recipient === 'string' && input.recipient.trim() ? input.recipient : typeof input.to === 'string' ? input.to : '';
  const name = to.replace(/\s*\[[^\]]*\]\s*$/, '').trim();
  if (!name || !text.trim()) return null;
  return { msgId: r.msg_id, side: 'sent', to: name, summary, text: text.trim() };
}

const PEER_NOTE = 'Message from ';
export const isPeerNote = (item: TranscriptItem): boolean => item.type === 'note' && item.text.startsWith(PEER_NOTE);
export const peerNote = ({ fromName, text }: PeerLine): TranscriptItem => ({ type: 'note', text: capText(`${PEER_NOTE}${fromName ? `"${plainName(fromName)}"` : 'another Claude chat'}: ${text}`, TEXT_MAX) });

// The messages from another Claude chat on this Mac that a line of a session file brought: a meta user line, or first a queued
// command when the chat was busy.
export const peersIn = (m: Json, key: string): PeerLine[] =>
  m.type === 'user' && m.isMeta
    ? receivedPeers(m.origin, m.message?.content, key)
    : m.type === 'attachment' && m.attachment?.type === 'queued_command'
      ? receivedPeers(m.attachment.origin, m.attachment.prompt, key)
      : [];

// The Claude app gives several that waited in one.
function receivedPeers(origin: unknown, content: unknown, line: string): PeerLine[] {
  const o = origin && typeof origin === 'object' ? (origin as Json) : null;
  if (!o || o.kind !== 'peer' || o.handback || typeof o.from !== 'string') return [];
  const each = (Array.isArray(o.members) ? o.members : [null]) as (Json | null)[];
  return each.flatMap((m, i) => receivedPeer(m ? { ...o, ...m } : o, m ? '' : content, `${line}#${i}`) ?? []);
}

// It came over a local socket and names the process that sent it, or through the Claude app and names the chat there. A
// subagent's handback has the same kind but neither: it is not one.
function receivedPeer(o: Json, content: unknown, line: string): PeerLine | null {
  const text = (typeof o.body === 'string' && o.body.trim() ? o.body : unwrapPeer(fullUserText(content))).replace(UNDER_MESSAGE, '').trim();
  if (!text) return null;
  const app = [o.from, o.fromSession].find((id): id is string => typeof id === 'string' && id.startsWith('local_'));
  const said = { side: 'received' as const, ...(app ? { app } : {}), ...(typeof o.name === 'string' && o.name.trim() ? { fromName: o.name.trim() } : {}), summary: null, text };
  if (o.from === app) return { ...said, msgId: line, apart: true };
  if (!o.from.startsWith('uds:') || typeof o.msg_id !== 'string' || !o.msg_id || typeof o.verifiedPeerPid !== 'number') return null;
  return { ...said, msgId: o.msg_id, fromPid: o.verifiedPeerPid, fromSocket: o.from.slice('uds:'.length) };
}

function unwrapPeer(text: string): string {
  const match = /^<cross-session-message\b[^>]*>([^]*)<\/cross-session-message>$/.exec(text.trim());
  return match ? match[1]! : text;
}

const REMINDER = /^\s*<system-reminder>[^]*<\/system-reminder>\s*$/; // the CLI puts it in front of the user's own words
function fullUserText(content: unknown): string {
  if (typeof content === 'string') return content.trim();
  if (!Array.isArray(content)) return '';
  return content
    .map((b) => (b?.type === 'text' && typeof b.text === 'string' ? b.text : ''))
    .filter((t, _, all) => t && !(all.length > 1 && REMINDER.test(t)))
    .join('\n')
    .trim();
}

// Drops base64 image payloads before passing a tool_result block to toolResult so no image data is decoded or kept.
function stripBase64Images(block: Json): Json {
  if (!Array.isArray(block.content)) return block;
  let hadImage = false;
  const kept = block.content.filter((b: Json) => {
    if (b?.type === 'image') {
      hadImage = true;
      return false;
    }
    return true;
  });
  if (!hadImage) return block;
  return { ...block, content: kept.length ? kept : [{ type: 'text', text: '[image omitted]' }] };
}
