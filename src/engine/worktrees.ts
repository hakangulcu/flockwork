// Git worktrees for tasks: made from the newest origin/<base>, found again when the code moves to another
// worktree, and removed on Finish only when nothing in them can be lost. Never forces and never deletes a branch, except
// to take back what a failed start of this very task made.

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, closeSync, constants, cpSync, createReadStream, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, rmdirSync, statSync, writeFileSync, type Stats } from 'node:fs';
import { copyFile, lstat, mkdir, readdir, rm, symlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { FinishBlocker } from '../shared/protocol.js';
import { slug } from '../shared/slug.js';
import { gitCommand } from './git-command.js';
import { gitConfig, NEVER_TIDIES } from './git-config.js';
import { gitFolderAt } from './linked.js';
import { readPlain } from './plain-file.js';
import { runShell, type ShellRun } from './shell.js';
import { submoduleWork } from './submodules.js';
import { lookInto, mergesWith, onlyHere } from './within-reach.js';
import { killTree } from './adapters/common.js';

// How long a git command may take. write: whatever fills, checks or empties a worktree, with the hooks and filters (LFS) it runs.
export const GIT_LIMITS = { read: 60_000, fetch: 5 * 60_000, write: 15 * 60_000 };
export type GitLimits = typeof GIT_LIMITS;
const LS_REMOTE_TIMEOUT_MS = 10_000;
const SETUP_TIMEOUT_MS = 15 * 60_000;
const COPIES_FILE = 'orchestrator-copies.json'; // in the worktree's own git folder: the files copied in, with their hashes
const LOG_TAIL = 4_000;
const OUTPUT_GRACE_MS = 500;

export function worktreesRoot(env: NodeJS.ProcessEnv = process.env): string {
  return env.ORCHESTRATOR_WORKTREES_DIR || path.join(os.homedir(), '.orchestrator', 'worktrees');
}

// The other users of the Mac cannot read what is in it. A disk that knows no such rights leaves it as it is.
export function closeToOthers(root: string): void {
  try {
    if (statSync(root).mode & 0o077) chmodSync(root, 0o700);
  } catch {
    // not there yet, or not the user's
  }
}

export interface GitResult {
  ok: boolean;
  out: string; // trimmed
  raw: string; // as git wrote it
  err: string;
  timedOut: boolean;
}

export interface GitOptions {
  limitMs?: number;
  signal?: AbortSignal; // ends it: the app quits, or the user cancels
  env?: NodeJS.ProcessEnv;
  input?: string;
  outlive?: boolean; // it goes on when the engine dies: what it says goes to a file (read into err), as a lost pipe would end it
  mayEnd?: () => Promise<boolean>; // asked at the limit; false: it gets that long again
}

// Git repeats a remote's address in its messages, with a password or token that is in it. Rather too much is cut than
// too little: up to the last @ (a password may hold a slash), and everything after a ? or #.
export const withoutLogins = (text: string): string => text.replace(/([a-z][\w+.-]*:\/\/)\S*@/gi, '$1').replace(/([a-z][\w+.-]*:\/\/[^\s'"?#]*)[?#][^\s'"]*/gi, '$1');

// How many questions git did not answer: it could not run, was ended, or broke off. (1 is an answer: no, or nothing.) What
// is kept for later is kept only when none of them did.
let unanswered = 0;
export const gitUnanswered = (): number => unanswered;

// Git runs programs that a repository names: hooks, filters, a file watcher, the command that reaches its remote. So each engine
// says in which folders the user lets it (trust.ts). In any other one git is asked only for what it reads out of its own files
// (READS), and reaches no remote for that: it would by itself, for a commit that is not here. Returns what takes it back.
const trusting = new Set<(folder: string) => boolean>();
let guarded = false; // from the first engine on, also when none is left
export function gitWorksOnlyWhere(trusted: (folder: string) => boolean): () => void {
  guarded = true;
  trusting.add(trusted);
  return () => void trusting.delete(trusted);
}
const READS = ['--version', 'check-ref-format', 'rev-parse', 'symbolic-ref', 'for-each-ref', 'remote', 'config --get', 'worktree list'].map((r) => r.split(' '));
export const NO_REMOTE = { GIT_ALLOW_PROTOCOL: '', GIT_NO_LAZY_FETCH: '1' }; // an older git knows only the first, which is enough

export const mayWork = (folder: string): boolean => !guarded || [...trusting].some((t) => t(folder));

// Runs git in its own process group. At its limit it ends with everything it started (ssh, hooks, filters).
export function git(cwd: string, args: string[], { limitMs = GIT_LIMITS.read, signal, env, input, outlive, mayEnd }: GitOptions = {}): Promise<GitResult> {
  const trusted = mayWork(cwd);
  if (!trusted && !READS.some((r) => r.every((word, i) => args[i] === word))) {
    unanswered++;
    return Promise.resolve({ ok: false, out: '', raw: '', err: 'its project is not trusted yet', timedOut: false });
  }
  return new Promise((resolve) => {
    const dir = outlive ? mkdtempSync(path.join(os.tmpdir(), 'orchestrator-git-')) : null;
    const file = dir ? openSync(path.join(dir, 'out'), 'w') : null;
    const given = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_PROGRESS_DELAY: '1000000', ...env, ...(trusted ? {} : NO_REMOTE) };
    const child = spawn(gitCommand(), args, {
      cwd,
      detached: true,
      stdio: [input === undefined ? 'ignore' : 'pipe', file ?? 'pipe', file ?? 'pipe'],
      env: { ...given, ...gitConfig(NEVER_TIDIES, given) },
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let ended: string | null = null; // why it was ended before it was done
    let failed: string | null = null; // why it could not start
    if (file !== null) closeSync(file); // git has its own copy
    child.stdin?.on('error', () => {}); // git ended before it read all of it: its exit code says so
    child.stdin?.end(input);
    child.stdout?.on('data', (d: Buffer) => out.push(d));
    child.stderr?.on('data', (d: Buffer) => err.push(d));
    const end = async (why: string) => {
      // When only something a hook left running still holds its output, git itself is done: its result counts.
      if (child.exitCode === null && child.signalCode === null) {
        ended ??= why;
        await killTree(child);
      }
      child.stdout?.destroy();
      child.stderr?.destroy();
    };
    // Something a hook left running may hold the output open after git has ended: read what is there, then go on.
    let grace: NodeJS.Timeout | undefined;
    const settle = (seen: number) => {
      grace = setTimeout(() => {
        setImmediate(() => (out.length + err.length > seen ? settle(out.length + err.length) : void end('')));
      }, OUTPUT_GRACE_MS);
    };
    child.once('exit', () => settle(out.length + err.length));
    const late = async () => {
      if (!mayEnd || (await mayEnd())) await end(`timed out after ${duration(limitMs)}`);
      else if (child.exitCode === null && child.signalCode === null) timer = setTimeout(() => void late(), limitMs);
    };
    let timer = setTimeout(() => void late(), limitMs);
    const quit = () => void end((signal!.reason as Error).message);
    if (signal?.aborted) quit();
    signal?.addEventListener('abort', quit);
    child.once('error', (e) => (failed = e.message));
    child.once('close', (code) => {
      clearTimeout(timer);
      clearTimeout(grace);
      signal?.removeEventListener('abort', quit);
      const raw = Buffer.concat(out).toString();
      const said = withoutLogins(dir ? readFileSync(path.join(dir, 'out'), 'utf8') : Buffer.concat(err).toString()).trim();
      if (dir) rmSync(dir, { recursive: true, force: true });
      const ok = code === 0 && !ended && !failed;
      if (!ok && (code !== 1 || ended || failed)) unanswered++;
      resolve({ ok, raw, out: raw.trim(), err: ended ?? failed ?? (said || (ok ? '' : `git ${args[0]} failed`)), timedOut: !!ended?.startsWith('timed out') });
    });
  });
}

export const real = (p: string): string => {
  try {
    return realpathSync(p);
  } catch {
    return path.resolve(p);
  }
};

export const inside = (child: string, parent: string): boolean => child === parent || child.startsWith(parent + path.sep);

// Null when `name` is a branch name git takes as given; otherwise why not. Names reach git as arguments,
// so one that starts with "-" could be read as an option.
export async function branchNameProblem(name: string): Promise<string | null> {
  const bad = `"${name}" is not a valid branch name.`;
  if (!name || name.startsWith('-')) return bad;
  const r = await git(os.tmpdir(), ['check-ref-format', '--branch', name]);
  return r.ok && r.out === name ? null : ((await gitProblem()) ?? bad);
}

// Why git does not run here, or null. A new Mac has a stand-in that only says the developer tools are missing.
async function gitProblem(): Promise<string | null> {
  const r = await git(os.tmpdir(), ['--version']);
  if (r.ok) return null;
  return `git does not run on this Mac (${r.err.split('\n')[0]}). Run xcode-select --install in a terminal, then try again.`;
}

// Why git does not take this folder for a repository, from what it said.
function notRepo(repo: string, err: string): string {
  const trust = /git config --global --add safe\.directory .+/.exec(err)?.[0];
  if (trust) return `${repo} belongs to another user of this Mac, so git does nothing in it. If you trust what is in it, run \`${trust}\` in a terminal, then try again.`;
  if (/not a git repository/i.test(err)) return `${repo} is not a git repository. Branches need one for their worktrees.`;
  return `git could not read ${repo}: ${err.split('\n')[0]}`;
}

// Why this folder can hold no project, or null.
export async function repoProblem(repo: string): Promise<string | null> {
  if (!existsSync(repo)) return `There is no folder ${repo}.`;
  const below = await git(repo, ['rev-parse', '--show-prefix']);
  if (!below.ok) return (await gitProblem()) ?? notRepo(repo, below.err);
  if ((await git(repo, ['rev-parse', '--is-inside-work-tree'])).out !== 'true') return `${repo} holds git's own data and no working files. Add the folder with the files.`;
  if (!below.out) return null;
  // Chats, the setup command and the files to copy all run in the worktree's root, so it would not be this folder.
  const root = (await git(repo, ['rev-parse', '--show-toplevel'])).out;
  return `${repo} is a folder inside the repository ${root}. Add that folder instead: branches work in the whole repository.`;
}

// The branches git knows here, newest commit first: local ones (remote null) and fetched remote ones.
export async function branchesOf(repo: string): Promise<{ name: string; remote: string | null }[]> {
  const refs = (await git(repo, ['for-each-ref', '--sort=-committerdate', '--format=%(refname)', 'refs/heads', 'refs/remotes'])).out.split('\n').filter(Boolean);
  return refs.flatMap((r): { name: string; remote: string | null }[] => {
    if (r.startsWith('refs/heads/')) return [{ name: r.slice('refs/heads/'.length), remote: null }];
    const m = /^refs\/remotes\/([^/]+)\/(.+)$/.exec(r);
    return m && m[2] !== 'HEAD' ? [{ name: m[2]!, remote: m[1]! }] : [];
  });
}

// For a git command that reaches a remote: it fails where it would ask for a password or a key's passphrase.
export async function quietSsh(repo: string): Promise<NodeJS.ProcessEnv> {
  const ssh = process.env.GIT_SSH_COMMAND || (await git(repo, ['config', '--get', 'core.sshCommand'])).out || 'ssh';
  return { GIT_ASKPASS: '', SSH_ASKPASS: '', GCM_INTERACTIVE: 'never', GIT_SSH_COMMAND: `${ssh} -oBatchMode=yes` };
}

// The branches the remote has now, fetched or not; none when it does not answer in time. Never asks for a password.
export async function remoteBranches(repo: string, remote: string, timeoutMs = LS_REMOTE_TIMEOUT_MS): Promise<string[]> {
  const quiet = await quietSsh(repo);
  const r = await git(repo, ['ls-remote', '--heads', '--end-of-options', remote], { env: quiet, limitMs: timeoutMs });
  if (!r.ok) return [];
  return r.out.split('\n').flatMap((l) => l.split('\trefs/heads/')[1] ?? []);
}

// Fetches the base branch when the remote's has moved; without a remote there is nothing to do. Throws when the remote does
// not answer. Nothing it runs asks for a password, and it leaves no trace but the fetched branch.
export async function refreshBase(repo: string, base: string, signal?: AbortSignal): Promise<void> {
  const remote = await remoteOf(repo, base);
  if (!remote) return;
  const env = await quietSsh(repo);
  const ref = `refs/heads/${base}`;
  const tracking = `refs/remotes/${remote}/${base}`;
  const r = await git(repo, ['ls-remote', '--end-of-options', remote, ref], { env, signal, limitMs: LS_REMOTE_TIMEOUT_MS });
  if (!r.ok) throw new Error(r.err);
  const tip = r.out.split('\n').find((l) => l.endsWith(`\t${ref}`))?.split('\t')[0];
  if (!tip || tip === (await git(repo, ['rev-parse', '--verify', '--quiet', tracking])).out) return;
  const quiet = ['--quiet', '--no-tags', '--no-prune', '--no-write-fetch-head', '--no-recurse-submodules'];
  const f = await git(repo, ['-c', 'gc.auto=0', '-c', 'maintenance.auto=false', 'fetch', ...quiet, '--end-of-options', remote, `+${ref}:${tracking}`], { env, signal, limitMs: GIT_LIMITS.fetch });
  if (!f.ok) throw new Error(f.err);
}

// Null when `repo` has the branch `base`, locally or on its remote (or is no git repository: repoProblem says
// so); otherwise why not, with the branches it has.
export async function baseBranchProblem(repo: string, base: string): Promise<string | null> {
  if (!existsSync(repo) || !(await git(repo, ['rev-parse', '--git-dir'])).ok) return null;
  const names = new Set((await branchesOf(repo)).map((b) => b.name));
  if (names.has(base)) return null;
  // Picked from the remote's own list: a task's start fetches it.
  const remote = await remoteOf(repo);
  if (remote && mayWork(repo) && (await remoteBranches(repo, remote)).includes(base)) return null;
  if (!names.size) return `${repo} has no branch "${base}". It has no branches yet: make a first commit.`;
  // The likely ones first: the usual bases, then names close to the one given, then the rest by name.
  const want = base.toLowerCase();
  const rank = (name: string) => {
    const usual = USUAL_BASES.indexOf(name);
    if (usual >= 0) return usual;
    const n = name.toLowerCase();
    return n.includes(want) || want.includes(n) || editDistance(n, want) <= 2 ? USUAL_BASES.length : USUAL_BASES.length + 1;
  };
  const list = [...names].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  const more = list.length - SHOWN_BRANCHES;
  const here = `${list.slice(0, SHOWN_BRANCHES).join(', ')}${more > 0 ? `, and ${more} more` : ''}`;
  if (remote && !mayWork(repo)) return `The branch "${base}" is not on this Mac, and the app asks the remote only once you trust the project. Add it on a branch that is here (${here}), and choose the other one in its settings after that.`;
  return `${repo} has no branch "${base}". Branches found: ${here}.`;
}

export const USUAL_BASES = ['main', 'master', 'staging', 'develop', 'dev'];
const SHOWN_BRANCHES = 10;

function editDistance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) row[j] = Math.min(prev[j]! + 1, row[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = row;
  }
  return prev[b.length]!;
}

// Null when `file` (a path in the project's files to copy) may be copied from `repo`; otherwise why not.
export function copyProblem(repo: string, file: string): string | null {
  const refuse = (why: string) => `Refused to copy "${file}": ${why}.`;
  const outside = refuse('only paths inside the repository can be copied');
  if (path.isAbsolute(file)) return outside;
  const rel = path.normalize(file).replace(/[\\/]+$/, '');
  if (rel === '' || rel === '.') return refuse('that is the whole repository');
  if (rel === '..' || rel.startsWith('..' + path.sep)) return outside;
  // macOS file systems ignore case: .GIT is .git.
  if (rel.split(path.sep)[0]!.toLowerCase() === '.git') return refuse("git's own files are never copied");
  const repoReal = real(repo);
  const from = path.join(repoReal, rel);
  if (existsSync(from)) {
    const target = real(from); // follows links: one pointing outside the repository is refused
    if (!inside(target, repoReal) || target === repoReal) return outside;
    if (inside(target.toLowerCase(), path.join(repoReal, '.git').toLowerCase())) return refuse("git's own files are never copied");
  }
  return null;
}

// The remote the base branch follows (when a base is given), else origin, else the first remote; null without remotes.
export async function remoteOf(repo: string, base?: string): Promise<string | null> {
  const remotes = (await git(repo, ['remote'])).out.split('\n').filter(Boolean);
  if (!remotes.length) return null;
  const configured = base ? (await git(repo, ['config', '--get', `branch.${base}.remote`])).out : '';
  if (configured && remotes.includes(configured)) return configured;
  return remotes.includes('origin') ? 'origin' : remotes[0]!;
}

export const hasRef = async (repo: string, ref: string) => (await git(repo, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`])).ok;

export interface WorktreeSpec {
  repoPath: string;
  projectName: string;
  taskName: string;
  baseBranch: string;
  root?: string;
  limits?: Partial<GitLimits>;
  signal?: AbortSignal;
  // Begins at this commit, which is here, and not at the base branch: then nothing is fetched.
  start?: { commit: string; name: string };
  chose?: (place: { path: string; branch: string }) => void; // called before either of them is made
}

export interface MadeWorktree {
  path: string;
  branch: string;
  startPoint: string; // e.g. origin/main
  notes: { level: 'info' | 'warning'; text: string }[];
}

// One name for a repository, whichever of its worktrees the path is.
export async function repoKey(repoPath: string): Promise<string> {
  const common = await git(repoPath, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  return common.ok ? real(common.out) : repoPath;
}

// Fetches, then makes branch task/<slug> from the newest <remote>/<base> (the local base without a remote)
// in <root>/<project>/<task>. A taken branch or folder gets a numeric suffix. A missing base throws before
// anything is made, and a failure after that takes back what this call made. One at a time per repository, whatever
// projects are in it: a name found free stays free.
export const makeWorktree = (spec: WorktreeSpec): Promise<MadeWorktree> => oneAtATime(spec.repoPath, () => makeNext(spec));

async function oneAtATime<T>(repo: string, make: () => Promise<T>): Promise<T> {
  const key = await repoKey(repo);
  const run = (making.get(key) ?? Promise.resolve()).then(make);
  const settled = run.catch(() => {}).then(() => {
    if (making.get(key) === settled) making.delete(key);
  });
  making.set(key, settled);
  return run;
}
const making = new Map<string, Promise<unknown>>();

async function makeNext(spec: WorktreeSpec): Promise<MadeWorktree> {
  const repo = spec.repoPath;
  const base = spec.baseBranch.trim();
  const badName = await branchNameProblem(base);
  if (badName) throw new Error(badName);
  if (!existsSync(repo)) throw new Error(`There is no folder ${repo}, so the branch cannot have its own worktree.`);
  const readable = await git(repo, ['rev-parse', '--git-dir']);
  if (!readable.ok) throw new Error(notRepo(repo, readable.err));
  const limits = { ...GIT_LIMITS, ...spec.limits };
  const { signal } = spec;
  const notes: MadeWorktree['notes'] = [];
  const remote = await remoteOf(repo, base);
  let startPoint: string | null = spec.start?.name ?? null;
  if (spec.start) {
    // nothing to fetch
  } else if (remote) {
    // The remote branch is named in full: a clone of one branch would not keep another one it fetches.
    const tracking = `refs/remotes/${remote}/${base}`;
    const fetched = await git(repo, ['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--no-recurse-submodules', '--end-of-options', remote, `+refs/heads/${base}:${tracking}`], { limitMs: limits.fetch, signal });
    if (!fetched.ok) {
      const why = fetched.err.split('\n').filter(Boolean).at(-1) ?? 'unknown error';
      if (await hasRef(repo, tracking)) {
        startPoint = `${remote}/${base}`;
        notes.push({ level: 'warning', text: `Could not fetch ${remote} (${why}); started from the last fetched ${remote}/${base}, which may be old.` });
      }
    } else if (await hasRef(repo, tracking)) {
      startPoint = `${remote}/${base}`;
      notes.push({ level: 'info', text: `Fetched ${remote}; started from ${remote}/${base}.` });
    }
    if (!startPoint && (await hasRef(repo, `refs/heads/${base}`))) {
      startPoint = base;
      notes.push({ level: 'warning', text: `${remote} has no branch ${base} here; started from the local ${base}.` });
    }
  } else if (await hasRef(repo, `refs/heads/${base}`)) {
    startPoint = base;
    notes.push({ level: 'info', text: `No remote; started from the local ${base}.` });
  }
  if (!startPoint) {
    throw new Error(`The base branch "${base}" does not exist${remote ? ` on ${remote} or` : ''} in ${repo}. Check the project's base branch.`);
  }
  // In full: a tag, or a local branch called origin/main, may have the short name too.
  const startRef = startPoint === base ? `refs/heads/${base}` : `refs/remotes/${startPoint}`;
  const startSha = spec.start?.commit ?? (await git(repo, ['rev-parse', '--verify', '--end-of-options', `${startRef}^{commit}`])).out;

  const root = spec.root ?? worktreesRoot();
  mkdirSync(root, { recursive: true, mode: 0o700 });
  closeToOthers(root);
  const dir = path.join(root, slug(spec.projectName));
  mkdirSync(dir, { recursive: true });
  const name = slug(spec.taskName);
  // Git keeps no branch "task" beside "task/…" ones.
  // In any case of letters: on a Mac's disk task/ABC-1 and task/abc-1 are one file, and hasRef does not see a packed one.
  const heads = new Set((await git(repo, ['for-each-ref', '--format=%(refname)', 'refs/heads'])).out.toLowerCase().split('\n'));
  const blocked = heads.has('refs/heads/task') || (await hasRef(repo, 'refs/heads/task')) || (!!remote && (await hasRef(repo, `refs/remotes/${remote}/task`)));
  const prefix = blocked ? 'task-' : 'task/';
  if (blocked) notes.push({ level: 'info', text: 'This repository has a branch called "task", so git allows no task/… branch beside it: this one starts with task- instead.' });
  // Also taken: a branch below it (task/x/y) and, for a later push, one of that name on the remote.
  const taken = async (branch: string) =>
    heads.has(`refs/heads/${branch}`.toLowerCase()) ||
    (await hasRef(repo, `refs/heads/${branch}`)) ||
    !!(await git(repo, ['for-each-ref', '--count=1', `refs/heads/${branch}`, ...(remote ? [`refs/remotes/${remote}/${branch}`] : [])])).out;
  // A worktree whose folder was moved or is on a disk that is not there still has its entry here.
  const known = (await listWorktrees(repo)).map((w) => w.path);
  if (!known.length) throw new Error(`git could not list the worktrees of ${repo}, so no new one was made.`);
  for (let n = 1; n < 1000; n++) {
    const suffix = n === 1 ? '' : `-${n}`;
    const branch = prefix + name + suffix;
    const where = path.join(dir, name + suffix);
    if (existsSync(where) || known.includes(realParent(where)) || (await taken(branch))) continue;
    signal?.throwIfAborted();
    spec.chose?.({ path: where, branch });
    try {
      mkdirSync(where); // claims the folder: another project of the same name may start a task now too
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') continue;
      throw err;
    }
    // The branch first, on its own: git makes it only if there is none, so a failure after this takes back our own branch.
    // --no-track: the task branch must never push to the base branch by itself.
    const b = await git(repo, [...(await onlyHere(repo)), 'branch', '--no-track', branch, startSha]);
    if (!b.ok) {
      rmdirSync(where);
      if (await taken(branch)) continue; // made by someone else just now
      throw new Error(`Making the branch ${branch}: ${b.err.split('\n').slice(-3).join(' ')}`);
    }
    const r = await git(repo, ['worktree', 'add', '--quiet', where, branch], { limitMs: limits.write, signal });
    if (r.ok) return { path: where, branch, startPoint, notes };
    await rm(where, { recursive: true, force: true, maxRetries: 3 });
    await git(repo, ['worktree', 'remove', '--force', '--force', where]); // only its entry is left; twice: git locks it while it is made
    await git(repo, ['update-ref', '-d', `refs/heads/${branch}`, startSha]); // only while nothing was committed on it
    throw new Error(
      r.timedOut
        ? `Making the worktree ${r.err}. A large checkout or a git hook of this repository may need longer. Nothing was left behind, so you can start it again.`
        : `Making the worktree: ${r.err.split('\n').slice(-3).join(' ')}`,
    );
  }
  throw new Error(`No free branch name for ${prefix}${name}.`);
}

// Takes back a worktree that makeWorktree made, or was making when the app died: its folder with all in it, and its branch while
// nothing was committed there. Only when the folder is that one.
export const unmakeWorktree = (repo: string, made: { path: string; branch: string; start: string }): Promise<void> => oneAtATime(repo, () => unmake(repo, made));

async function unmake(repo: string, made: { path: string; branch: string; start: string }): Promise<void> {
  const there = onDisk(made.path);
  const own = there?.isDirectory() ? ownGitDir(made.path) : null;
  const known = (await listWorktrees(repo)).find((w) => w.path === realParent(made.path));
  if (there && !(known && (!known.branch || known.branch === made.branch)) && (own || !there.isDirectory() || readdirSync(made.path).length)) throw new Error(`the folder ${made.path} is not the one that the app made`);
  if (there) await rm(made.path, { recursive: true, force: true, maxRetries: 3 });
  if (known) await git(repo, ['worktree', 'remove', '--force', '--force', made.path]); // only its entry is left
  if ((await hasRef(repo, `refs/heads/${made.branch}`)) && !(await git(repo, ['update-ref', '-d', `refs/heads/${made.branch}`, made.start])).ok) throw new Error(`the branch ${made.branch} went on, so it stays`);
  if ((await listWorktrees(repo)).some((w) => w.path === realParent(made.path)) || existsSync(made.path)) throw new Error(`the folder ${made.path} could not be removed`);
}

// Where the mixes lie (mix.ts), beside the folders of the projects: no project's folder has this name (slug.ts).
export const mixesIn = (root: string): string => path.join(root, '_mixes');

// Makes the folder of a project's mix at this commit, on no branch.
export const makeMixFolder = (spec: { repoPath: string; projectName: string; commit: string; root: string; signal?: AbortSignal }): Promise<string> =>
  oneAtATime(spec.repoPath, async () => {
    const { repoPath: repo, commit, root, signal } = spec;
    mkdirSync(root, { recursive: true, mode: 0o700 });
    closeToOthers(root);
    mkdirSync(mixesIn(root), { recursive: true });
    const known = (await listWorktrees(repo)).map((w) => w.path);
    for (let n = 1; n < 1000; n++) {
      const where = path.join(mixesIn(root), slug(spec.projectName) + (n === 1 ? '' : `-${n}`));
      if (existsSync(where) || known.includes(realParent(where))) continue;
      signal?.throwIfAborted();
      mkdirSync(where);
      const r = await git(repo, ['worktree', 'add', '--quiet', '--detach', where, commit], { limitMs: GIT_LIMITS.write, signal });
      // It is whole before a hook of the repository runs, which can fail: then git's own mark that it is being made is gone.
      const own = r.ok || r.timedOut || signal?.aborted ? null : ownGitDir(where);
      if (r.ok || (own && !existsSync(path.join(own, 'locked')) && !existsSync(path.join(own, 'index.lock')) && (await git(where, ['diff-index', '--quiet', '--ignore-submodules=dirty', commit])).ok)) return where;
      await rm(where, { recursive: true, force: true, maxRetries: 3 });
      await git(repo, ['worktree', 'remove', '--force', '--force', where]); // only its entry is left
      throw new Error(`Making the folder ${r.timedOut ? r.err : `failed: ${r.err.split('\n').slice(-3).join(' ')}`}. Nothing was left behind.`);
    }
    throw new Error(`No free name for a folder in ${mixesIn(root)}.`);
  });

// Copies the project's files (paths relative to the repository) into a new worktree, and remembers a hash of
// every file copied, so Finish knows an unchanged copy from work. Returns log lines.
// No link leads from the worktree back to the repository: a write in the task would change the user's own files.
export async function copyIntoWorktree(repo: string, worktree: string, files: string[], signal?: AbortSignal): Promise<{ level: 'info' | 'warning'; text: string }[]> {
  const lines: { level: 'info' | 'warning'; text: string }[] = [];
  const copies: Record<string, string> = {};
  const repoReal = real(repo);
  const wt = real(worktree);
  for (const f of files.map((x) => x.trim()).filter(Boolean)) {
    const problem = copyProblem(repo, f);
    if (problem) {
      lines.push({ level: 'warning', text: problem });
      continue;
    }
    const rel = path.normalize(f).replace(/[\\/]+$/, '');
    const from = path.join(repoReal, rel);
    const to = path.join(wt, rel);
    if (!existsSync(from)) {
      lines.push({ level: 'warning', text: `Did not copy ${f}: it is not in ${repo}.` });
      continue;
    }
    try {
      if (!inside(realParent(path.dirname(to)), wt)) throw new Error('a link in the worktree leads out of it');
      await mkdir(path.dirname(to), { recursive: true });
      const job: CopyJob = { repo: repoReal, wt, placed: [{ from: real(from), to }], left: [], signal };
      await copyContent(real(from), to, job);
      const left = job.left.map((l) => `Did not copy ${path.relative(repoReal, l.file)}: ${l.why}.`);
      for (const text of some(left)) lines.push({ level: 'warning', text });
      const copied: string[] = [];
      walk(to, [], (file) => !!copied.push(file));
      for (const file of copied) copies[path.relative(wt, file)] = await hashOf(file);
      if (copied.length) lines.push({ level: 'info', text: `Copied ${f}.` });
    } catch (err) {
      lines.push({ level: 'warning', text: `Could not copy ${f}: ${err instanceof Error ? err.message : String(err)}` });
    }
  }
  const dir = ownGitDir(worktree);
  if (dir) writeFileSync(path.join(dir, COPIES_FILE), JSON.stringify(copies));
  return lines;
}

interface CopyJob {
  repo: string;
  wt: string;
  placed: { from: string; to: string }[]; // what was copied where: nothing is copied twice, so circles end too
  left: { file: string; why: string }[];
  signal?: AbortSignal;
}

// Copies a file or folder (its real path). A link in it leads to the copy of its target when there is one, else to the same
// place in the worktree when something is there; only for a target that is in neither is the content copied.
async function copyContent(from: string, to: string, job: CopyJob): Promise<void> {
  job.signal?.throwIfAborted();
  try {
    const st = await lstat(from);
    const there = lstatSync(to, { throwIfNoEntry: false });
    if (there?.isSymbolicLink()) rmSync(to); // it would be written through
    if (st.isFile()) return await copyFile(from, to, constants.COPYFILE_FICLONE);
    if (!st.isSymbolicLink() && !st.isDirectory()) throw new Error('it is not a file, a folder or a link');
    if (st.isSymbolicLink() && !existsSync(from)) throw new Error('the link leads to nothing');
    const target = real(from);
    const outside = !inside(target, job.repo) || target === job.repo || inside(target.toLowerCase(), path.join(job.repo, '.git').toLowerCase());
    if (st.isSymbolicLink() && outside) throw new Error('the link leads out of the repository');
    const placed = job.placed.find((p) => inside(target, p.from));
    const copy = placed && path.join(placed.to, path.relative(placed.from, target));
    if (copy === to) {
      await mkdir(to, { recursive: true });
      for (const name of await readdir(from)) await copyContent(path.join(from, name), path.join(to, name), job);
      return;
    }
    const same = path.join(job.wt, path.relative(job.repo, target));
    const leadsTo = copy ?? (st.isSymbolicLink() && existsSync(same) && inside(real(same), job.wt) && !inside(to, same) ? same : null);
    if (leadsTo) {
      if (there?.isFile()) rmSync(to);
      return await symlink(path.relative(path.dirname(to), leadsTo) || '.', to);
    }
    job.placed.push({ from: target, to });
    await copyContent(target, to, job);
  } catch (err) {
    job.signal?.throwIfAborted();
    job.left.push({ file: from, why: err instanceof Error ? err.message : String(err) });
  }
}

async function hashOf(file: string): Promise<string> {
  if (lstatSync(file).isSymbolicLink()) return fingerprint(file);
  const h = createHash('sha256');
  for await (const part of createReadStream(file)) h.update(part as Buffer);
  return h.digest('hex');
}

// A file's content hash (a link's target for a link).
function fingerprint(file: string): string {
  const st = lstatSync(file);
  if (!st.isSymbolicLink() && !st.isFile()) throw new Error(`${file} is not a file`); // reading a pipe would never end
  const h = createHash('sha256');
  h.update(st.isSymbolicLink() ? `link:${readlinkSync(file)}` : readFileSync(file));
  return h.digest('hex');
}

// Calls `visit` with every file (and link) under `p` (or `p` itself), skipping the folders in `skip`.
// Stops when `visit` returns false; returns false then.
function walk(p: string, skip: string[], visit: (file: string) => boolean): boolean {
  if (skip.some((x) => inside(p, x))) return true;
  let st;
  try {
    st = lstatSync(p);
  } catch {
    return true;
  }
  if (!st.isDirectory()) return visit(p);
  for (const name of readdirSync(p).sort()) if (!walk(path.join(p, name), skip, visit)) return false;
  return true;
}

// The worktree's own git folder (.git/worktrees/<name> of the repository), or null.
export function ownGitDir(worktree: string): string | null {
  try {
    const dotGit = path.join(worktree, '.git');
    if (statSync(dotGit).isDirectory()) return dotGit;
    return gitFolderAt(worktree);
  } catch {
    return null;
  }
}

export function readCopies(worktree: string): Record<string, string> {
  const dir = ownGitDir(worktree);
  try {
    return dir ? (JSON.parse(readPlain(path.join(dir, COPIES_FILE))) as Record<string, string>) : {};
  } catch {
    return {};
  }
}

export interface SetupRun extends Pick<ShellRun, 'end' | 'gone' | 'pid'> {
  done: Promise<{ ok: boolean; text: string; how: string }>; // how: it ended, in a few words
}

const duration = (ms: number) => (ms >= 60_000 ? `${Math.round(ms / 60_000)} min` : `${Math.round(ms / 1000)} s`);

// Runs the project's setup command in the worktree; a timeout ends it with everything it started.
export function runSetup(command: string, cwd: string, timeoutMs = SETUP_TIMEOUT_MS): SetupRun {
  let out = '';
  const run = runShell(command, cwd, (text) => {
    out = (out + text).slice(-LOG_TAIL * 2);
  });
  const timer = setTimeout(() => run.stop(`Setup command "${command}" timed out after ${duration(timeoutMs)} and was stopped.`), timeoutMs);
  const done = run.done.then(({ code, signal, error, ended }) => {
    clearTimeout(timer);
    const ok = code === 0 && !ended;
    const head =
      ended ?? (error ? `Setup command "${command}" could not start: ${error}` : ok ? `Setup command "${command}" finished.` : `Setup command "${command}" failed (${signal ?? `exit ${code}`}).`);
    const tail = out.trim().slice(-LOG_TAIL);
    const how = ended ? (/ timed out /.test(ended) ? `did not end within ${duration(timeoutMs)}` : 'was stopped') : error ? 'could not start' : signal ? `was ended (${signal})` : `ended with code ${code}`;
    return { ok, text: tail ? `${head}\n${tail}` : head, how };
  });
  return { done, gone: run.gone, end: run.end, pid: run.pid };
}

/* ---------- worktrees of a repository ---------- */

export interface WorktreeInfo {
  path: string; // real path
  branch: string | null; // null = detached
  head: string;
  locked: boolean; // git keeps a locked worktree
}

export async function listWorktrees(repo: string): Promise<WorktreeInfo[]> {
  const r = await git(repo, ['worktree', 'list', '--porcelain']);
  if (!r.ok) return [];
  const list: WorktreeInfo[] = [];
  for (const block of r.out.split(/\n\n+/)) {
    const lines = block.split('\n');
    const wt = lines.find((l) => l.startsWith('worktree '))?.slice(9);
    if (!wt) continue;
    const branch = lines.find((l) => l.startsWith('branch '))?.slice(7).replace(/^refs\/heads\//, '') ?? null;
    const head = lines.find((l) => l.startsWith('HEAD '))?.slice(5) ?? '';
    list.push({ path: real(wt), branch, head, locked: lines.some((l) => /^locked\b/.test(l)) });
  }
  return list;
}

// The worktrees made inside a task worktree (real paths).
export async function nestedWorktrees(repo: string, taskWorktree: string): Promise<string[]> {
  const task = real(taskWorktree);
  return (await listWorktrees(repo)).map((w) => w.path).filter((p) => p !== task && inside(p, task));
}

const branchLabel = (w: WorktreeInfo) => w.branch ?? `detached at ${w.head.slice(0, 7)}`;

// When the worktree last changed in git's eyes (a commit, a checkout or staging).
async function lastActivity(w: WorktreeInfo): Promise<number> {
  const dir = (await git(w.path, ['rev-parse', '--absolute-git-dir'])).out;
  let t = 0;
  for (const f of ['HEAD', 'index', 'logs/HEAD']) {
    try {
      t = Math.max(t, statSync(path.join(dir, f)).mtimeMs);
    } catch {
      // not there yet
    }
  }
  return t;
}

// Where the code of a task really is, after a turn of one of its chats:
// 1. the worktree of the repository a chat edited a file in during the turn (the last edit wins);
// 2. else a worktree that appeared under the task worktree since the last check (a subagent's, e.g. .claude/worktrees/x);
//    `known` lists the ones seen before, null when not known (after a restart): then this step is skipped;
// 3. else the code worktree found before, while it exists; 4. else the task worktree.
// The branch is read from git, so a branch switched inside a worktree shows too. `nested` is for the next `known`.
export async function findCode(
  repo: string,
  taskWorktree: string,
  editedPaths: string[],
  previous: string | null,
  known: string[] | null,
): Promise<{ path: string; branch: string; nested: string[] } | null> {
  const all = await listWorktrees(repo);
  const task = real(taskWorktree);
  const own = all.find((w) => w.path === task);
  if (!own) return null;
  const nested = all.filter((w) => w.path !== task && inside(w.path, task));
  const at = (w: WorktreeInfo) => ({ path: w.path, branch: branchLabel(w), nested: nested.map((n) => n.path) });
  // The innermost worktree that holds a path: a nested worktree wins over the task worktree around it.
  const holder = (p: string) => all.filter((w) => inside(p, w.path)).sort((a, b) => b.path.length - a.path.length)[0];
  for (const p of [...editedPaths].reverse()) {
    const w = holder(realParent(path.isAbsolute(p) ? p : path.join(task, p)));
    if (w) return at(w);
  }
  const fresh = known ? nested.filter((n) => !known.includes(n.path)) : [];
  if (fresh.length) {
    const times = await Promise.all(fresh.map(lastActivity));
    return at(fresh[times.indexOf(Math.max(...times))]!);
  }
  const prev = previous ? all.find((w) => w.path === real(previous)) : undefined;
  return at(prev ?? own);
}

// The real path of a file that may not exist (yet): its nearest existing folder, resolved, plus the rest.
export function realParent(p: string): string {
  let cur = path.resolve(p);
  const rest: string[] = [];
  while (!existsSync(cur)) {
    const up = path.dirname(cur);
    if (up === cur) break;
    rest.unshift(path.basename(cur));
    cur = up;
  }
  return path.join(real(cur), ...rest);
}

/* ---------- finishing ---------- */

// Ignored folders that tools make again (caches, dependencies), and .DS_Store files: removing them loses nothing.
// A folder name counts only for a folder: a file named venv is somebody's file.
const CACHE_DIRS = new Set(['node_modules', '.venv', 'venv', '__pycache__', '.pytest_cache', '.mypy_cache', '.ruff_cache', '.tox']);
const CACHE_FILES = new Set(['.DS_Store']);
function regenerable(rel: string, isDir: boolean): string | undefined {
  const parts = rel.split(/[\\/]/).filter(Boolean);
  const dirs = isDir ? parts : parts.slice(0, -1);
  const dir = dirs.find((part) => CACHE_DIRS.has(part));
  if (dir) return dir;
  const last = parts.at(-1);
  return !isDir && last && CACHE_FILES.has(last) ? last : undefined;
}

interface Unsaved {
  changed: string[]; // changed or untracked files
  hidden: string[]; // changed files git was told to take as unchanged (skip-worktree, assume-unchanged)
  submodules: boolean; // git removes no worktree with submodules
  ignored: string[]; // git's entries (a folder ends in /) with ignored files that are neither caches nor unchanged copies
  caches: Map<string, number>; // ignored caches and dependency folders, by name
  untrackedCopies: string[]; // unchanged copies git does not ignore: git removes a worktree only without untracked files
}

// Is `file` an unchanged copy of one of the project's files to copy? With `project`, only while the project still has the
// same: else this may be the last one. A link that the app made holds nothing itself.
function isCopy(wt: string, copies: Record<string, string>, file: string, project?: string): boolean {
  const rel = path.relative(wt, file);
  try {
    if (copies[rel] === undefined || copies[rel] !== fingerprint(file)) return false;
    return !project || lstatSync(file).isSymbolicLink() || copies[rel] === fingerprint(real(path.join(project, rel)));
  } catch {
    return false; // unreadable: not known to be a copy
  }
}

// Says whether an ignored file is somebody's work: not an unchanged copy of the project's files to copy, nor a cache.
function ignoredWork(wt: string, copies: Record<string, string>, caches: Map<string, number> | null, project?: string) {
  return (file: string): boolean => {
    const rel = path.relative(wt, file);
    if (isCopy(wt, copies, file, project)) return false;
    const cache = regenerable(rel, false);
    if (cache) {
      caches?.set(cache, (caches.get(cache) ?? 0) + 1);
      return false;
    }
    return true;
  };
}

// What removing a worktree would lose. Worktrees inside it (`skip`) are checked on their own. A string is git's error.
// --untracked-files=normal: a status.showUntrackedFiles=no setting must not hide work (and "all" would list
// every file inside an ignored node_modules).
export async function unsavedFiles(wt: string, skip: string[], copies: Record<string, string>, limitMs: number, project?: string): Promise<Unsaved | string> {
  const status = await (await lookInto(wt, { limitMs }))(['status', '--porcelain', '-z', '--ignored', '--untracked-files=normal']);
  if (!status.ok) return status.err;
  const files = await indexOf(wt, limitMs);
  if (typeof files === 'string') return files;
  const tokens = status.raw.split('\0').filter(Boolean);
  const out: Unsaved = { changed: [], hidden: await hiddenEdits(wt, files, limitMs), submodules: files.some((f) => f.mode === '160000'), ignored: [], caches: new Map(), untrackedCopies: [] };
  const work = ignoredWork(wt, copies, out.caches, project);
  for (let i = 0; i < tokens.length; i++) {
    const code = tokens[i]!.slice(0, 2);
    const rel = tokens[i]!.slice(3);
    if (/[RC]/.test(code)) i++; // a rename or copy carries its old path next
    if (code !== '??' && code !== '!!') {
      out.changed.push(rel);
      continue;
    }
    if (code === '??') {
      walk(path.join(wt, rel), skip, (file) => {
        if (isCopy(wt, copies, file, project)) out.untrackedCopies.push(file);
        else out.changed.push(path.relative(wt, file));
        return true;
      });
      continue;
    }
    const whole = rel.endsWith('/') ? regenerable(rel, true) : undefined;
    if (whole) {
      out.caches.set(whole, (out.caches.get(whole) ?? 0) + 1); // git lists an ignored folder once: no need to look inside
      continue;
    }
    // One file of somebody's work is enough to name the entry.
    if (!walk(path.join(wt, rel), skip, (file) => !work(file))) out.ignored.push(rel);
  }
  out.ignored.sort();
  return out;
}

interface Indexed {
  tag: string;
  mode: string;
  hash: string;
  file: string;
}

// The files that git has in its index there. A string is git's error.
async function indexOf(wt: string, limitMs: number): Promise<Indexed[] | string> {
  const index = await git(wt, ['ls-files', '-v', '-s', '-z'], { limitMs });
  if (!index.ok) return index.err;
  return index.raw.split('\0').flatMap((l) => {
    const m = /^(\S) (\d+) (\w+) \d\t([^]+)$/.exec(l);
    return m ? [{ tag: m[1]!, mode: m[2]!, hash: m[3]!, file: m[4]! }] : [];
  });
}

// The changed files there that git was told to take as unchanged.
export async function hiddenIn(wt: string, limitMs: number): Promise<string[]> {
  const files = await indexOf(wt, limitMs);
  if (typeof files === 'string') throw new Error(`git could not list the files: ${files}`);
  return hiddenEdits(wt, files, limitMs);
}

// Undefined when nothing is there, also when a file stands where one of its folders was.
export function onDisk(p: string): Stats | undefined {
  try {
    return lstatSync(p, { throwIfNoEntry: false });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOTDIR') return undefined;
    throw err;
  }
}

// The files git takes as unchanged whatever is in them (tag S: skip-worktree, a small letter: assume-unchanged), and that
// are changed all the same. One that is not on disk is left out: a sparse checkout, or nothing to lose.
async function hiddenEdits(wt: string, files: Indexed[], limitMs: number): Promise<string[]> {
  const flagged: typeof files = [];
  const edited: string[] = [];
  for (const f of files) {
    const st = /[Sa-z]/.test(f.tag) && f.mode !== '160000' ? onDisk(path.join(wt, f.file)) : undefined;
    if (!st) continue;
    if (st.isFile() && f.mode !== '120000') flagged.push(f);
    else if (!st.isSymbolicLink() || f.mode !== '120000' || blobHash(readlinkSync(path.join(wt, f.file), 'buffer'), f.hash.length) !== f.hash) edited.push(f.file);
  }
  const now = await hashes(wt, flagged.map((f) => f.file), limitMs);
  edited.push(...flagged.filter((f, n) => now[n] !== f.hash).map((f) => f.file));
  return edited.sort();
}

// The names git would give to what is in these files now; undefined where it could not read them.
export async function hashes(wt: string, files: string[], limitMs: number): Promise<(string | undefined)[]> {
  const found: (string | undefined)[] = [];
  for (let i = 0; i < files.length; i += 500) {
    const some = files.slice(i, i + 500);
    const r = await git(wt, ['hash-object', '--', ...some], { limitMs });
    const now = r.ok ? r.out.split('\n') : [];
    found.push(...some.map((_, n) => now[n]));
  }
  return found;
}

// The name git gives to this content, in a repository with names of this length.
export const blobHash = (content: Buffer, length: number) =>
  createHash(length === 64 ? 'sha256' : 'sha1').update(`blob ${content.length}\0`).update(content).digest('hex');

// What git is in the middle of in a worktree; null for nothing. Its git folder then holds work of its own (a rebase's
// autostash, what is still to be picked), and a clean status says nothing about that.
export function inProgress(worktree: string): string | null {
  const dir = ownGitDir(worktree);
  if (!dir) return 'git operation that could not be read';
  const signs: [file: string, what: string][] = [
    ['rebase-apply/applying', 'git am'],
    ['rebase-apply', 'rebase'],
    ['rebase-merge', 'rebase'],
    ['MERGE_HEAD', 'merge'],
    ['MERGE_AUTOSTASH', 'merge'],
    ['CHERRY_PICK_HEAD', 'cherry-pick'],
    ['REVERT_HEAD', 'revert'],
    ['sequencer', 'cherry-pick or revert'],
    ['BISECT_LOG', 'bisect'],
  ];
  return signs.find(([file]) => existsSync(path.join(dir, file)))?.[1] ?? null;
}

// Commits that no branch, remote or tag reaches, and no branch's own log names: only this worktree's log of HEAD still
// does, and it goes with the worktree. Throws when git cannot tell.
async function looseCommits(repo: string, w: WorktreeInfo, limitMs: number): Promise<string[]> {
  const ask = async (cwd: string, args: string[], input?: string) => {
    const r = await git(cwd, args, { limitMs, input });
    if (!r.ok) throw new Error(r.err);
    return r.out.split('\n').filter(Boolean);
  };
  const branches = new Set(await ask(repo, ['for-each-ref', '--format=%(refname)', 'refs/heads']));
  const been: string[] = [w.head];
  // The steps of a rebase of a branch are git's own, made out of commits the branch's log names. When it finished, the
  // branch has their result; when it was given up, what was resolved or edited on the way still counts.
  let rebase: 'finish' | 'abort' | null = null;
  for (const line of await ask(w.path, ['log', '-g', '--no-show-signature', '--format=%H %gs', 'HEAD'])) {
    const [, commit, what] = /^(\w+) ?(.*)$/.exec(line)!;
    const [, step, branch] = /^rebase\b.*\((\w+)\)(?:: returning to (refs\/heads\/.+))?/.exec(what!) ?? [];
    if ((step === 'finish' || step === 'abort') && branch && branches.has(branch)) rebase = step;
    const own = rebase && step && (rebase === 'finish' || !['continue', 'edit', 'reword'].includes(step));
    if (step === 'start') rebase = null;
    if (!own) been.push(commit!);
  }
  const kept = branches.size ? await ask(repo, ['log', '-g', '--no-show-signature', '--format=%H', '--branches']) : [];
  const input = [...new Set(been), ...[...new Set(kept)].map((c) => `^${c}`)].join('\n');
  // Asked in the repository: a ref of this worktree alone (refs/bisect) goes with it.
  return ask(repo, ['rev-list', '--stdin', '--not', '--glob=refs/*'], `${input}\n`);
}

// Whether `base` has everything that the commits of `head` changed: it holds `head` itself, or merging `head` into it, or
// into one of its earlier commits, would change nothing. So it also knows a squash or a rebase merge, and one that was
// edited further or reverted later. Compares whole files: work that differs in a space has not landed.
// `signal` ends it with its reason: half an answer is none.
export async function landed(repo: string, head: string, base: string, limitMs = GIT_LIMITS.read, signal?: AbortSignal): Promise<boolean> {
  if ((await git(repo, ['merge-base', '--is-ancestor', '--end-of-options', head, base])).ok) return true;
  const fork = (await git(repo, ['merge-base', '--end-of-options', head, base])).out;
  if (!fork) return false;
  // The user's merge drivers could throw `head`'s side away ("ours"): each of them counts as a conflict here.
  const drivers = (await git(repo, ['config', '-z', '--name-only', '--get-regexp', '^merge\\..*\\.driver$'])).out.split('\0').filter(Boolean);
  const merge = [...drivers.flatMap((d) => ['-c', `${d}=false`]), 'merge-tree', '--write-tree', '--no-messages'];
  const files = (await git(repo, ['diff', '--name-only', '--no-renames', '-z', fork, head], { limitMs, signal })).raw.split('\0').filter(Boolean);
  const env = await mergesWith(repo, head, { limitMs, signal });
  const commits = ['log', '--first-parent', '--no-show-signature', '--format=%H %T'];
  const now = await git(repo, [...commits, '-n1', '--end-of-options', base]);
  // The commits of the base since then that touched the same files; the newest 200 are enough to look at.
  const before = files.length > 1_000 ? commits : ['--literal-pathspecs', ...commits];
  const since = await git(repo, [...before, '-n200', `^${head}`, base, '--', ...(files.length > 1_000 ? [] : files)], { limitMs, signal });
  for (const line of new Set([...now.out.split('\n'), ...since.out.split('\n')])) {
    const [commit, tree] = line.split(' ');
    if (!commit || !tree) continue;
    signal?.throwIfAborted();
    const merged = await git(repo, [...merge, commit, head], { limitMs, signal, env });
    if (merged.ok && merged.out === tree) return true;
  }
  signal?.throwIfAborted();
  return false;
}

// Files in `entries` written since `since`, so after the user saw the list; caches do not count.
export function writtenSince(wt: string, entries: string[], skip: string[], since: number): string[] {
  const found: string[] = [];
  const look = (p: string) => {
    const st: Stats | undefined = lstatSync(p, { throwIfNoEntry: false });
    if (!st || skip.some((x) => inside(p, x)) || regenerable(path.relative(wt, p), st.isDirectory())) return;
    // A folder too: one moved in brings files with old times.
    // `since` is cut to whole milliseconds: what was written within that one was there when git was asked.
    if (Math.max(st.mtimeMs, st.ctimeMs) >= since + 1) found.push(path.relative(wt, p) + (st.isDirectory() ? '/' : ''));
    if (st.isDirectory()) for (const name of readdirSync(p)) look(path.join(p, name));
  };
  for (const rel of entries) look(path.join(wt, rel));
  const files = found.filter((f) => !f.endsWith('/'));
  return files.length ? files : found;
}

// Deletes the ignored files in `entries` that are somebody's work (the ones the user agreed to lose).
function deleteIgnoredWork(wt: string, entries: string[], skip: string[], copies: Record<string, string>, project: string): void {
  const work = ignoredWork(wt, copies, null, project);
  for (const rel of entries) {
    walk(path.join(wt, rel), skip, (file) => {
      if (work(file)) rmSync(file, { force: true });
      return true;
    });
  }
}

// Moves a file, also to another file system.
function move(from: string, to: string): void {
  mkdirSync(path.dirname(to), { recursive: true });
  try {
    renameSync(from, to);
  } catch {
    cpSync(from, to, { force: true });
    rmSync(from, { force: true });
  }
}

// The entries of the repository's one stash that were made on these branches.
async function stashesOf(repo: string, branches: (string | null)[]): Promise<string[]> {
  const list = (await git(repo, ['stash', 'list', '--no-show-signature', '--format=%gd %gs'])).out.split('\n');
  return list.flatMap((line) => {
    const [, entry, branch] = /^(\S+) (?:WIP on|On) ([^:]+):/.exec(line) ?? [];
    return entry && branches.includes(branch!) ? [entry] : [];
  });
}

// Whether nothing is left of a folder; an empty one goes.
function emptied(dir: string): boolean {
  try {
    rmdirSync(dir);
  } catch {
    // files are in it, or it is gone
  }
  return !existsSync(dir);
}

export interface FinishSpec {
  repoPath: string;
  worktreePath: string;
  baseBranch: string;
  codeWorktreePath: string | null;
  branch: string | null; // the task's own branch, also when the worktree is on another one
  // Ignored entries the user agreed to delete, as an earlier outcome listed them, and that outcome's checkedAt.
  deleteIgnored?: { entries: string[]; listedAt: string };
  checkOnly?: boolean; // removes nothing: no blockers in the outcome means it could be removed
  fetched?: boolean; // the remote was asked a moment ago
  forOther?: boolean; // the user keeps another task instead (keep_one): the commits on its own branch, which stays, do not keep it
  inUse?: () => Promise<FinishBlocker[]>; // who works in it now, asked last, after the slow checks
  limits?: Partial<GitLimits>;
  signal?: AbortSignal;
}

export interface FinishOutcome {
  removed: boolean;
  text: string;
  warnings: string[];
  blockers: FinishBlocker[]; // what keeps the worktree
  ignored: string[]; // kept only for these ignored entries (paths from the task worktree): the user may delete them
  checkedAt: string;
}

const SHOWN_ITEMS = 20;
export const some = (items: string[]): string[] => [...items.slice(0, SHOWN_ITEMS), ...(items.length > SHOWN_ITEMS ? [`and ${items.length - SHOWN_ITEMS} more`] : [])];
const said = (b: FinishBlocker) => b.text + (b.items.length ? `: ${b.items.slice(0, 10).join(', ')}${b.items.length > 10 ? ', and more' : ''}` : '');

// Removes the task worktree (and worktrees made inside it) only when none has uncommitted changes or ignored files
// that are somebody's work, and every branch in them, and the code branch, is pushed or landed in <remote>/<base>
// (the local base without a remote). A code worktree elsewhere (the main checkout, another task's) is checked for
// uncommitted changes and its branch only, and never removed. Never forces, never deletes a branch.
export async function finishWorktree(spec: FinishSpec): Promise<FinishOutcome> {
  const repo = spec.repoPath;
  const limits = { ...GIT_LIMITS, ...spec.limits };
  const { signal } = spec;
  const checkedAt = new Date().toISOString();
  const warnings: string[] = [];
  const where = spec.worktreePath;
  const blockers: (FinishBlocker & { ignoredOnly?: boolean })[] = [];
  const kept = (ignored: string[] = [], deleted = ''): FinishOutcome => ({
    removed: false,
    text: blockers.length ? `Kept the worktree at ${where}: ${blockers.map(said).join('; ')}.${deleted || ' Nothing was deleted.'}` : `Nothing keeps the worktree at ${where}.`,
    warnings,
    blockers: blockers.map(({ text, items, fix }) => ({ text, items, fix })),
    ignored,
    checkedAt,
  });
  if (!existsSync(where)) {
    return { removed: true, text: `The worktree at ${where} was gone already. Its branch stays.`, warnings, blockers: [], ignored: [], checkedAt };
  }
  const all = await listWorktrees(repo);
  const task = real(where);
  const own = all.find((w) => w.path === task);
  if (!own) {
    blockers.push({ text: `git in ${repo} does not know this worktree`, items: [], fix: `If the repository was moved, run \`git worktree repair ${where}\` in it and try again.` });
    return kept();
  }
  if (own === all[0] || onDisk(where)?.isSymbolicLink()) {
    blockers.push({ text: 'its folder leads to another one now', items: [], fix: `Look at ${where}: the app removes no folder that it did not make.` });
    return kept();
  }
  const nested = all.filter((w) => w.path !== task && inside(w.path, task));
  const code = spec.codeWorktreePath ? all.find((w) => w.path === real(spec.codeWorktreePath!)) : undefined;
  const removing = [...nested, own];
  const toCheck = [...removing];
  if (code && !toCheck.includes(code)) toCheck.push(code);

  const remote = await remoteOf(repo, spec.baseBranch);
  if (remote && !spec.fetched) {
    const fetch = (...refs: string[]) => git(repo, ['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--no-recurse-submodules', remote, ...refs], { limitMs: limits.fetch, signal });
    const f = await fetch();
    if (!f.ok) warnings.push(`Could not fetch ${remote} (${f.err.split('\n').at(-1)}); checked against what was last fetched.`);
    else if (!(await git(repo, ['config', '--get-all', `remote.${remote}.fetch`])).out.includes('refs/heads/*')) {
      // A clone of one branch fetches only that one: ask for the base and the task's branches by name.
      for (const b of new Set([spec.baseBranch, ...(spec.branch ? [spec.branch] : []), ...toCheck.flatMap((w) => w.branch ?? [])])) await fetch(`+refs/heads/${b}:refs/remotes/${remote}/${b}`);
    }
  }
  const base = remote ? `${remote}/${spec.baseBranch}` : spec.baseBranch;
  const baseRef = remote ? `refs/remotes/${base}` : `refs/heads/${base}`;
  const isSafe = async (commit: string) =>
    (!!remote && !!(await git(repo, ['for-each-ref', '--count=1', '--contains', commit, `refs/remotes/${remote}`])).out) ||
    (await landed(repo, commit, baseRef, limits.write));
  const describe = async (...range: string[]) => some((await git(repo, ['log', '--no-show-signature', '--format=%h %s', ...range])).out.split('\n').filter(Boolean));

  const copies = readCopies(task);
  const caches = new Map<string, number>();
  const putAside: string[] = [];
  const ignoredBy: { w: WorktreeInfo; entries: string[]; skip: string[] }[] = [];
  const ignored: string[] = []; // from the task worktree, for the user
  // Says that a branch is neither pushed nor merged, with its commits.
  const notSafe = async (label: string, tip: string, fix: string) => {
    if (spec.forOther && label === spec.branch) return;
    blockers.push({
      text: remote ? `${label} is not pushed to ${remote} or merged into ${base}` : `${label} is not merged into ${base}`,
      items: await describe(tip, '--not', ...(remote ? [`--remotes=${remote}`] : [baseRef])),
      fix,
    });
  };
  // Another press asks for it then, so the words of this one's buttons would be wrong.
  const [again, anyway] = spec.forOther ? ['try again', 'close the branch with its worktree kept'] : ['press Finish again', 'choose Finish anyway'];
  const landIt = (branch: string) => (remote ? `Push ${branch}, or merge it into ${base}.` : `Merge ${branch} into ${base}.`);
  for (const w of toCheck) {
    const shown = w === own ? 'the worktree' : `the worktree at ${w.path}`;
    const skip = nested.map((n) => n.path).filter((n) => n !== w.path);
    if (!existsSync(w.path)) {
      blockers.push({ text: `the folder of ${shown} is gone, but git still lists it`, items: [], fix: `If nobody needs it back, run \`git worktree prune\` in ${repo}. ${w.branch ? 'Its branch stays.' : `It was on no branch: keep its commit first with \`git branch <name> ${w.head.slice(0, 7)}\`.`}` });
      continue;
    }
    const files = await unsavedFiles(w.path, skip, w === own ? copies : {}, limits.write, repo);
    if (typeof files === 'string') {
      blockers.push({ text: `git could not read ${shown}: ${files}`, items: [], fix: `Run \`git status\` in ${w.path} to see why.` });
      continue;
    }
    const count = (n: number) => `${n} ${n === 1 ? 'file' : 'files'}`;
    if (files.changed.length) {
      blockers.push({ text: `${shown} has uncommitted changes (${count(files.changed.length)})`, items: some(files.changed), fix: 'Commit them, or ask the implementer to; delete what nobody needs.' });
    }
    if (removing.includes(w)) {
      // Only what is removed loses its ignored files, its hidden edits and its own log.
      if (files.hidden.length) {
        blockers.push({
          text: `${shown} has changes hidden from git (${count(files.hidden.length)})`,
          items: some(files.hidden),
          fix: `Run \`git update-index --no-skip-worktree --no-assume-unchanged <file>\` in ${w.path}, then commit or undo them.`,
        });
      }
      if (files.submodules || existsSync(path.join(ownGitDir(w.path) ?? w.path, 'modules'))) {
        const work = await submoduleWork(w.path, limits.write);
        blockers.push({
          text: `${shown} has submodules, and git removes no worktree with submodules${work.length ? '. Not committed, or on no remote branch, in them' : ''}`,
          items: some(work),
          fix: `${work.length ? `Commit and push what you need of that, in ${w.path}. ` : ''}${spec.forOther ? 'The branch can also be closed with its worktree left to you' : 'Finish anyway closes the branch and leaves the worktree to you'}.`,
        });
      }
      if (w.locked) blockers.push({ text: `${shown} is locked in git`, items: [], fix: `Run \`git worktree unlock ${w.path}\` in ${repo}.` });
      const doing = inProgress(w.path);
      if (doing) blockers.push({ text: `a ${doing} is not finished in ${shown}`, items: [], fix: `Finish it in ${w.path}, or give it up (\`git status\` there says how).` });
      try {
        const loose: string[] = [];
        // Each on its own: a commit and the one that undoes it change nothing together, and are still work.
        for (const c of await looseCommits(repo, w, limits.write)) {
          if (loose.length >= SHOWN_ITEMS || !(await isSafe(c))) loose.push(c);
        }
        if (loose.length) {
          const names = await describe('--no-walk=unsorted', ...loose.slice(0, SHOWN_ITEMS));
          if (loose.length > SHOWN_ITEMS) names.push('and more');
          blockers.push({ text: `${shown} has commits that are on no branch`, items: names, fix: `Keep the ones you need on a branch (\`git branch <name> <commit>\` in ${repo}), and push or merge it.` });
        }
      } catch (err) {
        blockers.push({ text: `git could not look for commits that are on no branch in ${shown}: ${err instanceof Error ? err.message : String(err)}`, items: [], fix: `Run \`git log -g HEAD\` in ${w.path} to see why.` });
      }
      for (const [name, n] of files.caches) caches.set(name, (caches.get(name) ?? 0) + n);
      putAside.push(...files.untrackedCopies);
      if (files.ignored.length) {
        const fromTask = files.ignored.map((e) => path.relative(task, path.join(w.path, e)) + (e.endsWith('/') ? '/' : ''));
        ignoredBy.push({ w, entries: files.ignored, skip });
        ignored.push(...fromTask);
        blockers.push({ text: `${shown} has files git ignores that removing it would delete`, items: fromTask, fix: 'Move away what you want to keep.', ignoredOnly: true });
      }
    }
    // Commits of a detached HEAD that nothing else names are among the loose ones above.
    if (w.branch && !(await isSafe(w.head))) await notSafe(w.branch, w.head, landIt(w.branch));
  }
  // The task's work may be on its own branch while another one is checked out. The branch stays, but the user should know.
  if (spec.branch && !toCheck.some((w) => w.branch === spec.branch)) {
    const ref = `refs/heads/${spec.branch}`;
    if ((await hasRef(repo, ref)) && !(await isSafe(ref))) await notSafe(spec.branch, ref, landIt(spec.branch));
  }
  blockers.push(...((await spec.inUse?.()) ?? []));
  signal?.throwIfAborted();
  if (blockers.some((b) => !b.ignoredOnly)) return kept();
  if (blockers.length) {
    const agreed = spec.deleteIgnored;
    if (!agreed || !ignored.every((e) => agreed.entries.includes(e))) return kept(ignored);
    const late = ignoredBy.flatMap((x) => writtenSince(x.w.path, x.entries, x.skip, Date.parse(agreed.listedAt)).map((f) => path.relative(task, path.join(x.w.path, f)) + (f.endsWith('/') ? '/' : '')));
    if (late.length) {
      blockers.push({ text: 'some of them were written after you saw the list', items: some(late), fix: 'Look at them, then delete or keep them.' });
      return kept(ignored);
    }
  }
  if (spec.checkOnly) {
    blockers.length = 0;
    return kept();
  }
  let deleted = '';
  if (blockers.length) {
    blockers.length = 0;
    for (const x of ignoredBy) deleteIgnoredWork(x.w.path, x.entries, x.skip, x.w === own ? copies : {}, repo);
    deleted = ` Deleted as you asked: ${ignored.join(', ')}.`;
  }
  // Unchanged copies git does not ignore would stop git: they wait in the worktree's git folder (removed with it),
  // and go back if git keeps the worktree after all.
  const aside = path.join(ownGitDir(task) ?? path.join(task, '..'), `orchestrator-aside-${process.pid}-${Date.now()}`);
  const moved: [string, string][] = [];
  for (const f of putAside) {
    const to = path.join(aside, path.relative(task, f));
    move(f, to);
    moved.push([f, to]);
  }
  const putBack = () => {
    // Never over a file that was written there meanwhile.
    if (existsSync(aside)) for (const [f, to] of moved) if (!onDisk(f)) move(to, f);
    rmSync(aside, { recursive: true, force: true });
  };
  const gone: string[] = [];
  let left = '';
  for (const w of [...nested].sort((a, b) => b.path.length - a.path.length).concat(own)) {
    // Looked at once more in the last moment: git removes ignored files, hidden edits and commits on no branch without a word.
    const inIt = nested.map((n) => n.path).filter((n) => n !== w.path && !gone.includes(n));
    const now = await unsavedFiles(w.path, inIt, w === own ? copies : {}, limits.write, repo);
    const head = (await listWorktrees(repo)).find((x) => x.path === w.path);
    const late = typeof now === 'string' ? [now] : [...now.changed, ...now.hidden, ...now.ignored];
    if (late.length || (!w.branch && head?.head !== w.head) || head?.branch !== w.branch) {
      putBack();
      blockers.push({ text: `${w === own ? 'the worktree' : `the worktree at ${w.path}`} was written to while the app checked it`, items: some(late), fix: `${again[0]!.toUpperCase()}${again.slice(1)} when nothing writes there any more.` });
      if (gone.length) deleted += ` Removed, with nothing unsaved in it: ${gone.join(', ')}.`;
      return kept([], deleted);
    }
    const r = await git(repo, ['worktree', 'remove', w.path], { limitMs: limits.write });
    // Git lets go of a worktree also when it could not delete all of its files. What is left there was written since the
    // check, or cannot be deleted: it stays, with every folder around it.
    const known = r.ok ? [] : await listWorktrees(repo);
    const letGo = r.ok || (known.length > 0 && !known.some((x) => x.path === w.path));
    if (letGo) {
      gone.push(w.path);
      if (!emptied(w.path)) left = w.path;
      if (!left) continue;
      if (w === own) break;
    }
    putBack();
    if (letGo) blockers.push({ text: `git removed the worktree at ${left}, but files are still there`, items: [], fix: `A program may still write there. When it has ended, look at them and delete that folder, then ${again}.` });
    else blockers.push({ text: `git did not remove ${w === own ? 'it' : w.path} (${r.err})`, items: [], fix: `Nothing in it was unsaved. Try again, or ${anyway} and remove it by hand.` });
    if (gone.length) deleted += ` Removed, with nothing unsaved in it: ${gone.join(', ')}.`;
    if (r.timedOut) deleted += ' git was ended while it worked, so some files may be deleted; what was committed is on the branch.';
    return kept([], deleted);
  }
  rmSync(aside, { recursive: true, force: true });
  const stashes = await stashesOf(repo, [...removing.map((w) => w.branch), spec.branch]);
  const branches = [...new Set(toCheck.map(branchLabel))].join(', ');
  const also = [...caches].sort(([a], [b]) => (a < b ? -1 : 1)).map(([name, n]) => (n > 1 ? `${name} (${n})` : name));
  return {
    removed: true,
    text:
      `Removed the worktree at ${where}; nothing in it was unsaved. The branch${toCheck.length > 1 ? 'es' : ''} ${branches} stay${toCheck.length > 1 ? '' : 's'}.` +
      (stashes.length ? ` Work put aside with git stash on it stays too: ${stashes.join(', ')}.` : '') +
      deleted +
      (also.length ? ` Also removed: ${also.join(', ')}.` : '') +
      (left ? ` But files are still in ${left}: a program may have been writing there. When it has ended, look at them and delete the folder.` : ''),
    warnings,
    blockers: [],
    ignored: [],
    checkedAt,
  };
}

// Whether a kept worktree is still there, on its repository, with the task's branch: the task can go on in it.
export async function canReopen(repo: string, worktree: string, branch: string): Promise<boolean> {
  return (await listWorktrees(repo)).some((w) => w.path === real(worktree)) && existsSync(worktree) && (await hasRef(repo, `refs/heads/${branch}`));
}
