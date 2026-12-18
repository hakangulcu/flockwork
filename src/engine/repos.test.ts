import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { git, makeRepo } from '../../test/engine/harness.js';
import { listBranches } from './repos.js';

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
