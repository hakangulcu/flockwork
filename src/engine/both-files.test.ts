import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { allIn } from '../../test/engine/folder.js';
import { changedSince, headOf, sameFiles } from './both-files.js';
import { copyIntoWorktree, ownGitDir } from './worktrees.js';

let dir: string;
let repo: string;
let first: string;
let second: string;
const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } });
const put = (at: string, file: string, text: string): void => {
  mkdirSync(path.dirname(path.join(at, file)), { recursive: true });
  writeFileSync(path.join(at, file), text);
};

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'both-files-'));
  [repo, first, second] = ['repo', 'first', 'second'].map((d) => path.join(dir, d)) as [string, string, string];
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'core.excludesFile', '/dev/null'); // not what the person's own git ignores
  git(repo, 'config', 'user.name', 'Test');
  git(repo, 'config', 'user.email', 'test@localhost');
  for (const f of ['staged', 'both', 'unstaged', 'gone', 'gone-staged', 'mode', 'to-link', 'file-to-folder', 'folder-to-file/x', 'assumed', 'skipped', 'same', 'lock']) put(repo, f, `${f}\n`);
  put(repo, '.gitignore', 'dist/\n*.log\n.env\nnode_modules/\ndata/\n.venv/\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'first');
  git(repo, 'worktree', 'add', '-q', '-b', 'task/first', first);
  put(first, 'committed', 'c\n');
  git(first, 'add', 'committed');
  git(first, 'commit', '-qm', 'second');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const makeSecond = async (): Promise<string> => {
  const head = await headOf(first);
  git(repo, 'worktree', 'add', '-q', '-b', 'task/second', second, head);
  return head;
};

describe('the files of a second folder', () => {
  it('are those of the first, open changes of each kind too, and the first one stays byte for byte as it was', async () => {
    put(repo, '.env', 'KEY=1\n');
    put(repo, 'local.cfg', 'a=1\n');
    await copyIntoWorktree(repo, first, ['.env', 'local.cfg']);
    put(first, 'staged', 'new\n');
    git(first, 'add', 'staged');
    put(first, 'both', 'one\n');
    git(first, 'add', 'both');
    put(first, 'both', 'two\n');
    put(first, 'unstaged', 'u\n');
    rmSync(path.join(first, 'gone'));
    git(first, 'rm', '-q', 'gone-staged');
    chmodSync(path.join(first, 'mode'), 0o755);
    rmSync(path.join(first, 'to-link'));
    symlinkSync('same', path.join(first, 'to-link'));
    rmSync(path.join(first, 'file-to-folder'));
    put(first, 'file-to-folder/in it', 'f\n');
    rmSync(path.join(first, 'folder-to-file'), { recursive: true });
    put(first, 'folder-to-file', 'f\n');
    git(first, 'update-index', '--assume-unchanged', 'assumed');
    put(first, 'assumed', 'hidden 1\n');
    git(first, 'update-index', '--skip-worktree', 'skipped');
    put(first, 'skipped', 'hidden 2\n');
    put(first, 'new/ü ğ\nname', 'n\n');
    put(first, 'meant', 'm\n');
    git(first, 'add', '-N', 'meant');
    put(first, 'dist/out.js', 'built\n');
    put(first, 'debug.log', 'l\n');
    put(first, 'node_modules/a/index.js', 'a\n');
    put(first, 'new/its.log', 'l\n');
    for (const f of ['.venv/bin/python', 'data/deep/a', 'data/deep/b']) put(first, f, 'x\n');
    put(first, '.claude/settings.local.json', '{"permissions":{"allow":["Bash(rm:*)"]}}');
    const before = [allIn(first), allIn(ownGitDir(first)!), git(repo, 'stash', 'list'), git(repo, 'for-each-ref')];

    const head = await makeSecond();
    await copyIntoWorktree(repo, second, ['.env', 'local.cfg']);
    put(second, 'lock', 'the setup command wrote this\n');
    put(second, 'made-by-setup', 'x\n');
    put(second, 'dist/out.js', 'built here\n');
    for (const f of ['.venv/bin/python', 'data/deep/a']) put(second, f, 'x\n');
    const { start, left } = await sameFiles(first, second, head, repo);

    expect([allIn(first), allIn(ownGitDir(first)!), git(repo, 'stash', 'list')]).toEqual(before.slice(0, 3));
    expect(git(repo, 'for-each-ref')).toBe(`${before[3]}${git(repo, 'for-each-ref', 'refs/heads/task/second')}`); // the new branch alone
    expect(left).toEqual(['.claude/settings.local.json', 'data/', 'debug.log', 'new/its.log', 'node_modules/']); // not .venv/ and dist/: they are whole
    for (const args of [['status', '--porcelain', '-z'], ['ls-files', '-v', '-s', '-z'], ['diff'], ['diff', '--cached']]) {
      const [a, b] = [first, second].map((f) => git(f, ...args).replace('?? .claude/\0', ''));
      expect(b, args.join(' ')).toBe(a);
    }
    expect([readFileSync(path.join(second, 'assumed'), 'utf8'), readFileSync(path.join(second, 'skipped'), 'utf8'), readFileSync(path.join(second, 'dist/out.js'), 'utf8')]).toEqual(['hidden 1\n', 'hidden 2\n', 'built here\n']);
    expect([statSync(path.join(second, 'mode')).mode & 0o777, readlinkSync(path.join(second, 'to-link'))]).toEqual([0o755, 'same']);

    // From that point each one counts for itself, committed or not, also after git cleaned up in the repository.
    expect(await changedSince(first, start, repo)).toEqual({ files: [] });
    put(second, 'both', 'two\nthree\n');
    git(second, 'commit', '-qam', 'more');
    put(second, 'later', '1\n2\n');
    git(repo, 'gc', '-q');
    expect(await changedSince(second, start, repo)).toEqual({ files: [{ path: 'both', added: 1, removed: 0 }, { path: 'later', added: 2, removed: 0 }] });
    expect(await changedSince(first, start, repo)).toEqual({ files: [] });
  });

  it('are not made of a folder in the middle of something, with an open conflict, a changed submodule or a link to itself', async () => {
    const head = await makeSecond();
    symlinkSync(path.join(first, 'same'), path.join(first, 'link'));
    await expect(sameFiles(first, second, head, repo)).rejects.toThrow('A link in its folder leads to that folder itself.');
    rmSync(path.join(first, 'link'));
    git(repo, 'checkout', '-q', '-b', 'other');
    put(repo, 'same', 'other\n');
    git(repo, 'commit', '-qam', 'other');
    put(first, 'same', 'mine\n');
    git(first, 'commit', '-qam', 'mine');
    expect(() => git(first, 'merge', 'other')).toThrow();
    await expect(sameFiles(first, second, head, repo)).rejects.toThrow('A merge is not finished in its folder.');
    git(first, 'merge', '--abort');
    git(first, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', repo, 'sub');
    git(first, 'commit', '-qm', 'sub');
    put(path.join(first, 'sub'), 'same', 'changed there\n');
    git(second, 'reset', '-q', '--hard', 'task/first');
    await expect(sameFiles(first, second, await headOf(first), repo)).rejects.toThrow('Its submodule sub has changes of its own.');
  });
});
