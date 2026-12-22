// Starts the engine as a child process of the app, with the app's own Node (no separate install),
// and stops it gently when the app quits, in whatever phase it is.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { PROTOCOL_VERSION, type EngineReady } from '../shared/protocol.js';

export interface EngineExit {
  code: number | null;
  signal: NodeJS.Signals | null;
}

export interface EngineProcess {
  readonly pid: number | undefined;
  readonly ready: Promise<EngineReady>; // rejects if it exits or says something else first
  readonly exited: Promise<EngineExit>;
  readonly running: boolean; // false once the process has exited
  // SIGTERM, then SIGKILL if it has not exited after timeoutMs. Resolves once it has exited.
  stop(timeoutMs?: number): Promise<void>;
}

export interface LaunchOptions {
  enginePath: string;
  allowedOrigins: string[];
  execPath?: string; // default: this process's binary (Electron, run as Node)
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number; // how long to wait for the ready line
  log?: (line: string) => void;
}

// The window and the engine are not of the same build: to try again does not help.
export class OtherVersion extends Error {}

export function parseReady(line: string): EngineReady {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    throw new Error(`The engine's first line is not JSON: ${line.slice(0, 120)}`);
  }
  const r = value as Partial<EngineReady> | null;
  if (!r || r.type !== 'ready' || typeof r.port !== 'number' || typeof r.token !== 'string' || !r.token) {
    throw new Error(`The engine's first line is not a ready line: ${line.slice(0, 120)}`);
  }
  if (r.protocolVersion !== PROTOCOL_VERSION) {
    throw new OtherVersion(`The app was updated while it ran (protocol ${PROTOCOL_VERSION} is open, ${String(r.protocolVersion)} is built). Quit it and start it again; your chats are kept.`);
  }
  return r as EngineReady;
}

export function launchEngine(options: LaunchOptions): EngineProcess {
  const log = options.log ?? ((line: string) => console.log(`[engine] ${line}`));
  // stdin stays an open pipe for the app's lifetime: the engine exits when it closes,
  // so it never outlives the app, even when the app crashes. In a group of its own: Ctrl+C in the app's terminal, or
  // closing that, reaches the app alone, which asks before it stops the chats.
  const child = spawn(options.execPath ?? process.execPath, [options.enginePath], {
    env: {
      ...process.env,
      ...options.env,
      ELECTRON_RUN_AS_NODE: '1',
      ORCHESTRATOR_ALLOWED_ORIGINS: options.allowedOrigins.join(','),
    },
    stdio: ['pipe', 'pipe', 'pipe'],
    detached: true,
  });
  child.stdin.on('error', () => {}); // the engine may close it first when it exits
  let running = true;
  const exited = new Promise<EngineExit>((resolve) => {
    child.once('exit', (code, signal) => {
      running = false;
      const done = () => resolve({ code, signal });
      child.once('close', done); // once its last lines are read; not for ever, as something it started may hold the pipe
      setTimeout(done, 500);
    });
    child.once('error', () => {
      running = false;
      resolve({ code: null, signal: null });
    });
  });
  createInterface({ input: child.stderr }).on('line', (line) => log(line));

  const ready = new Promise<EngineReady>((resolve, reject) => {
    let settled = false;
    const settle = (error: Error | null, value?: EngineReady) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) {
        reject(error);
        if (running) child.kill('SIGKILL');
      } else resolve(value!);
    };
    const timer = setTimeout(() => settle(new Error('The engine did not report ready in time.')), options.timeoutMs ?? 15_000);
    child.once('error', (e) => settle(e));
    void exited.then(({ code, signal }) => settle(new Error(`The engine exited before it was ready (${signal ?? `code ${code}`}).`)));
    createInterface({ input: child.stdout }).on('line', (line) => {
      if (settled) return log(line);
      try {
        settle(null, parseReady(line));
      } catch (e) {
        settle(e instanceof Error ? e : new Error(String(e)));
      }
    });
  });
  ready.catch(() => {}); // callers that never ask must not see an unhandled rejection

  return {
    pid: child.pid,
    ready,
    exited,
    get running() {
      return running;
    },
    stop: async (timeoutMs = 10_000) => {
      if (!running) return;
      child.kill('SIGTERM');
      const late = setTimeout(() => running && child.kill('SIGKILL'), timeoutMs);
      await exited;
      clearTimeout(late);
    },
  };
}
