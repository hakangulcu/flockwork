// The mix of a project (mix.ts) on real git repositories: what lies in its folder, what does not fit, and what is merged.
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import type { Id, MixState, MixTask, Task, WindowCommandBody } from '../../src/shared/protocol.js';
import { Store } from '../../src/engine/store.js';
import { gate, git, startHarness, type Harness } from './harness.js';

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
type Mix = Extract<WindowCommandBody, { type: `${string}_mix` }> extends infer C ? (C extends unknown ? Omit<C, 'projectId'> : never) : never;
const mix = (cmd: Mix) => h.engine.handleCommand({ id: randomUUID(), projectId, ...cmd } as never, { send: () => {} } as never) as Promise<MixState>;
const move = (name: string, on: boolean) => mix({ type: 'switch_mix', taskId: tasks.get(name)!, on });
const look = () => mix({ type: 'get_mix' });
const its = (m: MixState, name: string): MixTask => m.tasks.find((t) => t.taskId === tasks.get(name))!;
const on = (m: MixState) => [...tasks.keys()].filter((n) => its(m, n)?.on);
const read = (m: MixState, file: string) => (existsSync(path.join(m.folder!, file)) ? readFileSync(path.join(m.folder!, file), 'utf8') : null);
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
  expect(its(b, 'B').unfit).toEqual({ with: 'tasks', others: [{ taskId: tasks.get('A'), files: ['cart.tsx'] }], files: ['cart.tsx'], text: 'It conflicts with "A" in cart.tsx.' });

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
  expect([update.commit, on(update), its(update, 'A').unfit]).toEqual([fits.commit, ['A', 'Move', 'Fix'], { with: 'base', others: [], files: ['cart.tsx'], text: 'It conflicts with main in cart.tsx.' }]);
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
  expect([on(env), its(env, 'Env').unfit, read(env, 'next-env.d.ts')]).toEqual([['Cart'], { with: 'files', others: [], files: ['next-env.d.ts'], text: expect.any(String) }, 'of the product\n']);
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
  const rest = await mix({ type: 'merge_mix', commit: part.commit! });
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
  await expect(mix({ type: 'merge_mix', commit: was.commit! })).rejects.toThrow('The work of "B", which is closed, still lies in the folder');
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
  await expect(h.cmd({ type: 'switch_mix', projectId, taskId: tasks.get('A')!, on: true })).rejects.toThrow('Only the user can do that');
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
