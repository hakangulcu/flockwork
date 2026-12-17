// Starts the engine as a child process of the app, with the app's own Node (no separate install),
// and stops it gently when the app quits.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { PROTOCOL_VERSION, type EngineReady } from '../shared/protocol.js';

export interface EngineHandle {
  readonly ready: EngineReady;
  readonly pid: number | undefined;
  stop(timeoutMs?: number): Promise<void>; // SIGTERM, then SIGKILL if it does not exit in time
  onExit(listener: (code: number | null, signal: NodeJS.Signals | null) => void): void;
}

export interface StartOptions {
  enginePath: string;
  allowedOrigins: string[];
  execPath?: string; // default: this process's binary (Electron, run as Node)
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  log?: (line: string) => void;
}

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
    throw new Error(`The engine speaks protocol ${String(r.protocolVersion)}, the window speaks ${PROTOCOL_VERSION}.`);
  }
  return r as EngineReady;
}

export function startEngine(options: StartOptions): Promise<EngineHandle> {
  const log = options.log ?? ((line: string) => console.log(`[engine] ${line}`));
  const child = spawn(options.execPath ?? process.execPath, [options.enginePath], {
    env: {
      ...process.env,
      ...options.env,
      ELECTRON_RUN_AS_NODE: '1',
      ORCHESTRATOR_ALLOWED_ORIGINS: options.allowedOrigins.join(','),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let exited = false;
  const exitListeners: ((code: number | null, signal: NodeJS.Signals | null) => void)[] = [];
  const exitedPromise = new Promise<void>((resolve) => {
    child.once('exit', (code, signal) => {
      exited = true;
      for (const l of exitListeners) l(code, signal);
      resolve();
    });
  });
  createInterface({ input: child.stderr }).on('line', (line) => log(line));

  return new Promise((resolve, reject) => {
    let settled = false;
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (!exited) child.kill('SIGKILL');
      reject(error);
    };
    const timer = setTimeout(() => fail(new Error('The engine did not report ready in time.')), options.timeoutMs ?? 15_000);
    child.once('error', (e) => fail(e));
    child.once('exit', (code, signal) => fail(new Error(`The engine exited before it was ready (${signal ?? `code ${code}`}).`)));
    const lines = createInterface({ input: child.stdout });
    lines.on('line', (line) => {
      if (settled) return log(line);
      let ready: EngineReady;
      try {
        ready = parseReady(line);
      } catch (e) {
        return fail(e instanceof Error ? e : new Error(String(e)));
      }
      settled = true;
      clearTimeout(timer);
      resolve({
        ready,
        pid: child.pid,
        onExit: (listener) => {
          exitListeners.push(listener);
        },
        stop: async (timeoutMs = 10_000) => {
          if (exited) return;
          child.kill('SIGTERM');
          const late = setTimeout(() => !exited && child.kill('SIGKILL'), timeoutMs);
          await exitedPromise;
          clearTimeout(late);
        },
      });
    });
  });
}
