// The pull request of a task, opened by the user in the window: with a real git and a fake `gh`. The remote has an address on
// github.com, and its `ssh` leads to the bare repository beside it.
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import type { MergeState, PullState, Task } from '../../src/shared/protocol.js';
import { git, startHarness, type Harness } from './harness.js';

vi.setConfig({ testTimeout: 60_000 });
const FAKE = fileURLToPath(new URL('../../src/engine/adapters/__fixtures__/fake-gh.mjs', import.meta.url));
const REPO = 'me/app';

let h: Harness;
const roots: string[] = [];
afterEach(async () => {
  await h?.close();
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

interface Hub {
  pulls: { number: number; repo: string; from: string; head: string; base: string; state?: string; oid?: string }[];
  ways: string[];
  account: string;
  visibility: string;
  go?: boolean;
  calls: { args: string[]; input: any; cwd: string; prompts: boolean }[];
}

async function world({ gh = true } = {}) {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'orchestrator-pulls-')));
  roots.push(root);
  const dataDir = path.join(root, 'data');
  const file = path.join(root, 'github.json');
  const command = path.join(root, 'gh');
  const time = { now: Date.now() };
  const opened: string[][] = [];
  const start = async () => {
    h = await startHarness({ dataDir, now: () => time.now, gh: { command, lookMs: 3_000, openMs: 3_000 }, programs: { folders: [], start: async (args) => void opened.push(args) } });
  };
  await start();
  const install = () => writeFileSync(command, `#!/bin/sh\nexec '${process.execPath}' '${FAKE}' '${file}' "$@"\n`, { mode: 0o755 });
  if (gh) install();
  writeFileSync(file, JSON.stringify({ repo: REPO, account: 'me', visibility: 'PUBLIC', origin: h.origin, pulls: [], next: 7, ways: [], calls: [] }));
  const { projectId } = await h.setup({});
  git(h.repo, 'config', 'remote.origin.pushurl', `git@github.com:${REPO}.git`);
  const ssh = path.join(root, 'ssh');
  writeFileSync(ssh, `#!/bin/sh\ncase "$*" in *receive-pack*) exec git receive-pack '${h.origin}';; esac\n`, { mode: 0o755 });
  git(h.repo, 'config', 'core.sshCommand', ssh);
  const t = await h.cmd<Task>({ type: 'create_task', projectId, name: 'Two cards' });
  const commit = (message: string) => git(t.worktreePath!, 'commit', '--quiet', '--allow-empty', '-m', message);
  const look = () => h.cmd<MergeState>({ type: 'get_merge', taskId: t.id });
  const push = async () => h.cmd<MergeState>({ type: 'push_task', taskId: t.id, at: (await look()).at });
  const pull = () => h.cmd<PullState>({ type: 'get_pull', taskId: t.id });
  const hub = () => JSON.parse(readFileSync(file, 'utf8')) as Hub;
  const change = (x: Partial<Hub>) => writeFileSync(file, JSON.stringify({ ...hub(), ...x }));
  // As the window sends it, with what it showed.
  const open = ({ plan }: PullState, title = 'My title', text = 'My text\n\n`$(x)` "it\'s"') => h.engine.handleCommand({ id: randomUUID(), type: 'open_pull', taskId: t.id, plan: plan!, title, text }, { send: () => {} } as never) as Promise<PullState & { mine: boolean | null }>;
  const task = () => h.engine.snapshot().tasks.find((x) => x.id === t.id)!;
  writeFileSync(path.join(t.worktreePath!, 'a.txt'), 'a\n');
  git(t.worktreePath!, 'add', '.');
  commit('Refund over two cards');
  return { projectId, t, install, commit, look, push, pull, hub, change, open, task, start, opened, later: (ms: number) => void (time.now += ms) };
}
const posts = (hub: Hub) => hub.calls.filter((c) => c.args.includes('POST'));

it('opens the pull request of a pushed task with exactly what the user saw and wrote, and knows it after a restart', async () => {
  const w = await world();
  expect((await w.push()).step).toBe('pushed');
  const shown = await w.pull();
  const head = git(w.t.worktreePath!, 'rev-parse', 'HEAD');
  expect(shown).toMatchObject({ pull: null, sure: true, why: null, plan: { repo: REPO, branch: 'task/two-cards', base: 'main', head, account: 'me', public: true } });
  await w.pull();
  expect(w.hub().calls).toHaveLength(1); // not again within the minute
  // Only the window may: `flockwork` and all others come without one.
  await expect(h.cmd({ type: 'open_pull', taskId: w.t.id, plan: shown.plan!, title: 'x', text: '' })).rejects.toThrow('Only the user');

  expect(await w.open(shown)).toMatchObject({ pull: { repo: REPO, number: 7 }, mine: true, plan: null });
  const [post, ...more] = posts(w.hub());
  expect(more).toEqual([]);
  expect(post).toEqual({ args: ['api', `repos/${REPO}/pulls`, '--method', 'POST', '--hostname', 'github.com', '--input', '-'], input: { title: 'My title', body: 'My text\n\n`$(x)` "it\'s"', head: 'task/two-cards', base: 'main' }, cwd: '/', prompts: false });

  await h.close(true);
  await w.start();
  expect(w.task().pull).toEqual({ repo: REPO, number: 7 });
  expect(await w.pull()).toMatchObject({ pull: { number: 7 }, sure: true, plan: null });
  await h.cmd({ type: 'open_in', of: { taskId: w.t.id }, what: 'github' });
  expect(w.opened).toEqual([[`https://github.com/${REPO}/pull/7`]]);
});

it('leaves one pull request after two presses, and after one that GitHub took without an answer in time', async () => {
  const w = await world();
  await w.push();
  const shown = await w.pull();
  w.change({ ways: ['late'] });
  const first = w.open(shown);
  await vi.waitFor(() => expect(w.hub().calls).toHaveLength(2));
  const second = w.open(shown);
  // With other words it is no second press: they would be lost, and he would not know it.
  await expect(w.open(shown, 'A better title')).rejects.toThrow('being opened just now');
  await new Promise((r) => setTimeout(r, 500));
  expect(w.hub().calls).toHaveLength(2); // the second asks nothing of its own
  w.change({ go: true });
  expect((await Promise.all([first, second])).map((x) => [x.pull?.number, x.mine])).toEqual([[7, true], [7, true]]);
  expect(posts(w.hub())).toHaveLength(1);

  w.change({ pulls: [], ways: ['', 'taken'] }); // closed on GitHub since; then its answer never comes
  expect(await w.open(shown)).toMatchObject({ pull: { number: 8 }, mine: true });
  // A chat opened one meanwhile, into another base: GitHub itself would take a second one.
  w.change({ pulls: [{ number: 12, repo: REPO, from: REPO, head: 'task/two-cards', base: 'staging' }] });
  expect(await w.open(shown)).toMatchObject({ pull: { number: 12 }, mine: false });
  expect(w.hub().pulls).toHaveLength(1);
});

it('says of one found after an unclear end that it is his only when it has his words, and never that it is not', async () => {
  const w = await world();
  await w.push();
  const shown = await w.pull();
  const again = (ways: string[]) => w.change({ pulls: [], ways });
  again(['', 'broke']);
  expect(await w.open(shown)).toMatchObject({ pull: { number: 7 }, mine: true });
  again(['', 'cut', 'silent']);
  await expect(w.open(shown)).rejects.toThrow(/unexpected EOF.*may be open all the same/);
  expect(await w.open(shown)).toMatchObject({ pull: { number: 8 }, mine: true });
  again(['', 'taken', 'silent']);
  await expect(w.open(shown)).rejects.toThrow('may be open all the same');
  expect(await w.open(shown, 'Other words')).toMatchObject({ pull: { number: 9 }, mine: null });
  expect(w.task().log.at(-1)?.text).toBe('Pull request #9 was open when the app looked.');
  expect(posts(w.hub())).toHaveLength(3);
});

it('an answer that GitHub began before the pull request was opened does not take it away again', async () => {
  const w = await world();
  await w.push();
  const shown = await w.pull();
  w.later(61_000);
  w.change({ ways: ['late'] });
  const old = w.pull();
  await vi.waitFor(() => expect(w.hub().calls).toHaveLength(2));
  await w.open(shown);
  w.change({ go: true });
  expect(await old).toMatchObject({ pull: { number: 7 }, plan: null });
  expect(w.task().pull).toEqual({ repo: REPO, number: 7 });
});

it('offers to push again a branch that was deleted on GitHub', async () => {
  const w = await world();
  await w.push();
  const shown = await w.pull();
  git(h.origin, 'update-ref', '-d', 'refs/heads/task/two-cards');
  await expect(w.open(shown)).rejects.toThrow('changed after the app showed it');
  expect(await w.look()).toMatchObject({ step: 'ready', link: null, commits: 1 });
  await w.push();
  expect(await w.pull()).toMatchObject({ plan: { head: shown.plan!.head } });
  git(h.origin, 'update-ref', '-d', 'refs/heads/task/two-cards');
  w.later(61_000);
  expect(await w.pull()).toMatchObject({ plan: null }); // also without a press
  expect((await w.look()).step).toBe('ready');
});

it('shows a pull request that was opened elsewhere and offers no other one, but takes none of a fork for it', async () => {
  const w = await world();
  await w.push();
  const at = { head: 'task/two-cards', base: 'main', repo: REPO };
  w.change({ pulls: [{ number: 3, from: 'stranger/app', ...at }] });
  expect(await w.pull()).toMatchObject({ pull: null, plan: { repo: REPO } });
  w.change({ pulls: [{ number: 3, from: 'stranger/app', ...at }, { number: 4, from: REPO, ...at }] });
  w.later(61_000);
  expect(await w.pull()).toMatchObject({ pull: { repo: REPO, number: 4 }, plan: null });
  expect(w.task().pull).toEqual({ repo: REPO, number: 4 });
  w.change({ pulls: [] });
  w.later(61_000);
  expect(await w.pull()).toMatchObject({ pull: null, plan: { repo: REPO } }); // closed there
  expect(w.task().pull).toBeNull();
});

it('offers nothing for work that was merged on GitHub a moment ago, and finds it in the base by itself', async () => {
  const w = await world();
  await w.push();
  const shown = await w.pull();
  const other = mkdtempSync(path.join(roots[0]!, 'other-'));
  git(other, 'clone', '--quiet', h.origin, '.');
  git(other, 'merge', '--quiet', '--squash', 'origin/task/two-cards');
  git(other, 'commit', '--quiet', '-m', 'Refund over two cards (#5)');
  git(other, 'push', '--quiet');
  const merged = { number: 5, repo: REPO, from: REPO, head: 'task/two-cards', base: 'main', state: 'MERGED', oid: shown.plan!.head };
  w.change({ pulls: [merged] });
  expect((await w.look()).step).toBe('pushed'); // git has not heard of it
  expect(await w.open(shown)).toMatchObject({ pull: { number: 5, merged: shown.plan!.head }, mine: false });
  expect(posts(w.hub())).toEqual([]);
  expect(await w.pull()).toMatchObject({ pull: { repo: REPO, number: 5, merged: shown.plan!.head }, sure: true, plan: null });
  await vi.waitFor(async () => expect((await w.look()).step).toBe('landed'), { timeout: 10_000 });

  w.commit('More, after the merge');
  writeFileSync(path.join(w.t.worktreePath!, 'b.txt'), 'b\n');
  git(w.t.worktreePath!, 'add', '.');
  w.commit('And a file');
  expect((await w.push()).step).toBe('pushed');
  expect(await w.pull()).toMatchObject({ pull: null, plan: { repo: REPO } });
});

it('pushes and links as before when gh is missing, not signed in or silent, and says what the user can do', async () => {
  const w = await world({ gh: false });
  const pushed = await w.push();
  expect(pushed).toMatchObject({ step: 'pushed', link: `https://github.com/${REPO}/compare/main...task/two-cards?expand=1` });
  expect(await w.pull()).toEqual({ pull: null, sure: false, plan: null, why: expect.stringContaining('is installed') });
  w.install();
  w.change({ ways: ['signed out', 'silent'] });
  expect(await w.pull()).toEqual({ pull: null, sure: false, plan: null, why: expect.stringContaining('gh auth login') });
  let answered = false;
  const silent = w.pull().finally(() => (answered = true));
  expect((await w.look()).step).toBe('pushed');
  expect(answered).toBe(false); // the panel did not wait for it
  expect(await silent).toEqual({ pull: null, sure: false, plan: null, why: null });
  // A login that GitHub does not know any more was asked about: not again within the minute.
  w.later(61_000);
  w.change({ ways: ['expired'], calls: [] });
  for (const _ of [1, 2]) expect((await w.pull()).why).toContain('gh auth login');
  expect(w.hub().calls).toHaveLength(1);
});

it('refuses in a project that is not trusted, what GitHub refuses, and a branch that moved after it was shown', async () => {
  const w = await world();
  await w.push();
  const shown = await w.pull();
  w.change({ ways: ['', 'refused'] });
  await expect(w.open(shown)).rejects.toThrow('GitHub did not open the pull request: No commits between main and task/two-cards');

  // Not what he saw: another account, and a repository that everybody can read by now.
  const calls = posts(w.hub());
  w.change({ account: 'work' });
  await expect(w.open(shown)).rejects.toThrow('GitHub account changed');
  w.change({ account: 'me' });
  await expect(w.open({ ...shown, plan: { ...shown.plan!, public: false } })).rejects.toThrow('its visibility');
  expect(posts(w.hub())).toHaveLength(calls.length);
  // What he sees when he looks again is that answer, without another question.
  w.change({ account: 'work' });
  await expect(w.open(shown)).rejects.toThrow('GitHub account changed');
  const asked = w.hub().calls.length;
  expect((await w.pull()).plan).toMatchObject({ account: 'work', title: 'Refund over two cards' });
  expect(w.hub().calls).toHaveLength(asked);
  w.change({ account: 'me' });

  const other = mkdtempSync(path.join(roots[0]!, 'other-'));
  git(other, 'clone', '--quiet', '-b', 'task/two-cards', h.origin, '.');
  git(other, 'commit', '--quiet', '--allow-empty', '-m', 'unseen');
  git(other, 'push', '--quiet');
  await expect(w.open(shown)).rejects.toThrow('task/two-cards on GitHub changed after the app showed it');
  expect((await w.look()).blocker?.text).toBe('task/two-cards on origin has commits that are not here'); // the panel says it too

  const before = w.hub().calls.length;
  await h.trust(w.projectId, false);
  await expect(w.pull()).rejects.toThrow('is not trusted yet');
  await expect(w.open(shown)).rejects.toThrow('is not trusted yet');
  expect(w.hub().calls).toHaveLength(before);
  expect(w.hub().pulls).toEqual([]);
});

it('begins with the words of the commits: of one its subject and body, of several a list under the name of the task', async () => {
  const w = await world();
  git(w.t.worktreePath!, 'commit', '--quiet', '--amend', '-m', 'Refund over two cards', '-m', 'The first card first.\nCo-authored-by: A <a@example.com>\nThe rest after it.', '-m', 'Co-Authored-By: Someone <x@example.com>\nSigned-off-by: Me <me@example.com>');
  await w.push();
  expect((await w.pull()).plan).toMatchObject({ title: 'Refund over two cards', text: 'The first card first.\nThe rest after it.' });
  w.commit('Say it in the docs');
  w.commit('Round the last cent\n\nIt goes to the last card.\n\nCo-Authored-By: Someone <x@example.com>');
  await w.push();
  expect((await w.pull()).plan).toMatchObject({
    title: 'Two cards',
    text: '- Refund over two cards\n\n  The first card first.\n  The rest after it.\n\n- Say it in the docs\n- Round the last cent\n\n  It goes to the last card.',
  });
});
