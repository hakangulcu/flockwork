import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { loadAccountEntries } from '../../src/engine/accounts.js';
import { acquireLock, cleanEnv } from '../../src/engine/lifecycle.js';
import { launchEngine } from '../../src/main/engine.js';
import { openLog } from '../../src/main/log.js';
import type { Account, AppState, WindowCommandBody } from '../../src/shared/protocol.js';
import { makeRepo } from './harness.js';

const tmp = (): string => mkdtempSync(path.join(os.tmpdir(), 'orchestrator-life-'));

describe('the data folder lock', () => {
  it('is held by a live engine, and taken over from a dead one or a reused pid', async () => {
    const dir = tmp();
    const first = acquireLock(dir);
    expect(first.ok).toBe(true);
    const second = acquireLock(dir);
    expect(second).toMatchObject({ ok: false, holder: { pid: process.pid } });
    if (first.ok) first.release();
    const third = acquireLock(dir);
    expect(third.ok).toBe(true);
    if (third.ok) third.release();

    const dead = spawn(process.execPath, ['-e', '']);
    await new Promise((r) => dead.on('exit', r));
    writeFileSync(path.join(dir, 'engine.lock'), JSON.stringify({ pid: dead.pid, startedAt: new Date().toISOString() }));
    expect(acquireLock(dir).ok).toBe(true);

    // A live pid that started long after the lock was written is another program now.
    writeFileSync(path.join(dir, 'engine.lock'), JSON.stringify({ pid: process.pid, startedAt: '2001-01-01T00:00:00.000Z' }));
    expect(acquireLock(dir).ok).toBe(true);

    // Also on a Mac set to Turkish, where ps writes its dates in Turkish.
    const { LC_ALL } = process.env;
    process.env.LC_ALL = 'tr_TR.UTF-8';
    try {
      writeFileSync(path.join(dir, 'engine.lock'), JSON.stringify({ pid: process.pid, startedAt: '2001-01-01T00:00:00.000Z' }));
      expect(acquireLock(dir).ok).toBe(true);
    } finally {
      if (LC_ALL === undefined) delete process.env.LC_ALL;
      else process.env.LC_ALL = LC_ALL;
    }
    rmSync(dir, { recursive: true, force: true });
  });
});

describe('the environment chats inherit', () => {
  it("does not carry ELECTRON_RUN_AS_NODE, a parent Claude Code session's variables, nor the folder in front of the user's CLIs", () => {
    const front = tmp();
    writeFileSync(path.join(front, '.flockwork'), '');
    const env: NodeJS.ProcessEnv = {
      ELECTRON_RUN_AS_NODE: '1',
      PATH: `${front}:/usr/bin`,
      CLAUDECODE: '1',
      CLAUDE_CODE_ENTRYPOINT: 'cli',
      CLAUDE_CODE_USER_EMAIL: 'someone@example.com',
      CLAUDE_CONFIG_DIR: '/x',
    };
    cleanEnv(env);
    expect(env).toEqual({ PATH: '/usr/bin', CLAUDE_CONFIG_DIR: '/x' });
  });
});

describe('the engine process', () => {
  const root = path.resolve(import.meta.dirname, '../..');
  const build = tmp();
  const main = path.join(build, 'engine', 'main.js');
  const home = tmp();
  const started: ChildProcess[] = [];

  beforeAll(() => {
    execFileSync(path.join(root, 'node_modules', '.bin', 'tsc'), ['-p', path.join(root, 'tsconfig.json'), '--outDir', build], { cwd: root });
    for (const name of ['package.json', 'node_modules']) symlinkSync(path.join(root, name), path.join(build, name));
    mkdirSync(path.join(home, '.claude'), { recursive: true });
  });
  afterAll(() => {
    for (const p of started) if (p.exitCode === null) p.kill('SIGKILL');
    for (const dir of [home, build]) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); // a killed process may still be writing
  });

  const run = (dataDir: string, stdin: 'pipe' | 'ignore') => {
    const p = spawn(process.execPath, [main], {
      // Without the real CLIs: the engine would start them, and they write into this home after it has ended.
      env: { ...process.env, PATH: '/usr/bin:/bin', HOME: home, ORCHESTRATOR_DATA_DIR: dataDir },
      stdio: [stdin, 'pipe', 'pipe'],
    });
    started.push(p);
    let stderr = '';
    p.stderr!.on('data', (d) => (stderr += String(d)));
    const lines: string[] = [];
    readline.createInterface({ input: p.stdout! }).on('line', (l) => lines.push(l));
    const exited = new Promise<number | null>((r) => p.on('exit', (code) => r(code)));
    const ready = new Promise<string>((resolve, reject) => {
      readline.createInterface({ input: p.stdout! }).once('line', resolve);
      p.on('exit', () => reject(new Error(`exited before ready: ${stderr}`)));
    });
    ready.catch(() => {}); // a test that expects no ready line does not wait for it
    return { p, ready, exited, stderr: () => stderr, lines };
  };
  const within = <T>(promise: Promise<T>, ms: number): Promise<T | 'timeout'> =>
    Promise.race([promise, new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), ms))]);

  it('one engine per data folder, and the engine exits when the app that started it goes away, and writes that into the log itself', async () => {
    const dataDir = tmp();
    const first = run(dataDir, 'pipe');
    expect(JSON.parse(await first.ready)).toMatchObject({ type: 'ready' });

    // Named from where it starts, the folder is still the same one for a CLI that runs in a project.
    const second = run(path.relative(process.cwd(), dataDir), 'pipe');
    expect(await within(second.exited, 45_000)).toBe(1);
    expect(second.lines).toEqual([]);
    expect(second.stderr()).toContain(`already running on ${dataDir} `);

    first.p.stderr!.destroy(); // nobody reads what it says any more
    first.p.stdin!.end();
    expect(await within(first.exited, 45_000)).toBe(0);
    const log = readFileSync(path.join(dataDir, 'logs', 'orchestrator.log'), 'utf8').trim().split('\n');
    expect(log.map((l) => l.slice(31))).toEqual(['[engine] the app closed its pipe: shutting down', '[engine] ended: the app closed its pipe']);
    expect(existsSync(path.join(dataDir, 'engine.lock'))).toBe(false);
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  // Ctrl+C, or a terminal that closes, reaches the whole process group of the app. The app asks before it ends anything.
  it.each(['SIGINT', 'SIGHUP'] as const)('a %s from the terminal leaves the engine to the app, and it still never outlives the app', async (signal) => {
    const dataDir = tmp();
    const file = path.join(dataDir, 'app.mjs');
    writeFileSync(
      file,
      `import { launchEngine } from ${JSON.stringify(path.join(build, 'main', 'engine.js'))};
       process.on('${signal}', () => {}); // its question is open
       const engine = launchEngine({ enginePath: ${JSON.stringify(main)}, allowedOrigins: [], log: () => {} });
       await engine.ready;
       console.log(engine.pid);`,
    );
    const app = spawn(process.execPath, [file], { env: { ...process.env, PATH: '/usr/bin:/bin', HOME: home, ORCHESTRATOR_DATA_DIR: dataDir }, detached: true, stdio: ['ignore', 'pipe', 'inherit'] });
    started.push(app);
    const engine = Number(await new Promise<string>((r) => readline.createInterface({ input: app.stdout! }).once('line', r)));
    const alive = () => {
      try {
        return process.kill(engine, 0);
      } catch {
        return false;
      }
    };
    process.kill(-app.pid!, signal);
    await new Promise((r) => setTimeout(r, 1_000));
    expect([app.exitCode, app.signalCode, alive()]).toEqual([null, null, true]);
    app.kill('SIGKILL');
    for (const end = Date.now() + 45_000; alive() && Date.now() < end; ) await new Promise((r) => setTimeout(r, 50));
    expect(alive()).toBe(false);
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('says which line of a broken accounts.json it cannot read, as the last line it writes', async () => {
    const dataDir = tmp();
    const file = path.join(dataDir, 'accounts.json');
    writeFileSync(file, '[null]');
    expect(() => loadAccountEntries(dataDir, home, '')).toThrow(`${file}: entry 0 needs a name and a provider`);
    for (const [text, line] of [
      ['[\n  { "name": "Claude", "provider": "claude" },\n]\n', 3], // a comma too many
      ['[\n  { "name": "Claude" "provider": "claude" }\n]\n', 2],
      ['[\n  { "name": "Claude", "provider": "claude" }\n', 2], // not closed
    ] as const) {
      writeFileSync(file, text);
      const engine = run(dataDir, 'ignore');
      expect(await within(engine.exited, 45_000)).toBe(1);
      const last = engine.stderr().trim().split('\n').at(-1);
      expect(last).toBe(`[engine] ${file} is not valid JSON: look at line ${line}. Correct it, or move the file away and the app writes a new one.`);
      expect(readFileSync(file, 'utf8')).toBe(text);
    }
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('Rescan finds a CLI in a folder that the shell knows only since the app was started, as after installing Homebrew', async () => {
    const own = tmp();
    const engine = spawn(process.execPath, [main], {
      env: { PATH: '/usr/bin:/bin', HOME: own, SHELL: '/bin/zsh', ORCHESTRATOR_DATA_DIR: path.join(own, 'data') },
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    started.push(engine);
    const { port, token } = JSON.parse(await new Promise<string>((r) => engine.stdout!.once('data', (d) => r(String(d)))));
    const bin = path.join(own, 'homebrew', 'bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\necho \'{"loggedIn":false}\'\n', { mode: 0o755 });
    writeFileSync(path.join(own, '.zprofile'), `echo Welcome\nexport PATH="${bin}:$PATH"\n`);
    const ws = new WebSocket(`ws://127.0.0.1:${port}/?token=${token}`);
    const found = new Promise<Account[]>((resolve) =>
      ws.on('message', (d) => {
        const event = JSON.parse(String(d));
        if (event.id === 'r1') resolve(event.data);
      }),
    );
    ws.on('open', () => ws.send(JSON.stringify({ type: 'rescan_accounts', id: 'r1' })));
    expect(await within(found, 45_000)).toMatchObject([{ name: 'Claude', installed: true }]);
    ws.close();
    engine.stdin!.end();
    await new Promise((r) => engine.once('exit', r));
    rmSync(own, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('run from a terminal (stdin not a pipe), it keeps running until a signal; no other user of the Mac can open its folder', async () => {
    const dataDir = tmp();
    chmodSync(dataDir, 0o755); // as an earlier version made it
    const engine = run(dataDir, 'ignore');
    await engine.ready;
    expect(statSync(dataDir).mode & 0o777).toBe(0o700);
    expect(await within(engine.exited, 500)).toBe('timeout');
    engine.p.kill('SIGTERM');
    expect(await within(engine.exited, 45_000)).toBe(0);
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('leaves a log that names the kind of fault of a CLI, and none of its words: not the message, the command, a token or the environment', async () => {
    const root = tmp();
    const bin = path.join(root, 'bin');
    mkdirSync(bin);
    // A `claude` that works on its first message and asks for a permission, then quotes all it knows to stderr and fails.
    writeFileSync(
      path.join(bin, 'claude'),
      `#!${process.execPath}
const args = process.argv.slice(2);
if (args.includes('--version')) return console.log('9.9.9 (Claude Code)');
const out = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
let message;
require('readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line);
  if (m.type === 'control_request') out({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: {} } });
  if (m.type === 'user') {
    message = JSON.stringify(m.message);
    for (let i = 0; i < 26; i++) {
      out({ type: 'assistant', message: { id: 'a' + i, model: 'claude-x', content: [{ type: 'tool_use', id: 't' + i, name: 'Read', input: { file_path: '/x/' + i } }] } });
      out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't' + i, content: 'line ' + i }] } });
    }
    out({ type: 'control_request', request_id: 'r1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'cat the-wage-list.csv' } } });
  }
  if (m.type !== 'control_response') return;
  const config = args.find((a) => a.endsWith('.json'));
  console.error('cannot go on after', message, message.replace(/[^ -~]/g, (c) => '\\\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')), 'and cat the-wage-list.csv');
  console.error(require('fs').readFileSync(config, 'utf8'), JSON.stringify({ env: { MY_SETTING: process.env.MY_SETTING } }));
  console.error("error: unknown option '--settings'");
  process.exitCode = 7;
  process.stdin.destroy();
}).on('close', () => process.exit());
`,
      { mode: 0o755 },
    );
    const dataDir = path.join(root, 'data');
    const write = openLog(path.join(dataDir, 'logs'), { print: () => {} });
    const engine = launchEngine({
      enginePath: main,
      allowedOrigins: [],
      env: { PATH: `${bin}:/usr/bin:/bin`, HOME: home, ORCHESTRATOR_DATA_DIR: dataDir, MY_SETTING: 'violet' },
      log: write,
    });
    const log = () => readFileSync(path.join(dataDir, 'logs', 'orchestrator.log'), 'utf8');
    const until = async <T>(what: string, get: () => T | null | undefined | false): Promise<T> => {
      for (const end = Date.now() + 45_000; Date.now() < end; await new Promise((r) => setTimeout(r, 20))) {
        const value = get();
        if (value) return value;
      }
      throw new Error(`Timed out waiting for ${what}:\n${log()}`);
    };
    try {
      const { port, token } = await engine.ready;
      write(`what the window said: ws://127.0.0.1:${port}/?token=${token}`);
      const ws = new WebSocket(`ws://127.0.0.1:${port}/?token=${token}`);
      const events: any[] = [];
      ws.on('message', (data) => events.push(JSON.parse(String(data))));
      let n = 0;
      const cmd = async (body: WindowCommandBody): Promise<any> => {
        const id = String(++n);
        ws.send(JSON.stringify({ id, ...body }));
        const reply = await until(body.type, () => events.find((e) => e.type === 'reply' && e.id === id));
        expect(reply).toMatchObject({ ok: true });
        return reply.data;
      };
      const { accounts } = (await until('the snapshot', () => events.find((e) => e.type === 'snapshot'))).state as AppState;
      await cmd({ type: 'set_own_screen', provider: 'claude', on: false });
      await until('the account', () => log().includes('CLI version'));
      const project = await cmd({ type: 'create_project', name: 'Demo', repoPath: makeRepo(root).repo, baseBranch: 'main' });
      await cmd({ type: 'trust_project', projectId: project.id, on: true });
      const said = 'Our plan for spring:\nsell the "Zebra" unit to Alba, ve maaşını düşür';
      const chat = await cmd({
        type: 'open_chat', projectId: project.id, taskId: null, parentId: null, name: 'Helper', accountId: accounts[0]!.id, model: 'sonnet', effort: null, permissionMode: 'manual', firstMessage: said,
      });
      const asked = await until('the request', () => events.find((e) => e.type === 'transcript' && e.event.item.type === 'permission_request'));
      const key = /Bearer (\w+)/.exec(execFileSync('grep', ['-rhoE', 'Bearer [0-9a-f]+', path.join(dataDir, 'chat-configs')], { encoding: 'utf8' }))![1]!;
      await cmd({ type: 'answer_permission', chatId: chat.id, requestId: asked.event.item.requestId, allow: true });
      await until('the crash', () => log().includes('its CLI ended'));
      ws.close();

      const text = log();
      expect(text).toMatch(/\[engine\] Claude: CLI version 9\.9\.9 \(untested\)/);
      expect(text).toMatch(/chat \w{8} \(claude, Claude\) started: CLI 9\.9\.9, project \w{8}, without a screen, new/);
      expect(text).toMatch(/asks for permission: Bash \(request r1\)/);
      expect(text).toMatch(/request r1 was allowed/);
      expect(text).toMatch(/its CLI ended \(code 7\), not asked for: it does not know the option --settings \(the text is in the chat\)/);
      for (const secret of ['Helper', 'Demo', 'spring', 'Zebra', 'Alba', 'maa', 'wage', token, key, 'violet']) expect(text.replaceAll(path.basename(root), '')).not.toContain(secret); // that name is random
    } finally {
      await engine.stop();
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
});
