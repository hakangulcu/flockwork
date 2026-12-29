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
function world({ trusted = true, readMs = 1, most = 200 } = {}) {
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
      most,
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
    // Until git and GitHub have answered all that was asked by now.
    rest: async () => {
      await new Promise((r) => setTimeout(r, 30));
      await (jobs as unknown as { work: Promise<void> }).work;
    },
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
  reader.does('Bash', { command: 'git -C /elsewhere commit -m "What git commit does"' });
  const before = performance.now();
  reader.does('Bash', { command: `git ${'--no-pager '.repeat(24)}status` });
  expect(performance.now() - before).toBeLessThan(500);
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
  expect(w.projects.get('shop')!.jobs![0]).toMatchObject({ asks: 'It wants to run: npm test', asksIn: 'lead', doer: 'login', unnamed: true });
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
  git(a.folder, 'commit', '--quiet', '--allow-empty', '-m', 'by hand'); // the app hears nothing of it
  w.later(60_000);
  await w.shows(['fix-login "Job of a" of lead [a] finished']);
  push();
  await w.shows(['fix-login "Job of a" of lead [a] pushed']);

  // Without an answer of GitHub the app knows only the number, from the command that opened it.
  git(repo, 'config', 'remote.origin.pushurl', 'https://github.com/mira-k/shop.git');
  w.hub({ ways: ['signed out'] });
  w.later(60_000);
  w.follow('lead', { type: 'tool_call', callId: 'pr', name: 'Bash', input: { command: 'gh pr create --head fix-login --title x' }, subagentOf: null });
  w.follow('lead', { type: 'tool_result', callId: 'pr', ok: true, text: 'https://github.com/mira-k/shop/pull/7\n' });
  await w.shows(['fix-login "Job of a" of lead [a] pushed #7']);
  const pull = { number: 7, repo: 'mira-k/shop', from: 'mira-k/shop', head: 'fix-login', base: 'main', title: 'Fix the login' };
  w.hub({ pulls: [{ ...pull, number: 9, from: 'someone/shop', title: 'Of a fork' }, pull] });
  w.later(30 * 60_000);
  await w.shows(['fix-login "Fix the login" of lead [a] pull_open #7']);
  expect(w.projects.get('shop')!.jobs![0]!.pull).toEqual({ repo: 'mira-k/shop', number: 7, url: 'https://github.com/mira-k/shop/pull/7', title: 'Fix the login', state: 'open' });
  w.hub({ pulls: [{ ...pull, oid: git(a.folder, 'rev-parse', 'HEAD').trim(), state: 'MERGED', mergedAt: new Date(Date.now() + 3_600_000).toISOString() }] });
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

// The repository of a project on GitHub, as the app sees it, with a job on a branch that is pushed.
const pushed = (w: ReturnType<typeof world>, id: string, branch: string, committed = Date.now()) => {
  const { repoPath } = w.projects.get('shop')!;
  git(repoPath, 'config', 'remote.origin.pushurl', 'https://github.com/mira-k/shop.git');
  const a = w.agent('lead', id);
  a.git('switch', '--quiet', '-c', branch);
  const commits = (at: number) => {
    process.env.GIT_COMMITTER_DATE = new Date(at).toISOString();
    try {
      a.git('commit', '--quiet', '--allow-empty', '-m', `at ${at}`);
    } finally {
      delete process.env.GIT_COMMITTER_DATE;
    }
  };
  const push = (remote = git(repoPath, 'config', 'remote.origin.url').trim()) => {
    git(a.folder, 'push', '--quiet', remote, branch);
    git(a.folder, 'update-ref', `refs/remotes/origin/${branch}`, branch); // as git does when it knows the remote by its name
    w.follow('lead', { type: 'tool_call', callId: `push-${id}`, name: 'Bash', input: { command: 'git push' }, subagentOf: null });
    w.follow('lead', { type: 'tool_result', callId: `push-${id}`, ok: true, text: '' });
  };
  commits(committed);
  push();
  return { ...a, commits, push, head: git(a.folder, 'rev-parse', 'HEAD').trim() };
};
const MIN = 60_000;

it('calls a job merged only when all of its work is in the pull request', async () => {
  const w = world();
  w.project('shop');
  w.chat('lead', 'shop');
  const start = Date.now();
  const at = (min: number) => new Date(start + min * MIN).toISOString();
  const login = pushed(w, 'login', 'fix-login');
  const tax = pushed(w, 'tax', 'fix-tax');
  tax.ends();
  const merged = (number: number, head: string, oid: string) => ({ number, repo: 'mira-k/shop', from: 'mira-k/shop', head, base: 'main', oid, title: `Fix ${number}`, state: 'MERGED', mergedAt: at(30) });
  w.hub({ pulls: [merged(7, 'fix-login', login.head), merged(6, 'fix-tax', tax.head)] });
  w.later(31 * MIN);
  await w.shows(['fix-login "Fix 7" of lead [login] working #7', 'fix-tax "Fix 6" of lead [tax] merged #6']);
  // The agent goes on after the merge: that is not in it.
  login.commits(start + 40 * MIN);
  login.ends();
  await w.shows(['fix-login "Job of login" of lead [login] finished', 'fix-tax "Fix 6" of lead [tax] merged #6']);
  login.push();
  w.hub({ pulls: [{ ...merged(8, 'fix-login', ''), state: undefined, oid: undefined }, ...w.hub().pulls] });
  w.later(5 * MIN);
  await w.shows(['fix-login "Fix 8" of lead [login] pull_open #8', 'fix-tax "Fix 6" of lead [tax] merged #6']);
  // A second agent begins on the merged commit and brings nothing.
  git(w.projects.get('shop')!.repoPath, 'worktree', 'remove', '--force', tax.folder);
  const again = w.agent('lead', 'again', { on: 'fix-tax' });
  again.edits();
  again.ends('failed');
  await w.shows(['fix-login "Fix 8" of lead [login] pull_open #8', 'fix-tax "Job of tax" of lead [tax again] failed']);
});

it('calls it merged only when git says that the last commit here is in the pull request, or in the main branch', async () => {
  const w = world();
  const repo = w.project('shop');
  w.chat('lead', 'shop');
  const start = Date.now();
  const [late, updated, unknown] = ['late', 'updated', 'unknown'].map((id) => pushed(w, id, `fix-${id}`)) as [ReturnType<typeof pushed>, ReturnType<typeof pushed>, ReturnType<typeof pushed>];
  await until(() => w.projects.get('shop')!.jobs?.filter((j) => j.pushed).length === 3, 'three pushed branches');
  late.commits(start + MIN); // before the merge, and it stays only here
  const over = (head: string) => git(repo, 'commit-tree', '-p', head, '-m', 'Update branch', `${head}^{tree}`).trim(); // as GitHub does it
  const merged = (number: number, id: string, oid: string) => ({ number, repo: 'mira-k/shop', from: 'mira-k/shop', head: `fix-${id}`, base: 'main', oid, title: `Fix ${number}`, state: 'MERGED', mergedAt: new Date(start + 30 * MIN).toISOString() });
  w.hub({ pulls: [merged(1, 'late', late.head), merged(2, 'updated', over(updated.head)), merged(3, 'unknown', 'f'.repeat(40))] });
  for (const id of ['late', 'updated', 'unknown']) git(repo, 'update-ref', '-d', `refs/remotes/origin/fix-${id}`); // fetch --prune: GitHub deleted them
  for (const a of [late, updated, unknown]) a.ends();
  w.later(31 * MIN);
  await w.shows(['fix-late "Job of late" of lead [late] finished', 'fix-updated "Fix 2" of lead [updated] merged #2', 'fix-unknown "Job of unknown" of lead [unknown] finished']);
  // It is not asked the same again at every look.
  process.env.GIT_TRACE = path.join(w.root, 'trace');
  ends.push(() => delete process.env.GIT_TRACE);
  for (let i = 0; i < 3; i++) (w.later(MIN), await w.rest());
  const ran = readFileSync(process.env.GIT_TRACE, 'utf8');
  expect([ran.match(/built-in: git worktree list/g)?.length, ran.match(/built-in: git for-each-ref \S*--(?:merged|contains)/g)]).toEqual([3, null]);
  // Git knows more once the main branch came. Without its worktree and its branch a job is what it was.
  git(repo, 'update-ref', 'refs/remotes/origin/main', over(unknown.head));
  for (const a of [late, updated]) git(repo, 'worktree', 'remove', '--force', a.folder);
  git(repo, 'branch', '-D', 'fix-late', 'fix-updated');
  w.later(MIN);
  await w.shows(['fix-late "Job of late" of lead [late] finished', 'fix-updated "Fix 2" of lead [updated] merged #2', 'fix-unknown "Fix 3" of lead [unknown] merged #3']);
});

it('gives a pull request that a command opened only to the job whose branch or worktree it is from', async () => {
  const w = world();
  const repo = w.project('shop');
  w.chat('lead', 'shop');
  const a = w.agent('lead', 'a');
  a.git('switch', '--quiet', '-c', 'fix-login');
  a.edits();
  git(repo, 'config', 'remote.origin.pushurl', 'https://github.com/mira-k/shop.git');
  w.hub({ ways: ['signed out'] });
  const opens = (number: number, command: string, says = `https://github.com/mira-k/shop/pull/${number}\n`) => a.does('Bash', { command }, says);
  const lead = (number: number, command: string) => {
    w.follow('lead', { type: 'tool_call', callId: `l${number}`, name: 'Bash', input: { command }, subagentOf: null });
    w.follow('lead', { type: 'tool_result', callId: `l${number}`, ok: true, text: `https://github.com/mira-k/shop/pull/${number}\n` });
  };
  lead(1, 'gh pr create --title "Behind fix-login" --body "It needs --head fix-login first"');
  lead(2, 'gh pr create --head other --title "Behind fix-login"');
  opens(3, 'cd /elsewhere && gh pr create --fill');
  opens(4, 'cd /elsewhere && gh pr create --head fix-login --fill');
  opens(5, 'gh pr create --fill && cd /elsewhere && gh pr create --fill');
  const notes = 'As in https://github.com/mira-k/shop/pull/2\nhttps://github.com/someone/else/pull/3\n';
  opens(3, 'cat NOTES.md; gh pr create --fill', `${notes}a pull request exists: https://github.com/mira-k/shop/pull/4\n`);
  await w.rest();
  await w.shows(['fix-login "Job of a" of lead [a] working']);
  opens(6, 'gh pr create --title x --body "$(cat <<\'EOF\'\nLike --head other\nEOF\n)"');
  await w.shows(['fix-login "Job of a" of lead [a] working #6']);
  opens(3, 'gh pr create --repo someone/else --fill', notes);
  await w.shows(['fix-login "Job of a" of lead [a] working #3']);
  lead(7, 'gh pr create -H fix-login --fill');
  await w.shows(['fix-login "Job of a" of lead [a] working #7']);
  opens(8, 'cat NOTES.md; gh pr create --fill', `${notes}\nCreating pull request\nhttps://github.com/mira-k/shop/pull/8\n`);
  await w.shows(['fix-login "Job of a" of lead [a] working #8']);
  // GitHub knows no such pull request of the branch.
  w.later(31 * MIN);
  await w.shows(['fix-login "Job of a" of lead [a] working']);
});

it('asks GitHub soon after news and when he comes, seldom without news, and never again about what is over', async () => {
  const w = world();
  const repo = w.project('shop');
  w.chat('lead', 'shop');
  const asked = async (min = 0, came = false) => {
    const before = w.hub().calls.length;
    if (min) w.later(min * MIN);
    if (came) w.jobs().came();
    await w.rest();
    await w.rest();
    return w.hub().calls.length - before;
  };
  const a = pushed(w, 'a', 'fix-login');
  expect(await asked()).toBe(1);
  // While a chat is at work: every five minutes. That an agent starts or ends is no news.
  w.agent('lead', 'b').ends();
  expect([await asked(1), await asked(1), await asked(3), await asked(4)]).toEqual([0, 0, 1, 0]);
  a.ends();
  Object.assign(w.chats.get('lead')!, { state: 'idle' });
  expect([await asked(10), await asked(16), await asked(1, true), await asked(0, true), await asked(2)]).toEqual([0, 1, 1, 0, 0]);
  a.commits(Date.now() + 40 * MIN);
  expect(await asked(1)).toBe(0); // it is only here
  a.push();
  expect(await asked()).toBe(1);
  // Without news for a day.
  expect([await asked(25 * 60), await asked(2, true), await asked(30), await asked(30)]).toEqual([1, 0, 0, 1]);
  // Closed: that is over, until something is pushed.
  w.hub({ pulls: [{ number: 7, repo: 'mira-k/shop', from: 'mira-k/shop', head: 'fix-login', base: 'main', state: 'CLOSED' }] });
  expect([await asked(60), await asked(60), await asked(24 * 60, true)]).toEqual([1, 0, 0]);
  a.commits(Date.now() + 60 * 60 * MIN);
  a.push();
  w.hub({ ways: ['signed out'] });
  expect([await asked(1), await asked(1, true), await asked(27), await asked(2)]).toEqual([1, 0, 0, 1]);
  // On another remote only.
  git(repo, 'update-ref', '-d', 'refs/remotes/origin/fix-login');
  const c = w.agent('lead', 'c');
  c.git('switch', '--quiet', '-c', 'elsewhere');
  c.edits();
  await asked();
  git(c.folder, 'update-ref', 'refs/remotes/mirror/elsewhere', 'elsewhere');
  await asked(1);
  const { input } = w.hub().calls.at(-1);
  expect([await asked(40), Object.values(input.variables)]).toEqual([0, expect.not.arrayContaining(['elsewhere'])]);
});

it('asks no more than so many questions in an hour', async () => {
  const w = world({ most: 2 });
  w.project('shop');
  w.chat('lead', 'shop');
  pushed(w, 'a', 'fix-login');
  for (let i = 0; i < 4; i++) {
    await w.rest();
    w.later(5 * MIN);
  }
  await w.rest();
  expect(w.hub().calls).toHaveLength(2);
  w.later(60 * MIN);
  await w.rest();
  expect(w.hub().calls).toHaveLength(3);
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
