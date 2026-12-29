// The jobs of agents: what agents of a Claude chat do side by side, each in a git worktree and on a branch of its own, before anything of
// it is pushed (Project.jobs). It is only a view: no chat hears of it, no model is asked, and nothing in a repository changes.
// - An agent is one from its first change of a file in its worktree, or its first commit or push there, or as soon as that is on a branch
//   with a name of its own. One that only reads stays an agent, and so does one of which the app does not know the branch.
// - Which branch a worktree is on says git's own list of them (one of READS, so also where the user trusts nothing yet). Its CLI names only
//   the one that it began with. When the worktree is gone, the job stays with the last branch that the app saw there: that is kept on disk.
// - Git is asked when such an agent starts, changes something for the first time or ends, and after a command that pushes a branch or gives it
//   another name; for each project at most once in five seconds. GitHub is asked only for trusted projects: all branches of one in one
//   question, at most once a minute after such news, and else every five minutes while one of them is pushed and not merged.
// - What the app opened for a task, and the worktrees inside of it, are the task's and no jobs.
import path from 'node:path';
import type { AgentJob, AgentJobState, Chat, ChatAgent, EngineEvent, Id, IsoTime, JobPull, Project, Task } from '../shared/protocol.js';
import { appError } from '../shared/clean.js';
import { isShell, ranIn } from '../shared/request.js';
import { DAY_MS } from './agents.js';
import { type FoundPull, type Gh, githubRepo, pullPage, pullsOf } from './github.js';
import { gitDoes } from './record.js';
import { isMap, isText, mapOf, saved } from './saved.js';
import type { Store } from './store.js';
import { namesBranch } from './unheard-commands.js';
import { git, inside, listWorktrees, realParent, remoteOf } from './worktrees.js';

const READ_MS = 5_000;
const ASK_MS = 60_000;
const USUAL_MS = 5 * 60_000;
const KEPT = 'agent-jobs:'; // setting, and the id of a project: what neither git nor the CLI can say again
const KEPT_MS = 2 * DAY_MS; // longer than an agent that ended stays with its chat
const NAMES_ONE = /\bgit\b[^\n;|&]{0,300}?\s(?:(?:checkout|switch)\s(?:[^\n;|&]{0,300}?\s)?(?:-[bBcC]|--create|--force-create)|branch\s(?:[^\n;|&]{0,300}?\s)?(?:-[mMcC]|--move|--copy))(?=\s)/;
const OPENED = /https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/;

/* ---------- from agents to jobs ---------- */

// What is known of a branch.
export interface BranchFacts {
  head: string | null; // its commit here; null: it is not here any more
  pushed: boolean;
  pushedAt?: IsoTime; // missing: it was there before the app looked
  gone?: true; // neither here nor on a remote
  pull: (JobPull & Partial<Pick<FoundPull, 'openedAt' | 'mergedAt' | 'head'>>) | null;
}
interface Asked {
  what: string; // it wants, in one line
  at: IsoTime;
}
type Lead = Pick<Chat, 'id' | 'agents'>;
interface Member {
  chatId: Id;
  a: ChatAgent;
  own: boolean; // the branch is in its own worktree
}

// chats: of one project. branchOf: of the worktree of an agent; null: it is no job, or the app is in doubt. asking: agents that wait for a yes.
export function jobsOf(chats: readonly Lead[], branchOf: (a: ChatAgent, chatId: Id) => string | null, facts: ReadonlyMap<string, BranchFacts>, asking: ReadonlyMap<Id, Asked> = new Map()): AgentJob[] {
  const all = new Map(chats.flatMap((c) => (c.agents ?? []).map((a): [Id, Member] => [a.id, { chatId: c.id, a, own: false }])));
  const at = new Map([...all.values()].flatMap(({ a }) => (a.worktree ? [[a.worktree.path, a.id]] : [])));
  const homes = new Map<Id, string | null>();
  const home = (id: Id): string | null => {
    const m = all.get(id);
    if (!m || homes.has(id)) return homes.get(id) ?? null;
    homes.set(id, null); // should they lead in a ring
    const { a } = m;
    let branch = a.parentId ? home(a.parentId) : null;
    // Of one whose starter is not known it cannot be said whose job it belongs to.
    if (!branch && a.worktree && (a.worktree.depth <= 1 || all.has(a.parentId ?? ''))) m.own = !!(branch = branchOf(a, m.chatId));
    else if (!branch && a.within) branch = home(at.get(a.within) ?? '');
    homes.set(id, branch);
    return branch;
  };
  const jobs = new Map<string, Member[]>();
  for (const [id, m] of [...all].sort(([, x], [, y]) => x.a.startedAt.localeCompare(y.a.startedAt))) {
    const branch = home(id);
    if (branch) jobs.set(branch, [...(jobs.get(branch) ?? []), m]);
  }
  return [...jobs].flatMap(([branch, members]) => {
    const own = members.filter((m) => m.own);
    const [first] = own;
    if (!first) return [];
    const known = facts.get(branch);
    const pull = known?.pull && holds(known.pull, known.head, own) ? known.pull : null;
    const [state, since, doer, asks] = standing(members, own, asking, pull, !!known?.pushed);
    const changed = own.flatMap(({ a }) => a.worktree!.changedAt ?? []).sort()[0];
    return [
      {
        ...{ branch, name: pull?.title || first.a.name, leadId: first.chatId, agents: members.map(({ chatId, a }) => ({ chatId, id: a.id })) },
        ...{ doer, state, since },
        ...(asks ? { asks } : {}),
        went: {
          started: first.a.startedAt,
          ...(changed ? { changed } : {}),
          ...(known?.pushedAt ? { pushed: known.pushedAt } : {}),
          ...(pull?.openedAt ? { opened: pull.openedAt } : {}),
          ...(pull?.mergedAt ? { merged: pull.mergedAt } : {}),
        },
        ...(own.some(({ a }) => branch === `worktree-${path.basename(a.worktree!.path)}`) ? { unnamed: true as const } : {}),
        ...(known?.pushed ? { pushed: true as const } : {}),
        ...(known?.gone ? { gone: true as const } : {}),
        pull: pull && { repo: pull.repo, number: pull.number, url: pull.url, title: pull.title, state: pull.state },
      },
    ];
  });
}

// One that was merged is of this work only when no agent began on the branch after that, or the branch has not gone on since.
const holds = (pull: BranchFacts['pull'] & object, head: string | null, own: readonly Member[]): boolean =>
  pull.state !== 'merged' || (!!head && head === pull.head) || own.every(({ a }) => beganAt(a) < (pull.mergedAt ?? ''));

const beganAt = (a: ChatAgent): IsoTime => a.wokenAt ?? a.startedAt;

// How it stands, since when, who does it, and what it asks.
function standing(members: readonly Member[], own: readonly Member[], asking: ReadonlyMap<Id, Asked>, pull: BranchFacts['pull'], pushed: boolean): [AgentJobState, IsoTime, Id, string?] {
  const work = members.filter(({ a }) => a.state === 'working').map(({ a }) => a);
  const last = own.map(({ a }) => a).reduce((x, y) => ((y.endedAt ?? '~') >= (x.endedAt ?? '~') ? y : x)); // one that works comes after all that ended
  const asks = work.flatMap((a) => asking.get(a.id) ?? []).sort((x, y) => (x.at < y.at ? -1 : 1))[0];
  if (asks) return ['asks', asks.at, last.id, asks.what];
  if (work.length) return ['working', work.map(beganAt).sort()[0]!, last.id];
  const end = last.endedAt!;
  if (pull?.state === 'merged') return ['merged', pull.mergedAt ?? end, last.id];
  if (last.state === 'failed' || last.state === 'stopped') return [last.state, end, last.id];
  return [pull?.state === 'open' ? 'pull_open' : pushed ? 'pushed' : last.result ? 'finished' : 'no_report', end, last.id];
}

/* ---------- what happens ---------- */

export interface JobsDeps {
  store: Pick<Store, 'setting' | 'putSetting' | 'dropSetting'>;
  now(): number;
  project(id: Id): Project | undefined;
  chat(id: Id): Chat | undefined; // on the map
  chats(): Iterable<Chat>;
  tasks(): Iterable<Task>;
  worktrees: string; // where those of the app's tasks lie
  gh: Gh | null;
  trusted(project: Project): boolean;
  emit(event: EngineEvent): void;
  log(line: string): void;
}

interface Stood {
  branch: string; // that the worktree of an agent was on last
  own?: true; // it was not there before the agent
  at: IsoTime;
}
interface Known extends BranchFacts {
  at: IsoTime;
}
interface Kept {
  agents: Record<Id, Stood>;
  branches: Record<string, Known>;
}
const isStood = (x: unknown): x is Stood => isMap(x) && isText(x.branch) && isText(x.at);
const isKnown = (x: unknown): x is Known => isMap(x) && isText(x.at) && (x.head === null || isText(x.head)) && (x.pull === null || (isMap(x.pull) && isText(x.pull.repo) && isText(x.pull.url)));

export class AgentJobs {
  private readonly seen = new Map<Id, { projectId: Id; agents: Chat['agents']; news: Map<Id, string> }>(); // chats with such an agent -> what the app knew last of each of their agents
  private readonly kept = new Map<Id, Kept>(); // by project
  private readonly before = new Map<Id, ReadonlySet<string>>(); // agents -> the branches that were there when git was asked first
  private readonly calls = new Map<string, { command: string; agent: string | null; opens: boolean }>(); // still running
  private readonly opened = new Map<Id, { command: string; agent: string | null; pull: JobPull & { openedAt: IsoTime } }[]>(); // by project: pull requests whose branch is not known yet
  private readonly requests = new Map<string, { chatId: Id; agentId: Id } & Asked>(); // open ones
  private readonly remotes = new Map<Id, ReadonlySet<string>>(); // by project: the branches on its remotes, as git said last
  private readonly timers = new Map<Id, NodeJS.Timeout>();
  private readonly readAt = new Map<Id, number>();
  private readonly askedAt = new Map<Id, number>();
  private readonly unasked = new Set<Id>(); // projects with news since GitHub was asked
  private work: Promise<void> = Promise.resolve(); // one project after the other
  private closed = false;

  constructor(
    private readonly deps: JobsDeps,
    private readonly readMs = READ_MS,
  ) {}

  // Once the chats are there, and when a project came back with its own.
  start(): void {
    for (const c of this.deps.chats()) this.look(c);
    for (const id of this.projectIds()) this.tell(id);
  }

  private projectIds(): Set<Id> {
    return new Set([...this.seen.values()].map((s) => s.projectId));
  }

  async shutdown(): Promise<void> {
    this.closed = true;
    for (const t of this.timers.values()) clearTimeout(t);
    await this.work;
  }

  // Every event of the engine comes by here: no disk and no git, and of an agent's steps nothing.
  saw(event: EngineEvent): void {
    if (this.closed) return;
    if (event.type === 'agents') {
      const chat = this.deps.chat(event.chatId);
      if (chat) this.look(chat, event.agents);
    } else if (event.type === 'chat') this.look(event.chat);
    else if (event.type === 'transcript') this.line(event.event);
    else if (event.type === 'snapshot') this.start();
    else if (event.type === 'project' && !event.project.jobs) this.tell(event.project.id); // another object took its place
  }

  // An agent of a chat in the app wants a yes of the user.
  asks(chatId: Id, requestId: string, agentId: Id, what: string): void {
    if (!this.seen.has(chatId)) return;
    this.requests.set(requestId, { chatId, agentId, what, at: new Date(this.deps.now()).toISOString() });
    this.tell(this.seen.get(chatId)!.projectId);
  }

  // The clock of the engine, every minute.
  turn(): void {
    for (const id of this.projectIds()) {
      const waits = this.deps.now() - (this.askedAt.get(id) ?? -Infinity);
      if (waits >= (this.unasked.has(id) ? ASK_MS : USUAL_MS)) this.next(id, (p) => this.ask(p));
    }
  }

  // some: only these changed.
  private look(chat: Pick<Chat, 'id' | 'projectId' | 'agents' | 'removedAt' | 'leftAt' | 'state'>, some?: readonly ChatAgent[]): void {
    const { id, projectId, agents = [] } = chat;
    let known = this.seen.get(id);
    if (known && (chat.removedAt || chat.leftAt || known.projectId !== projectId)) {
      this.seen.delete(id);
      this.tell(known.projectId);
      known = undefined;
    }
    if (chat.removedAt || chat.leftAt) return;
    if (chat.state !== 'needs_permission' && [...this.requests].filter(([key, r]) => r.chatId === id && this.requests.delete(key)).length) this.tell(projectId);
    if (!some && known?.agents === chat.agents) return;
    if (!known) {
      if (!(some ?? agents).some((a) => a.worktree)) return;
      this.seen.set(id, (known = { projectId, agents: undefined, news: new Map() }));
      some = undefined;
    }
    let [changed, moved] = [false, false];
    for (const a of some ?? agents) {
      const is = `${a.state === 'working'} ${!!a.worktree?.changedAt} ${a.wokenAt}`;
      const all = JSON.stringify([is, a.state, a.within, !!a.result, a.name, a.parentId]);
      const was = known.news.get(a.id);
      if (was === all) continue;
      known.news.set(a.id, all);
      changed = true;
      moved ||= !!a.worktree && !was?.startsWith(`["${is}"`);
    }
    if (!some) {
      const there = new Set(agents.map((a) => a.id));
      for (const a of known.news.keys()) if (!there.has(a)) changed = known.news.delete(a);
    }
    known.agents = chat.agents;
    if (moved) this.due(projectId);
    if (changed) this.tell(projectId);
  }

  // The commands of such a chat and its agents that say something of a branch. The steps of agents outside the app come by here too.
  private line({ chatId, item, at }: Extract<EngineEvent, { type: 'transcript' }>['event']): void {
    const chat = this.seen.get(chatId);
    if (!chat) return;
    if (item.type === 'permission_closed' && this.requests.delete(item.requestId)) this.tell(chat.projectId);
    else if (item.type === 'tool_call' && isShell(item.name)) {
      const command = ranIn(item.name, item.input);
      if (!/\b(?:git|gh)\b/.test(command)) return;
      const does = gitDoes(command);
      const opens = does.includes('pr create');
      if (opens || does.includes('push') || does.includes('pr merge') || NAMES_ONE.test(command)) this.calls.set(item.callId, { command, agent: item.subagentOf, opens });
    } else if (item.type === 'tool_result') {
      const call = this.calls.get(item.callId);
      if (!call) return;
      this.calls.delete(item.callId);
      const [url, repo, number] = (call.opens && item.ok && OPENED.exec(item.text)) || [];
      if (url) this.opened.set(chat.projectId, [...(this.opened.get(chat.projectId) ?? []), { ...call, pull: { repo: repo!, number: Number(number), url: pullPage({ repo: repo!, number: Number(number) }), title: null, state: null, openedAt: at || new Date(this.deps.now()).toISOString() } }]);
      this.due(chat.projectId);
    }
  }

  /* ---------- git and GitHub ---------- */

  private due(projectId: Id): void {
    if (this.closed || this.timers.has(projectId)) return;
    const wait = (this.readAt.get(projectId) ?? -Infinity) + this.readMs - Date.now();
    const timer = setTimeout(() => {
      this.timers.delete(projectId);
      this.readAt.set(projectId, Date.now());
      this.next(projectId, (p) => this.read(p));
    }, Math.max(0, wait));
    this.timers.set(projectId, timer.unref());
  }

  private next(projectId: Id, run: (project: Project) => Promise<void>): void {
    this.work = this.work.then(async () => {
      const project = this.deps.project(projectId);
      if (project && !this.closed) await run(project).catch((err: unknown) => this.deps.log(`looking for the jobs of agents failed: ${appError(err)}`));
    });
  }

  private async read(project: Project): Promise<void> {
    const mine = [...this.chatsOf(project.id)].flatMap((c) => (c.agents ?? []).filter((a) => a.worktree && !this.isOfTask(project, c, a)));
    if (!mine.length) return;
    const trees = new Map((await listWorktrees(project.repoPath)).map((w) => [w.path, w.branch]));
    const refs = await git(project.repoPath, ['for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads', 'refs/remotes']);
    if (!trees.size || !refs.ok || this.closed) return; // git did not say: what was known stays
    const [here, there] = [new Map<string, string>(), new Map<string, string[]>()];
    for (const line of refs.out.split('\n')) {
      const [, local, remote, commit] = /^refs\/(?:heads\/(\S+)|remotes\/[^/\s]+\/(\S+)) (\S+)$/.exec(line) ?? [];
      if (local) here.set(local, commit!);
      else if (remote) there.set(remote, [...(there.get(remote) ?? []), commit!]);
    }
    const [kept, at, names] = [this.keptOf(project.id), new Date(this.deps.now()).toISOString(), new Set(here.keys())];
    for (const { id, state, worktree } of mine) {
      const { path, branch: first } = worktree!;
      const was = kept.agents[id];
      const now = trees.get(realParent(path)); // null: on none, as in the middle of a rebase
      const branch = now ?? was?.branch ?? (first && here.has(first) ? first : null);
      const then = this.before.get(id);
      if (state !== 'working') this.before.delete(id);
      else if (!then) this.before.set(id, names);
      if (!branch || was?.branch === branch) continue;
      kept.agents[id] = { branch, at, ...(branch !== first && then && !then.has(branch) ? { own: true } : {}) };
    }
    const before = this.remotes.get(project.id);
    for (const branch of new Set(mine.flatMap(({ id }) => kept.agents[id]?.branch ?? []))) {
      const [head, on, was] = [here.get(branch) ?? null, there.get(branch), kept.branches[branch]];
      const pushed = on ? !head || on.includes(head) : !head && !!was?.pushed;
      const came = pushed && !was?.pushedAt && (was ? !was.pushed : before && !before.has(branch)); // since the app looked last
      const pushedAt = came ? at : was?.pushedAt;
      const is: Known = { head, pushed, ...(pushedAt ? { pushedAt } : {}), ...(head || on ? {} : { gone: true }), pull: was?.pull ?? null, at };
      if (JSON.stringify({ ...was, at }) !== JSON.stringify(is)) kept.branches[branch] = is;
    }
    this.remotes.set(project.id, new Set(there.keys()));
    this.placeOpened(project, kept, at);
    this.keep(project.id, mine);
    this.tell(project.id);
    this.unasked.add(project.id);
    if (this.deps.now() - (this.askedAt.get(project.id) ?? -Infinity) >= ASK_MS) await this.ask(project);
  }

  // Whose the pull requests are that a command opened: of the job whose agent ran it, else of the only branch that it names.
  private placeOpened(project: Project, kept: Kept, at: IsoTime): void {
    for (const { command, agent, pull } of this.opened.get(project.id) ?? []) {
      const jobs = this.jobsIn(project);
      const callIds = new Map([...this.chatsOf(project.id)].flatMap((c) => (c.agents ?? []).map((a) => [a.id, a.callId])));
      const by = agent ? jobs.filter((j) => j.agents.some((a) => callIds.get(a.id) === agent)) : [];
      const [job, second] = by.length ? by : jobs.filter((j) => namesBranch(command, j.branch));
      const known = job && !second && kept.branches[job.branch];
      if (known && known.pull?.number !== pull.number) kept.branches[job.branch] = { ...known, pull, at };
    }
    this.opened.delete(project.id);
  }

  private async ask(project: Project): Promise<void> {
    const { gh, trusted, now } = this.deps;
    if (!gh || !trusted(project)) return;
    const kept = this.keptOf(project.id);
    // One that is merged needs no more, and of one that is only here GitHub knows nothing.
    const branches = this.jobsIn(project).flatMap(({ branch, pull }) => (pull?.state !== 'merged' && (kept.branches[branch]?.pushed || pull) ? [branch] : []));
    this.unasked.delete(project.id);
    if (!branches.length) return;
    this.askedAt.set(project.id, now());
    const remote = await remoteOf(project.repoPath, project.baseBranch);
    const repo = remote && githubRepo((await git(project.repoPath, ['remote', 'get-url', '--push', remote])).out.split('\n')[0]!);
    const found = repo && (await pullsOf(gh, repo, branches));
    if (!found || this.closed) return;
    for (const [branch, pull] of found) {
      const known = kept.branches[branch];
      // One that GitHub does not name under this branch can be in the repository that this one is a fork of.
      if (known && (pull || known.pull?.state)) kept.branches[branch] = { ...known, pull, at: new Date(now()).toISOString() };
    }
    this.keep(project.id);
    this.tell(project.id);
  }

  /* ---------- what is known ---------- */

  private keptOf(projectId: Id): Kept {
    let kept = this.kept.get(projectId);
    if (!kept) {
      const all = mapOf(saved(this.deps.store, KEPT + projectId), isMap);
      this.kept.set(projectId, (kept = { agents: mapOf(all.agents, isStood), branches: mapOf(all.branches, isKnown) }));
    }
    return kept;
  }

  // Without what is old and of no agent that is still there.
  private keep(projectId: Id, mine: readonly ChatAgent[] = []): void {
    const { store, now } = this.deps;
    const kept = this.keptOf(projectId);
    const day = new Date(now() - KEPT_MS).toISOString();
    const there = new Set(mine.map((a) => a.id));
    if (mine.length) for (const [id, x] of Object.entries(kept.agents)) if (x.at < day && !there.has(id)) delete kept.agents[id];
    const used = new Set(Object.values(kept.agents).map((x) => x.branch));
    for (const branch of Object.keys(kept.branches)) if (!used.has(branch)) delete kept.branches[branch];
    const text = JSON.stringify(kept);
    if (!Object.keys(kept.agents).length) store.dropSetting(KEPT + projectId);
    else if (store.setting(KEPT + projectId) !== text) store.putSetting(KEPT + projectId, text);
  }

  private *chatsOf(projectId: Id): Iterable<Chat> {
    for (const c of this.deps.chats()) if (c.projectId === projectId && c.agents) yield c;
  }

  private isOfTask(project: Project, chat: Chat, { worktree }: ChatAgent): boolean {
    const { path } = worktree!;
    return !!chat.taskId || inside(path, this.deps.worktrees) || [...this.deps.tasks()].some((t) => t.projectId === project.id && [t.worktreePath, t.codeWorktreePath].some((w) => w && inside(path, w)));
  }

  private jobsIn(project: Project): AgentJob[] {
    const chats = [...this.chatsOf(project.id)];
    if (!chats.some((c) => this.seen.has(c.id))) return [];
    const { agents, branches } = this.keptOf(project.id);
    const taken = new Set([project.baseBranch, ...[...this.deps.tasks()].flatMap((t) => (t.projectId === project.id ? [t.branch, t.codeBranch] : []))]);
    const byId = new Map(chats.map((c) => [c.id, c]));
    const branchOf = (a: ChatAgent, chatId: Id): string | null => {
      const stood = agents[a.id];
      if (!stood || taken.has(stood.branch) || !(stood.own || a.worktree!.changedAt) || this.isOfTask(project, byId.get(chatId)!, a)) return null;
      return stood.branch;
    };
    const asking = new Map([...this.requests.values()].reverse().map((r) => [r.agentId, r]));
    return jobsOf(chats, branchOf, new Map(Object.entries(branches)), asking);
  }

  private tell(projectId: Id): void {
    const project = this.deps.project(projectId);
    if (!project || this.closed) return;
    const jobs = this.jobsIn(project);
    if (JSON.stringify(jobs) === JSON.stringify(project.jobs ?? [])) return;
    if (jobs.length) project.jobs = jobs;
    else delete project.jobs;
    this.deps.emit({ type: 'project', project: { ...project } });
  }
}
