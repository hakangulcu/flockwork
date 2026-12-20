// The real `orch` command in a real pseudo-terminal, with a stand-in for the app behind the door. Whatever ends it, the
// shell that follows must find its terminal as it was.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { IPty } from 'node-pty';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { loadPty } from '../src/engine/adapters/pty-screen.js';
import { doorDir, doorPath, lineReader, type FromDoor, type ToDoor } from '../src/shared/orch.js';

const root = path.resolve(import.meta.dirname, '..');
let built: string;
let dir: string;
let server: net.Server | null;
let app: net.Socket | null;
let got: ToDoor[];
let terminal: IPty;
let shown: string;

beforeAll(() => {
  built = mkdtempSync(path.join(os.tmpdir(), 'orch-built-'));
  execFileSync(process.execPath, [path.join(root, 'node_modules/typescript/bin/tsc'), '-p', root, '--outDir', built]);
  writeFileSync(path.join(built, 'package.json'), '{"type":"module"}');
});
afterAll(() => rmSync(built, { recursive: true, force: true }));
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'orch-run-'));
  [server, app, got, shown] = [null, null, [], ''];
});
afterEach(() => {
  terminal.kill();
  app?.destroy();
  server?.close();
  rmSync(dir, { recursive: true, force: true });
});

const until = async (what: string, test: () => unknown) => {
  for (const end = Date.now() + 12_000; !test(); ) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}: ${JSON.stringify([shown, got])}`);
    await new Promise((r) => setTimeout(r, 10));
  }
};
const tell = (m: FromDoor) => app!.write(`${JSON.stringify(m)}\n`);

async function listen(): Promise<void> {
  mkdirSync(doorDir(dir));
  server = net.createServer((s) => {
    app = s;
    const read = lineReader((l) => got.push(JSON.parse(l)), () => Infinity);
    s.on('data', (d) => read(String(d))).on('error', () => {});
  });
  await new Promise<void>((r) => server!.listen(doorPath(dir), r));
}

// A shell that runs it, and then tells how it found the terminal.
function run(args = 'claude', env: Record<string, string> = {}): void {
  const script = `stty -g > '${dir}/before'; '${process.execPath}' '${built}/orch/main.js' ${args}; echo "CODE $?"; stty -g > '${dir}/after'; echo DONE`;
  terminal = loadPty().spawn('/bin/sh', ['-c', script], {
    cols: 80,
    rows: 24,
    cwd: dir,
    env: { PATH: process.env.PATH!, HOME: dir, ORCHESTRATOR_DATA_DIR: dir, NODE_PATH: path.join(root, 'node_modules'), ...env },
  });
  terminal.onData((d) => (shown += d));
}
const pid = () => Number(execFileSync('/bin/ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8' }).split('\n').map((l) => l.trim().split(/\s+/)).find(([, parent]) => parent === String(terminal.pid))![0]);

async function open(): Promise<void> {
  await listen();
  run();
  await until('its start', () => got.length);
  expect(got[0]).toMatchObject({ type: 'start', cli: 'claude', cols: 80, rows: 24 });
  tell({ type: 'opened', text: 'opened it' });
  tell({ type: 'screen', data: '\x1b[?1049h\x1b[?1000h\x1b[?1006h\x1b[?2004h\x1b[?25l\x1b[Hthe picture', start: { cols: 80, rows: 24 } });
  await until('the picture', () => shown.includes('the picture') && got.some((m) => m.type === 'size'));
}
const code = () => Number(/CODE (\d+)/.exec(shown)?.[1]);

it.each<[string, () => unknown, number, string]>([
  ['the CLI ends', () => tell({ type: 'end', ok: true, text: 'it ended' }), 0, 'it ended'],
  ['Ctrl+\\', () => terminal.write('\x1c'), 0, 'It goes on in the app'],
  ['the app is killed', () => app!.destroy(), 1, 'Lost the connection'],
  ['SIGTERM', () => process.kill(pid(), 'SIGTERM'), 143, ''],
  ['SIGHUP', () => process.kill(pid(), 'SIGHUP'), 129, ''],
  ['an error of its own', () => app!.write('not json\n'), 1, 'an error of its own'],
])('gives the terminal back after: %s', async (_, how, exit, says) => {
  await open();
  const from = shown.length;
  how();
  await until('the shell', () => shown.includes('DONE'));
  const end = shown.slice(from);
  expect(code()).toBe(exit);
  for (const off of ['\x1b[?1049l', '\x1b[?1000l', '\x1b[?1006l', '\x1b[?2004l', '\x1b[?1004l', '\x1b[?25h']) expect(end).toContain(off);
  expect(end.slice(end.lastIndexOf('\x1b[?1049l'))).toContain(says); // on the main screen
  expect(readFileSync(path.join(dir, 'after'), 'utf8')).toBe(readFileSync(path.join(dir, 'before'), 'utf8'));
});

it('sends keys, the size and the focus; Ctrl+C and Esc are for the CLI', async () => {
  await open();
  terminal.write('a\x03ş');
  await until('the keys', () => got.some((m) => m.type === 'keys'));
  terminal.write('\x1b');
  await until('Esc', () => got.some((m) => m.type === 'keys' && m.data.includes('\x1b')));
  expect(got.flatMap((m) => (m.type === 'keys' ? [m.data] : [])).join('')).toBe('a\x03ş\x1b');
  terminal.write('\x1b[I');
  await until('the focus', () => got.some((m) => m.type === 'focus'));
  terminal.resize(70, 20);
  await until('the size', () => got.some((m) => m.type === 'size' && m.cols === 70 && m.rows === 20));
});

it('asks before it adds a project: Enter is yes, anything else opens nothing', async () => {
  await listen();
  run();
  await until('its start', () => got.length);
  tell({ type: 'ask_project', folder: '/x/re\x1b[2Jpo' });
  await until('the question', () => shown.includes('as a project? [Y/n]'));
  expect(shown).not.toContain('\x1b[2J');
  terminal.write('\r');
  await until('the answer', () => got.some((m) => m.type === 'add_project'));
  app!.destroy();
  await until('the shell', () => shown.includes('DONE'));
  [got, shown] = [[], ''];
  run();
  await until('its start', () => got.length);
  tell({ type: 'ask_project', folder: '/x/repo' });
  await until('the question', () => shown.includes('[Y/n]'));
  terminal.write('n\r');
  await until('the shell', () => shown.includes('DONE'));
  expect(shown).toContain('Nothing was opened.');
  expect(code()).toBe(1);
  expect(got.some((m) => m.type === 'add_project')).toBe(false);
});

it.each([
  ['the app is not open', 'agy', {}, 'Orchestrator is not open. Start it, or run `agy` as usual.'],
  ['it runs in a chat of the app', 'claude', { ORCHESTRATOR_CHAT: '1' }, 'orch does not run inside a chat of the app.'],
  ['a flag is not its own', 'claude --resume', {}, 'orch claude does not take --resume.'],
])('ends with a line and code 1 when %s', async (_, args, env, says) => {
  run(args, env);
  await until('the shell', () => shown.includes('DONE'));
  expect(shown).toContain(says);
  expect(code()).toBe(1);
});
