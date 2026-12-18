// Brings a task's branch into its base. Three rules: the chats go on, the base only ever moves by fast-forward, and the
// task worktree is never touched: a merge commit is made from objects alone, and only a coder resolves conflicts there.
// Without a remote the app merges; with one it pushes the task branch, and the merge is done there. Where a branch
// stands is read from git each time, so it is right after a crash too.

import { existsSync, readdirSync, readlinkSync, rmSync } from 'node:fs';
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

const isModule = (c: Change) => /^160000/.test(c.to ?? c.from!);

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
  staged: Set<string>; // the same, and staged: git takes it as it is
  disk: Map<string, string | null>; // what is there
  before: Map<string, string | null>; // the same, without what goes away with the merge
}

// What stands in a checkout of the base where the merge writes.
async function compare(dir: string, base: string, list: Change[], limitMs: number): Promise<Checkout> {
  const way = new Set<string>();
  const same: Change[] = [];
  const staged = new Set<string>();
  const disk = await contents(dir, list, limitMs);
  const before = new Map(disk);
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
    const parts = file.split('/').slice(0, -1);
    const parent = parts.map((_, i) => parts.slice(0, i + 1).join('/')).find((p) => onDisk(path.join(dir, p))?.isDirectory() === false);
    if (to && parent && !leaves(parent)) {
      way.add(parent);
      continue;
    }
    const entry = index.has(file) ? (index.get(file) ?? null) : from;
    let now = before.get(file) ?? null;
    if (isModule(c) && (now === null || now === 'folder')) now = entry === to ? to : from; // a merge leaves what is in it
    if (from === null && now !== null && leaves(file)) {
      if (now === 'folder') inFolder(file);
      now = null;
    }
    before.set(file, now);
    if (entry === to && now === to) staged.add(file);
    else if (entry === from && (now === from || now === null)) continue; // also a deleted file: nothing to lose
    else if (entry === from && now === to) same.push(c);
    else way.add(file);
  }
  return { way: [...way].sort(), same, staged, disk, before };
}

const listed = (files: Change[]) => files.map((c) => `${c.file}\0`).join('');

// After a fast-forward that failed: takes back what it wrote, and gives the files that are not as they were. A file is
// git's own writing when it was as in the base, or not there, and is now what the merge brings. One that is missing now
// is put back too: there is nothing to lose. Any other content is somebody's, or cut short, and stays. Goes by the last
// commit now: the base may have moved on while git wrote.
async function undo(dir: string, target: string, list: Change[], was: Checkout, limitMs: number): Promise<string[]> {
  const head = new Map((await changes(dir, ['diff-tree', '-r', 'HEAD', target], limitMs)).map((c) => [c.file, c.from]));
  const open = list.filter((c) => head.has(c.file));
  const files = open.filter((c) => !isModule(c));
  const written = await contents(dir, files, limitMs);
  for (const c of files) if (c.to && was.before.get(c.file) === null && written.get(c.file) === c.to) rmSync(path.join(dir, c.file), { force: true });
  const entries = open.filter((c) => !was.staged.has(c.file));
  if (entries.length) await git(dir, ['--literal-pathspecs', 'reset', '--quiet', '--pathspec-from-file=-', '--pathspec-file-nul'], { limitMs, input: listed(entries) });
  const now = await contents(dir, files, limitMs);
  const back = files.filter((c) => head.get(c.file) && was.before.get(c.file) === c.from && [null, c.to].includes(now.get(c.file)!));
  if (back.length) await git(dir, ['checkout-index', '--force', '--index', '-z', '--stdin'], { limitMs, input: listed(back) });
  const end = await contents(dir, files, limitMs);
  const index = new Set((await changes(dir, ['diff-index', '--cached', 'HEAD'], limitMs)).map((c) => c.file));
  const asBefore = (c: Change) => isModule(c) || [was.disk.get(c.file), head.get(c.file)].includes(end.get(c.file));
  return open.filter((c) => !asBefore(c) || (index.has(c.file) && !was.staged.has(c.file))).map((c) => c.file);
}

// The page that compares the branch with its base on GitHub, where a pull request starts; null for any other host.
export function compareLink(remoteUrl: string, base: string, branch: string): string | null {
  const m = /^(?:(?:https?|ssh|git):\/\/(?:[^\s/]*@)?|(?:[^\s/@]+@)?)(?:www\.|ssh\.)?github\.com(?::\d+\/|[:/])\/?([^/\s]+)\/([^/\s?#]+?)(?:\.git)?\/?(?:[?#].*)?$/i.exec(remoteUrl);
  if (!m) return null;
  const enc = (s: string) => s.split('/').map(encodeURIComponent).join('/');
  return `https://github.com/${enc(m[1]!)}/${enc(m[2]!)}/compare/${enc(base)}...${enc(branch)}?expand=1`;
}

// The last answer per worktree: after a busy time on the base it takes many git commands, and the panel asks often.
const landedBefore = new Map<string, { of: string; is: boolean }>();
async function hasLanded(t: TaskBranch, { head, base }: MergeCommits): Promise<boolean> {
  const of = `${head} ${base}`;
  const known = landedBefore.get(t.worktreePath);
  if (known?.of === of) return known.is;
  const is = await landed(t.repoPath, head, base, GIT_LIMITS.write);
  landedBefore.set(t.worktreePath, { of, is });
  return is;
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

  if (await hasLanded(t, at)) {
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
// Throws with the reason when the base did not move, and names the files that are not as before. Call it only in the
// state "ready".
export async function mergeTask(t: TaskBranch, at: MergeCommits, { limits, signal }: MergeOptions = {}): Promise<void> {
  const repo = t.repoPath;
  const { write } = { ...GIT_LIMITS, ...limits };
  const baseRef = `refs/heads/${t.baseBranch}`;
  const target = (await holds(repo, at.head, at.base)) ? at.head : await mergeCommit(t, at, write, signal);
  signal?.throwIfAborted();
  const moved = () => holds(repo, baseRef, target);
  const checkout = (await listWorktrees(repo)).find((w) => w.branch === t.baseBranch);
  // In a checkout nothing may cut it short from here on: not Cancel, not a quit, not a crash of the engine, and the time
  // limit only once the base has moved (a slow post-merge hook). Ended half-way it would leave the user's files in between.
  let said: string;
  let left: string[] = [];
  if (checkout) {
    const dir = checkout.path;
    const list = await changes(repo, ['diff-tree', '-r', at.base, target], write);
    const was = await compare(dir, at.base, list, write);
    if (was.way.length) throw new Error(`Files in your checkout of ${t.baseBranch} are in the way, and nothing was changed: ${some(was.way).join(', ')}`);
    if (was.same.length) await git(dir, ['update-index', '--add', '-z', '--stdin'], { limitMs: write, input: listed(was.same) });
    const r = await git(dir, ['-c', 'core.quotePath=false', 'merge', '--quiet', '--ff-only', '--no-overwrite-ignore', '--no-squash', '--no-autostash', target], { limitMs: write, outlive: true, mayEnd: moved });
    if (await moved()) return;
    said = r.err;
    left = await undo(dir, target, list, was, write);
  } else {
    const r = await git(repo, ['fetch', '--quiet', '--no-tags', '--no-prune', '--no-write-fetch-head', '--no-recurse-submodules', '.', `${target}:${baseRef}`], { limitMs: write, outlive: true });
    if (await moved()) return;
    said = r.err;
  }
  if (left.length) throw new Error(`git did not move ${t.baseBranch}, but left files in ${checkout!.path} that are not as before: ${some(left).join(', ')}. \`git status\` there shows them; \`git restore --staged --worktree <file>\` brings back the last commit.\n${tail(said)}`);
  if (!(await holds(repo, target, baseRef))) throw new Error(`${t.baseBranch} moved on meanwhile and was not changed. Press Merge again.`);
  throw new Error(`git did not move ${t.baseBranch}, and nothing in it was changed:\n${tail(said)}`);
}

// The merge of both as a commit that no branch has yet, as the repository's user, signed when their commits are.
async function mergeCommit(t: TaskBranch, at: MergeCommits, limitMs: number, signal?: AbortSignal): Promise<string> {
  const repo = t.repoPath;
  const { tree, conflicts, error } = await foresee(repo, at.base, at.head, limitMs, signal);
  signal?.throwIfAborted();
  if (!tree) throw new Error(`git could not merge ${t.branch} and ${t.baseBranch}, and nothing was changed: ${error ? tail(error) : `conflicts in ${some(conflicts).join(', ')}`}`);
  const sign = (await git(repo, ['config', '--type=bool', 'commit.gpgSign'])).out === 'true' ? ['-S'] : [];
  const r = await git(repo, ['commit-tree', ...sign, '-p', at.base, '-p', at.head, '-m', `Merge branch '${t.branch}' into ${t.baseBranch}`, tree], { limitMs, signal });
  signal?.throwIfAborted();
  if (!r.ok) throw new Error(`git did not make the merge commit, and nothing was changed:\n${tail(r.err)}`);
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
