import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadAccountEntries } from '../../src/engine/accounts.js';
import { acquireLock, cleanEnv } from '../../src/engine/lifecycle.js';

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
  it("does not carry ELECTRON_RUN_AS_NODE, nor a parent Claude Code session's variables", () => {
    const env: NodeJS.ProcessEnv = {
      ELECTRON_RUN_AS_NODE: '1',
      PATH: '/usr/bin',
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
  const build = path.join(root, 'dist', 'test-build');
  const main = path.join(build, 'engine', 'main.js');
  const home = tmp();
  const started: ChildProcess[] = [];

  beforeAll(() => {
    execFileSync(path.join(root, 'node_modules', '.bin', 'tsc'), ['-p', path.join(root, 'tsconfig.json'), '--outDir', build], { cwd: root });
    mkdirSync(path.join(home, '.claude'), { recursive: true });
  }, 60_000);
  afterAll(() => {
    for (const p of started) if (p.exitCode === null) p.kill('SIGKILL');
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); // a killed process may still be writing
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

  it('one engine per data folder, and the engine exits when the app that started it goes away', async () => {
    const dataDir = tmp();
    const first = run(dataDir, 'pipe');
    expect(JSON.parse(await first.ready)).toMatchObject({ type: 'ready' });

    // Named from where it starts, the folder is still the same one for a CLI that runs in a project.
    const second = run(path.relative(process.cwd(), dataDir), 'pipe');
    expect(await within(second.exited, 5_000)).toBe(1);
    expect(second.lines).toEqual([]);
    expect(second.stderr()).toContain(`already running on ${dataDir} `);

    first.p.stdin!.end();
    expect(await within(first.exited, 5_000)).toBe(0);
    expect(existsSync(path.join(dataDir, 'engine.lock'))).toBe(false);
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }, 20_000);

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
      expect(await within(engine.exited, 5_000)).toBe(1);
      const last = engine.stderr().trim().split('\n').at(-1);
      expect(last).toBe(`[engine] ${file} is not valid JSON: look at line ${line}. Correct it, or move the file away and the app writes a new one.`);
      expect(readFileSync(file, 'utf8')).toBe(text);
    }
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }, 30_000);

  it('run from a terminal (stdin not a pipe), it keeps running until a signal', async () => {
    const dataDir = tmp();
    const engine = run(dataDir, 'ignore');
    await engine.ready;
    expect(await within(engine.exited, 500)).toBe('timeout');
    engine.p.kill('SIGTERM');
    expect(await within(engine.exited, 5_000)).toBe(0);
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }, 20_000);
});
