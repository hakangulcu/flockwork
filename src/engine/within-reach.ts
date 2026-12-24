// Where git may look in a repository that has others in it as submodules. It goes into each by itself when it is asked what is
// not committed, and runs there what the config of that one names. His trust reaches the submodules whose git folder lies in that
// of the project, and no other repository (trust.ts). So git goes into the first as it always does, and stays out of the others:
// of those it says only whether they are at another commit.

import path from 'node:path';
import { git, mayWork, onDisk, real, type GitOptions, type GitResult } from './worktrees.js';

interface Modules {
  top: string; // the folder that their paths start from
  within: string[]; // with all that is in them
  out: string[]; // it, or one in it, is not reached
}

// Null: git did not say.
async function modulesOf(dir: string, opts: GitOptions): Promise<Modules | null> {
  const index = await git(dir, ['ls-files', '-s', '-z', '--full-name', '--', ':/'], opts);
  if (!index.ok) return null;
  const files = [...index.raw.matchAll(/(?:^|\0)160000 [^\t]*\t([^\0]+)/g)].map((m) => m[1]!);
  if (!files.length) return { top: dir, within: [], out: [] };
  const root = await git(dir, ['rev-parse', '--show-toplevel'], opts);
  if (!root.ok) return null;
  const found: Modules = { top: real(root.raw.replace(/\n$/, '')), within: [], out: [] };
  for (const file of new Set(files)) ((await mayEnter(path.join(found.top, file), opts)) ? found.within : found.out).push(file);
  return found;
}

async function mayEnter(at: string, opts: GitOptions): Promise<boolean> {
  try {
    if (real(at) !== at || at.includes('\ufffd')) return false; // a link on the way, or a name that cannot be read
    if (!onDisk(path.join(at, '.git'))) return true; // not checked out: there is nothing to go into
  } catch {
    return false;
  }
  return mayWork(at) && (await modulesOf(at, opts))?.out.length === 0;
}

// The submodules of this folder that git stays out of.
export const outOfReach = async (dir: string, opts: GitOptions = {}): Promise<string[]> => (await modulesOf(dir, opts))?.out ?? [];

// For a command that git would go on with in the submodules when the user's git is set up so (submodule.recurse).
export async function onlyHere(dir: string, opts: GitOptions = {}): Promise<string[]> {
  const found = await modulesOf(dir, opts);
  return found && !found.out.length ? [] : ['-c', 'submodule.recurse=false'];
}

// Asks git for a status or a diff with the files on disk, names after -z and no path given.
export async function lookInto(dir: string, opts: GitOptions): Promise<(args: ['status' | 'diff', ...string[]]) => Promise<GitResult>> {
  const found = await modulesOf(dir, opts);
  return async (args) => {
    if (found && !found.out.length) return git(dir, [...args, '--'], opts);
    const [does, ...how] = args;
    const all = await git(dir, [does, '--ignore-submodules=dirty', ...how, '--'], opts);
    if (!all.ok || !found?.within.length) return all;
    const more = await git(found.top, ['--literal-pathspecs', ...args, '--', ...found.within], opts);
    if (!more.ok) return more;
    const name = (line: string) => (does === 'status' && !line.startsWith('## ') ? line.slice(3) : line);
    const named = new Set(all.raw.split('\0').map(name));
    return { ...all, raw: all.raw + more.raw.split('\0').flatMap((l) => (l && !named.has(name(l)) ? [`${l}\0`] : [])).join('') };
  };
}
