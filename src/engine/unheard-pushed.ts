// The branches that this Mac pushed, as git has them here: nothing is fetched, no remote is asked and nothing is written. Git keeps in
// its log of refs/remotes/<remote>/<branch> when the branch came there, and whether by a push from here or by a fetch.
import type { Project } from '../shared/protocol.js';
import { baseOf, commitOf, holds } from './merge.js';
import { git, listWorktrees } from './worktrees.js';

export interface Head {
  ref: string; // refs/remotes/<remote>/<branch>
  branch: string;
  commit: string;
  madeAt: number; // the commit, ms
}
export type Repo = Pick<Project, 'repoPath' | 'baseBranch'>;

// All branches on the remotes, as last seen here, but for the base. Null: git does not say, as in a folder that is no repository.
export async function headsOf({ repoPath, baseBranch }: Repo): Promise<Head[] | null> {
  const [refs, names] = [await git(repoPath, ['for-each-ref', '--format=%(refname) %(objectname) %(committerdate:unix) %(symref)', 'refs/remotes']), await git(repoPath, ['remote'])];
  if (!refs.ok || !names.ok) return null;
  const remotes = names.out.split('\n').filter(Boolean).sort((a, b) => b.length - a.length); // a name can have a slash
  return refs.out.split('\n').flatMap((line): Head[] => {
    const [ref = '', commit = '', at = '', points] = line.split(' ');
    const remote = remotes.find((r) => ref.startsWith(`refs/remotes/${r}/`));
    const branch = remote ? ref.slice(`refs/remotes/${remote}/`.length) : '';
    return !branch || points || branch === baseBranch ? [] : [{ ref, branch, commit, madeAt: Number(at) * 1000 }];
  });
}

// When this Mac pushed the branch to where it stands there (ms, to the second). Null: it was fetched, or git does not say.
export async function pushedAt({ repoPath }: Repo, { ref, commit }: Head): Promise<number | null> {
  const r = await git(repoPath, ['reflog', 'show', '-n', '1', '--date=unix', '--format=%H %gd %gs', ref, '--']);
  const [, at, how] = new RegExp(`^${commit} .*@\\{(\\d+)\\} (.*)$`).exec(r.ok ? r.out : '') ?? [];
  return at && how === 'update by push' ? Number(at) * 1000 : null;
}

// The base that it is compared with. Null: there is none here, or the base has all of it already.
export async function baseFor({ repoPath, baseBranch }: Repo, head: Head): Promise<string | null> {
  const { baseRef } = await baseOf({ repoPath, baseBranch });
  const base = (await commitOf(repoPath, baseRef)) || (await commitOf(repoPath, `refs/heads/${baseBranch}`));
  return base && !(await holds(repoPath, base, head.commit)) ? base : null;
}

// Where each branch is checked out.
export async function foldersOf({ repoPath }: Repo): Promise<Map<string, string>> {
  return new Map((await listWorktrees(repoPath)).flatMap((w) => (w.branch ? [[w.branch, w.path]] : [])));
}
