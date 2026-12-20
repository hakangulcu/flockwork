// Running a CLI's own sign-in (in a PTY) and status/sign-out commands without leaking URLs or tokens.
// Output from sign-in holds one-time browser URLs and codes: it is never logged, stored, or put into errors.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isPidAlive, killTree } from './common.js';
import { PtyScreen, loadPty } from './pty-screen.js';
import type { AuthProcess } from './types.js';

const DEFAULT_SIZE = { cols: 100, rows: 24 };
const MAX_OUTPUT = 1024 * 1024;

// Ends a detached process group and any descendants: SIGTERM, grace period, then SIGKILL.
async function killGroupForReal(pid: number, graceMs: number): Promise<void> {
  try {
    await killTree({ pid }, graceMs);
    return;
  } catch {
    // Fallback when `ps` is unavailable (e.g. restricted sandbox): signal the detached process group directly.
  }
  const send = (sig: NodeJS.Signals) => {
    try {
      process.kill(-pid, sig);
    } catch {
      try {
        process.kill(pid, sig);
      } catch {
        // already gone
      }
    }
  };
  send('SIGTERM');
  for (const until = Date.now() + graceMs; Date.now() < until && isPidAlive(pid); ) {
    await new Promise((r) => setTimeout(r, 20));
  }
  send('SIGKILL');
  for (const until = Date.now() + 500; Date.now() < until && isPidAlive(pid); ) {
    await new Promise((r) => setTimeout(r, 20));
  }
}

export function startAuthPty(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  size: { cols: number; rows: number } = DEFAULT_SIZE,
): AuthProcess {
  const { spawn: spawnPty } = loadPty();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orchestrator-auth-'));
  let exited = false;
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    fs.rmSync(dir, { recursive: true, force: true });
  };

  let pty: ReturnType<typeof spawnPty>;
  try {
    pty = spawnPty(command, args, {
      name: 'xterm-256color',
      cwd: dir,
      env: {
        ...env,
        TERM: 'xterm-256color',
        COLORTERM: 'truecolor',
        LANG: process.env.LANG || 'en_US.UTF-8',
      },
      cols: Math.max(20, size.cols),
      rows: Math.max(5, size.rows),
    });
  } catch (err) {
    cleanup();
    throw err;
  }

  const screen = new PtyScreen(pty, (data) => {
    if (exited) return;
    try {
      pty.write(data);
    } catch {
      // it has just ended
    }
  });

  const done = new Promise<{ code: number | null; signal?: number }>((resolve) => {
    pty.onExit(({ exitCode, signal }) => {
      exited = true;
      cleanup();
      resolve({ code: typeof exitCode === 'number' ? exitCode : null, ...(signal ? { signal } : {}) });
    });
  });

  return {
    get pid() {
      return pty.pid ?? null;
    },
    screen,
    done,
    async cancel() {
      if (exited) return;
      const pid = pty.pid;
      if (pid) await killGroupForReal(pid, 1_000);
      try {
        if (!exited) pty.kill();
      } catch {
        // already gone
      }
      await Promise.race([done, new Promise<void>((r) => setTimeout(r, 2_000).unref())]);
    },
  };
}

export interface AuthCommandResult {
  stdout: string;
  stderr: string;
  code: number | null;
  timedOut: boolean;
  spawnError?: Error;
}

// Runs a short auth status/logout command with stdin closed immediately (so a CLI that reads stdin never hangs),
// kills the whole process group (SIGTERM -> SIGKILL) on timeout or abort, and never puts raw output into an Error.
export function runAuthCommand(
  command: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs?: number; killGraceMs?: number; signal?: AbortSignal },
): Promise<AuthCommandResult> {
  if (options.signal?.aborted) {
    return Promise.resolve({ stdout: '', stderr: '', code: null, timedOut: true });
  }
  const timeoutMs = options.timeoutMs ?? 15_000;
  const killGraceMs = options.killGraceMs ?? 500;
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    let killing = false;
    let timedOut = false;

    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });

    const finish = (res: AuthCommandResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      resolve(res);
    };

    const stop = (isTimeout: boolean) => {
      if (killing || settled) return;
      killing = true;
      if (isTimeout) timedOut = true;
      const pid = child.pid;
      void (pid ? killGroupForReal(pid, killGraceMs) : Promise.resolve()).finally(() => {
        try {
          child.stdout?.destroy();
          child.stderr?.destroy();
        } catch {
          // ignore
        }
        finish({ stdout, stderr, code: null, timedOut: true });
      });
    };

    const onAbort = () => stop(false);
    options.signal?.addEventListener('abort', onAbort, { once: true });

    const timer = setTimeout(() => stop(true), timeoutMs);
    timer.unref();

    child.stdout.on('data', (chunk: Buffer) => {
      if (stdout.length < MAX_OUTPUT) stdout += chunk.toString('utf8', 0, MAX_OUTPUT - stdout.length);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < MAX_OUTPUT) stderr += chunk.toString('utf8', 0, MAX_OUTPUT - stderr.length);
    });
    child.once('error', (err) => {
      finish({ stdout, stderr, code: null, timedOut, spawnError: err });
    });
    child.once('close', (code) => {
      finish({ stdout, stderr, code: typeof code === 'number' ? code : null, timedOut });
    });
  });
}
