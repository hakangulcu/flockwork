// Whose worktree a folder is, from git's own files and without a call of git. A folder can name any repository as its own, and
// bring the files that say so too: a stranger's then passes for a part of one that the user trusts. So the repository has to
// have the worktree in its own list, which lies in its git folder.
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { GIT_FILE, readPlain } from './plain-file.js';

export const exact = (p: string): string => realpathSync.native(p); // in the letters of the disk, as git writes a path

// The path in a line of git's own files (`.git`, commondir, gitdir), which is relative to `dir`. To the letter as git reads it:
// each space counts, and only what ends the line is no part of it. The path is not folded: after a link `..` leads elsewhere
// than its letters say. So only the disk may follow it (exact), never path.resolve or path.join.
export function namedIn(text: string, dir: string, start = ''): string {
  const line = text.slice(start.length).replace(/[\r\n]+$/, '');
  if (!text.startsWith(start) || !line || line.includes('\ufffd')) throw new Error('not as git writes it'); // or letters that cannot be read
  return path.isAbsolute(line) ? line : `${dir}/${line}`;
}
export const GIT_LINE = 'gitdir: '; // what a `.git` that is a file starts with

const named = (dir: string, file: string, start?: string): string => namedIn(readPlain(`${dir}/${file}`, GIT_FILE), dir, start);

// The git folder that the `.git` file of `dir` names, and the one of the whole repository that a worktree's own names. Each
// throws where there is none.
export const gitFolderAt = (dir: string): string => exact(named(dir, '.git', GIT_LINE));
export const commonOf = (own: string): string => exact(named(own, 'commondir'));

// The git folder of the repository that `dir` is a linked worktree of, or null.
export function worktreeOf(dir: string): string | null {
  try {
    const at = exact(dir);
    const own = gitFolderAt(at);
    const git = commonOf(own);
    if (path.dirname(own) !== path.join(git, 'worktrees')) return null;
    const back = named(own, 'gitdir');
    return path.basename(back) === '.git' && exact(path.dirname(back)) === at ? git : null;
  } catch {
    return null; // no linked worktree
  }
}
