// What the window shows about git repositories before anything is made in them: the branches to pick a base from.
import { existsSync } from 'node:fs';
import type { BranchList } from '../shared/protocol.js';
import { USUAL_BASES, branchesOf, git, remoteBranches, remoteOf } from './worktrees.js';

// The repository's own idea of its base: the remote's default branch when the clone knows it, else the branch checked out.
export async function defaultBranch(repo: string): Promise<string | null> {
  const remote = await git(repo, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']);
  if (remote.ok && remote.out) return remote.out.replace(/^origin\//, '');
  return (await git(repo, ['symbolic-ref', '--quiet', '--short', 'HEAD'])).out || null;
}

// The branches a task can start from, each once: the base first (`base`, or the repository's default), then the usual
// ones, then by newest commit, then those only the remote has, and the app's own task branches last.
// `askRemote` also asks the remote, so branches nobody fetched show too; when it cannot answer, the local list is it.
export async function listBranches(repo: string, base: string | null, askRemote: boolean): Promise<BranchList> {
  const none = (problem: string): BranchList => ({ branches: [], base, problem });
  if (!existsSync(repo)) return none('This folder is gone.');
  if (!(await git(repo, ['rev-parse', '--git-dir'])).ok) return none('This folder is not a git repository. Chats in tasks need one for their worktrees.');
  const first = base ?? (await defaultBranch(repo));
  const remote = await remoteOf(repo);
  // A branch of another remote is left out: a task starts from this one's.
  const here = (await branchesOf(repo)).filter((b) => !b.remote || b.remote === remote).map((b) => b.name);
  const there = askRemote && remote ? await remoteBranches(repo, remote) : [];
  const rank = (name: string) => {
    if (name === first) return -1;
    const usual = USUAL_BASES.indexOf(name);
    return usual >= 0 ? usual : name.startsWith('task/') ? USUAL_BASES.length + 1 : USUAL_BASES.length;
  };
  const branches = [...new Set([...here, ...there])].sort((a, b) => rank(a) - rank(b)); // stable: newest first within a rank
  if (!branches.length) return { branches, base: first, problem: 'This repository has no branches yet: make a first commit.' };
  return { branches, base: first, problem: null };
}
