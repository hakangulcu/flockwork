// Git worktrees for tasks: made from the newest origin/<base>, found again when the code moves to another
// worktree, and removed on Finish only when nothing in them can be lost. Never forces and never deletes a branch, except
// to take back what a failed start of this very task made.

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync, type Stats } from 'node:fs';
import { rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { FinishBlocker } from '../shared/protocol.js';
import { slug } from '../shared/slug.js';
import { killTree } from './adapters/common.js';

// How long a git command may take. write: whatever fills, checks or empties a worktree, with the hooks and filters (LFS) it runs.
export const GIT_LIMITS = { read: 60_000, fetch: 5 * 60_000, write: 15 * 60_000 };
export type GitLimits = typeof GIT_LIMITS;
const LS_REMOTE_TIMEOUT_MS = 10_000;
const SETUP_TIMEOUT_MS = 15 * 60_000;
const SETUP_KILL_GRACE_MS = 3_000;
const COPIES_FILE = 'orchestrator-copies.json'; // in the worktree's own git folder: the files copied in, with their hashes
const LOG_TAIL = 4_000;

export function worktreesRoot(env: NodeJS.ProcessEnv = process.env): string {
  return env.ORCHESTRATOR_WORKTREES_DIR || path.join(os.homedir(), '.orchestrator', 'worktrees');
}

interface GitResult {
  ok: boolean;
  out: string; // trimmed
  raw: string; // as git wrote it
  err: string;
  timedOut: boolean;
}

interface GitOptions {
  limitMs?: number;
  signal?: AbortSignal; // ends it when the app quits
  env?: NodeJS.ProcessEnv;
}

// Runs git in its own process group. At its limit it ends with everything it started (ssh, hooks, filters).
export function git(cwd: string, args: string[], { limitMs = GIT_LIMITS.read, signal, env }: GitOptions = {}): Promise<GitResult> {
  return new Promise((resolve) => {
    const child = spawn('git', args, {
      cwd,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', ...env },
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let ended: string | null = null; // why it was ended before it was done
    let failed: string | null = null; // why it could not start
    child.stdout.on('data', (d: Buffer) => out.push(d));
    child.stderr.on('data', (d: Buffer) => err.push(d));
    const end = async (why: string) => {
      // When only something a hook left running still holds its output, git itself is done: its result counts.
      if (child.exitCode === null && child.signalCode === null) {
        ended ??= why;
        await killTree(child);
      }
      child.stdout.destroy();
      child.stderr.destroy();
    };
    const timer = setTimeout(() => void end(`timed out after ${duration(limitMs)}`), limitMs);
    const quit = () => void end('the app is closing');
    if (signal?.aborted) quit();
    signal?.addEventListener('abort', quit);
    child.once('error', (e) => (failed = e.message));
    child.once('close', (code) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', quit);
      const raw = Buffer.concat(out).toString();
      const said = Buffer.concat(err).toString().trim();
      const ok = code === 0 && !ended && !failed;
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

const inside = (child: string, parent: string): boolean => child === parent || child.startsWith(parent + path.sep);

// Null when `name` is a branch name git takes as given; otherwise why not. Names reach git as arguments,
// so one that starts with "-" could be read as an option.
export async function branchNameProblem(name: string): Promise<string | null> {
  const bad = `"${name}" is not a valid branch name.`;
  if (!name || name.startsWith('-')) return bad;
  const r = await git(os.tmpdir(), ['check-ref-format', '--branch', name]);
  return r.ok && r.out === name ? null : bad;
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

// The branches the remote has now, fetched or not; none when it does not answer in time. Never asks for a password.
export async function remoteBranches(repo: string, remote: string, timeoutMs = LS_REMOTE_TIMEOUT_MS): Promise<string[]> {
  const ssh = process.env.GIT_SSH_COMMAND || (await git(repo, ['config', '--get', 'core.sshCommand'])).out || 'ssh';
  const quiet = { GIT_ASKPASS: '', SSH_ASKPASS: '', GCM_INTERACTIVE: 'never', GIT_SSH_COMMAND: `${ssh} -oBatchMode=yes` };
  const r = await git(repo, ['ls-remote', '--heads', '--end-of-options', remote], { env: quiet, limitMs: timeoutMs });
  if (!r.ok) return [];
  return r.out.split('\n').flatMap((l) => l.split('\trefs/heads/')[1] ?? []);
}

// Null when `repo` has the branch `base`, locally or on its remote (or is no git repository: then
// tasks say so when they start); otherwise why not, with the branches it has.
export async function baseBranchProblem(repo: string, base: string): Promise<string | null> {
  if (!existsSync(repo) || !(await git(repo, ['rev-parse', '--git-dir'])).ok) return null;
  const names = new Set((await branchesOf(repo)).map((b) => b.name));
  if (names.has(base)) return null;
  // Picked from the remote's own list: a task's start fetches it.
  const remote = await remoteOf(repo);
  if (remote && (await remoteBranches(repo, remote)).includes(base)) return null;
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
  return `${repo} has no branch "${base}". Branches found: ${list.slice(0, SHOWN_BRANCHES).join(', ')}${more > 0 ? `, and ${more} more` : ''}.`;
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

const hasRef = async (repo: string, ref: string) => (await git(repo, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`])).ok;

export interface WorktreeSpec {
  repoPath: string;
  projectName: string;
  taskName: string;
  baseBranch: string;
  root?: string;
  limits?: Partial<GitLimits>;
  signal?: AbortSignal;
}

export interface MadeWorktree {
  path: string;
  branch: string;
  startPoint: string; // e.g. origin/main
  notes: { level: 'info' | 'warning'; text: string }[];
}

// Fetches, then makes branch task/<slug> from the newest <remote>/<base> (the local base without a remote)
// in <root>/<project>/<task>. A taken branch or folder gets a numeric suffix. A missing base throws before
// anything is made, and a failure after that takes back what this call made.
export async function makeWorktree(spec: WorktreeSpec): Promise<MadeWorktree> {
  const repo = spec.repoPath;
  const base = spec.baseBranch.trim();
  const badName = await branchNameProblem(base);
  if (badName) throw new Error(badName);
  if (!existsSync(repo) || !(await git(repo, ['rev-parse', '--git-dir'])).ok) {
    throw new Error(`${repo} is not a git repository, so the task cannot have its own worktree.`);
  }
  const limits = { ...GIT_LIMITS, ...spec.limits };
  const { signal } = spec;
  const notes: MadeWorktree['notes'] = [];
  const remote = await remoteOf(repo, base);
  let startPoint: string | null = null;
  if (remote) {
    // The remote branch is named in full: a clone of one branch would not keep another one it fetches.
    const tracking = `refs/remotes/${remote}/${base}`;
    const fetched = await git(repo, ['fetch', '--quiet', '--no-tags', '--end-of-options', remote, `+refs/heads/${base}:${tracking}`], { limitMs: limits.fetch, signal });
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
  const startSha = (await git(repo, ['rev-parse', '--verify', '--end-of-options', `${startPoint}^{commit}`])).out;

  const dir = path.join(spec.root ?? worktreesRoot(), slug(spec.projectName));
  mkdirSync(dir, { recursive: true });
  const name = slug(spec.taskName);
  // Git keeps no branch "task" beside "task/…" ones.
  const blocked = (await hasRef(repo, 'refs/heads/task')) || (!!remote && (await hasRef(repo, `refs/remotes/${remote}/task`)));
  const prefix = blocked ? 'task-' : 'task/';
  if (blocked) notes.push({ level: 'info', text: 'This repository has a branch called "task", so git allows no task/… branch beside it: this one starts with task- instead.' });
  // Also taken: a branch below it (task/x/y) and, for a later push, one of that name on the remote.
  const taken = async (branch: string) =>
    (await hasRef(repo, `refs/heads/${branch}`)) ||
    !!(await git(repo, ['for-each-ref', '--count=1', `refs/heads/${branch}`, ...(remote ? [`refs/remotes/${remote}/${branch}`] : [])])).out;
  for (let n = 1; n < 1000; n++) {
    const suffix = n === 1 ? '' : `-${n}`;
    const branch = prefix + name + suffix;
    const where = path.join(dir, name + suffix);
    if (existsSync(where) || (await taken(branch))) continue;
    signal?.throwIfAborted();
    try {
      mkdirSync(where); // claims the folder: another project of the same name may start a task now too
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') continue;
      throw err;
    }
    // --no-track: the task branch must never push to the base branch by itself.
    const r = await git(repo, ['worktree', 'add', '--quiet', '--no-track', '-b', branch, where, startSha], { limitMs: limits.write, signal });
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

// Copies the project's files (paths relative to the repository) into a new worktree, and remembers a hash of
// every file copied, so Finish knows an unchanged copy from work. Returns log lines.
// No link leads from the worktree back to the repository: a write in the task would change the user's own files.
export function copyIntoWorktree(repo: string, worktree: string, files: string[]): { level: 'info' | 'warning'; text: string }[] {
  const lines: { level: 'info' | 'warning'; text: string }[] = [];
  const copies: Record<string, string> = {};
  for (const f of files.map((x) => x.trim()).filter(Boolean)) {
    const problem = copyProblem(repo, f);
    if (problem) {
      lines.push({ level: 'warning', text: problem });
      continue;
    }
    const rel = path.normalize(f).replace(/[\\/]+$/, '');
    const repoReal = real(repo);
    const from = path.join(repoReal, rel);
    const to = path.join(real(worktree), rel);
    if (!existsSync(from)) {
      lines.push({ level: 'warning', text: `Did not copy ${f}: it is not in ${repo}.` });
      continue;
    }
    try {
      if (!inside(realParent(path.dirname(to)), real(worktree))) throw new Error('a link in the worktree leads out of it');
      mkdirSync(path.dirname(to), { recursive: true });
      const left = copyContent(real(from), to, { from: real(from), to, repo: repoReal }, []);
      for (const l of left) lines.push({ level: 'warning', text: `Did not copy ${path.relative(repoReal, l.file)}: ${l.why}.` });
      walk(to, [], (file) => {
        copies[path.relative(real(worktree), file)] = fingerprint(file);
        return true;
      });
      lines.push({ level: 'info', text: `Copied ${f}.` });
    } catch (err) {
      lines.push({ level: 'warning', text: `Could not copy ${f}: ${err instanceof Error ? err.message : String(err)}` });
    }
  }
  const dir = ownGitDir(worktree);
  if (dir) writeFileSync(path.join(dir, COPIES_FILE), JSON.stringify(copies));
  return lines;
}

// Copies a file or folder. A link inside a copied folder to something else in it keeps pointing there, in the copy; any
// other link becomes a copy of what is behind it. Returns the links left out. `open`: the folders being copied, for circles.
function copyContent(from: string, to: string, top: { from: string; to: string; repo: string }, open: string[]): { file: string; why: string }[] {
  const st = lstatSync(from);
  if (st.isSymbolicLink()) {
    if (!existsSync(from)) return [{ file: from, why: 'the link leads to nothing' }];
    const target = real(from);
    const git = path.join(top.repo, '.git').toLowerCase();
    if (inside(target, top.from)) {
      rmSync(to, { force: true });
      symlinkSync(path.relative(path.dirname(to), path.join(top.to, path.relative(top.from, target))) || '.', to);
      return [];
    }
    if (!inside(target, top.repo) || target === top.repo || inside(target.toLowerCase(), git)) return [{ file: from, why: 'the link leads out of the repository' }];
    if (open.includes(target)) return [{ file: from, why: 'the link leads in a circle' }];
    return copyContent(target, to, top, open);
  }
  // A link already there would be written through.
  if (lstatSync(to, { throwIfNoEntry: false })?.isSymbolicLink()) rmSync(to);
  if (!st.isDirectory()) {
    copyFileSync(from, to, constants.COPYFILE_FICLONE);
    return [];
  }
  mkdirSync(to, { recursive: true });
  return readdirSync(from).flatMap((name) => copyContent(path.join(from, name), path.join(to, name), top, [...open, from]));
}

// A file's content hash (a link's target for a link).
function fingerprint(file: string): string {
  const st = lstatSync(file);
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
function ownGitDir(worktree: string): string | null {
  try {
    const dotGit = path.join(worktree, '.git');
    if (statSync(dotGit).isDirectory()) return dotGit;
    const m = /^gitdir:\s*(.+)$/m.exec(readFileSync(dotGit, 'utf8'));
    return m ? path.resolve(worktree, m[1]!.trim()) : null;
  } catch {
    return null;
  }
}

function readCopies(worktree: string): Record<string, string> {
  const dir = ownGitDir(worktree);
  try {
    return dir ? (JSON.parse(readFileSync(path.join(dir, COPIES_FILE), 'utf8')) as Record<string, string>) : {};
  } catch {
    return {};
  }
}

export interface SetupRun {
  done: Promise<{ ok: boolean; text: string }>;
  stop(why: string): void; // stops it and everything it started (SIGTERM, SIGKILL after a grace); `why` heads its result
  running(): boolean; // a process of its group still runs, also after the shell ended
  kill(): void; // SIGKILL to its whole group now
  // Stops it and waits until no process of its group is left: SIGTERM, the grace, then SIGKILL.
  end(why: string): Promise<void>;
  gone: Promise<void>; // no process of its group is left (polled once the shell has ended)
}

export const SETUP_GRACE_MS = SETUP_KILL_GRACE_MS;

const duration = (ms: number) => (ms >= 60_000 ? `${Math.round(ms / 60_000)} min` : `${Math.round(ms / 1000)} s`);

// Runs the project's setup command in the worktree with the user's login shell (for their PATH), in its own
// process group: a timeout or stop() ends the shell and everything it started, SIGTERM first, then SIGKILL.
export function runSetup(command: string, cwd: string, timeoutMs = SETUP_TIMEOUT_MS): SetupRun {
  let stop: (why: string) => void = () => {};
  let group: number | undefined;
  const done = new Promise<{ ok: boolean; text: string }>((resolve) => {
    const shell = process.env.SHELL || '/bin/sh';
    const child = spawn(shell, ['-lc', command], { cwd, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    group = child.pid;
    let out = '';
    let stoppedWhy: string | null = null;
    let killTimer: NodeJS.Timeout | null = null;
    const take = (d: Buffer) => {
      out = (out + d.toString()).slice(-LOG_TAIL * 2);
    };
    child.stdout.on('data', take);
    child.stderr.on('data', take);
    const signalGroup = (signal: NodeJS.Signals) => {
      try {
        if (child.pid) process.kill(-child.pid, signal);
      } catch {
        // the group is gone already
      }
    };
    stop = (why: string) => {
      if (stoppedWhy !== null || child.exitCode !== null || child.signalCode !== null) return;
      stoppedWhy = why;
      signalGroup('SIGTERM');
      killTimer = setTimeout(() => signalGroup('SIGKILL'), SETUP_KILL_GRACE_MS);
      killTimer.unref();
    };
    const timer = setTimeout(() => stop(`Setup command "${command}" timed out after ${duration(timeoutMs)} and was stopped.`), timeoutMs);
    const finish = (ok: boolean, head: string) => {
      clearTimeout(timer);
      const tail = out.trim().slice(-LOG_TAIL);
      resolve({ ok, text: tail ? `${head}\n${tail}` : head });
    };
    child.once('error', (e) => finish(false, `Setup command "${command}" could not start: ${e.message}`));
    child.once('exit', (code, signal) => {
      if (stoppedWhy !== null) {
        // Children that ignored SIGTERM get SIGKILL after the grace; the shell is gone already.
        signalGroup('SIGTERM');
        return finish(false, stoppedWhy);
      }
      if (killTimer) clearTimeout(killTimer);
      finish(code === 0, code === 0 ? `Setup command "${command}" finished.` : `Setup command "${command}" failed (${signal ?? `exit ${code}`}).`);
    });
  });
  const signal = (sig: NodeJS.Signals | 0): boolean => {
    try {
      if (group) process.kill(-group, sig);
      return !!group;
    } catch {
      return false; // no process of the group is left
    }
  };
  const running = () => signal(0);
  const until = async (ms: number) => {
    const end = Date.now() + ms;
    while (running() && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
  };
  // Children can outlive the shell (one that ignores SIGTERM waits for the SIGKILL): the group is watched until it is gone.
  const gone = done.then(async () => {
    while (running()) await new Promise((r) => setTimeout(r, 200).unref());
  });
  return {
    done,
    gone,
    stop: (why) => stop(why),
    running,
    kill: () => void signal('SIGKILL'),
    end: async (why) => {
      stop(why);
      await until(SETUP_KILL_GRACE_MS);
      signal('SIGKILL');
      await until(1_000);
    },
  };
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
function realParent(p: string): string {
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

// Is `file` an unchanged copy of one of the project's files to copy?
function isCopy(wt: string, copies: Record<string, string>, file: string): boolean {
  const rel = path.relative(wt, file);
  try {
    return copies[rel] !== undefined && copies[rel] === fingerprint(file);
  } catch {
    return false; // unreadable: not known to be a copy
  }
}

// Says whether an ignored file is somebody's work: not an unchanged copy of the project's files to copy, nor a cache.
function ignoredWork(wt: string, copies: Record<string, string>, caches: Map<string, number> | null) {
  return (file: string): boolean => {
    const rel = path.relative(wt, file);
    if (isCopy(wt, copies, file)) return false;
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
async function unsavedFiles(wt: string, skip: string[], copies: Record<string, string>, limitMs: number): Promise<Unsaved | string> {
  const status = await git(wt, ['status', '--porcelain', '-z', '--ignored', '--untracked-files=normal'], { limitMs });
  if (!status.ok) return status.err;
  const index = await git(wt, ['ls-files', '-v', '-s', '-z'], { limitMs });
  if (!index.ok) return index.err;
  const tokens = status.raw.split('\0').filter(Boolean);
  const files = index.raw.split('\0').flatMap((l) => {
    const m = /^(\S) (\d+) (\w+) \d\t([^]+)$/.exec(l);
    return m ? [{ tag: m[1]!, mode: m[2]!, hash: m[3]!, file: m[4]! }] : [];
  });
  const out: Unsaved = { changed: [], hidden: await hiddenEdits(wt, files, limitMs), submodules: files.some((f) => f.mode === '160000'), ignored: [], caches: new Map(), untrackedCopies: [] };
  const work = ignoredWork(wt, copies, out.caches);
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
        if (isCopy(wt, copies, file)) out.untrackedCopies.push(file);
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

// The files git takes as unchanged whatever is in them (tag S: skip-worktree, a small letter: assume-unchanged), and that
// are changed all the same. One that is not on disk is left out: a sparse checkout, or nothing to lose.
async function hiddenEdits(wt: string, files: { tag: string; hash: string; file: string }[], limitMs: number): Promise<string[]> {
  const flagged = files.filter((f) => /[Sa-z]/.test(f.tag) && lstatSync(path.join(wt, f.file), { throwIfNoEntry: false })?.isFile());
  const edited: string[] = [];
  for (let i = 0; i < flagged.length; i += 500) {
    const some = flagged.slice(i, i + 500);
    const now = (await git(wt, ['hash-object', '--', ...some.map((f) => f.file)], { limitMs })).out.split('\n');
    edited.push(...some.filter((f, n) => now[n] !== f.hash).map((f) => f.file));
  }
  return edited;
}

// Commits made in this worktree while no branch was checked out, and on no branch or remote since: only the worktree's
// own log of HEAD still names them, and it goes with the worktree. The newest of each line of them. A commit that was
// amended or rebased away is in its branch's log instead, and is not one of these.
async function looseCommits(wt: string): Promise<string[]> {
  const log = async (...which: string[]) => (await git(wt, ['log', '-g', '--format=%H %gs', ...which])).out.split('\n').filter(Boolean);
  const onBranches = new Set((await log('--branches')).map((l) => l.split(' ')[0]!)); // where each branch has been
  const made = [...new Set((await log('HEAD')).filter((l) => /^\w+ (commit|cherry-pick|revert|merge)\b/.test(l)).map((l) => l.split(' ')[0]!))].filter((c) => !onBranches.has(c));
  if (!made.length) return [];
  const loose = (await git(wt, ['rev-list', ...made.slice(0, 500), '--not', '--all', ...[...onBranches].slice(0, 5_000)])).out.split('\n').filter(Boolean);
  return loose.length > 1 ? (await git(wt, ['merge-base', '--independent', ...loose])).out.split('\n').filter(Boolean) : loose;
}

// Whether `base` has everything that the commits of `head` changed: it holds `head` itself, or merging `head` into it, or
// into one of its earlier commits, would change nothing. So it also knows a squash or a rebase merge, and one that was
// edited further or reverted later. Compares whole files: work that differs in a space has not landed.
export async function landed(repo: string, head: string, base: string, limitMs = GIT_LIMITS.read): Promise<boolean> {
  if ((await git(repo, ['merge-base', '--is-ancestor', '--end-of-options', head, base])).ok) return true;
  const fork = (await git(repo, ['merge-base', '--end-of-options', head, base])).out;
  if (!fork) return false;
  // The user's merge drivers could throw `head`'s side away ("ours"): each of them counts as a conflict here.
  const drivers = (await git(repo, ['config', '-z', '--name-only', '--get-regexp', '^merge\\..*\\.driver$'])).out.split('\0').filter(Boolean);
  const merge = [...drivers.flatMap((d) => ['-c', `${d}=false`]), 'merge-tree', '--write-tree', '--no-messages'];
  const files = (await git(repo, ['diff', '--name-only', '--no-renames', '-z', fork, head], { limitMs })).raw.split('\0').filter(Boolean);
  const commits = ['log', '--first-parent', '--format=%H %T'];
  const now = await git(repo, [...commits, '-n1', '--end-of-options', base]);
  // The commits of the base since then that touched the same files; the newest 200 are enough to look at.
  const before = files.length > 1_000 ? commits : ['--literal-pathspecs', ...commits];
  const since = await git(repo, [...before, '-n200', `^${head}`, base, '--', ...(files.length > 1_000 ? [] : files)], { limitMs });
  for (const line of new Set([...now.out.split('\n'), ...since.out.split('\n')])) {
    const [commit, tree] = line.split(' ');
    if (!commit || !tree) continue;
    const merged = await git(repo, [...merge, commit, head], { limitMs });
    if (merged.ok && merged.out === tree) return true;
  }
  return false;
}

// Files in `entries` written since `since`, so after the user saw the list; caches do not count.
function writtenSince(wt: string, entries: string[], skip: string[], since: number): string[] {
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
function deleteIgnoredWork(wt: string, entries: string[], skip: string[], copies: Record<string, string>): void {
  const work = ignoredWork(wt, copies, null);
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

export interface FinishSpec {
  repoPath: string;
  worktreePath: string;
  baseBranch: string;
  codeWorktreePath: string | null;
  // Ignored entries the user agreed to delete, as an earlier outcome listed them, and that outcome's checkedAt.
  deleteIgnored?: { entries: string[]; listedAt: string };
  checkOnly?: boolean; // removes nothing: no blockers in the outcome means it could be removed
  fetched?: boolean; // the remote was asked a moment ago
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
const some = (items: string[]) => [...items.slice(0, SHOWN_ITEMS), ...(items.length > SHOWN_ITEMS ? [`and ${items.length - SHOWN_ITEMS} more`] : [])];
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
  const nested = all.filter((w) => w.path !== task && inside(w.path, task));
  const code = spec.codeWorktreePath ? all.find((w) => w.path === real(spec.codeWorktreePath!)) : undefined;
  const removing = [...nested, own];
  const toCheck = [...removing];
  if (code && !toCheck.includes(code)) toCheck.push(code);

  const remote = await remoteOf(repo, spec.baseBranch);
  if (remote && !spec.fetched) {
    const fetch = (...refs: string[]) => git(repo, ['fetch', '--quiet', '--no-tags', remote, ...refs], { limitMs: limits.fetch, signal });
    const f = await fetch();
    if (!f.ok) warnings.push(`Could not fetch ${remote} (${f.err.split('\n').at(-1)}); checked against what was last fetched.`);
    else if (!(await git(repo, ['config', '--get-all', `remote.${remote}.fetch`])).out.includes('refs/heads/*')) {
      // A clone of one branch fetches only that one: ask for the base and the task's branches by name.
      for (const b of new Set([spec.baseBranch, ...toCheck.flatMap((w) => w.branch ?? [])])) await fetch(`+refs/heads/${b}:refs/remotes/${remote}/${b}`);
    }
  }
  const base = remote ? `${remote}/${spec.baseBranch}` : spec.baseBranch;
  const baseRef = remote ? `refs/remotes/${base}` : `refs/heads/${base}`;
  const isSafe = async (commit: string) =>
    (!!remote && (await git(repo, ['branch', '-r', '--contains', commit])).out.split('\n').some((l) => l.trim().startsWith(`${remote}/`))) ||
    (await landed(repo, commit, baseRef, limits.write));
  const describe = async (...range: string[]) => some((await git(repo, ['log', '--format=%h %s', ...range])).out.split('\n').filter(Boolean));

  const copies = readCopies(task);
  const caches = new Map<string, number>();
  const putAside: string[] = [];
  const ignoredBy: { w: WorktreeInfo; entries: string[]; skip: string[] }[] = [];
  const ignored: string[] = []; // from the task worktree, for the user
  for (const w of toCheck) {
    const shown = w === own ? 'the worktree' : `the worktree at ${w.path}`;
    const skip = nested.map((n) => n.path).filter((n) => n !== w.path);
    const files = await unsavedFiles(w.path, skip, w === own ? copies : {}, limits.write);
    if (typeof files === 'string') {
      blockers.push({ text: `git could not read ${shown}: ${files}`, items: [], fix: `Run \`git status\` in ${w.path} to see why.` });
      continue;
    }
    const count = (n: number) => `${n} ${n === 1 ? 'file' : 'files'}`;
    if (files.changed.length) {
      blockers.push({ text: `${shown} has uncommitted changes (${count(files.changed.length)})`, items: some(files.changed), fix: 'Commit them, or ask the coder to; delete what nobody needs.' });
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
        blockers.push({ text: `${shown} has submodules, and git removes no worktree with submodules`, items: [], fix: `Choose Finish anyway. Then, once its submodules hold nothing unsaved, run \`git worktree remove --force ${w.path}\` in ${repo}.` });
      }
      if (w.locked) blockers.push({ text: `${shown} is locked in git`, items: [], fix: `Run \`git worktree unlock ${w.path}\` in ${repo}.` });
      const loose: string[] = [];
      for (const c of await looseCommits(w.path)) if (c !== w.head && !(await isSafe(c))) loose.push(c);
      if (loose.length) {
        blockers.push({ text: `${shown} has commits that are on no branch`, items: await describe('--no-walk', ...loose), fix: `Keep each on a branch (\`git branch <name> <commit>\` in ${repo}), and push or merge it.` });
      }
      for (const [name, n] of files.caches) caches.set(name, (caches.get(name) ?? 0) + n);
      putAside.push(...files.untrackedCopies);
      if (files.ignored.length) {
        const fromTask = files.ignored.map((e) => path.relative(task, path.join(w.path, e)) + (e.endsWith('/') ? '/' : ''));
        ignoredBy.push({ w, entries: files.ignored, skip });
        ignored.push(...fromTask);
        blockers.push({ text: `${shown} has files git ignores that removing it would delete`, items: some(fromTask), fix: 'Move away what you want to keep.', ignoredOnly: true });
      }
    }
    if (!w.head || (await isSafe(w.head))) continue;
    const label = branchLabel(w);
    blockers.push({
      text: remote ? `${label} is not pushed to ${remote} or merged into ${base}` : `${label} is not merged into ${base}`,
      items: await describe(w.head, '--not', ...(remote ? [`--remotes=${remote}`] : [baseRef])),
      fix: w.branch ? (remote ? `Push ${label}, or merge it into ${base}.` : `Merge ${label} into ${base}.`) : `Put its commits on a branch (\`git switch -c <name>\` in ${w.path}) and ${remote ? 'push' : 'merge'} it.`,
    });
  }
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
    for (const x of ignoredBy) deleteIgnoredWork(x.w.path, x.entries, x.skip, x.w === own ? copies : {});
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
  for (const w of [...nested].sort((a, b) => b.path.length - a.path.length).concat(own)) {
    const r = await git(repo, ['worktree', 'remove', w.path], { limitMs: limits.write });
    if (r.ok) continue;
    for (const [f, to] of moved) move(to, f);
    rmSync(aside, { recursive: true, force: true });
    blockers.push({ text: `git did not remove ${w === own ? 'it' : w.path} (${r.err})`, items: [], fix: 'Nothing in it was unsaved. Try again, or choose Finish anyway and remove it by hand.' });
    return kept([], deleted);
  }
  rmSync(aside, { recursive: true, force: true });
  const branches = [...new Set(toCheck.map(branchLabel))].join(', ');
  const also = [...caches].sort(([a], [b]) => (a < b ? -1 : 1)).map(([name, n]) => (n > 1 ? `${name} (${n})` : name));
  return {
    removed: true,
    text:
      `Removed the worktree at ${where}; nothing in it was unsaved. The branch${toCheck.length > 1 ? 'es' : ''} ${branches} stay${toCheck.length > 1 ? '' : 's'}.` +
      deleted +
      (also.length ? ` Also removed: ${also.join(', ')}.` : ''),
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
