// Small helpers shared by the Claude and Gemini adapters.

import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chatGitConfig } from '../git-config.js';
import { hasEnded, signalGroup, watchGroup, type Leader } from './own-group.js';
import type { ChatProcessEvent } from './types.js';
import { shorten } from '../../shared/checks.js';
import { IMAGE_MAX_BYTES, megabytes, type Effort } from '../../shared/protocol.js';
import { cutTo } from '../../shared/text.js';

const END_BYTES = 64 * 1024;

// Is all of this copy in the original? A session's file only grows at its end, so then the copy is how the original begins:
// its last bytes stand at the same place there. In doubt no, and an empty copy shows nothing.
export function hasAllOf(original: string, copy: string): boolean {
  try {
    const { size } = fs.statSync(copy);
    const length = Math.min(size, END_BYTES);
    if (!length || fs.statSync(original).size < size) return false;
    const end = (file: string): Buffer => {
      const fd = fs.openSync(file, 'r');
      try {
        const bytes = Buffer.alloc(length);
        if (fs.readSync(fd, bytes, 0, length, size - length) !== length) throw new Error('It was cut meanwhile.');
        return bytes;
      } finally {
        fs.closeSync(fd);
      }
    };
    return end(original).equals(end(copy));
  } catch {
    return false;
  }
}

// Delivers chat events to listeners. Events raised before anyone listens are kept and handed
// to the first listener, so the core never misses the 'session' event that comes right after start().
export class EventHub {
  private readonly listeners = new Set<(event: ChatProcessEvent) => void>();
  private backlog: ChatProcessEvent[] | null = [];

  emit(event: ChatProcessEvent): void {
    if (this.backlog) {
      this.backlog.push(event);
      return;
    }
    for (const listener of [...this.listeners]) {
      try {
        listener(event);
      } catch {
        // A listener's own error must not break the stream for the others.
      }
    }
  }

  on(listener: (event: ChatProcessEvent) => void): () => void {
    this.listeners.add(listener);
    const backlog = this.backlog;
    if (backlog) {
      this.backlog = null;
      for (const event of backlog) this.emit(event);
    }
    return () => {
      this.listeners.delete(listener);
    };
  }
}

export function expandHome(p: string, home: string = os.homedir()): string {
  if (p === '~') return home;
  if (p.startsWith('~/')) return path.join(home, p.slice(2));
  return p;
}

// Resolves symlinks and exact on-disk letter case (realpathSync.native on macOS APFS).
// When the target does not exist yet, resolves its parent so /var vs /private/var and parent case match.
export function realPath(p: string): string {
  try {
    return fs.realpathSync.native(p);
  } catch {
    const parent = path.dirname(p);
    if (parent !== p) {
      try {
        return path.join(fs.realpathSync.native(parent), path.basename(p));
      } catch {
        // fall through
      }
    }
    return p;
  }
}

// Drops the variables a parent Claude Code session sets (CLAUDECODE, CLAUDE_CODE_*): a chat or probe started from an
// engine that runs inside one would otherwise take that session's settings. CLAUDE_CONFIG_DIR is the account's, kept.
export function dropClaudeCodeVars(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  for (const key of Object.keys(env)) if (key === 'CLAUDECODE' || key.startsWith('CLAUDE_CODE_')) delete env[key];
  return env;
}

// A copy of the engine's environment for a chat or probe.
export function chatEnv(): NodeJS.ProcessEnv {
  return dropClaudeCodeVars({ ...process.env, ...chatGitConfig(process.env) });
}

// The CLI's own calls to the app (hooks, MCP) never go through the user's proxy, which would get the chat's secret. Programs read
// one name or the other. Only when there is one: with no_proxy set, Python no longer looks at the proxy in the settings of macOS.
export function pastProxy(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  if (Object.keys(env).some((name) => /^(https?|all)_proxy$/i.test(name) && env[name])) {
    const direct = (own: string | undefined) => (own?.trim() === '*' ? own : [own, '127.0.0.1', 'localhost'].filter(Boolean).join(','));
    [env.no_proxy, env.NO_PROXY] = [direct(env.no_proxy || env.NO_PROXY), direct(env.NO_PROXY || env.no_proxy)];
  }
  return env;
}

// Where a CLI is: its path as given (when it holds a slash), else on PATH, else where its own installer puts it
// (~/.local/bin, for claude and agy). Null when it is not there or cannot be run.
export function findCli(command: string, home: string = os.homedir(), pathEnv: string = process.env.PATH ?? ''): string | null {
  const candidates = command.includes('/')
    ? [command]
    : [...pathEnv.split(path.delimiter).filter(Boolean).map((dir) => path.join(dir, command)), path.join(home, '.local', 'bin', command)];
  for (const candidate of candidates) {
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {
      // keep looking
    }
  }
  return null;
}

// Runs a short CLI command and returns its stdout. Rejects on a non-zero exit, abort or timeout.
// Uses a detached process group and waits for the child to exit on abort/timeout so no CLI lingers after rejection.
export function runCommand(
  command: string,
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number; signal?: AbortSignal; input?: string; own?: Set<number> } = {}, // own: its number is in there while it runs
): Promise<string> {
  if (options.signal?.aborted) {
    return Promise.reject(new Error(`${path.basename(command)} ${args.join(' ')} failed: aborted`));
  }
  const timeoutMs = options.timeoutMs ?? 30_000;
  const maxBuffer = 4 * 1024 * 1024;
  return new Promise((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    let stopping = false;
    let failReason: string | null = null;

    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: [options.input !== undefined ? 'pipe' : 'ignore', 'pipe', 'pipe'],
      detached: true,
    });
    void watchGroup(child);
    if (child.pid) options.own?.add(child.pid);
    if (options.input !== undefined) {
      child.stdin?.on('error', () => {});
      child.stdin?.end(options.input);
    }

    const done = (error: Error | null) => {
      if (settled) return;
      settled = true;
      if (child.pid) options.own?.delete(child.pid);
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      if (error) reject(error);
      else resolve(stdout);
    };

    const stop = (reason: string) => {
      if (stopping || settled) return;
      stopping = true;
      failReason = reason;
      void killTree(child, 500).finally(() => {
        try {
          child.stdout?.destroy();
          child.stderr?.destroy();
        } catch {
          // ignore
        }
        done(new Error(`${path.basename(command)} ${args.join(' ')} failed: ${stderr || stdout || reason}`));
      });
    };

    const onAbort = () => stop('aborted');
    options.signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => stop('timed out'), timeoutMs);
    timer.unref();

    child.stdout?.on('data', (chunk: Buffer) => {
      if (stdout.length < maxBuffer) stdout += chunk.toString('utf8', 0, maxBuffer - stdout.length);
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderr.length < maxBuffer) stderr += chunk.toString('utf8', 0, maxBuffer - stderr.length);
    });
    child.once('error', (error) => done(new Error(`${path.basename(command)} ${args.join(' ')} failed: ${stderr || stdout || error.message}`)));
    child.once('close', (code) => {
      if (failReason || code !== 0) {
        done(new Error(`${path.basename(command)} ${args.join(' ')} failed: ${stderr || stdout || failReason || `exit ${code ?? 'unknown'}`}`));
      } else {
        done(null);
      }
    });
  });
}

// A new empty folder for a CLI run that must not touch any project (probes, listings).
export async function withEmptyDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'orchestrator-'));
  try {
    return await fn(dir);
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
}

// Removes the folder of a CLI that has ended. What the CLI started may still write there: then it is tried again for a
// moment, and never an error, since the news that the CLI has ended comes after it.
export function removeDir(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    fs.rm(dir, { recursive: true, force: true, maxRetries: 5 }, () => {}); // a chat's that still stays goes at the next start of the app
  }
}

// One line of JSON; null for anything else.
export function parseLine(line: string): Record<string, any> | null {
  try {
    const value = JSON.parse(line);
    return value && typeof value === 'object' ? value : null;
  } catch {
    return null;
  }
}

export function parseVersion(text: string): string | null {
  return /(\d+\.\d+\.\d+)/.exec(text)?.[1] ?? null;
}

// The last lines of a child's stderr, kept for the crash message.
export class StderrTail {
  private text = '';
  push(chunk: Buffer | string): void {
    this.text = (this.text + chunk.toString()).slice(-4000);
  }
  get value(): string {
    return this.text.trim().split('\n').slice(-5).join('\n');
  }
}

export function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

// The CLI and everything below it. Claude Code runs each Bash command in its own process group, so the CLI's group alone
// misses them; and once the CLI is gone its commands cannot be found any more.
interface Tree {
  send(signal: NodeJS.Signals): void;
  gone(ms: number): Promise<void>; // waits until none of it is left, at most this long
}

// After SIGKILL: a process the system cannot end must not hold its chat for good.
const KILLED_WAIT_MS = 1_000;

let nextGroups: Promise<string> | null = null; // it has not begun
let lastGroups: Promise<string> = Promise.resolve('');

// Every process with its parent and its group, from a ps that begins after the call. One at a time, and one for all who ask
// while it runs: when the app stops, every chat asks.
function groupsNow(): Promise<string> {
  nextGroups ??= lastGroups = lastGroups.then(() => {
    nextGroups = null;
    return new Promise((resolve) => {
      try {
        execFile('ps', ['-A', '-o', 'pid=,ppid=,pgid='], (err, stdout) => resolve(err ? '' : stdout));
      } catch {
        resolve('');
      }
    });
  });
  return nextGroups;
}

// From one `ps` listing: signals go to the CLI's group and to every group led by one of its descendants (any other
// descendant by pid), never to a group whose leader is not the CLI or below it. What is in the CLI's group counts as below
// it: the CLI itself, or the shell of a user's command, may have ended before what it started.
async function processTree(child: Leader & { pid: number }): Promise<Tree> {
  const root = child.pid;
  const listing = await groupsNow();
  const below = new Map<number, { pid: number; pgid: number }[]>();
  const add = (parent: number, p: { pid: number; pgid: number }) => below.set(parent, [...(below.get(parent) ?? []), p]);
  for (const line of listing.split('\n')) {
    const [pid, ppid, pgid] = line.trim().split(/\s+/).map(Number);
    if (!pid || !ppid || !pgid) continue;
    add(ppid, { pid, pgid });
    if (pgid === root && pid !== root && ppid !== root) add(root, { pid, pgid });
  }
  const tree = new Map<number, number>(); // pid -> pgid, the CLI's descendants
  for (let todo = [root]; todo.length; ) {
    const next: number[] = [];
    for (const p of todo) for (const c of below.get(p) ?? []) if (!tree.has(c.pid)) (tree.set(c.pid, c.pgid), next.push(c.pid));
    todo = next;
  }
  const groups = new Set([root, ...[...tree.values()].filter((g) => tree.has(g))]);
  const loners = [...tree].filter(([, g]) => !groups.has(g)).map(([p]) => p);
  const pids = [root, ...tree.keys()];
  // Who was not there once gets no signal any more: the number may go to others.
  const targets = new Set([...groups].map((g) => -g).concat(loners));
  const send = (signal: NodeJS.Signals | 0): void => {
    for (const t of targets) if (!(t === -root ? signalGroup(child, signal) : trySignal(t, signal))) targets.delete(t);
  };
  return {
    send,
    async gone(ms) {
      for (const until = Date.now() + ms; send(0), Date.now() < until && pids.some(isPidAlive); ) await new Promise((r) => setTimeout(r, 20));
    },
  };
}

const INTERRUPT_WAIT_MS = 500;

// What ending a CLI needs of it: a ChildProcess has it.
export interface Stoppable {
  readonly pid?: number | undefined;
  readonly exitCode: number | null;
  readonly signalCode: NodeJS.Signals | null;
  readonly stdin: { end(): void } | null;
  once(event: 'exit', listener: () => void): unknown;
}

// Ends a CLI started with `detached: true`, and everything it runs: `interrupt` ends its turn and the command in it, then
// its stdin closes and it may end by itself; after graceMs killTree ends it. What it leaves running is killed too.
export async function stopProcess(child: Stoppable, graceMs: number, interrupt?: () => Promise<unknown>): Promise<void> {
  if (!child.pid) return;
  const running = child.exitCode === null && child.signalCode === null;
  if (running) void watchGroup(child);
  else if (!signalGroup(child, 0)) return;
  const exited = running ? new Promise<void>((resolve) => child.once('exit', () => resolve())) : Promise.resolve();
  const within = (ms: number, what: Promise<unknown>): Promise<unknown> => {
    let timer: NodeJS.Timeout | undefined;
    return Promise.race([what, exited, new Promise((resolve) => (timer = setTimeout(resolve, ms)))]).finally(() => clearTimeout(timer));
  };
  const tree = await processTree(child as Stoppable & { pid: number });
  if (interrupt) await within(INTERRUPT_WAIT_MS, interrupt().catch(() => {}));
  child.stdin?.end();
  await within(graceMs, exited);
  if (child.exitCode === null && child.signalCode === null) {
    await killTree(child);
    await exited;
  }
  tree.send('SIGKILL');
  await tree.gone(KILLED_WAIT_MS);
}

// Ends a CLI that does not stop, and everything below it: SIGTERM, then SIGKILL after graceMs unless all are gone. Resolves
// when all have ended.
export async function killTree(child: Leader, graceMs = 1_000): Promise<void> {
  if (!child.pid || (hasEnded(child) && !signalGroup(child, 0))) return;
  if (!hasEnded(child)) void watchGroup(child);
  const tree = await processTree(child as Leader & { pid: number });
  tree.send('SIGTERM');
  await tree.gone(graceMs);
  tree.send('SIGKILL');
  await tree.gone(KILLED_WAIT_MS);
}

interface Asked {
  pids: Set<number>;
  times: Promise<Map<number, string>>;
}
let nextPs: Asked | null = null; // it has not begun
let lastPs: Promise<unknown> = Promise.resolve();

// When a process started, as ps prints it: with the pid it names one process, as pids are used again. The same text
// whatever the user's language and time zone. Null when there is no such process.
// One ps at a time, and one for all who ask while it runs: many CLIs can start or end at once.
export async function processStart(pid: number): Promise<string | null> {
  const next = (nextPs ??= askPs());
  next.pids.add(pid);
  return (await next.times).get(pid) ?? null;
}

function askPs(): Asked {
  const pids = new Set<number>();
  const times = lastPs.then(() => {
    nextPs = null;
    return startTimes([...pids]);
  });
  lastPs = times;
  return { pids, times };
}

function startTimes(pids: number[]): Promise<Map<number, string>> {
  return new Promise((resolve) => {
    try {
      execFile('ps', ['-o', 'pid=,lstart=', '-p', pids.join(',')], { env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' } }, (_err, stdout) =>
        resolve(new Map(String(stdout ?? '').split('\n').flatMap((line) => {
          const m = /^\s*(\d+)\s+(.*\S)/.exec(line);
          return m ? [[Number(m[1]), m[2]!]] : [];
        }))),
      );
    } catch {
      resolve(new Map());
    }
  });
}

export interface Process {
  pid: number;
  ppid: number;
  tty: string | null; // null: it has no terminal
  startedAt: string; // as processStart gives it
  command: string; // with its arguments, joined by spaces
}

// Every process on this Mac, from one call of ps. Empty when ps failed.
export function listProcesses(): Promise<Process[]> {
  return new Promise((resolve) => {
    execFile(
      '/bin/ps',
      ['-A', '-ww', '-o', 'pid=,ppid=,tty=,lstart=,command='],
      { timeout: 10_000, maxBuffer: 64 * 1024 * 1024, env: { LC_ALL: 'C', TZ: 'UTC' } },
      (_error, stdout) =>
        resolve(
          String(stdout ?? '')
            .split('\n')
            .flatMap((line) => {
              const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\w+\s+\w+\s+\d+\s+[\d:]+\s+\d+)\s*(.*)$/.exec(line);
              return m ? [{ pid: Number(m[1]), ppid: Number(m[2]), tty: m[3]!.startsWith('?') ? null : m[3]!, startedAt: m[4]!, command: m[5]! }] : [];
            }),
        ),
    );
  });
}

// The processes whose executable has a name that is this pattern. Null: pgrep failed. It ends with 1 when there is none.
export async function pidsNamed(pattern: string): Promise<number[] | null> {
  return (await pgrep(['-x', pattern]))?.map(Number) ?? null;
}

// Those whose name has this pattern in it, in any case, with the beginning of the name. Null as above.
export async function processesLike(pattern: string, command?: string): Promise<{ pid: number; name: string }[] | null> {
  return (await pgrep(['-l', '-i', pattern], command))?.map((line) => ({ pid: parseInt(line, 10), name: line.slice(line.indexOf(' ') + 1) })) ?? null;
}

function pgrep(args: string[], command = '/usr/bin/pgrep'): Promise<string[] | null> {
  return new Promise((resolve) => {
    try {
      execFile(command, ['-a', ...args], { timeout: 10_000 }, (err, stdout) => resolve(err && err.code !== 1 ? null : String(stdout).split('\n').filter(Boolean)));
    } catch {
      resolve(null);
    }
  });
}

// Is this the command line of a CLI that runs one prompt and ends (-p)? What follows the first word that is neither an
// option nor what may be an option's value is the user's text.
export function runsPrint(command: string): boolean {
  const words = command.split(/\s+/).slice(1);
  for (const [i, word] of words.entries()) {
    if (/^(-[a-z]?p|--?print|--prompt)(=|$)/.test(word)) return true;
    if (word === '--' || word === '-i' || word === '--prompt-interactive') return false;
    if (!word.startsWith('-') && !words[i - 1]?.startsWith('-')) return false;
  }
  return false;
}

function trySignal(target: number, signal: NodeJS.Signals | 0): boolean {
  try {
    return process.kill(target, signal);
  } catch {
    return false; // already gone
  }
}

export function withTimeout<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} did not answer within ${Math.round(ms / 1000)} s`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export const EFFORTS: readonly Effort[] = ['low', 'medium', 'high', 'xhigh', 'max'];

// The same level, else the nearest below it that is offered.
export function nearest(effort: Effort, offered: readonly string[]): Effort | undefined {
  return EFFORTS.slice(0, EFFORTS.indexOf(effort) + 1).reverse().find((e) => offered.includes(e));
}

// The command's name when the text is a slash command ("/compact keep the plan"), else null. A path such as
// "/Users/me/a.txt is broken" is no command. A command must reach the CLI as the whole prompt: nothing goes in
// front of it, and it is never joined with other messages.
export function slashName(text: string): string | null {
  return /^\/([A-Za-z][\w:.-]*)(?=\s|$)/.exec(text.trimStart())?.[1] ?? null;
}

// What a tool result says in place of an image the app did not keep.
export function imageNote(base64: string): string {
  const size = megabytes(Math.floor((base64.length * 3) / 4));
  return `[An image of ${size} was not kept: the app keeps PNG, JPEG, GIF and WebP images up to ${megabytes(IMAGE_MAX_BYTES)}.]`;
}

// Caps long imported text or tool output so one giant block does not bloat SQLite or the window.
export function capText(text: string, max: number): string {
  return text.length <= max ? text : `${cutTo(text, max)}\n… (truncated)`;
}

// The same for what a tool printed: its end says how it went, and so do some lines before that.
export const capOutput = (text: string, max: number): string => shorten(text, Math.round(max * 0.75), Math.round(max * 0.25), '… (truncated)');

// Truncates oversized string fields inside imported tool_call inputs (bounded depth and array length).
export function sanitizeValue(value: unknown, maxString = 4_000, depth = 0): unknown {
  if (typeof value === 'string') return value.length <= maxString ? value : `${cutTo(value, maxString)}…`;
  if (depth >= 4 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => sanitizeValue(v, maxString, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = sanitizeValue(v, maxString, depth + 1);
  return out;
}

export const SEEN_KEYS_MAX = 500;

export function lineHash(rawLine: string): string {
  return createHash('sha256').update(rawLine).digest('hex').slice(0, 16);
}

export function appendSeenKeys(prev: readonly string[], added: readonly string[]): string[] {
  if (!added.length) return [...prev];
  const combined = [...prev, ...added];
  return combined.length > SEEN_KEYS_MAX ? combined.slice(combined.length - SEEN_KEYS_MAX) : combined;
}

// Parses `lsof -n -P -w -F pn0` NUL-delimited output into the real paths that other programs hold open, each with one that does.
export function parseLsofOutput(stdout: string, ownPids: ReadonlySet<number>): Map<string, number> {
  const held = new Map<string, number>();
  let currentPid: number | null = null;
  for (const raw of stdout.split('\0')) {
    const field = raw.startsWith('\n') ? raw.slice(1) : raw;
    if (!field) continue;
    const tag = field[0];
    const value = field.slice(1);
    if (tag === 'p') {
      const pid = Number(value);
      currentPid = Number.isInteger(pid) && pid > 0 ? pid : null;
    } else if (tag === 'n' && currentPid !== null && !ownPids.has(currentPid) && value) {
      held.set(realPath(value), currentPid);
    }
  }
  return held;
}

export interface OpenFiles {
  cwd: string | null;
  files: string[];
}

// What these processes hold open, and the folder each runs in, from one read-only `lsof` call. Null when it cannot tell.
export function openFilesOf(pids: readonly number[], opts: { lsofCommand?: string; timeoutMs?: number } = {}): Promise<Map<number, OpenFiles> | null> {
  return new Promise((resolve) => {
    execFile(
      opts.lsofCommand ?? 'lsof',
      ['-n', '-P', '-w', '-F', 'pfn0', '-p', pids.join(',')],
      { timeout: opts.timeoutMs ?? 5_000, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout) => {
        // It ends with 1 when one of the processes is gone.
        if (error && (error.killed || error.signal || error.code !== 1)) return resolve(null);
        const held = new Map<number, OpenFiles>();
        let at: OpenFiles | null = null;
        let fd = '';
        for (const raw of String(stdout).split('\0')) {
          const field = raw.replace(/^\n/, '');
          const value = field.slice(1);
          if (field[0] === 'p') held.set(Number(value), (at = { cwd: null, files: [] }));
          else if (field[0] === 'f') fd = value;
          else if (field[0] === 'n' && at && fd === 'cwd') at.cwd = value;
          else if (field[0] === 'n' && at) at.files.push(value);
        }
        resolve(held);
      },
    );
  });
}

// Runs one read-only `lsof` call. Returns null when `lsof` cannot tell (missing, timed out, or errored).
export function checkOpenFilesWithLsof(
  target: { kind: 'files'; files: string[] } | { kind: 'dir'; dir: string },
  opts: { lsofCommand?: string; timeoutMs?: number; ownPids?: ReadonlySet<number> } = {},
): Promise<Map<string, number> | null> {
  const bin = opts.lsofCommand ?? 'lsof';
  const ownPids = opts.ownPids ?? new Set<number>();
  const args =
    target.kind === 'dir'
      ? ['-n', '-P', '-w', '-F', 'pn0', '+d', target.dir]
      : ['-n', '-P', '-w', '-F', 'pn0', '--', ...target.files];
  return new Promise((resolve) => {
    execFile(
      bin,
      args,
      { timeout: opts.timeoutMs ?? 5_000, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout, stderr) => {
        const out = String(stdout ?? '');
        const errText = String(stderr ?? '').trim();
        if (!error) {
          resolve(parseLsofOutput(out, ownPids));
          return;
        }
        const code = (error as NodeJS.ErrnoException & { code?: number | string }).code;
        // lsof exits 1 with empty stderr when none (or only some) of the checked files are open.
        if (error.killed || error.signal || code === 'ENOENT' || (typeof code === 'number' && code > 1)) {
          resolve(null);
          return;
        }
        if (out) {
          resolve(parseLsofOutput(out, ownPids));
          return;
        }
        if (errText) {
          resolve(null);
          return;
        }
        resolve(new Map());
      },
    );
  });
}
