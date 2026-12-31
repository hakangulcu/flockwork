// A task's branch on its way into the base, on real git repositories: first without an engine, then with chats around it.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { abortMerge, compareLink, mergeChanges, mergeDiff, mergedWork, type MergeOptions, mergeState, mergeTask, pushTask, seeRemote, type TaskBranch, unsureSubmodules } from '../../src/engine/merge.js';
import { finishWorktree, makeWorktree } from '../../src/engine/worktrees.js';
import type { ChatAgent, EngineEvent, Id, MergeState, Task, Trail, TranscriptItem } from '../../src/shared/protocol.js';
import { gate, git, makeRepo, pushFromElsewhere, startHarness, type Harness } from './harness.js';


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
const status = (dir: string) => git(dir, 'status', '--porcelain');
const clean = (dir: string) => status(dir) === '';
// What the panel does: looks, and sends back the commits it showed.
const merge = async (o?: MergeOptions) => mergeTask(t, (await mergeState(t)).at, o);
const push = async (o?: MergeOptions) => pushTask(t, (await mergeState(t)).at.head, o);

describe('without a remote', () => {
  it('moves the base by fast-forward where it is checked out; unrelated edits there stay', async () => {
    await start('İzmir gezisi');
    expect((await mergeState(t)).step).toBe('empty');
    commit(t.worktreePath, 'a.txt');
    write(repo, 'README.md', 'my own edit\n');
    const shown = await mergeState(t);
    expect(shown).toMatchObject({ way: 'merge', step: 'ready', branch: 'task/izmir-gezisi', base: 'main', commits: 1, behind: false, at: { head: at(t.branch), base: at('main') } });
    commit(t.worktreePath, 'unseen.txt');
    await mergeTask(t, shown.at);
    expect(at('main')).toBe(shown.at.head);
    expect([readFileSync(path.join(repo, 'a.txt'), 'utf8'), readFileSync(path.join(repo, 'README.md'), 'utf8')]).toEqual(['a.txt\n', 'my own edit\n']);
    await merge();
    expect((await mergeState(t)).step).toBe('landed');
  });

  it('makes the merge commit when the base went on, checked out or not, and does not touch the task worktree', async () => {
    await start('x');
    git(repo, 'config', 'commit.gpgSign', 'true');
    const signer = path.join(root, 'signer');
    writeFileSync(signer, '#!/bin/sh\ncat >/dev/null\necho "[GNUPG:] SIG_CREATED " >&2\necho signed\n', { mode: 0o755 });
    git(repo, 'config', 'gpg.program', signer);
    commit(t.worktreePath, 'a.txt');
    commit(repo, 'README.md', 'base\n');
    commit(repo, 'new.txt');
    const shown = await mergeState(t);
    expect(shown).toMatchObject({ step: 'ready', behind: true });
    write(t.worktreePath, 'README.md', 'the coder goes on\n');
    write(t.worktreePath, 'new.txt', 'the coder goes on\n');
    await mergeTask(t, shown.at);
    expect(git(repo, 'log', '-1', '--format=%P|%s|%an', 'main')).toBe(`${shown.at.base} ${shown.at.head}|Merge branch 'task/x' into main|Test`);
    expect(git(repo, 'cat-file', 'commit', 'main')).toContain('\ngpgsig signed');
    expect([clean(repo), existsSync(path.join(repo, 'a.txt')), at(t.branch), status(t.worktreePath)]).toEqual([true, true, shown.at.head, 'M README.md\n?? new.txt']);
    for (const f of ['README.md', 'new.txt']) expect(readFileSync(path.join(t.worktreePath, f), 'utf8')).toBe('the coder goes on\n');

    git(t.worktreePath, 'reset', '-q', '--hard');
    rmSync(path.join(t.worktreePath, 'new.txt'));
    expect((await mergeState(t)).step).toBe('landed');
    commit(t.worktreePath, 'b.txt');
    git(repo, 'checkout', '-q', '-b', 'other');
    const before = at('main');
    await merge();
    expect(git(repo, 'log', '-1', '--format=%P', 'main')).toBe(`${before} ${at(t.branch)}`);
    expect([git(repo, 'branch', '--show-current'), clean(repo), existsSync(path.join(repo, 'b.txt'))]).toEqual(['other', true, false]);
  });

  it('names the files in the way in the base checkout, and leaves them', async () => {
    commit(repo, '.gitignore', 'ignored\n.env\n');
    for (const f of ['Name.txt', 'conf/a', 'deep/b']) commit(repo, f);
    await start('x');
    for (const f of ['README.md', 'ignored', 'new ş.txt', 'dir/file', 'deep/b']) commit(t.worktreePath, f, 'of the task\n');
    git(t.worktreePath, 'mv', '-f', 'Name.txt', 'name.txt');
    git(t.worktreePath, 'rm', '-q', 'conf/a');
    commit(t.worktreePath, 'conf', 'a file now\n');
    expect((await mergeState(t)).step).toBe('ready'); // a name in other case, and a folder of the base alone, are in nobody's way
    const before = at('main');
    const mine: [file: string, named: string][] = [['README.md', 'README.md'], ['ignored', 'ignored'], ['new ş.txt', 'new ş.txt'], ['dir', 'dir'], ['conf/.env', 'conf/.env'], ['deep', 'deep']];
    for (const [file, named] of mine) {
      if (file === 'deep') rmSync(path.join(repo, file), { recursive: true });
      write(repo, file, 'mine\n');
      expect((await mergeState(t)).blocker, file).toMatchObject({ text: 'files in your checkout of main are in the way', items: [named], ask: null });
      await expect(merge(), file).rejects.toThrow(`are in the way, so nothing was merged: ${named}`);
      expect([at('main'), readFileSync(path.join(repo, file), 'utf8')]).toEqual([before, 'mine\n']);
      rmSync(path.join(repo, file));
      git(repo, 'checkout', '-q', '.');
    }
    git(repo, 'update-index', '--skip-worktree', 'README.md');
    write(repo, 'README.md', 'mine\n');
    expect((await mergeState(t)).blocker?.items).toEqual(['README.md']);
    git(repo, 'update-index', '--no-skip-worktree', 'README.md');
    // What is the same as in the task is not in the way: what a crash left, or a patch applied by hand.
    for (const f of ['README.md', 'ignored', 'dir/file']) write(repo, f, 'of the task\n');
    git(repo, 'add', 'README.md');
    expect((await mergeState(t)).step).toBe('ready');
    await merge();
    expect([at('main'), clean(repo)]).toEqual([at(t.branch), true]);
  });

  it('after a fast-forward that fails late it says what is in the checkout, touches none of it, and Merge again finishes', async () => {
    writeFileSync(path.join(repo, '.git', 'info', 'attributes'), '*.bin filter=f\n');
    git(repo, 'config', 'filter.f.required', 'true');
    for (const f of ['clean', 'smudge']) git(repo, 'config', `filter.f.${f}`, 'cat');
    const refs = path.join(repo, '.git', 'refs', 'heads', 'main.lock');
    const refuse = path.join(repo, '.git', 'hooks', 'reference-transaction');
    const causes: [name: string, why: RegExp, make: () => void, remove: () => void][] = [
      ['lock', /main\.lock/, () => writeFileSync(refs, ''), () => rmSync(refs)],
      ['hook', /main is protected/, () => hook('reference-transaction', '[ "$1" = prepared ] && grep -q refs/heads/main && { echo "main is protected" >&2; exit 1; }; exit 0'), () => rmSync(refuse)],
      ['filter', /smudge filter f failed/, () => git(repo, 'config', 'filter.f.smudge', 'false'), () => git(repo, 'config', 'filter.f.smudge', 'cat')],
    ];
    git(repo, 'remote', 'remove', 'origin');
    for (const [name, why, make, remove] of causes) {
      for (const f of ['changed', 'gone', 'Name.txt', 'conf/a', 'file']) commit(repo, `${name}/${f}`);
      t = { ...(await makeWorktree({ repoPath: repo, projectName: 'P', taskName: name, baseBranch: 'main', root: path.join(root, 'wt') }).then((w) => ({ worktreePath: w.path, branch: w.branch }))), repoPath: repo, baseBranch: 'main', codeWorktreePath: null };
      git(t.worktreePath, 'mv', '-f', `${name}/Name.txt`, `${name}/name.txt`);
      git(t.worktreePath, 'rm', '-q', `${name}/gone`, `${name}/conf/a`, `${name}/file`);
      for (const f of ['changed', 'new', 'conf', 'file/in', 'z.bin']) commit(t.worktreePath, `${name}/${f}`, 'of the task\n');
      const before = at('main');
      write(repo, 'notes', 'mine\n');
      make();
      const said = await merge().then(() => 'merged', (e: Error) => e.message);
      expect(said, name).toMatch(/^git stopped half-way\. main did not move, but these files of the branch are already in your checkout: .*\. Press Merge again to finish\.\n/);
      for (const f of ['changed', 'gone', 'new', 'file/in']) expect(said).toContain(`${name}/${f}`);
      expect(said).toMatch(why);
      expect(at('main')).toBe(before);
      expect(readFileSync(path.join(repo, name, 'new'), 'utf8')).toBe('of the task\n');
      remove();
      expect(await mergeState(t), name).toMatchObject({ step: 'ready' });
      await merge();
      expect([at('main'), status(repo)], name).toEqual([at(t.branch), '?? notes']);
    }
  });

  it('never moves another branch without a word when the user switches while it merges', async () => {
    commit(repo, '.gitattributes', 'README.md filter=f\n');
    await start('x');
    commit(t.worktreePath, 'README.md', 'task\n');
    const shown = await mergeState(t);
    const { base, head } = shown.at;
    git(repo, 'config', 'filter.f.smudge', 'cat');
    git(repo, 'config', 'filter.f.clean', 'git switch -q -c before; cat'); // just before git merges
    await expect(mergeTask(t, shown.at)).rejects.toThrow(/^main did not move, and your checkout is as it was\.\nAnother branch was checked out there meanwhile\.$/);
    expect([at('main'), at('before'), git(repo, 'branch', '--show-current')]).toEqual([base, base, 'before']);

    git(repo, 'config', 'filter.f.clean', 'cat');
    git(repo, 'switch', '-q', 'main');
    git(repo, 'config', 'filter.f.smudge', 'git switch -q -c hotfix; cat'); // while it writes
    await expect(mergeTask(t, shown.at)).rejects.toThrow(`hotfix moved to the merge instead of main: it was checked out in ${repo} while git worked. Before that it was at ${base}. main did not move.`);
    expect([at('main'), at('hotfix')]).toEqual([base, head]);
  });

  it('keeps every file that is saved in the checkout while a merge fails', async () => {
    const files = 150;
    for (let i = 0; i < files; i++) write(repo, `old/${i}`, 'old\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'many');
    await start('x');
    for (let i = 0; i < files; i++) for (const d of ['old', 'new']) write(t.worktreePath, `${d}/${i}`, 'of the task\n');
    git(t.worktreePath, 'add', '.');
    git(t.worktreePath, 'commit', '-q', '-m', 'all');
    writeFileSync(path.join(repo, '.git', 'refs', 'heads', 'main.lock'), '');
    const shown = await mergeState(t);
    const saved = new Map<string, string>();
    let n = 0;
    const editor = setInterval(() => {
      const file = path.join(repo, n % 2 ? 'old' : 'new', String((n * 7) % files));
      const text = n % 3 ? 'mine\n' : 'of the task\n'; // also the same as in the task: copied by hand
      n++;
      // Only where git has been: what is saved earlier is in the way, or in a race with git itself.
      if (!existsSync(file) || readFileSync(file, 'utf8') !== 'of the task\n') return;
      writeFileSync(file, text);
      saved.set(file, text);
    }, 5);
    const said = await mergeTask(t, shown.at).then(() => 'merged', (e: Error) => e.message);
    clearInterval(editor);
    expect(saved.size).toBeGreaterThan(5);
    for (const [file, text] of saved) expect(readFileSync(file, 'utf8'), file).toBe(text);
    expect(said).toMatch(/^git stopped half-way\. main did not move/);
  });

  it('foresees a conflict without touching anything; one left in the worktree can be dropped, or resolved and merged', async () => {
    await start('x');
    commit(t.worktreePath, 'README.md', 'task\n');
    commit(repo, 'README.md', 'base\n');
    expect(await mergeState(t)).toMatchObject({ step: 'conflict', conflicts: ['README.md'], unfinished: false });
    expect(clean(t.worktreePath)).toBe(true);
    const mergeByHand = () => expect(() => git(t.worktreePath, 'merge', '-q', 'main')).toThrow();
    mergeByHand();
    expect(await mergeState(t)).toMatchObject({ step: 'conflict', conflicts: ['README.md'], unfinished: true });
    await abortMerge(t.worktreePath);
    expect([clean(t.worktreePath), readFileSync(path.join(t.worktreePath, 'README.md'), 'utf8')]).toEqual([true, 'task\n']);
    mergeByHand();
    commit(t.worktreePath, 'README.md', 'both\n');
    await merge();
    expect(readFileSync(path.join(repo, 'README.md'), 'utf8')).toBe('both\n');
  });

  it('a squash merge counts as landed, as in Finish, also when the base went on at the same lines', async () => {
    await start('x');
    commit(t.worktreePath, 'README.md', 'task\n');
    git(repo, 'merge', '-q', '--squash', t.branch);
    git(repo, 'commit', '-q', '-m', 'squashed');
    commit(repo, 'README.md', 'more\n');
    expect((await mergeState(t)).step).toBe('landed');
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
    git(t.worktreePath, 'checkout', '-q', t.branch);
    const inner = path.join(t.worktreePath, '.claude/worktrees/s');
    git(t.worktreePath, 'worktree', 'add', '-q', '-b', 'sub', inner);
    write(inner, 'two.txt', 'x');
    expect((await mergeState({ ...t, codeWorktreePath: inner })).blocker).toMatchObject({ text: `the worktree at ${inner} has uncommitted changes`, items: ['two.txt'], ask: 'commit' });
    git(repo, 'checkout', '-q', '-b', 'other');
    const gone = path.join(root, 'gone');
    git(repo, 'worktree', 'add', '-q', gone, 'main');
    rmSync(gone, { recursive: true });
    expect((await mergeState(t)).blocker).toMatchObject({ text: `main is checked out in a folder that is gone: ${gone}`, ask: null });
  });

  it('keeps back a submodule commit that nobody else could get, until it is pushed or in the user\'s own copy', async () => {
    const lib = path.join(root, 'lib.git');
    git(root, 'clone', '-q', '--bare', origin, lib);
    const allow = ['-c', 'protocol.file.allow=always'];
    git(repo, ...allow, 'submodule', '--quiet', 'add', lib, 'lib');
    git(repo, 'commit', '-q', '-m', 'sub');
    await start('x');
    git(t.worktreePath, ...allow, 'submodule', '--quiet', 'update', '--init');
    const inTask = path.join(t.worktreePath, 'lib');
    write(inTask, 'half.txt', 'work\n'); // not committed there
    expect((await mergeState(t)).blocker).toMatchObject({ text: 'the worktree has uncommitted changes', items: ['lib'] });
    rmSync(path.join(inTask, 'half.txt'));
    commit(inTask, 'fix.txt');
    git(t.worktreePath, 'commit', '-q', '-am', 'bump lib');
    const made = at('HEAD', inTask);
    expect((await mergeState(t)).blocker).toMatchObject({ text: expect.stringContaining('only its worktree has'), items: [`lib: ${made.slice(0, 7)}`], ask: null });
    git(path.join(repo, 'lib'), 'fetch', '-q', inTask, 'HEAD');
    expect((await mergeState(t)).step).toBe('ready');
    git(repo, 'remote', 'add', 'origin', origin); // with a push, that copy helps nobody
    git(repo, 'fetch', '-q');
    expect((await mergeState(t)).step).toBe('blocked');
    git(repo, 'update-ref', '-d', 'refs/remotes/origin/main'); // nor does it help when the base is gone there
    expect((await mergeState(t)).blocker).toMatchObject({ items: [`lib: ${made.slice(0, 7)}`] });
    git(inTask, 'push', '-q', 'origin', 'HEAD:refs/heads/fix');
    expect((await mergeState(t)).step).toBe('ready');
  });

  it('asks the remote of a submodule when no branch here has the commit, and keeps nothing back when that settles nothing', async () => {
    const lib = path.join(root, 'lib.git');
    git(root, 'clone', '-q', '--bare', origin, lib);
    const allow = ['-c', 'protocol.file.allow=always'];
    git(repo, ...allow, 'submodule', '--quiet', 'add', lib, 'lib');
    git(repo, 'commit', '-q', '-m', 'sub');
    await start('x');
    git(t.worktreePath, ...allow, 'submodule', '--quiet', 'update', '--init');
    const inTask = path.join(t.worktreePath, 'lib');
    const bump = (file: string) => {
      commit(inTask, file);
      git(t.worktreePath, 'commit', '-q', '-am', `lib with ${file}`);
    };
    // As a clone of one branch (shallow = true): a push of another one leaves no ref here.
    git(inTask, 'config', 'remote.origin.fetch', '+refs/heads/main:refs/remotes/origin/main');
    bump('one.txt');
    git(inTask, 'push', '-q', 'origin', 'HEAD:refs/heads/fix');
    expect((await mergeState(t)).step).toBe('ready');
    expect(await unsureSubmodules(t, (await mergeState(t)).at)).toBeNull();
    bump('two.txt');
    expect((await mergeState(t)).step).toBe('blocked');
    bump('three.txt');
    git(inTask, 'remote', 'set-url', 'origin', path.join(root, 'not-there'));
    const { step, at: shown } = await mergeState(t);
    expect(step).toBe('ready');
    expect(await unsureSubmodules(t, shown)).toContain(`lib at ${at('HEAD', inTask).slice(0, 7)}`);
  });

  it('a merge commit that fails, is slow or is cancelled leaves everything as it was', async () => {
    await start('x');
    commit(t.worktreePath, 'a.txt');
    commit(repo, 'base.txt');
    const before = [at('main'), at(t.branch)];
    const asBefore = () => expect([at('main'), at(t.branch), clean(repo), clean(t.worktreePath)]).toEqual([...before, true, true]);
    git(repo, 'config', 'commit.gpgSign', 'true');
    const signer = path.join(root, 'signer');
    git(repo, 'config', 'gpg.program', signer);
    writeFileSync(signer, '#!/bin/sh\necho "no secret key" >&2; exit 1\n', { mode: 0o755 });
    await expect(merge()).rejects.toThrow(/^git did not make the merge commit, so main did not move:\n[^]*no secret key/);
    asBefore();
    const runs = path.join(root, 'runs');
    writeFileSync(signer, `#!/bin/sh\ntouch '${runs}'; sleep 30\n`);
    await expect(merge({ limits: { write: 1_000 } })).rejects.toThrow('timed out after 1 s');
    asBefore();
    rmSync(runs, { force: true });
    const stop = new AbortController();
    const said = expect(merge({ signal: stop.signal })).rejects.toThrow('was cancelled');
    while (!existsSync(runs)) await new Promise((r) => setTimeout(r, 20));
    stop.abort(new Error('was cancelled'));
    await said;
    asBefore();

    git(repo, 'config', 'commit.gpgSign', 'false');
    hook('post-merge', 'sleep 30'); // the base has moved by then
    await merge({ limits: { write: 1_000 } });
    expect([(await mergeState(t)).step, clean(repo)]).toEqual(['landed', true]);
  });
});

describe('whether the work of the branch is merged', () => {
  const baseWentOn = () => {
    pushFromElsewhere(origin, root, 'base.txt');
    git(t.worktreePath, 'fetch', '-q', 'origin', 'main');
  };
  const squashed = () => {
    const there = mkdtempSync(path.join(root, 'github-'));
    git(there, 'clone', '-q', origin, '.');
    git(there, 'fetch', '-q', repo, t.branch);
    git(there, 'merge', '-q', '--squash', 'FETCH_HEAD');
    git(there, 'commit', '-q', '-m', 'the task (#1)');
    git(there, 'push', '-q', 'origin', 'HEAD:main');
    git(t.worktreePath, 'fetch', '-q', 'origin');
  };
  const revert = () => git(t.worktreePath, 'revert', '--no-edit', 'HEAD');

  it.each<[string, () => unknown]>([
    ['an empty commit', () => git(t.worktreePath, 'commit', '-q', '--allow-empty', '-m', 'start')],
    ['a commit and its revert, also around a merge of the base', () => (commit(t.worktreePath, 'a.txt'), baseWentOn(), git(t.worktreePath, 'merge', '-q', '--no-edit', 'FETCH_HEAD'), git(t.worktreePath, 'rm', '-q', 'a.txt'), git(t.worktreePath, 'commit', '-q', '-m', 'drop it'))],
    ['the base by FETCH_HEAD', () => (baseWentOn(), git(t.worktreePath, 'merge', '-q', 'FETCH_HEAD'))],
    ['the base by its upstream', () => (baseWentOn(), git(t.worktreePath, 'branch', '-q', '-u', 'origin/main'), git(t.worktreePath, 'pull', '-q', '--ff-only'))],
    ['the base in a merge commit', () => (baseWentOn(), git(t.worktreePath, 'merge', '-q', '--no-ff', '--no-edit', 'FETCH_HEAD'))],
  ])('no: there is only %s', async (_name, act) => {
    await start('x', true);
    act();
    expect((await mergedWork(t)).merged).toBe(false);
    expect(['empty', 'ready']).toContain((await mergeState(t)).step);
  });

  it.each<[string, () => unknown]>([
    ['the branch was reset to the base', () => git(t.worktreePath, 'reset', '-q', '--hard', 'origin/main')],
    ['the branch took the base in', () => git(t.worktreePath, 'merge', '-q', '--no-edit', 'origin/main')],
    ['what came after it was reverted', () => (commit(t.worktreePath, 'b.txt'), revert())],
  ])('yes, seen late too, once it was squashed and %s; the branch log shows signatures', async (_name, act) => {
    await start('x', true);
    const signer = path.join(root, 'signer');
    writeFileSync(signer, '#!/bin/sh\ncat >/dev/null\necho "[GNUPG:] SIG_CREATED " >&2\necho signed\n', { mode: 0o755 });
    for (const [k, v] of [['gpg.program', signer], ['commit.gpgSign', 'true'], ['log.showSignature', 'true']]) git(repo, 'config', k!, v!);
    commit(t.worktreePath, 'a.txt');
    const work = at(t.branch);
    expect(await mergedWork(t)).toEqual({ work, merged: false });
    squashed();
    act();
    expect(await mergedWork(t)).toEqual({ work, merged: true });
  });

  it('a commit that was dropped before the merge does not hide it', async () => {
    await start('x', true);
    commit(t.worktreePath, 'a.txt');
    const work = at(t.branch);
    commit(t.worktreePath, 'b.txt');
    git(t.worktreePath, 'reset', '-q', '--hard', 'HEAD~1');
    expect(await mergedWork(t)).toEqual({ work, merged: false });
    squashed();
    // Ended half way, it says nothing, and remembers nothing.
    await expect(mergedWork(t, AbortSignal.abort(new Error('the user goes first')))).rejects.toThrow('the user goes first');
    expect(await mergedWork(t)).toEqual({ work, merged: true });
  });
});

describe('what the user sees before the click', () => {
  it("lists the task's own changes although the base went on, reads their diffs, runs no tool and writes nothing", async () => {
    const lines = Array.from({ length: 20 }, (_, i) => `line ${i}`);
    const text = (l: string[]) => `${l.join('\n')}\n`;
    for (const f of ['both.txt', 'old name.txt', 'picked.txt']) write(repo, f, text(lines));
    write(repo, 'gone.txt', 'one\ntwo\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'start');
    await start('x');
    const wt = t.worktreePath;
    write(wt, 'both.txt', text(lines.with(1, 'task')));
    write(wt, 'picked.txt', text(lines.with(1, 'on both branches')));
    git(wt, 'mv', 'old name.txt', 'ağaç evi\n.txt');
    write(wt, 'ağaç evi\n.txt', text([...lines, 'more']));
    git(wt, 'rm', '-q', 'gone.txt');
    write(wt, 'gone.txt/inside.txt', 'a file became a folder\n');
    write(wt, 'logo.png', '\0\x01');
    write(wt, 'long.txt', `${'x'.repeat(2100)}\n`.repeat(3000));
    git(wt, 'add', '.');
    git(wt, 'commit', '-q', '-m', 'the work');
    for (let i = 1; i <= 6; i++) git(wt, 'commit', '-q', '--allow-empty', '-m', `step ${i}`);
    write(wt, 'uncommitted.txt', 'not in the merge\n');
    write(repo, 'both.txt', text(lines.with(18, 'base')));
    write(repo, 'picked.txt', text(lines.with(1, 'on both branches')));
    commit(repo, 'theirs.txt');
    git(repo, 'commit', '-qam', 'the base goes on');

    const marker = path.join(root, 'a-tool-ran');
    const tool = path.join(root, 'tool');
    writeFileSync(tool, `#!/bin/sh\ntouch '${marker}'\n`, { mode: 0o755 });
    for (const key of ['diff.external', 'diff.mine.command', 'diff.mine.textconv']) git(repo, 'config', key, tool);
    git(repo, 'config', 'color.ui', 'always');
    writeFileSync(path.join(repo, '.git', 'info', 'attributes'), '*.txt diff=mine\n');
    const all = () => git(repo, 'count-objects', '-v') + git(repo, 'for-each-ref') + status(repo) + status(wt);
    const before = all();

    const shown = { head: at(t.branch), base: at('main') };
    const c = (await mergeChanges(t, shown))!;
    expect(c).toMatchObject({ commits: ['step 6', 'step 5', 'step 4', 'step 3', 'step 2'], commitCount: 7, fileCount: 6 });
    expect(Object.fromEntries(c.files.map(({ path: p, ...f }) => [p, f]))).toEqual({
      'ağaç evi\n.txt': { kind: 'renamed', from: 'old name.txt', lines: { added: 1, removed: 0 } },
      'both.txt': { kind: 'changed', from: null, lines: { added: 1, removed: 1 } },
      'gone.txt': { kind: 'deleted', from: null, lines: { added: 0, removed: 2 } },
      'gone.txt/inside.txt': { kind: 'new', from: null, lines: { added: 1, removed: 0 } },
      'logo.png': { kind: 'new', from: null, lines: null },
      'long.txt': { kind: 'new', from: null, lines: { added: 3000, removed: 0 } },
    });
    const diff = async (file: string) => (await mergeDiff(t, shown, file))!;
    expect(await diff('both.txt')).toEqual({ path: 'both.txt', created: false, truncated: false, hunks: [{ oldStart: 1, newStart: 1, lines: [' line 0', '-line 1', '+task', ' line 2', ' line 3', ' line 4'] }] });
    expect((await diff('ağaç evi\n.txt')).hunks).toEqual([{ oldStart: 18, newStart: 18, lines: [' line 17', ' line 18', ' line 19', '+more'] }]);
    expect((await diff('gone.txt')).hunks).toEqual([{ oldStart: 1, newStart: 0, lines: ['-one', '-two'] }]);
    expect(await diff('gone.txt/inside.txt')).toMatchObject({ created: true, hunks: [{ lines: ['+a file became a folder'] }] });
    const long = await diff('long.txt');
    expect([long.truncated, long.hunks[0]!.lines.length, long.hunks[0]!.lines[0]!.length < 2100]).toEqual([true, 2000, true]);
    for (const other of ['theirs.txt', 'uncommitted.txt', 'README.md', '../repo/both.txt']) await expect(diff(other), other).rejects.toThrow('is not one of the files that task/x changes');
    expect([existsSync(marker), all()]).toEqual([false, before]);

    commit(repo, 'later.txt');
    expect([await mergeChanges(t, shown), await mergeDiff(t, shown, 'both.txt')]).toEqual([null, null]);
  });

  it('compares a push with the base as last fetched, and shows what the branch changed when the two conflict', async () => {
    await start('x', true);
    commit(t.worktreePath, 'README.md', 'task\n');
    commit(repo, 'local.txt'); // on main here, not on origin
    const look = async () => mergeChanges(t, (await mergeState(t)).at);
    await push();
    commit(t.worktreePath, 'a.txt');
    expect(await look()).toMatchObject({ commits: ['add a.txt', 'add README.md'], files: [{ path: 'README.md' }, { path: 'a.txt' }] });
    git(repo, 'reset', '-q', '--hard', 'origin/main');
    commit(repo, 'README.md', 'base\n');
    git(repo, 'push', '-q', 'origin', 'main');
    expect(await mergeState(t)).toMatchObject({ step: 'ready', conflicts: ['README.md'] });
    expect(await look()).toMatchObject({ commitCount: 2, files: [{ path: 'README.md', lines: { added: 1, removed: 1 } }, { path: 'a.txt' }] });
  });
});

describe('with a remote', () => {
  it('a fetch of the app writes no FETCH_HEAD, which a `git pull` of the user may be about to read', async () => {
    await start('x', true);
    commit(t.worktreePath, 'a.txt');
    await push();
    const heads = () => [repo, t.worktreePath].filter((dir) => existsSync(git(dir, 'rev-parse', '--path-format=absolute', '--git-path', 'FETCH_HEAD')));
    expect(heads(), 'a new task').toEqual([]);
    await seeRemote(t, false);
    expect(heads(), 'a look at its branch').toEqual([]);
    const finish = () => finishWorktree({ repoPath: repo, worktreePath: t.worktreePath, baseBranch: 'main', codeWorktreePath: null, branch: t.branch, checkOnly: true });
    expect(await finish()).toMatchObject({ blockers: [], warnings: [] });
    git(repo, 'config', 'remote.origin.fetch', '+refs/heads/main:refs/remotes/origin/main'); // a clone of one branch
    expect(await finish()).toMatchObject({ blockers: [], warnings: [] });
    expect(heads(), 'Finish').toEqual([]);
  });

  it('pushes the task branch only, again after review fixes, and never over commits of others', async () => {
    await start('x', true);
    git(repo, 'branch', 'private');
    commit(t.worktreePath, 'a.txt');
    git(repo, 'tag', '-a', '-m', 'mine', 'v1', t.branch);
    expect(await mergeState(t)).toMatchObject({ way: 'push', step: 'ready', base: 'origin/main', commits: 1, link: null });
    await push();
    expect(git(origin, 'for-each-ref', '--format=%(refname)').split('\n')).toEqual(['refs/heads/main', 'refs/heads/task/x']);
    const pushed = await mergeState(t);
    expect(pushed.step).toBe('pushed');
    expect(await mergeChanges(t, pushed.at)).toMatchObject({ commitCount: 1, files: [{ path: 'a.txt' }] }); // to be read before the pull request
    commit(t.worktreePath, 'a.txt', 'after the review\n');
    expect(await mergeState(t)).toMatchObject({ step: 'ready', commits: 1 });
    await push();
    expect(at('task/x', origin)).toBe(at('task/x'));

    const other = mkdtempSync(path.join(root, 'other-'));
    git(other, 'clone', '-q', '-b', 'task/x', origin, '.');
    commit(other, 'theirs.txt');
    git(other, 'push', '-q');
    commit(t.worktreePath, 'ours.txt');
    await push(); // refused, and told by the state
    expect((await mergeState(t)).blocker).toMatchObject({ text: 'task/x on origin has commits that are not here', ask: 'pull' });
    expect(at('task/x', origin)).toBe(at('HEAD', other));
  });

  it('pushes a task whose base is gone on the remote, as after its merge, and blocks on nothing that needs the base', async () => {
    await start('x', true);
    commit(t.worktreePath, 'a.txt');
    git(repo, 'update-ref', '-d', 'refs/remotes/origin/main');
    const head = at('task/x');
    expect(await mergeState(t)).toMatchObject({ way: 'push', step: 'ready', at: { head, base: '' }, behind: false, conflicts: [], blocker: null });
    await push();
    expect(at('task/x', origin)).toBe(head);
    expect((await mergeState(t)).step).toBe('pushed');
    git(repo, 'remote', 'set-url', '--push', 'origin', 'https://github.com/o/r.git');
    expect((await mergeState(t)).link).toBe('https://github.com/o/r/compare/task/x?expand=1'); // with the repository's own base
    write(t.worktreePath, 'open.txt', 'x\n');
    expect((await mergeState(t)).blocker).toMatchObject({ items: ['open.txt'], ask: 'commit' });
  });

  it('gives the reason of a refused, slow or cancelled push, without the login in the address', async () => {
    await start('x', true);
    commit(t.worktreePath, 'a.txt');
    writeFileSync(path.join(origin, 'hooks', 'pre-receive'), '#!/bin/sh\necho "not on a Friday"; exit 1\n', { mode: 0o755 });
    await expect(push()).rejects.toThrow(/^origin did not take task\/x:\n[^]*not on a Friday/);
    hook('pre-push', 'sleep 30');
    await expect(push({ limits: { write: 500 } })).rejects.toThrow('Pushing task/x timed out');
    const stop = new AbortController();
    setTimeout(() => stop.abort(new Error('was cancelled')), 300);
    await expect(push({ signal: stop.signal })).rejects.toThrow('was cancelled');
    rmSync(path.join(repo, '.git', 'hooks', 'pre-push'));
    for (const url of ['http://me:s3cret@127.0.0.1:1/r.git', 'http://me:x/s3cret@127.0.0.1:1/r.git', 'http://127.0.0.1:1/r.git?token=s3cret']) {
      git(repo, 'remote', 'set-url', 'origin', url);
      const said = await push().then(() => 'pushed', (e: Error) => e.message);
      expect(said, url).toMatch(/^origin did not take task\/x:\n./);
      expect(said, url).not.toMatch(/s3cret|me:/);
    }
  });

  it('the compare link', () => {
    const want = 'https://github.com/o/r.x/compare/main...task/x?expand=1';
    for (const url of ['https://github.com/o/r.x.git', 'https://me:s3cret@github.com/o/r.x', 'git@github.com:o/r.x.git', 'ssh://git@ssh.github.com:443/o/r.x.git', 'https://github.com/o/r.x.git?token=s3cret']) {
      expect(compareLink(url, 'main', 'task/x'), url).toBe(want);
    }
    for (const url of ['https://gitlab.com/o/r.git', 'https://github.com.evil.test/o/r', '/tmp/github.com/o/r', 'git@example.com:github.com/o/r']) expect(compareLink(url, 'main', 'task/x'), url).toBeNull();
  });
});

describe('while other chats are still at the work', () => {
  let h: Harness;
  let id: Id; // the task's
  let projectId: Id;
  afterEach(async () => h?.close());

  const open = async (name: string, more: { taskId?: Id; parentId?: Id; coder?: boolean; account?: string } = {}) => {
    const { account = 'Claude Work', ...x } = more;
    await h.cmd({ type: 'open_chat', projectId, taskId: null, parentId: null, coder: false, ...x, name, accountId: h.account(account).id, model: 'sonnet', effort: null, permissionMode: 'auto', firstMessage: null });
    await h.waitFor(() => h.chat(name)?.state === 'idle', `${name} started`);
  };
  const send = (name: string, text = 'go') => h.cmd({ type: 'send', chatId: h.chat(name).id, text });
  const rests = (name: string) => h.waitFor(() => ['idle', 'finished_unread'].includes(h.chat(name).state), `${name} rests`);
  const task = (): Task => h.engine.snapshot().tasks.find((x) => x.id === id)!;
  const look = () => h.cmd<MergeState>({ type: 'get_merge', taskId: id });
  // What the panel shows, and what tells the window by itself.
  const said = async () => {
    const m = await look();
    const rows = (of: MergeState['looked']) => of.map((l) => [h.chats().find((c) => c.id === l.chatId)?.name ?? 'gone', l.is]);
    return [m.step, rows(m.waitsFor), rows(m.looked)];
  };
  const told = (...names: string[]) => h.waitFor(() => JSON.stringify(task().waitsFor ?? []) === JSON.stringify(names.map((n) => h.chat(n).id)), `the window hears of ${names.join(', ') || 'nobody'}`);

  // Boss, outside the task, leads its coder, whose work is committed; Reviewer is in no task either.
  async function team(opts: Parameters<typeof startHarness>[0] = {}) {
    h = await startHarness({ mergeLook: { firstMs: 1e8, waitingMs: 1e8, usualMs: 1e8 }, ...opts });
    const made = await h.setup({}, { task: true });
    [projectId, id] = [made.projectId, made.taskId!];
    git(h.repo, 'remote', 'remove', 'origin');
    await open('Boss');
    await open('Coder', { taskId: id, parentId: h.chat('Boss').id, coder: true });
    await open('Reviewer');
    commit(task().worktreePath!, 'work.txt');
    h.scripts.set('Coder', () => 'Fixed it.');
  }
  // Boss has the coder's answer, asks Reviewer, gets a ticket and rests; Reviewer stays in its turn.
  async function asked(opts: Parameters<typeof startHarness>[0] = {}) {
    await team({ askWaitMs: 300, ...opts });
    const holds = gate();
    h.scripts.set('Reviewer', () => holds.promise.then(() => 'It is right.'));
    h.scripts.set('Boss', async (prompt, ctx) => {
      if (prompt !== 'go') return 'ok';
      await ctx.call('ask', { chat: 'Coder', message: 'Fix it' });
      return (await ctx.call('ask', { chat: 'Reviewer', message: 'Check the fix' })).text;
    });
    await send('Boss');
    await h.waitFor(() => h.chat('Boss').state === 'waiting_for_chat' && h.turns.some((x) => x.chat === 'Boss' && x.result), 'Boss rests on its ticket');
    expect(await said()).toEqual(['waits', [['Reviewer', 'asked']], []]);
    await told('Reviewer');
    return holds;
  }

  it('names who is at it from the answer of the coder on, merges nothing meanwhile, and then says what they answered', async () => {
    await team();
    const [reads, checks, ends] = [gate(), gate(), gate()];
    h.scripts.set('Boss', async (_p, ctx) => {
      await ctx.call('ask', { chat: 'Coder', message: 'Fix it' });
      await reads.promise;
      await ctx.call('ask', { chat: 'Reviewer', message: 'Check the\n fix' });
      await ends.promise;
      return 'Ready.';
    });
    h.scripts.set('Reviewer', () => checks.promise.then(() => '**Right.** All cases hold.'));
    await send('Boss');
    await h.waitFor(() => h.turns.some((x) => x.chat === 'Coder' && x.result), 'the coder answered');
    await rests('Coder');
    expect(await said()).toEqual(['waits', [['Boss', 'reads']], []]);
    reads.open();
    await h.waitFor(() => h.turns.some((x) => x.chat === 'Reviewer'), 'the reviewer is asked');
    const m = await look();
    expect(m).toMatchObject({ step: 'waits', waitsFor: [{ chatId: h.chat('Reviewer').id, is: 'asked', text: 'Check the fix' }] });
    await told('Reviewer');
    const before = git(h.repo, 'rev-parse', 'main');
    expect(await h.cmd({ type: 'merge_task', taskId: id, at: m.at })).toMatchObject({ step: 'waits' });
    expect(git(h.repo, 'rev-parse', 'main')).toBe(before);
    checks.open();
    await told('Boss'); // it reads that now
    ends.open();
    await told();
    expect(await look()).toMatchObject({ step: 'ready', waitsFor: [], looked: [{ chatId: h.chat('Reviewer').id, is: 'answered', text: 'Right. All cases hold.' }] });
    const trail = await h.cmd<Trail>({ type: 'get_trail', of: { taskId: id } });
    expect(trail.steps.filter((s) => s.kind === 'ask').map((s) => [s.chatId, s.by, s.text, s.state])).toEqual([
      [h.chat('Coder').id, h.chat('Boss').id, 'Fix it', 'done'],
      [h.chat('Reviewer').id, h.chat('Boss').id, 'Check the fix', 'done'],
    ]);

    // What its lead does later, for him or with a chat of another task, holds nothing.
    const other = await h.cmd<Task>({ type: 'create_task', projectId, name: 'other' });
    await open('Stranger', { taskId: other.id });
    const later = gate();
    h.scripts.set('Stranger', () => later.promise.then(() => 'ok'));
    h.scripts.set('Boss', async (_p, ctx) => (await ctx.call('ask', { chat: 'Stranger', message: 'And this?' })).text);
    await send('Boss');
    await h.waitFor(() => h.turns.some((x) => x.chat === 'Stranger'), 'the other task goes on');
    expect((await look()).step).toBe('ready');
    later.open();
    await rests('Boss');
  });

  const ends: [how: string, end: (holds: { open(): void }) => unknown][] = [
    ['answered', (holds) => holds.open()],
    ['silent', () => (h.scripts.set('Reviewer', () => ''), h.proc('Reviewer').breakOff({ type: 'works' }))],
    ['stopped', () => h.cmd({ type: 'stop_chat', chatId: h.chat('Reviewer').id })],
    ['stopped', () => h.cmd({ type: 'remove_chat', chatId: h.chat('Reviewer').id })],
    ['failed', () => h.proc('Reviewer').breakOff({ type: 'item', item: { type: 'error', text: 'API Error' } })],
    ['failed', () => h.proc('Reviewer').emit({ type: 'exit', code: 1, error: 'boom' })],
    ['limit', () => h.proc('Reviewer').breakOff({ type: 'account_limit', resetsAt: new Date(Date.now() + 3_600_000).toISOString() })],
  ];
  it.each(ends)('is ready again by itself once the chat that was asked is at an end: %s', async (how, end) => {
    const holds = await asked();
    await end(holds);
    await told();
    const [step, waits, [last]] = (await said()) as [string, unknown[], [string, string][]];
    expect([step, waits, last![1]]).toEqual(['ready', [], how]);
  });

  // While Reviewer checks: no button, no merge, and both again once it is at an end.
  async function holdsUntil(end: () => unknown, looked: string[][] = [['Reviewer', 'answered']]) {
    expect(await said()).toEqual(['waits', [['Reviewer', 'asked']], []]);
    await told('Reviewer');
    expect(await h.cmd({ type: 'merge_task', taskId: id, at: (await look()).at })).toMatchObject({ step: 'waits' });
    expect(task().merged).toBeFalsy();
    await end();
    await told();
    expect(await said()).toEqual(['ready', [], looked]);
  }
  const later: [what: string, happens: () => unknown][] = [
    ['the coder answers a question of the user', async () => {
      h.scripts.set('Coder', () => 'It is in work.txt.');
      await send('Coder', 'Which file was it?');
      await h.waitFor(() => h.turns.filter((x) => x.chat === 'Coder' && x.result).length > 1, 'the coder answered him');
      await rests('Coder');
    }],
    ['the resting coder is stopped', () => h.cmd({ type: 'stop_chat', chatId: h.chat('Coder').id })],
    ['the one that asked is stopped', () => h.cmd({ type: 'stop_chat', chatId: h.chat('Boss').id })],
    ['the one that asked crashes', async () => {
      h.proc('Boss').emit({ type: 'exit', code: 1, error: 'boom' });
      await h.waitFor(() => h.chat('Boss').state === 'crashed', 'Boss crashed');
    }],
    ['the one that asked is removed', () => h.cmd({ type: 'remove_chat', chatId: h.chat('Boss').id })],
  ];
  it.each(later)('goes on to count a check when %s, until it ends', async (_what, happens) => {
    const holds = await asked();
    await happens();
    await holdsUntil(() => holds.open());
  });

  it('ends with Stop on the chat that was asked, also when the one that asked is gone', async () => {
    await asked();
    await h.cmd({ type: 'remove_chat', chatId: h.chat('Boss').id });
    await holdsUntil(() => h.cmd({ type: 'stop_chat', chatId: h.chat('Reviewer').id }), [['Reviewer', 'stopped']]);
  });

  it('counts the reading of an answer for which the coder itself was asked something', async () => {
    await team({ askWaitMs: 300 });
    const [checks, reads] = [gate(), gate()];
    h.scripts.set('Reviewer', async (_p, ctx) => {
      await ctx.call('ask', { chat: 'Coder', message: 'Why so?' });
      await checks.promise;
      return 'Wrong.';
    });
    h.scripts.set('Boss', async (prompt, ctx) => {
      if (prompt !== 'go') return reads.promise.then(() => 'ok');
      await ctx.call('ask', { chat: 'Coder', message: 'Fix it' });
      return (await ctx.call('ask', { chat: 'Reviewer', message: 'Check the fix' })).text;
    });
    await send('Boss');
    await h.waitFor(() => h.turns.filter((x) => x.chat === 'Coder' && x.result).length > 1 && h.turns.some((x) => x.chat === 'Boss' && x.result), 'the reviewer has its answer, and Boss its ticket');
    await rests('Coder');
    await told('Reviewer');
    checks.open();
    await h.waitFor(() => h.turns.filter((x) => x.chat === 'Boss').length > 1, 'Boss reads');
    expect((await said()).slice(0, 2)).toEqual(['waits', [['Boss', 'reads']]]);
    reads.open();
    await told();
    expect(await said()).toEqual(['ready', [], [['Reviewer', 'answered']]]);
  });

  it('counts the question of a chat of the task that only waits on its ticket', async () => {
    await team({ askWaitMs: 200 });
    await send('Coder');
    await rests('Coder');
    await open('Planner', { taskId: id });
    const holds = gate();
    h.scripts.set('Reviewer', () => holds.promise.then(() => 'It is right.'));
    h.scripts.set('Planner', async (prompt, ctx) => (prompt === 'go' ? (await ctx.call('ask', { chat: 'Reviewer', message: 'Check the fix' })).text : 'ok'));
    await send('Planner');
    await h.waitFor(() => h.chat('Planner').state === 'waiting_for_chat' && h.turns.some((x) => x.chat === 'Planner' && x.result), 'Planner rests on its ticket');
    await holdsUntil(() => holds.open());
  });

  it('says of a lead that waits for a chat of another task that it is at work, not that it reads', async () => {
    await team();
    const other = await h.cmd<Task>({ type: 'create_task', projectId, name: 'other' });
    await open('Stranger', { taskId: other.id });
    const holds = gate();
    h.scripts.set('Stranger', () => holds.promise.then(() => 'ok'));
    h.scripts.set('Boss', async (_p, ctx) => {
      await ctx.call('ask', { chat: 'Coder', message: 'Fix it' });
      return (await ctx.call('ask', { chat: 'Stranger', message: 'And this?' })).text;
    });
    await send('Boss');
    await h.waitFor(() => h.turns.some((x) => x.chat === 'Stranger'), 'the other task goes on');
    expect(await said()).toEqual(['waits', [['Boss', 'works']], []]);
    holds.open();
    await told();
    expect((await look()).step).toBe('ready');
  });

  it('holds on while that chat waits for him or gives no sign, and Stop ends it', async () => {
    await asked({ quietMs: 400, quietCheckMs: 50 });
    await h.waitFor(() => h.chat('Reviewer').quietSince, 'it is silent');
    expect((await look()).step).toBe('waits');
    await h.holdForUser('Reviewer');
    expect(h.chat('Reviewer').state).toBe('needs_permission');
    expect((await look()).step).toBe('waits');
    await h.cmd({ type: 'stop_chat', chatId: h.chat('Reviewer').id });
    expect((await look()).waitsFor.map((l) => l.chatId)).not.toContain(h.chat('Reviewer').id);
  });

  it('looks who is at it soon after the first of many events, twice a second while more come and once after the last, and not while all rest', async () => {
    await team();
    const engine = h.engine as unknown as { lookSource(): unknown; looksSoon: unknown; checkQuiet(): void; emit(event: EngineEvent): void };
    await h.waitFor(() => !engine.looksSoon, 'the looks after the start');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    try {
      const looks = vi.spyOn(engine, 'lookSource');
      const event = () => engine.emit({ type: 'chat', chat: h.chat('Boss') });
      event();
      vi.advanceTimersByTime(60_000);
      looks.mockClear();
      const at: number[] = [];
      for (let ms = 0; ms < 1_200; ms += 50) {
        event();
        vi.advanceTimersByTime(50);
        at.push(looks.mock.calls.length);
      }
      expect([at[0], at[1], at[10], at[11], at[21]]).toEqual([0, 1, 1, 2, 3]);
      vi.advanceTimersByTime(60_000);
      expect(looks).toHaveBeenCalledTimes(4);
      engine.checkQuiet();
      vi.advanceTimersByTime(60_000);
      expect(looks).toHaveBeenCalledTimes(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it('tells every chat of the project that had a turn, in one note that starts none and names nothing across a wall', async () => {
    await team();
    await open('Apart', { account: 'Claude Personal' });
    await open('New');
    for (const name of ['Coder', 'Boss', 'Reviewer', 'Apart']) {
      h.scripts.set(name, () => 'ok');
      await send(name);
      await rests(name);
    }
    await h.waitFor(() => !h.engine.snapshot().tasks.some((x) => x.waitsFor), 'nobody is at it');
    await h.cmd({ type: 'set_chats_cross_account', on: false });
    const turns = h.turns.length;
    const merges = async (of: Id) => {
      const m = await h.cmd<MergeState>({ type: 'merge_task', taskId: of, at: (await h.cmd<MergeState>({ type: 'get_merge', taskId: of })).at });
      expect(m.step).toBe('landed');
    };
    await merges(id);
    const second = await h.cmd<Task>({ type: 'create_task', projectId, name: 'second' });
    await open('Coder 2', { taskId: second.id, coder: true });
    commit(second.worktreePath!, 'second.txt');
    await merges(second.id);
    expect(h.turns).toHaveLength(turns);

    const unread = (name: string) => h.engine.snapshot().messages.filter((m) => m.to === h.chat(name).id && m.from === 'app' && m.status === 'queued').map((m) => m.text);
    const again = 'Read the files on the base again before you say what is in them.';
    const news = `The base of your project went on: ${second.branch} was merged into main. ${again}`;
    expect(unread('Reviewer')).toEqual([news]);
    expect(unread('Apart')).toEqual([`The base of your project went on. ${again}`]);
    expect(unread('New')).toEqual([]);
    expect(unread('Boss')).toEqual([`${task().branch} was merged into main.`, news]); // its own task, and then the other one
    await send('Reviewer', 'And now?');
    await h.waitFor(() => h.turns.length > turns, 'its next turn');
    expect(h.turns.at(-1)!.prompt).toContain(`[Note from the app] ${news}`);
  });

  it('does not count a question that waits since before a restart', async () => {
    await team({ askWaitMs: 100 });
    h.scripts.set('Reviewer', () => new Promise(() => {}));
    await send('Reviewer', 'something long');
    await h.holdForUser('Reviewer'); // nothing goes into its turn
    h.scripts.set('Boss', async (_p, ctx) => {
      await ctx.call('ask', { chat: 'Coder', message: 'Fix it' });
      return (await ctx.call('ask', { chat: 'Reviewer', message: 'Check the fix' })).text;
    });
    await send('Boss');
    await told('Reviewer');
    expect(h.engine.snapshot().messages.find((m) => m.text === 'Check the fix')!.status).toBe('queued');
    await h.close(true);
    h = await startHarness({ dataDir: h.dataDir, mergeLook: { firstMs: 1e8, waitingMs: 1e8, usualMs: 1e8 } });
    expect([task().waitsFor, ...(await said())]).toEqual([undefined, 'ready', [], []]);
  });

  it('counts a chat of the task that is at work, and the agents that the lead started since', async () => {
    await team({ goesOnMs: 50 });
    const plans = gate();
    await open('Planner', { taskId: id });
    h.scripts.set('Planner', () => plans.promise.then(() => 'ok'));
    await send('Planner');
    await told('Planner');
    expect((await said())[1]).toEqual([['Planner', 'works']]);
    plans.open();
    await told();

    const item = (i: TranscriptItem) => h.proc('Boss').emit({ type: 'item', item: i });
    h.scripts.set('Boss', async (_p, ctx) => {
      await ctx.call('ask', { chat: 'Coder', message: 'Fix it' });
      item({ type: 'tool_call', callId: 'a', name: 'Agent', input: { description: 'Review', prompt: 'Review it', run_in_background: true }, subagentOf: null });
      item({ type: 'subagent', callId: 'a', agentId: 'a1', status: 'started', text: '' } as TranscriptItem);
      return 'An agent reviews it.';
    });
    await send('Boss');
    await h.waitFor(() => h.turns.some((x) => x.chat === 'Boss' && x.result), 'Boss ended its turn');
    await h.waitFor(() => (h.chat('Boss').agents ?? []).some((a: ChatAgent) => a.state === 'working'), 'its agent works');
    expect((await said())[1]).toEqual([['Boss', 'agents']]);
    item({ type: 'subagent', callId: 'a', agentId: 'a1', status: 'done', text: 'It is right.' } as TranscriptItem);
    await told();
    expect((await look()).step).toBe('ready');
  });
});
