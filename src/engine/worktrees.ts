// Git worktrees for tasks: made from the newest origin/<base>, found again when the code moves to another
// worktree, and removed on Finish only when nothing in them can be lost. Never deletes a branch, never forces.

import { execFile, spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, realpathSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const GIT_TIMEOUT_MS = 60_000;
const SETUP_TIMEOUT_MS = 15 * 60_000;
const LOG_TAIL = 4_000;

export function worktreesRoot(env: NodeJS.ProcessEnv = process.env): string {
  return env.ORCHESTRATOR_WORKTREES_DIR || path.join(os.homedir(), '.orchestrator', 'worktrees');
}

export function slug(name: string): string {
  const s = name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 50)
    .replace(/-+$/g, '');
  return s || 'task';
}

interface GitResult {
  ok: boolean;
  out: string;
  err: string;
}

export function git(cwd: string, args: string[], timeout = GIT_TIMEOUT_MS): Promise<GitResult> {
  return new Promise((resolve) => {
    execFile(
      'git',
      args,
      { cwd, timeout, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' } },
      (error, stdout, stderr) => resolve({ ok: !error, out: String(stdout).trim(), err: String(stderr).trim() || (error ? error.message : '') }),
    );
  });
}

async function gitOrThrow(cwd: string, args: string[], what: string): Promise<string> {
  const r = await git(cwd, args);
  if (!r.ok) throw new Error(`${what}: ${r.err.split('\n').slice(-3).join(' ')}`);
  return r.out;
}

export const real = (p: string): string => {
  try {
    return realpathSync(p);
  } catch {
    return path.resolve(p);
  }
};

const inside = (child: string, parent: string): boolean => child === parent || child.startsWith(parent + path.sep);

// The remote the base branch follows, else origin, else the only remote; null without remotes.
async function baseRemote(repo: string, base: string): Promise<string | null> {
  const remotes = (await git(repo, ['remote'])).out.split('\n').filter(Boolean);
  if (!remotes.length) return null;
  const configured = (await git(repo, ['config', '--get', `branch.${base}.remote`])).out;
  if (configured && remotes.includes(configured)) return configured;
  return remotes.includes('origin') ? 'origin' : remotes[0]!;
}

const hasRef = async (repo: string, ref: string) => (await git(repo, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])).ok;

export interface WorktreeSpec {
  repoPath: string;
  projectName: string;
  taskName: string;
  baseBranch: string;
  root?: string;
}

export interface MadeWorktree {
  path: string;
  branch: string;
  startPoint: string; // e.g. origin/main
  notes: { level: 'info' | 'warning'; text: string }[];
}

// Fetches, then makes branch task/<slug> from the newest <remote>/<base> (the local base without a remote)
// in <root>/<project>/<task>. A taken branch or folder gets a numeric suffix. A missing base throws before
// anything is made.
export async function makeWorktree(spec: WorktreeSpec): Promise<MadeWorktree> {
  const repo = spec.repoPath;
  const base = spec.baseBranch.trim();
  if (!base) throw new Error('No base branch given.');
  if (!existsSync(repo) || !(await git(repo, ['rev-parse', '--git-dir'])).ok) {
    throw new Error(`${repo} is not a git repository, so the task cannot have its own worktree.`);
  }
  const notes: MadeWorktree['notes'] = [];
  const remote = await baseRemote(repo, base);
  let startPoint: string | null = null;
  if (remote) {
    const fetched = await git(repo, ['fetch', '--quiet', '--no-tags', remote, base]);
    const tracking = `refs/remotes/${remote}/${base}`;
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
  const startSha = await gitOrThrow(repo, ['rev-parse', `${startPoint}^{commit}`], 'Reading the base');

  const dir = path.join(spec.root ?? worktreesRoot(), slug(spec.projectName));
  mkdirSync(dir, { recursive: true });
  const name = slug(spec.taskName);
  for (let n = 1; n < 1000; n++) {
    const suffix = n === 1 ? '' : `-${n}`;
    const branch = `task/${name}${suffix}`;
    const where = path.join(dir, name + suffix);
    if (existsSync(where) || (await hasRef(repo, `refs/heads/${branch}`))) continue;
    // --no-track: the task branch must never push to the base branch by itself.
    await gitOrThrow(repo, ['worktree', 'add', '--quiet', '--no-track', '-b', branch, where, startSha], 'Making the worktree');
    return { path: where, branch, startPoint, notes };
  }
  throw new Error(`No free branch name for task/${name}.`);
}

// Copies the project's files (paths relative to the repository) into a new worktree. Returns log lines.
export function copyIntoWorktree(repo: string, worktree: string, files: string[]): { level: 'info' | 'warning'; text: string }[] {
  const lines: { level: 'info' | 'warning'; text: string }[] = [];
  const repoReal = real(repo);
  for (const f of files.map((x) => x.trim()).filter(Boolean)) {
    const from = path.resolve(repoReal, f);
    const to = path.resolve(worktree, f);
    if (path.isAbsolute(f) || !inside(from, repoReal) || !inside(to, path.resolve(worktree))) {
      lines.push({ level: 'warning', text: `Did not copy ${f}: only paths inside the repository are copied.` });
      continue;
    }
    if (!existsSync(from)) {
      lines.push({ level: 'warning', text: `Did not copy ${f}: it is not in ${repo}.` });
      continue;
    }
    try {
      mkdirSync(path.dirname(to), { recursive: true });
      cpSync(from, to, { recursive: true, force: true });
      lines.push({ level: 'info', text: `Copied ${f}.` });
    } catch (err) {
      lines.push({ level: 'warning', text: `Could not copy ${f}: ${err instanceof Error ? err.message : String(err)}` });
    }
  }
  return lines;
}

// Runs the project's setup command in the worktree with the user's login shell (for their PATH).
export function runSetup(command: string, cwd: string, timeoutMs = SETUP_TIMEOUT_MS): Promise<{ ok: boolean; text: string }> {
  return new Promise((resolve) => {
    const shell = process.env.SHELL || '/bin/sh';
    const child = spawn(shell, ['-lc', command], { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const take = (d: Buffer) => {
      out = (out + d.toString()).slice(-LOG_TAIL * 2);
    };
    child.stdout.on('data', take);
    child.stderr.on('data', take);
    const timer = setTimeout(() => child.kill('SIGTERM'), timeoutMs);
    const finish = (ok: boolean, head: string) => {
      clearTimeout(timer);
      const tail = out.trim().slice(-LOG_TAIL);
      resolve({ ok, text: tail ? `${head}\n${tail}` : head });
    };
    child.once('error', (e) => finish(false, `Setup command "${command}" could not start: ${e.message}`));
    child.once('exit', (code, signal) =>
      finish(code === 0, code === 0 ? `Setup command "${command}" finished.` : `Setup command "${command}" failed (${signal ?? `exit ${code}`}).`),
    );
  });
}

/* ---------- worktrees of a repository ---------- */

export interface WorktreeInfo {
  path: string; // real path
  branch: string | null; // null = detached
  head: string;
  gitDir: string | null;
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
    list.push({ path: real(wt), branch, head, gitDir: null });
  }
  return list;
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

export interface FinishSpec {
  repoPath: string;
  worktreePath: string;
  baseBranch: string;
  codeWorktreePath: string | null;
}

export interface FinishOutcome {
  removed: boolean;
  text: string;
  warnings: string[];
}

// Removes the task worktree (and worktrees made inside it) only when none has uncommitted changes and every
// branch in them, and the code branch, is pushed or merged into <remote>/<base> (the local base without a remote).
export async function finishWorktree(spec: FinishSpec): Promise<FinishOutcome> {
  const repo = spec.repoPath;
  const warnings: string[] = [];
  const where = spec.worktreePath;
  const all = await listWorktrees(repo);
  const task = real(where);
  const own = all.find((w) => w.path === task);
  if (!existsSync(where) || !own) {
    return { removed: false, text: `There was no worktree to remove at ${where}.`, warnings };
  }
  const remote = await baseRemote(repo, spec.baseBranch);
  if (remote) {
    const f = await git(repo, ['fetch', '--quiet', '--no-tags', remote]);
    if (!f.ok) warnings.push(`Could not fetch ${remote}; checked against what was last fetched.`);
  }
  const nested = all.filter((w) => w.path !== task && inside(w.path, task));
  const code = spec.codeWorktreePath ? all.find((w) => w.path === real(spec.codeWorktreePath!)) : undefined;
  const toCheck = [...nested, own];
  if (code && !toCheck.includes(code)) toCheck.push(code);

  const problems: string[] = [];
  for (const w of toCheck) {
    const shown = w === own ? 'the worktree' : `the worktree at ${w.path}`;
    const status = await git(w.path, ['status', '--porcelain', '--untracked-files=all']);
    if (!status.ok) {
      problems.push(`git could not read ${shown}: ${status.err}`);
      continue;
    }
    // Worktrees made inside this one show as untracked folders of it; they are checked on their own.
    const changed = status.out
      .split('\n')
      .filter(Boolean)
      .map((l) => path.join(w.path, l.slice(3).replace(/^"|"$/g, '')).replace(/\/$/, ''))
      .filter((f) => !nested.some((n) => inside(f, n.path)));
    if (changed.length) problems.push(`${shown} has uncommitted changes (${changed.length} ${changed.length === 1 ? 'file' : 'files'})`);
    const label = branchLabel(w);
    if (!w.head) continue;
    const safe = remote
      ? (await git(repo, ['branch', '-r', '--contains', w.head])).out.split('\n').some((l) => l.trim().startsWith(`${remote}/`))
      : (await git(repo, ['merge-base', '--is-ancestor', w.head, spec.baseBranch])).ok;
    if (!safe) {
      problems.push(
        remote
          ? `${label} is not pushed to ${remote} or merged into ${remote}/${spec.baseBranch}`
          : `${label} is not merged into ${spec.baseBranch}`,
      );
    }
  }
  if (problems.length) {
    return { removed: false, text: `Kept the worktree at ${where}: ${problems.join('; ')}. Nothing was deleted.`, warnings };
  }
  for (const w of [...nested].sort((a, b) => b.path.length - a.path.length)) {
    const r = await git(repo, ['worktree', 'remove', w.path]);
    if (!r.ok) return { removed: false, text: `Kept the worktree at ${where}: git did not remove ${w.path} (${r.err}).`, warnings };
  }
  const r = await git(repo, ['worktree', 'remove', where]);
  if (!r.ok) return { removed: false, text: `Kept the worktree at ${where}: git did not remove it (${r.err}).`, warnings };
  const branches = [...new Set(toCheck.map(branchLabel))].join(', ');
  return { removed: true, text: `Removed the worktree at ${where}; nothing in it was unsaved. The branch${toCheck.length > 1 ? 'es' : ''} ${branches} stay${toCheck.length > 1 ? '' : 's'}.`, warnings };
}
