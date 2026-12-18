// A task's branch on its way into the base, on real git repositories, without an engine.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { abortMerge, compareLink, mergeState, mergeTask, pushTask, type MergeOptions, type TaskBranch } from '../../src/engine/merge.js';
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
      expect(said, name).toMatch(/^git stopped half-way\. main did not move, but these files of the task are already in your checkout: .*\. Press Merge again to finish\.\n/);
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
    git(repo, 'checkout', '-q', '-b', 'other');
    const gone = path.join(root, 'gone');
    git(repo, 'worktree', 'add', '-q', gone, 'main');
    rmSync(gone, { recursive: true });
    expect((await mergeState(t)).blocker).toMatchObject({ text: `main is checked out in a folder that is gone: ${gone}`, ask: null });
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

describe('with a remote', () => {
  it('pushes the task branch only, again after review fixes, and never over commits of others', async () => {
    await start('x', true);
    git(repo, 'branch', 'private');
    commit(t.worktreePath, 'a.txt');
    git(repo, 'tag', '-a', '-m', 'mine', 'v1', t.branch);
    expect(await mergeState(t)).toMatchObject({ way: 'push', step: 'ready', base: 'origin/main', commits: 1, link: null });
    await push();
    expect(git(origin, 'for-each-ref', '--format=%(refname)').split('\n')).toEqual(['refs/heads/main', 'refs/heads/task/x']);
    expect((await mergeState(t)).step).toBe('pushed');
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
