// Whose number is it? A child that leads a group of its own is signalled by its number, and on a busy Mac a number goes round
// within hours: once the child has ended and nobody is left in its group, another program can have it. Every signal to a
// group goes through here, so that none reaches a program that the app did not start.

import { execFile } from 'node:child_process';

// In the environment of all that the engine starts: the engine's pid. It tells the next engine what this one left running.
export const ENGINE_MARK = 'ORCHESTRATOR_ENGINE';

export interface Leader {
  readonly pid?: number | undefined;
  readonly exitCode?: number | null;
  readonly signalCode?: NodeJS.Signals | null;
  once?(event: 'exit', listener: () => void): unknown;
}

const LOOK_MS = 200;
const left = new WeakMap<Leader, Promise<void>>(); // it has ended, and its group was looked at ever since
const empty = new WeakSet<Leader>(); // and nobody was left in it
const watched = new WeakMap<Leader, Promise<void>>();

export const hasEnded = (child: Leader): boolean => (child.exitCode ?? null) !== null || (child.signalCode ?? null) !== null;

// Signals the child's group. False when nobody got it: the group is empty, or its number may belong to others by now. While
// one of the group lives, the system gives its number to nobody else.
export function signalGroup(child: Leader, signal: NodeJS.Signals | 0): boolean {
  if (!child.pid || empty.has(child) || (hasEnded(child) && !left.has(child))) return false;
  try {
    process.kill(-child.pid, signal);
    return true;
  } catch {
    if (hasEnded(child)) empty.add(child);
    return false;
  }
}

// The child has ended just now. Resolves when its group is empty: what it started can outlive it.
export function leaderEnded(child: Leader): Promise<void> {
  const known = left.get(child);
  if (known) return known;
  let done!: () => void;
  const gone = new Promise<void>((resolve) => (done = resolve));
  left.set(child, gone);
  const look = (): void => (signalGroup(child, 0) ? void setTimeout(look, LOOK_MS).unref() : done());
  look();
  return gone;
}

// To be called while the child runs, best where it is started: one whose end nobody saw is never signalled after it.
export function watchGroup(child: Leader): Promise<void> {
  let gone = watched.get(child);
  if (!gone) watched.set(child, (gone = new Promise((resolve) => child.once?.('exit', () => resolve(leaderEnded(child))))));
  return gone;
}

const ps = (args: string[]): Promise<string> =>
  new Promise((resolve) => execFile('/bin/ps', args, { timeout: 10_000, maxBuffer: 64 * 1024 * 1024 }, (_err, stdout) => resolve(String(stdout ?? ''))));

// Did that engine start one of this group? Only its mark says so. macOS shows the environment of the user's programs, but not
// of its own (sh, sleep): then nothing is proven. An environment holds secrets: it is only searched, never kept or logged.
export async function startedBy(enginePid: number, group: number): Promise<boolean> {
  const members = (await ps(['-A', '-o', 'pid=,pgid='])).split('\n').flatMap((line) => {
    const [pid, pgid] = line.trim().split(/\s+/).map(Number);
    return pid && pgid === group ? [pid] : [];
  });
  if (!members.length) return false;
  return new RegExp(`\\s${ENGINE_MARK}=${enginePid}(\\s|$)`).test(await ps(['-E', '-ww', '-o', 'command=', '-p', members.join(',')]));
}
