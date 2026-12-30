// The mix of a project: one folder more, in which the ready tasks that the user switched on lie together with the base branch.
// - What lies in it is a commit that no branch has, joined from the base and the last commits of these tasks in git's store. The same
//   commits in the same order give the same one. No branch, no folder of a task and no checkout of the user is touched for it.
// - Its files change only when the user presses. When a task or the base goes on, only the state says so.
// - Nobody writes there. The product that runs there may: what git does not track stays, and a file of the repository that was
//   changed is never written over; the user puts it back.
// - Merge what is on goes through Merge and Push of each task (engine.ts), with all that holds one back there.

import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { appError } from '../shared/clean.js';
import { CANCELLED } from '../shared/mix-words.js';
import type { Id, IsoTime, MergeCommits, MergeState, MixDoing, MixRun, MixState, MixTask, MixUnfit, Project, Task, WindowCommandBody } from '../shared/protocol.js';
import { baseOf, commitOf, foresee, hasLanded, holds, inTheWay, moveFolder, tail } from './merge.js';
import { MixRuns, readPackage, type Runs, type StartedWith } from './mix-run.js';
import { isMap, isText, listOf, mapOf, saved } from './saved.js';
import type { Store } from './store.js';
import { lookInto, onlyHere, outOfReach } from './within-reach.js';
import { copyIntoWorktree, git, GIT_LIMITS, inside, listWorktrees, makeMixFolder, mixesIn, onDisk, ownGitDir, readCopies, real, runSetup, some, unsavedFiles, writtenSince, type SetupRun } from './worktrees.js';

const KEPT = 'mixes'; // setting: by project, only of those that have a folder
const RAN = 50; // starts of the product that are remembered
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

const reason = (err: unknown): string => (err instanceof Error ? err.message : String(err)); // for the user; appError is for the log
const quoted = (p: Pick<Part, 'name'>) => `"${p.name}"`;
const list = (words: readonly string[]) => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`);
const inFiles = (files: readonly string[]) => some([...files]).join(', ');

type Why = Omit<MixUnfit, 'by'>;

// Why this part does not fit to the others, which fit without it: with the base, with one of them, or only with several at once.
export async function whyNot(repo: string, base: { name: string; commit: string }, others: readonly Part[], part: Part, sort: (parts: Part[]) => Part[], signal?: AbortSignal): Promise<Why> {
  const clash = async (parts: Part[]): Promise<string[] | null> => {
    const r = await join(repo, base.commit, sort(parts), signal);
    return 'files' in r ? r.files : null;
  };
  // Because of this part: one of the others may fit only on another of them, and says nothing about this one then.
  const clashWith = async (parts: Part[]) => {
    const files = await clash([...parts, part]);
    return files && !(await clash(parts)) ? files : null;
  };
  const alone = await clash([part]);
  if (alone) return { with: 'base', others: [], files: some(alone), text: `It conflicts with ${base.name} in ${inFiles(alone)}.` };
  const pairs: { other: Part; files: string[] }[] = [];
  for (const other of others) {
    const files = await clashWith([other]);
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
    const still = await clashWith(rest);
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
  on(projectId: Id): boolean; // the user's setting (RuleSet.switches)
  tasks(project: Project): Task[]; // the open ones with a branch, cut from the project's base
  busy(task: Task): string | null; // why its code is not at rest
  chatName(id: Id): string;
  look(task: Task): Promise<MergeState>;
  land(task: Task, at: MergeCommits, way: MergeState['way']): Promise<MergeState>; // what the user's press on Merge or Push does
  endLanding(taskId: Id): void; // ends the one of this task that goes now
  trusts(project: Project): boolean; // the user, now
  // Lets git work there; throws where the user does not trust the project. inRepo: while no look at the remotes goes on.
  trusted<T>(project: Project, run: () => Promise<T>): Promise<T>;
  inRepo<T>(project: Project, run: () => Promise<T>): Promise<T>;
  remember(projectId: Id, pid: number | undefined, runs: () => boolean): void; // the number of the product or the setup, for an engine that comes after this one
  forget(pid: number | undefined): void;
  emit(mix: MixState): void;
  gone(projectId: Id): void; // no state of it is left
  log(line: string): void;
}

// What the app keeps of a folder.
interface Folder {
  path: string;
  base: string; // the commit of the base in it
  baseAt: IsoTime; // since when it is that one
  commit: string; // what lies in it
  parts: Part[]; // in the order in which they were joined
  setupKey: string | null; // of the setup that ended well last
  ran: string[]; // git's trees that the product ran with, the newest last
  made: boolean; // the project's files to copy are in it
}

type Lies = Pick<Folder, 'base' | 'baseAt' | 'commit' | 'parts'>;

interface Mix {
  state: MixState;
  folder: Folder | null;
  next: Lies | null; // is being put in: after a crash the folder says whether it is
  order: Id[]; // of the tasks as they became ready
  tried: Record<Id, { commit: string; why: MixUnfit }>; // did not fit
  merging: { stop: AbortController; now: Id | null; over: Promise<unknown> } | null; // a merge or push of what is on, from the press to its end. now: the task that it is at
  setup: { run: SetupRun; key: string; over: Promise<void>; ended: boolean } | null; // ended: by the app, for what comes next
  ofBase: { commit: string; text: string | null; files: string[] } | null; // package.json there, while there is no folder
  queue: Promise<unknown>;
  asked: Promise<MixState> | null; // a look that has not begun
  followed: string; // the base and parts that followBase tried last
  tips: string; // where the base and the tasks' branches were at the last look
  listedAt: number; // when what would be lost was listed for the user (state.loses). 0: it was not
}

// A task with work that the base does not have.
interface Ready {
  task: Task;
  part: Part;
  at: number; // when that was committed
  state: MergeState;
}

// Whether parts can lie in the folder. part: the one that does not fit to the others; null: files are in the way there.
type Tried = { ok: true; commit: string } | { ok: false; part: Part | null; why: Why };

const inWay = (way: string[]) => way.length && `These files in the folder are not as the app put them there, and this would write them: ${inFiles(way)}.`;
const filesInWay = (way: string[]): Why => ({ with: 'files', others: [], files: some(way), text: inWay(way) || '' });

// In the order in which they became ready.
const sorted = (mix: Mix, parts: readonly Part[]) => [...parts].sort((a, b) => mix.order.indexOf(a.taskId) - mix.order.indexOf(b.taskId));

const isPart = (v: unknown): v is Part => isMap(v) && [v.taskId, v.name, v.branch, v.commit].every(isText);

const NOT_THERE = 'There is no folder yet: switch a branch on first.';

export class Mixes {
  private readonly mixes = new Map<Id, Mix>();
  private ended = false;
  private readonly runs: MixRuns;
  private readonly trees = new Map<string, string>(); // of a commit

  constructor(private readonly deps: MixDeps) {
    this.runs = new MixRuns({
      store: deps.store,
      now: () => deps.now(),
      changed: (id) => this.mixes.has(id) && this.changed(this.of(id)),
      started: (id, run) => deps.remember(id, run.pid, () => this.runs.is(id, run)),
      ended: (run) => deps.forget(run.pid),
      ran: (id, tree) => {
        const mix = this.of(id);
        if (!mix.folder) return;
        mix.folder.ran = [...mix.folder.ran.filter((t) => t !== tree), tree].slice(-RAN);
        mix.state.ran = true;
        this.changed(mix);
      },
      log: (line) => deps.log(line),
    });
    for (const [projectId, v] of Object.entries(mapOf(saved(deps.store, KEPT), isMap))) {
      const f = v.folder;
      if (!isMap(f) || !isMap(v.state) || ![f.path, f.base, f.commit].every(isText)) continue;
      const mix = this.of(projectId);
      const lies = (is: Record<string, unknown>): Lies => ({ base: is.base as string, baseAt: isText(is.baseAt) ? is.baseAt : deps.now(), commit: is.commit as string, parts: listOf(is.parts, isPart) });
      mix.folder = { path: f.path as string, ...lies(f), setupKey: isText(f.setupKey) ? f.setupKey : null, made: f.made === true, ran: listOf(f.ran, isText) };
      if (isMap(v.next) && isText(v.next.commit) && isText(v.next.base)) mix.next = lies(v.next);
      mix.order = listOf(v.order, isText);
      Object.assign(mix.state, v.state, { projectId, doing: null });
      if (mix.state.setup?.is === 'running') mix.state.setup = { ...mix.state.setup, is: 'failed', text: 'The app closed while it ran.' };
      mix.state.run = this.runs.state(projectId);
    }
  }

  // Of the projects in the app, without those where it is off and nothing is left.
  states(): MixState[] {
    return [...this.mixes.values()].map((m) => m.state).filter((s) => this.shows(s));
  }

  private shows = (s: MixState): boolean => !!this.deps.project(s.projectId) && (!!s.off || !!s.doing || this.deps.on(s.projectId)); // doing: a merge that goes on ends first

  // Is this in the folder of a mix, also of one that is gone?
  holds(file: string): boolean {
    const root = mixesIn(this.deps.worktrees);
    return inside(path.resolve(file), root) || inside(real(file), real(root));
  }

  // An engine that died left the product or the setup of this project running: nothing is done in the folder before it is gone.
  left(projectId: Id, gone: Promise<unknown>): void {
    const mix = this.mixes.get(projectId);
    if (mix) void this.next(mix, () => gone).catch((err: unknown) => this.log('ending what still ran in the Switches folder', err));
  }

  does(project: Project, cmd: MixCommand): Promise<MixState | { text: string }> {
    const left = this.mixes.get(project.id);
    if (!this.deps.on(project.id) && !(left && (cmd.type === 'stop_mix' || (cmd.type === 'remove_mix' && left.folder)))) return Promise.reject(new Error('Switches is off for this project: turn it on in Settings first.'));
    const mix = this.of(project.id);
    switch (cmd.type) {
      case 'set_mix_command':
        return this.next(mix, () =>
          this.deps.trusted(project, async () => {
            this.runs.setCommand(project.id, cmd.command, { runs: cmd.runs ?? '', unclear: cmd.unclear === true });
            await this.readScripts(project, mix);
            this.changed(mix);
            return mix.state;
          }),
        );
      case 'start_mix':
        return this.start(project, cmd.runs === undefined ? undefined : { runs: cmd.runs, unclear: cmd.unclear === true });
      case 'stop_mix':
        return this.runs.stop(project.id, 'The user stopped it.').then(() => mix.state);
      case 'get_mix_output':
        return Promise.resolve({ text: this.runs.outputOf(project.id) });
      case 'get_mix':
        return this.get(project);
      case 'switch_mix':
        return this.switch(project, cmd.taskIds, cmd.on);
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
    if (!project || !mix?.folder || mix.asked || mix.state.doing || this.ended || !this.deps.on(projectId)) return;
    void this.next(mix, async () => {
      if (!mix.folder || this.ended) return;
      await this.deps.trusted(project, async () => {
        const tips = await this.tips(project);
        if (mix.next || tips !== mix.tips) await this.look(project, mix);
      });
    }).catch((err: unknown) => this.log('looking at the Switches folder', err));
  }

  // Those that fit go in one after the other, in the order of the list. The files are written once.
  private switch(project: Project, taskIds: readonly Id[], on: boolean): Promise<MixState> {
    return this.command(project, 'switch', async (mix) => {
      const ready = await this.ready(project, mix);
      const lies = mix.folder?.parts ?? [];
      const known = (id: Id) => ready.find((r) => r.part.taskId === id)?.part;
      const its = (on ? taskIds.map(known) : lies.filter((p) => taskIds.includes(p.taskId))).flatMap((p) => p ?? []);
      if (on && its.length < taskIds.length) throw new Error(`${taskIds.length > 1 ? 'One of these branches' : 'This branch'} has nothing committed that ${mix.state.base} does not have.`);
      if (!its.length) return;
      for (const p of its) if (!mix.order.includes(p.taskId)) mix.order.push(p.taskId);
      const moves = sorted(mix, its);
      const without = (parts: readonly Part[], ...gone: Part[]) => parts.filter((p) => !gone.some((g) => g.taskId === p.taskId));
      const stay = lies.filter((p) => known(p.taskId)); // the work of a closed task goes with the next change
      const base = mix.folder && without(stay, ...its).length ? mix.folder.base : await this.newestBase(project, mix);

      let now: Tried & { ok: true } | null = null;
      let parts = stay;
      const back: Mix['tried'] = {};
      const goes = async (wanted: Part[], of: Part): Promise<boolean> => {
        const tried = await this.fits(project, mix, base, wanted, on ? of : null);
        if (tried.ok) {
          now = tried;
          parts = wanted;
        } else back[of.taskId] = { commit: known(of.taskId)?.commit ?? of.commit, why: this.whyStays(tried, of, on) };
        return tried.ok;
      };
      if (on) for (const p of moves) await goes([...without(parts, p), p], p);
      else if (!(await goes(without(parts, ...moves), moves[0]!)) && moves.length > 1) {
        // Not all at once: one can keep another in, until that one is out as well.
        for (let left = moves, before = 0; left.length !== before; ) {
          before = left.length;
          for (const p of left) if (await goes(without(parts, p), p)) left = without(left, p);
        }
        for (const p of moves) if (!parts.some((x) => x.taskId === p.taskId)) delete back[p.taskId];
      }
      if (!now) return void Object.assign(mix.tried, back);
      const { commit } = now as Tried & { ok: true };
      const way = await this.put(project, mix, { base, commit, parts: sorted(mix, parts) });
      if (!way.length) mix.tried = back;
      else for (const p of moves) mix.tried[p.taskId] = { commit: known(p.taskId)?.commit ?? p.commit, why: { ...filesInWay(way), by: on ? 'on' : 'off' } };
    });
  }

  private update(project: Project): Promise<MixState> {
    return this.command(project, 'update', async (mix) => {
      if (!mix.folder) throw new Error(NOT_THERE);
      const ready = await this.ready(project, mix);
      const parts = mix.folder.parts.flatMap((p) => ready.find((r) => r.part.taskId === p.taskId)?.part ?? []);
      const base = await this.newestBase(project, mix);
      const tried = await this.fits(project, mix, base, parts, null);
      if (!tried.ok && tried.part) return void (mix.tried[tried.part.taskId] = { commit: tried.part.commit, why: { ...tried.why, by: 'update' } });
      const text = tried.ok ? inWay(await this.put(project, mix, { base, commit: tried.commit, parts: sorted(mix, parts) })) : tried.why.text;
      if (text) throw new Error(text);
      mix.tried = {};
    });
  }

  // Do these lie together on this base, and is their place in the folder free? its: the one that is asked about. Without it, it is
  // the first one that does not go in. Nothing is changed.
  private async fits(project: Project, mix: Mix, base: string, wanted: readonly Part[], its: Part | null): Promise<Tried> {
    this.assertNoProblem(await this.problem(project, mix));
    const { signal } = this.deps;
    const parts = sorted(mix, wanted);
    const joined = await join(project.repoPath, base, parts, signal);
    if ('files' in joined) {
      const part = its ?? joined.part;
      const others = its ? parts.filter((p) => p !== its) : parts.slice(0, parts.indexOf(part));
      return { ok: false, part, why: await whyNot(project.repoPath, { name: mix.state.base, commit: base }, others, part, (p) => sorted(mix, p), signal) };
    }
    const f = mix.folder;
    const way = f && f.commit !== joined.commit ? await inTheWay(f.path, f.commit, joined.commit) : [];
    signal.throwIfAborted();
    return way.length ? { ok: false, part: null, why: filesInWay(way) } : { ok: true, commit: joined.commit };
  }

  private whyStays({ part, why }: Tried & { ok: false }, of: Part, on: boolean): MixUnfit {
    if (on || !part) return { ...why, by: on ? 'on' : 'off' };
    return { ...why, others: [{ taskId: part.taskId, files: [] }, ...why.others], text: `Without it ${quoted(part)} does not fit any more: ${why.text}`, by: 'off' };
  }

  /* ---------- the product that runs there ---------- */

  // Something of the repository may run there now.
  private may = (project: Project): boolean => !this.ended && !!this.deps.project(project.id) && this.deps.on(project.id) && this.deps.trusts(project);

  // Ends what runs there, without git. What was on its way to start does not.
  async halt(projectId: Id, why: string): Promise<void> {
    const mix = this.mixes.get(projectId);
    if (mix) await Promise.all([this.runs.stop(projectId, why), this.endSetup(mix, why)]);
  }

  // saw: what he saw that the command runs, if that is another than he confirmed.
  private start(project: Project, saw?: Runs): Promise<MixState> {
    const turn = this.runs.turn(project.id);
    return this.command(project, 'start', async (mix) => {
      this.assertNoProblem(await this.problem(project, mix));
      this.runs.assertMayStart(project.id, await this.readScripts(project, mix), saw);
      if (!mix.folder) {
        const base = await this.newestBase(project, mix);
        await this.put(project, mix, { base, commit: base, parts: [] });
      }
      const f = mix.folder!;
      const command = project.setupCommand?.trim();
      if (command && !mix.setup) {
        const key = await setupKey(project.repoPath, f.commit, command);
        if (key !== f.setupKey || mix.state.setup?.is !== 'done') await this.startSetup(project, mix, command, key);
      }
      if (mix.setup) this.runs.waits(project.id, turn);
      else await this.runs.start(project.id, f.path, await this.liesNow(project, f), turn, () => this.may(project));
    });
  }

  // The setup is over: what waited for it starts.
  private goesOn(project: Project, mix: Mix): void {
    const waits = () => this.runs.state(project.id).is === 'waits';
    if (!waits()) return;
    const turn = this.runs.turn(project.id);
    void this.next(mix, () =>
      this.deps.trusted(project, async () => {
        if (waits() && !mix.setup && mix.folder) await this.runs.start(project.id, mix.folder.path, await this.liesNow(project, mix.folder), turn, () => this.may(project));
      }),
    ).catch((err: unknown) => {
      this.runs.notAfterSetup(project.id, `It was not started: ${reason(err)}`);
      this.log('starting the product in the Switches folder', err);
    });
  }

  // package.json as the product would find it now.
  private async readScripts(project: Project, mix: Mix): Promise<string | null> {
    let is: { text: string | null; files: string[] };
    if (mix.folder) is = readPackage(mix.folder.path);
    else {
      const commit = await commitOf(project.repoPath, (await baseOf(project)).baseRef);
      if (!commit) return null;
      if (mix.ofBase?.commit !== commit) {
        const [text, names] = await Promise.all([git(project.repoPath, ['cat-file', 'blob', `${commit}:package.json`]), git(project.repoPath, ['ls-tree', '--name-only', '-z', commit])]);
        mix.ofBase = { commit, text: text.ok ? text.raw : null, files: names.raw.split('\0') };
      }
      is = mix.ofBase;
    }
    this.runs.reads(project.id, is.text, is.files);
    return is.text;
  }

  private async tree(project: Project, commit: string): Promise<string> {
    const known = this.trees.get(commit);
    if (known) return known;
    const r = await git(project.repoPath, ['rev-parse', `${commit}^{tree}`]);
    if (!r.ok) throw new Error(`git could not read ${commit}:\n${tail(r.err)}`);
    this.trees.set(commit, r.out);
    return r.out;
  }

  private liesNow = async (project: Project, f: Folder): Promise<StartedWith> => ({ tree: await this.tree(project, f.commit), base: f.base, parts: f.parts });

  // How the files are others than those that the product was started with.
  private async since(project: Project, f: Folder): Promise<MixRun['since']> {
    const was = this.runs.startedWith(project.id);
    if (!was || (await this.tree(project, f.commit)) === was.tree) return null;
    const began = new Map(was.parts.map((p) => [p.taskId, p.commit]));
    const landed = await Promise.all(was.parts.map((p) => hasLanded(project.repoPath, { head: p.commit, base: f.base })));
    const out = was.parts.filter((p, i) => !landed[i] && !f.parts.some((x) => x.taskId === p.taskId));
    let base = f.base !== was.base;
    if (base) {
      // Another commit, but not other files, when it only took in what he had on.
      const same = await join(project.repoPath, f.base, was.parts.filter((_, i) => !landed[i]).map((p) => ({ ...p, name: '', branch: p.commit })), this.deps.signal);
      base = !('commit' in same) || (await this.tree(project, same.commit)) !== was.tree;
    }
    return {
      in: f.parts.filter((p) => !began.has(p.taskId)).map((p) => p.taskId),
      out: out.map((p) => p.taskId),
      newer: f.parts.filter((p) => began.has(p.taskId) && began.get(p.taskId) !== p.commit).map((p) => p.taskId),
      base,
    };
  }

  private putBack(project: Project, files: readonly string[]): Promise<MixState> {
    return this.command(project, 'put_back', async (mix) => {
      if (!mix.folder) throw new Error(NOT_THERE);
      this.assertNoProblem(await this.problem(project, mix));
      if (!mix.folder) throw new Error(NOT_THERE);
      const changed = await changedIn(mix.folder.path);
      if (changed.some((f) => !files.includes(f))) throw new Error('Other files have changed in the folder since the page showed them. Look at them again.');
      if (!changed.length) return;
      const stands = await instead(mix.folder.path, changed);
      if (stands.length) throw new Error(`Something else stands there in place of files of the repository, and would be lost: ${inFiles(stands)}. Move it away first.`);
      const r = await git(mix.folder.path, [...(await onlyHere(mix.folder.path)), 'restore', '--source=HEAD', '--staged', '--worktree', '--pathspec-from-file=-', '--pathspec-file-nul'], { limitMs: GIT_LIMITS.write, env: { GIT_LITERAL_PATHSPECS: '1' }, input: changed.join('\0') });
      if (!r.ok) throw new Error(`git did not put the files back:\n${tail(r.err)}`);
    });
  }

  // One after the other, as the user would press it on each task. commit: what he has seen in the folder; nothing else is merged.
  private merge(project: Project, commit: string): Promise<MixState> {
    const going = this.of(project.id);
    if (going.state.doing) return this.command(project, 'merge', async () => {}); // it says why not
    const merging: NonNullable<Mix['merging']> = { stop: new AbortController(), now: null, over: Promise.resolve() };
    const cancelled = () => merging.stop.signal.aborted;
    going.merging = merging;
    const run = this.command(project, 'merge', async (mix) => {
      if (!mix.folder) throw new Error(NOT_THERE);
      this.assertNoProblem(await this.problem(project, mix));
      if (!mix.folder) throw new Error(NOT_THERE);
      const changedSince = () => new Error('Something else lies in the folder than the page showed, so nothing was merged. Look at it again.');
      if (mix.folder.commit !== commit) throw changedSince();
      const ready = await this.ready(project, mix);
      const parts = mix.folder.parts.filter((p) => ready.some((r) => r.part.taskId === p.taskId));
      if (!parts.length) throw new Error('No branch is on.');
      const { way, base } = mix.state;
      // One of two goes nowhere before the user has kept one. Then none of them goes, so that no part of it is merged.
      const twin = parts.map((p) => ready.find((r) => r.part.taskId === p.taskId)!).find((r) => r.task.pair && r.state.step !== 'pushed');
      if (twin) throw new Error(`${quoted(twin.task)} is one of two. Keep one before you ${way} what is on.`);
      const { baseRef } = await baseOf(project);
      let at = await this.newestBase(project, mix);
      // Where the app merges, what comes out must be what he saw. With a remote the merge is done there, later.
      if (way === 'merge' && at !== mix.folder.base) throw new Error(`${base} went on since the folder was put together, so nothing was merged. Update first, and look at it again.`);
      const [gone] = way === 'merge' ? await this.goneFrom(project, mix, ready) : [];
      if (gone) throw new Error(`The work of ${quoted(gone)}, which has left the list, still lies in the folder, so nothing was merged. Update first, and look at it again.`);
      const done: Id[] = [];
      const ended = (stopped: { taskId: Id; why: string } | null) => (mix.state.merged = { at: this.deps.now(), way, done, stopped });
      const newer = parts.find((p) => ready.find((r) => r.part.taskId === p.taskId)!.part.commit !== p.commit);
      if (newer) return void ended({ taskId: newer.taskId, why: `${newer.branch} has newer commits than the folder, so nothing was ${WENT[way]}. Update first, and look at it again.` });
      let seen = true; // the base is what he saw, with those that went
      for (const part of parts) {
        if (cancelled()) return void ended({ taskId: part.taskId, why: CANCELLED });
        merging.now = part.taskId;
        const why = seen ? await this.goes(project, part, way, at, base, cancelled) : wentOn(base);
        merging.now = null;
        if (why !== null) return void ended({ taskId: part.taskId, why: cancelled() ? CANCELLED : why });
        done.push(part.taskId);
        ended(null);
        this.changed(mix);
        if (way !== 'merge') continue;
        const now = await commitOf(project.repoPath, baseRef);
        const parents = (await git(project.repoPath, ['rev-parse', `${now}^@`])).out;
        seen = [at, part.commit].includes(now) || parents === `${at}\n${part.commit}`;
        at = now;
      }
    }).finally(() => void (going.merging === merging && (going.merging = null))); // another one can have begun
    merging.over = run.catch(() => {});
    return run;
  }

  // The user cancels the merge or push of a task that is on, while all that is on goes: then all of it ends. What went before stays,
  // and nothing goes after the answer. False: no such run goes.
  async cancels(task: Task): Promise<boolean> {
    const mix = this.mixes.get(task.projectId);
    const merging = mix?.merging;
    if (!merging || !mix.folder?.parts.some((p) => p.taskId === task.id)) return false;
    merging.stop.abort();
    if (merging.now) this.deps.endLanding(merging.now);
    await merging.over;
    return true;
  }

  // loses: what he saw that would be lost, and may be.
  private remove(project: Project, loses: readonly string[] = []): Promise<MixState> {
    return this.command(project, 'remove', async (mix) => void (await this.takeAway(project, mix, loses))).finally(() => {
      const mix = this.mixes.get(project.id);
      if (mix && !this.deps.on(project.id)) this.staysOff(mix, null);
    });
  }

  // The project leaves the app: its mix goes too, unless something would be lost with it. Then it waits for the project to come back.
  async leave(project: Project): Promise<void> {
    const mix = this.mixes.get(project.id);
    if (!mix) return;
    const halted = this.halt(project.id, 'The project was removed from the app.');
    try {
      // Its trust ends now, so git is let in at once and not when the queue comes to it. A folder can be on its way there.
      await this.deps.inRepo(project, () =>
        this.next(mix, async () => {
          await halted;
          if (await this.clear(project, mix)) this.mixes.delete(project.id);
          else this.deps.log(`the Switches folder of project ${project.id.slice(0, 8)} stays: files in it would be lost`);
          this.keep();
        }),
      );
    } catch (err) {
      this.log('taking the Switches folder away with its project', err);
      await halted;
    }
  }

  // Its folder goes, if nothing is lost with it.
  private async clear(project: Project, mix: Mix): Promise<boolean> {
    mix.state.problem = await this.problem(project, mix);
    return !mix.state.problem && this.takeAway(project, mix, []); // not as the app left it: more could be lost than it can say
  }

  // The user turned it on or off for this project. A folder that would take files along stays, and is there when it is on again.
  async turned(project: Project): Promise<void> {
    const { id } = project;
    const mix = this.mixes.get(id);
    if (!mix) return;
    if (!this.deps.on(id)) {
      let problem: string | null = null;
      const halted = this.halt(id, 'Switches was turned off.');
      if (!mix.state.off) {
        // Also when there is no folder: one can be on its way.
        await this.deps
          .inRepo(project, () => this.next(mix, async () => void (await halted, this.deps.on(id) || !mix.folder || (await this.clear(project, mix)))))
          .catch((err: unknown) => {
            problem = reason(err);
            this.log('taking the Switches folder away', err);
          });
      }
      await Promise.all([halted, mix.queue]); // without his trust git is not let in, but what it was at goes on
      if (this.ended || this.mixes.get(id) !== mix) return;
      if (!this.deps.on(id)) return this.staysOff(mix, problem);
    }
    delete mix.state.off;
    this.said.delete(id);
    this.changed(mix);
  }

  // It is off: what is left of it, for the window.
  private staysOff(mix: Mix, problem: string | null): void {
    const id = mix.state.projectId;
    if (mix.folder) {
      Object.assign(mix.state, { off: true, folder: mix.folder.path }, problem && { problem });
      return this.changed(mix);
    }
    this.mixes.delete(id);
    this.said.delete(id);
    this.keep();
    this.deps.gone(id);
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
      const state: MixState = { projectId, at: null, way: 'merge', base: '', folder: null, commit: null, baseAt: null, tasks: [], baseNewer: false, gone: [], changed: [], notes: [], problem: null, doing: null, setup: null, merged: null, loses: [], ran: false };
      mix = { state, folder: null, next: null, order: [], tried: {}, merging: null, setup: null, queue: Promise.resolve(), asked: null, followed: '', tips: '', listedAt: 0, ofBase: null };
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
    if (mix.state.doing) return Promise.reject(new Error('The app is still at work on the folder. Try again in a moment.'));
    mix.state = { ...mix.state, doing };
    return this.next(mix, () =>
      this.deps.inRepo(project, async () => {
        if (doing !== 'put_back') mix.state.loses = [];
        if (['switch', 'update', 'merge'].includes(doing)) mix.state.merged = null;
        this.changed(mix);
        try {
          await run(mix);
        } finally {
          mix.state.doing = null;
          // The answer says what is there now, also after a command that failed.
          await this.look(project, mix).catch((err: unknown) => this.log('looking at the Switches folder', err));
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
    if (this.ended) return;
    this.keep();
    if (this.said.get(mix.state.projectId) === text || !this.shows(mix.state)) return;
    this.said.set(mix.state.projectId, text);
    this.deps.emit(JSON.parse(text) as MixState);
  }

  private kept = '';
  private keep(): void {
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
    // Not copied again by itself: he can have put one of these files there by hand.
    if (!f.made) return 'The app ended while it made the folder. Take it away and switch the branches on again.';
    if (own.branch === null && own.head === f.commit) return null;
    const is = own.branch ? `The branch ${own.branch}` : `Another commit (${own.head.slice(0, 7)})`;
    return `${is} is checked out in the folder. Keep what you need of it${own.branch ? '' : ` on a branch (\`git branch <name> ${own.head.slice(0, 7)}\`)`}, then take the folder away and switch the branches on again.`;
  }

  private assertNoProblem(problem: string | null): void {
    if (problem) throw new Error(problem);
  }

  // One question to git: another answer when the base or a task went on, or when another task is open.
  private async tips(project: Project): Promise<string> {
    const { baseRef } = await baseOf(project);
    const r = await git(project.repoPath, ['for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads', baseRef]);
    const at = new Map(r.out.split('\n').map((l) => l.split(' ') as [string, string]));
    return [at.get(baseRef), ...this.deps.tasks(project).map((t) => `${t.id} ${at.get(`refs/heads/${t.branch}`)}`).sort()].join('\n');
  }

  // Reads all of it anew.
  private async look(project: Project, mix: Mix): Promise<MixState> {
    const { remote, base } = await baseOf(project);
    Object.assign(mix.state, { way: remote ? 'push' : 'merge', base });
    if (this.deps.on(project.id)) delete mix.state.off;
    let problem = await this.problem(project, mix);
    const tips = await this.tips(project);
    const ready = await this.ready(project, mix);
    const newest = await commitOf(project.repoPath, (await baseOf(project)).baseRef);
    if (!newest) problem ??= `There is no branch ${base} here. Bring it back first.`;
    const lies = mix.folder?.parts ?? [];
    const tasks = ready.map((r) => this.stateOf(r, lies.find((p) => p.taskId === r.part.taskId), base, mix));
    const gone = await this.goneFrom(project, mix, ready);
    if (mix.folder && !problem && !gone.length && newest !== mix.folder.base) await this.followBase(project, mix, newest, ready);
    await this.readScripts(project, mix);
    Object.assign(mix.state, {
      at: this.deps.now(),
      folder: mix.folder?.path ?? null,
      commit: mix.folder?.commit ?? null,
      baseAt: mix.folder?.baseAt ?? null,
      tasks,
      baseNewer: !!mix.folder && !!newest && newest !== mix.folder.base,
      gone: gone.map(({ taskId, name }) => ({ taskId, name })),
      changed: mix.folder && !problem ? await changedIn(mix.folder.path) : [],
      problem,
      ran: !!mix.folder && mix.folder.ran.includes(await this.tree(project, mix.folder.commit)),
      setup: project.setupCommand?.trim() || mix.setup ? mix.state.setup : null,
    });
    mix.tips = tips;
    this.changed(mix);
    return mix.state;
  }

  // What lies in the folder of tasks that left the list, and is not in the base either.
  private async goneFrom(project: Project, mix: Mix, ready: readonly Ready[]): Promise<Part[]> {
    const base = await commitOf(project.repoPath, (await baseOf(project)).baseRef);
    const gone: Part[] = [];
    for (const p of mix.folder?.parts ?? []) if (!ready.some((r) => r.part.taskId === p.taskId) && base && !(await hasLanded(project.repoPath, { head: p.commit, base }))) gone.push(p);
    return gone;
  }

  private stateOf({ task, part, state }: Ready, lies: Part | undefined, base: string, mix: Mix): MixTask {
    const conflicts = state.unfinished ? [] : state.conflicts; // foreseen with the newest base
    const tried = mix.tried[task.id];
    const waits = waitsFor(state, base, this.deps.chatName);
    const twin = !!lies && !!task.pair && state.step !== 'pushed'; // merge() refuses all because of it
    return {
      taskId: task.id,
      on: !!lies,
      is: !twin && (state.step === 'ready' || state.step === 'pushed') ? state.step : 'not_ready',
      waits: twin ? 'it is one of two: keep one first' : waits,
      files: twin ? [] : state.step === 'conflict' ? state.conflicts : (state.blocker?.items ?? []),
      commit: lies?.commit ?? null,
      newer: !lies ? null : lies.commit !== part.commit ? 'commits' : waits !== null && (this.deps.busy(task) || state.blocker?.ask === 'commit') ? 'open' : null,
      unfit: tried?.commit === part.commit ? tried.why : conflicts.length && !lies ? { with: 'base', others: [], files: conflicts, text: `It conflicts with ${base} in ${conflicts.join(', ')}.`, by: 'on' } : null,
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
    mix.next = { base, baseAt: this.deps.now(), commit: joined.commit, parts };
    this.keep();
    if ((await git(f.path, ['update-ref', '--no-deref', '-m', 'mix: the base went on', 'HEAD', joined.commit, f.commit])).ok) Object.assign(f, mix.next);
    mix.next = null;
    this.runs.filesAre(project.id, await this.since(project, f)); // one that was merged is no task that came in any more
  }

  /* ---------- the folder ---------- */

  // Puts this commit into the folder, or makes it, and starts the setup when it has to run. Returns what stands in the way: then
  // nothing was changed.
  private async put(project: Project, mix: Mix, wanted: Omit<Lies, 'baseAt'>): Promise<string[]> {
    const repo = project.repoPath;
    const f = mix.folder;
    const now: Lies = { ...wanted, baseAt: f?.base === wanted.base ? f.baseAt : this.deps.now() };
    const command = project.setupCommand?.trim();
    const key = command ? await setupKey(repo, now.commit, command) : null;
    // One that installs something else ends first, so that it does not read files of both.
    const endsOther = async (): Promise<boolean> => {
      if (!mix.setup || mix.setup.key === key) return false;
      await this.endSetup(mix, 'Other files went into the folder.');
      return true;
    };
    const runs = !!command && !!key && mix.setup?.key !== key && (key !== f?.setupKey || mix.state.setup?.is !== 'done');
    // Kept before the files change: an engine that ends now must not say later that it ran for them.
    const notYet = () => {
      if (runs) mix.state.setup = { command: command!, is: 'failed', at: this.deps.now(), text: 'It has not run for the files that are there now.' };
    };
    if (!f) {
      const made = await makeMixFolder({ repoPath: repo, projectName: project.name, commit: now.commit, root: this.deps.worktrees, signal: this.deps.signal });
      mix.folder = { path: made, setupKey: null, made: false, ran: [], ...now };
      notYet();
      this.keep(); // first of all: nobody else would know of it
      const said = await copyIntoWorktree(repo, made, project.copyFiles, this.deps.signal);
      mix.state.notes = said.filter((l) => l.level === 'warning').map((l) => l.text);
      if (this.ended || this.deps.signal.aborted) throw new Error('The app is closing.'); // the copy may have been cut short
      mix.folder.made = true;
      this.keep();
    } else if (f.commit !== now.commit) {
      let ended = false;
      const way = await moveFolder(f.path, f.commit, now.commit, async () => {
        ended = await endsOther();
        if (this.ended) throw new Error('The app is closing.');
        mix.next = now;
        notYet();
        if (runs) f.setupKey = null;
        this.keep();
        return ended;
      });
      mix.next = null;
      if (way.length) {
        if (ended && command) await this.startSetup(project, mix, command, await setupKey(repo, f.commit, command)); // for the files that stay
        return way;
      }
      Object.assign(f, now);
      this.runs.filesAre(project.id, await this.since(project, f));
    } else {
      await endsOther();
      Object.assign(f, now);
    }
    if (runs) await this.startSetup(project, mix, command, key);
    if (!mix.setup) this.goesOn(project, mix); // the one that it waited for was ended, and none is needed any more
    return [];
  }

  // The product ends before it, and starts again after it.
  private async startSetup(project: Project, mix: Mix, command: string, key: string): Promise<void> {
    if (this.runs.startedWith(project.id)) {
      const [turn, wanted] = [this.runs.turn(project.id), this.runs.isWanted(project.id)];
      await this.runs.makeRoom(project.id, 'The setup command runs first.');
      if (wanted) this.runs.waits(project.id, turn);
    }
    if (!this.may(project)) return;
    const folder = mix.folder!;
    folder.setupKey = null;
    mix.state.setup = { command, is: 'running', at: this.deps.now(), text: '' };
    const run = runSetup(command, folder.path);
    const setup = { run, key, over: Promise.resolve(), ended: false };
    mix.setup = setup;
    this.deps.remember(project.id, run.pid, () => mix.setup === setup);
    this.changed(mix);
    setup.over = Promise.all([run.done, run.gone]).then(
      ([{ ok, text }]) => {
        mix.setup = null;
        this.deps.forget(run.pid);
        if (ok) folder.setupKey = key;
        mix.state.setup = { command, is: ok ? 'done' : 'failed', at: this.deps.now(), text: stripVTControlCharacters(text) };
        this.changed(mix);
        if (setup.ended) return; // what comes next says how the product goes on
        if (ok) this.goesOn(project, mix);
        else this.runs.notAfterSetup(project.id, 'The setup command failed, so it was not started.');
        if (this.deps.project(project.id) && this.deps.on(project.id) && !this.ended) void this.get(project).catch((err: unknown) => this.log('looking at the Switches folder', err)); // it may have changed files of the repository
      },
      (err: unknown) => this.log('the setup in the Switches folder', err),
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
    Object.assign(mix, { folder: null, next: null, tried: {}, listedAt: 0 });
    Object.assign(mix.state, { setup: null, notes: [], loses: [] });
  }

  // True when the folder is gone. Else mix.state.loses says what keeps it.
  private async takeAway(project: Project, mix: Mix, agreed: readonly string[]): Promise<boolean> {
    const f = mix.folder;
    if (!f) return true;
    // Looked at twice: what runs there goes on when the folder stays, and may write until it has ended.
    if (!(await this.losesOnly(project, mix, f, agreed, false))) return false;
    await this.runs.stop(project.id, 'The folder was taken away.');
    await this.endSetup(mix, 'the folder was taken away.');
    if (!(await this.losesOnly(project, mix, f, agreed, true))) return false;
    if (!mix.folder) return true; // it was gone already
    const r = await git(project.repoPath, ['worktree', 'remove', '--force', f.path], { limitMs: GIT_LIMITS.write });
    const still = !r.ok && (await listWorktrees(project.repoPath)).some((w) => w.path === real(f.path));
    if (still) throw new Error(`git did not take the folder at ${f.path} away:\n${tail(r.err)}`);
    this.forget(mix);
    if (existsSync(f.path)) mix.state.notes = [`git let go of the folder, but files are still in ${f.path}: a program may have been writing there. Look at them, and delete the folder.`];
    return true;
  }

  // Would no more be lost with the folder than the user agreed to? since: also nothing that was written after he saw the list.
  private async losesOnly(project: Project, mix: Mix, f: Folder, agreed: readonly string[], since: boolean): Promise<boolean> {
    const problem = await this.problem(project, mix);
    if (!mix.folder) return true;
    const own = (await listWorktrees(project.repoPath)).find((w) => w.path === real(f.path));
    if (!own || problem?.includes('index.lock')) throw new Error(problem ?? `git does not know the folder at ${f.path}.`);
    const listedAt = Date.now();
    const files = await unsavedFiles(f.path, [], readCopies(f.path), GIT_LIMITS.write, project.repoPath);
    if (typeof files === 'string') throw new Error(`git could not read the folder at ${f.path}: ${files}`);
    const others = (await outOfReach(f.path)).map((m) => `${m} (another repository: the app did not look in it)`);
    const loses = [...files.changed, ...files.hidden, ...files.ignored, ...others];
    // A commit that somebody made there, and that no branch has.
    if (own.branch === null && own.head !== f.commit && !(await git(project.repoPath, ['for-each-ref', '--count=1', '--contains', own.head])).out) loses.unshift(`commit ${own.head.slice(0, 7)}`);
    const late = writtenSince(f.path, files.ignored, [], mix.listedAt); // git names an ignored folder once, whatever comes into it
    if (loses.every((l) => agreed.includes(l)) && !(since && late.length)) return true;
    // Those that he did not see stand by name beside their folder.
    mix.state.loses = [...new Set([...loses, ...(mix.listedAt ? late : [])])];
    mix.listedAt = listedAt;
    return false;
  }

  /* ---------- merging ---------- */

  // Merges or pushes this part. Null: it is in the base, or on the remote. Else why not.
  private async goes(project: Project, part: Part, way: MergeState['way'], base: string, baseName: string, cancelled: () => boolean): Promise<string | null> {
    const task = this.deps.tasks(project).find((t) => t.id === part.taskId);
    if (!task) return 'The branch is not open any more.';
    const why = (s: MergeState): string | null => {
      if (s.at.head !== part.commit) return `${part.branch} has newer commits than the folder. Update first, and look at it again.`;
      if (way === 'merge' && s.at.base !== base) return wentOn(baseName);
      return waitsFor(s, baseName, this.deps.chatName);
    };
    try {
      const state = await this.deps.look(task);
      if (way === 'push' && state.step === 'pushed' && state.at.head === part.commit) return null;
      const not = why(state);
      if (not !== null) return not;
      if (cancelled()) return CANCELLED; // from here on endLanding ends it
      const after = await this.deps.land(task, { head: part.commit, base: state.at.base }, way);
      if (way === 'push' ? after.step === 'pushed' : await holds(project.repoPath, `refs/heads/${task.baseBranch}`, part.commit)) return null;
      return why(after) ?? `It was not ${WENT[way]}: the log of the branch says why.`;
    } catch (err) {
      return reason(err);
    }
  }
}

const wentOn = (base: string) => `${base} went on meanwhile. Update first, and look at it again.`;
const WENT = { merge: 'merged', push: 'pushed' };

// Why the app does not call it ready, or null.
export function waitsFor(state: MergeState, base: string, chatName: (id: Id) => string): string | null {
  if (state.step === 'blocked') return state.blocker!.text;
  if (state.step === 'waits') return `${list([...new Set(state.waitsFor.map((l) => `"${chatName(l.chatId)}"`))])} ${state.waitsFor.length > 1 ? 'are' : 'is'} still at it`;
  if (state.step === 'conflict') return state.unfinished ? `a merge of ${base} is not finished in its worktree` : `it conflicts with ${base}`;
  return null;
}

// What stands where files of the repository were, and is none of them: git would delete it to put them back.
async function instead(folder: string, files: readonly string[]): Promise<string[]> {
  const found = new Set<string>();
  const inFolder = (rel: string): void => {
    for (const name of readdirSync(path.join(folder, rel))) {
      const file = `${rel}/${name}`;
      if (onDisk(path.join(folder, file))?.isDirectory()) inFolder(file);
      else found.add(file);
    }
  };
  const folders: string[] = [];
  for (const file of files) {
    const parts = file.split('/').slice(0, -1);
    const parent = parts.map((_, i) => parts.slice(0, i + 1).join('/')).find((p) => onDisk(path.join(folder, p))?.isDirectory() === false);
    if (parent) found.add(parent);
    else if (onDisk(path.join(folder, file))?.isDirectory()) folders.push(file);
  }
  if (folders.length) {
    const r = await git(folder, ['ls-tree', '-r', '-z', '--full-tree', 'HEAD'], { limitMs: GIT_LIMITS.write });
    const submodules = new Set(r.raw.split('\0').flatMap((l) => (l.startsWith('160000 ') ? [l.slice(l.indexOf('\t') + 1)] : [])));
    for (const f of folders) if (!submodules.has(f)) inFolder(f);
  }
  return [...found].sort();
}

// The files of the repository that are not as the commit has them.
async function changedIn(folder: string): Promise<string[]> {
  const r = await (await lookInto(folder, { limitMs: GIT_LIMITS.write }))(['status', '--porcelain', '-z', '--no-renames', '--untracked-files=no']);
  if (!r.ok) throw new Error(`git could not read the folder at ${folder}:\n${tail(r.err)}`);
  return r.raw.split('\0').filter(Boolean).map((l) => l.slice(3)).sort();
}
