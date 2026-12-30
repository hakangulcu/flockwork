// How the engine process starts and ends: one engine per data folder, a clean environment for the chats,
// and no engine left behind when the app that started it is gone.

import { execFileSync } from 'node:child_process';
import { fstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { withoutFront } from '../main/terminal-front.js';
import { dropClaudeCodeVars } from './adapters/common.js';

export interface LockHolder {
  pid: number;
  startedAt: string; // when that process started
}

export type LockResult = { ok: true; release: () => void } | { ok: false; holder: LockHolder };

const LOCK_FILE = 'engine.lock';
const START_SLACK_MS = 5_000; // ps reports start times to the second

const thisProcessStartedAt = (): string => new Date(Date.now() - process.uptime() * 1000).toISOString();

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
};

// When a process started, from ps; null if ps cannot tell.
const startedAtOf = (pid: number): number | null => {
  try {
    // LC_ALL=C: ps writes the date in the Mac's own language otherwise, which Date does not read.
    const env = { ...process.env, LC_ALL: 'C' };
    const out = execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const t = Date.parse(out);
    return Number.isNaN(t) ? null : t;
  } catch {
    return null;
  }
};

// The lock is live when its pid runs and is still the process that wrote it (pids are reused).
const isLive = (holder: LockHolder): boolean => {
  if (!Number.isInteger(holder.pid) || holder.pid <= 0 || !isAlive(holder.pid)) return false;
  const started = startedAtOf(holder.pid);
  if (started === null) return true;
  return Math.abs(started - Date.parse(holder.startedAt)) <= START_SLACK_MS;
};

const readHolder = (file: string): LockHolder | null => {
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<LockHolder>;
    return typeof raw.pid === 'number' && typeof raw.startedAt === 'string' ? { pid: raw.pid, startedAt: raw.startedAt } : null;
  } catch {
    return null;
  }
};

// Takes the data folder's lock, or reports the live engine that holds it. A stale lock is taken over.
export function acquireLock(dataDir: string): LockResult {
  const file = path.join(dataDir, LOCK_FILE);
  const mine: LockHolder = { pid: process.pid, startedAt: thisProcessStartedAt() };
  const body = JSON.stringify(mine);
  const release = (): void => {
    const holder = readHolder(file);
    if (holder?.pid === mine.pid && holder.startedAt === mine.startedAt) {
      try {
        unlinkSync(file);
      } catch {
        // already gone
      }
    }
  };
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      writeFileSync(file, body, { flag: 'wx' });
      return { ok: true, release };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
    const holder = readHolder(file);
    if (holder && isLive(holder)) return { ok: false, holder };
    // Stale or unreadable: replace it, then check that no other engine replaced it at the same moment.
    const tmp = `${file}.${process.pid}`;
    writeFileSync(tmp, body);
    renameSync(tmp, file);
    const now = readHolder(file);
    if (now?.pid === mine.pid && now.startedAt === mine.startedAt) return { ok: true, release };
  }
  const holder = readHolder(file);
  return { ok: false, holder: holder ?? { pid: 0, startedAt: '' } };
}

// Chats must not inherit settings meant for the engine's own runtime: the window runs the engine with
// Electron's Node, and a chat's `npm run app` would otherwise start Electron as plain Node. Nor the markers of a
// Claude Code session the app was started from. Nor the folder in front of the user's own CLIs: the app starts the CLIs themselves.
export function cleanEnv(env: NodeJS.ProcessEnv): void {
  delete env.ELECTRON_RUN_AS_NODE;
  if (env.PATH) env.PATH = withoutFront(env.PATH);
  dropClaudeCodeVars(env);
}

// When stdin is a pipe from the app, the engine ends with it: the app closed or was killed.
// From a terminal (or /dev/null) stdin is not a pipe, and nothing is watched.
export function watchParent(stdin: NodeJS.ReadStream, onGone: () => void): boolean {
  let piped = false;
  try {
    const stat = fstatSync(0);
    piped = stat.isFIFO() || stat.isSocket();
  } catch {
    piped = false;
  }
  if (!piped) return false;
  let fired = false;
  const gone = (): void => {
    if (fired) return;
    fired = true;
    onGone();
  };
  stdin.on('end', gone);
  stdin.on('close', gone);
  stdin.on('error', gone);
  stdin.resume(); // read and drop whatever the app writes, so 'end' fires
  return true;
}
