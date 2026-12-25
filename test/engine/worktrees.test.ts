// Worktrees on real git repositories, without an engine: what counts as landed, time limits, copies and names.
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { findGit, gitCommand } from '../../src/engine/git-command.js';
import { copyIntoWorktree, finishWorktree, git as engineGit, listWorktrees, makeWorktree, repoProblem, type FinishSpec, type WorktreeSpec } from '../../src/engine/worktrees.js';
import { git, makeRepo, pushFromElsewhere } from './harness.js';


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
const finish = (worktreePath: string, x: Partial<FinishSpec> = {}) => finishWorktree({ repoPath: repo, worktreePath, baseBranch: 'main', codeWorktreePath: null, branch: null, ...x });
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

it('other users of the Mac cannot read the worktrees, also where the folder of all of them is there already', async () => {
  const all = path.join(root, 'wt');
  const mode = () => (statSync(all).mode & 0o777).toString(8);
  await make('x');
  expect(mode()).toBe('700');
  chmodSync(all, 0o755);
  await make('y');
  expect(mode()).toBe('700');
});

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
      ['the worktree has commits that are on no branch', ['add lost2.txt', 'add lost1.txt']],
    ]);
    expect(readFileSync(path.join(t.path, 'README.md'), 'utf8')).toBe('local edit\n');
  });

  it('every commit only the log of HEAD names: from git am, dropped by a reset, or undone by the next one', async () => {
    const patch = path.join(root, 'p.patch');
    const other = path.join(root, 'other');
    git(root, 'clone', '-q', origin, other);
    commit(other, 'patched.txt');
    writeFileSync(patch, `${git(other, 'format-patch', '-1', '--stdout')}\n`);
    const cases: [name: string, work: (dir: string) => void, lost: string][] = [
      ['am', (d) => git(d, 'am', '-q', patch), 'add patched.txt'],
      ['reset', (d) => (commit(d, 'dropped.txt'), git(d, 'reset', '-q', '--hard', 'HEAD~1')), 'add dropped.txt'],
      ['undone', (d) => (commit(d, 'tried.txt'), git(d, 'rm', '-q', 'tried.txt'), git(d, 'commit', '-q', '-m', 'undo')), 'add tried.txt'],
    ];
    for (const [name, work, lost] of cases) {
      const t = await make(name);
      git(t.path, 'checkout', '-q', '--detach');
      work(t.path);
      for (const back of [false, true]) {
        if (back) git(t.path, 'checkout', '-q', `task/${name}`);
        const r = await finish(t.path, { checkOnly: true });
        expect(r.blockers.flatMap((b) => b.items.map((i) => i.replace(/^[0-9a-f]{7,} /, ''))), name).toContain(lost);
      }
    }
  });

  it('the steps of a finished rebase are not lost work: its branch has the result, and its log the originals', async () => {
    const t = await make('x');
    commit(t.path, 'a.txt');
    for (const text of ['one\n', 'two\n', 'three\n']) {
      writeFileSync(path.join(t.path, 'a.txt'), text);
      git(t.path, 'commit', '-q', '-a', '--fixup', ':/add a.txt');
    }
    commit(repo, 'base.txt');
    git(t.path, '-c', 'sequence.editor=true', 'rebase', '-q', '-i', '--autosquash', 'main');
    git(t.path, 'push', '-q', 'origin', 'task/x');
    expect((await finish(t.path, { checkOnly: true })).blockers).toEqual([]);
  });

  it('a check that git cannot do keeps the worktree', async () => {
    const t = await make('x');
    git(t.path, 'checkout', '-q', '--detach');
    commit(t.path, 'lost.txt');
    git(t.path, 'checkout', '-q', 'task/x');
    // A git that fails only where it is asked for such commits.
    const bin = path.join(root, 'bin');
    mkdirSync(bin);
    const gitPath = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
    writeFileSync(path.join(bin, 'git'), `#!/bin/sh\n[ "$1" = rev-list ] && { echo 'fatal: out of memory' >&2; exit 128; }\nexec '${gitPath}' "$@"\n`, { mode: 0o755 });
    vi.stubEnv('PATH', `${bin}:${process.env.PATH}`);
    const r = await finish(t.path);
    vi.unstubAllEnvs();
    expect(r).toMatchObject({ removed: false, blockers: [{ text: 'git could not look for commits that are on no branch in the worktree: fatal: out of memory' }] });
    expect(existsSync(t.path)).toBe(true);
  });

  it('a file that is written after the last look, just before git removes the worktree', async () => {
    const t = await make('x');
    const late = path.join(t.path, 'notes.md');
    const bin = path.join(root, 'bin');
    mkdirSync(bin);
    const gitPath = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
    writeFileSync(path.join(bin, 'git'), `#!/bin/sh\ncase "$*" in "worktree remove"*) echo 'an hour of work' > '${late}';; esac\nexec '${gitPath}' "$@"\n`, { mode: 0o755 });
    vi.stubEnv('PATH', `${bin}:${process.env.PATH}`);
    const r = await finish(t.path);
    vi.unstubAllEnvs();
    expect(existsSync(late) && readFileSync(late, 'utf8')).toBe('an hour of work\n');
    expect(r).toMatchObject({ removed: false, blockers: [{ text: expect.stringContaining('git did not remove it') }] });
  });

  it('a git operation in progress, whose stash is in the worktree\'s own git folder', async () => {
    const t = await make('x');
    commit(t.path, 'a.txt');
    git(t.path, 'push', '-q', 'origin', 'task/x');
    writeFileSync(path.join(t.path, 'README.md'), 'uncommitted\n');
    git(t.path, '-c', "sequence.editor=sh -c 'sed s/^pick/edit/ \"$1\" > \"$1.x\" && mv \"$1.x\" \"$1\"' -", 'rebase', '-q', '-i', '--autostash', 'HEAD~1');
    expect(readFileSync(path.join(t.path, 'README.md'), 'utf8')).toBe('demo\n'); // the edit is out of sight
    expect((await finish(t.path)).blockers.map((b) => b.text)).toEqual(['a rebase is not finished in the worktree']);
    git(t.path, 'rebase', '--continue');
    expect(readFileSync(path.join(t.path, 'README.md'), 'utf8')).toBe('uncommitted\n');
    git(t.path, 'checkout', '-q', '.');
    git(t.path, 'bisect', 'start');
    expect((await finish(t.path)).blockers.map((b) => b.text)).toEqual(['a bisect is not finished in the worktree']);
    git(t.path, 'bisect', 'reset');
    expect((await finish(t.path)).removed).toBe(true);
  });

  it('hidden edits that are no plain files: another link target, a folder where the file was', async () => {
    symlinkSync('a', path.join(repo, 'link'));
    symlinkSync('a', path.join(repo, 'same'));
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'links');
    git(repo, 'push', '-q');
    const t = await make('x');
    git(t.path, 'update-index', '--skip-worktree', 'README.md', 'link', 'same');
    rmSync(path.join(t.path, 'link'));
    symlinkSync('b', path.join(t.path, 'link'));
    rmSync(path.join(t.path, 'README.md'));
    mkdirSync(path.join(t.path, 'README.md'));
    writeFileSync(path.join(t.path, 'README.md', 'work.txt'), 'work\n');
    const hidden = (await finish(t.path)).blockers.find((b) => b.text.includes('hidden from git'));
    expect(hidden?.items).toEqual(['README.md', 'link']);

    commit(repo, 'conf/a');
    git(repo, 'push', '-q');
    const u = await make('y');
    git(u.path, 'update-index', '--skip-worktree', 'conf/a');
    rmSync(path.join(u.path, 'conf'), { recursive: true });
    writeFileSync(path.join(u.path, 'conf'), 'my notes\n'); // a file where its folder was
    expect((await finish(u.path)).blockers.flatMap((b) => b.items)).toEqual(['conf']);
    expect(readFileSync(path.join(u.path, 'conf'), 'utf8')).toBe('my notes\n');
  });

  it("the task's own branch, while another one is checked out", async () => {
    const t = await make('x');
    commit(t.path, 'work.txt');
    git(t.path, 'switch', '-q', '-c', 'look', 'origin/main');
    const r = await finish(t.path, { branch: 'task/x' });
    expect(r.blockers).toMatchObject([{ text: 'task/x is not pushed to origin or merged into origin/main', items: [expect.stringContaining('add work.txt')] }]);
    git(t.path, 'push', '-q', 'origin', 'task/x');
    expect((await finish(t.path, { branch: 'task/x' })).removed).toBe(true);
  });

  it('lists every ignored file it would delete, however many', async () => {
    commit(repo, '.gitignore', '*.local\n');
    git(repo, 'push', '-q');
    const t = await make('x');
    const files = Array.from({ length: 25 }, (_, i) => `${String.fromCharCode(97 + i)}.local`);
    for (const f of files) writeFileSync(path.join(t.path, f), f);
    const r = await finish(t.path);
    expect(r.ignored).toEqual(files);
    expect(r.blockers[0]!.items).toEqual(files);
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

  it('what only its submodules hold is named, and no command is given that would delete it', async () => {
    const allow = ['-c', 'protocol.file.allow=always'];
    git(root, 'clone', '-q', '--bare', origin, 'lib.git');
    git(repo, ...allow, 'submodule', '--quiet', 'add', path.join(root, 'lib.git'), 'lib');
    git(repo, 'commit', '-q', '-m', 'sub');
    git(repo, 'push', '-q');
    const t = await make('x');
    const lib = path.join(t.path, 'lib');
    const found = async () => {
      const { blockers } = await finish(t.path);
      expect(JSON.stringify(blockers)).not.toContain('--force');
      return blockers.flatMap((b) => b.items);
    };
    mkdirSync(lib, { recursive: true });
    writeFileSync(path.join(lib, 'new.c'), 'work\n'); // not set up here: git says nothing of it
    expect(await found()).toEqual(['lib/new.c']);
    rmSync(path.join(lib, 'new.c'));
    git(t.path, ...allow, 'submodule', '--quiet', 'update', '--init');
    expect(await found()).toEqual([]);

    writeFileSync(path.join(lib, 'half.txt'), 'work\n'); // not committed there
    expect(await found()).toEqual(['lib', 'lib/half.txt']);
    rmSync(path.join(lib, 'half.txt'));
    git(lib, 'checkout', '-q', '-B', 'main', 'origin/main');
    commit(lib, 'fix.txt');
    const made = git(lib, 'rev-parse', 'HEAD');
    git(lib, 'tag', 'only-here');
    git(lib, 'reset', '-q', '--hard', 'origin/main'); // only its log and a tag name the commit now
    expect(await found()).toEqual([expect.stringMatching(/^lib: \w+ add fix\.txt$/)]);
    git(lib, 'push', '-q', 'origin', `${made}:refs/heads/fix`);
    expect(await found()).toEqual([]);
    writeFileSync(path.join(lib, 'README.md'), 'half of the work\n');
    git(lib, 'stash');
    expect((await found()).join()).toContain('WIP on main');
  });

  it('a stash of the branch, which stays in the repository', async () => {
    const t = await make('x');
    writeFileSync(path.join(t.path, 'README.md'), 'half of the work\n');
    git(t.path, 'stash');
    expect(await finish(t.path)).toMatchObject({ removed: true, text: expect.stringContaining('git stash on it stays too: stash@{0}') });
  });

  it('pushed commits, whatever git is set to show', async () => {
    execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', path.join(root, 'key')]);
    for (const [k, v] of [['gpg.format', 'ssh'], ['user.signingkey', path.join(root, 'key.pub')], ['commit.gpgsign', 'true'], ['log.showSignature', 'true'], ['color.ui', 'always']]) git(repo, 'config', k!, v!);
    const t = await make('x');
    commit(t.path, 'a.txt');
    git(t.path, 'push', '-q', 'origin', 'task/x');
    expect(await finish(t.path)).toMatchObject({ removed: true, blockers: [] });
  });

  it('a copied file that the project has no more, or has otherwise: it may be the last one', async () => {
    commit(repo, '.gitignore', '.env\n');
    git(repo, 'push', '-q');
    writeFileSync(path.join(repo, '.env'), 'KEY=1\n');
    const t = await make('x');
    await copyIntoWorktree(repo, t.path, ['.env']);
    writeFileSync(path.join(repo, '.env'), 'KEY=2\n');
    expect(await finish(t.path)).toMatchObject({ removed: false, ignored: ['.env'] });
    rmSync(path.join(repo, '.env'));
    expect(await finish(t.path)).toMatchObject({ removed: false, ignored: ['.env'] });
    writeFileSync(path.join(repo, '.env'), 'KEY=1\n'); // the usual case asks nothing
    expect(await finish(t.path)).toMatchObject({ removed: true, blockers: [] });
  });

  it('a link to the main folder in the place of the worktree, and touches nothing there', async () => {
    commit(repo, '.gitignore', '.env\n.claude/\n');
    git(repo, 'push', '-q');
    writeFileSync(path.join(repo, '.env'), 'KEY=1\n');
    const other = path.join(repo, '.claude/worktrees/other');
    git(repo, 'worktree', 'add', '-q', '-b', 'other', other);
    const link = path.join(root, 'link');
    symlinkSync(repo, link);
    const r = await finish(link, { deleteIgnored: { entries: ['.env', '.claude/'], listedAt: new Date(Date.now() + 1_000).toISOString() } });
    expect(r).toMatchObject({ removed: false, blockers: [{ text: 'its folder leads to another one now' }] });
    expect([existsSync(path.join(repo, '.env')), existsSync(other)]).toEqual([true, true]);
  });

  it('a worktree in it whose folder was deleted by hand, with a command that helps', async () => {
    const t = await make('x');
    git(t.path, 'worktree', 'add', '-q', '-b', 'sub', path.join(t.path, '.claude/worktrees/s'));
    rmSync(path.join(t.path, '.claude'), { recursive: true });
    const [blocker] = (await finish(t.path)).blockers;
    expect(blocker!.fix).toContain('git worktree prune');
    git(repo, 'worktree', 'prune');
    const alone = path.join(t.path, '.claude/worktrees/alone');
    git(t.path, 'worktree', 'add', '-q', '--detach', alone);
    commit(alone, 'only-here.txt');
    const made = git(alone, 'rev-parse', 'HEAD').slice(0, 7);
    rmSync(path.join(t.path, '.claude'), { recursive: true });
    expect((await finish(t.path)).blockers[0]!.fix).toContain(`keep its commit first with \`git branch <name> ${made}`);
    git(repo, 'worktree', 'prune');
    expect((await finish(t.path)).removed).toBe(true);
  });
});

describe('a removal that git does not complete', () => {
  // A git that ends as it does when a program goes on writing in `dir`: it lets go of the worktree, and files are left.
  const halfWay = (dir: string) => {
    const own = readFileSync(path.join(dir, '.git'), 'utf8').trim().slice('gitdir: '.length);
    const bin = path.join(root, 'bin');
    const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
    mkdirSync(bin);
    writeFileSync(path.join(bin, 'git'), `#!/bin/sh\n[ "$1 $2 $3" = "worktree remove ${dir}" ] || exec '${real}' "$@"\nrm -rf "$3"/.git '${own}'; echo mine > "$3/new.txt"; echo "Directory not empty" >&2; exit 255\n`, { mode: 0o755 });
    vi.stubEnv('PATH', `${bin}:${process.env.PATH}`);
  };
  afterEach(() => void vi.unstubAllEnvs());

  it('counts as removed, names the folder and deletes nothing that is left', async () => {
    writeFileSync(path.join(repo, 'local.txt'), 'S=1\n');
    const t = await make('x');
    await copyIntoWorktree(repo, t.path, ['local.txt']);
    halfWay(t.path);
    expect(await finish(t.path)).toMatchObject({ removed: true, blockers: [], text: expect.stringContaining(`still in ${t.path}`) });
    expect(readdirSync(t.path).sort()).toEqual(['README.md', 'new.txt']);
    expect((await listWorktrees(repo)).map((w) => w.path)).toEqual([repo]);
  });

  it('of a worktree in it keeps the one around it, though git ignores what is left', async () => {
    commit(repo, '.gitignore', '.claude/worktrees/\n');
    git(repo, 'push', '-q');
    const t = await make('x');
    const inner = path.join(t.path, '.claude/worktrees/s');
    git(t.path, 'worktree', 'add', '-q', '-b', 'sub', inner);
    halfWay(inner);
    const r = await finish(t.path);
    expect(r).toMatchObject({ removed: false, blockers: [{ text: `git removed the worktree at ${inner}, but files are still there` }] });
    expect(r.text).not.toContain('Nothing was deleted');
    expect(readFileSync(path.join(inner, 'new.txt'), 'utf8')).toBe('mine\n');
  });

  it('looks once more right before: what git would delete without a word keeps the worktree', async () => {
    commit(repo, '.gitignore', '.env\n');
    git(repo, 'push', '-q');
    const late: [task: string, write: (dir: string) => void][] = [
      ['ignored', (dir) => writeFileSync(path.join(dir, '.env'), 'SECRET=1\n')],
      ['hidden', (dir) => writeFileSync(path.join(dir, 'README.md'), 'mine\n')],
      ['detached', (dir) => commit(dir, 'late.txt')],
    ];
    for (const [name, write] of late) {
      const t = await make(name);
      git(t.path, 'checkout', '-q', '--detach');
      git(t.path, 'update-index', '--skip-worktree', 'README.md');
      const r = await finish(t.path, { inUse: async () => (write(t.path), []) });
      expect(r, name).toMatchObject({ removed: false, blockers: [{ text: 'the worktree was written to while the app checked it' }] });
      expect(existsSync(t.path), name).toBe(true);
    }
  });

  it('puts no old copy over a file that was written meanwhile', async () => {
    writeFileSync(path.join(repo, 'local.txt'), 'old\n');
    const t = await make('x');
    await copyIntoWorktree(repo, t.path, ['local.txt']);
    const bin = path.join(root, 'bin');
    const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
    mkdirSync(bin);
    writeFileSync(path.join(bin, 'git'), `#!/bin/sh\n[ "$1 $2" = "worktree remove" ] && echo new > '${t.path}/local.txt'\nexec '${real}' "$@"\n`, { mode: 0o755 });
    vi.stubEnv('PATH', `${bin}:${process.env.PATH}`);
    expect((await finish(t.path)).removed).toBe(false);
    expect(readFileSync(path.join(t.path, 'local.txt'), 'utf8')).toBe('new\n');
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
    // On a busy Mac the hook can take longer than that to come this far.
    for (let s = 1; !existsSync(pid) && s < 16; s *= 2) {
      await expect(make('x', { limits: { write: s * 1_000 } })).rejects.toThrow(new RegExp(`^Making the worktree timed out after ${s} s\\. .*Nothing was left behind`));
    }
    expect(existsSync(pid)).toBe(true);
    await vi.waitFor(() => expect(alive(pid)).toBe(false), 5_000); // it let go of its output; the system clears its number a moment later
    expect([readdirSync(path.join(root, 'wt', 'p')), git(repo, 'branch', '--list', 'task/*'), git(repo, 'worktree', 'list').split('\n').length]).toEqual([[], '', 1]);
    rmSync(hook);
    expect((await make('x')).branch).toBe('task/x');
  });

  it('a process a hook leaves running does not hold up the start', async () => {
    const pid = path.join(root, 'pid');
    writeFileSync(path.join(repo, '.git', 'hooks', 'post-checkout'), `#!/bin/sh\nsleep 60 &\necho $! > '${pid}'\n`, { mode: 0o755 });
    const started = Date.now();
    await make('x', { limits: { write: 20_000 } });
    expect(Date.now() - started).toBeLessThan(18_000);
    process.kill(Number(readFileSync(pid, 'utf8')));
  });

  it('a slow fetch says that the task starts from the last known base', async () => {
    git(repo, 'config', 'remote.origin.uploadpack', 'sleep 30; git-upload-pack');
    const t = await make('x', { limits: { fetch: 500 } });
    expect(t.notes).toEqual([{ level: 'warning', text: 'Could not fetch origin (timed out after 1 s); started from the last fetched origin/main, which may be old.' }]);
  });
});

it('a task starts from the base branch, also beside a tag or a branch with the same short name', async () => {
  git(repo, 'branch', 'origin/main'); // a slip with git checkout -b
  const newest = pushFromElsewhere(origin, root, 'newer.txt');
  expect(git((await make('a')).path, 'rev-parse', 'HEAD')).toBe(newest);
  git(repo, 'remote', 'remove', 'origin');
  git(repo, 'tag', 'main');
  commit(repo, 'later.txt');
  expect(git((await make('b')).path, 'rev-parse', 'HEAD')).toBe(git(repo, 'rev-parse', 'refs/heads/main'));
});

it('a branch whose name differs only in its letters is taken: on a Mac both are one file', async () => {
  git(repo, 'checkout', '-q', '-b', 'task/ABC-1');
  commit(repo, 'mine.txt');
  const mine = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'pack-refs', '--all');
  expect((await make('ABC-1')).branch).toBe('task/abc-1-2');
  expect(git(repo, 'rev-parse', 'HEAD')).toBe(mine);
});

it("a repository of another user is told apart from no repository, with git's own command for it", async () => {
  vi.stubEnv('GIT_TEST_ASSUME_DIFFERENT_OWNER', '1'); // git's own switch for its tests
  try {
    expect(await repoProblem(repo)).toMatch(/belongs to another user.*git config --global --add safe\.directory/);
  } finally {
    vi.unstubAllEnvs();
  }
  expect(await repoProblem(root)).toContain('is not a git repository');
});

describe('a start takes back only what it made', () => {
  it('two projects in one repository start the same name at once: both get a branch of their own', async () => {
    mkdirSync(path.join(repo, 'pkg'));
    for (let i = 0; i < 3; i++) {
      const both = await Promise.all([make(`Fix ${i}`, { projectName: 'A' }), make(`Fix ${i}`, { projectName: 'B', repoPath: path.join(repo, 'pkg') })]);
      expect(both.map((t) => t.branch).sort()).toEqual([`task/fix-${i}`, `task/fix-${i}-2`]);
      for (const t of both) expect(git(t.path, 'rev-parse', 'HEAD')).toBe(git(repo, 'rev-parse', t.branch));
    }
  });

  it('a worktree whose folder was moved away keeps its entry, locked or not', async () => {
    for (const locked of [false, true]) {
      const name = locked ? 'locked' : 'same';
      const t = await make(name);
      git(t.path, 'branch', '-m', `feat/${name}`);
      writeFileSync(path.join(t.path, 'staged.txt'), 'work\n');
      git(t.path, 'add', 'staged.txt');
      if (locked) git(repo, 'worktree', 'lock', t.path);
      const moved = path.join(root, `moved-${name}`);
      renameSync(t.path, moved);
      expect(path.basename((await make(name)).path)).toBe(`${name}-2`);
      expect(git(moved, 'status', '--short')).toBe('A  staged.txt');
    }
  });
});

it('files to copy: plain files only, each linked folder once, and links into the worktree where the same file is there', async () => {
  const p = (...parts: string[]) => path.join(repo, ...parts);
  commit(repo, 'tracked/index.js');
  git(repo, 'push', '-q');
  mkdirSync(p('node_modules'));
  execFileSync('mkfifo', [p('node_modules', 'pipe')]);
  symlinkSync('../tracked', p('node_modules', 'tracked'));
  for (let i = 0; i < 12; i++) {
    mkdirSync(p('packages', `p${i}`, 'node_modules'), { recursive: true });
    writeFileSync(p('packages', `p${i}`, 'index.js'), `${i}\n`);
    for (let j = 0; j < 12; j++) if (j !== i) symlinkSync(`../../p${j}`, p('packages', `p${i}`, 'node_modules', `p${j}`));
    symlinkSync(`../packages/p${i}`, p('node_modules', `p${i}`));
  }
  const t = await make('x');
  const said = await copyIntoWorktree(repo, t.path, ['node_modules']);
  expect(said).toEqual([
    { level: 'warning', text: 'Did not copy node_modules/pipe: it is not a file, a folder or a link.' },
    { level: 'info', text: 'Copied node_modules.' },
  ]);
  const copy = path.join(t.path, 'node_modules');
  expect(execFileSync('find', [copy, '-name', 'index.js', '-type', 'f'], { encoding: 'utf8' }).trim().split('\n')).toHaveLength(12);
  for (let i = 0; i < 12; i++) expect(readFileSync(path.join(copy, 'p11', 'node_modules', 'p3', 'node_modules', `p${i === 3 ? 4 : i}`, 'index.js'), 'utf8')).toBe(`${i === 3 ? 4 : i}\n`);
  expect(readlinkSync(path.join(copy, 'tracked'))).toBe('../tracked');
  writeFileSync(path.join(copy, 'tracked', 'index.js'), 'task\n');
  writeFileSync(path.join(copy, 'p11', 'node_modules', 'p3', 'index.js'), 'task\n');
  expect([readFileSync(p('tracked', 'index.js'), 'utf8'), readFileSync(p('packages', 'p3', 'index.js'), 'utf8')]).toEqual(['tracked/index.js\n', '3\n']);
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
  const said = await copyIntoWorktree(repo, t.path, ['.env', 'conf']);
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

it('git never tidies up by itself for the engine, whatever else is set for it, and what is set stays', async () => {
  git(repo, 'config', 'maintenance.auto', 'true');
  for (const [key, value] of [['COUNT', '1'], ['KEY_0', 'user.name'], ['VALUE_0', 'Theirs']] as const) vi.stubEnv(`GIT_CONFIG_${key}`, value);
  try {
    const says = async (key: string, env?: NodeJS.ProcessEnv) => (await engineGit(repo, ['config', '--get', key], { env })).out;
    const asked = ['maintenance.auto', 'gc.auto', 'user.name'];
    expect(await Promise.all(asked.map((key) => says(key)))).toEqual(['false', '0', 'Theirs']);
    const own = { GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_1: 'merge.renormalize', GIT_CONFIG_VALUE_1: 'no' };
    expect(await Promise.all([...asked, 'merge.renormalize'].map((key) => says(key, own)))).toEqual(['false', '0', 'Theirs', 'no']);
  } finally {
    vi.unstubAllEnvs();
  }
});

it.runIf(process.platform === 'darwin')("runs the git that /usr/bin/git stands in for, with the same git for its hooks; another git of the user's stays", async () => {
  const file = (dir: string, text = '#!/bin/sh\n') => {
    mkdirSync(path.join(root, dir, 'usr/bin'), { recursive: true });
    writeFileSync(path.join(root, dir, 'usr/bin/git'), text, { mode: 0o755 });
    return path.join(root, dir, 'usr/bin/git');
  };
  const PATH = '/usr/bin:/bin';
  const config = path.join(root, 'gitconfig'); // of the user
  vi.stubEnv('GIT_CONFIG_COUNT', '0');
  vi.stubEnv('GIT_CONFIG_GLOBAL', config);
  const says = (version: string) => `#!/bin/sh\n[ "$1" = --version ] || exec /usr/bin/git "$@"\necho 'git version ${version}'\n`;
  const tools = file('tools', says('2.54.0 (Apple Git-157)'));
  try {
    expect(await findGit(PATH, async () => path.join(root, 'tools'))).toEqual({ version: '2.54.0', userSays: false });
    expect(gitCommand()).toBe(tools);
    rmSync(tools); // taken away later
    expect(gitCommand()).toBe('git');
    file('tools', says('2.54.0'));
    expect(await findGit(PATH, async () => null)).toEqual({ version: null, userSays: false }); // no tools: to ask would open the window that offers them
    expect(gitCommand()).toBe('git');
    expect(await findGit(`${path.dirname(file('brew', says('2.55.0')))}:${PATH}`, async () => path.join(root, 'tools'))).toEqual({ version: '2.55.0', userSays: false });
    expect(gitCommand()).toBe('git');
    for (const [key, own] of [['maintenance.autoDetach', true], ['gc.autoDetach', true], ['maintenance.auto', true], ['gc.auto', false]] as const) {
      writeFileSync(config, '');
      git(root, 'config', '--file', config, key, 'true');
      expect((await findGit(PATH, async () => path.join(root, 'tools'))).userSays, key).toBe(own);
    }

    await findGit(PATH);
    const seen = path.join(root, 'seen');
    writeFileSync(path.join(repo, '.git/hooks/post-checkout'), `#!/bin/sh\n{ command -v git; git --exec-path; echo "$GIT_EXEC_PATH"; } > '${seen}'\n`, { mode: 0o755 });
    execFileSync('/usr/bin/git', ['-C', repo, 'checkout', '--quiet', '-b', 'side']);
    const before = readFileSync(seen, 'utf8');
    rmSync(seen);
    await make('x');
    expect(readFileSync(seen, 'utf8')).toBe(before);
  } finally {
    vi.unstubAllEnvs();
    await findGit('');
  }
});
