// Worktrees on real git repositories, without an engine: what counts as landed, time limits, copies and names.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { copyIntoWorktree, finishWorktree, makeWorktree, type FinishSpec, type WorktreeSpec } from '../../src/engine/worktrees.js';
import { git, makeRepo } from './harness.js';

let root: string;
let repo: string;
let origin: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'orchestrator-trees-')));
  ({ origin, repo } = makeRepo(root));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const make = (taskName: string, x: Partial<WorktreeSpec> = {}) =>
  makeWorktree({ repoPath: repo, projectName: 'P', taskName, baseBranch: 'main', root: path.join(root, 'wt'), ...x });
const finish = (worktreePath: string, x: Partial<FinishSpec> = {}) => finishWorktree({ repoPath: repo, worktreePath, baseBranch: 'main', codeWorktreePath: null, ...x });
const commit = (dir: string, file: string, text = `${file}\n`) => {
  mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  writeFileSync(path.join(dir, file), text);
  git(dir, 'add', '-f', file);
  git(dir, 'commit', '-q', '-m', `add ${file}`);
};
const lines = (...changed: [number, string][]) => Array.from({ length: 20 }, (_, i) => `${changed.find(([n]) => n === i)?.[1] ?? `line ${i}`}\n`).join('');

type Merge = 'squash' | 'rebase';
// Lands task/x on the base: in another clone, pushed to origin with the task's branch deleted there, or in the repository itself.
function land(how: Merge, where: 'origin' | 'local', after?: (dir: string) => void) {
  const dir = where === 'local' ? repo : mkdtempSync(path.join(root, 'other-'));
  if (where === 'origin') git(dir, 'clone', '-q', origin, '.');
  const branch = where === 'origin' ? 'origin/task/x' : 'task/x';
  commit(dir, 'elsewhere.txt');
  if (how === 'squash') {
    git(dir, 'merge', '-q', '--squash', branch);
    git(dir, 'commit', '-q', '-m', 'squashed');
  } else git(dir, 'cherry-pick', `${git(dir, 'merge-base', 'HEAD', branch)}..${branch}`);
  after?.(dir);
  if (where === 'origin') git(dir, 'push', '-q', 'origin', 'HEAD:main', ':task/x');
}

describe('what has landed', () => {
  for (const where of ['origin', 'local'] as const) {
    for (const how of ['squash', 'rebase'] as const) {
      it(`${where}: a ${how} merge counts, also when the base went on in the same lines; later work does not`, async () => {
        git(repo, 'config', 'fetch.prune', 'true');
        commit(repo, 'a.txt', lines());
        git(repo, 'push', '-q');
        if (where === 'local') git(repo, 'remote', 'remove', 'origin');
        const t = await make('x');
        commit(t.path, 'a.txt', lines([3, 'three']));
        commit(t.path, 'b.txt');
        expect((await finish(t.path)).blockers[0]!.items).toHaveLength(2);
        if (where === 'origin') git(t.path, 'push', '-q', 'origin', 'task/x');
        land(how, where, (dir) => commit(dir, 'a.txt', lines([3, 'three, then four'])));
        expect(await finish(t.path, { checkOnly: true })).toMatchObject({ removed: false, blockers: [], warnings: [] });

        commit(t.path, 'b.txt', 'one more\n');
        expect((await finish(t.path)).blockers.map((b) => b.text)).toEqual([
          where === 'origin' ? 'task/x is not pushed to origin or merged into origin/main' : 'task/x is not merged into main',
        ]);
        git(t.path, 'reset', '-q', '--hard', 'HEAD~1');
        expect((await finish(t.path)).removed).toBe(true);
      });
    }
  }

  it('near misses do not count: part of the work, other spaces, another file mode, a merge driver that drops it', async () => {
    git(repo, 'remote', 'remove', 'origin');
    commit(repo, '.gitattributes', '*.lock merge=ours\n');
    commit(repo, 'c.lock', 'base\n');
    git(repo, 'config', 'merge.ours.driver', 'true');
    const cases: [name: string, task: (dir: string) => void, base: () => void][] = [
      ['part', (d) => (commit(d, 'p1'), commit(d, 'p2')), () => commit(repo, 'p1')],
      ['spaces', (d) => commit(d, 's.py', 'if a:\n    b\n    c\n'), () => commit(repo, 's.py', 'if a:\n    b\nc\n')],
      ['mode', (d) => (git(d, 'update-index', '--chmod=+x', 'README.md'), git(d, 'commit', '-q', '-m', 'mode'), git(d, 'checkout', '-q', '.')), () => commit(repo, 'README.md', 'other\n')],
      ['driver', (d) => commit(d, 'c.lock', 'task\n'), () => commit(repo, 'c.lock', 'owner\n')],
    ];
    for (const [name, work, base] of cases) {
      const t = await make(name);
      work(t.path);
      base();
      expect((await finish(t.path)).blockers.map((b) => b.text), name).toEqual([`task/${name} is not merged into main`]);
    }
  });
});

describe('what Finish also finds', () => {
  it('edits hidden from git and commits on no branch; an amended commit is neither', async () => {
    const t = await make('x');
    commit(t.path, 'a.txt');
    git(t.path, 'commit', '-q', '--amend', '-m', 'better');
    git(t.path, 'push', '-q', 'origin', 'task/x');
    expect((await finish(t.path, { checkOnly: true })).blockers).toEqual([]);

    git(t.path, 'checkout', '-q', '--detach');
    commit(t.path, 'lost1.txt');
    commit(t.path, 'lost2.txt');
    git(t.path, 'checkout', '-q', 'task/x');
    git(t.path, 'update-index', '--skip-worktree', 'README.md', 'a.txt');
    writeFileSync(path.join(t.path, 'README.md'), 'local edit\n');
    const r = await finish(t.path);
    expect(r.blockers.map((b) => [b.text, b.items.map((i) => i.replace(/^[0-9a-f]{7,} /, ''))])).toEqual([
      ['the worktree has changes hidden from git (1 file)', ['README.md']],
      ['the worktree has commits that are on no branch', ['add lost2.txt']],
    ]);
    expect(readFileSync(path.join(t.path, 'README.md'), 'utf8')).toBe('local edit\n');
  });

  it('submodules, which git would refuse only after the chats stopped; and a folder that is gone already', async () => {
    const t = await make('x');
    git(t.path, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', origin, 'lib');
    git(t.path, 'commit', '-q', '-m', 'sub');
    git(t.path, 'push', '-q', 'origin', 'task/x');
    expect((await finish(t.path, { checkOnly: true })).blockers.map((b) => b.text)).toEqual(['the worktree has submodules, and git removes no worktree with submodules']);
    rmSync(t.path, { recursive: true });
    expect(await finish(t.path)).toMatchObject({ removed: true, blockers: [] });
  });
});

describe('time limits', () => {
  const alive = (pidFile: string) => {
    try {
      process.kill(Number(readFileSync(pidFile, 'utf8')), 0);
      return true;
    } catch {
      return false;
    }
  };

  it('a hook that takes too long ends with everything it started; nothing is left, and the next start gets the same name', async () => {
    const hook = path.join(repo, '.git', 'hooks', 'post-checkout');
    const pid = path.join(root, 'pid');
    writeFileSync(hook, `#!/bin/sh\nsleep 30 &\necho $! > '${pid}'\nwait\n`, { mode: 0o755 });
    await expect(make('x', { limits: { write: 1_000 } })).rejects.toThrow(/^Making the worktree timed out after 1 s\. .*Nothing was left behind/);
    expect(existsSync(pid)).toBe(true);
    expect(alive(pid)).toBe(false);
    expect([readdirSync(path.join(root, 'wt', 'p')), git(repo, 'branch', '--list', 'task/*'), git(repo, 'worktree', 'list').split('\n').length]).toEqual([[], '', 1]);
    rmSync(hook);
    expect((await make('x')).branch).toBe('task/x');
  });

  it('a slow fetch says that the task starts from the last known base', async () => {
    git(repo, 'config', 'remote.origin.uploadpack', 'sleep 30; git-upload-pack');
    const t = await make('x', { limits: { fetch: 500 } });
    expect(t.notes).toEqual([{ level: 'warning', text: 'Could not fetch origin (timed out after 1 s); started from the last fetched origin/main, which may be old.' }]);
  });
});

it('files to copy: what is behind a link is copied, so a write in the task never reaches the original', async () => {
  writeFileSync(path.join(root, 'secret'), 'outside\n');
  writeFileSync(path.join(repo, '.env.real'), 'OWNER=1\n');
  symlinkSync('.env.real', path.join(repo, '.env'));
  mkdirSync(path.join(repo, 'conf'));
  writeFileSync(path.join(repo, 'conf', 'a'), 'a\n');
  symlinkSync(path.join(repo, 'conf', 'a'), path.join(repo, 'conf', 'current')); // absolute, to a file that is copied too
  symlinkSync('../.env.real', path.join(repo, 'conf', 'env'));
  symlinkSync('.', path.join(repo, 'conf', 'self'));
  symlinkSync(path.join(root, 'secret'), path.join(repo, 'conf', 'out'));
  const t = await make('x');
  const said = copyIntoWorktree(repo, t.path, ['.env', 'conf']);
  expect(said.filter((l) => l.level === 'warning').map((l) => l.text)).toEqual(['Did not copy conf/out: the link leads out of the repository.']);
  for (const f of ['.env', 'conf/env', 'conf/current']) writeFileSync(path.join(t.path, f), 'task\n');
  expect([readFileSync(path.join(repo, '.env.real'), 'utf8'), readFileSync(path.join(repo, 'conf', 'a'), 'utf8')]).toEqual(['OWNER=1\n', 'a\n']);
  expect(readFileSync(path.join(t.path, 'conf', 'a'), 'utf8')).toBe('task\n'); // the link still follows its file, in the copy
  expect(readdirSync(path.join(t.path, 'conf', 'self')).sort()).toEqual(['a', 'current', 'env', 'self']);
});

it('branch names: plain letters for Turkish ones, a steady name for other scripts, and a repository with a branch "task"', async () => {
  const names = ['İzmir gezisi', 'Işık ödemesi', 'ığdır', 'Straße'];
  expect(await Promise.all(names.map(async (n) => (await make(n)).branch))).toEqual(['task/izmir-gezisi', 'task/isik-odemesi', 'task/igdir', 'task/strasse']);
  const [a, b] = [(await make('修正')).branch, (await make('🚀')).branch];
  expect(a).toMatch(/^task\/job-[0-9a-z]{4}$/);
  expect(b).toMatch(/^task\/job-[0-9a-z]{4}$/);
  expect(a).not.toBe(b);

  const other = path.join(root, 'clone');
  git(root, 'clone', '-q', origin, other);
  git(other, 'branch', 'task');
  const t = await make('x', { repoPath: other });
  expect(t.branch).toBe('task-x');
  expect(t.notes.at(-1)!.text).toContain('This repository has a branch called "task"');
});
