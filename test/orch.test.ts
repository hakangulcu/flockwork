// The real `flockwork` command in a real pseudo-terminal, with a stand-in for the app behind the door. Whatever ends it, the
// shell that follows must find its terminal as it was.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { IDisposable, IPty } from 'node-pty';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { loadPty } from '../src/engine/adapters/pty-screen.js';
import { openApp } from '../src/orch/open-app.js';
import { doorDir, doorPath, lineReader, ORCH_VERSION, type FromDoor, type ToDoor } from '../src/shared/orch.js';

const root = path.resolve(import.meta.dirname, '..');
let built: string;
let dir: string;
let server: net.Server | null;
let app: net.Socket | null;
let got: ToDoor[];
let terminal: IPty;
let listening: IDisposable;
let shown: string;

beforeAll(() => {
  built = path.join(realpathSync(mkdtempSync(path.join(os.tmpdir(), 'orch-built-'))), 'dist'); // as in a checkout, one without the app
  execFileSync(process.execPath, [path.join(root, 'node_modules/typescript/bin/tsc'), '-p', root, '--outDir', built]);
  writeFileSync(path.join(built, 'package.json'), '{"type":"module"}');
});
afterAll(() => rmSync(path.dirname(built), { recursive: true, force: true }));
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'orch-run-'));
  [server, app, got, shown] = [null, null, [], ''];
});
afterEach(() => {
  listening.dispose(); // it may still say goodbye, while the next test runs
  terminal.kill();
  app?.destroy();
  server?.close();
  rmSync(dir, { recursive: true, force: true });
});

const until = async (what: string, test: () => unknown) => {
  for (const end = Date.now() + 45_000; !test(); ) {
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
  listening = terminal.onData((d) => (shown += d));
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

// `checked`: in place of a plain `claude`. What is on fd 3 tells the shell that a chat is open; without it the CLI starts.
const plain = (ps = '1 0 launchd') => {
  mkdirSync(path.join(dir, 'bin'));
  writeFileSync(path.join(dir, 'bin', 'ps'), `#!/bin/sh\necho "${ps}"\n`, { mode: 0o755 }); // the tests may themselves run below a CLI
  run(`checked claude "a b" 3>'${dir}/fd3' 2>'${dir}/errors'`, { PATH: `${dir}/bin:${process.env.PATH}` });
};
const told = () => readFileSync(path.join(dir, 'fd3'), 'utf8');

it('in place of a plain claude: asks first, tells the shell once the chat is open, and names the plain CLI', async () => {
  await listen();
  plain();
  await until('its question', () => got.length);
  expect(got).toEqual([expect.objectContaining({ type: 'could', cli: 'claude', message: 'a b', cwd: realpathSync(dir) })]);
  expect(told()).toBe('');
  tell({ type: 'could' });
  await until('its start', () => got.some((m) => m.type === 'start'));
  tell({ type: 'opened', text: 'It reads only.' });
  await until('the chat', () => shown.includes('It reads only. For the plain CLI: command claude'));
  expect(told()).toBe('opened');
  app!.destroy();
  await until('the shell', () => shown.includes('DONE'));
  expect(shown).toContain('Lost the connection'); // the shell drops what goes to stderr
});

// The account the CLI itself would take: the engine finds it by this folder.
it.each([
  ['claude', {}, '/.claude'],
  ['claude', { HOME: '/x/other' }, '/x/other/.claude'],
  ['claude', { HOME: '/x/other', CLAUDE_CONFIG_DIR: '/x/two' }, '/x/two'],
  ['agy', { HOME: '/x/other', CLAUDE_CONFIG_DIR: '/x/two' }, '/x/other'],
])('names the folder that %s would use with %j', async (cli, env, folder) => {
  await listen();
  run(cli, env);
  await until('its start', () => got.length);
  expect(got[0]).toMatchObject({ configDir: 'HOME' in env ? folder : dir + folder });
});

it.each<[string, () => unknown, string?]>([
  ['the app says no', () => tell({ type: 'end', ok: false, text: 'no' })],
  ['the folder is no project after all', () => (tell({ type: 'could' }), tell({ type: 'ask_project', folder: '/x' }))],
  ['the app does not answer', () => {}],
  ['a CLI above it typed it', () => tell({ type: 'could' }), 'PPID 7 /bin/zsh\n7 1 /x/agy'],
])('in place of a plain claude: is silent and opens nothing when %s', async (_, how, ps) => {
  await listen();
  plain(ps?.replace('PPID', '$PPID').replace('$PPID 7', '$(/bin/ps -o ppid= -p $PPID) 7'));
  await until('its question', () => got.length);
  how();
  await until('the shell', () => shown.includes('DONE'));
  expect(shown.replace(/CODE \d+|DONE|\s/g, '')).toBe('');
  expect(code()).toBe(1);
  expect(told()).toBe('');
  if (ps) expect(got.some((m) => m.type === 'start')).toBe(false);
});

it.each([
  ['the app is not open', 'agy', {}, 'Flockwork is not open. Run `flockwork` to open it, or run `agy` as usual.'],
  ['it runs in a chat of the app', 'claude', { ORCHESTRATOR_CHAT: '1' }, 'flockwork does not run inside a chat of the app.'],
  ['it is to open the app from a chat', '', { ORCHESTRATOR_CHAT: '1' }, 'flockwork does not run inside a chat of the app.'],
  ['it is to open the app without a terminal', '</dev/null', {}, 'flockwork needs a terminal window.'],
  ['the app was never made', '', {}, 'Run `npm run open` in '],
  ['a flag is not its own', 'claude --resume', {}, 'flockwork claude does not take --resume.'],
])('ends with a line and code 1 when %s', async (_, args, env, says) => {
  run(args, env);
  await until('the shell', () => shown.includes('DONE'));
  expect(shown).toContain(says);
  expect(code()).toBe(1);
});

// A chat runs it in the shell of its CLI: without a terminal, and with the mark of the app's own chats.
it.each<[string, string, FromDoor | null, number, string]>([
  ['the answer, in its lines', '--branch fix-a --all --branch=fix-b', { type: 'unheard', text: 'Line one\nLine\x1b[2J two' }, 0, 'Line one\nLine [2J two\n'],
  ['why there is none', '', { type: 'end', ok: false, text: 'Not known.' }, 2, 'Not known.\n'],
  ['that the app is older', '', { type: 'end', ok: false, text: 'The app did not understand the flockwork command.' }, 2, 'not of the same version'],
  ['that the app is not open', '', null, 2, 'Flockwork is not open'],
  ['what it does not take', 'fix-a', null, 2, 'takes only --branch <name>'],
])('prints for a chat %s', async (_, args, answer, exit, says) => {
  if (answer) await listen();
  run(`unheard ${args} </dev/null 2>&1 | cat > '${dir}/out'; echo "$?" > /dev/null; '${process.execPath}' '${built}/orch/main.js' unheard ${args} </dev/null >/dev/null 2>&1`, { ORCHESTRATOR_CHAT: '1' });
  for (let n = 1; answer && n < 3; n++) {
    await until(`question ${n}`, () => got.length === n);
    expect(got.at(-1)).toEqual({ type: 'unheard', version: ORCH_VERSION, branches: args ? ['fix-a', 'fix-b'] : [], all: !!args });
    tell(answer);
  }
  await until('the shell', () => shown.includes('DONE'));
  expect(readFileSync(path.join(dir, 'out'), 'utf8')).toContain(says);
  expect(code()).toBe(exit);
});

// `open` hands its own environment on to the app: ELECTRON_RUN_AS_NODE, which runs this command, would start no window.
it('opens the app of its folder on the data folder it was told, with nothing else of the terminal', () => {
  const app = path.join(dir, 'out', 'Flockwork.app');
  mkdirSync(app, { recursive: true });
  const run = vi.fn();
  expect(() => openApp(dir, '/data', run)).toThrow(`Run \`npm run open\` in ${dir}`); // it is still being made
  writeFileSync(`${app}.from`, '');
  openApp(dir, '/data', run);
  expect(run.mock.calls).toEqual([[['-n', app], { ORCHESTRATOR_DATA_DIR: '/data' }]]);
});
