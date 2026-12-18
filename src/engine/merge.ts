// Brings a task's branch into its base. Three rules: the chats go on, the base only ever moves by fast-forward, and the
// task worktree is never touched: a merge commit is made from objects alone, and only a coder resolves conflicts there.
// Without a remote the app merges; with one it pushes the task branch, and the merge is done there. Where a branch
// stands is read from git each time, so it is right after a crash too.
// In the user's checkout only git's own fast-forward writes files. The app never deletes, restores or resets any there.

import { existsSync, readdirSync, readlinkSync } from 'node:fs';
import path from 'node:path';
import type { CoderJob, MergeCommits, MergeState } from '../shared/protocol.js';
import { blobHash, GIT_LIMITS, git, hashes, inProgress, inside, landed, listWorktrees, onDisk, ownGitDir, quietSsh, readCopies, real, remoteOf, some, unsavedFiles, withoutLogins, type GitLimits } from './worktrees.js';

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

// What a merge of two commits gives, without touching anything: its tree when it is clean, the files in conflict, or why
// git could not say (one before 2.38 cannot).
async function foresee(repo: string, ours: string, theirs: string, limitMs: number, signal?: AbortSignal): Promise<{ tree: string | null; conflicts: string[]; error: string }> {
  // The attributes (merge=union and the like) of `ours`, as in a merge on it, whatever is checked out in `repo`.
  const env = { GIT_ATTR_SOURCE: ours };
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

// The page that compares the branch with its base on GitHub, where a pull request starts; null for any other host.
export function compareLink(remoteUrl: string, base: string, branch: string): string | null {
  const m = /^(?:(?:https?|ssh|git):\/\/(?:[^\s/]*@)?|(?:[^\s/@]+@)?)(?:www\.|ssh\.)?github\.com(?::\d+\/|[:/])\/?([^/\s]+)\/([^/\s?#]+?)(?:\.git)?\/?(?:[?#].*)?$/i.exec(remoteUrl);
  if (!m) return null;
  const enc = (s: string) => s.split('/').map(encodeURIComponent).join('/');
  return `https://github.com/${enc(m[1]!)}/${enc(m[2]!)}/compare/${enc(base)}...${enc(branch)}?expand=1`;
}

// Kept per pair of commits: after a busy time on the base it takes many git commands, and the panel asks often.
const landedBefore = new Map<string, boolean>();
async function hasLanded(repo: string, { head, base }: MergeCommits): Promise<boolean> {
  const key = `${head} ${base}`;
  if (!landedBefore.has(key)) landedBefore.set(key, await landed(repo, head, base, GIT_LIMITS.write));
  return landedBefore.get(key)!;
}

// Where the branch stands. Reads only, and asks no remote.
export async function mergeState(t: TaskBranch): Promise<MergeState> {
  const repo = t.repoPath;
  const remote = await remoteOf(repo, t.baseBranch);
  const base = remote ? `${remote}/${t.baseBranch}` : t.baseBranch;
  const baseRef = remote ? `refs/remotes/${base}` : `refs/heads/${base}`;
  const state: MergeState = { way: remote ? 'push' : 'merge', branch: t.branch, base, at: { head: '', base: '' }, step: 'ready', commits: 0, behind: false, conflicts: [], unfinished: false, blocker: null, link: null, running: null };
  const blocked = (text: string, items: string[], fix: string, ask: CoderJob | null = null): MergeState => ({ ...state, step: 'blocked', blocker: { text, items: some(items), fix, ask } });
  const all = await listWorktrees(repo);
  const own = all.find((w) => w.path === real(t.worktreePath));
  if (!own || !existsSync(own.path)) return blocked(`git does not know the worktree at ${t.worktreePath}`, [], `If the repository was moved, run \`git worktree repair ${t.worktreePath}\` in it.`);
  const at = (state.at = { head: own.head, base: await commitOf(repo, baseRef) });
  if (!at.base) return blocked(`there is no branch ${base}`, [], remote ? `Push ${t.baseBranch} to ${remote} first.` : 'Bring it back first.');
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
  if (there) state.link = compareLink((await git(repo, ['remote', 'get-url', '--push', remote!])).out.split('\n')[0]!, t.baseBranch, t.branch);
  state.behind = !(await holds(repo, head, at.base));
  state.commits = Number((await git(repo, ['rev-list', '--count', head, '--not', ...(remote ? [`--remotes=${remote}`] : [at.base])])).out) || 0;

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

  if (await hasLanded(repo, at)) {
    const first = (await git(repo, ['log', '-g', '--format=%H', `refs/heads/${t.branch}`])).out.split('\n').at(-1);
    return { ...state, step: head === first ? 'empty' : 'landed' };
  }
  const merged = state.behind ? await foresee(repo, at.base, head, GIT_LIMITS.write) : null;
  state.conflicts = some(merged?.conflicts ?? []);

  if (remote) {
    if (!there || (there !== head && (await holds(repo, head, there)))) return state;
    if (there === head) return { ...state, step: 'pushed' };
    return blocked(`${t.branch} on ${remote} has commits that are not here`, [], 'They have to be merged into the task first.', 'pull');
  }
  if (state.conflicts.length) return { ...state, step: 'conflict' };
  if (merged?.error) return blocked(`git could not merge it with ${base}: ${tail(merged.error)}`, [], `That needs git 2.38 or newer. The coder can merge ${base} into the task instead.`, 'merge');
  if (checkout) {
    const list = await changes(repo, ['diff-tree', '-r', at.base, merged?.tree ?? head], GIT_LIMITS.write);
    const { way } = await compare(checkout.path, at.base, list, GIT_LIMITS.write);
    if (way.length) return blocked(`files in your checkout of ${base} are in the way`, way, `Commit or move them in ${checkout.path}. Nothing was changed.`);
  }
  return state;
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
    if (!/^(merge |$)/.test((await git(repo, ['log', '-g', '-1', '--format=%gs', ref])).out)) continue; // somebody else made it there
    throw new Error(`${ref.slice(11)} moved to the merge instead of ${t.baseBranch}: it was checked out in ${dir} while git worked. Before that it was at ${branches.get(ref) ?? at.base}. ${not}.`);
  }
  const { is } = await compare(dir, at.base, list, write);
  const differ = list.filter((c) => String(is.get(c.file)) !== String(was.is.get(c.file)));
  const asMerged = (c: Change) => is.get(c.file)!.includes(c.to);
  const here = differ.filter(asMerged).map((c) => c.file);
  const other = differ.filter((c) => !asMerged(c)).map((c) => c.file);
  const text = here.length
    ? `git stopped half-way. ${not}, but these files of the task are already in your checkout: ${some(here).join(', ')}. Press Merge again to finish.`
    : `${not}${other.length ? '' : ', and your checkout is as it was'}.`;
  throw new Error(`${text}${other.length ? ` These files there are not as they were: ${some(other).join(', ')}.` : ''}\n${tail(r.err)}`);
}

const heads = async (repo: string) =>
  new Map((await git(repo, ['for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads'])).out.split('\n').map((l) => l.split(' ') as [string, string]));

const notMoved = async (repo: string, ref: string, was: string) => `${ref.slice(11)} ${(await commitOf(repo, ref)) === was ? 'did not move' : 'moved on meanwhile, but not to the task'}`;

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
  const r = await git(worktree, ['merge', '--abort'], { limitMs: GIT_LIMITS.write });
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
    const f = await git(repo, ['fetch', '--quiet', '--no-tags', remote, `+${ref}:${tracking}`], { limitMs: fetch, signal, env });
    if (f.ok && !(await holds(repo, head, tracking))) return;
  }
  throw new Error(`${remote} did not take ${t.branch}:\n${tail(r.err) || tail(withoutLogins(r.out))}`);
}
