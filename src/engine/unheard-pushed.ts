// The branches that this Mac pushed, as git has them here: nothing is fetched, no remote is asked and nothing is written. Git keeps in
// its log of refs/remotes/<remote>/<branch> when the branch came there, and whether by a push from here or by a fetch.
// What git did not answer is an error, and no answer: who asked tries it again later.
import type { Project } from '../shared/protocol.js';
import { git, type GitResult, listWorktrees } from './worktrees.js';

export interface Head {
  ref: string; // refs/remotes/<remote>/<branch>
  branch: string;
  commit: string;
  madeAt: number; // the commit, ms
}
export interface Heads {
  heads: Head[]; // all branches on the remotes, as last seen here, but for the base
  bases: ReadonlyMap<string, string>; // the base on the remotes and here, by the name of the ref: its commit
  follows: string | null; // the ref that the local base follows
  here: ReadonlyMap<string, string>; // the branches of this Mac, each with the ref that it follows, or ''
}
export type Repo = Pick<Project, 'repoPath' | 'baseBranch'>;

export class NoAnswer extends Error {}
const answered = (r: GitResult): GitResult => {
  if (!r.ok) throw new NoAnswer(r.err);
  return r;
};

// Null: git does not say, as in a folder that is no repository.
export async function headsOf({ repoPath, baseBranch }: Repo): Promise<Heads | null> {
  const [HERE, here] = ['refs/heads/', `refs/heads/${baseBranch}`];
  const refs = await git(repoPath, ['for-each-ref', '--format=%(refname) %(objectname) %(committerdate:unix) %(symref) %(upstream)', 'refs/remotes', 'refs/heads']);
  const names = await git(repoPath, ['remote']);
  if (!refs.ok || !names.ok) return null;
  const remotes = names.out.split('\n').filter(Boolean).sort((a, b) => b.length - a.length); // a name can have a slash
  const bases = new Map<string, string>();
  let follows: string | null = null;
  const locals = new Map<string, string>();
  const heads = refs.raw.split('\n').flatMap((line): Head[] => {
    const [ref = '', commit = '', at = '', points, upstream] = line.split(' ');
    if (ref.startsWith(HERE)) locals.set(ref.slice(HERE.length), upstream ?? '');
    if (ref === here) {
      follows = upstream || null;
      bases.set(ref, commit);
    }
    const remote = remotes.find((r) => ref.startsWith(`refs/remotes/${r}/`));
    const branch = remote ? ref.slice(`refs/remotes/${remote}/`.length) : '';
    if (!branch || points) return [];
    if (branch !== baseBranch) return [{ ref, branch, commit, madeAt: Number(at) * 1000 }];
    bases.set(ref, commit);
    return [];
  });
  return { heads, bases, follows, here: locals };
}

// The commit of the base that a branch is compared with. Null: there is none here.
export function baseOfHead({ baseBranch }: Repo, ref: string, branch: string, { bases, follows }: Heads): string | null {
  return bases.get(follows ?? '') ?? bases.get(`${ref.slice(0, -branch.length)}${baseBranch}`) ?? bases.get(`refs/heads/${baseBranch}`) ?? null;
}

// When this Mac pushed the branch (ms, to the second): to where it stands there, and before that. Null: that was fetched, or git keeps no log.
export interface Pushed {
  at: number;
  before: number[];
}
export async function pushedAt({ repoPath }: Repo, { ref, commit }: Head): Promise<Pushed | null> {
  const r = answered(await git(repoPath, ['reflog', 'show', '-n', '500', '--date=unix', '--format=%H %gd %gs', ref, '--']));
  const log = r.out.split('\n').map((l) => /^(\S+) .*@\{(\d+)\} (.*)$/.exec(l));
  const [last] = log;
  if (last?.[1] !== commit || last[3] !== 'update by push') return null;
  return { at: Number(last[2]) * 1000, before: log.slice(1).flatMap((l) => (l?.[3] === 'update by push' ? [Number(l[2]) * 1000] : [])) };
}

export async function has({ repoPath }: Repo, base: string, commit: string): Promise<boolean> {
  // Not by the exit code of merge-base, which is also one of a git that failed.
  return !answered(await git(repoPath, ['rev-list', '-n', '1', '--end-of-options', `${base}..${commit}`])).out;
}

// The base as it was before this commit came into it by a merge. Null: it came in another way, and what was before nobody can tell.
export async function beforeMerge({ repoPath }: Repo, base: string, commit: string): Promise<string | null> {
  const r = answered(await git(repoPath, ['log', '--first-parent', '--merges', '-n', '500', '--format=%P', '--end-of-options', `${commit}..${base}`]));
  const [was] = r.out.split('\n').map((l) => l.split(' ')).find((p) => p.length === 2 && p[1] === commit) ?? [];
  return was ?? null;
}

// When the work on the branch began, as its commits say (ms).
export async function begunAt({ repoPath }: Repo, base: string, commit: string): Promise<number> {
  const r = answered(await git(repoPath, ['log', '-n', '1000', '--format=%at %ct', '--end-of-options', `${base}..${commit}`]));
  return Math.min(...r.out.split(/\s+/).filter(Boolean).map(Number)) * 1000;
}

// Where each branch is checked out, and all folders of the repository.
export interface Folders {
  of: ReadonlyMap<string, string>;
  all: readonly string[];
  now: readonly { path: string; branch: string | null; head: string }[]; // as git has them at this moment
}
export async function foldersOf({ repoPath }: Repo): Promise<Folders> {
  const all = await listWorktrees(repoPath);
  if (!all.length) throw new NoAnswer(); // it always has one
  return { of: new Map(all.flatMap((w) => (w.branch ? [[w.branch, w.path]] : []))), all: [repoPath, ...all.map((w) => w.path)], now: all };
}
