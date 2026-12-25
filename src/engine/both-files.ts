// The files of a task's folder as they are, committed or not: what a second folder needs to begin from the very same point (both.ts),
// and what each of the two changed since. The first folder is only read. Git looks at it through a copy of its index, so that what
// is staged there stays as it is, and what git writes goes into the repository's store (or beside it), never into the folder.
import { chmodSync, constants, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readlinkSync, renameSync, rmdirSync, rmSync, symlinkSync } from 'node:fs';
import { copyFile, readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { TaskPair } from '../shared/protocol.js';
import { git, GIT_LIMITS, hiddenIn, inProgress, inside, nestedWorktrees, onDisk, ownGitDir, readCopies, real, unsavedFiles, type GitOptions, type GitResult } from './worktrees.js';
import { lookInto } from './within-reach.js';

const SHOWN_LEFT = 20;
const MOST_LOOKED = 300_000; // names that are compared below ignored folders
const SHOWN_CHANGED = 200;
// The user's own answers to a chat there, "always allow" among them, when git does not have the file: they were given to the first chat.
const LOCAL_SETTINGS = '.claude/settings.local.json';
// Nothing starts for it: no watcher of files, no index in two parts.
const QUIET = ['-c', 'core.fsmonitor=false', '-c', 'core.splitIndex=false', '-c', 'core.untrackedCache=false'];
const BY = { NAME: 'Flockwork', EMAIL: 'flockwork@localhost', DATE: '2000-01-01T00:00:00Z' }; // the same content is the same commit
const byApp = Object.fromEntries(['AUTHOR', 'COMMITTER'].flatMap((who) => Object.entries(BY).map(([what, is]) => [`GIT_${who}_${what}`, is])));

// Why it cannot be done, in one short sentence for the user.
export class CannotCopy extends Error {}

const need = (r: GitResult, what: string): GitResult => {
  if (!r.ok) throw new Error(`git could not ${what}: ${r.err.split('\n').at(-1)}`);
  return r;
};
const list = (paths: string[]): string => paths.map((p) => `${p}\0`).join('');
const split = (raw: string): string[] => raw.split('\0').filter(Boolean);

interface Open {
  tree: string; // all files that git does not ignore
  paths: string[]; // those that are not as in the last commit, on disk or in the index
  hidden: string[]; // of these the ones that git was told to take as unchanged
  nested: string[]; // repositories of their own in it, which git takes for one thing
  modules: string[]; // submodules at another commit, or with changes of their own
}

// skip: files that do not count.
async function openIn(folder: string, skip: ReadonlySet<string>, opts: GitOptions): Promise<Open> {
  const dir = ownGitDir(folder);
  if (!dir) throw new Error(`git does not know the folder ${folder}`);
  const status = need(await (await lookInto(folder, opts))(['status', '--porcelain', '-z', '--no-renames', '--untracked-files=all']), 'look into the folder');
  if (status.raw.includes('\ufffd')) throw new CannotCopy('A file there has a name that cannot be read.');
  const hidden = (await hiddenIn(folder, GIT_LIMITS.write)).filter((f) => !skip.has(f));
  const found = split(status.raw).map((l) => ({ code: l.slice(0, 2), file: l.slice(3) }));
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'orchestrator-index-'));
  try {
    const index = path.join(tmp, 'index');
    if (existsSync(path.join(dir, 'index'))) copyFileSync(path.join(dir, 'index'), index);
    const env = { ...opts.env, GIT_INDEX_FILE: index };
    const update = async (args: string[], files: string[]) => {
      if (files.length) need(await git(folder, [...QUIET, 'update-index', ...args, '-z', '--stdin'], { ...opts, env, input: list(files) }), 'read its files');
    };
    const links = new Set([...need(await git(folder, ['ls-files', '-s', '-z'], { ...opts, env }), 'list its files').raw.matchAll(/(?:^|\0)160000 [^\t]*\t([^\0]+)/g)].map((m) => m[1]!));
    const nested = found.filter((f) => f.file.endsWith('/')).map((f) => f.file);
    const paths = [...new Set([...found.map((f) => f.file).filter((f) => !f.endsWith('/') && !skip.has(f)), ...hidden])];
    await update(['--no-assume-unchanged'], hidden);
    await update(['--no-skip-worktree'], hidden);
    await update(['--add', '--remove', '--replace'], paths);
    const tree = need(await git(folder, [...QUIET, 'write-tree'], { ...opts, env }), 'read its files').out;
    return { tree, paths: paths.filter((p) => !links.has(p)), hidden, nested, modules: paths.filter((p) => links.has(p)) };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

// What git writes goes to a folder of its own, which goes afterwards.
async function aside<T>(folder: string, opts: GitOptions, read: (opts: GitOptions) => Promise<T>): Promise<T> {
  const objects = mkdtempSync(path.join(os.tmpdir(), 'orchestrator-objects-'));
  try {
    const own = path.resolve(folder, need(await git(folder, ['rev-parse', '--git-path', 'objects'], opts), 'find its store').out);
    return await read({ ...opts, env: { ...opts.env, GIT_OBJECT_DIRECTORY: objects, GIT_ALTERNATE_OBJECT_DIRECTORIES: JSON.stringify(own) } });
  } finally {
    rmSync(objects, { recursive: true, force: true });
  }
}

export async function headOf(folder: string, signal?: AbortSignal): Promise<string> {
  return need(await git(folder, ['rev-parse', '--verify', '--end-of-options', 'HEAD^{commit}'], { signal }), 'find its last commit').out;
}

// Unchanged copies of the project's files: each folder gets its own. And what the user allowed there.
async function notToCopy(folder: string, project: string, signal?: AbortSignal): Promise<{ skip: Set<string>; ignored: string[]; settings: boolean }> {
  const files = await unsavedFiles(folder, await nestedWorktrees(project, folder), readCopies(folder), GIT_LIMITS.write, project);
  if (typeof files === 'string') throw new Error(`git could not look into the folder: ${files}`);
  signal?.throwIfAborted();
  const own = await git(folder, ['ls-files', '--error-unmatch', '--', LOCAL_SETTINGS], { signal });
  const settings = !own.ok && !!onDisk(path.join(folder, LOCAL_SETTINGS));
  return { skip: new Set([...files.untrackedCopies.map((f) => path.relative(folder, f)), ...(own.ok ? [] : [LOCAL_SETTINGS])]), ignored: files.ignored, settings };
}

export interface SameFiles {
  start: string; // a commit of all as it was, on no branch
  left?: string[]; // what the second folder does not have, as in TaskPair
  leftMore?: number;
  leftUnknown?: true;
}

// Makes the files of `to`, a new worktree at the last commit of `from`, those of `from`: changed, new and deleted ones, staged or not,
// with their modes and links. Throws when they are not the same at the end, so also when something wrote in `from` meanwhile.
export async function sameFiles(from: string, to: string, head: string, project: string, signal?: AbortSignal): Promise<SameFiles> {
  const opts: GitOptions = { limitMs: GIT_LIMITS.write, signal };
  const doing = inProgress(from);
  if (doing) throw new CannotCopy(`A ${doing} is not finished in its folder.`);
  const [first, second] = [await notToCopy(from, project, signal), await notToCopy(to, project, signal)];
  const skip = new Set([...first.skip, ...[...second.skip].filter((f) => !onDisk(path.join(from, f)))]);
  const was = await openIn(from, skip, opts);
  if (was.modules.length) throw new CannotCopy(`Its submodule ${was.modules[0]} has changes of its own.`);
  if (need(await git(from, ['ls-files', '-u', '-z'], opts), 'list its files').raw) throw new CannotCopy('A conflict is not solved in its folder.');
  const now = await openIn(to, skip, opts);
  const paths = [...new Set([...was.paths, ...now.paths])].sort();
  // First what goes, the deepest first: a file can stand where a folder was.
  const goes = paths.filter((p) => !onDisk(path.join(from, p)) || onDisk(path.join(from, p))!.isDirectory());
  for (const p of goes.reverse()) remove(to, p);
  for (const p of paths) if (!goes.includes(p)) await copyOne(from, to, p);
  signal?.throwIfAborted();
  await sameIndex(from, to, opts);
  const [again, made, commit] = [await openIn(from, skip, opts), await openIn(to, skip, opts), await headOf(from, signal)];
  if (commit !== head || again.tree !== was.tree || made.tree !== was.tree) throw new CannotCopy('Files changed in its folder meanwhile.');
  const start = need(await git(to, ['commit-tree', '-p', head, '-m', 'The files at the question', was.tree], { ...opts, env: byApp }), 'keep how it began').out;
  const copies = readCopies(to);
  const lacks = await lacking(from, to, opts);
  // A file that the app copied is there, but as the project has it and not as it was changed in the first folder.
  const all = [...new Set([...lacks.names, ...first.ignored.filter((f) => copies[f] !== undefined), ...was.nested, ...(first.settings ? [LOCAL_SETTINGS] : [])])].sort();
  const left = all.filter((f) => !all.some((dir) => dir !== f && dir.endsWith('/') && f.startsWith(dir)));
  return {
    start,
    ...(left.length ? { left: left.slice(0, SHOWN_LEFT) } : {}),
    ...(left.length > SHOWN_LEFT ? { leftMore: left.length - SHOWN_LEFT } : {}),
    ...(lacks.unknown ? { leftUnknown: true } : {}),
  };
}

// What git ignores in `from` and `to` does not have: also caches, which a project without a setup command misses most, and a folder
// that is there but lacks something. Only names are compared. A look that fails keeps nobody from working: it says that it did.
async function lacking(from: string, to: string, opts: GitOptions): Promise<{ names: string[]; unknown: boolean }> {
  const names: string[] = [];
  let [looked, unknown] = [0, false];
  const lacks = async (folder: string): Promise<boolean> => {
    const [mine, there] = await Promise.all([readdir(path.join(from, folder), { withFileTypes: true }), readdir(path.join(to, folder))]);
    opts.signal?.throwIfAborted();
    const has = new Set(there);
    if (mine.some((e) => !has.has(e.name))) return true;
    looked += mine.length;
    if (looked > MOST_LOOKED) throw new Error('there are too many files');
    for (const e of mine) if (e.isDirectory() && (await lacks(path.join(folder, e.name)))) return true;
    return false;
  };
  const status = await (await lookInto(from, opts))(['status', '--porcelain', '-z', '--ignored', '--untracked-files=normal']);
  if (!status.ok) unknown = true;
  for (const line of split(status.raw)) {
    if (!line.startsWith('!! ')) continue;
    const file = line.slice(3);
    try {
      const at = onDisk(path.join(to, file));
      if (!at || (file.endsWith('/') && (!at.isDirectory() || (await lacks(file))))) names.push(file);
    } catch {
      opts.signal?.throwIfAborted();
      unknown = true;
    }
  }
  return { names, unknown };
}

function remove(to: string, file: string): void {
  const at = path.join(to, file);
  if (!inside(real(path.dirname(at)), real(to)) && existsSync(path.dirname(at))) throw new Error(`a link in the new folder leads out of it: ${file}`);
  if (onDisk(at)?.isDirectory()) return;
  rmSync(at, { force: true });
  for (let dir = path.dirname(at); dir !== to && inside(dir, to); dir = path.dirname(dir)) {
    try {
      rmdirSync(dir);
    } catch {
      break; // something is in it
    }
  }
}

async function copyOne(from: string, to: string, file: string): Promise<void> {
  const [source, at] = [path.join(from, file), path.join(to, file)];
  const st = lstatSync(source);
  mkdirSync(path.dirname(at), { recursive: true });
  if (!inside(real(path.dirname(at)), real(to))) throw new Error(`a link in the new folder leads out of it: ${file}`);
  if (onDisk(at)) rmSync(at, { recursive: true });
  if (st.isSymbolicLink()) {
    const target = readlinkSync(source);
    if (path.isAbsolute(target) && [from, real(from)].some((dir) => inside(target, dir))) throw new CannotCopy('A link in its folder leads to that folder itself.');
    return symlinkSync(target, at);
  }
  if (!st.isFile()) throw new Error(`${file} is not a file`);
  await copyFile(source, at, constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL);
  chmodSync(at, st.mode & 0o777);
}

// The index too: what was staged is, and what git was told to pass over it passes over. Only the times of the files are its own.
async function sameIndex(from: string, to: string, opts: GitOptions): Promise<void> {
  const [a, b] = [ownGitDir(from), ownGitDir(to)];
  if (!a || !b) throw new Error('a folder lost its git data');
  const tmp = path.join(b, `index.${process.pid}`);
  try {
    copyFileSync(path.join(a, 'index'), tmp);
    need(await git(from, [...QUIET, 'update-index', '--no-split-index', '--no-untracked-cache', '--no-fsmonitor', '--force-write-index'], { ...opts, env: { ...opts.env, GIT_INDEX_FILE: tmp } }), 'read what is staged');
    renameSync(tmp, path.join(b, 'index'));
  } finally {
    rmSync(tmp, { force: true });
  }
  await git(to, [...QUIET, 'update-index', '-q', '--refresh'], opts); // says 1 for each file that is changed
}

// What the folder's files changed since `start`, counted by git. It asks git to keep that commit too: git cleans up one
// that no branch holds after two weeks, and that is counted anew here.
export async function changedSince(folder: string, start: string, project: string, signal?: AbortSignal): Promise<TaskPair['changed'] | null> {
  const opts: GitOptions = { limitMs: GIT_LIMITS.write, signal };
  const commit = await git(folder, ['cat-file', 'commit', start], opts);
  if (!commit.ok) return null; // it is gone
  await git(folder, ['hash-object', '-t', 'commit', '-w', '--stdin'], { ...opts, input: commit.raw });
  return aside(folder, opts, async (there) => {
    const { skip } = await notToCopy(folder, project, signal);
    const { tree } = await openIn(folder, skip, there);
    const r = need(await git(folder, ['diff-tree', '-r', '--no-renames', '--numstat', '-z', '--no-ext-diff', '--no-textconv', '--ignore-submodules=none', start, tree], there), 'count the changes');
    const files = split(r.raw).map((line) => {
      const [, added, removed, file] = /^(\S+)\t(\S+)\t([^]+)$/.exec(line)!;
      return { path: file!, added: Number(added) || 0, removed: Number(removed) || 0 };
    });
    return { files: files.slice(0, SHOWN_CHANGED), ...(files.length > SHOWN_CHANGED ? { more: files.length - SHOWN_CHANGED } : {}) };
  });
}
