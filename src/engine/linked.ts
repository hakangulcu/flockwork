// Whose worktree a folder is, from git's own files and without a call of git. A folder can name any repository as its own, and
// bring the files that say so too: a stranger's then passes for a part of one that the user trusts. So the repository has to
// have the worktree in its own list, which lies in its git folder.
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { GIT_FILE, readPlain } from './plain-file.js';

export const exact = (p: string): string => realpathSync.native(p); // in the letters of the disk, as git writes a path
export const lineOf = (file: string): string => readPlain(file, GIT_FILE).replace(/^gitdir:\s*/, '').trim();

// The git folder of the repository that `dir` is a linked worktree of, or null.
export function worktreeOf(dir: string): string | null {
  try {
    const own = path.resolve(dir, lineOf(path.join(dir, '.git')));
    const git = exact(path.resolve(own, lineOf(path.join(own, 'commondir'))));
    if (exact(path.dirname(own)) !== path.join(git, 'worktrees')) return null;
    return exact(path.dirname(path.resolve(own, lineOf(path.join(own, 'gitdir'))))) === exact(dir) ? git : null;
  } catch {
    return null; // no linked worktree
  }
}
