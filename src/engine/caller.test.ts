import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { FROM_A_CHAT, callerRefusal, refusalFor, type Proc } from './caller.js';

const p = (pid: number, ppid: number, tty: string | null = null): Proc => ({ pid, ppid, tty });
const ENGINE = 10;
// The app, a chat's CLI on its own terminal with a shell below it, and the user's terminal window with a shell.
const all = [p(1, 0), p(9, 1), p(ENGINE, 9), p(20, ENGINE, 'ttys001'), p(21, 20, 'ttys001'), p(30, 1, 'ttys002'), p(31, 30, 'ttys002')];

it('lets a terminal of the user call, and nothing that a chat started', () => {
  expect(refusalFor(31, all, ENGINE)).toBeNull();
  expect(refusalFor(21, all, ENGINE)).toBe(FROM_A_CHAT);
  expect(refusalFor(40, [...all, p(40, 1, 'ttys001')], ENGINE)).toBe(FROM_A_CHAT); // its parents are gone, its terminal tells
  expect(refusalFor(41, [...all, p(41, 1)], ENGINE)).toContain('terminal window');
  expect(refusalFor(99, all, ENGINE)).toContain('could not find out'); // gone already
});

it('lets the terminal call that the app itself was started from', () => {
  const dev = [p(1, 0), p(30, 1, 'ttys002'), p(ENGINE, 30, 'ttys002'), p(31, 30, 'ttys002'), p(20, ENGINE, 'ttys002')];
  expect(refusalFor(31, dev, ENGINE)).toBeNull();
  expect(refusalFor(20, dev, ENGINE)).toBe(FROM_A_CHAT);
});

it('finds the real process behind a connection', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'orch-caller-'));
  const file = path.join(dir, 's');
  const server = net.createServer().listen(file);
  await once(server, 'listening');
  const child = spawn(process.execPath, ['-e', `require('net').connect(${JSON.stringify(file)}).resume()`]);
  try {
    const [socket] = (await once(server, 'connection')) as [net.Socket];
    expect(await callerRefusal(socket)).toBe(FROM_A_CHAT); // it runs below this process, as a chat's commands do below the engine
    socket.destroy();
  } finally {
    child.kill();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
