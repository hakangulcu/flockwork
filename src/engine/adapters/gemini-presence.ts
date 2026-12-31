// Detects Gemini (`agy`) conversations running outside Orchestrator. Read only.
//
// A running `agy` holds <antigravity-cli>/presence/<conversationId>.lock open (a 0-byte file that stays
// after exit, so its existence proves nothing). We inspect open descriptors with a single read-only `lsof`
// call: it works regardless of lock type (flock, fcntl, or plain open fd), never contests the lock, and
// reports the holder's PID so Orchestrator's own `agy` processes are excluded. If `lsof` cannot run or no
// lock file exists for a session, we fall back to checking recent writes (mtime) on the session's log/DB
// files. Never reads any key, token or credential file.

import fs from 'node:fs';
import path from 'node:path';
import type { Account } from '../../shared/protocol.js';
import { checkOpenFilesWithLsof, isPidAlive, openFilesOf, pidsNamed, realPath, runsPrint, type Process } from './common.js';
import { geminiBrainDir, geminiCliDir, geminiConversationsDir } from './gemini-common.js';
import { geminiSubagentIds, logOf } from './gemini-log.js';
import type { OpenSession } from './types.js';

export const GEMINI_RECENT_WRITE_MS = 60_000;
const LSOF_MAX_EXPLICIT = 64;
const KNOWN_MS = 15_000; // a look asks lsof again after this, whatever the files say: a running agy can turn to an old conversation
const NOBODY_MS = 5 * 60_000; // and after this while no agy runs outside the app that could
const LIST_IS_NEW_MS = 5_000; // the finder looks for them every one to two seconds, unless the user switched it off
const BARE_MS = 10_000; // a session without any file is looked at again after this

// Process ids of `agy` instances started by this app: they are not "open elsewhere".
export const ownGeminiPids = new Set<number>();

export interface GeminiPresenceOptions {
  lsofCommand?: string;
  pgrepCommand?: string;
  timeoutMs?: number;
  now?: () => number;
  recentWriteMs?: number;
  ownPids?: ReadonlySet<number>;
  look?: boolean; // answer from `known` while a session's files stay as they were
  ownUntil?: ReadonlyMap<string, number>;
  copied?: ReadonlyMap<string, string>;
}

// What lsof said last, by lock file. One call costs about 0.15 s of CPU, the stats next to nothing.
const known = new Map<string, { sign: string; pid: number | null; at: number; starts: number }>();
// Sessions that had neither a lock file nor a log, by where the lock file would be, and how that folder stood then.
const bare = new Map<string, { folder: string; at: number }>();
// The agy processes that pgrep found last (geminiOpenSigns), and how many were new among them until now, without the app's.
const agys = { sign: '', at: 0, again: 0, pids: [] as number[], starts: 0, toldAt: 0 };

const within = (at: number, ms: number): boolean => Math.abs(Date.now() - at) <= ms; // also when the clock was set back

// Does no agy run outside the app now, as far as the list of them says?
const noneRuns = (own: ReadonlySet<number>): boolean => within(agys.toldAt, LIST_IS_NEW_MS) && !agys.pids.some((pid) => !own.has(pid) && isPidAlive(pid));

async function signOf(files: string[]): Promise<string> {
  const stats = await Promise.all(files.map((f) => fs.promises.stat(f).catch(() => null)));
  return stats.map((st) => (st ? `${st.size}:${st.mtimeMs}` : '-')).join(' ');
}

function logsOf(account: Pick<Account, 'configDir'>, realHome: string, sessionId: string): string[] {
  const brain = geminiBrainDir(account, realHome);
  return [logOf(brain, sessionId), path.join(brain, sessionId, '.system_generated/logs/transcript.jsonl')];
}

function filesOf(account: Pick<Account, 'configDir'>, realHome: string, sessionId: string): string[] {
  const convDir = geminiConversationsDir(account, realHome);
  return [
    ...logsOf(account, realHome, sessionId),
    path.join(convDir, `${sessionId}.db`),
    path.join(convDir, `${sessionId}.db-wal`),
  ];
}

// How the lock file and the logs of a session stand on disk now. The app keeps it of a copy that it made: as long as nobody
// opened that session or went on with it, the answer stays the same. Without the database: any agy of the account, also one
// that the app asks for the limits, writes pages of one that is new in the folder.
export function geminiFilesSign(account: Pick<Account, 'configDir'>, realHome: string, sessionId: string): string {
  return [path.join(geminiPresenceDir(account, realHome), `${sessionId}.lock`), ...logsOf(account, realHome, sessionId)].map(signNow).join(' ');
}

function signNow(file: string): string {
  try {
    const st = fs.statSync(file);
    return `${st.size}:${st.mtimeMs}`;
  } catch {
    return '-';
  }
}

const isValidSessionId = (id: string): boolean =>
  !!id && !id.includes('/') && !id.includes('\\') && id !== '.' && id !== '..' && path.basename(id) === id;

export function geminiPresenceDir(account: Pick<Account, 'configDir'>, realHome: string): string {
  return path.join(geminiCliDir(account, realHome), 'presence');
}

export function geminiLockFile(account: Pick<Account, 'configDir'>, realHome: string, sessionId: string): string | null {
  if (!isValidSessionId(sessionId)) return null;
  return path.join(geminiPresenceDir(account, realHome), `${sessionId}.lock`);
}

// Fallback when lock inspection cannot tell: when the session's transcript and DB files were written (stat only), of those
// that are there. Of a session that the app itself ran (ownUntil) the transcripts alone: agy writes the database again some
// seconds after its last line, and so does any other agy of the account. One in a terminal holds the lock file, and writes
// the transcripts from its first prompt.
async function writesOf(account: Pick<Account, 'configDir'>, realHome: string, sessionId: string, ownUntil: number): Promise<number[]> {
  const stats = await Promise.all((ownUntil ? logsOf : filesOf)(account, realHome, sessionId).map((f) => fs.promises.stat(f).catch(() => null)));
  return stats.flatMap((st) => (st ? [st.mtimeMs] : []));
}

// Returns the subset of `sessionIds` currently open in an outside `agy` process.
export async function geminiOpenElsewhereIds(
  account: Pick<Account, 'configDir'>,
  realHome: string,
  sessionIds: readonly string[],
  opts: GeminiPresenceOptions = {},
): Promise<Set<string>> {
  const presenceDir = geminiPresenceDir(account, realHome);
  const open = new Set<string>();
  let unique = [...new Set(sessionIds.filter(isValidSessionId))];
  if (!unique.length) return open;

  const folder = signNow(presenceDir); // whoever opens a session for the first time makes its lock file there
  const bareKey = (sessionId: string) => path.join(presenceDir, sessionId);
  if (opts.look) {
    unique = unique.filter((sessionId) => {
      const b = bare.get(bareKey(sessionId));
      return !b || b.folder !== folder || !within(b.at, BARE_MS);
    });
  }
  const checks = await Promise.all(
    unique.map(async (sessionId) => {
      const lockPath = path.join(presenceDir, `${sessionId}.lock`);
      const st = await fs.promises.stat(lockPath).catch(() => null);
      return st?.isFile() ? { sessionId, lockPath, realLockPath: realPath(lockPath) } : { sessionId, lockPath: null, realLockPath: null };
    }),
  );

  let withLock = checks.filter((c): c is { sessionId: string; lockPath: string; realLockPath: string } => c.lockPath !== null);
  const fallbackIds = checks.filter((c) => c.lockPath === null).map((c) => c.sessionId);
  const noLock = new Set(fallbackIds);

  const signs = new Map<string, string>(); // taken before lsof looks: what changes after it counts for the next look
  await Promise.all(withLock.map(async (c) => signs.set(c.realLockPath, `${folder} ${await signOf([c.lockPath, ...filesOf(account, realHome, c.sessionId)])}`)));
  const own = opts.ownPids ?? ownGeminiPids;
  const isKnown = ({ realLockPath }: { realLockPath: string }): boolean => {
    const k = known.get(realLockPath);
    if (!k) return false;
    if (k.pid !== null) return within(k.at, KNOWN_MS) && isPidAlive(k.pid);
    return k.sign === signs.get(realLockPath) && k.starts === agys.starts && within(k.at, noneRuns(own) ? NOBODY_MS : KNOWN_MS);
  };
  // One call costs the same for one file as for all: when one is to be asked about, all are, so that they stay together.
  const answered = opts.look ? withLock.filter(isKnown) : [];
  if (answered.length === withLock.length) {
    for (const c of answered) if (known.get(c.realLockPath)!.pid !== null) open.add(c.sessionId);
    withLock = [];
  }

  if (withLock.length > 0) {
    const target =
      withLock.length <= LSOF_MAX_EXPLICIT
        ? ({ kind: 'files', files: withLock.map((c) => c.lockPath) } as const)
        : ({ kind: 'dir', dir: presenceDir } as const);
    const { starts } = agys;
    const held = await checkOpenFilesWithLsof(target, { ...opts, ownPids: own });
    if (held !== null) {
      for (const c of withLock) {
        const pid = held.get(c.realLockPath) ?? null;
        known.set(c.realLockPath, { sign: signs.get(c.realLockPath)!, pid, at: Date.now(), starts });
        if (pid !== null) open.add(c.sessionId);
      }
    } else {
      for (const c of withLock) {
        if (!answered.includes(c)) fallbackIds.push(c.sessionId);
        else if (known.get(c.realLockPath)!.pid !== null) open.add(c.sessionId);
      }
    }
  }

  if (fallbackIds.length > 0) {
    const nowMs = (opts.now ?? Date.now)();
    const recentWriteMs = opts.recentWriteMs ?? GEMINI_RECENT_WRITE_MS;
    const recent = await Promise.all(
      fallbackIds
        .filter((sessionId) => !opts.copied?.has(sessionId) || opts.copied.get(sessionId) !== geminiFilesSign(account, realHome, sessionId))
        .map(async (sessionId) => {
          const ownUntil = (opts.ownUntil?.get(sessionId) ?? -1_000) + 1_000;
          const writes = await writesOf(account, realHome, sessionId, ownUntil);
          if (!writes.length && noLock.has(sessionId)) bare.set(bareKey(sessionId), { folder, at: Date.now() });
          return { sessionId, active: writes.some((at) => nowMs - at < recentWriteMs && at > ownUntil) };
        }),
    );
    for (const r of recent) if (r.active) open.add(r.sessionId);
  }

  return open;
}

const ASK_AGAIN_MS = 2 * 60_000; // a process that had no session open is asked again after this, or when the folders say that one was opened
const PRINT_AGAIN_MS = 30_000; // one that runs a prompt on an old conversation opens that late, and no folder says so
const STARTS_MS = 10_000; // and at every look while it is this new
const PRINT_STARTS_MS = 60_000; // one that runs a prompt has its conversation open only near its end
const RUNS_AGY = /^(?:[^ ]*\/)?agy(?: |$)/; // the first word of a command, however long the rest is
// agy's commands that open no conversation.
const NO_CHAT = /^\S*\bagy\s+(acp|agents?|changelog|conversations|help|install|login|logout|mcp|mic-serve|models|plugins?|remote-control|server|update|usage)\b/;

interface Asked {
  at: number;
  cwd: string | null;
  lock: { file: string; sessionId: string; accountId: string } | null;
}
// What each agy process outside the app has open, by pid and start time: lsof is asked about a process once, and again only
// when it may have gone on with another conversation.
const asked = new Map<string, Asked>();
let presenceSign = '';
let logSign = '';

// The conversations that `agy` processes in terminal windows have open now, and those that nobody sits at when `wanted` says
// so. A process holds the presence file of its conversation in the folder of its account.
export async function geminiOpenSessions(accounts: readonly Account[], realHome: string, processes: readonly Process[], opts: GeminiPresenceOptions = {}, wanted: (p: Process) => boolean = () => false): Promise<OpenSession[]> {
  const own = opts.ownPids ?? ownGeminiPids;
  const keyOf = (p: Process) => `${p.pid} ${p.startedAt}`;
  const headless = (p: Process) => !p.tty || runsPrint(p.command);
  const running = processes.filter((p) => RUNS_AGY.test(p.command) && !own.has(p.pid) && isPidAlive(p.pid) && !NO_CHAT.test(p.command) && (!headless(p) || wanted(p)));
  const keys = new Set(running.map(keyOf));
  for (const key of asked.keys()) if (!keys.has(key)) asked.delete(key);
  if (!running.length) return [];

  const dirs = new Map(accounts.map((a) => [realPath(geminiPresenceDir(a, realHome)), a]));
  const [sign, logs] = await Promise.all([signOf([...dirs.keys()]), signOf(accounts.map((a) => logDir(a, realHome)))]);
  const now = Date.now();
  const unsure = running.filter((p) => {
    const known = asked.get(keyOf(p));
    if (!known || sign !== presenceSign) return true; // a new conversation has a new presence file
    if (known.lock) return leftSince(known.lock.file, p.pid, known.at);
    return logs !== logSign || now - Date.parse(`${p.startedAt} UTC`) < (headless(p) ? PRINT_STARTS_MS : STARTS_MS) || !within(known.at, headless(p) ? PRINT_AGAIN_MS : ASK_AGAIN_MS);
  });
  if (unsure.length) {
    const held = await openFilesOf(unsure.map((p) => p.pid), opts);
    if (!held) throw new Error('lsof did not say which conversations agy has open');
    presenceSign = sign;
    logSign = logs;
    for (const p of unsure) asked.set(keyOf(p), { at: now, cwd: held.get(p.pid)?.cwd ?? null, lock: await conversationOf(held.get(p.pid)?.files ?? [], dirs, realHome) });
  }
  return running.map((p) => {
    const a = asked.get(keyOf(p));
    return { pid: p.pid, sessionId: a?.lock?.sessionId ?? null, accountId: a?.lock?.accountId ?? null, cwd: a?.cwd ?? realHome, name: null, where: p.tty ? 'terminal' : 'other_app', headless: headless(p) };
  });
}

const PGREP_MS = 10_000; // pgrep runs again after this, whatever the folders say
const SURE_LOOKS = 3; // it runs at the look that finds a folder changed, and at the two after that

// agy makes a new file in this folder when it starts.
const logDir = (account: Pick<Account, 'configDir'>, realHome: string): string => path.join(geminiCliDir(account, realHome), 'log');

// The processes with the name of agy, or of the file that it is a link to, and the folders where a conversation that is
// opened for the first time leaves a file. pgrep takes a twentieth of what a ps of all processes takes, and still more than
// the rest of a look: it runs when the folders say that an agy started. An account whose agy keeps no logs says nothing.
export async function geminiOpenSigns(accounts: readonly Account[], realHome: string, cli: string | null, opts: GeminiPresenceOptions = {}): Promise<string[] | null> {
  const own = opts.ownPids ?? ownGeminiPids;
  const names = [...new Set(['agy', ...(cli ? [path.basename(realPath(cli))] : [])])].map((n) => n.slice(0, 16).replace(/[^\w-]/g, '\\$&')).join('|');
  const [logs, folders] = await Promise.all([Promise.all(accounts.map((a) => signOf([logDir(a, realHome)]))), signOf(accounts.map((a) => geminiPresenceDir(a, realHome)))]);
  const sign = [names, ...accounts.map((a) => geminiCliDir(a, realHome)), ...logs, folders].join(' ');
  if (sign !== agys.sign) agys.again = SURE_LOOKS;
  if (agys.again || !within(agys.at, PGREP_MS) || accounts.some((a, i) => logs[i] === '-' && fs.existsSync(geminiCliDir(a, realHome)))) {
    Object.assign(agys, { sign, at: Date.now(), again: Math.max(0, agys.again - 1) });
    const pids = await pidsNamed(names, opts.pgrepCommand);
    if (!pids) {
      Object.assign(agys, { sign: '', toldAt: 0 });
      return null;
    }
    agys.starts += pids.filter((pid) => !own.has(pid) && !agys.pids.includes(pid)).length;
    agys.pids = pids;
  }
  agys.toldAt = Date.now();
  return [...agys.pids.filter((pid) => !own.has(pid) && isPidAlive(pid)).map(String), `presence ${folders}`];
}

// When the process began that holds this conversation open (ms). Null: not known.
export function geminiOpenSince(sessionId: string): number | null {
  const key = [...asked].find(([, a]) => a.lock?.sessionId === sessionId)?.[0];
  return key ? Date.parse(`${key.slice(key.indexOf(' ') + 1)} UTC`) || null : null;
}

// Did a look at the followed chats find that this process no longer holds the file?
function leftSince(lock: string, pid: number, at: number): boolean {
  const k = known.get(lock);
  return !!k && k.at > at && k.pid !== pid;
}

async function conversationOf(files: string[], dirs: ReadonlyMap<string, Account>, realHome: string): Promise<Asked['lock']> {
  const locks = files.flatMap((file) => {
    const account = file.endsWith('.lock') && dirs.get(path.dirname(realPath(file)));
    return account ? [{ file: realPath(file), sessionId: path.basename(file, '.lock'), accountId: account.id, brain: geminiBrainDir(account, realHome) }] : [];
  });
  if (locks.length < 2) return locks[0] ?? null;
  // It holds the files of its subagents too.
  for (const lock of locks) if (!(await geminiSubagentIds(lock.brain)).has(lock.sessionId)) return lock;
  return null;
}
