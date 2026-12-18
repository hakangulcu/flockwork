// A task's branch on its way into the base, on real git repositories, without an engine.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { abortMerge, compareLink, mergeState, mergeTask, pushTask, type TaskBranch } from '../../src/engine/merge.js';
import { makeWorktree } from '../../src/engine/worktrees.js';
import { git, makeRepo } from './harness.js';

vi.setConfig({ testTimeout: 60_000 }); // each test runs many git commands, slow ones on a busy machine

let root: string;
let repo: string;
let origin: string;
let t: TaskBranch;
beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'orchestrator-merge-')));
  ({ origin, repo } = makeRepo(root));
  git(repo, 'config', 'user.name', 'Test'); // the app's own merges use the repository's identity
  git(repo, 'config', 'user.email', 'test@example.com');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

async function start(taskName: string, remote = false): Promise<TaskBranch> {
  if (!remote) git(repo, 'remote', 'remove', 'origin');
  const w = await makeWorktree({ repoPath: repo, projectName: 'P', taskName, baseBranch: 'main', root: path.join(root, 'wt') });
  return (t = { repoPath: repo, worktreePath: w.path, branch: w.branch, baseBranch: 'main', codeWorktreePath: null });
}
const write = (dir: string, file: string, text: string) => {
  mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  writeFileSync(path.join(dir, file), text);
};
const commit = (dir: string, file: string, text = `${file}\n`) => {
  write(dir, file, text);
  git(dir, 'add', '-f', file);
  git(dir, 'commit', '-q', '-m', `add ${file}`);
};
const hook = (name: string, body: string) => writeFileSync(path.join(repo, '.git', 'hooks', name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
const at = (ref: string, dir = repo) => git(dir, 'rev-parse', ref);
const clean = (dir: string) => git(dir, 'status', '--porcelain') === '';

describe('without a remote', () => {
  it('moves the base by fast-forward where it is checked out, keeps unrelated edits there, and merges a base that went on into the task first', async () => {
    await start('İzmir gezisi');
    expect((await mergeState(t)).step).toBe('empty');
    commit(t.worktreePath, 'a.txt');
    write(repo, 'README.md', 'my own edit\n');
    expect(await mergeState(t)).toMatchObject({ way: 'merge', step: 'ready', branch: 'task/izmir-gezisi', base: 'main', commits: 1, behind: false });
    await mergeTask(t);
    expect(at('main')).toBe(at(t.branch));
    expect([readFileSync(path.join(repo, 'a.txt'), 'utf8'), readFileSync(path.join(repo, 'README.md'), 'utf8')]).toEqual(['a.txt\n', 'my own edit\n']);
    expect((await mergeState(t)).step).toBe('landed');

    commit(repo, 'base.txt');
    const base = at('main');
    commit(t.worktreePath, 'b.txt');
    expect(await mergeState(t)).toMatchObject({ step: 'ready', behind: true });
    await mergeTask(t);
    expect(git(repo, 'log', '-1', '--format=%P', 'main').split(' ')[1]).toBe(base);
    expect(existsSync(path.join(repo, 'b.txt'))).toBe(true);
  });

  it('moves a base that is checked out nowhere', async () => {
    await start('x');
    commit(t.worktreePath, 'a.txt');
    git(repo, 'checkout', '-q', '-b', 'other');
    await mergeTask(t);
    expect(at('main')).toBe(at(t.branch));
    expect([git(repo, 'branch', '--show-current'), clean(repo), existsSync(path.join(repo, 'a.txt'))]).toEqual(['other', true, false]);
  });

  it('names the files in the way in the base checkout, and git itself refuses them too', async () => {
    commit(repo, '.gitignore', 'ignored\n');
    commit(repo, 'Name.txt');
    await start('x');
    for (const f of ['README.md', 'ignored', 'new ş.txt', 'dir/file']) commit(t.worktreePath, f, 'of the task\n');
    git(t.worktreePath, 'mv', '-f', 'Name.txt', 'name.txt');
    git(t.worktreePath, 'commit', '-q', '-m', 'other case');
    expect((await mergeState(t)).step).toBe('ready'); // a name in other case is in nobody's way
    const before = at('main');
    const mine: [string, string][] = [['README.md', 'README.md'], ['ignored', 'ignored'], ['new ş.txt', 'new ş.txt'], ['dir', 'dir']];
    for (const [file, named] of mine) {
      write(repo, file, 'mine\n');
      expect((await mergeState(t)).blocker, file).toMatchObject({ text: 'files in your checkout of main are in the way', items: [named], ask: null });
      await expect(mergeTask(t), file).rejects.toThrow(/^git did not move main, and nothing in it was changed:/);
      expect([at('main'), readFileSync(path.join(repo, file), 'utf8')]).toEqual([before, 'mine\n']);
      if (file === 'README.md') git(repo, 'checkout', '-q', file);
      else rmSync(path.join(repo, file));
    }
    await mergeTask(t);
    expect(clean(repo)).toBe(true);
  });

  it('foresees a conflict without touching anything; one left in the worktree can be dropped, or resolved and merged', async () => {
    await start('x');
    commit(t.worktreePath, 'README.md', 'task\n');
    commit(repo, 'README.md', 'base\n');
    expect(await mergeState(t)).toMatchObject({ step: 'conflict', conflicts: ['README.md'], unfinished: false });
    expect(clean(t.worktreePath)).toBe(true);
    const merge = () => expect(() => git(t.worktreePath, 'merge', '-q', 'main')).toThrow();
    merge();
    expect(await mergeState(t)).toMatchObject({ step: 'conflict', conflicts: ['README.md'], unfinished: true });
    await abortMerge(t.worktreePath);
    expect([clean(t.worktreePath), readFileSync(path.join(t.worktreePath, 'README.md'), 'utf8')]).toEqual([true, 'task\n']);
    merge();
    commit(t.worktreePath, 'README.md', 'both\n');
    await mergeTask(t);
    expect(readFileSync(path.join(repo, 'README.md'), 'utf8')).toBe('both\n');
  });

  it('says what keeps the work off the branch: uncommitted files, another branch, a worktree of its own', async () => {
    await start('x');
    commit(t.worktreePath, 'a.txt');
    write(t.worktreePath, 'open.txt', 'x');
    expect((await mergeState(t)).blocker).toMatchObject({ text: 'the worktree has uncommitted changes', items: ['open.txt'], ask: 'commit' });
    rmSync(path.join(t.worktreePath, 'open.txt'));
    const own = path.join(root, 'own');
    git(repo, 'worktree', 'add', '-q', '-b', 'mine', own, t.branch);
    expect((await mergeState({ ...t, codeWorktreePath: own })).step).toBe('ready');
    commit(own, 'b.txt');
    expect((await mergeState({ ...t, codeWorktreePath: own })).blocker).toMatchObject({ text: `the code is on mine in ${own}, not on task/x`, ask: 'commit' });
    const lock = path.join(repo, '.git', 'index.lock');
    writeFileSync(lock, '');
    expect((await mergeState(t)).blocker).toMatchObject({ text: `git is at work in ${repo}`, ask: null });
    rmSync(lock);
    git(t.worktreePath, 'checkout', '-q', '-b', 'elsewhere');
    expect((await mergeState(t)).blocker).toMatchObject({ text: 'the worktree is on elsewhere, not on task/x', ask: 'commit' });
  });

  it('a hook that fails, is slow or is cancelled leaves base and task as they were', async () => {
    await start('x');
    commit(t.worktreePath, 'a.txt');
    commit(repo, 'base.txt');
    const before = [at('main'), at(t.branch)];
    const asBefore = () => expect([at('main'), at(t.branch), clean(repo), clean(t.worktreePath)]).toEqual([...before, true, true]);
    hook('pre-merge-commit', 'echo "lint says no" >&2; exit 1');
    await expect(mergeTask(t)).rejects.toThrow(/^git did not merge main into task\/x:\nlint says no[^]*Nothing was changed\.$/);
    asBefore();
    const runs = path.join(root, 'runs');
    hook('pre-merge-commit', `touch '${runs}'; sleep 30`);
    await expect(mergeTask(t, { limits: { write: 1_000 } })).rejects.toThrow(/it timed out after 1 s, maybe in a hook/);
    asBefore();
    rmSync(runs, { force: true });
    const stop = new AbortController();
    const merging = mergeTask(t, { signal: stop.signal });
    const said = expect(merging).rejects.toThrow('was cancelled');
    while (!existsSync(runs)) await new Promise((r) => setTimeout(r, 20));
    stop.abort(new Error('was cancelled'));
    await said;
    asBefore();

    rmSync(path.join(repo, '.git', 'hooks', 'pre-merge-commit'));
    hook('post-merge', 'sleep 30'); // the merges are done by then
    await mergeTask(t, { limits: { write: 1_000 } });
    expect([at('main') === at(t.branch), clean(repo)]).toEqual([true, true]);
  });
});

describe('with a remote', () => {
  it('pushes the task branch only, again after review fixes, and never over commits of others', async () => {
    await start('x', true);
    git(repo, 'branch', 'private');
    commit(t.worktreePath, 'a.txt');
    git(repo, 'tag', '-a', '-m', 'mine', 'v1', t.branch);
    expect(await mergeState(t)).toMatchObject({ way: 'push', step: 'ready', base: 'origin/main', commits: 1, link: null });
    await pushTask(t);
    expect(git(origin, 'for-each-ref', '--format=%(refname)').split('\n')).toEqual(['refs/heads/main', 'refs/heads/task/x']);
    expect((await mergeState(t)).step).toBe('pushed');
    commit(t.worktreePath, 'a.txt', 'after the review\n');
    expect(await mergeState(t)).toMatchObject({ step: 'ready', commits: 1 });
    await pushTask(t);
    expect(at('task/x', origin)).toBe(at('task/x'));

    const other = mkdtempSync(path.join(root, 'other-'));
    git(other, 'clone', '-q', '-b', 'task/x', origin, '.');
    commit(other, 'theirs.txt');
    git(other, 'push', '-q');
    commit(t.worktreePath, 'ours.txt');
    await pushTask(t); // refused, and told by the state
    expect((await mergeState(t)).blocker).toMatchObject({ text: 'task/x on origin has commits that are not here', ask: 'pull' });
    expect(at('task/x', origin)).toBe(at('HEAD', other));
  });

  it('gives the reason of a refused, slow or cancelled push, without the login in the address', async () => {
    await start('x', true);
    commit(t.worktreePath, 'a.txt');
    writeFileSync(path.join(origin, 'hooks', 'pre-receive'), '#!/bin/sh\necho "not on a Friday"; exit 1\n', { mode: 0o755 });
    await expect(pushTask(t)).rejects.toThrow(/^origin did not take task\/x:\n[^]*not on a Friday/);
    hook('pre-push', 'sleep 30');
    await expect(pushTask(t, { limits: { write: 500 } })).rejects.toThrow('Pushing task/x timed out');
    const stop = new AbortController();
    setTimeout(() => stop.abort(new Error('was cancelled')), 300);
    await expect(pushTask(t, { signal: stop.signal })).rejects.toThrow('was cancelled');
    rmSync(path.join(repo, '.git', 'hooks', 'pre-push'));
    git(repo, 'remote', 'set-url', 'origin', 'http://me:s3cret@127.0.0.1:1/r.git');
    const said = await pushTask(t).catch((e: Error) => e.message);
    expect(said).toContain('127.0.0.1');
    expect(said).not.toMatch(/s3cret|me:/);
  });

  it('the compare link', () => {
    const want = 'https://github.com/o/r.x/compare/main...task/x?expand=1';
    for (const url of ['https://github.com/o/r.x.git', 'https://me:s3cret@github.com/o/r.x', 'git@github.com:o/r.x.git', 'ssh://git@ssh.github.com:443/o/r.x.git']) {
      expect(compareLink(url, 'main', 'task/x'), url).toBe(want);
    }
    for (const url of ['https://gitlab.com/o/r.git', 'https://github.com.evil.test/o/r', '/tmp/github.com/o/r', 'git@example.com:github.com/o/r']) expect(compareLink(url, 'main', 'task/x'), url).toBeNull();
  });
});
