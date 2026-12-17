// What the New project dialog needs to know about a chosen folder, read cheaply from git.
import { execFile } from 'node:child_process';

const git = (dir: string, args: string[]) =>
  new Promise<string | null>((resolve) => {
    execFile('git', ['-C', dir, ...args], { timeout: 3000 }, (error, stdout) => resolve(error ? null : stdout.trim() || null));
  });

export async function readRepo(dir: string): Promise<{ isGitRepo: boolean; baseBranch: string | null }> {
  if ((await git(dir, ['rev-parse', '--is-inside-work-tree'])) !== 'true') return { isGitRepo: false, baseBranch: null };
  // The remote's default branch when the clone knows it, else the branch checked out now.
  const remote = await git(dir, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']);
  if (remote) return { isGitRepo: true, baseBranch: remote.replace(/^origin\//, '') };
  const current = await git(dir, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  return { isGitRepo: true, baseBranch: current };
}
