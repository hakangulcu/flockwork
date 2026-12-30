// Brings a task's branch into its base. Three rules: the chats go on, the base only ever moves by fast-forward, and the
// task worktree is never touched: a merge commit is made from objects alone, and only a coder resolves conflicts there.
// Without a remote the app merges; with one it pushes the task branch, and the merge is done there. Where a branch
// stands is read from git each time, so it is right after a crash too.
// In the user's checkout only git's own fast-forward writes files. The app never deletes, restores or resets any there.

import { existsSync, mkdtempSync, readdirSync, readlinkSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CoderJob, FileDiff, MergeChanges, MergeCommits, MergeFile, MergeState } from '../shared/protocol.js';
import { fromStructuredPatch, lineDiff } from './adapters/diff.js';
import { mergesWith, onlyHere, outOfReach } from './within-reach.js';
import { blobHash, GIT_LIMITS, git, gitUnanswered, hashes, inProgress, inside, landed, listWorktrees, onDisk, ownGitDir, quietSsh, readCopies, real, remoteOf, some, unsavedFiles, withoutLogins, type GitLimits } from './worktrees.js';
import { hasSubmoduleCommit, onlyCopy } from './submodules.js';
import { githubRepo, type CommitWords, type Pushed } from './github.js';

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
export const tail = (said: string) =>
  said
    .split('\n')
    .filter((l) => l.trim() && !l.startsWith('hint:'))
    .slice(-6)
    .join('\n');

export const commitOf = async (repo: string, ref: string) => (await git(repo, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`])).out;
export const holds = async (repo: string, ref: string, commit: string) => (await git(repo, ['merge-base', '--is-ancestor', '--end-of-options', commit, ref])).ok;

// What a merge of two commits gives, without touching anything: its tree when it is clean, the files in conflict, or why
// git could not say (one before 2.38 cannot).
export async function foresee(repo: string, ours: string, theirs: string, limitMs: number, signal?: AbortSignal, where: NodeJS.ProcessEnv = {}): Promise<{ tree: string | null; conflicts: string[]; error: string }> {
  // The attributes (merge=union and the like) of `ours`, as in a merge on it, whatever is checked out in `repo`.
  const env = { ...(await mergesWith(repo, ours, { limitMs, signal })), ...where, GIT_ATTR_SOURCE: ours };
  const r = await git(repo, ['merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', ours, theirs], { limitMs, signal, env });
  const [tree, ...conflicts] = names(r.raw);
  if (!tree || !/^[0-9a-f]{40,}$/.test(tree)) return { tree: null, conflicts: [], error: r.err || 'it did not say why' };
  return { tree: r.ok ? tree : null, conflicts: [...new Set(conflicts)], error: r.ok || conflicts.length ? '' : 'it did not name the files' };
}

// A file that a merge changes. Its content on each side is "<mode> <hash>"; null where it does not exist.
interface Change {
  file: string;
  from: string | null;
  to: string | null;
}

async function changes(dir: string, cmd: string[], limitMs: number): Promise<Change[]> {
  const r = await git(dir, [...cmd, '--raw', '-z', '--no-renames', '--no-abbrev'], { limitMs });
  if (!r.ok) throw new Error(`git could not compare ${dir} with the merge:\n${tail(r.err)}`);
  const parts = r.raw.split('\0');
  const list: Change[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const [was, is, from, to] = parts[i]!.slice(1).split(' ');
    list.push({ file: parts[i + 1]!, from: /^0+$/.test(was!) ? null : `${was} ${from}`, to: /^0+$/.test(is!) ? null : `${is} ${to}` });
  }
  return list;
}

// What is in these places on disk, in the same form; "folder" and "unknown" equal no file.
async function contents(dir: string, list: Change[], limitMs: number): Promise<Map<string, string | null>> {
  const modes = (await git(dir, ['config', '--type=bool', 'core.fileMode'])).out !== 'false';
  const found = new Map<string, string | null>();
  const files: { file: string; mode: string }[] = [];
  for (const c of list) {
    const st = onDisk(path.join(dir, c.file));
    const known = c.from ?? c.to!;
    if (st?.isFile()) files.push({ file: c.file, mode: !modes && known.startsWith('100') ? known.slice(0, 6) : st.mode & 0o100 ? '100755' : '100644' });
    else if (st?.isSymbolicLink()) found.set(c.file, `120000 ${blobHash(readlinkSync(path.join(dir, c.file), 'buffer'), known.length - 7)}`);
    else found.set(c.file, !st ? null : st.isDirectory() ? 'folder' : 'unknown');
  }
  const hash = await hashes(dir, files.map((f) => f.file), limitMs);
  files.forEach((f, i) => found.set(f.file, hash[i] ? `${f.mode} ${hash[i]}` : 'unknown'));
  return found;
}

interface Checkout {
  way: string[]; // would be overwritten: changed files, and ones git does not track or ignores
  same: Change[]; // is what the merge brings already, but not staged: git would refuse it
  is: Map<string, (string | null)[]>; // what is staged and what is on disk
}

// What stands in a checkout of the base where the merge writes.
async function compare(dir: string, base: string, list: Change[], limitMs: number): Promise<Checkout> {
  const way = new Set<string>();
  const same: Change[] = [];
  const is: Checkout['is'] = new Map();
  const disk = await contents(dir, list, limitMs);
  const index = new Map((await changes(dir, ['diff-index', '--cached', base], limitMs)).map((c) => [c.file, c.to]));
  // What goes away with the merge is in nobody's way: a folder that becomes a file, or a name in other case.
  const gone = list.filter((c) => c.to === null).map((c) => c.file.toLowerCase());
  const leaves = (f: string) => gone.some((g) => g === f.toLowerCase() || g.startsWith(`${f.toLowerCase()}/`));
  const inFolder = (folder: string) => {
    for (const name of readdirSync(path.join(dir, folder))) {
      const f = `${folder}/${name}`;
      if (!leaves(f)) way.add(f);
      else if (!gone.includes(f.toLowerCase())) inFolder(f);
    }
  };
  for (const c of list) {
    const { file, from, to } = c;
    const staged = index.has(file) ? (index.get(file) ?? null) : from;
    let now = disk.get(file) ?? null;
    if (now === 'folder' && to === null) now = null; // gone: other files are there
    is.set(file, [staged, now]);
    if (staged === to) continue; // git leaves the file alone then
    const parts = file.split('/').slice(0, -1);
    const parent = parts.map((_, i) => parts.slice(0, i + 1).join('/')).find((p) => onDisk(path.join(dir, p))?.isDirectory() === false);
    if (to && parent && !leaves(parent)) way.add(parent);
    if (parent) now = null; // what is there is not this file
    if (now === 'folder' && (to ?? from)!.startsWith('160000')) now = from; // a merge leaves what is in it
    const folder = now === 'folder' && leaves(file);
    if (folder) inFolder(file);
    if (folder || (from === null && gone.includes(file.toLowerCase()))) now = null;
    if (staged === from && (now === from || now === null)) continue; // also a deleted file: nothing to lose
    if (staged === from && now === to) same.push(c);
    else way.add(file);
  }
  return { way: [...way].sort(), same, is };
}

// The page that compares the branch with its base on GitHub, where a pull request starts; null for any other host. Without a
// base GitHub takes the repository's default branch.
export function compareLink(remoteUrl: string, base: string | null, branch: string): string | null {
  const repo = githubRepo(remoteUrl);
  if (!repo) return null;
  const enc = (s: string) => s.split('/').map(encodeURIComponent).join('/');
  return `https://github.com/${enc(repo.owner)}/${enc(repo.name)}/compare/${base ? `${enc(base)}...` : ''}${enc(branch)}?expand=1`;
}

type OnRemote = Pick<TaskBranch, 'repoPath' | 'baseBranch' | 'branch'>;
const pushUrl = async (repo: string, remote: string) => (await git(repo, ['remote', 'get-url', '--push', remote])).out.split('\n')[0]!;
const linkOn = async (remote: string, t: OnRemote) => compareLink(await pushUrl(t.repoPath, remote), (await commitOf(t.repoPath, `refs/remotes/${remote}/${t.baseBranch}`)) ? t.baseBranch : null, t.branch);

// That page for a branch that is on the remote, as last fetched; else null.
export async function pushedLink(t: OnRemote): Promise<string | null> {
  const remote = await remoteOf(t.repoPath, t.baseBranch);
  return remote && (await commitOf(t.repoPath, `refs/remotes/${remote}/${t.branch}`)) ? linkOn(remote, t) : null;
}

// The commit that the task's own branch is at; '' when git cannot say.
export const ownHead = (t: OnRemote): Promise<string> => commitOf(t.repoPath, `refs/heads/${t.branch}`);

// The branch as it is on GitHub, as last fetched; null when it is not pushed, or its remote is elsewhere.
export async function onGitHub(t: OnRemote): Promise<Pushed | null> {
  const remote = await remoteOf(t.repoPath, t.baseBranch);
  const head = remote && (await commitOf(t.repoPath, `refs/remotes/${remote}/${t.branch}`));
  const repo = head ? githubRepo(await pushUrl(t.repoPath, remote)) : null;
  return repo && { ...repo, branch: t.branch, base: t.baseBranch, head: head! };
}

// What the commits say that this one brings into the base, the oldest first. Merges of the base are no work of the task.
export async function commitWords(t: OnRemote, head: string): Promise<CommitWords[]> {
  const { baseRef } = await baseOf(t);
  const r = await git(t.repoPath, ['log', '-z', '--reverse', '--no-merges', '--no-show-signature', '--format=%s%x1f%b%x1f%(trailers)', head, '--not', baseRef]);
  return names(r.raw).map((c) => {
    const [subject = '', body = '', trailers = ''] = c.split('\x1f');
    return { subject, body, trailers };
  });
}

// Reads anew where the branch is on the remote, after GitHub said that it is not where git last saw it. gone: GitHub does not have
// it at all. True when that is news here.
export async function seeRemote(t: OnRemote, gone: boolean): Promise<boolean> {
  const remote = await remoteOf(t.repoPath, t.baseBranch);
  if (!remote) return false;
  const [tracking, env] = [`refs/remotes/${remote}/${t.branch}`, await quietSsh(t.repoPath)];
  const was = await commitOf(t.repoPath, tracking);
  const on = gone ? await git(t.repoPath, ['ls-remote', remote, `refs/heads/${t.branch}`], { limitMs: GIT_LIMITS.fetch, env }) : null;
  if (on?.ok && !on.out) await git(t.repoPath, ['update-ref', '-d', tracking, ...(was ? [was] : [])]);
  else await fetchBranch(t, remote, env);
  return (await commitOf(t.repoPath, tracking)) !== was;
}
const fetchBranch = (t: OnRemote, remote: string, env: NodeJS.ProcessEnv, limitMs = GIT_LIMITS.fetch, signal?: AbortSignal) =>
  git(t.repoPath, ['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--no-recurse-submodules', remote, `+refs/heads/${t.branch}:refs/remotes/${remote}/${t.branch}`], { limitMs, signal, env });

// Kept per pair of commits: after a busy time on the base it takes many git commands, and the panel asks often.
const landedBefore = new Map<string, boolean>();
export async function hasLanded(repo: string, { head, base }: MergeCommits, signal?: AbortSignal): Promise<boolean> {
  const key = `${head} ${base}`;
  const known = landedBefore.get(key);
  if (known !== undefined) return known;
  const before = gitUnanswered();
  const found = await landed(repo, head, base, GIT_LIMITS.write, signal);
  if (gitUnanswered() === before) landedBefore.set(key, found);
  return found;
}

// How a commit came onto the branch, by the branch's log: made there, or (null) moved to, as by a fast-forward or a reset.
// `onto` is what a merge took in or a rebase went onto. A line git does not write like this counts as moved to.
interface Step {
  commit: string;
  tree: string;
  made: { onto: string | null } | null;
}

function stepOf(line: string): Step {
  const [commit = '', tree = '', parents = '', how = ''] = line.split('\t');
  const rebased = /^(?:rebase|pull)\b.*(?:\(finish\)|finished): .* onto (\w+)$/.exec(how);
  if (rebased) return { commit, tree, made: { onto: rebased[1]! } };
  const made = /^commit(?: \([\w -]+\))?: |^(?:cherry-pick|revert|am): (?!fast-forward$)|^(?:merge|pull)\b.*: Merge made by /.test(how);
  return { commit, tree, made: made ? { onto: parents.split(' ')[1] ?? null } : null };
}

const DROPPED = 5; // commits that are not on the branch any more, asked whether the base has them

// The branch's own work: the last commit made on it that changes something, and whether the base has it. Commits that add up
// to nothing on top of what they were made on are no work, and neither is what the branch was only moved to: the base's
// commits, or those of another branch. Null when there is none, or none that counts any more. What is uncommitted in the
// worktree says nothing here. Reads only, and asks no remote. Throws when `signal` ends it.
export async function mergedWork(t: TaskBranch, signal?: AbortSignal): Promise<Work> {
  const at = { head: await commitOf(t.repoPath, `refs/heads/${t.branch}`), base: await commitOf(t.repoPath, (await baseOf(t)).baseRef) };
  return workAt(t, at, signal);
}

export interface Work {
  work: string | null;
  merged: boolean;
}

// The same for several branches of one repository (`common`: its git folder) and one base: one question says where all of
// them stand, and only a branch whose log or commit changed, or whose base moved, is looked at again. The log tells a new
// branch from one of the same name at the same commit. Where git keeps no such file, each is looked at every time.
const workBefore = new Map<string, { log: string; at: MergeCommits; found: Work }>();
const logState = (file: string): string | null => {
  const st = statSync(file, { throwIfNoEntry: false });
  return st ? `${st.ino} ${st.size} ${st.mtimeMs}` : null;
};
export async function mergedWorks(common: string, tasks: readonly TaskBranch[], signal?: AbortSignal): Promise<Work[]> {
  const [first] = tasks;
  if (!first) return [];
  const { baseRef } = await baseOf(first);
  const files = tasks.map((t) => path.join(common, 'logs/refs/heads', t.branch));
  const logs = files.map(logState); // before the commits: what changes in between is seen at the next look
  const refs = await git(first.repoPath, ['for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads', baseRef], { signal });
  signal?.throwIfAborted();
  if (!refs.ok) return tasks.map(() => ({ work: null, merged: false }));
  const tips = new Map(refs.out.split('\n').map((l) => l.split(' ') as [string, string]));
  const out: Work[] = [];
  for (const [i, t] of tasks.entries()) {
    const at = { head: tips.get(`refs/heads/${t.branch}`) ?? '', base: tips.get(baseRef) ?? '' };
    const [file, log] = [files[i]!, logs[i]!];
    const before = workBefore.get(file);
    if (log && before?.log === log && before.at.head === at.head && before.at.base === at.base) {
      out.push(before.found);
      continue;
    }
    const failed = gitUnanswered();
    const found = await workAt(t, at, signal);
    if (log && gitUnanswered() === failed) workBefore.set(file, { log, at, found });
    else workBefore.delete(file);
    out.push(found);
  }
  return out;
}

async function workAt(t: TaskBranch, at: MergeCommits, signal?: AbortSignal): Promise<Work> {
  const repo = t.repoPath;
  if (!at.head || !at.base) return { work: null, merged: false };
  const log = (await git(repo, ['log', '-g', '--no-show-signature', '--format=%H%x09%T%x09%P%x09%gs', `refs/heads/${t.branch}`], { signal })).out;
  signal?.throwIfAborted();
  const steps = log.split('\n').map(stepOf); // the last one is where the branch began
  const all = await hasLanded(repo, at, signal);
  const treeOf = async (commit: string) => (await git(repo, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${commit}^{tree}`])).out;
  let dropped = 0;
  for (let i = 0; i < steps.length - 1; ) {
    signal?.throwIfAborted();
    if (!steps[i]!.made) {
      i++;
      continue;
    }
    // Down to what these commits were made on: what the last merge or rebase brought, or where the branch was moved to.
    let end = i;
    while (!steps[end]!.made!.onto && end + 1 < steps.length - 1 && steps[end + 1]!.made) end++;
    const { tree } = steps[i]!;
    const { onto } = steps[end]!.made!;
    if (tree === (onto ? await treeOf(onto) : steps[end + 1]!.tree)) {
      i = end + 1;
      continue;
    }
    // Without what changes nothing at the end: an empty commit, or one with its revert.
    let work = steps[i]!.commit;
    for (let k = end; k > i; k--) {
      const s = steps[k]!;
      if (s.tree !== tree || !(await holds(repo, at.head, s.commit))) continue;
      work = s.commit;
      break;
    }
    const kept = await holds(repo, at.head, work);
    if (kept && !all) return { work, merged: false };
    // One that a reset or a rebase took off the branch counts if the base has it.
    if ((kept || ++dropped <= DROPPED) && all && (await hasLanded(repo, { ...at, head: work }, signal))) return { work, merged: true };
    if (kept) return { work, merged: false };
    i++;
  }
  return { work: null, merged: false };
}

// The base as it counts here: with a remote it is the remote's, as last fetched.
export async function baseOf(t: Pick<TaskBranch, 'repoPath' | 'baseBranch'>): Promise<{ remote: string | null; base: string; baseRef: string }> {
  const remote = await remoteOf(t.repoPath, t.baseBranch);
  const base = remote ? `${remote}/${t.baseBranch}` : t.baseBranch;
  return { remote, base, baseRef: remote ? `refs/remotes/${base}` : `refs/heads/${base}` };
}

// Where the branch stands. Reads only, and asks no remote but that of a submodule whose commit nothing here says is pushed.
export async function mergeState(t: TaskBranch): Promise<MergeState> {
  const repo = t.repoPath;
  const { remote, base, baseRef } = await baseOf(t);
  const state: MergeState = { way: remote ? 'push' : 'merge', branch: t.branch, base, at: { head: '', base: '' }, step: 'ready', commits: 0, behind: false, conflicts: [], unfinished: false, blocker: null, link: null, running: null, waitsFor: [], looked: [] };
  const blocked = (text: string, items: string[], fix: string, ask: CoderJob | null = null, is?: 'uncommitted' | 'in the way'): MergeState => ({ ...state, step: 'blocked', blocker: { text, items: some(items), fix, ask, ...(is && { is, files: items.length }) } });
  const all = await listWorktrees(repo);
  const own = all.find((w) => w.path === real(t.worktreePath));
  if (!own || !existsSync(own.path)) return blocked(`git does not know the worktree at ${t.worktreePath}`, [], `If the repository was moved, run \`git worktree repair ${t.worktreePath}\` in it.`);
  const at = (state.at = { head: own.head, base: await commitOf(repo, baseRef) });
  // Gone on the remote, as after its merge there: the branch can still be pushed, and nothing is said of what needs the base.
  if (!at.base && !remote) return blocked(`there is no branch ${base}`, [], 'Bring it back first.');
  const { head } = at;
  const checkout = remote ? undefined : all.find((w) => w.branch === t.baseBranch);
  if (checkout && !existsSync(checkout.path)) return blocked(`${base} is checked out in a folder that is gone: ${checkout.path}`, [], `Bring the folder back, or run \`git worktree prune\` in ${repo}.`);
  // A git that outlived the engine, or one of the user's own: what the files look like now says nothing.
  for (const w of [own, ...(checkout ? [checkout] : [])]) {
    const lock = path.join(ownGitDir(w.path) ?? w.path, 'index.lock');
    if (existsSync(lock)) return blocked(`git is at work in ${w.path}`, [], `Check again in a moment. If no git runs there, one was cut short: delete ${lock}.`);
  }

  const tracking = `refs/remotes/${remote}/${t.branch}`;
  const there = remote ? await commitOf(repo, tracking) : '';
  if (there) state.link = await linkOn(remote!, t);
  state.behind = !!at.base && !(await holds(repo, head, at.base));
  state.commits = Number((await git(repo, ['rev-list', '--count', head, '--not', ...(remote ? [`--remotes=${remote}`] : [at.base])])).out) || 0;

  const doing = inProgress(own.path);
  if (doing === 'merge') {
    state.conflicts = some(names((await git(own.path, ['diff', '--name-only', '--diff-filter=U', '--ignore-submodules=dirty', '-z'])).raw));
    return { ...state, step: 'conflict', unfinished: true };
  }
  if (doing) return blocked(`a ${doing} is not finished in the worktree`, [], `Finish it in ${own.path}, or ask the implementer to.`);
  if (own.branch !== t.branch) return blocked(`the worktree is on ${own.branch ?? 'no branch'}, not on ${t.branch}`, [], `The work has to be committed on ${t.branch}.`, 'commit');
  const code = t.codeWorktreePath ? all.find((w) => w.path === real(t.codeWorktreePath!)) : undefined;
  if (code && code !== own && !(await holds(repo, head, code.head))) {
    return blocked(`the code is on ${code.branch ?? code.head.slice(0, 7)} in ${code.path}, not on ${t.branch}`, [], `The work has to be committed on ${t.branch}.`, 'commit');
  }
  const nested = all.map((w) => w.path).filter((p) => p !== own.path && inside(p, own.path));
  const files = await unsavedFiles(own.path, nested, readCopies(own.path), GIT_LIMITS.write);
  if (typeof files === 'string') return blocked(`git could not read the worktree: ${files}`, [], `Run \`git status\` in ${own.path} to see why.`);
  const unsaved = [...files.changed, ...files.hidden];
  if (unsaved.length) return blocked('the worktree has uncommitted changes', unsaved, 'They have to be committed first.', 'commit', 'uncommitted');
  if (code && code !== own && nested.includes(code.path) && existsSync(code.path)) {
    // The newest work is there, and is no part of the branch yet.
    const newest = await unsavedFiles(code.path, nested.filter((p) => p !== code.path), {}, GIT_LIMITS.write);
    if (typeof newest === 'string') return blocked(`git could not read the worktree at ${code.path}: ${newest}`, [], `Run \`git status\` in ${code.path} to see why.`);
    const open = [...newest.changed, ...newest.hidden];
    if (open.length) return blocked(`the worktree at ${code.path} has uncommitted changes`, open, `They have to be committed on ${t.branch} first.`, 'commit', 'uncommitted');
  }
  const stuck = files.submodules ? (await stuckSubmodules(repo, [own.path, ...nested], at, remote ? null : all[0]!.path)).filter((s) => s.sure) : [];
  if (stuck.length) {
    return blocked(
      'the branch points at submodule commits that only its worktree has',
      stuck.map((s) => `${s.file}: ${s.commit.slice(0, 7)}`),
      `Push them first, from ${some(stuck.map((s) => s.dir)).join(', ')}: nobody else could check this work out.${remote ? '' : ` Or fetch them into your own copy in ${all[0]!.path}.`}`,
    );
  }

  if (at.base && (await hasLanded(repo, at))) return { ...state, step: (await mergedWork(t)).merged ? 'landed' : 'empty' };
  const merged = state.behind ? await foresee(repo, at.base, head, GIT_LIMITS.write) : null;
  state.conflicts = some(merged?.conflicts ?? []);

  if (remote) {
    if (!there || (there !== head && (await holds(repo, head, there)))) return state;
    if (there === head) return { ...state, step: 'pushed' };
    return blocked(`${t.branch} on ${remote} has commits that are not here`, [], 'They have to be merged into this branch first.', 'pull');
  }
  if (state.conflicts.length) return { ...state, step: 'conflict' };
  if (merged?.error) return blocked(`git could not merge it with ${base}: ${tail(merged.error)}`, [], `That needs git 2.38 or newer. The implementer can merge ${base} into the branch instead.`, 'merge');
  if (checkout) {
    const list = await changes(repo, ['diff-tree', '-r', at.base, merged?.tree ?? head], GIT_LIMITS.write);
    const { way } = await compare(checkout.path, at.base, list, GIT_LIMITS.write);
    if (way.length) return blocked(`files in your checkout of ${base} are in the way`, way, `Commit or move them in ${checkout.path}. Nothing was changed.`, null, 'in the way');
  }
  return state;
}

interface StuckSubmodule {
  file: string;
  commit: string;
  dir: string;
  sure: boolean; // its remote answered, and does not have it
}

// The submodule commits that the branch brings and that seem to be nowhere but in the task's worktrees. `users`: the user's
// own folder, whose copy of the submodule is enough when nothing is pushed. Without a base every submodule counts as brought.
async function stuckSubmodules(repo: string, worktrees: string[], at: MergeCommits, users: string | null): Promise<StuckSubmodule[]> {
  const fork = (await git(repo, at.base ? ['merge-base', at.base, at.head] : ['hash-object', '-t', 'tree', '/dev/null'])).out;
  if (!fork) return [];
  const stuck: StuckSubmodule[] = [];
  for (const { file, to } of await changes(repo, ['diff-tree', '-r', '--ignore-submodules=none', fork, at.head], GIT_LIMITS.write)) {
    if (!to?.startsWith('160000 ')) continue;
    const commit = to.slice(7);
    if (users && (await hasSubmoduleCommit(users, file, commit))) continue;
    const only = await onlyCopy(worktrees, file, commit);
    if (only) stuck.push({ file, commit, ...only });
  }
  return stuck;
}

// The ones that keep nothing back, as the app could not find out: said when the work goes on its way.
export async function unsureSubmodules(t: TaskBranch, at: MergeCommits): Promise<string | null> {
  const all = await listWorktrees(t.repoPath);
  const own = real(t.worktreePath);
  const { remote } = await baseOf(t);
  const unsure = (await stuckSubmodules(t.repoPath, [own, ...all.map((w) => w.path).filter((p) => p !== own && inside(p, own))], at, remote ? null : all[0]!.path)).filter((s) => !s.sure);
  const said = unsure.length ? [`The app could not find out whether these submodule commits are on their remote: ${unsure.map((s) => `${s.file} at ${s.commit.slice(0, 7)} (${s.dir})`).join(', ')}. If not, push them from there: nobody else can check this work out without them.`] : [];
  const out = await outOfReach(own);
  if (out.length) said.push(`The app did not look for unsaved files in ${some(out).join(', ')}: your trust in the project does not reach into another repository. Look there yourself.`);
  return said.join(' ') || null;
}

const SHOWN_COMMITS = 5;
const SENT_FILES = 1000;
const MAX_DIFF_BYTES = 10 * 1024 * 1024; // of both sides of a file; git is not asked to compare more
const MAX_LINE = 2000; // characters

// Has `read` compare the base with what the merge of these commits makes of it; null when the branch or the base is
// somewhere else by now.
async function brought<T>(t: TaskBranch, at: MergeCommits, read: (from: string, to: string, env: NodeJS.ProcessEnv) => Promise<T>): Promise<T | null> {
  const repo = t.repoPath;
  const { baseRef } = await baseOf(t);
  if (!at.head || !at.base || (await commitOf(repo, `refs/heads/${t.branch}`)) !== at.head || (await commitOf(repo, baseRef)) !== at.base) return null;
  if (await holds(repo, at.head, at.base)) return read(at.base, at.head, {});
  // The base went on: git writes the merged files to a folder of their own, and nothing to the repository.
  const objects = mkdtempSync(path.join(os.tmpdir(), 'orchestrator-objects-'));
  try {
    const own = path.resolve(repo, (await git(repo, ['rev-parse', '--git-path', 'objects'])).out);
    const env = { GIT_OBJECT_DIRECTORY: objects, GIT_ALTERNATE_OBJECT_DIRECTORIES: JSON.stringify(own) }; // quoted: it may hold a colon
    const { tree } = await foresee(repo, at.base, at.head, GIT_LIMITS.write, undefined, env);
    if (tree) return await read(at.base, tree, env);
    return await read((await git(repo, ['merge-base', at.base, at.head])).out, at.head, env);
  } finally {
    rmSync(objects, { recursive: true, force: true });
  }
}

const KINDS: Record<string, MergeFile['kind']> = { A: 'new', D: 'deleted', R: 'renamed' };
const PLAIN = ['--no-ext-diff', '--no-textconv']; // starts no program that the user's git is set up with

// The files that differ, each side as "<mode> <hash>".
export async function filesBetween(repo: string, from: string, to: string, env: NodeJS.ProcessEnv): Promise<(MergeFile & { was: string; is: string })[]> {
  const r = await git(repo, ['diff-tree', '-r', '-M', '--raw', '--numstat', '-z', '--no-abbrev', '--ignore-submodules=none', ...PLAIN, from, to], { limitMs: GIT_LIMITS.write, env });
  if (!r.ok) throw new Error(`git could not list the changes:\n${tail(r.err)}`);
  const parts = r.raw.split('\0');
  const files: (MergeFile & { was: string; is: string })[] = [];
  let i = 0;
  while (parts[i]?.startsWith(':')) {
    const [was, is, old, now, status] = parts[i++]!.slice(1).split(' ');
    const renamed = status!.startsWith('R') ? parts[i++]! : null;
    files.push({ path: parts[i++]!, kind: KINDS[status![0]!] ?? 'changed', from: renamed, lines: null, was: `${was} ${old}`, is: `${is} ${now}` });
  }
  const byPath = new Map(files.map((f) => [f.path, f]));
  while (parts[i]) {
    const [, added, removed, name] = /^(\S+)\t(\S+)\t([^]*)$/.exec(parts[i++]!)!;
    if (!name) i++; // renamed: the old path, then the new one
    const file = byPath.get(name || parts[i++]!);
    if (file && added !== '-') file.lines = { added: Number(added), removed: Number(removed) };
  }
  return files;
}

// What the user is about to merge or push: the commits the base does not have, and the files that change in it.
export async function mergeChanges(t: TaskBranch, at: MergeCommits): Promise<MergeChanges | null> {
  const repo = t.repoPath;
  return brought(t, at, async (from, to, env) => {
    const [files, log, count] = await Promise.all([
      filesBetween(repo, from, to, env),
      git(repo, ['log', '-z', '--no-show-signature', '--format=%s', `-${SHOWN_COMMITS}`, at.head, '--not', at.base]),
      git(repo, ['rev-list', '--count', at.head, '--not', at.base]),
    ]);
    const sum = (side: 'added' | 'removed') => files.reduce((n, f) => n + (f.lines?.[side] ?? 0), 0);
    return {
      commits: names(log.raw),
      commitCount: Number(count.out) || 0,
      files: files.slice(0, SENT_FILES).map(({ was: _was, is: _is, ...f }) => f),
      fileCount: files.length,
      added: sum('added'),
      removed: sum('removed'),
    };
  });
}

// The diff of one of those files, and of no other file.
export async function mergeDiff(t: TaskBranch, at: MergeCommits, file: string): Promise<FileDiff | null> {
  const repo = t.repoPath;
  return brought(t, at, async (from, to, env) => {
    const f = (await filesBetween(repo, from, to, env)).find((x) => x.path === file);
    if (!f) throw new Error(`${file} is not one of the files that ${t.branch} changes.`);
    if (!f.lines) throw new Error(`${file} is binary: there are no lines to show.`);
    const created = f.kind === 'new';
    const sides = [f.was, f.is].map((s) => ({ submodule: s.startsWith('160000'), hash: s.slice(7) }));
    const there = sides.filter((s) => !/^0+$/.test(s.hash));
    const read = async (args: string[], input?: string) => {
      const r = await git(repo, args, { limitMs: GIT_LIMITS.write, env, input });
      if (!r.ok) throw new Error(`git could not read ${file}:\n${tail(r.err)}`);
      return r.raw;
    };
    let diff: FileDiff | null;
    if (sides.some((s) => s.submodule)) {
      const lines = sides.flatMap((s, i) => (s.submodule && there.includes(s) ? [`${'-+'[i]}Subproject commit ${s.hash}`] : []));
      diff = { path: file, created, hunks: [{ oldStart: 1, newStart: 1, lines }], truncated: false };
    } else {
      const sizes = await read(['cat-file', '--batch-check=%(objectsize)'], there.map((s) => `${s.hash}\n`).join(''));
      if (sizes.split('\n').reduce((n, s) => n + Number(s), 0) > MAX_DIFF_BYTES) return { path: file, created, hunks: [], truncated: true };
      if (there.length === 1) {
        diff = lineDiff(file, null, await read(['cat-file', 'blob', there[0]!.hash]));
        if (!created) diff = { ...diff, created, hunks: diff.hunks.map((h) => ({ oldStart: 1, newStart: 0, lines: h.lines.map((l) => `-${l.slice(1)}`) })) };
      } else {
        // Compared by content, not by path: a path would also mean what is below a folder of that name.
        const patch = await read(['-c', 'diff.suppressBlankEmpty=false', 'diff', '--no-color', '--text', '-U3', ...PLAIN, ...there.map((s) => s.hash)]);
        const hunks: FileDiff['hunks'] = [];
        for (const line of patch.split('\n')) {
          const head = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
          if (head) hunks.push({ oldStart: Number(head[1]), newStart: Number(head[2]), lines: [] });
          else hunks.at(-1)?.lines.push(line);
        }
        diff = fromStructuredPatch(file, hunks, created) ?? { path: file, created, hunks: [], truncated: false };
      }
    }
    const long = diff.hunks.some((h) => h.lines.some((l) => l.length > MAX_LINE));
    if (!long) return diff;
    return { ...diff, truncated: true, hunks: diff.hunks.map((h) => ({ ...h, lines: h.lines.map((l) => (l.length > MAX_LINE ? `${l.slice(0, MAX_LINE)}…` : l)) })) };
  });
}

// Moves the base to the task's branch, or to a merge commit of the two when the base went on: exactly the commits given.
// Throws with the reason when the base did not move, with what it then finds in the checkout; another Merge goes on from
// there. Call it only in the state "ready".
export async function mergeTask(t: TaskBranch, at: MergeCommits, { limits, signal }: MergeOptions = {}): Promise<void> {
  const repo = t.repoPath;
  const { write } = { ...GIT_LIMITS, ...limits };
  const baseRef = `refs/heads/${t.baseBranch}`;
  const target = (await holds(repo, at.head, at.base)) ? at.head : await mergeCommit(t, at, write, signal);
  signal?.throwIfAborted();
  const moved = () => holds(repo, baseRef, target);
  const checkout = (await listWorktrees(repo)).find((w) => w.branch === t.baseBranch);
  if (!checkout) {
    const r = await git(repo, ['fetch', '--quiet', '--no-tags', '--no-prune', '--no-write-fetch-head', '--no-recurse-submodules', '.', `${target}:${baseRef}`], { limitMs: write, outlive: true });
    if (await moved()) return;
    throw new Error(`${await notMoved(repo, baseRef, at.base)}.\n${tail(r.err)}`);
  }
  const dir = checkout.path;
  const list = await changes(repo, ['diff-tree', '-r', at.base, target], write);
  const was = await compare(dir, at.base, list, write);
  if (was.way.length) throw new Error(`Files in your checkout of ${t.baseBranch} are in the way, so nothing was merged: ${some(was.way).join(', ')}`);
  const branches = await heads(repo);
  // Git refuses a file that is the same already, unless it is staged. This writes git's list of files, and no file.
  if (was.same.length) await git(dir, ['update-index', '-z', '--index-info'], { limitMs: write, input: was.same.map((c) => `${c.to}\t${c.file}\0`).join('') });
  // `git merge` moves the branch that is checked out when it runs, so that is asked in the same breath. Nothing may cut
  // it short from here on: not Cancel, not a quit, not a crash of the engine, and the time limit only once the base has
  // moved (a slow post-merge hook). Ended half-way it would leave the user's files in between.
  const merge = `!f() { test "$(git symbolic-ref -q HEAD)" = "$1" || { echo "Another branch was checked out there meanwhile." >&2; exit 1; }; exec git merge --quiet --ff-only --no-overwrite-ignore --no-squash --no-autostash "$2"; }; f`;
  const r = await git(dir, ['-c', 'core.quotePath=false', '-c', `alias.move-base=${merge}`, 'move-base', baseRef, target], { limitMs: write, outlive: true, mayEnd: moved });
  if (await moved()) return;

  const not = await notMoved(repo, baseRef, at.base);
  for (const [ref, commit] of await heads(repo)) {
    if (commit !== target || branches.get(ref) === target) continue;
    if (!/^(merge |$)/.test((await git(repo, ['log', '-g', '-1', '--no-show-signature', '--format=%gs', ref])).out)) continue; // somebody else made it there
    throw new Error(`${ref.slice(11)} moved to the merge instead of ${t.baseBranch}: it was checked out in ${dir} while git worked. Before that it was at ${branches.get(ref) ?? at.base}. ${not}.`);
  }
  const { is } = await compare(dir, at.base, list, write);
  const differ = list.filter((c) => String(is.get(c.file)) !== String(was.is.get(c.file)));
  const asMerged = (c: Change) => is.get(c.file)!.includes(c.to);
  const here = differ.filter(asMerged).map((c) => c.file);
  const other = differ.filter((c) => !asMerged(c)).map((c) => c.file);
  const text = here.length
    ? `git stopped half-way. ${not}, but these files of the branch are already in your checkout: ${some(here).join(', ')}. Press Merge again to finish.`
    : `${not}${other.length ? '' : ', and your checkout is as it was'}.`;
  throw new Error(`${text}${other.length ? ` These files there are not as they were: ${some(other).join(', ')}.` : ''}\n${tail(r.err)}`);
}

// What stands in the way where a folder goes from one commit to another: changed files, and ones that git does not track or ignores.
export const inTheWay = async (dir: string, from: string, to: string): Promise<string[]> =>
  (await compare(dir, from, await changes(dir, ['diff-tree', '-r', from, to], GIT_LIMITS.write), GIT_LIMITS.write)).way;

// Brings a folder that is on no branch from one commit to another (mix.ts): only the files that differ are written. Returns what
// stands in the way there: then nothing was changed. `before` runs when nothing does; true: it is looked at once more after that.
export async function moveFolder(dir: string, from: string, to: string, before: () => Promise<boolean>): Promise<string[]> {
  const { write } = GIT_LIMITS;
  const list = await changes(dir, ['diff-tree', '-r', from, to], write);
  let { way, same } = await compare(dir, from, list, write);
  if (!way.length && (await before())) ({ way, same } = await compare(dir, from, list, write));
  if (way.length) return way;
  if (same.length) await git(dir, ['update-index', '-z', '--index-info'], { limitMs: write, input: same.map((c) => `${c.to}\t${c.file}\0`).join('') });
  // The files and HEAD are there before a hook of the repository runs, which can fail or take long.
  const moved = async () => (await git(dir, ['rev-parse', 'HEAD'])).out === to;
  // It goes on when the engine dies: ended half-way it would leave the files in between.
  const r = await git(dir, ['checkout', '--quiet', '--detach', '--no-overwrite-ignore', '--no-recurse-submodules', to], { limitMs: write, outlive: true, mayEnd: moved });
  if (!r.ok && !(await moved())) throw new Error(`git did not change the files in ${dir}:\n${tail(r.err)}`);
  return [];
}

const heads = async (repo: string) =>
  new Map((await git(repo, ['for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads'])).out.split('\n').map((l) => l.split(' ') as [string, string]));

const notMoved = async (repo: string, ref: string, was: string) => `${ref.slice(11)} ${(await commitOf(repo, ref)) === was ? 'did not move' : 'moved on meanwhile, but not to this merge'}`;

// The merge of both as a commit that no branch has yet, as the repository's user, signed when their commits are.
async function mergeCommit(t: TaskBranch, at: MergeCommits, limitMs: number, signal?: AbortSignal): Promise<string> {
  const repo = t.repoPath;
  const { tree, conflicts, error } = await foresee(repo, at.base, at.head, limitMs, signal);
  signal?.throwIfAborted();
  if (!tree) throw new Error(`git could not merge ${t.branch} and ${t.baseBranch}, so ${t.baseBranch} did not move: ${error ? tail(error) : `conflicts in ${some(conflicts).join(', ')}`}`);
  const sign = (await git(repo, ['config', '--type=bool', 'commit.gpgSign'])).out === 'true' ? ['-S'] : [];
  const r = await git(repo, ['commit-tree', ...sign, '-p', at.base, '-p', at.head, '-m', `Merge branch '${t.branch}' into ${t.baseBranch}`, tree], { limitMs, signal });
  signal?.throwIfAborted();
  if (!r.ok) throw new Error(`git did not make the merge commit, so ${t.baseBranch} did not move:\n${tail(r.err)}`);
  return r.out;
}

// Drops a merge that waits in the task worktree, with what was resolved in it.
export async function abortMerge(worktree: string): Promise<void> {
  const r = await git(worktree, [...(await onlyHere(worktree)), 'merge', '--abort'], { limitMs: GIT_LIMITS.write });
  if (!r.ok) throw new Error(`git did not cancel the merge:\n${tail(r.err)}`);
}

// Pushes this commit of the task branch and nothing else; never by force. Throws with the reason when the remote did not
// take it, except when it has commits of its own there: mergeState says that afterwards.
export async function pushTask(t: TaskBranch, head: string, { limits, signal }: MergeOptions = {}): Promise<void> {
  const repo = t.repoPath;
  const { write, fetch } = { ...GIT_LIMITS, ...limits };
  const remote = await remoteOf(repo, t.baseBranch);
  if (!remote) throw new Error('This project has no remote to push to.');
  const ref = `refs/heads/${t.branch}`;
  const tracking = `refs/remotes/${remote}/${t.branch}`;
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
    const f = await fetchBranch(t, remote, env, fetch, signal);
    if (f.ok && !(await holds(repo, head, tracking))) return;
  }
  throw new Error(`${remote} did not take ${t.branch}:\n${tail(r.err) || tail(withoutLogins(r.out))}`);
}
