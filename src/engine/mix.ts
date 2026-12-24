// The mix of a project: one folder more, in which the ready tasks that the user switched on lie together with the base branch.
// - What lies in it is a commit that no branch has, joined from the base and the last commits of these tasks in git's store. The same
//   commits in the same order give the same one. No branch, no folder of a task and no checkout of the user is touched for it.
// - Its files change only when the user presses. When a task or the base goes on, only the state says so.
// - Nobody writes there. The product that runs there may: what git does not track stays, and a file of the repository that was
//   changed is never written over; the user puts it back.
// - Merge what is on goes through Merge and Push of each task (engine.ts), with all that holds one back there.

import { createHash } from 'node:crypto';
import { existsSync, lstatSync } from 'node:fs';
import path from 'node:path';
import { appError } from '../shared/clean.js';
import type { Id, IsoTime, MergeCommits, MergeState, MixDoing, MixState, MixTask, MixUnfit, Project, Task, WindowCommandBody } from '../shared/protocol.js';
import { baseOf, commitOf, foresee, hasLanded, holds, moveFolder, tail, type TaskBranch } from './merge.js';
import { MixRuns, offerOf } from './mix-run.js';
import { isMap, isText, listOf, mapOf, saved } from './saved.js';
import type { Store } from './store.js';
import { copyIntoWorktree, git, GIT_LIMITS, inside, listWorktrees, makeMixFolder, mixesIn, ownGitDir, readCopies, real, runSetup, some, unsavedFiles, type SetupRun } from './worktrees.js';

const KEPT = 'mixes'; // setting: by project, only of those that have a folder
const AT_ONCE = 4; // tasks that git is asked about side by side

/* ---------- joining, in git's store alone ---------- */

// The last commit of a task, as it goes into the mix.
export interface Part {
  taskId: Id;
  name: string; // of the task
  branch: string;
  commit: string;
}

// The commit that holds the base and all the parts, or the part that did not go in, with the files.
type Joined = { commit: string } | { part: Part; files: string[] };

export async function join(repo: string, base: string, parts: readonly Part[], signal?: AbortSignal): Promise<Joined> {
  const at = (await git(repo, ['log', '-1', '--no-show-signature', '--format=%cI', base])).out;
  const by = { NAME: 'Flockwork', EMAIL: 'flockwork@localhost', DATE: at }; // not the user, and not now: the same parts give the same commit
  const env = Object.fromEntries(['AUTHOR', 'COMMITTER'].flatMap((who) => Object.entries(by).map(([what, is]) => [`GIT_${who}_${what}`, is])));
  let commit = base;
  for (const part of parts) {
    if (await holds(repo, commit, part.commit)) continue; // it came with one that builds on it
    const { tree, conflicts, error } = await foresee(repo, commit, part.commit, GIT_LIMITS.write, signal);
    signal?.throwIfAborted();
    if (conflicts.length) return { part, files: conflicts };
    if (!tree) throw new Error(`git could not join ${part.branch} with the others (that needs git 2.38 or newer):\n${tail(error)}`);
    const made = await git(repo, ['commit-tree', '-p', commit, '-p', part.commit, '-m', `Mix: ${part.branch}`, tree], { limitMs: GIT_LIMITS.write, signal, env });
    signal?.throwIfAborted();
    if (!made.ok) throw new Error(`git could not keep the joined files:\n${tail(made.err)}`);
    commit = made.out;
  }
  return { commit };
}

const quoted = (p: Pick<Part, 'name'>) => `"${p.name}"`;
const list = (words: readonly string[]) => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`);
const inFiles = (files: readonly string[]) => some([...files]).join(', ');

// Why this part does not fit to the others, which fit without it: with the base, with one of them, or only with several at once.
export async function whyNot(repo: string, base: { name: string; commit: string }, others: readonly Part[], part: Part, sort: (parts: Part[]) => Part[], signal?: AbortSignal): Promise<MixUnfit> {
  const clash = async (parts: Part[]): Promise<string[] | null> => {
    const r = await join(repo, base.commit, sort(parts), signal);
    return 'files' in r ? r.files : null;
  };
  const alone = await clash([part]);
  if (alone) return { with: 'base', others: [], files: some(alone), text: `It conflicts with ${base.name} in ${inFiles(alone)}.` };
  const pairs: { other: Part; files: string[] }[] = [];
  for (const other of others) {
    const files = await clash([other, part]);
    if (files) pairs.push({ other, files });
  }
  if (pairs.length) {
    return {
      with: 'tasks',
      others: pairs.map(({ other, files }) => ({ taskId: other.taskId, files: some(files) })),
      files: some([...new Set(pairs.flatMap((p) => p.files))]),
      text: `It conflicts with ${list(pairs.map(({ other, files }) => `${quoted(other)} in ${inFiles(files)}`))}.`,
    };
  }
  // Without those that it conflicts without as well.
  let needed = [...others];
  let files = (await clash([...needed, part])) ?? [];
  for (const other of others) {
    const rest = needed.filter((p) => p !== other);
    const still = await clash([...rest, part]);
    if (still) [needed, files] = [rest, still];
  }
  return {
    with: 'together',
    others: needed.map((p) => ({ taskId: p.taskId, files: [] })),
    files: some(files),
    text: `It conflicts only with ${list(needed.map(quoted))} together, in ${inFiles(files)}. No two of them conflict.`,
  };
}

// Files that say what a setup command installs: lock files, and what stands beside them.
const INSTALLS =
  /(?:^|\/)(?:package\.json|package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|yarn\.lock|\.yarnrc(?:\.yml)?|\.npmrc|bun\.lockb?|deno\.jsonc?|deno\.lock|\.nvmrc|\.node-version|\.tool-versions|\.python-version|\.ruby-version|requirements[^/]*\.(?:txt|in)|pyproject\.toml|uv\.lock|poetry\.lock|pdm\.lock|Pipfile(?:\.lock)?|setup\.(?:py|cfg)|environment\.ya?ml|Gemfile(?:\.lock)?|[^/]+\.gemspec|go\.(?:mod|sum)|Cargo\.(?:toml|lock)|composer\.(?:json|lock)|mix\.(?:exs|lock)|pubspec\.(?:yaml|lock)|Podfile(?:\.lock)?|Package\.(?:swift|resolved)|build\.gradle(?:\.kts)?|settings\.gradle(?:\.kts)?|gradle\.lockfile|libs\.versions\.toml|pom\.xml|[^/]+\.csproj|packages\.lock\.json|\.gitmodules)$/;
export const saysInstall = (file: string): boolean => INSTALLS.test(file);

// Another one when the setup command has to run again: it or one of those files is another, or the commit of a submodule.
async function setupKey(repo: string, commit: string, command: string): Promise<string> {
  const r = await git(repo, ['ls-tree', '-r', '-z', '--full-tree', commit], { limitMs: GIT_LIMITS.write });
  const lines = r.raw.split('\0').filter((l) => l.startsWith('160000 ') || saysInstall(l.slice(l.indexOf('\t') + 1)));
  return createHash('sha256').update([command, ...lines].join('\0')).digest('hex');
}

/* ---------- in the engine ---------- */

export type MixCommand = Extract<WindowCommandBody, { type: `${string}_mix` | 'set_mix_command' | 'get_mix_output' }>;

export interface MixDeps {
  store: Store;
  worktrees: string; // the folder of all worktrees
  signal: AbortSignal; // the app closes
  now(): IsoTime;
  project(id: Id): Project | undefined; // in the app
  tasks(project: Project): Task[]; // the open ones with a branch, cut from the project's base
  branchOf(task: Task): TaskBranch;
  busy(task: Task): string | null; // why its code is not at rest
  chatName(id: Id): string;
  look(task: Task): Promise<MergeState>;
  land(task: Task, at: MergeCommits, way: MergeState['way']): Promise<MergeState>; // what the user's press on Merge or Push does
  // Lets git work there; throws where the user does not trust the project. inRepo: while no look at the remotes goes on.
  trusted<T>(project: Project, run: () => Promise<T>): Promise<T>;
  inRepo<T>(project: Project, run: () => Promise<T>): Promise<T>;
  remember(projectId: Id, pid: number | undefined, runs: () => boolean): void; // the number of the product, for an engine that comes after this one
  forget(pid: number | undefined): void;
  emit(mix: MixState): void;
  log(line: string): void;
}

// What the app keeps of a folder.
interface Folder {
  path: string;
  base: string; // the commit of the base in it
  commit: string; // what lies in it
  parts: Part[]; // in the order in which they were joined
  setupKey: string | null; // of the setup that ended well last
}

interface Mix {
  state: MixState;
  folder: Folder | null;
  next: Pick<Folder, 'base' | 'commit' | 'parts'> | null; // is being put in: after a crash the folder says whether it is
  order: Id[]; // of the tasks as they became ready
  tried: Record<Id, { commit: string; why: MixUnfit }>; // did not fit
  setup: { run: SetupRun; key: string; over: Promise<void>; ended: boolean } | null; // ended: by the app, for what comes next
  offered: string; // the commit whose package.json was read last
  queue: Promise<unknown>;
  asked: Promise<MixState> | null; // a look that has not begun
  followed: string; // the base and parts that followBase tried last
}

// A task with work that the base does not have.
interface Ready {
  task: Task;
  part: Part;
  at: number; // when that was committed
  state: MergeState;
}

const isPart = (v: unknown): v is Part => isMap(v) && [v.taskId, v.name, v.branch, v.commit].every(isText);

const NOT_THERE = 'There is no mix yet: switch a task on first.';

export class Mixes {
  private readonly mixes = new Map<Id, Mix>();
  private ended = false;
  private readonly runs: MixRuns;

  constructor(private readonly deps: MixDeps) {
    this.runs = new MixRuns({
      store: deps.store,
      now: () => deps.now(),
      changed: (id) => this.mixes.has(id) && this.changed(this.of(id)),
      started: (id, run) => deps.remember(id, run.pid, () => this.runs.is(id, run)),
      ended: (run) => deps.forget(run.pid),
      log: (line) => deps.log(line),
    });
    for (const [projectId, v] of Object.entries(mapOf(saved(deps.store, KEPT), isMap))) {
      const f = v.folder;
      if (!isMap(f) || !isMap(v.state) || ![f.path, f.base, f.commit].every(isText)) continue;
      const mix = this.of(projectId);
      mix.folder = { path: f.path as string, base: f.base as string, commit: f.commit as string, parts: listOf(f.parts, isPart), setupKey: isText(f.setupKey) ? f.setupKey : null };
      if (isMap(v.next) && isText(v.next.commit) && isText(v.next.base)) mix.next = { base: v.next.base, commit: v.next.commit, parts: listOf(v.next.parts, isPart) };
      mix.order = listOf(v.order, isText);
      Object.assign(mix.state, v.state, { projectId, doing: null });
      if (mix.state.setup?.is === 'running') mix.state.setup = { ...mix.state.setup, is: 'failed', text: 'The app closed while it ran.' };
      mix.state.run = this.runs.state(projectId);
    }
  }

  // Of the projects in the app.
  states(): MixState[] {
    return [...this.mixes.values()].map((m) => m.state).filter((s) => !!this.deps.project(s.projectId));
  }

  // Is this in the folder of a mix, also of one that is gone?
  holds(file: string): boolean {
    const root = mixesIn(this.deps.worktrees);
    return inside(path.resolve(file), root) || inside(real(file), real(root));
  }

  // An engine that died left the product of this project running: nothing starts there before it is gone.
  left(projectId: Id, gone: Promise<unknown>): void {
    this.runs.left(projectId, gone);
  }

  does(project: Project, cmd: MixCommand): Promise<MixState | { text: string }> {
    const mix = this.of(project.id);
    switch (cmd.type) {
      case 'set_mix_command':
        return this.deps.trusted(project, async () => {
          this.runs.setCommand(project.id, cmd.command);
          return mix.state;
        });
      case 'start_mix':
        return this.start(project, mix);
      case 'stop_mix':
        return this.runs.stop(project.id, 'The user stopped it.').then(() => mix.state);
      case 'get_mix_output':
        return Promise.resolve({ text: this.runs.outputOf(project.id) });
      case 'get_mix':
        return this.get(project);
      case 'switch_mix':
        return this.switch(project, cmd.taskId, cmd.on);
      case 'update_mix':
        return this.update(project);
      case 'put_back_mix':
        return this.putBack(project, cmd.files);
      case 'merge_mix':
        return this.merge(project, cmd.commit);
      case 'remove_mix':
        return this.remove(project, cmd.loses);
    }
  }

  // Asks git about every task. While a command goes on, or when a look waits already, that one's answer is the newest.
  private get(project: Project): Promise<MixState> {
    const mix = this.of(project.id);
    if (mix.state.doing) return Promise.resolve(mix.state);
    mix.asked ??= this.next(mix, () => {
      mix.asked = null;
      return this.deps.trusted(project, () => this.look(project, mix));
    });
    return mix.asked;
  }

  // The engine has just asked git about something of this project: is there news for its mix? One question to git.
  glance(projectId: Id): void {
    const project = this.deps.project(projectId);
    const mix = this.mixes.get(projectId);
    if (!project || !mix?.folder || mix.asked || mix.state.doing || this.ended) return;
    void this.next(mix, async () => {
      if (!mix.folder || this.ended) return;
      await this.deps.trusted(project, async () => {
        const { baseRef } = await baseOf(project);
        const refs = await git(project.repoPath, ['for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads', baseRef]);
        const tips = new Map(refs.out.split('\n').map((l) => l.split(' ') as [string, string]));
        const { base, parts } = mix.folder!;
        const known = new Map(this.deps.tasks(project).map((t) => [t.id, t.branch!]));
        const same = parts.every((p) => known.has(p.taskId) && tips.get(`refs/heads/${known.get(p.taskId)}`) === p.commit) && tips.get(baseRef) === base;
        const saysSame = !mix.state.baseNewer && !mix.state.gone.length && mix.state.tasks.every((t) => t.newer !== 'commits');
        if (refs.ok && (mix.next || !(same && saysSame))) await this.look(project, mix);
      });
    }).catch((err: unknown) => this.log('looking at a mix', err));
  }

  private switch(project: Project, taskId: Id, on: boolean): Promise<MixState> {
    return this.command(project, 'switch', async (mix) => {
      const ready = await this.ready(project, mix);
      const its = ready.find((r) => r.part.taskId === taskId)?.part;
      const lies = mix.folder?.parts ?? [];
      const others = lies.filter((p) => p.taskId !== taskId && ready.some((r) => r.part.taskId === p.taskId));
      if (on && !its) throw new Error(`This task has nothing committed that ${mix.state.base} does not have.`);
      if (!on && !lies.some((p) => p.taskId === taskId)) return;
      if (on && !mix.order.includes(taskId)) mix.order.push(taskId);
      const base = mix.folder && others.length ? mix.folder.base : await this.newestBase(project, mix);
      await this.change(project, mix, base, on ? [...others, its!] : others, on ? its! : lies.find((p) => p.taskId === taskId)!, on);
    });
  }

  private update(project: Project): Promise<MixState> {
    return this.command(project, 'update', async (mix) => {
      if (!mix.folder) throw new Error(NOT_THERE);
      const ready = await this.ready(project, mix);
      const parts = mix.folder.parts.flatMap((p) => ready.find((r) => r.part.taskId === p.taskId)?.part ?? []);
      await this.change(project, mix, await this.newestBase(project, mix), parts, null, true);
    });
  }

  private putBack(project: Project, files: readonly string[]): Promise<MixState> {
    return this.command(project, 'put_back', async (mix) => {
      if (!mix.folder) throw new Error(NOT_THERE);
      this.assertAsLeft(mix, await this.problem(project, mix));
      const changed = await changedIn(mix.folder.path);
      if (some(changed).some((f) => !files.includes(f))) throw new Error('Other files have changed in the folder since the page showed them. Look at them again.');
      if (!changed.length) return;
      const r = await git(mix.folder.path, ['restore', '--source=HEAD', '--staged', '--worktree', '--pathspec-from-file=-', '--pathspec-file-nul'], { limitMs: GIT_LIMITS.write, env: { GIT_LITERAL_PATHSPECS: '1' }, input: changed.join('\0') });
      if (!r.ok) throw new Error(`git did not put the files back:\n${tail(r.err)}`);
      this.runs.filesChanged(project.id);
    });
  }

  private start(project: Project, mix: Mix): Promise<MixState> {
    return this.next(mix, () =>
      this.deps.trusted(project, async () => {
        if (!mix.folder || !existsSync(mix.folder.path)) throw new Error(NOT_THERE);
        if (mix.setup) this.runs.waits(project.id);
        else await this.runs.start(project, mix.folder.path);
        return mix.state;
      }),
    );
  }

  // One after the other, as the user would press it on each task. commit: what he has seen in the folder; nothing else is merged.
  private merge(project: Project, commit: string): Promise<MixState> {
    return this.command(project, 'merge', async (mix) => {
      if (!mix.folder) throw new Error(NOT_THERE);
      this.assertAsLeft(mix, await this.problem(project, mix));
      const changedSince = () => new Error('Something else lies in the folder than the page showed, so nothing was merged. Look at it again.');
      if (mix.folder.commit !== commit) throw changedSince();
      const ready = await this.ready(project, mix);
      const parts = mix.folder.parts.filter((p) => ready.some((r) => r.part.taskId === p.taskId));
      if (!parts.length) throw new Error('No task is on.');
      const { way, base } = mix.state;
      const { baseRef } = await baseOf(project);
      let at = await this.newestBase(project, mix);
      // Where the app merges, what comes out must be what he saw. With a remote the merge is done there, later.
      if (way === 'merge' && at !== mix.folder.base) throw new Error(`${base} went on since the folder was put together, so nothing was merged. Update first, and look at it again.`);
      const done: Id[] = [];
      const ended = (stopped: { taskId: Id; why: string } | null) => (mix.state.merged = { at: this.deps.now(), way, done, stopped });
      const newer = parts.find((p) => ready.find((r) => r.part.taskId === p.taskId)!.part.commit !== p.commit);
      if (newer) return void ended({ taskId: newer.taskId, why: `${newer.branch} has newer commits than the folder, so nothing was ${WENT[way]}. Update first, and look at it again.` });
      for (const part of parts) {
        const why = await this.goes(project, part, way, at, base);
        if (why !== null) return void ended({ taskId: part.taskId, why });
        done.push(part.taskId);
        ended(null);
        this.changed(mix);
        if (way === 'merge') at = await commitOf(project.repoPath, baseRef);
      }
    });
  }

  // loses: what he saw that would be lost, and may be.
  private remove(project: Project, loses: readonly string[] = []): Promise<MixState> {
    return this.command(project, 'remove', async (mix) => void (await this.takeAway(project, mix, loses)));
  }

  // The project leaves the app: its mix goes too, unless something would be lost with it. Then it waits for the project to come back.
  async leave(project: Project): Promise<void> {
    const mix = this.mixes.get(project.id);
    if (!mix?.folder) return void this.mixes.delete(project.id);
    try {
      // Its trust ends now, so git is let in at once and not when the queue comes to it.
      await this.deps.inRepo(project, () =>
        this.next(mix, async () => {
          await this.runs.stop(project.id, 'The project was removed from the app.');
          if (await this.takeAway(project, mix, [])) this.mixes.delete(project.id);
          else this.deps.log(`the folder of the mix of project ${project.id.slice(0, 8)} stays: files in it would be lost`);
          this.keep();
        }),
      );
    } catch (err) {
      this.log('taking a mix away with its project', err);
    }
  }

  // The app closes: ends the setup commands and the products, and waits for what git does.
  async shutdown(): Promise<void> {
    this.ended = true;
    await Promise.all([this.runs.shutdown(), ...[...this.mixes.values()].flatMap((m) => [m.setup?.run.end('The app closed.'), m.queue])]);
  }

  /* ---------- one at a time in each mix ---------- */

  private of(projectId: Id): Mix {
    let mix = this.mixes.get(projectId);
    if (!mix) {
      const state: MixState = { projectId, at: null, way: 'merge', base: '', folder: null, commit: null, tasks: [], baseNewer: false, gone: [], changed: [], notes: [], problem: null, doing: null, setup: null, merged: null, loses: [] };
      mix = { state, folder: null, next: null, order: [], tried: {}, setup: null, queue: Promise.resolve(), asked: null, followed: '', offered: '' };
      this.mixes.set(projectId, mix);
    }
    return mix;
  }

  private next<T>(mix: Mix, run: () => Promise<T>): Promise<T> {
    const done = mix.queue.then(run);
    mix.queue = done.catch(() => {});
    return done;
  }

  private command(project: Project, doing: MixDoing, run: (mix: Mix) => Promise<void>): Promise<MixState> {
    const mix = this.of(project.id);
    if (mix.state.doing) return Promise.reject(new Error('The app is still at work on this mix. Try again in a moment.'));
    mix.state = { ...mix.state, doing };
    return this.next(mix, () =>
      this.deps.inRepo(project, async () => {
        this.changed(mix);
        if (doing !== 'put_back') mix.state.loses = [];
        if (doing === 'switch' || doing === 'update') mix.state.merged = null;
        try {
          await run(mix);
        } finally {
          mix.state.doing = null;
          if (!mix.setup) this.runs.failed(project.id); // the setup that it waits for was ended, and none came after it
          // The answer says what is there now, also after a command that failed.
          await this.look(project, mix).catch((err: unknown) => this.log('looking at a mix', err));
        }
        return mix.state;
      }),
    ).finally(() => {
      if (mix.state.doing !== doing) return;
      mix.state.doing = null; // git was not let in
      this.changed(mix);
    });
  }

  private log(what: string, err: unknown): void {
    if (!this.ended) this.deps.log(`${what} failed: ${appError(err)}`);
  }

  // Keeps and sends it, when something of it is another.
  private said = new Map<Id, string>();
  private changed(mix: Mix): void {
    mix.state.run = this.runs.state(mix.state.projectId);
    const text = JSON.stringify(mix.state);
    if (this.ended) return; // the store closes too
    this.keep();
    if (this.said.get(mix.state.projectId) === text || !this.deps.project(mix.state.projectId)) return;
    this.said.set(mix.state.projectId, text);
    this.deps.emit(JSON.parse(text) as MixState);
  }

  private kept = '';
  private keep(): void {
    if (this.ended) return;
    const all = [...this.mixes].flatMap(([id, { folder, next, order, state }]) => (folder ? [[id, { folder, next, order, state }] as const] : []));
    const text = JSON.stringify(Object.fromEntries(all));
    if (text === this.kept || (this.kept === '' && !all.length && !this.deps.store.setting(KEPT))) return;
    this.deps.store.putSetting(KEPT, text);
    this.kept = text;
  }

  /* ---------- what git says ---------- */

  private async newestBase(project: Project, mix: Mix): Promise<string> {
    const commit = await commitOf(project.repoPath, (await baseOf(project)).baseRef);
    if (!commit) throw new Error(`There is no branch ${mix.state.base} here.`);
    return commit;
  }

  // The tasks with something committed that the base does not have, in the order in which they became ready.
  private async ready(project: Project, mix: Mix): Promise<Ready[]> {
    const { baseRef } = await baseOf(project);
    const base = await commitOf(project.repoPath, baseRef);
    if (!base) return [];
    const refs = await git(project.repoPath, ['for-each-ref', `--no-merged=${base}`, '--format=%(objectname) %(committerdate:unix) %(refname:lstrip=2)', 'refs/heads']);
    if (!refs.ok) throw new Error(`git could not list the branches:\n${tail(refs.err)}`);
    const heads = new Map(refs.out.split('\n').map((l) => /^(\w+) (\d+) (.+)$/.exec(l)).flatMap((m) => (m ? [[m[3]!, { commit: m[1]!, at: Number(m[2]) }] as const] : [])));
    const todo = this.deps.tasks(project).filter((t) => heads.has(t.branch!));
    const found: Ready[] = [];
    const work = async () => {
      for (let task = todo.shift(); task; task = todo.shift()) {
        const { commit, at } = heads.get(task.branch!)!;
        if (await hasLanded(project.repoPath, { head: commit, base })) continue; // squashed or rebased there
        const state = await this.deps.look(task);
        if (!['empty', 'landed'].includes(state.step)) found.push({ task, part: { taskId: task.id, name: task.name, branch: task.branch!, commit }, at, state });
      }
    };
    await Promise.all(Array.from({ length: AT_ONCE }, work));
    found.sort((a, b) => a.at - b.at || a.task.createdAt.localeCompare(b.task.createdAt) || (a.task.id < b.task.id ? -1 : 1));
    for (const r of found) if (['ready', 'pushed'].includes(r.state.step) && !mix.order.includes(r.task.id)) mix.order.push(r.task.id);
    const place = (r: Ready) => (mix.order.includes(r.task.id) ? mix.order.indexOf(r.task.id) : Infinity);
    return found.sort((a, b) => (place(a) === place(b) ? 0 : place(a) - place(b)));
  }

  // Why the folder is not as the app left it, or null. One that somebody deleted is forgotten.
  private async problem(project: Project, mix: Mix): Promise<string | null> {
    const f = mix.folder;
    if (!f) return null;
    if (!existsSync(f.path)) {
      if (!existsSync(path.dirname(f.path))) return `The folder is not there: ${f.path}. If its disk is away, bring it back.`;
      await git(project.repoPath, ['worktree', 'remove', '--force', f.path]); // only its entry is left
      this.forget(mix);
      return null;
    }
    const own = (await listWorktrees(project.repoPath)).find((w) => w.path === real(f.path));
    if (!own || lstatSync(f.path).isSymbolicLink() || !this.holds(f.path)) return `git does not know the folder at ${f.path} as one of this repository. If the repository was moved, run \`git worktree repair ${f.path}\` in it.`;
    const lock = path.join(ownGitDir(f.path) ?? f.path, 'index.lock');
    if (existsSync(lock)) return `git is at work in ${f.path}. Look again in a moment. If no git runs there, one was cut short: delete ${lock}.`;
    if (mix.next?.commit === own.head) Object.assign(f, mix.next); // it was put in when the engine ended
    mix.next = null;
    if (own.branch === null && own.head === f.commit) return null;
    const is = own.branch ? `The branch ${own.branch}` : `Another commit (${own.head.slice(0, 7)})`;
    return `${is} is checked out in the folder. Keep what you need of it${own.branch ? '' : ` on a branch (\`git branch <name> ${own.head.slice(0, 7)}\`)`}, then take the mix away and switch the tasks on again.`;
  }

  private assertAsLeft(mix: Mix, problem: string | null): void {
    if (problem) throw new Error(problem);
    if (!mix.folder) throw new Error(NOT_THERE);
  }

  // Reads all of it anew.
  private async look(project: Project, mix: Mix): Promise<MixState> {
    const { remote, base } = await baseOf(project);
    Object.assign(mix.state, { way: remote ? 'push' : 'merge', base });
    let problem = await this.problem(project, mix);
    const ready = await this.ready(project, mix);
    const newest = await commitOf(project.repoPath, (await baseOf(project)).baseRef);
    if (!newest) problem ??= `There is no branch ${base} here. Bring it back first.`;
    const lies = mix.folder?.parts ?? [];
    const tasks = ready.map((r) => this.stateOf(r, lies.find((p) => p.taskId === r.part.taskId), base, mix));
    const gone: Part[] = [];
    for (const p of lies) if (!ready.some((r) => r.part.taskId === p.taskId) && newest && !(await hasLanded(project.repoPath, { head: p.commit, base: newest }))) gone.push(p);
    if (mix.folder && !problem && !gone.length && newest !== mix.folder.base) await this.followBase(project, mix, newest, ready);
    Object.assign(mix.state, {
      at: this.deps.now(),
      folder: mix.folder?.path ?? null,
      commit: mix.folder?.commit ?? null,
      tasks,
      baseNewer: !!mix.folder && !!newest && newest !== mix.folder.base,
      gone: gone.map(({ taskId, name }) => ({ taskId, name })),
      changed: mix.folder && !problem ? some(await changedIn(mix.folder.path)) : [],
      problem,
      setup: project.setupCommand?.trim() || mix.setup ? mix.state.setup : null,
    });
    await this.readOffer(project, mix, mix.folder?.commit ?? newest);
    this.changed(mix);
    return mix.state;
  }

  private async readOffer(project: Project, mix: Mix, commit: string): Promise<void> {
    if (!commit || commit === mix.offered) return;
    const [text, names] = await Promise.all([
      git(project.repoPath, ['cat-file', 'blob', `${commit}:package.json`]),
      git(project.repoPath, ['ls-tree', '--name-only', '-z', commit]),
    ]);
    mix.offered = commit;
    this.runs.offers(project.id, text.ok ? offerOf(text.raw, names.raw.split('\0')) : null);
  }

  private stateOf({ task, part, state }: Ready, lies: Part | undefined, base: string, mix: Mix): MixTask {
    const conflicts = state.unfinished ? [] : state.conflicts; // foreseen with the newest base
    const tried = mix.tried[task.id];
    const waits = waitsFor(state, base, this.deps.chatName);
    return {
      taskId: task.id,
      on: !!lies,
      is: state.step === 'ready' || state.step === 'pushed' ? state.step : 'not_ready',
      waits,
      files: state.step === 'conflict' ? state.conflicts : (state.blocker?.items ?? []),
      commit: lies?.commit ?? null,
      newer: !lies ? null : lies.commit !== part.commit ? 'commits' : waits !== null && (this.deps.busy(task) || state.blocker?.ask === 'commit') ? 'open' : null,
      unfit: tried?.commit === part.commit ? tried.why : conflicts.length && !lies ? { with: 'base', others: [], files: conflicts, text: `It conflicts with ${base} in ${conflicts.join(', ')}.` } : null,
    };
  }

  // The base went on. When all that is on, on top of it, gives the files that lie in the folder already, as after a merge of what
  // was on, the folder is at that commit now: no file is written.
  private async followBase(project: Project, mix: Mix, base: string, ready: readonly Ready[]): Promise<void> {
    const f = mix.folder!;
    const parts = f.parts.filter((p) => ready.some((r) => r.part.taskId === p.taskId));
    const tries = [f.commit, base, ...parts.map((p) => p.commit)].join(' ');
    if (tries === mix.followed) return;
    const joined = await join(project.repoPath, base, parts, this.deps.signal);
    mix.followed = tries;
    if (!('commit' in joined)) return;
    const [is, was] = await Promise.all([joined.commit, f.commit].map((c) => git(project.repoPath, ['rev-parse', `${c}^{tree}`])));
    if (!is!.ok || is!.out !== was!.out) return;
    if ((await git(f.path, ['update-ref', '--no-deref', '-m', 'mix: the base went on', 'HEAD', joined.commit, f.commit])).ok) Object.assign(f, { base, commit: joined.commit, parts });
  }

  /* ---------- the folder ---------- */

  // Joins these parts and puts them into the folder. moved: the switch that was pressed (on: to where); null: Update.
  private async change(project: Project, mix: Mix, base: string, wanted: Part[], moved: Part | null, on: boolean): Promise<void> {
    const problem = await this.problem(project, mix);
    if (problem) throw new Error(problem);
    const repo = project.repoPath;
    const { signal } = this.deps;
    const sort = (parts: Part[]) => [...parts].sort((a, b) => mix.order.indexOf(a.taskId) - mix.order.indexOf(b.taskId));
    const parts = sort(wanted);
    const joined = await join(repo, base, parts, signal);
    if ('files' in joined) {
      // Of an Update it is the first one that does not go in.
      const its = moved && on ? moved : joined.part;
      const others = moved && on ? parts.filter((p) => p !== its) : parts.slice(0, parts.indexOf(its));
      const why = await whyNot(repo, { name: mix.state.base, commit: base }, others, its, sort, signal);
      const who = moved && !on ? moved : its; // without it two others conflict: it stays
      mix.tried[who.taskId] = { commit: who.commit, why: who === its ? why : { ...why, others: [{ taskId: its.taskId, files: [] }, ...why.others], text: `Without it ${quoted(its)} does not fit any more: ${why.text}` } };
      return;
    }
    signal.throwIfAborted();
    const command = project.setupCommand?.trim();
    const key = command ? await setupKey(repo, joined.commit, command) : null;
    // One that installs something else ends first, so that it does not read files of both.
    if (mix.setup && mix.setup.key !== key) await this.endSetup(mix, 'Other files went into the folder.');
    const now = { base, commit: joined.commit, parts };
    const f = mix.folder;
    if (!f) {
      const made = await makeMixFolder({ repoPath: repo, projectName: project.name, commit: now.commit, root: this.deps.worktrees, signal });
      mix.folder = { path: made, setupKey: null, ...now };
      this.keep(); // first of all: nobody else would know of it
      const said = await copyIntoWorktree(repo, made, project.copyFiles, signal);
      mix.state.notes = said.filter((l) => l.level === 'warning').map((l) => l.text);
    } else if (f.commit !== now.commit) {
      mix.next = now;
      this.keep();
      const way = await moveFolder(f.path, f.commit, now.commit);
      if (way.length) {
        mix.next = null;
        const text = `These files in the folder are not as the app put them there, and this would write them: ${inFiles(way)}.`;
        if (!moved) throw new Error(text);
        mix.tried[moved.taskId] = { commit: moved.commit, why: { with: 'files', others: [], files: some(way), text } };
        return;
      }
      Object.assign(f, now);
      mix.next = null;
      this.runs.filesChanged(project.id);
    } else Object.assign(f, now);
    mix.tried = {};
    if (command && key && !mix.setup && (key !== mix.folder!.setupKey || mix.state.setup?.is !== 'done')) await this.startSetup(project, mix, command, key);
  }

  // The product ends before it, and starts again after it.
  private async startSetup(project: Project, mix: Mix, command: string, key: string): Promise<void> {
    const folder = mix.folder!;
    if (this.runs.runs(project.id)) {
      await this.runs.stop(project.id, 'The setup command runs first.');
      if (this.runs.state(project.id).command !== null) this.runs.waits(project.id);
    }
    if (this.ended) return;
    folder.setupKey = null;
    mix.state.setup = { command, is: 'running', at: this.deps.now(), text: '' };
    const run = runSetup(command, folder.path);
    const setup = { run, key, over: Promise.resolve(), ended: false };
    mix.setup = setup;
    this.changed(mix);
    setup.over = Promise.all([run.done, run.gone]).then(
      ([{ ok, text }]) => {
        mix.setup = null;
        if (ok) folder.setupKey = key;
        mix.state.setup = { command, is: ok ? 'done' : 'failed', at: this.deps.now(), text };
        this.changed(mix);
        if (setup.ended) return; // what comes next says how the product goes on
        if (!ok) this.runs.failed(project.id);
        else if (this.runs.state(project.id).is === 'waits') void this.runs.start(project, folder.path).catch((err: unknown) => this.log('starting the product of a mix', err));
        if (this.deps.project(project.id) && !this.ended) void this.get(project).catch((err: unknown) => this.log('looking at a mix', err)); // it may have changed files of the repository
      },
      (err: unknown) => this.log('the setup of a mix', err),
    );
  }

  private async endSetup(mix: Mix, why: string): Promise<void> {
    if (!mix.setup) return;
    const { run, over } = mix.setup;
    mix.setup.ended = true;
    await run.end(`Stopped the setup command: ${why}`);
    await over;
  }

  private forget(mix: Mix): void {
    Object.assign(mix, { folder: null, next: null, tried: {} });
    Object.assign(mix.state, { setup: null, notes: [], loses: [] });
  }

  // True when the folder is gone. Else mix.state.loses says what keeps it.
  private async takeAway(project: Project, mix: Mix, agreed: readonly string[]): Promise<boolean> {
    const f = mix.folder;
    if (!f) return true;
    // Looked at twice: what runs there goes on when the folder stays, and may write until it has ended.
    if (!(await this.losesOnly(project, mix, f, agreed))) return false;
    await this.runs.stop(project.id, 'The mix was taken away.');
    await this.endSetup(mix, 'the mix was taken away.');
    if (!(await this.losesOnly(project, mix, f, agreed))) return false;
    if (!mix.folder) return true; // it was gone already
    const r = await git(project.repoPath, ['worktree', 'remove', '--force', f.path], { limitMs: GIT_LIMITS.write });
    const still = !r.ok && (await listWorktrees(project.repoPath)).some((w) => w.path === real(f.path));
    if (still) throw new Error(`git did not take the folder at ${f.path} away:\n${tail(r.err)}`);
    this.forget(mix);
    if (existsSync(f.path)) mix.state.notes = [`git let go of the folder, but files are still in ${f.path}: a program may have been writing there. Look at them, and delete the folder.`];
    return true;
  }

  // Would no more be lost with the folder than the user agreed to?
  private async losesOnly(project: Project, mix: Mix, f: Folder, agreed: readonly string[]): Promise<boolean> {
    const problem = await this.problem(project, mix);
    if (!mix.folder) return true;
    const own = (await listWorktrees(project.repoPath)).find((w) => w.path === real(f.path));
    if (!own || problem?.includes('index.lock')) throw new Error(problem ?? `git does not know the folder at ${f.path}.`);
    const files = await unsavedFiles(f.path, [], readCopies(f.path), GIT_LIMITS.write, project.repoPath);
    if (typeof files === 'string') throw new Error(`git could not read the folder at ${f.path}: ${files}`);
    const loses = some([...files.changed, ...files.hidden, ...files.ignored]);
    // A commit that somebody made there, and that no branch has.
    if (own.branch === null && own.head !== f.commit && !(await git(project.repoPath, ['for-each-ref', '--count=1', '--contains', own.head])).out) loses.unshift(`commit ${own.head.slice(0, 7)}`);
    if (loses.every((l) => agreed.includes(l))) return true;
    mix.state.loses = loses;
    return false;
  }

  /* ---------- merging ---------- */

  // Merges or pushes this part. Null: it is in the base, or on the remote. Else why not.
  private async goes(project: Project, part: Part, way: MergeState['way'], base: string, baseName: string): Promise<string | null> {
    const task = this.deps.tasks(project).find((t) => t.id === part.taskId);
    if (!task) return 'The task is not open any more.';
    const why = (s: MergeState): string | null => {
      if (s.at.head !== part.commit) return `${part.branch} has newer commits than the folder. Update first, and look at it again.`;
      if (way === 'merge' && s.at.base !== base) return `${baseName} went on meanwhile. Update first, and look at it again.`;
      return waitsFor(s, baseName, this.deps.chatName);
    };
    try {
      const state = await this.deps.look(task);
      if (way === 'push' && state.step === 'pushed' && state.at.head === part.commit) return null;
      const not = why(state);
      if (not !== null) return not;
      const after = await this.deps.land(task, { head: part.commit, base: state.at.base }, way);
      if (way === 'push' ? after.step === 'pushed' : await holds(project.repoPath, `refs/heads/${task.baseBranch}`, part.commit)) return null;
      return why(after) ?? `It was not ${WENT[way]}: the log of the task says why.`;
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
  }
}

const WENT = { merge: 'merged', push: 'pushed' };

// Why the app does not call it ready, or null.
export function waitsFor(state: MergeState, base: string, chatName: (id: Id) => string): string | null {
  if (state.step === 'blocked') return state.blocker!.text;
  if (state.step === 'waits') return `${list([...new Set(state.waitsFor.map((l) => `"${chatName(l.chatId)}"`))])} ${state.waitsFor.length > 1 ? 'are' : 'is'} still at it`;
  if (state.step === 'conflict') return state.unfinished ? `a merge of ${base} is not finished in its worktree` : `it conflicts with ${base}`;
  return null;
}

// The files of the repository that are not as the commit has them.
async function changedIn(folder: string): Promise<string[]> {
  const r = await git(folder, ['status', '--porcelain', '-z', '--no-renames', '--untracked-files=no'], { limitMs: GIT_LIMITS.write });
  if (!r.ok) throw new Error(`git could not read the folder at ${folder}:\n${tail(r.err)}`);
  return r.raw.split('\0').filter(Boolean).map((l) => l.slice(3)).sort();
}
