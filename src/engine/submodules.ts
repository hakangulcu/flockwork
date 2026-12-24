// The submodules of a task's worktree. Each worktree has its own copy of them, with its own branches, stash and log, and the
// commit that the task's branch points at travels with no merge and no push: what only that copy holds goes with the worktree.

import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { git, hasRef, mayWork, ownGitDir, quietSsh, real, remoteOf, unsavedFiles } from './worktrees.js';

const SHOWN = 20; // files or commits, of each submodule
const ASK_MS = 5_000; // the remote of a submodule
const ASKED_MS = 10_000; // how long its answer counts: the panel looks often

// Each submodule by its name, with its git folder and, when it is checked out, its files. Also those in submodules, and those
// that a branch had which is not checked out now: git keeps them in the worktree's folder `modules`. Without a git folder it
// was never set up here, and git says nothing of the files in it.
interface Submodule {
  name: string;
  gitDir: string | null;
  files: string | null;
  other?: true; // a repository that the user's trust does not reach (trust.ts): git does not look in it
}

async function submodulesOf(wt: string, limitMs: number, prefix = ''): Promise<Submodule[]> {
  const index = await git(wt, ['ls-files', '-s', '-z'], { limitMs });
  if (!index.ok) throw new Error(index.err);
  const found: Submodule[] = [];
  for (const [, file] of index.raw.matchAll(/(?:^|\0)160000 [^\t]*\t([^\0]+)/g)) {
    const files = path.join(wt, file!);
    const gitDir = ownGitDir(files);
    if (gitDir && existsSync(gitDir) && !mayWork(files)) found.push({ name: prefix + file, gitDir: real(gitDir), files, other: true });
    else if (gitDir && existsSync(gitDir)) found.push({ name: prefix + file, gitDir: real(gitDir), files }, ...(await submodulesOf(files, limitMs, `${prefix}${file}/`)));
    else if (existsSync(files)) found.push({ name: prefix + file, gitDir: null, files });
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

// The first files in a folder, at any depth.
function filesIn(dir: string, found: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (found.length >= SHOWN) break;
    if (entry.isDirectory()) filesIn(path.join(dir, entry.name), found);
    else found.push(path.join(dir, entry.name));
  }
  return found;
}

// What only the submodules of a worktree may hold, a line for each: files that are not committed, and commits that are on no
// remote branch, also stashed ones and those that only a log names. For the user to look at, not a proof that there is no more.
export async function submoduleWork(wt: string, limitMs: number): Promise<string[]> {
  const lines: string[] = [];
  let all: Submodule[];
  try {
    all = await submodulesOf(wt, limitMs);
  } catch (err) {
    return [`git could not list them (${err instanceof Error ? err.message : String(err)})`];
  }
  for (const { name, gitDir, files, other } of all) {
    try {
      if (other) {
        lines.push(`${name}: another repository, which your trust in the project does not reach: the app did not look in it`);
        continue;
      }
      if (!gitDir) {
        lines.push(...filesIn(files!).map((f) => `${name}/${path.relative(files!, f)}`));
        continue;
      }
      if (files) {
        const unsaved = await unsavedFiles(files, [], {}, limitMs);
        if (typeof unsaved === 'string') throw new Error(unsaved);
        lines.push(...[...unsaved.changed, ...unsaved.hidden, ...unsaved.ignored].map((f) => `${name}/${f}`));
      }
      // Its folder of files may be gone, and git then does nothing with the git folder alone.
      const ask = async (args: string[], input?: string) => {
        const r = await git(gitDir, args, { limitMs, input, env: { GIT_DIR: gitDir, GIT_WORK_TREE: gitDir } });
        if (!r.ok) throw new Error(r.err);
        return r.out.split('\n').filter(Boolean);
      };
      // The logs of its branches go with it too, unlike those of the repository.
      const refs = ['HEAD', ...(await ask(['for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/stash']))];
      const been: string[] = [];
      for (const ref of refs) been.push(...(await ask(['rev-list', '-g', ref]).catch(() => [])), ...(await ask(['rev-parse', '--verify', '--quiet', ref]).catch(() => [])));
      if (!been.length) continue;
      const only = await ask(['rev-list', '--stdin', '--not', '--remotes'], `${[...new Set(been)].join('\n')}\n`);
      if (only.length) lines.push(...(await ask(['log', '--no-show-signature', '--no-walk=unsorted', '--format=%h %s', ...only.slice(0, SHOWN)])).map((c) => `${name}: ${c}`));
    } catch (err) {
      lines.push(`${name}: git could not read it (${err instanceof Error ? err.message : String(err)})`);
    }
  }
  return lines;
}

// The copy of a submodule, in one of these worktrees, that has this commit while no remote is known to have it. Null when a
// remote has it, or none of them does. `sure`: its remote answered, and nothing it has leads to the commit.
export async function onlyCopy(worktrees: string[], file: string, commit: string): Promise<{ dir: string; sure: boolean } | null> {
  let only: string | null = null;
  for (const wt of worktrees) {
    const dir = path.join(wt, file);
    if (!(await hasSubmoduleCommit(wt, file, commit))) continue;
    if ((await git(dir, ['for-each-ref', '--count=1', '--contains', commit, 'refs/remotes'])).out) return null;
    only ??= dir;
  }
  const answer = only && (await askRemote(only, commit));
  return only && answer !== 'there' ? { dir: only, sure: answer === 'not there' } : null;
}

// A clone of one branch, or a commit fetched by its id, has no ref that says where the commit is. Its remote is asked once;
// "not there" counts only when all of its branches and tags are known here, as one that is not may hold the commit.
type Answer = 'there' | 'not there' | 'unknown';
const asked = new Map<string, { at: number; answer: Promise<Answer> }>();
function askRemote(dir: string, commit: string): Promise<Answer> {
  const key = `${dir} ${commit}`;
  const before = asked.get(key);
  if (before && Date.now() - before.at < ASKED_MS) return before.answer;
  const answer = (async (): Promise<Answer> => {
    const remote = await remoteOf(dir);
    if (!remote) return 'unknown';
    const r = await git(dir, ['ls-remote', '--end-of-options', remote], { limitMs: ASK_MS, env: await quietSsh(dir) });
    if (!r.ok) return 'unknown';
    const refs = r.out.split('\n').map((l) => l.split('\t'));
    if (refs.some(([tip]) => tip === commit)) return 'there';
    const tips = [...new Set(refs.filter(([, ref]) => /^refs\/(heads|tags)\//.test(ref ?? '')).map(([tip]) => tip!))];
    const here = await git(dir, ['cat-file', '--batch-check'], { input: `${tips.join('\n')}\n` });
    if (!here.ok || / missing$/m.test(here.out)) return 'unknown';
    const beyond = await git(dir, ['rev-list', '-n1', '--stdin'], { input: `${[commit, ...tips.map((tip) => `^${tip}`)].join('\n')}\n` });
    return !beyond.ok ? 'unknown' : beyond.out ? 'not there' : 'there';
  })();
  asked.set(key, { at: Date.now(), answer });
  return answer;
}

export const hasSubmoduleCommit = async (wt: string, file: string, commit: string): Promise<boolean> => !!ownGitDir(path.join(wt, file)) && (await hasRef(path.join(wt, file), commit));
