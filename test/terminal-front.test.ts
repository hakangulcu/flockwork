// The small `claude` in front of the CLI and its companion, in a real shell on a real pseudo-terminal, with a stand-in for the CLI and one
// for the app behind the door. A running turn of the user hangs on them: with them his terminal must be as without them.
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { IPty } from 'node-pty';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { loadPty } from '../src/engine/adapters/pty-screen.js';
import { frontDir, writeFront } from '../src/main/terminal-front.js';
import { WATCHING, doorDir, doorPath, lineReader, type FromCompanion } from '../src/shared/orch.js';

const root = path.resolve(import.meta.dirname, '..');
let built: string;
let dir: string;
let terminal: IPty;
let shown: string;
let from: number; // what was waited for already
let app: net.Server | null;
let calls: { socket: net.Socket; got: FromCompanion[] }[];

// It draws what it is told by its keys, and switches its terminal as the CLIs do.
const FAKE = `#!${process.execPath}
const { stdin, stdout } = process;
const on = () => { stdin.setRawMode(true); stdout.write('\\x1b[?1004h\\x1b[?2004h'); };
const off = () => { stdout.write('\\x1b[?1004l\\x1b[?2004l'); stdin.setRawMode(false); };
require('fs').writeFileSync(process.env.HOME + '/told', JSON.stringify({ name: process.argv[1].split('/').pop(), args: process.argv.slice(2), ran: process.env.FLOCKWORK_RAN ?? null, node: process.env.NODE_OPTIONS ?? null, electron: process.env.ELECTRON_RUN_AS_NODE ?? null, parent: process.ppid }));
if (!stdin.isTTY || !stdout.isTTY || process.argv.includes('-p') || process.argv[2] === 'mcp') { console.log('ALONE'); process.exit(0); }
on();
stdout.write('READY ' + stdout.columns + 'x' + stdout.rows + '\\n');
stdout.on('resize', () => stdout.write('SIZE ' + stdout.columns + 'x' + stdout.rows + '\\n'));
process.on('SIGTERM', () => { off(); process.exit(143); });
process.on('SIGINT', () => stdout.write('HEARD\\n'));
process.on('SIGCONT', () => { on(); stdout._refreshSize(); stdout.write('AWAKE ' + stdout.columns + 'x' + stdout.rows + '\\n'); });
stdin.on('data', (d) => {
  const keys = d.toString('latin1');
  if (keys === '\\x1a' || keys === '\\x1b[122;5u') { stdout.write('ASLEEP\\n'); off(); process.kill(process.pid, 'SIGSTOP'); }
  else if (keys[0] === 'q') { off(); process.exitCode = Number(keys.slice(1)); stdin.destroy(); }
  else if (keys[0] === 'b') { for (let i = 0; i < 4000; i++) stdout.write(i + ' \\u015f\\u{1f600}\\u4e2d '.repeat(10) + '\\n'); stdout.write('DRAWN\\n'); }
  else if (keys[0] === 'x') process.kill(process.pid, 'SIGKILL');
  else stdout.write('KEYS ' + d.toString('hex') + '\\n');
});
`;

beforeAll(() => {
  built = path.join(realpathSync(mkdtempSync(path.join(os.tmpdir(), 'front-built-'))), 'dist');
  execFileSync(process.execPath, [path.join(root, 'node_modules/typescript/bin/tsc'), '-p', root, '--outDir', built]);
});
afterAll(() => rmSync(path.dirname(built), { recursive: true, force: true }));
beforeEach(() => {
  dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'front run-')));
  mkdirSync(path.join(dir, 'cli'));
  for (const name of ['claude', 'agy']) writeFileSync(path.join(dir, 'cli', name), FAKE, { mode: 0o755 });
  writeFront({ binary: process.execPath, dataDir: path.join(dir, 'data') }, built);
  mkdirSync(doorDir(path.join(dir, 'data')), { recursive: true });
  [app, calls] = [null, []];
});
afterEach(() => {
  terminal.kill('SIGKILL');
  for (const { socket } of calls) socket.destroy();
  app?.close();
  rmSync(dir, { recursive: true, force: true });
});

const until = async (what: string, test: () => unknown) => {
  for (const end = Date.now() + 15_000; !test(); await new Promise((r) => setTimeout(r, 5))) if (Date.now() > end) throw new Error(`Timed out waiting for ${what}: ${JSON.stringify(shown.slice(-1500))}`);
};
const see = async (what: string) => {
  await until(what, () => shown.includes(what, from));
  from = shown.indexOf(what, from) + what.length;
};
// The user's shell, with job control. alone: without the folder in front.
async function shell(alone = false, env: Record<string, string> = {}): Promise<void> {
  [shown, from] = ['', 0];
  const PATH = [...(alone ? [] : [frontDir(path.join(dir, 'data'))]), path.join(dir, 'cli'), '/usr/bin:/bin:/usr/sbin:/sbin'].join(':');
  terminal = loadPty().spawn('/bin/zsh', ['-f', '-i'], { cols: 90, rows: 30, cwd: dir, env: { PATH, HOME: dir, TERM: 'xterm-256color', PS1: '%# ', PROMPT_SP: '', ...env } });
  terminal.onData((d) => (shown += d));
  await see('% ');
}
const enter = (line: string) => terminal.write(`${line}\r`);
async function says(command: string): Promise<string> {
  const mark = Math.random().toString(36).slice(2);
  enter(`${command} > '${dir}/${mark}.part'; mv '${dir}/${mark}.part' '${dir}/${mark}'`);
  await until(command, () => existsSync(path.join(dir, mark)));
  return readFileSync(path.join(dir, mark), 'utf8').trim();
}
async function open(): Promise<void> {
  app = net.createServer((socket) => {
    const call = { socket, got: [] as FromCompanion[] };
    calls.push(call);
    const read = lineReader((l) => {
      call.got.push(JSON.parse(l));
      if (call.got.length === 1) socket.write(`${JSON.stringify(WATCHING)}\n`);
    }, () => Infinity);
    socket.on('data', (d) => read(String(d))).on('error', () => {});
  });
  await new Promise<void>((r) => app!.listen(doorPath(path.join(dir, 'data')), r));
}
const drawn = (call: (typeof calls)[number]) => Buffer.concat(call.got.flatMap((m) => (m.type === 'data' ? [Buffer.from(m.data, 'base64')] : []))).toString();
const told = () => JSON.parse(readFileSync(path.join(dir, 'told'), 'utf8')) as { name: string; args: string[]; ran: string | null; node: string | null; electron: string | null; parent: number };
type Proc = { pid: number; ppid: number; command: string };
const processes = (): Proc[] =>
  execFileSync('/bin/ps', ['-A', '-ww', '-o', 'pid=,ppid=,command='], { encoding: 'utf8', maxBuffer: 1e8 }).split('\n').flatMap((l) => {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l);
    return m ? [{ pid: Number(m[1]), ppid: Number(m[2]), command: m[3]! }] : [];
  });
const companion = () => processes().find((p) => p.command.startsWith(process.execPath) && p.command.includes('companion.cjs') && p.command.includes(dir));

it('his terminal gets the same bytes as without it, and the app the same with their sizes; the keys go to the CLI alone', async () => {
  const turn = async () => {
    enter('claude "a b" \'\'');
    await see('READY 90x30');
    if (app) await until('the app', () => calls[0]?.got.some((m) => m.type === 'data'));
    const start = shown.lastIndexOf('\x1b[?1004h', from);
    terminal.write('\x03\xe9'); // as bytes: Ctrl+C is the CLI's too
    await see('KEYS ');
    terminal.write('b');
    await see('DRAWN\r\n');
    terminal.resize(70, 20);
    await see('SIZE 70x20\r\n');
    const end = from;
    enter('q7');
    await see('% '); // what is typed before goes to the CLI
    expect(await says('echo $?')).toBe('7');
    return shown.slice(start, end);
  };
  await shell(true);
  const alone = await turn();
  expect(told()).toMatchObject({ args: ['a b', ''] });
  terminal.kill('SIGKILL');
  await open();
  await shell(false, { NODE_OPTIONS: '--no-warnings' });
  const before = await says('stty -a');
  const withIt = await turn();
  const lines = (text: string) => text.replace(/\r+\n/g, '\n'); // macOS itself writes a line end twice now and then, when much comes at once
  expect(lines(withIt)).toBe(lines(alone));
  expect(told()).toEqual(expect.objectContaining({ args: ['a b', ''], ran: null, node: '--no-warnings', electron: null }));
  expect((await says('stty -a')).replace(/.*\n/, '')).toBe(before.replace(/.*\n/, ''));
  const [{ got }] = calls as [(typeof calls)[number]];
  expect(got.slice(0, 2)).toEqual([{ type: 'shows', form: 1, pid: expect.any(Number) }, { type: 'size', cols: 90, rows: 30 }]);
  const text = drawn(calls[0]!);
  expect(text.startsWith(withIt)).toBe(true);
  expect(got.filter((m) => m.type === 'size').at(-1)).toEqual({ type: 'size', cols: 70, rows: 20 });
});

it.each([
  ['Ctrl+Z', '\x1a'],
  ['its newer key code', '\x1b[122;5u'],
])('%s gives the shell back and fg the chat, again and again; the app hears of it', async (_, key) => {
  await open();
  await shell();
  enter('claude');
  await see('READY');
  await until('the app', () => calls[0]?.got.some((m) => m.type === 'data'));
  for (let i = 0; i < 2; i++) {
    terminal.write(key);
    await see('ASLEEP');
    await see('suspended');
    await see('% ');
    await until('the app', () => calls[0]!.got.at(-1)?.type === 'suspended');
    expect(calls[0]!.got.at(-1)).toEqual({ type: 'suspended', on: true });
    expect(await says('echo hello')).toBe('hello');
    if (i) terminal.resize(60, 15);
    enter('fg');
    await see(i ? 'AWAKE 60x15' : 'AWAKE 90x30');
    terminal.write('k');
    await see('KEYS 6b');
  }
  expect(calls[0]!.got).toContainEqual({ type: 'suspended', on: false });
});

it('the app goes in the middle of what is drawn, and comes back to the whole picture', async () => {
  await open();
  await shell();
  enter('claude');
  await see('READY');
  await until('the app', () => calls[0]?.got.some((m) => m.type === 'data'));
  terminal.write('b');
  await until('some of it', () => drawn(calls[0]!).length > 10_000);
  calls[0]!.socket.destroy();
  app!.close();
  rmSync(doorPath(path.join(dir, 'data')), { force: true });
  await see('DRAWN');
  terminal.write('k');
  await see('KEYS 6b\r\n');
  await open();
  await until('the app', () => calls.length === 2 && drawn(calls[1]!).endsWith('KEYS 6b\r\n'));
  const all = drawn(calls[1]!);
  if (calls[1]!.got.some((m) => m.type === 'gap')) expect(shown).toContain(all.slice(-900_000));
  else expect(shown).toContain(all);
  // An app that says no, or something that it does not know, changes nothing.
  calls[1]!.socket.end('what?\n');
  await until('the next call', () => calls.length === 3);
  terminal.write('k');
  await see('KEYS 6b');
});

it('the companion is killed: the CLI ends with it, and the terminal is mended', async () => {
  await shell();
  const before = await says('stty -a');
  enter('claude');
  await see('READY');
  const { pid } = companion()!;
  const cli = processes().find((p) => p.command === `${process.execPath} ${path.join(dir, 'cli', 'claude')}`)!;
  process.kill(pid, 'SIGKILL');
  await see('\x1b[?1004l');
  await see('\x1b[?2004l');
  await see('% ');
  expect(await says('echo $?')).toBe('137');
  expect(await says('stty -a')).toBe(before);
  await until('its end', () => !processes().some((p) => p.pid === cli.pid));
});

it('hands a signal on, and the way the CLI ended', async () => {
  await shell();
  enter('claude');
  await see('READY');
  process.kill(companion()!.ppid, 'SIGTERM');
  await see('% ');
  expect(await says('echo $?')).toBe('143');
  enter('claude');
  await see('READY');
  terminal.write('x');
  await see('\x1b[?2004l'); // killed, it could not do that itself
  await see('% ');
  expect(await says('echo $?')).toBe('137');
});

it('steps aside where nobody would see a chat, in a chat, and when anything of it is missing', async () => {
  await shell();
  const data = path.join(dir, 'data', 'terminal');
  const [folder] = readdirSync(data).filter((f) => f.startsWith('companion-'));
  const file = path.join(data, folder!, 'companion.cjs');
  const alone = async (command: string) => {
    rmSync(path.join(dir, 'told'), { force: true });
    enter(command);
    await until(command, () => existsSync(path.join(dir, 'told')) && readFileSync(path.join(dir, 'told'), 'utf8').endsWith('}'));
    const parent = processes().find((p) => p.pid === told().parent);
    const is = !parent?.command.startsWith('/bin/dash'); // what holds it in the companion
    if (!/\| cat|-p| mcp|</.test(command)) {
      await see('READY');
      terminal.write('q0');
      await see('\x1b[?2004l');
      await see('% ');
    }
    await says('true');
    from = shown.length;
    return is;
  };
  for (const command of ['claude', 'claude fix', 'claude "mcp list is slow"', 'claude --model opus -c', 'claude -- --version', 'agy fix']) expect(await alone(command), command).toBe(false);
  for (const command of ['claude -p hi', 'claude mcp list', 'claude | cat', 'claude </dev/null', 'claude 2>/dev/null', 'claude --model opus doctor', 'agy models', 'CLAUDECODE=1 claude', 'ORCHESTRATOR_CHAT=1 claude', 'ANTIGRAVITY_CONVERSATION_ID=x agy']) expect(await alone(command), command).toBe(true);
  // Its own code is broken, then gone; then what runs it is.
  chmodSync(file, 0o600);
  writeFileSync(file, 'throw new Error("broken")');
  expect(await alone('claude fix')).toBe(true);
  expect(told().args).toEqual(['fix']);
  rmSync(file);
  expect(await alone('claude')).toBe(true);
  writeFront({ binary: '/usr/bin/false', dataDir: path.join(dir, 'data') }, built);
  expect(await alone('claude')).toBe(true);
  expect(shown).not.toContain('broken');
});

it.each([
  ['is gone', 'mkdir x; cd x; rmdir ../x'],
  ['cannot be reached', 'mkdir -p z/y; cd z/y; chmod 000 ..'],
])('the CLI starts, and once, in a folder that %s', async (_, line) => {
  await shell();
  enter(`${line}; claude fix`);
  await see('READY');
  expect(told().args).toEqual(['fix']);
  terminal.write('q3');
  await see('% ');
  expect(await says('echo $?')).toBe('3');
  expect(shown.split('READY')).toHaveLength(2);
  chmodSync(existsSync(path.join(dir, 'z')) ? path.join(dir, 'z') : dir, 0o700);
});

it('stopped, and spoken to from the shell, it has its keys again after fg', async () => {
  await shell();
  enter('claude');
  await see('READY');
  terminal.write('\x1a');
  await see('suspended');
  await see('% ');
  enter('kill -INT %1');
  await see('HEARD');
  enter('fg');
  await see('running');
  terminal.write('k');
  await see('KEYS 6b');
  process.kill(-companion()!.ppid, 'SIGSTOP');
  await see('suspended');
  await see('% ');
  enter('fg');
  await see('AWAKE');
  terminal.write('\x03');
  await see('KEYS 03');
});

it('two of them, and a script of the same name that looks for the CLI itself, end at the CLI', async () => {
  const other = path.join(dir, 'other');
  writeFront({ binary: process.execPath, dataDir: other }, built);
  const wrapper = path.join(dir, 'wrapper');
  mkdirSync(wrapper);
  writeFileSync(path.join(wrapper, 'claude'), `#!/bin/bash\nIFS=:\nfor d in $PATH; do [ "$d" != '${wrapper}' ] && [ -x "$d/claude" ] && exec "$d/claude" "$@"; done\n`, { mode: 0o755 });
  await shell();
  enter(`PATH='${frontDir(other)}:${wrapper}':$PATH; claude fix`);
  await see('READY');
  expect(told()).toMatchObject({ args: ['fix'] });
});

it('scripts in front of the CLI run as often as without it, and what a chat runs is what it called', async () => {
  const front = (name: string, text: string) => {
    mkdirSync(path.join(dir, name));
    writeFileSync(path.join(dir, name, 'claude'), `#!/bin/bash\n${text}\n`, { mode: 0o755 });
    return path.join(dir, name);
  };
  const next = (own: string) => `IFS=:; for d in $PATH; do [ "$d" != "${own}" ] && [ -x "$d/claude" ] && exec "$d/claude" --${path.basename(own)} "$@"; done`;
  const out = front('out', `own="${dir}/out:"; PATH=\${PATH//"$own"/}; exec claude --out "$@"`);
  const [one, two] = ['one', 'two'].map((n) => front(n, next(path.join(dir, n)))) as [string, string];
  const chat = front('chat', `if [ "$CLAUDECODE" ]; then exec '${dir}/cli/claude' --chat "$@"; fi\nexport CLAUDECODE=1; "$@"`);
  await shell();
  const run = async (dirs: string[], line: string) => {
    rmSync(path.join(dir, 'told'), { force: true });
    enter(`PATH='${[frontDir(path.join(dir, 'data')), ...dirs, path.join(dir, 'cli')].join(':')}':/usr/bin:/bin; ${line}`);
    await until(line, () => existsSync(path.join(dir, 'told')) && readFileSync(path.join(dir, 'told'), 'utf8').endsWith('}'));
    const { name, args } = told();
    if (!args.includes('-p')) {
      await see('READY');
      expect(processes().filter((p) => p.command.startsWith(process.execPath) && p.command.includes('companion.cjs') && p.command.includes(dir))).toHaveLength(1);
      terminal.write('q0');
    }
    await see('% ');
    await says('true');
    from = shown.length;
    return [name, ...args];
  };
  expect(await run([out], 'claude fix')).toEqual(['claude', '--out', 'fix']);
  expect(await run([one, two], 'claude fix')).toEqual(['claude', '--two', '--one', 'fix']);
  expect(await run([chat], 'claude agy -p hi')).toEqual(['agy', '-p', 'hi']);
  expect(await run([chat], 'claude claude -p hi')).toEqual(['claude', '--chat', '-p', 'hi']);
});

it('writes nothing of the chat to the disk', async () => {
  await shell();
  enter('claude "a secret order"');
  await see('READY');
  terminal.write('secret keys');
  await see('KEYS ');
  const files = readdirSync(path.join(dir, 'data'), { recursive: true, withFileTypes: true }).filter((f) => f.isFile());
  for (const f of files) expect(readFileSync(path.join(f.parentPath, f.name)).includes('secret')).toBe(false);
});
