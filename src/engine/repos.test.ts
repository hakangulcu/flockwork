import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { git, makeRepo } from '../../test/engine/harness.js';
import { findRepos, listBranches } from './repos.js';

const made: string[] = [];
const dir = () => {
  const d = mkdtempSync(path.join(tmpdir(), 'orch-repo-'));
  made.push(d);
  return d;
};
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});

const commitOn = (repo: string, branch: string, day: number) => {
  const tree = git(repo, 'write-tree');
  const when = `2026-01-${String(day).padStart(2, '0')}T00:00:00Z`;
  process.env.GIT_COMMITTER_DATE = when;
  try {
    git(repo, 'branch', '-f', branch, git(repo, 'commit-tree', '-m', branch, tree));
  } finally {
    delete process.env.GIT_COMMITTER_DATE;
  }
};

describe('the repositories on this Mac', () => {
  const setup = () => {
    const home = realpathSync(dir());
    const repo = (...at: string[]) => {
      const p = path.join(home, ...at);
      mkdirSync(p, { recursive: true });
      git(p, 'init', '-q', '-b', 'main');
      return p;
    };
    const find = (chats: [string, string][], projects: string[] = [], more: (() => Promise<never>)[] = []) =>
      findRepos({ home, worktrees: path.join(home, '.orchestrator', 'worktrees'), chats: [async () => chats.map(([cwd, lastUsedAt]) => ({ cwd, lastUsedAt })), ...more], projects: projects.map((repoPath) => ({ id: 'p1', name: 'P', baseBranch: 'main', repoPath })), waitMs: 50 });
    return { home, repo, find };
  };

  it('lists the folders of known chats, newest first and each once, then their neighbours; a worktree counts for its repository', async () => {
    const { home, repo, find } = setup();
    const shop = repo('work', 'shop');
    const docs = repo('work', 'docs');
    const next = repo('work', 'next-door');
    repo('work', 'next-door', 'deeper'); // two levels below a scanned folder
    const tool = repo('code', 'tool');
    mkdirSync(path.join(home, 'code', 'plain'));
    mkdirSync(path.join(shop, 'src'));
    git(docs, 'commit', '-q', '--allow-empty', '-m', 'first');
    const tree = path.join(home, '.orchestrator', 'worktrees', 'docs', 'job');
    git(docs, 'worktree', 'add', '-q', '-b', 'job', tree);

    const list = await find([
      [shop, '2026-01-01T00:00:00Z'],
      [path.join(shop, 'src'), '2026-01-03T00:00:00Z'],
      [tree, '2026-01-05T00:00:00Z'],
      [path.join(home, 'work', 'gone'), '2026-01-09T00:00:00Z'],
      [home, '2026-01-09T00:00:00Z'],
    ]);
    expect(list.map((r) => [r.path, r.lastUsedAt])).toEqual([
      [docs, '2026-01-05T00:00:00Z'],
      [shop, '2026-01-03T00:00:00Z'],
      [next, null],
      [tool, null],
    ]);
  });

  it('looks into Desktop, Documents and Downloads only when a known chat or project is in there', async () => {
    const { home, repo, find } = setup();
    const app = repo('Desktop', 'app');
    const beside = repo('Desktop', 'beside');
    const papers = repo('Documents', 'papers');
    mkdirSync(path.join(home, 'code'));
    symlinkSync(papers, path.join(home, 'code', 'papers')); // a link is no way in
    expect(await find([])).toEqual([]);
    expect((await find([], [app])).map((r) => [r.path, r.projectId])).toEqual([[app, 'p1'], [beside, null]]);
  });

  it('does not wait for an account that hangs, nor stop at one that fails', async () => {
    const { repo, find } = setup();
    const shop = repo('code', 'shop');
    expect((await find([[shop, '2026-01-01T00:00:00Z']], [], [() => new Promise(() => {}), () => Promise.reject(new Error('no CLI'))])).map((r) => r.path)).toEqual([shop]);
  });
});

describe('the branches to pick a base from', () => {
  it("offers the clone's default branch, else the branch checked out, and says when a folder is no repository", async () => {
    expect(await listBranches(dir(), null, false)).toMatchObject({ branches: [], problem: expect.stringContaining('not a git repository') });

    const origin = dir();
    git(origin, 'init', '-q', '-b', 'trunk');
    git(origin, 'commit', '-q', '--allow-empty', '-m', 'first');
    expect(await listBranches(origin, null, false)).toEqual({ branches: ['trunk'], base: 'trunk', problem: null });

    const clone = path.join(dir(), 'clone');
    git(origin, 'clone', '-q', origin, clone);
    git(clone, 'checkout', '-q', '-b', 'feature');
    expect(await listBranches(clone, null, false)).toEqual({ branches: ['trunk', 'feature'], base: 'trunk', problem: null });
  });

  it('lists local and remote branches once each, the base first; asks the remote for unfetched ones and does without it', async () => {
    const root = dir();
    const { origin, repo } = makeRepo(root);
    for (const [branch, day] of [['task/old-job', 9], ['older', 2], ['newer', 5], ['develop', 1], ['release', 3]] as const) commitOn(repo, branch, day);
    git(repo, 'push', '-q', 'origin', 'newer', 'release', 'develop');
    git(repo, 'branch', '-D', 'release'); // only origin/release is left
    git(repo, 'remote', 'set-head', 'origin', 'main'); // makes refs/remotes/origin/HEAD
    git(origin, 'branch', 'unfetched', 'main');

    const local = ['release', 'main', 'develop', 'newer', 'older', 'task/old-job'];
    expect((await listBranches(repo, 'release', false)).branches).toEqual(local);
    expect((await listBranches(repo, 'release', true)).branches).toEqual([...local.slice(0, -1), 'unfetched', 'task/old-job']);

    git(repo, 'remote', 'set-url', 'origin', path.join(root, 'gone.git'));
    expect(await listBranches(repo, 'release', true)).toEqual({ branches: local, base: 'release', problem: null });
  });
});
