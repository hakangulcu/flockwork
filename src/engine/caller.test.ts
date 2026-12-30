import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { FROM_A_CHAT, callerChat, callerRefusal, chatAbove, refusalFor, refusalToShow, type ChatsByProcess, type Proc } from './caller.js';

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

it('lets a companion show only what runs below itself, in a terminal of the user', () => {
  // A front (32) in the user's terminal, its companion (33), the holder (34) and the CLI (35) on a terminal of its own.
  const mac = [...all, p(32, 31, 'ttys002'), p(33, 32, 'ttys002'), p(34, 33, 'ttys003'), p(35, 34, 'ttys003'), p(22, 21, 'ttys001'), p(23, 22, 'ttys004'), p(42, 1), p(43, 42)];
  expect([refusalToShow(33, 34, mac, ENGINE), refusalToShow(33, 35, mac, ENGINE)]).toEqual([null, null]);
  for (const [caller, holder] of [[33, 33], [33, 31], [33, 23], [33, 99], [31, 1]] as const) expect(refusalToShow(caller, holder, mac, ENGINE), `${holder}`).toContain('does not run in this terminal');
  expect(refusalToShow(22, 23, mac, ENGINE)).toBe(FROM_A_CHAT);
  expect(refusalToShow(42, 43, mac, ENGINE)).toContain('terminal window');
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

it('finds the chat in whose shell a command runs, and in doubt none', () => {
  // The Claude app (50) with two chats, one of which started a CLI of its own (61) and one that the app does not know (64); and a chat of the app.
  const mac = [...all, p(50, 1), p(51, 50), p(52, 51), p(53, 52), p(55, 50), p(56, 55), p(60, 51), p(61, 60), p(62, 61), p(63, 51), p(64, 63), p(65, 64), p(22, 21, 'ttys001'), p(15, ENGINE), p(16, 15)];
  const chats: ChatsByProcess = new Map([[20, new Set(['own'])], [51, new Set(['lead'])], [55, new Set(['other'])], [61, new Set(['started'])]]);
  const of = (pid: number, known = chats) => chatAbove(pid, mac, ENGINE, known, (x) => [20, 51, 55, 61, 64].includes(x));
  expect([53, 52, 56, 22, 62].map((pid) => of(pid))).toEqual(['lead', 'lead', 'other', 'own', 'started']);
  expect(of(65)).toBeNull(); // below the lead, but in a CLI of which nobody knows whose it is
  expect([31, 50, 16, 99].map((pid) => of(pid))).toEqual([null, null, null, null]); // the user's terminal, the Claude app, a shell of the app, one that is gone
  expect(of(53, new Map([[51, new Set(['lead', 'other'])]]))).toBeNull();
  expect(of(53, new Map([[51, new Set([null])]]))).toBeNull(); // a session that the app does not show
  // The app was itself started by a chat: what the app runs is none of that chat's.
  expect(chatAbove(16, mac.map((x) => (x.pid === 9 ? p(9, 52) : x)), ENGINE, chats, () => false)).toBeNull();
});

it('finds the chat of a real process, and none through a CLI that it started', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'orch-chat-'));
  const file = path.join(dir, 's');
  const server = net.createServer().listen(file);
  await once(server, 'listening');
  symlinkSync(process.execPath, path.join(dir, 'claude'));
  const calls = `require('net').connect(${JSON.stringify(file)}).resume()`;
  const below = `require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(calls)}], { stdio: 'inherit' })`;
  try {
    for (const [cli, chat] of [[process.execPath, 'lead'], [path.join(dir, 'claude'), null]] as const) {
      const shell = spawn('/bin/sh', ['-c', `'${cli}' -e "$BELOW"; true`], { env: { ...process.env, BELOW: below.replace('process.execPath', JSON.stringify(process.execPath)) }, detached: true });
      const [socket] = (await once(server, 'connection')) as [net.Socket];
      expect(await callerChat(socket, async () => new Map([[shell.pid!, new Set(['lead'])]]))).toBe(chat);
      socket.destroy();
      process.kill(-shell.pid!);
    }
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
