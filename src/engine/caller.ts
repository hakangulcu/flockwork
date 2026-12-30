// Who is at the other end of the `flockwork` command's door? A chat of the app runs commands as the same user, so it could call too, and
// what it typed would then count as the user's. This finds the calling process and refuses one that belongs to a chat.
//
// It stops a command a chat runs by the way, whatever wrappers, shells and groups are in between, and one it left behind
// on the terminal of a chat. A chat that sets out to get around it can: a process whose parents are gone, on a terminal
// it made itself (/usr/bin/script does that), or one that launchd or another app (osascript) starts for it. That adds
// nothing it cannot already do as the user.

import { execFile } from 'node:child_process';
import type { Socket } from 'node:net';
import path from 'node:path';
import type { Id } from '../shared/protocol.js';
import { listProcesses, type Process } from './adapters/common.js';

export type Proc = Pick<Process, 'pid' | 'ppid' | 'tty'>;

const run = (command: string, args: string[]): Promise<string> =>
  new Promise((resolve) => {
    execFile(command, args, { timeout: 10_000, maxBuffer: 64 * 1024 * 1024, env: { LC_ALL: 'C' } }, (_err, stdout) => resolve(stdout)); // lsof also fails when only a part could be read
  });

// The processes at the other end of a connection this process accepted: one, or more when it was handed on. Node does not
// tell, but the other end's name is this end's address. One that has a name of its own is not found, and so refused.
async function peersOf(socket: Socket): Promise<number[]> {
  const fd = (socket as unknown as { _handle?: { fd?: number } })._handle?.fd;
  if (typeof fd !== 'number' || fd < 0) return [];
  const [mine, all] = await Promise.all([
    run('/usr/sbin/lsof', ['-nPw', '-a', '-U', '-p', String(process.pid), '-d', String(fd), '-Fd']),
    run('/usr/sbin/lsof', ['-nPw', '-a', '-U', '-u', String(process.getuid!()), '-Fn']),
  ]);
  const address = /^d(0x[0-9a-f]+)$/m.exec(mine)?.[1];
  const peers = new Set<number>();
  let pid = 0;
  for (const line of all.split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1));
    else if (address && line === `n->${address}`) peers.add(pid);
  }
  return [...peers];
}

export const FROM_A_CHAT = 'flockwork does not run inside a chat of the app. Open a terminal window of your own.';
const UNKNOWN = 'The app could not find out which process called it, so it opened nothing. Try again.';

// Why this process may not open a chat, or null. engine: everything below it is the app's.
export function refusalFor(caller: number, all: Proc[], engine: number): string | null {
  const byPid = new Map(all.map((p) => [p.pid, p]));
  const isBelow = (pid: number): boolean => {
    const seen = new Set<number>();
    for (let p = byPid.get(pid); p && !seen.has(p.pid); p = byPid.get(p.ppid)) {
      if (p.pid === engine) return true;
      seen.add(p.pid);
    }
    return false;
  };
  const me = byPid.get(caller);
  if (!me || !byPid.has(engine)) return UNKNOWN;
  if (isBelow(caller)) return FROM_A_CHAT;
  if (!me.tty) return 'flockwork needs a terminal window.';
  // The app itself may have been started from the user's own terminal.
  const own = byPid.get(engine)!.tty;
  return me.tty !== own && all.some((p) => p.tty === me.tty && isBelow(p.pid)) ? FROM_A_CHAT : null;
}

export async function callerRefusal(socket: Socket): Promise<string | null> {
  const callers = await peersOf(socket);
  if (!callers.length) return UNKNOWN;
  const all = await listProcesses();
  return callers.map((pid) => refusalFor(pid, all, process.pid)).find((why) => why) ?? null;
}

/* ---------- the companion of a chat in the user's own terminal ---------- */

// Whose screen it says it shows must run below itself. What it is allowed to be else is as above: no chat of the app, and in a terminal.
export function refusalToShow(caller: number, holder: number, all: Proc[], engine: number): string | null {
  const above = new Map(all.map((p) => [p.pid, p.ppid]));
  const seen = new Set<number>();
  let pid = above.get(holder);
  while (pid && pid !== caller && !seen.has(pid)) {
    seen.add(pid);
    pid = above.get(pid);
  }
  return pid === caller ? refusalFor(caller, all, engine) : 'That process does not run in this terminal.';
}

export async function showRefusal(socket: Socket, holder: number): Promise<string | null> {
  const callers = await peersOf(socket);
  if (callers.length !== 1) return UNKNOWN;
  return refusalToShow(callers[0]!, holder, await listProcesses(), process.pid);
}

/* ---------- `flockwork unheard`: which chat calls? ---------- */

// This one a chat runs in its own shell, and it gets only what is of itself. So here the chat must be found, and nothing that the caller says counts:
// from the process at the other end up, the first CLI is its. One that no session of a chat on the map is known to run in ends the search: a CLI
// that a chat started is not that chat. So does the app itself, whose own shells belong to no chat. The same limits hold as above: a chat that sets
// out to be taken for another one of the same user can write what the CLI writes of itself.
const CLIS = new Set(['claude', 'agy', 'gemini', 'codex', 'grok']);

// What is known of the CLIs that run now. Null: a session of no chat that the app shows.
export type ChatsByProcess = ReadonlyMap<number, ReadonlySet<Id | null>>;

export function chatAbove(caller: number, all: readonly Proc[], engine: number, chats: ChatsByProcess, isCli: (pid: number) => boolean): Id | null {
  const byPid = new Map(all.map((p) => [p.pid, p]));
  const seen = new Set<number>();
  for (let p = byPid.get(caller); p && p.pid > 1 && p.pid !== engine && !seen.has(p.pid); p = byPid.get(p.ppid)) {
    const its = chats.get(p.pid);
    if (its) return its.size === 1 ? [...its][0]! : null;
    if (isCli(p.pid)) return null;
    seen.add(p.pid);
  }
  return null;
}

// The chat in whose shell this caller runs. Null: none, or nobody can tell.
export async function callerChat(socket: Socket, chatsIn: (processes: readonly Process[]) => Promise<ChatsByProcess>): Promise<Id | null> {
  const callers = await peersOf(socket);
  if (!callers.length) return null;
  const all = await listProcesses();
  const [chats, names] = await Promise.all([chatsIn(all), run('/bin/ps', ['-A', '-o', 'pid=,comm='])]);
  const clis = new Set(names.split('\n').flatMap((l) => ((m) => (m && CLIS.has(path.basename(m[2]!)) ? [Number(m[1])] : []))(/^\s*(\d+)\s+(.*?)\s*$/.exec(l))));
  if (!names) return null;
  const found = new Set(callers.map((pid) => chatAbove(pid, all, process.pid, chats, (p) => clis.has(p))));
  return found.size === 1 ? [...found][0]! : null;
}
