// What the window shows about git repositories before anything is made in them: the repositories on this Mac to make
// a project from, and the branches to pick a base from.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { BranchList, IsoTime, Project, RepoEntry } from '../shared/protocol.js';
import { worktreeOf } from './linked.js';
import { GIT_FILE, readPlainLater } from './plain-file.js';
import { USUAL_BASES, branchesOf, git, remoteBranches, remoteOf, repoProblem } from './worktrees.js';

// The repository's own idea of its base: the remote's default branch when the clone knows it, else the branch checked out.
export async function defaultBranch(repo: string): Promise<string | null> {
  const remote = await git(repo, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']);
  if (remote.ok && remote.out) return remote.out.replace(/^origin\//, '');
  return (await git(repo, ['symbolic-ref', '--quiet', '--short', 'HEAD'])).out || null;
}

// The app's own task branches, and those coding agents make for their worktrees.
const AGENT_BRANCH = /^(task\/|worktree-agent-[0-9a-f]+$)/;

// The branches a task can start from, each once: the base first (`base`, or the repository's default), then the usual
// ones, then by newest commit, then those only the remote has, and the branches made for agents last.
// `askRemote` also asks the remote, so branches nobody fetched show too; when it cannot answer, the local list is it.
export async function listBranches(repo: string, base: string | null, askRemote: boolean): Promise<BranchList> {
  const none = (problem: string): BranchList => ({ branches: [], base, problem });
  // A project made in a folder below the repository's root, before that was refused, keeps its branches.
  const problem = await repoProblem(repo);
  if (problem && (base === null || !(await git(repo, ['rev-parse', '--git-dir'])).ok)) return none(problem);
  const first = base ?? (await defaultBranch(repo));
  const remote = await remoteOf(repo);
  // A branch of another remote is left out: a task starts from this one's.
  const here = (await branchesOf(repo)).filter((b) => !b.remote || b.remote === remote).map((b) => b.name);
  const there = askRemote && remote ? await remoteBranches(repo, remote) : [];
  const rank = (name: string) => {
    if (name === first) return -1;
    const usual = USUAL_BASES.indexOf(name);
    return usual >= 0 ? usual : AGENT_BRANCH.test(name) ? USUAL_BASES.length + 1 : USUAL_BASES.length;
  };
  const branches = [...new Set([...here, ...there])].sort((a, b) => rank(a) - rank(b)); // stable: newest first within a rank
  if (!branches.length) return { branches, base: first, problem: 'This repository has no branches yet: make a first commit.' };
  return { branches, base: first, problem: null };
}

const CODE_FOLDERS = ['code', 'dev', 'Developer', 'projects', 'src', 'repos', 'git', 'workspace'];
export const PRIVATE_FOLDERS = ['Desktop', 'Documents', 'Downloads']; // macOS asks the user before an app may look in these
const TEMP_FOLDERS = ['/tmp', '/private', '/var'];
const CHATS_WAIT_MS = 5_000; // an account that takes longer to list its chats is left out

const inside = (child: string, parent: string): boolean => child === parent || child.startsWith(parent + path.sep);
// Not in the user's own home: a home can lie in such a folder.
export const inTempFolder = (dir: string, home: string): boolean => !inside(dir, home) && TEMP_FOLDERS.some((t) => inside(dir, t));
const exists = (p: string) => fs.lstat(p).then(() => true, () => false);

// The git repositories on this Mac, the one used last first: the folders the CLIs' chats ran in, the projects' own, and
// what lies next to those or in the usual code folders, one level deep. Reads folder names and git's own links between a
// worktree and its repository, nothing else; runs no git, so many folders stay quick. Keeps nothing.
export async function findRepos(from: {
  home: string;
  worktrees: string; // the app's own worktrees folder
  chats: (() => Promise<{ cwd: string; lastUsedAt: IsoTime }[]>)[]; // per account
  projects: Pick<Project, 'id' | 'name' | 'repoPath' | 'baseBranch' | 'removedAt'>[]; // removed ones too
  waitMs?: number;
}): Promise<RepoEntry[]> {
  const home = await fs.realpath(from.home);
  const worktrees = await fs.realpath(from.worktrees).catch(() => from.worktrees);
  // Not the user's own repositories: what this and other apps keep for themselves, and temporary folders.
  const kept = [worktrees, path.join(home, '.orchestrator'), path.join(home, 'Library')];
  const left = (dir: string) => kept.some((k) => inside(dir, k)) || inTempFolder(dir, home);

  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never[]>((resolve) => (timer = setTimeout(resolve, from.waitMs ?? CHATS_WAIT_MS, [])));
  const chats = (await Promise.all(from.chats.map((c) => Promise.race([c().catch(() => []), late])))).flat();
  clearTimeout(timer);

  const lastUsed = new Map<string, IsoTime>(); // per folder: many chats share one
  for (const c of chats) if (c.lastUsedAt > (lastUsed.get(c.cwd) ?? '')) lastUsed.set(c.cwd, c.lastUsedAt);

  const found = new Map<string, RepoEntry>(); // by real path
  const add = (dir: string | null, usedAt: IsoTime | null): RepoEntry | undefined => {
    if (!dir || dir === home || left(dir)) return undefined;
    const r = found.get(dir) ?? { path: dir, name: path.basename(dir), lastUsedAt: null, projectId: null, before: null };
    if (usedAt && usedAt > (r.lastUsedAt ?? '')) r.lastUsedAt = usedAt;
    found.set(dir, r);
    return r;
  };
  await Promise.all([
    ...[...lastUsed].map(async ([cwd, usedAt]) => add(await mainFolder(cwd, home), usedAt)),
    ...from.projects.map(async (p) => {
      const folder = await fs.realpath(p.repoPath).catch(() => null);
      const main = await mainFolder(p.repoPath, home);
      // One without git (take_over_chat), also the home folder, can only come back, not be added anew.
      if (!main && p.removedAt && folder) {
        found.set(folder, { path: folder, name: path.basename(folder), lastUsedAt: null, projectId: null, before: { name: p.name, baseBranch: p.baseBranch } });
        return;
      }
      const repo = add(main, null);
      // A project in a folder below the repository's own does not take the repository.
      if (!repo || repo.path !== folder) return;
      if (p.removedAt) repo.before = { name: p.name, baseBranch: p.baseBranch };
      else repo.projectId = p.id;
    }),
  ]);

  const known = [...found.keys()];
  // Desktop and the like are looked into only when something known already lies in them.
  const closed = PRIVATE_FOLDERS.map((f) => path.join(home, f)).filter((f) => !known.some((k) => inside(k, f)));
  const beside = known.map((k) => path.dirname(k));
  const scan = new Set([...beside, ...CODE_FOLDERS.map((f) => path.join(home, f))]);
  // The disk does not tell upper from lower case, so neither does this.
  const isClosed = (dir: string) => closed.some((c) => inside(dir.toLowerCase(), c.toLowerCase()));
  const children = await Promise.all([...scan].map((dir) => childFolders(dir, isClosed, [home, path.dirname(home), '/'])));
  await Promise.all([...new Set(children.flat())].map(async (dir) => (await exists(path.join(dir, '.git'))) && add(await mainFolder(dir, home, isClosed), null)));

  return [...found.values()].sort((a, b) => (b.lastUsedAt ?? '').localeCompare(a.lastUsedAt ?? '') || a.name.localeCompare(b.name));
}

// The real path of `p`, or null when it or any link on the way leads into a closed folder: every step is checked before
// the disk is asked about it, so nothing in a closed folder is looked at.
async function openPath(p: string, closed: (dir: string) => boolean): Promise<string | null> {
  let at = '/';
  let links = 0;
  for (let todo = p.split(path.sep).filter(Boolean); todo.length; ) {
    const next = path.join(at, todo.shift()!);
    if (closed(next)) return null;
    if (!(await fs.lstat(next)).isSymbolicLink()) {
      at = next;
      continue;
    }
    if (++links > 32) return null; // a circle
    const to = await fs.readlink(next);
    if (path.isAbsolute(to)) at = '/';
    todo = [...to.split(path.sep).filter(Boolean), ...todo];
  }
  return at;
}

// The real paths of the folders directly in `dir`; none for a folder in `never`, a closed one, or one that cannot be read.
async function childFolders(dir: string, closed: (dir: string) => boolean, never: string[]): Promise<string[]> {
  try {
    const at = await openPath(dir, closed);
    if (!at || never.includes(at)) return [];
    const entries = (await fs.readdir(at, { withFileTypes: true })).filter((e) => (e.isDirectory() || e.isSymbolicLink()) && !e.name.startsWith('.'));
    const real = await Promise.all(entries.map((e) => openPath(path.join(at, e.name), closed).catch(() => null)));
    return real.filter((p): p is string => !!p);
  } catch {
    return [];
  }
}

export interface GitPlace {
  repoPath: string; // main repository root, real path
  worktreePath: string; // this worktree's root (equals repoPath in the main checkout), real path
  branch: string | null; // checked out branch, or null when detached
}

async function readBranch(headFile: string): Promise<string | null> {
  const text = await readPlainLater(headFile, GIT_FILE).catch(() => '');
  const match = /^ref:\s*refs\/heads\/(.+)$/.exec(text.trim());
  return match ? match[1]! : null;
}

// The repository, worktree and branch `dir` is in, read straight from git's own files (no git subprocess).
// Null when `dir` is not in a repository, gone, its repository lies in a closed folder, or does not know this worktree.
export async function gitPlace(dir: string, home: string, closed: (dir: string) => boolean = () => false): Promise<GitPlace | null> {
  try {
    for (let at = await fs.realpath(dir); at !== home && at !== path.dirname(at); at = path.dirname(at)) {
      const dotGit = path.join(at, '.git');
      const stat = await fs.lstat(dotGit).catch(() => null);
      if (stat?.isDirectory() && (await exists(path.join(dotGit, 'HEAD')))) {
        return { repoPath: at, worktreePath: at, branch: await readBranch(path.join(dotGit, 'HEAD')) };
      }
      if (!stat?.isFile()) continue;
      // A worktree: .git names its folder in the repository's .git, whose commondir names that .git.
      const own = path.resolve(at, (await readPlainLater(dotGit, GIT_FILE)).replace(/^gitdir:\s*/, '').trim());
      if ((await openPath(own, closed).catch(() => own)) === null) return null;
      const common = await readPlainLater(path.join(own, 'commondir'), GIT_FILE).catch(() => null);
      if (common === null) continue; // a submodule: its parent repository is the one
      const main = path.resolve(own, common.trim());
      if (path.basename(main) !== '.git' || !worktreeOf(at)) return null;
      return { repoPath: await fs.realpath(path.dirname(main)), worktreePath: at, branch: await readBranch(path.join(own, 'HEAD')) };
    }
  } catch {
    // gone, or not readable
  }
  return null;
}

// The main folder of the repository `dir` is in, also when that is one of its worktrees; null when there is none, or
// when that worktree's repository is in a closed folder.
async function mainFolder(dir: string, home: string, closed: (dir: string) => boolean = () => false): Promise<string | null> {
  return (await gitPlace(dir, home, closed))?.repoPath ?? null;
}
