import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import type { Chat, Project } from '../shared/protocol.js';
import { statusLineOf } from './adapters/claude-hooks.js';
import { readRepoClaudeMd } from './adapters/local.js';
import { readPlain, readPlainLater } from './plain-file.js';
import { Policy, type PolicyHost } from './policy.js';
import { gitPlace } from './repos.js';
import { aboutRequest } from './request-about.js';
import { ownGitDir, readCopies } from './worktrees.js';

const roots: string[] = [];
const freeing: ChildProcess[] = [];
afterEach(() => {
  for (const p of freeing.splice(0)) p.kill('SIGKILL');
  for (const dir of roots.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});
const folder = () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'plain-file-')));
  roots.push(dir);
  return dir;
};
// A named pipe. Whoever waits for it is let go after two seconds, so that a fault fails here and never holds the tests.
const pipe = (file: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  execFileSync('mkfifo', [file]);
  freeing.push(spawn('/bin/sh', ['-c', 'sleep 2; : > "$0"', file], { stdio: 'ignore' }));
};
const quick = async <T>(read: () => T | Promise<T>): Promise<T> => {
  const from = performance.now();
  try {
    return await read();
  } finally {
    expect(performance.now() - from, 'it waited for the pipe').toBeLessThan(1_500);
  }
};

it('reads a plain file and a link to one, and nothing else', async () => {
  const dir = folder();
  fs.writeFileSync(path.join(dir, 'a'), 'text');
  fs.symlinkSync('a', path.join(dir, 'link'));
  pipe(path.join(dir, 'pipe'));
  fs.symlinkSync('pipe', path.join(dir, 'to-pipe'));
  expect([readPlain(path.join(dir, 'a')), readPlain(path.join(dir, 'link')), await readPlainLater(path.join(dir, 'link'))]).toEqual(['text', 'text', 'text']);
  for (const file of ['pipe', 'to-pipe', '.'].map((f) => path.join(dir, f)).concat('/dev/zero')) {
    await quick(() => expect(() => readPlain(file)).toThrow('is not a file'));
    await quick(() => expect(readPlainLater(file)).rejects.toThrow('is not a file'));
  }
  expect(() => readPlain(path.join(dir, 'a'), 3)).toThrow('too large');
  expect(() => readPlain(path.join(dir, 'gone'))).toThrow('ENOENT');
});

// Where git's own files stand in a folder that holds a pipe in place of one of them.
const places: Record<string, (dir: string) => void> = {
  '.git': (dir) => pipe(path.join(dir, '.git')),
  '.git/HEAD': (dir) => pipe(path.join(dir, '.git/HEAD')),
  commondir: (dir) => {
    pipe(path.join(dir, 'g/commondir'));
    fs.writeFileSync(path.join(dir, 'g/HEAD'), 'ref: refs/heads/a');
    fs.writeFileSync(path.join(dir, '.git'), `gitdir: ${path.join(dir, 'g')}`);
  },
};

it.each(Object.keys(places))('a pipe called %s holds neither a request nor the search for repositories', async (name) => {
  const repo = folder();
  execFileSync('git', ['init', '-q', repo]);
  const x = path.join(repo, 'x');
  places[name]!(x);
  fs.writeFileSync(path.join(x, 'a'), '1');
  const project = { id: 'p', name: 'Shop', repoPath: repo } as Project;
  const chat = { id: 'c', cwd: repo, taskId: null, projectId: 'p' } as Chat;
  const { about, more } = await quick(() => aboutRequest({ chat, gemini: false, tool: 'Bash', input: { command: 'cd x && rm a' }, call: {}, project, projects: [project], tasks: [], home: os.homedir(), events: [], message: () => undefined, had: () => true, waits: [] }));
  expect([about, await (more ?? about)].map((a) => a.tellsAll)).toEqual([false, false]);
  await quick(() => gitPlace(x, os.homedir()));
});

it('a pipe in place of a file of the project never holds the engine', async () => {
  const dir = folder();
  for (const f of ['.git', '.claude/settings.json', 'CLAUDE.md']) pipe(path.join(dir, f));
  expect(await quick(() => ownGitDir(dir))).toBeNull();
  expect(await quick(() => readCopies(dir))).toEqual({});
  expect(await quick(() => statusLineOf(dir, dir))).toBeNull();
  expect(await quick(() => readRepoClaudeMd(dir))).toBeNull();
  const rules = path.join(folder(), 'policy.json');
  fs.writeFileSync(rules, JSON.stringify({ version: 1, folders: [{ path: dir }] }));
  const policy = new Policy(rules, { folders: () => [] } as unknown as PolicyHost);
  expect(await quick(() => policy.at('p', null, dir)?.layers.map((l) => l.folder))).toEqual([null, dir]);
});
