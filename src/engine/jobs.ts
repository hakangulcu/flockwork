// The jobs of agents: what agents of a Claude chat do side by side, each in a git worktree and on a branch of its own, before anything of
// it is pushed (Project.jobs). It is only a view: no chat hears of it, no model is asked, and nothing in a repository changes.
// - An agent is one from its first change of a file in its worktree, or its first commit or push there, or as soon as that is on a branch
//   with a name of its own. One that only reads stays an agent, and so does one of which the app does not know the branch.
// - Which branch a worktree is on says git's own list of them (one of READS, so also where the user trusts nothing yet). Its CLI names only
//   the one that it began with. When the worktree is gone, the job stays with the last branch that the app saw there: that is kept on disk.
// - Git is asked when such an agent starts, changes something for the first time or ends, after a command that moves or names a branch or
//   pushes one, and every minute while there are jobs; for each project at most once in five seconds.
// - GitHub is asked only for trusted projects, and only about branches that git saw on the remote that is asked: up to 20 of one project in
//   one question. After news of a branch (it was pushed, or a pull request was opened), and when the user comes to the window: at most
//   once a minute. Else every five minutes while a chat of the project is at work, every half hour while none is, and every hour for a
//   branch without news for a day. Never again once its pull request is merged or closed, until there is news. All projects together
//   have 200 questions an hour, and two while gh is not signed in: then what was known stays.
// - What the app opened for a task, and the worktrees inside of it, are the task's and no jobs.
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { AgentJob, AgentJobState, Chat, ChatAgent, EngineEvent, Id, IsoTime, JobPull, Project, Task } from '../shared/protocol.js';
import { appError } from '../shared/clean.js';
import { isShell, ranIn } from '../shared/request.js';
import { DAY_MS } from './agents.js';
import { BRANCHES, type FoundPull, type Gh, githubRepo, pullPage, pullsOf } from './github.js';
import { gitDoes } from './record.js';
import { isMap, isText, mapOf, saved } from './saved.js';
import type { Store } from './store.js';
import { gitSteps } from './unheard-commands.js';
import { git, inside, listWorktrees, NO_REMOTE, realParent, remoteOf } from './worktrees.js';

const READ_MS = 5_000;
const ASK_MS = 60_000; // after news, and when he comes to the window
const BUSY_MS = 5 * 60_000; // a chat of the project is at work
const QUIET_MS = 30 * 60_000;
const OLD_MS = 60 * 60_000; // no news for a day
const HOUR_MS = 60 * 60_000;
const MOST_AN_HOUR = 200; // questions, of all projects
const SIGNED_OUT_MS = 30 * 60_000;
const KEPT = 'agent-jobs:'; // setting, and the id of a project: what neither git nor the CLI can say again
const KEPT_MS = 2 * DAY_MS; // longer than an agent that ended stays with its chat
const NAMES_ONE = /\bgit\b[^\n;|&]{0,300}?\s(?:(?:checkout|switch)\s(?:[^\n;|&]{0,300}?\s)?(?:-[bBcC]|--create|--force-create)|branch\s(?:[^\n;|&]{0,300}?\s)?(?:-[mMcC]|--move|--copy))(?=\s)/;
const RESETS = /\bgit\b[^\n;|&]{0,300}?\sreset(?=\s|$)/;
const MOVES = ['commit', 'merge', 'push', 'rebase', 'cherry-pick', 'revert', 'am', 'pr create', 'pr merge']; // as gitDoes has it
const OPENED = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)$/; // a whole line, as `gh pr create` ends with
const COMMIT = /^[0-9a-f]{40,64}$/;

/* ---------- from agents to jobs ---------- */

// What is known of a branch.
export interface BranchFacts {
  head: string | null; // its commit here; null: it is not here any more
  last?: string; // the last one that it had here, once it is not here any more
  whole?: string; // "<commit here> <last commit of the pull request>", of which git said that all of the work was merged with it
  pushed: boolean; // a remote has that commit
  pushedAt?: IsoTime; // missing: it was there before the app looked
  gone?: true; // neither here nor on a remote
  pull: (JobPull & Partial<Pick<FoundPull, 'openedAt' | 'mergedAt' | 'head'>>) | null;
}
interface Asked {
  chatId: Id;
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
    const pull = known?.pull && holds(known.pull, known, own) ? known.pull : null;
    const [state, since, doer, asks] = standing(members, own, asking, pull, !!known?.pushed);
    const changed = own.flatMap(({ a }) => a.worktree!.changedAt ?? []).sort()[0];
    return [
      {
        ...{ branch, name: pull?.title || first.a.name, leadId: first.chatId, agents: members.map(({ chatId, a }) => ({ chatId, id: a.id })) },
        ...{ doer, state, since },
        ...(asks ? { asks: asks.what, asksIn: asks.chatId } : {}),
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

// Is it a pull request of this work? One that was merged only when all of the work is in it: git said so of the last commit here, and no
// agent that began after it changed something.
function holds(pull: BranchFacts['pull'] & object, known: BranchFacts, own: readonly Member[]): boolean {
  if (pull.state !== 'merged') return true;
  const { mergedAt } = pull;
  if (!mergedAt || own.some(({ a }) => beganAt(a) > mergedAt && a.worktree!.changedAt)) return false;
  return !!known.whole && known.whole === wholeKey(known);
}
const wholeKey = ({ head, last, pull }: BranchFacts): string | null => {
  const here = head ?? last ?? '';
  return pull?.state === 'merged' && COMMIT.test(here) && COMMIT.test(pull.head ?? '') ? `${here} ${pull.head}` : null;
};

const beganAt = (a: ChatAgent): IsoTime => a.wokenAt ?? a.startedAt;

// How it stands, since when, who does it, and what it asks.
function standing(members: readonly Member[], own: readonly Member[], asking: ReadonlyMap<Id, Asked>, pull: BranchFacts['pull'], pushed: boolean): [AgentJobState, IsoTime, Id, Asked?] {
  const work = members.filter(({ a }) => a.state === 'working').map(({ a }) => a);
  const last = own.map(({ a }) => a).reduce((x, y) => ((y.endedAt ?? '~') >= (x.endedAt ?? '~') ? y : x)); // one that works comes after all that ended
  const asks = work.flatMap((a) => asking.get(a.id) ?? []).sort((x, y) => (x.at < y.at ? -1 : 1))[0];
  if (asks) return ['asks', asks.at, last.id, asks];
  if (work.length) return ['working', work.map(beganAt).sort()[0]!, last.id];
  const end = last.endedAt!;
  if (pull?.state === 'merged') return ['merged', pull.mergedAt ?? end, last.id];
  if (last.state === 'failed' || last.state === 'stopped') return [last.state, end, last.id];
  return [pull?.state === 'open' ? 'pull_open' : pushed ? 'pushed' : last.result ? 'finished' : 'no_report', end, last.id];
}

// What a command gives to an option. Undefined: it does not have it. Null: only the shell knows.
function valueOf(words: readonly (string | null)[], long: string, short: string): string | null | undefined {
  for (const [i, w] of words.entries()) {
    if (w === long || w === short) return words[i + 1] ?? null;
    if (w?.startsWith(`${long}=`)) return w.slice(long.length + 1);
    if (w?.startsWith(short)) return w.slice(short.length).replace(/^=/, '');
  }
  return undefined;
}

const atWork = (c: Chat): boolean => c.state === 'starting' || c.state === 'working' || !!c.agents?.some((a) => a.state === 'working');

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
  on?: string[]; // what the remotes had of it last: "origin <commit>"
  newsAt?: IsoTime; // when something of it that GitHub can know changed last
  doneAt?: IsoTime; // when GitHub said that its pull request is merged or closed
}
interface OpenedPull {
  chatId: Id;
  command: string;
  agent: string | null; // the call that started it
  pull: JobPull & { openedAt: IsoTime };
}
interface Kept {
  agents: Record<Id, Stood>;
  branches: Record<string, Known>;
}
const isStood = (x: unknown): x is Stood => isMap(x) && isText(x.branch) && isText(x.at);
const isKnown = (x: unknown): x is Known => isMap(x) && isText(x.at) && (x.head === null || isText(x.head)) && (x.last === undefined || isText(x.last)) && (x.on === undefined || (Array.isArray(x.on) && x.on.every(isText))) && (x.pull === null || (isMap(x.pull) && isText(x.pull.repo) && isText(x.pull.url)));

export class AgentJobs {
  private readonly seen = new Map<Id, { projectId: Id; agents: Chat['agents']; news: Map<Id, string> }>(); // chats with such an agent -> what the app knew last of each of their agents
  private readonly kept = new Map<Id, Kept>(); // by project
  private readonly before = new Map<Id, ReadonlySet<string>>(); // agents -> the branches that were there when git was asked first
  private readonly calls = new Map<string, { chatId: Id; command: string; agent: string | null; opens: boolean; merges: boolean }>(); // still running
  private readonly opened = new Map<Id, OpenedPull[]>(); // by project: pull requests whose branch is not known yet
  private readonly requests = new Map<string, { agentId: Id } & Asked>(); // open ones
  private readonly remotes = new Map<Id, ReadonlySet<string>>(); // by project: the branches on its remotes, as git said last
  private readonly mains = new Map<Id, string[]>(); // by project: the commits that its main branch is at, here and on its remotes
  private readonly notWhole = new Map<string, string>(); // by project and branch: the commits of which git did not say that all is merged
  private readonly timers = new Map<Id, NodeJS.Timeout>();
  private readonly readAt = new Map<Id, number>();
  private readonly askedAt = new Map<string, number>(); // by project, and by project and branch
  private readonly merging = new Set<Id>(); // projects in which a command merged a pull request since GitHub was asked
  private questions: number[] = []; // to GitHub, in the last hour
  private signedOutAt = -Infinity;
  private cameAt = -Infinity; // the user, to the window
  private work: Promise<void> = Promise.resolve(); // one project after the other
  private closed = false;

  constructor(
    private readonly deps: JobsDeps,
    private readonly readMs = READ_MS,
    private readonly mostAnHour = MOST_AN_HOUR,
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
    const newest = (id: Id) => Object.values(this.keptOf(id).branches).reduce((at, b) => (b.newsAt && b.newsAt > at ? b.newsAt : at), '');
    const ids = [...this.projectIds()].filter((id) => this.deps.project(id)?.jobs?.length);
    for (const id of ids.sort((a, b) => newest(b).localeCompare(newest(a)))) this.due(id);
  }

  // The user came to the window.
  came(): void {
    this.cameAt = this.deps.now();
    this.turn();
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
      if (does.some((d) => MOVES.includes(d)) || RESETS.test(command) || NAMES_ONE.test(command)) this.calls.set(item.callId, { chatId, command, agent: item.subagentOf, opens: does.includes('pr create'), merges: does.includes('pr merge') });
    } else if (item.type === 'tool_result') {
      const call = this.calls.get(item.callId);
      if (!call) return;
      this.calls.delete(item.callId);
      const line = call.opens && item.ok ? item.text.split('\n').findLast((l) => OPENED.test(l.trim())) : undefined; // in front of it anything can stand
      const [url, repo, number] = OPENED.exec(line?.trim() ?? '') ?? [];
      if (url) this.opened.set(chat.projectId, [...(this.opened.get(chat.projectId) ?? []), { chatId, command: call.command, agent: call.agent, pull: { repo: repo!, number: Number(number), url: pullPage({ repo: repo!, number: Number(number) }), title: null, state: null, openedAt: at || new Date(this.deps.now()).toISOString() } }]);
      if (call.merges && item.ok) this.merging.add(chat.projectId);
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
    const refs = await git(project.repoPath, ['for-each-ref', '--format=%(refname) %(objectname) %(committerdate:unix)', 'refs/heads', 'refs/remotes']);
    if (!trees.size || !refs.ok || this.closed) return; // git did not say: what was known stays
    const [here, there] = [new Map<string, { commit: string; at: number }>(), new Map<string, { remote: string; commit: string; at: number }[]>()];
    for (const line of refs.out.split('\n')) {
      const [, local, remote, branch, commit = '', secs] = /^refs\/(?:heads\/(\S+)|remotes\/([^/\s]+)\/(\S+)) (\S+) (\d+)$/.exec(line) ?? [];
      const at = Number(secs) * 1000;
      if (local) here.set(local, { commit, at });
      else if (branch) there.set(branch, [...(there.get(branch) ?? []), { remote: remote!, commit, at }]);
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
      const [now, on, was] = [here.get(branch), there.get(branch), kept.branches[branch]];
      const head = now?.commit ?? null;
      const pushed = on ? !head || on.some((r) => r.commit === head) : !head && !!was?.pushed;
      const came = pushed && !was?.pushedAt && (was ? !was.pushed : before && !before.has(branch)); // since the app looked last
      const pushedAt = came ? at : was?.pushedAt;
      const has = on?.map((r) => `${r.remote} ${r.commit}`).sort() ?? was?.on;
      const newsAt = has && `${has}` !== `${was?.on}` ? (was || came ? at : new Date(Math.min(this.deps.now(), Math.max(...on!.map((r) => r.at)))).toISOString()) : was?.newsAt;
      const is: Known = {
        ...{ head, pushed, pull: was?.pull ?? null, at },
        ...(!head && (was?.head ?? was?.last) ? { last: was!.head ?? was!.last! } : {}),
        ...(was?.whole ? { whole: was.whole } : {}),
        ...(pushedAt ? { pushedAt } : {}),
        ...(now || on ? {} : { gone: true }),
        ...(has ? { on: has } : {}),
        ...(newsAt ? { newsAt } : {}),
        ...(was?.doneAt ? { doneAt: was.doneAt } : {}),
      };
      if (!was || !isDeepStrictEqual({ ...was, at }, is)) kept.branches[branch] = is;
    }
    this.remotes.set(project.id, new Set(there.keys()));
    this.mains.set(project.id, [here.get(project.baseBranch), ...(there.get(project.baseBranch) ?? [])].flatMap((x) => x?.commit ?? []));
    await this.placeOpened(project, kept, at);
    await this.seeWhole(project, kept);
    this.keep(project.id, mine);
    this.tell(project.id);
    await this.ask(project);
  }

  // Whose the pull requests are that a command opened: of the job on the branch that it names as --head, or in whose worktree it ran. Any
  // other word of it says nothing: a pull request speaks of other branches too.
  private async placeOpened(project: Project, kept: Kept, at: IsoTime): Promise<void> {
    const opened = this.opened.get(project.id);
    this.opened.delete(project.id);
    if (!opened) return;
    // Its own on GitHub and, as a remote too, the one that it is a fork of.
    const repos = new Set((await git(project.repoPath, ['remote', '-v'])).out.split('\n').flatMap((l) => {
      const r = githubRepo(l.split(/\s+/)[1] ?? '');
      return r ? [`${r.owner}/${r.name}`.toLowerCase()] : [];
    }));
    const all = new Map([...this.chatsOf(project.id)].flatMap((c) => (c.agents ?? []).map((a): [string, ChatAgent] => [`${c.id} ${a.callId}`, a])));
    const ids = new Map([...all.values()].map((a) => [a.id, a]));
    const trees = [...all.values()].flatMap((a) => (a.worktree ? [{ id: a.id, path: realParent(a.worktree.path) }] : []));
    const jobs = new Set(this.jobsIn(project).map((j) => j.branch));
    for (const { chatId, command, agent, pull } of opened) {
      let by = agent ? all.get(`${chatId} ${agent}`) : undefined;
      for (let n = 0; by && !by.worktree && n < 20; n++) by = ids.get(by.parentId ?? '');
      const [made, second] = (gitSteps(command, by?.worktree?.path ?? null) ?? []).filter(({ tool, words }) => tool === 'gh' && words[0] === 'pr' && words[1] === 'create');
      if (!made || second) continue;
      const folder = made.at && realParent(made.at);
      const tree = folder ? trees.find((t) => inside(folder, t.path)) : undefined;
      if (folder && !tree && !inside(folder, realParent(project.repoPath))) continue; // in another repository
      const named = valueOf(made.words, '--repo', '-R');
      const its = pull.repo.toLowerCase();
      if (named === undefined ? !repos.has(its) : named?.split('/').slice(-2).join('/').toLowerCase() !== its) continue; // it printed one of something else
      const said = valueOf(made.words, '--head', '-H');
      const head = said && said.replace(/^[^:/]+:/, ''); // owner:branch
      const branch = head === undefined ? tree && kept.agents[tree.id]?.branch : head;
      const known = branch && jobs.has(branch) && kept.branches[branch];
      if (known && known.pull?.number !== pull.number) kept.branches[branch] = { ...known, pull, at, newsAt: at };
    }
  }

  // Of the merged ones, whether the last commit here is in the pull request or in the main branch. Git compares commits by their ids and
  // changes nothing; one that it does not have it does not fetch. When it cannot tell, the work is not merged,
  // and it is asked again only when one of these commits is another.
  private async seeWhole(project: Project, kept: Kept): Promise<void> {
    const mains = this.mains.get(project.id) ?? [];
    for (const [branch, known] of Object.entries(kept.branches)) {
      const key = wholeKey(known);
      const [of, asked] = [`${project.id} ${branch}`, `${key} ${mains}`];
      if (!key || known.whole === key || this.notWhole.get(of) === asked || this.closed) continue;
      const [here, there] = key.split(' ') as [string, string];
      const commits = async (which: string, ...refs: string[]) => (await git(project.repoPath, ['for-each-ref', which, '--format=%(objectname)', ...refs], { env: NO_REMOTE })).out.split('\n');
      const whole = here === there || (!!known.head && (await commits(`--merged=${there}`, 'refs/heads')).includes(here)) || (mains.length > 0 && (await commits(`--contains=${here}`, 'refs/heads', 'refs/remotes')).some((c) => mains.includes(c)));
      if (whole) kept.branches[branch] = { ...known, whole: key };
      else this.notWhole.set(of, asked);
    }
  }

  private async ask(project: Project): Promise<void> {
    const { gh, trusted } = this.deps;
    const now = this.deps.now();
    const last = (of: string) => this.askedAt.get(of) ?? -Infinity;
    if (!gh?.found || !trusted(project) || now - last(project.id) < ASK_MS || now - this.signedOutAt < SIGNED_OUT_MS) return;
    const kept = this.keptOf(project.id);
    const merging = this.merging.has(project.id);
    const usual = [...this.chatsOf(project.id)].some(atWork) ? BUSY_MS : QUIET_MS;
    const open = this.jobsIn(project).flatMap(({ branch }) => {
      const { on, pull, newsAt = '', doneAt } = kept.branches[branch] ?? {};
      if ((!on && !pull) || (doneAt && newsAt <= doneAt)) return [];
      const [asked, news] = [last(`${project.id} ${branch}`), Date.parse(newsAt) || 0];
      const old = now - news > DAY_MS;
      const fresh = news > asked || (merging && pull?.state === 'open') || (!old && this.cameAt > asked);
      return [{ branch, news, old, due: now - asked >= (fresh ? ASK_MS : old ? OLD_MS : usual) }];
    });
    if (!open.some((b) => b.due)) return;
    this.askedAt.set(project.id, now);
    const remote = await remoteOf(project.repoPath, project.baseBranch);
    const repo = remote && githubRepo((await git(project.repoPath, ['remote', 'get-url', '--push', remote])).out.split('\n')[0]!);
    const there = (branch: string) => kept.branches[branch]?.on?.some((r) => r.startsWith(`${remote} `)) ?? true; // else only a command said that there is one
    // Those that are not due yet come along: that costs no more.
    const all = open.filter((b) => b.due || !b.old).sort((a, b) => b.news - a.news).map((b) => b.branch);
    const wanted = repo ? all.filter(there) : [];
    for (const branch of all) if (!wanted.includes(branch)) this.askedAt.set(`${project.id} ${branch}`, now);
    for (let from = 0; from < wanted.length && !this.closed; from += BRANCHES) {
      this.questions = this.questions.filter((at) => now - at < HOUR_MS);
      if (this.questions.length >= this.mostAnHour) break;
      this.questions.push(now);
      const some = wanted.slice(from, from + BRANCHES);
      for (const branch of some) this.askedAt.set(`${project.id} ${branch}`, now);
      const found = await pullsOf(gh, repo as Exclude<typeof repo, '' | null>, some);
      if (found === 'signed out') this.signedOutAt = now;
      if (typeof found === 'string' || this.closed) break;
      this.merging.delete(project.id);
      const at = new Date(now).toISOString();
      for (const [branch, { pull, closed }] of found.of) {
        const known = kept.branches[branch];
        // One that GitHub does not name under this branch stays only when it is in another repository, as in the one that this one is a fork of.
        if (!known || (!pull && known.pull && known.pull.repo.toLowerCase() !== found.repo.toLowerCase())) continue;
        const { doneAt: _was, ...rest } = known;
        kept.branches[branch] = { ...rest, pull, at, ...(closed || pull?.state === 'merged' ? { doneAt: at } : {}) };
      }
    }
    await this.seeWhole(project, kept);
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
