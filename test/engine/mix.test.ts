// The mix of a project (mix.ts) on real git repositories: what lies in its folder, what does not fit, and what is merged.
import { randomUUID } from 'node:crypto';
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { isPidAlive } from '../../src/engine/adapters/common.js';
import { CANCELLED } from '../../src/shared/mix-words.js';
import type { Id, MixRun, MixState, MixTask, RuleScope, Task, WindowCommandBody } from '../../src/shared/protocol.js';
import { Store } from '../../src/engine/store.js';
import { emptyRuleSet } from '../../src/engine/rules.js';
import { gate, git, killedNow, makeHostile, startHarness, type Harness } from './harness.js';

const NO_LOOKS = { mergeLook: { firstMs: 1e8, waitingMs: 1e8, usualMs: 1e8 } };
let h: Harness;
let projectId: Id;
afterEach(async () => h?.close());

type Files = Record<string, string | null>; // null: deleted
const write = (dir: string, files: Files) => {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    if (text === null) rmSync(path.join(dir, file));
    else writeFileSync(path.join(dir, file), text);
  }
};
const commit = (dir: string, files: Files) => {
  write(dir, files);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', Object.keys(files).join(' '));
};
const at = (ref: string) => git(h.repo, 'rev-parse', ref);

async function begin(base: Files = {}, remote = false): Promise<void> {
  h = await startHarness(NO_LOOKS);
  ({ projectId } = await h.setup({}));
  if (!remote) git(h.repo, 'remote', 'remove', 'origin');
  git(h.repo, 'config', 'user.name', 'Test');
  git(h.repo, 'config', 'user.email', 'test@example.com');
  if (Object.keys(base).length) commit(h.repo, base);
  if (remote) git(h.repo, 'push', '-q', 'origin', 'main');
}
const tasks = new Map<string, Id>();
const taskOf = (name: string): Task => h.engine.snapshot().tasks.find((t) => t.id === tasks.get(name))!;
const dirOf = (name: string) => taskOf(name).worktreePath!;
async function task(name: string, files: Files): Promise<void> {
  tasks.set(name, (await h.cmd<Task>({ type: 'create_task', projectId, name })).id);
  commit(dirOf(name), files);
}
// As the user in the window.
type Mix = Extract<WindowCommandBody, { type: `${string}_mix` | 'set_mix_command' | 'get_mix_output' }> extends infer C ? (C extends unknown ? Omit<C, 'projectId'> : never) : never;
const mix = (cmd: Mix) => h.engine.handleCommand({ id: randomUUID(), projectId, ...cmd } as never, { send: () => {} } as never) as Promise<MixState>;
const move = (name: string, on: boolean) => moveAll([name], on);
const moveAll = (names: string[], on: boolean) => mix({ type: 'switch_mix', taskIds: names.map((n) => tasks.get(n)!), on });
const look = () => mix({ type: 'get_mix' });
const its = (m: MixState, name: string): MixTask => m.tasks.find((t) => t.taskId === tasks.get(name))!;
const on = (m: MixState) => [...tasks.keys()].filter((n) => its(m, n)?.on);
const read = (m: MixState, file: string) => (existsSync(path.join(m.folder!, file)) ? readFileSync(path.join(m.folder!, file), 'utf8') : null);
const setupIs = (is: string) => h.waitFor(() => h.engine.snapshot().mixes![0]!.setup?.is === is, `the setup is ${is}`);
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
const hook = (name: string, text: string) => {
  write(h.repo, { [`.git/hooks/${name}`]: `#!/bin/sh\n${text}\n` });
  chmodSync(path.join(h.repo, '.git/hooks', name), 0o755);
};
// What the store says now is all that an engine leaves that is killed now.
const kept = (put?: string): string => {
  const store = new Store(h.dataDir);
  if (put) store.putSetting('mixes', put);
  const text = store.setting('mixes')!;
  store.close();
  return text;
};
// All that must stay as it is: branches, and every file of the user's checkout and of the tasks' folders.
const others = () => [
  git(h.repo, 'for-each-ref'),
  git(h.repo, 'stash', 'list'),
  ...[h.repo, ...[...tasks.keys()].map(dirOf)].map((dir) => [git(dir, 'status', '--porcelain', '--ignored'), git(dir, 'rev-parse', 'HEAD'), readdirSync(dir).filter((f) => f !== '.git').map((f) => [f, readFileSync(path.join(dir, f), 'utf8')])]),
];

it('puts what is on into one folder and touches nothing else; off gives the same files back, and the setup runs again only for another lock file', async () => {
  await begin({ 'cart.tsx': 'cart\n', 'package-lock.json': '1\n', '.gitignore': '.env\nsetups\nserved\n' });
  write(h.repo, { '.env': 'KEY=1\n', 'mine.txt': 'my own\n' });
  await h.cmd({ type: 'update_project', projectId, baseBranch: 'main', setupCommand: 'echo ran >> setups', copyFiles: ['.env', 'not-there'] });
  tasks.clear();
  await task('Dark mode', { 'dark.css': 'dark\n' });
  await task('Small cart', { 'cart.tsx': 'small\n' });
  await task('Charts', { 'charts.ts': 'charts\n', 'package-lock.json': '2\n' });
  const before = others();

  const first = await look();
  expect(first).toMatchObject({ way: 'merge', base: 'main', folder: null, commit: null, baseNewer: false });
  expect(first.tasks.map((t) => [t.on, t.is, t.unfit])).toEqual(Array(3).fill([false, 'ready', null]));

  const setups = async (n: number) => {
    await h.waitFor(() => h.engine.snapshot().mixes![0]!.setup?.is === 'done', 'the setup ran');
    expect(read(await look(), 'setups')).toBe('ran\n'.repeat(n));
  };
  const dark = await move('Dark mode', true);
  expect([on(dark), read(dark, 'dark.css'), read(dark, 'cart.tsx'), read(dark, '.env'), dark.notes]).toEqual([['Dark mode'], 'dark\n', 'cart\n', 'KEY=1\n', [`Did not copy not-there: it is not in ${h.repo}.`]]);
  await setups(1);
  write(dark.folder!, { served: 'of the product\n', 'upload.png': 'of the product\n' });
  const both = await move('Small cart', true);
  expect([on(both), read(both, 'dark.css'), read(both, 'cart.tsx')]).toEqual([['Dark mode', 'Small cart'], 'dark\n', 'small\n']);
  expect(its(both, 'Small cart')).toMatchObject({ commit: at('task/small-cart'), newer: null });
  await setups(1);
  await move('Charts', true);
  await setups(2);

  const less = await move('Charts', false);
  expect(less.commit).toBe(both.commit); // the same switches, the same files
  await setups(3);
  const again = await move('Small cart', false);
  expect([again.commit, git(again.folder!, 'status', '--porcelain')]).toEqual([dark.commit, '?? upload.png']);
  expect([read(again, 'served'), read(again, 'upload.png'), read(again, 'cart.tsx')]).toEqual(['of the product\n', 'of the product\n', 'cart\n']);
  expect(others()).toEqual(before);
});

it('says what does not fit: the base, another task, or three only together; the others stay', async () => {
  const doc = Array.from({ length: 12 }, (_, i) => `line ${i}\n`);
  const changed = (...lines: number[]) => doc.map((l, i) => (lines.includes(i) ? `new ${l}` : l)).join('');
  await begin({ 'cart.tsx': 'cart\n', 'doc.md': doc.join('') });
  tasks.clear();
  await task('A', { 'cart.tsx': 'a\n' });
  await task('B', { 'cart.tsx': 'b\n' });
  // One moves the file, one writes most of it anew, one changes a line of it: only the first two together hide where it went.
  await task('Move', { 'doc.md': null, 'guide.md': doc.join('') });
  await task('Rewrite', { 'doc.md': changed(0, 1, 2, 3, 4, 5, 6, 7) });
  await task('Fix', { 'doc.md': changed(11) });
  const { commit: a } = await move('A', true);

  const b = await move('B', true);
  expect([on(b), b.commit, read(b, 'cart.tsx')]).toEqual([['A'], a, 'a\n']);
  expect(its(b, 'B').unfit).toEqual({ with: 'tasks', others: [{ taskId: tasks.get('A'), files: ['cart.tsx'] }], files: ['cart.tsx'], text: 'It conflicts with "A" in cart.tsx.', by: 'on' });

  await move('Move', true);
  await move('Rewrite', true);
  const three = await move('Fix', true);
  expect(on(three)).toEqual(['A', 'Move', 'Rewrite']);
  expect(its(three, 'Fix').unfit).toMatchObject({ with: 'together', others: [{ taskId: tasks.get('Move') }, { taskId: tasks.get('Rewrite') }], text: expect.stringMatching(/^It conflicts only with "Move" and "Rewrite" together, in .*\. No two of them conflict\.$/) });
  await move('Rewrite', false);
  const fits = await move('Fix', true);
  expect([on(fits), its(fits, 'Fix').unfit]).toEqual([['A', 'Move', 'Fix'], null]);

  // The base went on at the lines of A: nothing changes in the folder, and Update names A.
  commit(h.repo, { 'cart.tsx': 'base\n' });
  expect(await look()).toMatchObject({ baseNewer: true, commit: fits.commit });
  const update = await mix({ type: 'update_mix' });
  expect([update.commit, on(update), its(update, 'A').unfit]).toEqual([fits.commit, ['A', 'Move', 'Fix'], { with: 'base', others: [], files: ['cart.tsx'], text: 'It conflicts with main in cart.tsx.', by: 'update' }]);
  await move('A', false);
  expect(read(await mix({ type: 'update_mix' }), 'cart.tsx')).toBe('base\n');
});

it('writes over nothing that something changed in the folder, names it, and puts it back when the user says so', async () => {
  await begin({ 'cart.tsx': 'cart\n', 'next-env.d.ts': '1\n', '.gitignore': 'cache.db\n' });
  tasks.clear();
  await task('Env', { 'next-env.d.ts': '2\n' });
  await task('Cache', { 'cache.db': 'of the task\n', '.gitignore': '\n' });
  await task('Cart', { 'cart.tsx': 'small\n' });
  const { folder } = await move('Cart', true);
  write(folder!, { 'next-env.d.ts': 'of the product\n', 'cache.db': 'of the product\n' });
  expect((await look()).changed).toEqual(['next-env.d.ts']);

  const env = await move('Env', true);
  expect([on(env), its(env, 'Env').unfit, read(env, 'next-env.d.ts')]).toEqual([['Cart'], { with: 'files', others: [], files: ['next-env.d.ts'], text: expect.any(String), by: 'on' }, 'of the product\n']);
  const cache = await move('Cache', true);
  expect([on(cache), its(cache, 'Cache').unfit?.files, read(cache, 'cache.db')]).toEqual([['Cart'], ['cache.db'], 'of the product\n']);

  await expect(mix({ type: 'put_back_mix', files: [] })).rejects.toThrow('Other files have changed');
  const back = await mix({ type: 'put_back_mix', files: ['next-env.d.ts'] });
  expect([back.changed, read(back, 'next-env.d.ts'), read(back, 'cache.db')]).toEqual([[], '1\n', 'of the product\n']);
  expect(on(await move('Env', true))).toEqual(['Env', 'Cart']);

  // Taken away only with what he saw that is lost with it.
  expect(await mix({ type: 'remove_mix' })).toMatchObject({ folder, loses: ['cache.db'] });
  expect(await mix({ type: 'remove_mix', loses: ['cache.db'] })).toMatchObject({ folder: null, commit: null, loses: [] });
  expect([existsSync(folder!), git(h.repo, 'worktree', 'list').includes('_mixes')]).toEqual([false, false]);
});

it('merges only what the user has seen: newer commits and a newer base come with Update first', async () => {
  await begin({ 'a.txt': '1\n' });
  tasks.clear();
  await task('A', { 'a.txt': '2\n' });
  const seen = await move('A', true);
  commit(dirOf('A'), { 'a.txt': '3\n' });
  const newer = await look();
  expect([newer.commit, read(newer, 'a.txt'), its(newer, 'A').newer]).toEqual([seen.commit, '2\n', 'commits']);
  const main = at('main');
  const refused = await mix({ type: 'merge_mix', commit: seen.commit! });
  expect([at('main'), refused.merged]).toMatchObject([main, { done: [], stopped: { taskId: tasks.get('A'), why: expect.stringContaining('task/a has newer commits than the folder') } }]);
  const updated = await mix({ type: 'update_mix' });
  expect([read(updated, 'a.txt'), its(updated, 'A').newer, updated.merged]).toEqual(['3\n', null, null]);
  await expect(mix({ type: 'merge_mix', commit: seen.commit! })).rejects.toThrow('Something else lies in the folder');

  commit(h.repo, { 'b.txt': 'base\n' });
  await expect(mix({ type: 'merge_mix', commit: updated.commit! })).rejects.toThrow('main went on since');
  // Work that is not committed is not in it, and holds the merge back.
  const now = await mix({ type: 'update_mix' });
  write(dirOf('A'), { 'more.txt': 'open\n' });
  expect(its(await look(), 'A')).toMatchObject({ on: true, is: 'not_ready', waits: 'the worktree has uncommitted changes', files: ['more.txt'], newer: 'open' });
  expect((await mix({ type: 'merge_mix', commit: now.commit! })).merged).toMatchObject({ done: [], stopped: { why: 'the worktree has uncommitted changes' } });
});

it('merges what is on in its order up to the first that somebody is still at, and the folder follows the base without a change', async () => {
  await begin({ 'a.txt': '1\n' });
  tasks.clear();
  for (const name of ['A', 'B', 'C']) await task(name, { [`${name}.txt`]: `${name}\n` });
  const open = async (name: string, coder: boolean) => {
    await h.cmd({ type: 'open_chat', projectId, taskId: tasks.get('B')!, parentId: null, coder, name, accountId: h.account('Claude Work').id, model: 'sonnet', effort: null, permissionMode: 'auto', firstMessage: null });
    await h.waitFor(() => h.chat(name)?.state === 'idle', `${name} started`);
  };
  await open('Coder', true);
  await open('Reviewer', false);
  await h.cmd({ type: 'send', chatId: h.chat('Coder').id, text: 'go' });
  await h.waitFor(() => h.chat('Coder').state === 'finished_unread', 'the coder rests');
  await look(); // they became ready in this order
  const holds = gate();
  h.scripts.set('Reviewer', () => holds.promise.then(() => 'ok'));
  await h.cmd({ type: 'send', chatId: h.chat('Reviewer').id, text: 'look at it' });
  await h.waitFor(() => h.turns.some((t) => t.chat === 'Reviewer'), 'the reviewer reads');

  for (const name of ['A', 'B', 'C']) await move(name, true);
  const all = await look();
  const files = git(all.folder!, 'rev-parse', 'HEAD^{tree}');
  const part = await mix({ type: 'merge_mix', commit: all.commit! });
  expect(part.merged).toMatchObject({ way: 'merge', done: [tasks.get('A')], stopped: { taskId: tasks.get('B'), why: '"Reviewer" is still at it' } });
  expect([existsSync(path.join(h.repo, 'A.txt')), existsSync(path.join(h.repo, 'B.txt')), on(part), part.baseNewer]).toEqual([true, false, ['B', 'C'], false]);
  holds.open();
  await h.waitFor(() => h.chat('Reviewer').state === 'finished_unread', 'the reviewer is done');
  const n = h.events.length;
  const rest = await mix({ type: 'merge_mix', commit: part.commit! });
  expect(h.events.slice(n).find((e) => e.type === 'mix' && e.mix.doing === 'merge')).toMatchObject({ mix: { merged: null } }); // not how the last one ended
  expect(rest).toMatchObject({ tasks: [], baseNewer: false, gone: [], commit: at('main'), merged: { done: [tasks.get('B'), tasks.get('C')], stopped: null } });
  expect([git(h.repo, 'rev-parse', 'main^{tree}'), git(rest.folder!, 'rev-parse', 'HEAD^{tree}'), git(rest.folder!, 'status', '--porcelain')]).toEqual([files, files, '']);
  expect(taskOf('C').merged?.head).toBe(at('task/c'));
});

it('only pushes where the project has a remote', async () => {
  await begin({}, true);
  tasks.clear();
  await task('A', { 'a.txt': 'a\n' });
  await task('B', { 'b.txt': 'b\n' });
  await move('A', true);
  const both = await move('B', true);
  expect(both).toMatchObject({ way: 'push', base: 'origin/main' });
  const main = [at('main'), at('origin/main')];
  const after = await mix({ type: 'merge_mix', commit: both.commit! });
  expect(after).toMatchObject({ commit: both.commit, merged: { way: 'push', done: [tasks.get('A'), tasks.get('B')], stopped: null }, tasks: [{ on: true, is: 'pushed' }, { on: true, is: 'pushed' }] });
  expect([at('main'), at('origin/main'), git(h.origin, 'rev-parse', 'task/a', 'task/b')]).toEqual([...main, `${at('task/a')}\n${at('task/b')}`]);
});

it.each(['merge', 'push'] as const)('stops a whole %s when the user cancels it, at whatever moment, and says what went before', async (way) => {
  await begin({}, way === 'push');
  tasks.clear();
  const names = ['A', 'B', 'C'];
  for (const n of names) await task(n, { [`${n}.ts`]: '0\n' });
  const there = (n: string) => {
    const ref = way === 'push' ? `refs/remotes/origin/${taskOf(n).branch}` : 'refs/heads/main';
    try {
      git(h.repo, 'merge-base', '--is-ancestor', at(taskOf(n).branch!), ref);
      return true;
    } catch {
      return false;
    }
  };
  await moveAll(names, true);
  const state = () => h.engine.snapshot().mixes![0]!;
  const isIn = (n: number) => h.waitFor(() => (state().merged?.done.length ?? 0) >= n || !state().doing, `${n} went`);
  let took = 0;
  // First all of it, for the time that it takes. Then a press at once, while the first one is looked at, and between two.
  const moments = [null, () => pause(0), () => pause(took / 6), () => isIn(1), () => isIn(2)];
  for (const [round, moment] of moments.entries()) {
    const went = names.filter(there);
    for (const n of went) commit(dirOf(n), { [`${n}.ts`]: `${round}\n` });
    if (went.length) await (way === 'push' ? mix({ type: 'update_mix' }) : moveAll(went, true));
    const seen = await look();
    const ids = seen.tasks.map((t) => t.taskId); // in the order in which they go
    const began = Date.now();
    const goes = mix({ type: 'merge_mix', commit: seen.commit! });
    if (!moment) {
      expect((await goes).merged).toMatchObject({ done: ids, stopped: null });
      took = Date.now() - began;
      continue;
    }
    await moment();
    await h.cmd({ type: 'cancel_merge', taskId: ids[round % 3]! });
    const then = names.filter(there);
    const { merged } = await goes;
    await pause(150);
    expect([round, names.filter(there)]).toEqual([round, then]); // nothing goes on after the answer
    expect([round, merged!.done]).toEqual([round, ids.slice(0, then.length)]);
    expect([round, [...merged!.done].sort()]).toEqual([round, then.map((n) => tasks.get(n)).sort()]);
    expect([round, merged!.stopped]).toEqual([round, then.length === 3 ? null : { taskId: ids[then.length], why: CANCELLED }]);
  }
});

it('is as it was after a restart, says what a closed task left in it, and goes with its project', async () => {
  await begin();
  tasks.clear();
  await task('A', { 'a.txt': 'a\n' });
  await task('B', { 'b.txt': 'b\n' });
  const only = await move('A', true);
  const was = await move('B', true);
  await h.close(true);
  // As the engine would leave it that ended between git's last step and its own.
  const store = new Store(h.dataDir);
  const kept = JSON.parse(store.setting('mixes')!) as Record<Id, { folder: { commit: string; parts: unknown[] }; next: unknown }>;
  const { folder } = kept[projectId]!;
  kept[projectId] = { ...kept[projectId]!, folder: { ...folder, commit: only.commit!, parts: folder.parts.slice(0, 1) }, next: { ...folder } };
  store.putSetting('mixes', JSON.stringify(kept));
  store.close();
  h = await startHarness({ ...NO_LOOKS, dataDir: h.dataDir });
  expect(h.engine.snapshot().mixes).toEqual([was]);
  expect(await look()).toEqual({ ...was, at: expect.any(String) });

  await h.cmd({ type: 'finish_task', taskId: tasks.get('B')!, anyway: true });
  const closed = await h.waitFor(() => h.engine.snapshot().mixes![0]!.gone.length && h.engine.snapshot().mixes![0]!, 'it hears of the closed task');
  expect(closed).toMatchObject({ commit: was.commit, tasks: [{ taskId: tasks.get('A'), on: true }], gone: [{ taskId: tasks.get('B'), name: 'B' }] });
  await expect(mix({ type: 'merge_mix', commit: was.commit! })).rejects.toThrow('The work of "B", which has left the list, still lies in the folder');
  const without = await mix({ type: 'update_mix' });
  expect([without.gone, read(without, 'a.txt'), read(without, 'b.txt')]).toEqual([[], 'a\n', null]);

  // Somebody works there all the same: nothing moves before it is safe.
  appendFileSync(path.join(was.folder!, 'a.txt'), 'by hand\n');
  git(was.folder!, 'commit', '-q', '-am', 'by hand');
  expect((await look()).problem).toContain('Another commit');
  await expect(move('A', false)).rejects.toThrow('is checked out in the folder');
  git(was.folder!, 'reset', '-q', '--hard', without.commit!);

  await h.cmd({ type: 'remove_project', projectId });
  expect([existsSync(was.folder!), h.engine.snapshot().mixes, existsSync(h.repo)]).toEqual([false, [], true]);
});

it('is only for the user, in a project that he trusts, and no chat starts in its folder', async () => {
  await begin();
  tasks.clear();
  await task('A', { 'a.txt': 'a\n' });
  await expect(h.cmd({ type: 'switch_mix', projectId, taskIds: [tasks.get('A')!], on: true })).rejects.toThrow('Only the user can do that');
  const { folder } = await move('A', true);
  const account = h.account('Claude Work').id;
  h.claude.existing.push({ accountId: account, sessionId: 's1', cwd: folder!, title: 'in the mix', model: null, lastUsedAt: new Date().toISOString(), openElsewhere: false });
  await expect(h.cmd({ type: 'continue_chat', accountId: account, sessionId: 's1', projectId, taskId: null })).rejects.toThrow('No chat works in the folder');
  rmSync(folder!, { recursive: true }); // by the user himself: it is forgotten, and made anew
  expect(await look()).toMatchObject({ folder: null, tasks: [{ on: false }] });
  expect(await move('A', true)).toMatchObject({ folder, tasks: [{ on: true }] });
  await h.trust(projectId, false);
  await expect(move('A', false)).rejects.toThrow('is not trusted yet');
  expect(h.engine.snapshot().mixes![0]).toMatchObject({ doing: null, folder });
});

/* ---------- nothing is lost, merged or left out without a word ---------- */

it('puts nothing back where a folder stands in place of a file, or a file in place of a folder: it names what is there', async () => {
  await begin({ data: 'file\n', 'uploads/.gitkeep': '\n', '.gitignore': '*.ign\n' });
  tasks.clear();
  await task('A', { 'a.txt': 'a\n' });
  const m = await move('A', true);
  rmSync(path.join(m.folder!, 'data'));
  write(m.folder!, { 'data/photo.png': 'of the user\n', 'data/x.ign': 'ignored\n' });
  const { changed } = await look();
  await expect(mix({ type: 'put_back_mix', files: changed })).rejects.toThrow('data/photo.png, data/x.ign');
  expect([read(m, 'data/photo.png'), read(m, 'data/x.ign')]).toEqual(['of the user\n', 'ignored\n']);
  rmSync(path.join(m.folder!, 'data'), { recursive: true });
  rmSync(path.join(m.folder!, 'uploads'), { recursive: true });
  write(m.folder!, { uploads: 'a file now\n' });
  await expect(mix({ type: 'put_back_mix', files: (await look()).changed })).rejects.toThrow('uploads');
  expect(read(m, 'uploads')).toBe('a file now\n');
});

it('stops merging when the base went on between two merges', async () => {
  await begin({ 'a.txt': '1\n' });
  tasks.clear();
  await task('A', { 'a.txt': '2\n' });
  await task('B', { 'b.txt': 'b\n' });
  await move('A', true);
  const both = await move('B', true);
  hook('post-merge', '[ -e unseen.txt ] && exit 0; echo unseen > unseen.txt; git add unseen.txt; git commit -q -m unseen');
  const { merged } = await mix({ type: 'merge_mix', commit: both.commit! });
  expect(merged).toMatchObject({ done: [tasks.get('A')], stopped: { taskId: tasks.get('B'), why: expect.stringContaining('main went on meanwhile') } });
  expect(existsSync(path.join(h.repo, 'b.txt'))).toBe(false);
});

it('names every file, and takes away or puts back only what it named, as it was then', async () => {
  const many = (prefix: string, text: string) => Object.fromEntries(Array.from({ length: 22 }, (_, i) => [`${prefix}${String(i).padStart(2, '0')}`, text]));
  await begin({ ...many('f', '0\n'), '.gitignore': 'uploads/\n' });
  tasks.clear();
  await task('A', { 'a.txt': 'a\n' });
  const m = await move('A', true);
  write(m.folder!, { ...many('f', 'mine\n'), f21: '0\n' });
  const { changed } = await look();
  expect(changed).toHaveLength(21);
  write(m.folder!, { f20: '0\n', f21: 'never named\n' });
  await expect(mix({ type: 'put_back_mix', files: changed })).rejects.toThrow('Other files have changed');
  await mix({ type: 'put_back_mix', files: (await look()).changed });

  write(m.folder!, { ...many('u', 'mine\n'), 'uploads/old.png': 'old\n' });
  const { loses } = await mix({ type: 'remove_mix' });
  expect(loses).toHaveLength(23);
  await pause(20);
  write(m.folder!, { 'uploads/new.png': 'never named\n' });
  const kept = await mix({ type: 'remove_mix', loses });
  expect([kept.folder, kept.loses.includes('uploads/new.png'), read(m, 'uploads/new.png')]).toEqual([m.folder, true, 'never named\n']);
  expect((await mix({ type: 'remove_mix', loses: kept.loses })).folder).toBeNull();
});

const LOCKS: Files = { 'package-lock.json': '1\n', '.gitignore': 'setups\n' };
const setupCommand = (command: string) => h.cmd({ type: 'update_project', projectId, baseBranch: 'main', setupCommand: command, copyFiles: [] });

it('says that the setup did not run when the app ended while the files changed, and starts none while it closes', async () => {
  await begin(LOCKS);
  await setupCommand('cat package-lock.json >> setups');
  tasks.clear();
  await task('A', { 'a.txt': 'a\n' });
  await task('Lock', { 'package-lock.json': '2\n' });
  const m = await move('A', true);
  await setupIs('done');
  hook('post-checkout', 'while [ ! -e "$(git rev-parse --git-common-dir)/go" ]; do sleep 0.05; done');
  const moving = move('Lock', true).catch(() => {});
  await h.waitFor(() => read(m, 'package-lock.json') === '2\n', 'the files are in');
  const killed = kept();
  const closing = h.close(true);
  await pause(300);
  write(h.repo, { '.git/go': '' });
  await Promise.all([closing, moving]);
  await pause(300);
  expect(read(m, 'setups')).toBe('1\n');

  kept(killed);
  h = await startHarness({ ...NO_LOOKS, dataDir: h.dataDir });
  const after = await look();
  expect([on(after), after.problem, after.setup?.is]).toEqual([['A', 'Lock'], null, 'failed']);
  await mix({ type: 'update_mix' });
  await setupIs('done');
  expect(read(m, 'setups')).toBe('1\n2\n');
});

it('finds its folder as it left it when it was killed while the folder followed the base', async () => {
  await begin({ 'a.txt': '1\n' });
  tasks.clear();
  await task('A', { 'a.txt': '2\n' });
  const m = await move('A', true);
  git(h.repo, 'merge', '-q', '--no-ff', '--no-edit', 'task/a'); // by hand
  hook('reference-transaction', 'd=$(git rev-parse --git-common-dir); [ "$1" = committed ] && grep -q " HEAD$" || exit 0; touch "$d/moved"; while [ ! -e "$d/go" ]; do sleep 0.05; done');
  const looking = look();
  await h.waitFor(() => existsSync(path.join(h.repo, '.git/moved')), 'HEAD follows');
  const killed = kept();
  write(h.repo, { '.git/go': '' });
  await looking;
  await h.close(true);
  kept(killed);
  h = await startHarness({ ...NO_LOOKS, dataDir: h.dataDir });
  expect(await look()).toMatchObject({ problem: null, commit: git(m.folder!, 'rev-parse', 'HEAD') });
});

it('goes by where git is, not by what a hook of the repository says after it', async () => {
  await begin(LOCKS);
  await setupCommand('cat package-lock.json >> setups');
  tasks.clear();
  await task('A', { 'a.txt': 'a\n' });
  await task('Lock', { 'package-lock.json': '2\n' });
  hook('post-checkout', 'exit 1');
  const m = await move('A', true);
  await setupIs('done');
  await move('Lock', true);
  await h.waitFor(() => read(m, 'setups') === '1\n2\n', 'the setup ran for both');
});

it('names the task that it does not fit with, not one that only fits together with that one', async () => {
  await begin({ 'l.txt': 'old\n', 'other.txt': 'o\n' });
  tasks.clear();
  await task('X', { 'l.txt': 'new\n' });
  await task('W', { 'other.txt': 'w\n' });
  await task('P', { 'other.txt': 'p\n' });
  commit(h.repo, { 'l.txt': 'main\n' });
  git(dirOf('W'), 'merge', '-q', '--no-edit', 'main');
  commit(dirOf('W'), { 'l.txt': 'new\n' });
  await move('W', true);
  expect(on(await move('X', true))).toEqual(['X', 'W']);
  expect(its(await move('P', true), 'P').unfit).toMatchObject({ with: 'tasks', others: [{ taskId: tasks.get('W') }], text: 'It conflicts with "W" in other.txt.' });
});

it('asks git again only when a branch moved since the last look', async () => {
  await begin({ 'a.txt': '1\n' });
  tasks.clear();
  await task('A', { 'a.txt': '2\n' });
  await h.cmd({ type: 'open_chat', projectId, taskId: tasks.get('A')!, parentId: null, coder: true, name: 'Coder', accountId: h.account('Claude Work').id, model: 'sonnet', effort: null, permissionMode: 'auto', firstMessage: null });
  await h.waitFor(() => h.chat('Coder')?.state === 'idle', 'started');
  const turn = async () => {
    const n = h.turns.length;
    await h.cmd({ type: 'send', chatId: h.chat('Coder').id, text: 'go' });
    await h.waitFor(() => h.turns.length > n && h.chat('Coder').state === 'finished_unread', 'the turn is over');
  };
  await turn();
  await move('A', true);
  commit(h.repo, { 'b.txt': 'base\n' });
  expect((await look()).baseNewer).toBe(true);
  const looks = new Set<string | null>();
  const was = h.engine.snapshot().mixes![0]!.at;
  const seen = () => h.events.flatMap((e) => (e.type === 'mix' && e.mix.at! > was! ? [e.mix] : [])).forEach((m) => looks.add(m.at));
  await turn();
  await pause(1000);
  await turn();
  await pause(1000);
  commit(dirOf('A'), { 'a.txt': '3\n' });
  await turn();
  await h.waitFor(() => its(h.engine.snapshot().mixes![0]!, 'A').newer === 'commits', 'it hears of the commit');
  seen();
  expect(looks.size).toBe(1);
});

it('lets a setup run on when a switch is refused for a file that is in the way', async () => {
  await begin(LOCKS);
  await setupCommand('echo begin >> setups; while [ ! -e go ]; do sleep 0.05; done; echo end >> setups');
  tasks.clear();
  await task('A', { 'a.txt': 'a\n' });
  await task('Lock', { 'package-lock.json': '2\n', 'x.txt': 'x\n' });
  const m = await move('A', true);
  write(m.folder!, { 'x.txt': 'of the product\n' });
  await h.waitFor(() => read(m, 'setups') === 'begin\n', 'the setup began');
  expect(its(await move('Lock', true), 'Lock').unfit).toMatchObject({ with: 'files', files: ['x.txt'] });
  write(m.folder!, { go: '' });
  await setupIs('done');
  expect(read(m, 'setups')).toBe('begin\nend\n');
});

it('switches several at once: those that fit go in and the setup runs once, and one that needs another goes out with it', async () => {
  await begin({ ...LOCKS, 'cart.tsx': 'cart\n', 'l.txt': 'old\n' });
  await setupCommand('cat package-lock.json >> setups');
  tasks.clear();
  await task('W', { 'l.txt': 'new\n', 'package-lock.json': '2\n' });
  await task('A', { 'cart.tsx': 'a\n' });
  await task('B', { 'cart.tsx': 'b\n' });
  await task('X', { 'x.txt': 'x\n' });
  const all = await moveAll(['X', 'B', 'A', 'W'], true);
  expect(on(all)).toEqual(['W', 'A', 'X']);
  expect(its(all, 'B').unfit).toMatchObject({ with: 'tasks', others: [{ taskId: tasks.get('A') }], by: 'on' });
  await setupIs('done');
  expect(read(all, 'setups')).toBe('2\n');

  // X takes over what W did, on a base that went on: with W it fits, without it no more.
  commit(h.repo, { 'l.txt': 'main\n' });
  git(dirOf('W'), 'merge', '-q', '--no-edit', '-X', 'ours', 'main');
  commit(dirOf('X'), { 'l.txt': 'new\n' });
  const updated = await mix({ type: 'update_mix' });
  expect([on(updated), updated.baseAt! > all.baseAt!, updated.baseNewer]).toEqual([['W', 'A', 'X'], true, false]);
  const kept = await move('W', false);
  expect([on(kept), its(kept, 'W').unfit, kept.baseAt]).toMatchObject([['W', 'A', 'X'], { by: 'off', others: [{ taskId: tasks.get('X') }], text: expect.stringContaining('Without it "X" does not fit any more') }, updated.baseAt]);
  expect(on(await moveAll(['W', 'A'], false))).toEqual(['W', 'X']);
  const none = await moveAll(['W', 'X'], false);
  expect([on(none), read(none, 'l.txt'), read(none, 'x.txt')]).toEqual([[], 'main\n', null]);
});

it('says that its folder is not whole when the app ended while it copied the files of the project', async () => {
  await begin({ '.gitignore': '.env\nconf/\n' });
  write(h.repo, { ...Object.fromEntries(Array.from({ length: 4000 }, (_, i) => [`conf/${i}`, `${i}\n`])), '.env': 'KEY=1\n' });
  await h.cmd({ type: 'update_project', projectId, baseBranch: 'main', setupCommand: null, copyFiles: ['conf', '.env'] });
  tasks.clear();
  await task('A', { 'a.txt': 'a\n' });
  const mixes = path.join(path.dirname(path.dirname(dirOf('A'))), '_mixes');
  const moving = move('A', true).catch(() => {});
  const folder = path.join(mixes, await h.waitFor(() => existsSync(mixes) && readdirSync(mixes).find((f) => existsSync(path.join(mixes, f, 'conf'))), 'it copies'));
  await h.close(true);
  await moving;
  expect(existsSync(path.join(folder, '.env'))).toBe(false);

  h = await startHarness({ ...NO_LOOKS, dataDir: h.dataDir });
  const cut = await look();
  expect([cut.folder, cut.problem]).toEqual([folder, 'The app ended while it made the folder. Take it away and switch the branches on again.']);
  await expect(mix({ type: 'update_mix' })).rejects.toThrow('The app ended while it made the folder');
  await mix({ type: 'remove_mix', loses: (await mix({ type: 'remove_mix' })).loses });
  const whole = await move('A', true);
  expect([whole.problem, read(whole, '.env')]).toEqual([null, 'KEY=1\n']);
});

it('stays out of a repository of its own in the folder, and names it before it takes the folder away', async () => {
  await begin({ 'cart.tsx': 'cart\n' });
  git(h.repo, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', h.origin, 'vendor');
  git(h.repo, 'commit', '-q', '-m', 'add vendor');
  tasks.clear();
  await task('Dark mode', { 'dark.css': 'dark\n' });
  await task('Charts', { 'charts.ts': 'charts\n' });
  const { folder } = await move('Dark mode', true);
  const vendor = path.join(folder!, 'vendor');
  git(folder!, 'clone', '-q', h.origin, 'vendor');
  git(vendor, 'commit', '-q', '--allow-empty', '-m', 'its own');
  const [its1, its0] = ['HEAD', 'HEAD^'].map((c) => git(vendor, 'rev-parse', c));
  const lies = (its: string) => write(vendor, { '.git/HEAD': `${its}\n` });
  lies(its0!);
  const evil = makeHostile(vendor);
  write(vendor, { 'README.md': readFileSync(path.join(vendor, 'README.md'), 'utf8').replace(/^./, 'Z') }); // of the same size: git has to read it
  expect([(await look()).changed, evil.ran()]).toEqual([[], []]);
  git(h.repo, 'config', 'submodule.recurse', 'true');
  write(folder!, { 'cart.tsx': 'other\n' });
  lies(its1!); // that is a change of the project's own files, and stays with the user
  expect((await look()).changed).toEqual(['cart.tsx', 'vendor']);
  expect([(await mix({ type: 'put_back_mix', files: ['cart.tsx', 'vendor'] })).changed, evil.ran()]).toEqual([['vendor'], []]);
  lies(its0!);
  expect([on(await move('Charts', true)), evil.ran()]).toEqual([['Dark mode', 'Charts'], []]);

  const { loses } = await mix({ type: 'remove_mix' });
  expect([loses, existsSync(path.join(vendor, 'README.md')), evil.ran()]).toEqual([[expect.stringMatching(/^vendor \(another repository: the app did not look in it\)$/)], true, []]);
  expect(await mix({ type: 'remove_mix', loses })).toMatchObject({ folder: null });
});

/* ---------- the product runs there ---------- */

// Writes its number and that of a child in a group of its own into `pids`, and then its address, with colours in it.
const SERVER = `
const child = require('child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { detached: true });
require('fs').writeFileSync('pids', process.pid + ' ' + child.pid);
console.log('API_TOKEN=abcdef0123456789');
console.log('  Local:   http://localhost:\x1b[1m41999\x1b[22m/shop?key=1');
setTimeout(() => {}, 60000);
`;
const PRODUCT: Files = { 'server.cjs': SERVER, 'package.json': '{ "scripts": { "test": "x", "dev": "node server.cjs" } }', 'package-lock.json': '1', '.gitignore': 'pids\n' };
const command = `'${process.execPath}' server.cjs`;
const run = (): MixRun => h.engine.snapshot().mixes![0]!.run!;
const answers = () => h.waitFor(() => run().is === 'running' && run().address, 'it says its address');
const pids = (m: MixState) => read(m, 'pids')!.split(' ').map(Number);

it('runs the product with the command that the user confirmed, says its address, and a switch does not end it', async () => {
  await begin(PRODUCT);
  tasks.clear();
  await task('A', { 'a.txt': 'a\n' });
  await task('B', { 'b.txt': 'b\n', 'package.json': '{ "scripts": { "dev": "something else" } }' });
  const m = await move('A', true);
  expect(m.run).toMatchObject({ command: null, offer: { command: 'npm run dev', runs: 'node server.cjs', file: 'package.json' }, is: 'off' });
  await expect(mix({ type: 'start_mix' })).rejects.toThrow('Say first how the product starts');
  await expect(mix({ type: 'set_mix_command', command: 'npm start\nrm -rf x' })).rejects.toThrow('must be one line');
  await expect(h.cmd({ type: 'set_mix_command', projectId, command })).rejects.toThrow('Only the user can do that');
  await mix({ type: 'set_mix_command', command });

  await mix({ type: 'start_mix' });
  expect(await answers()).toBe('http://localhost:41999/shop');
  const { text } = (await mix({ type: 'get_mix_output' })) as unknown as { text: string };
  expect([text.includes('Local:'), text.includes('abcdef0123456789')]).toEqual([true, false]);
  const first = pids(m);
  const both = await move('B', true);
  expect([both.run, read(both, 'b.txt'), first.map(isPidAlive)]).toMatchObject([{ command, offer: { runs: 'something else' }, is: 'running', behind: true }, 'b\n', [true, true]]);

  await mix({ type: 'start_mix' }); // again
  await answers();
  const second = pids(m);
  expect([first.map(isPidAlive), second.map(isPidAlive), run().behind]).toEqual([[false, false], [true, true], false]);
  expect((await mix({ type: 'stop_mix' })).run).toMatchObject({ is: 'off', address: null });
  expect(second.map(isPidAlive)).toEqual([false, false]);

  await mix({ type: 'set_mix_command', command: `echo no database; exit 3` });
  await mix({ type: 'start_mix' });
  await h.waitFor(() => run().is === 'ended', 'it ended by itself');
  expect(run()).toMatchObject({ code: 3, why: 'It ended with exit code 3', last: 'no database' });

  // A Node error says why in its first line, far above the last ones. Behind it npm says that the script failed. All of it through one
  // pipe: of two, a busy app can read the later words first.
  await mix({ type: 'set_mix_command', command: `exec 2>&1; '${process.execPath}' -e 'console.log("Listening soon"); require("left-pad-none")'; echo; printf "n%s error code 1" pm; exit 1` });
  await mix({ type: 'start_mix' });
  await h.waitFor(() => run().is === 'ended' && run().code === 1, 'it fell over');
  expect(run().last).toMatch(/^Error: Cannot find module 'left-pad-none'\nRequire stack:\n/);
  expect(((await mix({ type: 'get_mix_output' })) as unknown as { text: string }).text).toMatch(/^Listening soon\n[^]*npm error code 1$/);
});

it('ends for the setup command and starts again after it, but not after one that failed', async () => {
  await begin(PRODUCT);
  await h.cmd({ type: 'update_project', projectId, baseBranch: 'main', setupCommand: '! test -f breaks', copyFiles: [] });
  tasks.clear();
  await task('A', { 'a.txt': 'a\n' });
  await task('B', { 'package-lock.json': '2' });
  await task('C', { 'breaks': '', 'package.json': '{}' });
  const m = await move('A', true);
  await mix({ type: 'set_mix_command', command });
  await mix({ type: 'start_mix' });
  await answers();
  const first = pids(m);
  await move('B', true);
  await h.waitFor(() => run().is === 'running' && run().address && pids(m)[0] !== first[0], 'it started again');
  expect([first.map(isPidAlive), run().behind, h.events.some((e) => e.type === 'mix' && e.mix.run!.is === 'waits' && e.mix.setup?.is === 'running')]).toEqual([[false, false], false, true]);
  await move('C', true);
  await h.waitFor(() => run().is === 'ended', 'it does not start');
  expect(run().why).toBe('The setup command failed, so it was not started.');
  expect(pids(m).map(isPidAlive)).toEqual([false, false]);

  // Start runs the setup again first, and brings in nothing newer.
  commit(dirOf('A'), { 'a.txt': 'newer\n' });
  rmSync(path.join(m.folder!, 'breaks'));
  const n = h.events.length;
  await mix({ type: 'start_mix' });
  await answers();
  expect(h.events.slice(n).some((e) => e.type === 'mix' && e.mix.run!.is === 'waits' && e.mix.setup?.is === 'running')).toBe(true);
  const now = await look();
  expect([now.setup?.is, read(now, 'a.txt'), its(now, 'A').newer]).toEqual(['done', 'a\n', 'commits']);
});

it('ends with the app and with its project, and the next engine ends what one that died left running', async () => {
  await begin(PRODUCT);
  tasks.clear();
  await task('A', { 'a.txt': 'a\n' });
  const m = await move('A', true);
  await mix({ type: 'set_mix_command', command });
  await mix({ type: 'start_mix' });
  await answers();
  const died = pids(m);
  const store = new Store(h.dataDir);
  await h.waitFor(() => store.listProcesses()[0], 'its number is kept');
  store.close();
  const next = await startHarness({ ...NO_LOOKS, dataDir: killedNow(h) });
  await h.waitFor(() => !died.some(isPidAlive), 'the next engine ends it');
  expect(next.engine.snapshot().mixes![0]!.run).toMatchObject({ command, is: 'off' });
  await next.close();

  await h.waitFor(() => run().is === 'ended', 'this engine sees it');
  await mix({ type: 'start_mix' });
  await answers();
  const withApp = pids(m);
  await h.close(true);
  expect(withApp.map(isPidAlive)).toEqual([false, false]);
  h = await startHarness({ ...NO_LOOKS, dataDir: h.dataDir });
  expect(run()).toMatchObject({ command, is: 'off' });
  await mix({ type: 'start_mix' });
  await answers();
  const withProject = pids(m);
  await h.cmd({ type: 'remove_project', projectId });
  expect(withProject.map(isPidAlive)).toEqual([false, false]);
});

it('the next engine ends a setup command that one that died left running, before anything else is done in the folder', async () => {
  await begin({ '.gitignore': 'setups\n' });
  await setupCommand('echo $$ >> setups; trap "" TERM; sleep 60 & wait; sleep 60');
  tasks.clear();
  await task('A', { 'a.txt': 'a\n' });
  await task('B', { 'b.txt': 'b\n' });
  const m = await move('A', true);
  const old = Number(await h.waitFor(() => read(m, 'setups'), 'the setup runs'));
  await pause(1_000); // its number is kept by now
  const next = await startHarness({ ...NO_LOOKS, dataDir: killedNow(h), worktrees: h.worktrees });
  try {
    const after = (await next.engine.handleCommand({ id: 'b', projectId, type: 'switch_mix', taskIds: [tasks.get('B')!], on: true }, { send: () => {} } as never)) as MixState;
    expect([isPidAlive(old), read(after, 'b.txt')]).toEqual([false, 'b\n']);
  } finally {
    await next.close();
  }
});

it('says how the files are others than those that the product was started with, and which it has run with', async () => {
  await begin(PRODUCT);
  tasks.clear();
  await task('A', { 'a.txt': 'a\n' });
  await task('B', { 'b.txt': 'b\n' });
  await task('Merged', { 'm.txt': 'm\n' });
  await moveAll(['A', 'Merged'], true);
  await mix({ type: 'set_mix_command', command });
  await mix({ type: 'start_mix' });
  await answers();
  const now = (m: MixState) => [m.run!.since, m.run!.behind, m.ran];
  const [a, b] = [tasks.get('A')!, tasks.get('B')!];
  expect(now(await look())).toEqual([null, false, true]);
  expect(now(await move('B', true))).toEqual([{ in: [b], out: [], newer: [], base: false }, true, false]);
  expect(now(await move('B', false))).toEqual([null, false, true]);

  git(h.repo, 'merge', '-q', '--no-ff', '--no-edit', 'task/merged'); // by hand: the folder follows, no file is another
  expect(now(await look())).toEqual([null, false, true]);
  expect(now(await move('A', false))).toEqual([{ in: [], out: [a], newer: [], base: false }, true, false]);
  commit(h.repo, { 'base.txt': 'base\n' });
  commit(dirOf('A'), { 'a.txt': 'newer\n' });
  expect(now(await move('A', true))).toEqual([{ in: [], out: [], newer: [a], base: true }, true, false]);

  // B comes in, and is merged by hand: it is in the base then, and no task that came in.
  expect(now(await move('B', true))[0]).toEqual({ in: [b], out: [], newer: [a], base: true });
  git(h.repo, 'merge', '-q', '--no-ff', '--no-edit', 'task/b');
  expect(now(await look())[0]).toEqual({ in: [], out: [], newer: [a], base: true });

  // Without an address it has run once it did not end for a while; one that ends at once has not.
  await mix({ type: 'set_mix_command', command: 'exit 0' });
  await mix({ type: 'start_mix' });
  await h.waitFor(() => run().is === 'ended', 'it ended');
  expect((await look()).ran).toBe(false);
  await mix({ type: 'set_mix_command', command: 'sleep 60' });
  expect((await mix({ type: 'start_mix' })).ran).toBe(false);
  await h.waitFor(() => h.engine.snapshot().mixes![0]!.ran, 'it runs for a while');
  await h.close(true);
  h = await startHarness({ ...NO_LOOKS, dataDir: h.dataDir });
  expect((await look()).ran).toBe(true);
});

it('starts nothing that package.json says and the user has not seen, also not after a setup; without a folder it starts the base', async () => {
  const [node, dev] = ['node', 'node server.cjs'];
  const scripts = (all: Record<string, string>) => JSON.stringify({ scripts: all });
  await begin({ ...PRODUCT, 'package.json': scripts({ dev }) });
  await setupCommand('true');
  tasks.clear();
  await task('B', { 'package-lock.json': '2', 'package.json': scripts({ dev: `npm run -s build && ${dev}`, build: `${node} -e 0`, predev: 'true', other: 'x' }) });
  expect((await mix({ type: 'set_mix_command', command: 'npm run dev' })).run).toMatchObject({ is: 'off', confirm: { file: 'package.json', was: '', runs: dev, unclear: false } });
  await expect(mix({ type: 'start_mix' })).rejects.toThrow('package.json says something else for this command than you confirmed');
  await expect(mix({ type: 'start_mix', runs: 'vite' })).rejects.toThrow('something else by now');
  const m = await mix({ type: 'start_mix', runs: dev });
  expect([m.folder === null, on(m), m.run!.confirm]).toEqual([false, [], null]);
  await answers();

  const all = ['predev: true', `dev: npm run -s build && ${dev}`, `build: ${node} -e 0`].join('\n');
  await move('B', true);
  await h.waitFor(() => run().is === 'off' && h.engine.snapshot().mixes![0]!.setup?.is === 'done', 'the setup is over');
  expect(run().confirm).toEqual({ file: 'package.json', was: dev, runs: all, unclear: false });
  await expect(mix({ type: 'start_mix' })).rejects.toThrow('Look at it first');
  await mix({ type: 'start_mix', runs: all });
  await answers();
  expect(run().confirm).toBeNull();

  // What the app cannot read he confirms once for this command.
  const { confirm } = (await mix({ type: 'set_mix_command', command: 'npm run dev -w web' })).run!;
  expect(confirm).toEqual({ file: 'package.json', was: '', runs: '', unclear: true });
  await expect(mix({ type: 'start_mix', runs: '' })).rejects.toThrow('something else by now');
  await mix({ type: 'start_mix', runs: '', unclear: true });
  await move('B', false);
  expect((await look()).run!.confirm).toBeNull();
});

/* ---------- the setting ---------- */

const turn = (scope: RuleScope, switches: boolean | null) => h.cmd({ type: 'set_rules', rules: { ...emptyRuleSet(scope), switches } });

it('turned off it asks git nothing, takes a clean folder away with the product in it, and is off for one project alone', async () => {
  await begin(PRODUCT);
  tasks.clear();
  await task('A', { 'a.txt': 'a\n' });
  const m = await move('A', true);
  await mix({ type: 'set_mix_command', command });
  await mix({ type: 'start_mix' });
  await answers();
  const left = pids(m);
  rmSync(path.join(m.folder!, 'pids'));
  await turn({ level: 'project', projectId }, false);
  await h.waitFor(() => h.events.some((e) => e.type === 'mix_off' && e.projectId === projectId), 'nothing is left');
  expect([h.engine.snapshot().mixes, existsSync(m.folder!), left.map(isPidAlive)]).toEqual([[], false, [false, false]]);

  const trace = mkdtempSync(path.join(os.tmpdir(), 'orchestrator-test-'));
  process.env.GIT_TRACE2_EVENT = trace;
  try {
    for (const cmd of [{ type: 'get_mix' }, { type: 'start_mix' }, { type: 'update_mix' }] as const) await expect(mix(cmd)).rejects.toThrow('Switches is off for this project: turn it on in Settings first.');
  } finally {
    delete process.env.GIT_TRACE2_EVENT;
  }
  expect(readdirSync(trace)).toEqual([]);

  // Off for all but on for this one, and the other way round.
  await turn({ level: 'app' }, false);
  await turn({ level: 'project', projectId }, true);
  expect((await look()).run!.command).toBe(command);
  await turn({ level: 'app' }, true);
  await turn({ level: 'project', projectId }, null);
  expect(on(await move('A', true))).toEqual(['A']);
});

it('turned off while files would be lost it leaves the folder, says where and what, and is as it was when it is on again', async () => {
  await begin({ 'a.txt': '1\n' });
  tasks.clear();
  await task('A', { 'a.txt': '2\n' });
  const m = await move('A', true);
  write(m.folder!, { 'upload.png': 'of the user\n' });
  await turn({ level: 'app' }, false);
  const off = await h.waitFor(() => h.engine.snapshot().mixes!.find((x) => x.off), 'it says what is left');
  expect(off).toMatchObject({ off: true, folder: m.folder, loses: ['upload.png'] });
  await expect(look()).rejects.toThrow('Switches is off');
  await h.close(true);
  h = await startHarness({ ...NO_LOOKS, dataDir: h.dataDir });
  expect(h.engine.snapshot().mixes).toMatchObject([{ off: true, loses: ['upload.png'] }]);
  await turn({ level: 'app' }, null);
  const again = await look();
  expect([again.off, on(again), again.commit, read(again, 'upload.png')]).toEqual([undefined, ['A'], m.commit, 'of the user\n']);

  // Not as the app left it: it stays, whatever is in it. The user takes it away himself, with what he saw.
  rmSync(path.join(m.folder!, 'upload.png'));
  git(m.folder!, 'commit', '-q', '--allow-empty', '-m', 'by hand');
  await turn({ level: 'app' }, false);
  const other = await h.waitFor(() => h.engine.snapshot().mixes!.find((x) => x.off), 'it stays');
  expect([other.folder, other.problem]).toEqual([m.folder, expect.stringContaining('Another commit')]);
  const { loses } = await mix({ type: 'remove_mix' });
  expect([loses, h.engine.snapshot().mixes]).toMatchObject([[`commit ${git(m.folder!, 'rev-parse', '--short=7', 'HEAD')}`], [{ off: true, loses }]]);
  await mix({ type: 'remove_mix', loses });
  expect([existsSync(m.folder!), h.engine.snapshot().mixes]).toEqual([false, []]);
});

it('ends the product when the user takes his trust back, and says in words why the folder stays when it is turned off then', async () => {
  await begin(PRODUCT);
  tasks.clear();
  await task('A', { 'a.txt': 'a\n' });
  const m = await move('A', true);
  await mix({ type: 'set_mix_command', command });
  await mix({ type: 'start_mix' });
  await answers();
  const ran = pids(m);
  await h.trust(projectId, false);
  await h.waitFor(() => run().is === 'off', 'it ended');
  expect(ran.map(isPidAlive)).toEqual([false, false]);
  await turn({ level: 'app' }, false);
  const off = await h.waitFor(() => h.engine.snapshot().mixes!.find((x) => x.off), 'it stays');
  expect(off).toMatchObject({ folder: m.folder, problem: expect.stringMatching(/^The project ".*" is not trusted yet, so git may not work in it\.$/) });
});

it('starts nothing after it was turned off, or its project removed, while the folder was made', async () => {
  await begin(PRODUCT);
  tasks.clear();
  await mix({ type: 'set_mix_command', command });
  hook('post-checkout', 'd=$(git rev-parse --git-common-dir); touch "$d/makes"; while [ ! -e "$d/go" ]; do sleep 0.05; done');
  const mixes = () => git(h.repo, 'worktree', 'list').includes('_mixes');
  for (const stops of [() => turn({ level: 'app' }, false), () => h.cmd({ type: 'remove_project', projectId })]) {
    for (const f of ['go', 'makes']) rmSync(path.join(h.repo, '.git', f), { force: true });
    await turn({ level: 'app' }, null);
    const n = h.events.length;
    const starting = mix({ type: 'start_mix' }).catch(() => {});
    await h.waitFor(() => existsSync(path.join(h.repo, '.git/makes')), 'git makes the folder');
    const stopping = stops();
    await pause(100);
    write(h.repo, { '.git/go': '' });
    await Promise.all([starting, stopping]);
    await h.waitFor(() => !mixes(), 'the folder is gone');
    expect(h.events.slice(n).some((e) => e.type === 'mix' && ['running', 'waits'].includes(e.mix.run!.is))).toBe(false);
  }
});

it('starts nothing after Stop, also when a start or a setup was on its way', async () => {
  const slow = SERVER.replace("console.log('API", "process.on('SIGTERM', () => setTimeout(() => setInterval(() => require('fs').existsSync('stay') || process.exit(), 20), 700));\nconsole.log('API");
  await begin({ ...PRODUCT, 'server.cjs': slow });
  await setupCommand('true');
  tasks.clear();
  await task('Lock', { 'package-lock.json': '2' });
  await mix({ type: 'set_mix_command', command });
  const over = async () => {
    await h.waitFor(() => h.engine.snapshot().mixes![0]!.setup?.is === 'done', 'the setup is over');
    await pause(300);
    expect(run().is).toBe('off');
  };
  for (const goes of [() => mix({ type: 'start_mix' }), () => move('Lock', true)]) {
    await mix({ type: 'start_mix' });
    await answers();
    const went = goes();
    await pause(400); // the product is on its way out
    expect((await mix({ type: 'stop_mix' })).run!.is).toBe('off');
    await went;
    await over();
  }
  // Stop comes first, and the switch needs a setup while the product is still on its way out
  await mix({ type: 'start_mix' });
  await answers();
  const folder = h.engine.snapshot().mixes![0]!.folder!;
  write(folder, { stay: '' });
  const stopped = mix({ type: 'stop_mix' });
  const went = move('Lock', false);
  const lock = () => {
    try {
      return readFileSync(path.join(folder, 'package-lock.json'), 'utf8');
    } catch {
      return null; // git is just writing it
    }
  };
  await h.waitFor(() => lock() === '1', 'the switch wrote its files');
  await pause(300);
  rmSync(path.join(folder, 'stay'));
  await Promise.all([stopped, went]);
  await over();
});

it('shows a folder that stayed when its project comes back while it is off', async () => {
  await begin();
  tasks.clear();
  await task('A', { 'a.txt': 'a\n' });
  const m = await move('A', true);
  write(m.folder!, { 'upload.png': 'of the user\n' });
  await h.cmd({ type: 'remove_project', projectId });
  await turn({ level: 'app' }, false);
  await h.cmd({ type: 'create_project', name: 'demo', repoPath: h.repo, baseBranch: 'main' });
  expect(await h.waitFor(() => h.engine.snapshot().mixes![0], 'it shows')).toMatchObject({ off: true, folder: m.folder });
});

it('knows the folder that git was still making when he took his trust back and turned it off', async () => {
  await begin(PRODUCT);
  tasks.clear();
  await mix({ type: 'set_mix_command', command });
  hook('post-checkout', 'd=$(git rev-parse --git-common-dir); touch "$d/makes"; while [ ! -e "$d/go" ]; do sleep 0.05; done');
  const starting = mix({ type: 'start_mix' }).catch(() => {});
  await h.waitFor(() => existsSync(path.join(h.repo, '.git/makes')), 'git makes the folder');
  await h.trust(projectId, false);
  await turn({ level: 'app' }, false);
  await pause(200);
  expect(h.events.some((e) => e.type === 'mix_off')).toBe(false);
  write(h.repo, { '.git/go': '' });
  await starting;
  const off = await h.waitFor(() => h.engine.snapshot().mixes!.find((x) => x.off), 'it says what is left');
  expect([existsSync(off.folder!), off.problem, off.run!.is]).toEqual([true, expect.stringContaining('is not trusted yet'), 'off']);
});
