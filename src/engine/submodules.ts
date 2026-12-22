// The submodules of a task's worktree. Each worktree has its own copy of them, with its own branches, stash and log, and the
// commit that the task's branch points at travels with no merge and no push: what only that copy holds goes with the worktree.

import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { git, hasRef, looseCommits, ownGitDir, real, unsavedFiles } from './worktrees.js';

const SHOWN_COMMITS = 20; // of each submodule

// Each submodule by its name, with its git folder and, when it is checked out, its files. Also those in submodules, and those
// that a branch had which is not checked out now: git keeps them in the worktree's folder `modules`.
interface Submodule {
  name: string;
  gitDir: string;
  files: string | null;
}

async function submodulesOf(wt: string, limitMs: number, prefix = ''): Promise<Submodule[]> {
  const index = await git(wt, ['ls-files', '-s', '-z'], { limitMs });
  if (!index.ok) throw new Error(index.err);
  const found: Submodule[] = [];
  for (const [, file] of index.raw.matchAll(/(?:^|\0)160000 [^\t]*\t([^\0]+)/g)) {
    const files = path.join(wt, file!);
    const gitDir = ownGitDir(files);
    if (gitDir && existsSync(gitDir)) found.push({ name: prefix + file, gitDir: real(gitDir), files }, ...(await submodulesOf(files, limitMs, `${prefix}${file}/`)));
  }
  const kept = (dir: string, name: string) => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const at = path.join(dir, entry.name);
      if (!existsSync(path.join(at, 'HEAD'))) kept(at, `${name}${entry.name}/`); // a name may hold a slash
      else {
        if (!found.some((s) => s.gitDir === real(at))) found.push({ name: name + entry.name, gitDir: real(at), files: null });
        kept(path.join(at, 'modules'), `${name}${entry.name}/`);
      }
    }
  };
  if (!prefix) kept(path.join(ownGitDir(wt) ?? wt, 'modules'), '');
  return found;
}

// What removing the worktree would lose in its submodules, a line for each: files that are not committed, and commits that no
// remote has, also stashed ones and those that only a log names. A commit with a tag counts as known elsewhere: releases
// often are on no branch.
export async function submoduleWork(wt: string, limitMs: number): Promise<string[]> {
  const lines: string[] = [];
  let all: Submodule[];
  try {
    all = await submodulesOf(wt, limitMs);
  } catch (err) {
    return [`git could not list them (${err instanceof Error ? err.message : String(err)})`];
  }
  for (const { name, gitDir, files } of all) {
    try {
      if (files) {
        const unsaved = await unsavedFiles(files, [], {}, limitMs);
        if (typeof unsaved === 'string') throw new Error(unsaved);
        lines.push(...[...unsaved.changed, ...unsaved.hidden, ...unsaved.ignored].map((f) => `${name}/${f}`));
      }
      // Its folder of files may be gone, and git then does nothing with the git folder alone.
      const env = { GIT_DIR: gitDir, GIT_WORK_TREE: gitDir };
      const head = (await git(gitDir, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], { env })).out;
      const loose = head ? await looseCommits(gitDir, { path: gitDir, head }, limitMs, env) : [];
      const r = await git(gitDir, ['log', '--no-show-signature', `-n${SHOWN_COMMITS}`, '--format=%h %s', '--all', ...loose.slice(0, SHOWN_COMMITS), '--not', '--remotes', '--tags'], { limitMs, env });
      if (!r.ok) throw new Error(r.err);
      lines.push(...r.out.split('\n').filter(Boolean).map((c) => `${name}: ${c}`));
    } catch (err) {
      lines.push(`${name}: git could not read it (${err instanceof Error ? err.message : String(err)})`);
    }
  }
  return lines;
}

// The copy of a submodule, in one of these worktrees, that has this commit while no remote is known to have it. Null when a
// remote has it, or none of them does.
export async function onlyCopy(worktrees: string[], file: string, commit: string): Promise<string | null> {
  let only: string | null = null;
  for (const wt of worktrees) {
    const dir = path.join(wt, file);
    if (!(await hasSubmoduleCommit(wt, file, commit))) continue;
    if ((await git(dir, ['for-each-ref', '--count=1', '--contains', commit, 'refs/remotes', 'refs/tags'])).out) return null;
    only ??= dir;
  }
  return only;
}

export const hasSubmoduleCommit = async (wt: string, file: string, commit: string): Promise<boolean> => !!ownGitDir(path.join(wt, file)) && (await hasRef(path.join(wt, file), commit));
