// Brings a task's branch into its base. Three rules: the chats go on, the base only ever moves by fast-forward, and
// every real merge happens in the task worktree. Without a remote the app merges; with one it pushes the task branch,
// and the merge is done there. Where a branch stands is read from git each time, so it is right after a crash too.

import { existsSync, lstatSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CoderJob, MergeState } from '../shared/protocol.js';
import { GIT_LIMITS, git, hasRef, inProgress, inside, listWorktrees, ownGitDir, quietSsh, readCopies, real, remoteOf, some, unsavedFiles, withoutLogins, type GitLimits } from './worktrees.js';

export interface TaskBranch {
  repoPath: string;
  worktreePath: string;
  branch: string;
  baseBranch: string;
  codeWorktreePath: string | null;
}

export interface MergeOptions {
  limits?: Partial<GitLimits>;
  signal?: AbortSignal; // the user's Cancel, or the app closing
}

const names = (raw: string) => raw.split('\0').filter(Boolean);
// What git, or a hook it ran, said last.
const tail = (said: string) =>
  said
    .split('\n')
    .filter((l) => l.trim() && !l.startsWith('hint:'))
    .slice(-6)
    .join('\n');

const commitOf = async (repo: string, ref: string) => (await git(repo, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`])).out;
const holds = async (repo: string, ref: string, commit: string) => (await git(repo, ['merge-base', '--is-ancestor', '--end-of-options', commit, ref])).ok;

// What a merge of two commits gives, without touching anything: its tree, and the files in conflict. A git before 2.38
// cannot say (tree null): then the merge itself shows it.
async function foresee(repo: string, ours: string, theirs: string): Promise<{ tree: string | null; conflicts: string[] }> {
  const r = await git(repo, ['merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', ours, theirs], { limitMs: GIT_LIMITS.write });
  const [tree, ...conflicts] = names(r.raw);
  return tree && /^[0-9a-f]{40,}$/.test(tree) ? { tree, conflicts: r.ok ? [] : [...new Set(conflicts)] } : { tree: null, conflicts: [] };
}

// The files in the checkout `dir` that going from one commit to another would have to overwrite: changed ones, and ones
// git does not track or ignores (a merge replaces an ignored file without a word).
async function inTheWay(dir: string, from: string, to: string): Promise<string[]> {
  const diff = async (filter: string) => names((await git(dir, ['diff', '--name-only', '--no-renames', '-z', `--diff-filter=${filter}`, from, to])).raw);
  const touched = new Set(await diff('AMDT'));
  const status = await git(dir, ['status', '--porcelain', '-z', '--no-renames', '--untracked-files=no'], { limitMs: GIT_LIMITS.write });
  const way = new Set(names(status.raw).map((l) => l.slice(3)).filter((f) => touched.has(f)));
  // What goes away with the merge is in nobody's way: a folder that becomes a file, or a name in other case.
  const gone = (await diff('D')).map((f) => f.toLowerCase());
  const leaves = (f: string) => gone.some((g) => g === f.toLowerCase() || g.startsWith(`${f.toLowerCase()}/`));
  for (const file of await diff('A')) {
    const parts = file.split('/');
    // The file itself, or a file where one of its folders has to be.
    const hit = parts
      .map((_, i) => parts.slice(0, i + 1).join('/'))
      .find((p) => {
        const s = lstatSync(path.join(dir, p), { throwIfNoEntry: false });
        return s && (p === file || !s.isDirectory());
      });
    if (hit && !leaves(hit)) way.add(hit);
  }
  return [...way].sort();
}

// The page that compares the branch with its base on GitHub, where a pull request starts; null for any other host.
export function compareLink(remoteUrl: string, base: string, branch: string): string | null {
  const m = /^(?:(?:https?|ssh|git):\/\/(?:[^\s/]*@)?|(?:[^\s/@]+@)?)(?:www\.|ssh\.)?github\.com(?::\d+\/|[:/])\/?([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(remoteUrl);
  if (!m) return null;
  const enc = (s: string) => s.split('/').map(encodeURIComponent).join('/');
  return `https://github.com/${enc(m[1]!)}/${enc(m[2]!)}/compare/${enc(base)}...${enc(branch)}?expand=1`;
}

// Where the branch stands. Reads only, and asks no remote.
export async function mergeState(t: TaskBranch): Promise<MergeState> {
  const repo = t.repoPath;
  const remote = await remoteOf(repo, t.baseBranch);
  const base = remote ? `${remote}/${t.baseBranch}` : t.baseBranch;
  const baseRef = remote ? `refs/remotes/${base}` : `refs/heads/${base}`;
  const state: MergeState = { way: remote ? 'push' : 'merge', branch: t.branch, base, step: 'ready', commits: 0, behind: false, conflicts: [], unfinished: false, blocker: null, link: null, running: null };
  const blocked = (text: string, items: string[], fix: string, ask: CoderJob | null = null): MergeState => ({ ...state, step: 'blocked', blocker: { text, items: some(items), fix, ask } });
  const all = await listWorktrees(repo);
  const own = all.find((w) => w.path === real(t.worktreePath));
  if (!own || !existsSync(own.path)) return blocked(`git does not know the worktree at ${t.worktreePath}`, [], `If the repository was moved, run \`git worktree repair ${t.worktreePath}\` in it.`);
  if (!(await hasRef(repo, baseRef))) return blocked(`there is no branch ${base}`, [], remote ? `Push ${t.baseBranch} to ${remote} first.` : 'Bring it back first.');
  const { head } = own;
  const checkout = remote ? undefined : all.find((w) => w.branch === t.baseBranch && existsSync(w.path));
  // A git that outlived the engine, or one of the user's own: what the files look like now says nothing.
  for (const w of [own, ...(checkout ? [checkout] : [])]) {
    const lock = path.join(ownGitDir(w.path) ?? w.path, 'index.lock');
    if (existsSync(lock)) return blocked(`git is at work in ${w.path}`, [], `Check again in a moment. If no git runs there, one was cut short: delete ${lock}.`);
  }

  const tracking = `refs/remotes/${remote}/${t.branch}`;
  const there = remote ? await commitOf(repo, tracking) : '';
  if (there) state.link = compareLink((await git(repo, ['remote', 'get-url', '--push', remote!])).out.split('\n')[0]!, t.baseBranch, t.branch);
  state.behind = !(await holds(repo, head, baseRef));
  state.commits = Number((await git(repo, ['rev-list', '--count', head, '--not', ...(remote ? [`--remotes=${remote}`] : [baseRef])])).out) || 0;

  const doing = inProgress(own.path);
  if (doing === 'merge') {
    state.conflicts = some(names((await git(own.path, ['diff', '--name-only', '--diff-filter=U', '-z'])).raw));
    return { ...state, step: 'conflict', unfinished: true };
  }
  if (doing) return blocked(`a ${doing} is not finished in the worktree`, [], `Finish it in ${own.path}, or ask the coder to.`);
  if (own.branch !== t.branch) return blocked(`the worktree is on ${own.branch ?? 'no branch'}, not on ${t.branch}`, [], `The work has to be committed on ${t.branch}.`, 'commit');
  const code = t.codeWorktreePath ? all.find((w) => w.path === real(t.codeWorktreePath!)) : undefined;
  if (code && code !== own && !(await holds(repo, head, code.head))) {
    return blocked(`the code is on ${code.branch ?? code.head.slice(0, 7)} in ${code.path}, not on ${t.branch}`, [], `The work has to be committed on ${t.branch}.`, 'commit');
  }
  const nested = all.map((w) => w.path).filter((p) => p !== own.path && inside(p, own.path));
  const files = await unsavedFiles(own.path, nested, readCopies(own.path), GIT_LIMITS.write);
  if (typeof files === 'string') return blocked(`git could not read the worktree: ${files}`, [], `Run \`git status\` in ${own.path} to see why.`);
  const unsaved = [...files.changed, ...files.hidden];
  if (unsaved.length) return blocked('the worktree has uncommitted changes', unsaved, 'They have to be committed first.', 'commit');

  if (await holds(repo, baseRef, head)) {
    const first = (await git(repo, ['log', '-g', '--format=%H', `refs/heads/${t.branch}`])).out.split('\n').at(-1);
    return { ...state, step: head === first ? 'empty' : 'landed' };
  }
  const merged = state.behind ? await foresee(repo, head, baseRef) : { tree: null, conflicts: [] };
  state.conflicts = some(merged.conflicts);
  // Squashed or picked by hand: the merge would bring nothing new.
  if (merged.tree && !merged.conflicts.length && merged.tree === (await git(repo, ['rev-parse', `${baseRef}^{tree}`])).out) return { ...state, step: 'landed' };

  if (remote) {
    if (!there || (there !== head && (await holds(repo, head, there)))) return state;
    if (there === head) return { ...state, step: 'pushed' };
    return blocked(`${t.branch} on ${remote} has commits that are not here`, [], 'They have to be merged into the task first.', 'pull');
  }
  if (state.conflicts.length) return { ...state, step: 'conflict' };
  const result = merged.tree ?? head;
  if (merged.tree) {
    const way = await inTheWay(own.path, head, result);
    if (way.length) return blocked(`the worktree has files in the way of ${base}`, way, `Move them away in ${own.path}.`);
  }
  if (checkout) {
    const way = await inTheWay(checkout.path, baseRef, result);
    if (way.length) return blocked(`files in your checkout of ${base} are in the way`, way, `Commit or move them in ${checkout.path}. Nothing was changed.`);
  }
  return state;
}

// Moves the base to the task's branch. When the base went on, it is merged into the task worktree first. Throws with
// the reason when the base did not move; it is never left in between. Call it only in the state "ready".
export async function mergeTask(t: TaskBranch, { limits, signal }: MergeOptions = {}): Promise<void> {
  const repo = t.repoPath;
  const { write } = { ...GIT_LIMITS, ...limits };
  const baseRef = `refs/heads/${t.baseBranch}`;
  if (!(await holds(repo, `refs/heads/${t.branch}`, baseRef))) await mergeBase(t, real(t.worktreePath), write, signal);
  signal?.throwIfAborted();
  const target = await commitOf(repo, `refs/heads/${t.branch}`);
  const moved = async () => !!target && (await holds(repo, baseRef, target));
  const checkout = (await listWorktrees(repo)).find((w) => w.branch === t.baseBranch);
  // In a checkout nothing may cut it short from here on: not Cancel, not a quit, not a crash of the engine, and the time
  // limit only once the base has moved (a slow post-merge hook). Ended half-way it would leave the user's files in between.
  const r = checkout
    ? await git(checkout.path, ['-c', 'core.quotePath=false', 'merge', '--quiet', '--ff-only', '--no-overwrite-ignore', '--no-squash', '--no-autostash', target], { limitMs: write, outlive: true, mayEnd: moved })
    : await git(repo, ['fetch', '--quiet', '--no-tags', '--no-prune', '--no-write-fetch-head', '--no-recurse-submodules', '.', `refs/heads/${t.branch}:${baseRef}`], { limitMs: write, outlive: true });
  if (await moved()) return;
  if (!(await holds(repo, target, baseRef))) throw new Error(`${t.baseBranch} moved on meanwhile and was not changed. Press Merge again.`);
  throw new Error(`git did not move ${t.baseBranch}, and nothing in it was changed:\n${tail(r.err)}`);
}

async function mergeBase(t: TaskBranch, wt: string, limitMs: number, signal?: AbortSignal): Promise<void> {
  const head = await commitOf(wt, 'HEAD');
  const baseRef = `refs/heads/${t.baseBranch}`;
  const { tree } = await foresee(t.repoPath, head, baseRef);
  signal?.throwIfAborted();
  const message = `Merge branch '${t.baseBranch}' into ${t.branch}`;
  const r = await git(wt, ['merge', '--quiet', '--ff', '--no-edit', '--commit', '--no-squash', '--no-autostash', '-m', message, baseRef], { limitMs, signal, outlive: true });
  const dir = ownGitDir(wt);
  // Ended by force it may leave its lock; nothing else works in this worktree now.
  if (dir && !r.ok && (r.timedOut || signal?.aborted)) rmSync(path.join(dir, 'index.lock'), { force: true });
  if (await holds(wt, 'HEAD', baseRef)) return; // also when only a hook after the merge failed
  if (dir && existsSync(path.join(dir, 'MERGE_HEAD'))) await git(wt, ['merge', '--abort'], { limitMs });
  else if (tree && (await commitOf(wt, 'HEAD')) === head) await putBack(wt, head, tree, limitMs);
  signal?.throwIfAborted();
  throw new Error(`git did not merge ${t.baseBranch} into ${t.branch}${r.timedOut ? `: it ${r.err}, maybe in a hook.` : `:\n${tail(r.err)}`}\nNothing was changed.`);
}

// Takes back the files a merge wrote before it was ended, when git has no record of it yet.
async function putBack(wt: string, head: string, tree: string, limitMs: number): Promise<void> {
  const diff = async (filter: string) => (await git(wt, ['diff', '--name-only', '--no-renames', '-z', `--diff-filter=${filter}`, head, tree])).raw;
  const added = await diff('A');
  const old = await diff('MDT');
  const dir = mkdtempSync(path.join(os.tmpdir(), 'orchestrator-git-'));
  const list = path.join(dir, 'files');
  const each = ['--pathspec-file-nul', `--pathspec-from-file=${list}`];
  if (added) {
    writeFileSync(list, added);
    await git(wt, ['--literal-pathspecs', 'rm', '--quiet', '--cached', '--force', '--ignore-unmatch', ...each], { limitMs });
    for (const f of names(added)) rmSync(path.join(wt, f), { force: true });
  }
  if (old) {
    writeFileSync(list, old);
    await git(wt, ['--literal-pathspecs', 'restore', `--source=${head}`, '--staged', '--worktree', ...each], { limitMs });
  }
  rmSync(dir, { recursive: true, force: true });
}

// Drops a merge that waits in the task worktree, with what was resolved in it.
export async function abortMerge(worktree: string): Promise<void> {
  const r = await git(worktree, ['merge', '--abort'], { limitMs: GIT_LIMITS.write });
  if (!r.ok) throw new Error(`git did not cancel the merge:\n${tail(r.err)}`);
}

// Pushes the task branch and nothing else; never by force. Throws with the reason when the remote did not take it, except
// when it has commits of its own there: mergeState says that afterwards.
export async function pushTask(t: TaskBranch, { limits, signal }: MergeOptions = {}): Promise<void> {
  const repo = t.repoPath;
  const { write, fetch } = { ...GIT_LIMITS, ...limits };
  const remote = await remoteOf(repo, t.baseBranch);
  if (!remote) throw new Error('This project has no remote to push to.');
  const ref = `refs/heads/${t.branch}`;
  const tracking = `refs/remotes/${remote}/${t.branch}`;
  const head = await commitOf(repo, ref);
  const env = await quietSsh(repo);
  const r = await git(t.worktreePath, ['push', '--porcelain', '--no-follow-tags', '--no-recurse-submodules', remote, `${head}:${ref}`], { limitMs: write, signal, env });
  if (r.ok) {
    // A clone of one branch keeps no record of other ones it pushes.
    if ((await commitOf(repo, tracking)) !== head) await git(repo, ['update-ref', tracking, head]);
    return;
  }
  signal?.throwIfAborted();
  if (r.timedOut) throw new Error(`Pushing ${t.branch} ${r.err}. If ${remote} has it already, pushing again changes nothing.`);
  if (/^!\t.*\[rejected\]/m.test(r.raw)) {
    const f = await git(repo, ['fetch', '--quiet', '--no-tags', remote, `+${ref}:${tracking}`], { limitMs: fetch, signal, env });
    if (f.ok && !(await holds(repo, head, tracking))) return;
  }
  throw new Error(`${remote} did not take ${t.branch}:\n${tail(r.err) || tail(withoutLogins(r.out))}`);
}
