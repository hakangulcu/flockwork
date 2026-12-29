// What agents do side by side, each on a branch of its own, as jobs of their project (src/engine/jobs.ts): with a real git and a fake `gh`.
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { AgentTree } from '../../src/engine/agents.js';
import { Gh } from '../../src/engine/github.js';
import { AgentJobs } from '../../src/engine/jobs.js';
import { gitUnanswered, gitWorksOnlyWhere } from '../../src/engine/worktrees.js';
import type { Chat, EngineEvent, Project, Task, TranscriptItem } from '../../src/shared/protocol.js';
import { fakeGh, git, makeRepo } from './harness.js';

const ends: (() => unknown)[] = [];
afterEach(async () => {
  for (const end of ends.splice(0).reverse()) await end();
});
const until = async (is: () => unknown, what: string) => {
  for (const end = Date.now() + 20_000; !is(); await new Promise((r) => setTimeout(r, 10))) if (Date.now() > end) throw new Error(`waited for ${what}`);
};

// Projects with a repository each, and chats whose agents do what the test says.
function world({ trusted = true, readMs = 1 } = {}) {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'orch-jobs-')));
  ends.push(() => rmSync(root, { recursive: true, force: true }));
  const [projects, chats, tasks] = [new Map<string, Project>(), new Map<string, Chat>(), [] as Task[]];
  const [trees, settings] = [new Map<string, AgentTree>(), new Map<string, string>()];
  let [n, now] = [0, Date.now()];
  const github = path.join(root, 'github.json');
  const hub = (x?: object) => (x && writeFileSync(github, JSON.stringify({ ...JSON.parse(readFileSync(github, 'utf8')), ...x })), JSON.parse(readFileSync(github, 'utf8')));
  writeFileSync(github, JSON.stringify({ repo: 'mira-k/shop', account: 'mira-k', visibility: 'PRIVATE', pulls: [], next: 1, ways: [], calls: [] }));
  const gh = fakeGh(path.join(root, 'gh'), github);
  gh.install();
  let jobs: AgentJobs;
  const begin = () => {
    jobs = new AgentJobs(
      {
        store: { setting: (k: string) => settings.get(k), putSetting: (k: string, v: string) => void settings.set(k, v), dropSetting: (k: string) => void settings.delete(k) },
        now: () => now,
        project: (id) => projects.get(id),
        chat: (id) => chats.get(id),
        chats: () => chats.values(),
        tasks: () => tasks,
        worktrees: path.join(root, 'of-the-app'),
        gh: new Gh(gh.options, () => now),
        trusted: () => trusted,
        emit: () => {},
        log: (line) => expect.unreachable(line),
      },
      readMs,
    );
    jobs.start();
  };
  begin();
  ends.push(() => jobs.shutdown());
  const project = (id: string) => {
    const { repo } = makeRepo(mkdtempSync(path.join(root, `${id}-`)));
    projects.set(id, { id, name: id, repoPath: repo, baseBranch: 'main', setupCommand: null, copyFiles: [] });
    return repo;
  };
  const chat = (id: string, projectId: string, x: Partial<Chat> = {}) => {
    chats.set(id, { id, projectId, taskId: null, state: 'working', ...x } as Chat);
    trees.set(id, new AgentTree(() => new Date((now += 10)).toISOString()));
  };
  const follow = (chatId: string, item: TranscriptItem) => {
    const [c, tree] = [chats.get(chatId)!, trees.get(chatId)!];
    jobs.saw({ type: 'transcript', event: { chatId, seq: ++n, at: '', item } });
    if (!tree.follow(item)) return;
    tree.on(c);
    jobs.saw(tree.news(c));
  };
  // An agent of a chat, or of another agent. Its worktree is made as Claude Code makes it.
  const agent = (chatId: string, id: string, { by, own = true, on }: { by?: string; own?: boolean; on?: string } = {}) => {
    const { repoPath } = projects.get(chats.get(chatId)!.projectId)!;
    const [folder, branch] = [path.join(repoPath, '.claude/worktrees', `agent-${id}`), on ?? `worktree-agent-${id}`];
    if (own) git(repoPath, 'worktree', 'add', '--quiet', ...(on ? [folder, on] : ['-b', branch, folder, 'main']));
    follow(chatId, { type: 'tool_call', callId: `c-${id}`, name: 'Agent', input: { description: `Job of ${id}` }, subagentOf: by ? `c-${by}` : null });
    follow(chatId, { type: 'subagent', callId: `c-${id}`, status: 'started', description: '', agentId: id, ...(own ? { worktree: { path: folder, branch, depth: by ? 2 : 1 } } : {}) });
    const does = (name: string, input: object, text = 'ok', ok = true) => {
      const callId = `${id}-${++n}`;
      follow(chatId, { type: 'tool_call', callId, name, input, subagentOf: `c-${id}` });
      follow(chatId, { type: 'tool_result', callId, ok, text });
    };
    return {
      folder,
      does,
      edits: (file = path.join(folder, 'a.ts'), ok = true) => does('Edit', { file_path: file, old_string: 'a', new_string: 'b' }, 'ok', ok),
      git: (...args: string[]) => (git(folder, ...args), does('Bash', { command: `git ${args.join(' ')}` })),
      ends: (status: 'done' | 'failed' = 'done', text = 'All of it is done and tried.') => follow(chatId, { type: 'subagent', callId: `c-${id}`, status, description: '', text }),
    };
  };
  const list = (id = 'shop') => (projects.get(id)!.jobs ?? []).map((j) => `${j.branch} "${j.name}" of ${j.leadId} [${j.agents.map((a) => a.id).join(' ')}] ${j.state}${j.pull ? ` #${j.pull.number}` : ''}`);
  const shows = (want: string[], id = 'shop') => until(() => JSON.stringify(list(id)) === JSON.stringify(want), want.join(' | ')).catch(() => expect(list(id)).toEqual(want));
  return {
    ...{ root, projects, chats, tasks, project, chat, agent, follow, shows, hub },
    jobs: () => jobs,
    later: (ms: number) => ((now += ms), jobs.turn()),
    restart: async () => {
      await jobs.shutdown();
      for (const p of projects.values()) delete p.jobs;
      begin();
    },
  };
}

it('shows agents with a worktree and changes of their own as jobs, with the agents that they started, and no reader', async () => {
  const w = world();
  w.project('shop');
  w.chat('lead', 'shop');
  const [login, tax, reader] = [w.agent('lead', 'login'), w.agent('lead', 'tax'), w.agent('lead', 'reader')];
  const helper = w.agent('lead', 'helper', { by: 'login', own: false });
  reader.does('Read', { file_path: path.join(reader.folder, 'README.md') });
  reader.edits(path.join(w.root, 'notes.md')); // no file of its worktree
  reader.edits(undefined, false); // refused
  reader.does('Bash', { command: 'git merge --ff-only origin/main' });
  reader.does('Bash', { command: 'cd /elsewhere && git commit -m x; git -C /elsewhere push' });
  w.agent('lead', 'dot', { own: false }).edits('/x/a.ts');
  login.edits();
  tax.does('Bash', { command: `cd ${tax.folder} && git commit -m tax; cd "$S" && ls` });
  await w.shows(['worktree-agent-login "Job of login" of lead [login helper] working', 'worktree-agent-tax "Job of tax" of lead [tax] working']);
  login.ends();
  tax.ends('failed');
  await w.shows(['worktree-agent-login "Job of login" of lead [login helper] working', 'worktree-agent-tax "Job of tax" of lead [tax] failed']);
  // Its helper asks for a yes.
  w.jobs().asks('lead', 'r1', 'helper', 'It wants to run: npm test');
  Object.assign(w.chats.get('lead')!, { state: 'needs_permission' });
  w.jobs().saw({ type: 'chat', chat: w.chats.get('lead')! });
  await w.shows(['worktree-agent-login "Job of login" of lead [login helper] asks', 'worktree-agent-tax "Job of tax" of lead [tax] failed']);
  expect(w.projects.get('shop')!.jobs![0]).toMatchObject({ asks: 'It wants to run: npm test', doer: 'login', unnamed: true });
  w.follow('lead', { type: 'permission_closed', requestId: 'r1' });
  helper.ends('done', '');
  await w.shows(['worktree-agent-login "Job of login" of lead [login helper] finished', 'worktree-agent-tax "Job of tax" of lead [tax] failed']);
});

it('one branch is one job, by its name now: after a new name, a second agent, a reviewer in its worktree, and when that is gone', async () => {
  const w = world();
  const repo = w.project('shop');
  w.chat('lead', 'shop');
  w.chat('other', 'shop');
  const first = w.agent('lead', 'first');
  await new Promise((r) => setTimeout(r, 300)); // git was asked where it is
  first.git('switch', '--quiet', '-c', 'fix-login');
  await w.shows(['fix-login "Job of first" of lead [first] working']); // it has changed nothing yet
  first.ends('done', '');
  await w.shows(['fix-login "Job of first" of lead [first] no_report']);
  const reviewer = w.agent('lead', 'reviewer', { own: false });
  reviewer.does('Bash', { command: `cd ${first.folder} && git diff main` });
  await w.shows(['fix-login "Job of first" of lead [first reviewer] working']);
  reviewer.ends();
  git(repo, 'worktree', 'remove', '--force', first.folder);
  const second = w.agent('other', 'second', { on: 'fix-login' }); // a later round
  second.edits();
  await w.shows(['fix-login "Job of first" of lead [first reviewer second] working']);
  second.ends();
  git(repo, 'worktree', 'remove', '--force', second.folder);
  await w.shows(['fix-login "Job of first" of lead [first reviewer second] finished']);
  // One that looks into two of them is of neither.
  const third = w.agent('lead', 'third');
  third.edits();
  const both = w.agent('lead', 'both', { own: false });
  for (const { folder } of [third, first]) both.does('Read', { file_path: `${folder}/a.ts` });
  await w.shows(['fix-login "Job of first" of lead [first reviewer second] finished', 'worktree-agent-third "Job of third" of lead [third] working']);

  await w.restart(); // the folders are gone: only the app still knows the branch
  await w.shows(['fix-login "Job of first" of lead [first reviewer second] finished', 'worktree-agent-third "Job of third" of lead [third] working']);
});

it('says that a branch is pushed only while the remote has all of it, and takes title and state from its pull request', async () => {
  const w = world();
  const repo = w.project('shop');
  const origin = git(repo, 'remote', 'get-url', 'origin').trim();
  w.chat('lead', 'shop');
  const a = w.agent('lead', 'a');
  git(a.folder, 'branch', '-m', 'fix-login');
  a.git('commit', '--quiet', '--allow-empty', '-m', 'one');
  a.ends();
  await w.shows(['fix-login "Job of a" of lead [a] finished']);
  const push = () => {
    w.follow('lead', { type: 'tool_call', callId: 'p', name: 'Bash', input: { command: 'git push origin fix-login' }, subagentOf: null });
    git(repo, 'push', '--quiet', 'origin', 'fix-login');
    w.follow('lead', { type: 'tool_result', callId: 'p', ok: true, text: '' });
  };
  push(); // its lead does it, to a remote that is not GitHub
  await w.shows(['fix-login "Job of a" of lead [a] pushed']);
  expect(w.hub().calls).toEqual([]);
  const { went, since, unnamed } = w.projects.get('shop')!.jobs![0]!;
  const [doer] = w.chats.get('lead')!.agents!;
  expect([went, since, unnamed]).toEqual([{ started: doer!.startedAt, changed: doer!.worktree!.changedAt, pushed: expect.any(String) }, doer!.endedAt, undefined]);

  // Without an answer of GitHub the app knows only the number, from the command that opened it.
  git(repo, 'config', 'remote.origin.pushurl', 'https://github.com/mira-k/shop.git');
  w.hub({ ways: ['signed out'] });
  w.later(60_000);
  w.follow('lead', { type: 'tool_call', callId: 'pr', name: 'Bash', input: { command: 'gh pr create --head fix-login --title x' }, subagentOf: null });
  w.follow('lead', { type: 'tool_result', callId: 'pr', ok: true, text: 'https://github.com/mira-k/shop/pull/7\n' });
  await w.shows(['fix-login "Job of a" of lead [a] pushed #7']);
  const pull = { number: 7, repo: 'mira-k/shop', from: 'mira-k/shop', head: 'fix-login', base: 'main', title: 'Fix the login' };
  w.hub({ pulls: [{ ...pull, number: 9, from: 'someone/shop', title: 'Of a fork' }, pull] });
  w.later(5 * 60_000);
  await w.shows(['fix-login "Fix the login" of lead [a] pull_open #7']);
  expect(w.projects.get('shop')!.jobs![0]!.pull).toEqual({ repo: 'mira-k/shop', number: 7, url: 'https://github.com/mira-k/shop/pull/7', title: 'Fix the login', state: 'open' });
  w.hub({ pulls: [{ ...pull, state: 'MERGED', mergedAt: new Date(Date.now() + 3_600_000).toISOString() }] });
  w.later(60_000); // too soon
  w.later(5 * 60_000);
  await w.shows(['fix-login "Fix the login" of lead [a] merged #7']);
  const merged = w.projects.get('shop')!.jobs![0]!;
  expect(merged).toMatchObject({ since: merged.went.merged, pushed: true, went: { ...went, opened: '2026-12-20T09:00:00Z', merged: expect.any(String) } });
  const asked = w.hub().calls.length;
  w.later(60 * 60_000);

  // The next round on this branch is new work, and no merged one.
  git(repo, 'worktree', 'remove', '--force', a.folder);
  const next = w.agent('lead', 'next', { on: 'fix-login' });
  next.git('commit', '--quiet', '--allow-empty', '-m', 'two');
  next.ends();
  await w.shows(['fix-login "Job of a" of lead [a next] finished']);
  expect(w.hub().calls).toHaveLength(asked); // nobody asks about a branch that is merged, nor about one whose newest work is only here
  expect(existsSync(origin)).toBe(true);
});

it('only reads in a project that the user does not trust, and asks nobody about it', async () => {
  const w = world({ trusted: false });
  const repo = w.project('shop');
  w.chat('lead', 'shop');
  ends.push(gitWorksOnlyWhere(() => false));
  const before = gitUnanswered();
  const a = w.agent('lead', 'a');
  a.git('commit', '--quiet', '--allow-empty', '-m', 'one');
  git(repo, 'push', '--quiet', 'origin', 'worktree-agent-a');
  git(repo, 'config', 'remote.origin.url', 'https://github.com/mira-k/shop.git');
  a.ends();
  await w.shows(['worktree-agent-a "Job of a" of lead [a] pushed']);
  w.later(60 * 60_000);
  await new Promise((r) => setTimeout(r, 100));
  expect([w.hub().calls, gitUnanswered() - before]).toEqual([[], 0]);
});

it('keeps two projects apart, and the tasks of the app out', async () => {
  const w = world();
  w.project('shop');
  const other = w.project('blog');
  w.chat('lead', 'shop');
  w.chat('writer', 'blog');
  w.chat('coder', 'blog', { taskId: 't' });
  const [a, c] = [w.agent('lead', 'a'), w.agent('writer', 'c')];
  for (const x of [a, c]) x.git('switch', '--quiet', '-c', 'fix');
  for (const x of [a, c]) x.edits();
  a.ends();
  w.agent('coder', 'd').edits();
  git(other, 'branch', 'task/x');
  w.tasks.push({ id: 't', projectId: 'blog', branch: 'task/x' } as Task);
  w.agent('writer', 'e', { on: 'task/x' }).edits();
  await w.shows(['fix "Job of a" of lead [a] finished']);
  await w.shows(['fix "Job of c" of writer [c] working'], 'blog');
  // Its chat leaves the map, and the job with it.
  Object.assign(w.chats.get('lead')!, { leftAt: 'now', agents: undefined });
  w.jobs().saw({ type: 'chat', chat: w.chats.get('lead')! });
  await w.shows([]);
});

it('asks git once for all that happens in a project within the time', async () => {
  const log = path.join(realpathSync(mkdtempSync(path.join(os.tmpdir(), 'orch-trace-'))), 'log');
  const w = world({ readMs: 700 });
  w.project('shop');
  w.chat('lead', 'shop');
  const agents = ['a', 'b', 'c', 'd'].map((id) => w.agent('lead', id));
  process.env.GIT_TRACE = log;
  ends.push(() => delete process.env.GIT_TRACE);
  const asked = () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter((l) => /built-in: git worktree list/.test(l)).length : 0);
  await until(asked, 'the first look');
  const [before, since] = [asked(), Date.now()];
  for (const a of agents) for (let i = 0; i < 20; i++) a.does('Bash', { command: 'git push origin HEAD' });
  for (const a of agents) a.edits();
  for (const a of agents) a.ends();
  await w.shows(['a', 'b', 'c', 'd'].map((id) => `worktree-agent-${id} "Job of ${id}" of lead [${id}] finished`));
  await until(() => asked() > before, 'the next look');
  expect(Date.now() - since).toBeGreaterThan(300);
  await new Promise((r) => setTimeout(r, 1_000));
  expect(asked()).toBe(before + 1);
});
