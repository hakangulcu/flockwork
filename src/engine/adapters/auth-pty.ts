// Running a CLI's own sign-in (in a PTY) and status/sign-out commands without leaking URLs or tokens.
// Output from sign-in holds one-time browser URLs and codes: it is never logged, stored, or put into errors.

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { killTree } from './common.js';
import { PtyScreen, loadPty } from './pty-screen.js';
import type { AuthProcess } from './types.js';

const DEFAULT_SIZE = { cols: 100, rows: 24 };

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
      if (pid) {
        try {
          // node-pty runs the child as its own session/process-group leader; SIGTERM to the group ends it cleanly.
          await killTree({ pid }, 1_000);
        } catch {
          try {
            process.kill(-pid, 'SIGTERM');
          } catch {
            // already gone
          }
          try {
            pty.kill();
          } catch {
            // already gone
          }
        }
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

// Runs a short auth status/logout command without putting raw stdout/stderr into an Error message.
export function runAuthCommand(
  command: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs?: number; signal?: AbortSignal },
): Promise<AuthCommandResult> {
  return new Promise((resolve) => {
    execFile(
      command,
      args,
      {
        cwd: options.cwd,
        env: options.env,
        timeout: options.timeoutMs ?? 15_000,
        maxBuffer: 1024 * 1024,
        signal: options.signal,
      },
      (error, stdout, stderr) => {
        if (!error) {
          resolve({ stdout: String(stdout), stderr: String(stderr), code: 0, timedOut: false });
          return;
        }
        const err = error as NodeJS.ErrnoException & { killed?: boolean; code?: number | string };
        const numericCode = typeof err.code === 'number' ? err.code : null;
        const timedOut = !!err.killed || err.name === 'AbortError' || err.code === 'ABORT_ERR';
        const spawnError = typeof err.code === 'string' && err.code !== 'ABORT_ERR' ? err : undefined;
        resolve({ stdout: String(stdout ?? ''), stderr: String(stderr ?? ''), code: numericCode, timedOut, spawnError });
      },
    );
  });
}
