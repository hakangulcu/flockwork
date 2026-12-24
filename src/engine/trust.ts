// The user's trust in a project (trust_project). Before it nothing of the repository runs: git only reads (worktrees.ts), and no
// CLI starts that would not ask him itself. After it the app also answers for him what the CLIs of its chats ask for each new
// pair of account and folder (adapters/start-screen.ts), in the project's folder and in the worktrees that the app makes of it.

import { lstatSync, statSync } from 'node:fs';
import path from 'node:path';
import type { Chat, Project, Provider, Task } from '../shared/protocol.js';
import type { FolderTrust } from './adapters/folder-question.js';
import { TRUST } from './adapters/cli-screen.js';
import type { AsksTrust, TrustLeft } from './adapters/start-screen.js';
import { commonOf, exact, gitFolderAt, worktreeOf } from './linked.js';
import { isLinked } from './open-in.js';
import { GIT_FILE, readPlain } from './plain-file.js';
import { shown } from './request-facts.js';
import { inside, real } from './worktrees.js';

// Is this the home folder, or one that holds it? A trust in all of that would be one in everything.
export function tooWide(folder: string, home: string): boolean {
  const [at, own] = [real(folder), real(home)].map((p) => p.normalize('NFC').toLowerCase()) as [string, string]; // as the Mac compares them
  return at === path.dirname(at) || inside(own, at);
}

// A project whose folder holds the home folder cannot be trusted as a whole. What git and the CLIs read in that folder itself is
// what the user has there for all of them, so it needs no trust. In a folder that is away for now nothing can run.
export const trusts = ({ found, tooWide: wide, trusted, repoPath }: Project): boolean => !found && (!!wide || (!!trusted && isStill(trusted, repoPath)));

// Which folder it is: its number on the disk, and when it was made. A clone or a copy from a backup in its place has another
// number. That of the disk says nothing: a Mac gives one that was away another each time. Null: it is not there.
function whichIs(folder: string): string | null {
  try {
    const { ino, birthtimeNs } = statSync(folder, { bigint: true });
    return `${ino} ${birthtimeNs}`;
  } catch {
    return null;
  }
}
function isStill(trusted: NonNullable<Project['trusted']>, repoPath: string): boolean {
  const is = whichIs(repoPath);
  return !is || (trusted.folder === real(repoPath) && (!trusted.is || trusted.is === is));
}

// His trust in the folder that stands there now.
export function trustNow(repoPath: string, at: string): NonNullable<Project['trusted']> {
  const is = whichIs(repoPath);
  return { at, folder: real(repoPath), ...(is ? { is } : {}) };
}

// A trust from before the app kept which folder it was, or in one that was away, takes the first one that it sees there. True:
// it did now.
export function sawFolder({ trusted, repoPath }: Project): boolean {
  if (!trusted || trusted.is) return false;
  const { folder, is } = trustNow(repoPath, trusted.at);
  if (!is || folder !== trusted.folder) return false;
  trusted.is = is;
  return true;
}

// Does the CLI of a chat on a screen ask by itself whether he trusts the project's folder? Seen on 24 December 2026, below a
// folder that the CLI knew: Claude Code 2.1.358 asks in a folder with a repository of its own, and in one without git it does
// not. agy 1.6.4 asks in both.
export const cliAsks = (provider: Provider, { repoPath }: Project): boolean => provider !== 'claude' || there(path.join(real(repoPath), '.git'));

// Where git stops on its way up from a folder, and which repository it then uses, is read here from its files. Git decides, so
// this reads them as git does (linked.ts), and where it cannot know what git would do, his trust does not reach.
const there = (p: string): boolean => !!lstatSync(p, { throwIfNoEntry: false }); // also a link that leads nowhere: git may go by its name

// May git take this for a git folder?
const maybeGit = (dir: string): boolean => {
  const head = lstatSync(`${dir}/HEAD`, { throwIfNoEntry: false });
  return !!head && !head.isDirectory() && ['objects', 'refs', 'commondir'].some((name) => there(`${dir}/${name}`));
};
// Does it surely? Where it does not, it goes on upwards.
const surelyGit = (dir: string): boolean => {
  try {
    return /^(?:ref:\s*refs\/|[0-9a-f]{40})/.test(readPlain(`${dir}/HEAD`, GIT_FILE)) && ['objects', 'refs'].every((name) => statSync(`${dir}/${name}`).isDirectory());
  } catch {
    return false;
  }
};
const stopsGit = (dir: string): boolean => there(`${dir}/.git`) || maybeGit(dir);

function* upFrom(folder: string): Generator<string> {
  for (let dir = folder; ; dir = path.dirname(dir)) {
    yield dir;
    if (dir === path.dirname(dir)) return;
  }
}

// The git folder of the project's own repository. Null: it is in none, or in one that does not know this worktree.
function gitOf(repo: string): string | null {
  const own = `${repo}/.git`;
  if (!there(own)) return null;
  if (statSync(own).isDirectory()) return exact(own);
  const apart = gitFolderAt(repo); // of a submodule, and of one that keeps it elsewhere
  return there(`${apart}/commondir`) ? worktreeOf(repo) : apart;
}

// In the project's folder git uses the repository of the project. When it has none there, git goes on upwards: his trust does not
// reach what lies there, but for a repository of his home folder, which is his own.
function endsAt(repo: string, home: string): boolean {
  const own = statSync(`${repo}/.git`, { throwIfNoEntry: false });
  if (own?.isFile() || (own && surelyGit(`${repo}/.git`))) return true;
  const above = [...upFrom(path.dirname(repo))].find(stopsGit);
  return !above || tooWide(above, home);
}

const MODULE = /^(?:worktrees\/[^/]+\/)?modules\/./; // of a submodule, in the project's git folder
const OF_WORKTREE = /^worktrees\/[^/]+$/;

// Does this folder in the project's git folder hold git's own data? Worktrees can lie there too, with all that is in them.
function isData(folder: string, git: string): boolean {
  if (!inside(folder, git) || !surelyGit(git)) return false;
  for (const dir of upFrom(folder)) {
    if (dir === git) return true;
    if (there(`${dir}/.git`)) return false;
    const place = path.relative(git, dir);
    if (there(`${dir}/commondir`) ? !OF_WORKTREE.test(place) || commonOf(dir) !== git : maybeGit(dir) && !MODULE.test(place)) return false;
  }
  return false;
}

// Does his trust in this project reach this folder? It does in the project's own and in all worktrees of its repository, wherever
// they are, with what lies in them. Not in another repository there: that is a project of its own, but for a submodule, whose git
// folder lies in that of the project.
export function reaches(project: Project, folder: string, home: string): boolean {
  if (!trusts(project)) return false;
  try {
    const [at, repo] = [exact(folder), exact(project.repoPath)];
    if (project.tooWide) return at === repo || (worktreeOf(at) ?? '') === gitOf(repo);
    if (at === repo) return endsAt(repo, home);
    const git = gitOf(repo);
    if (git && isData(at, git)) return true;
    for (const dir of upFrom(at)) {
      if (dir === repo) return endsAt(repo, home);
      if (!stopsGit(dir)) continue;
      // Both at once: which one counts depends on how git is asked (submodules.ts names the folder itself).
      if (!git || !there(`${dir}/.git`) || maybeGit(dir)) return false;
      if (lstatSync(`${dir}/.git`).isDirectory()) return exact(`${dir}/.git`) === git && surelyGit(git); // the main folder of a project that is a worktree
      if (worktreeOf(dir) === git) return true;
      const module = gitFolderAt(dir);
      if (!MODULE.test(path.relative(git, module)) || !isData(module, git)) return false;
      // What it lies in decides.
    }
    return false;
  } catch {
    return false; // one of them is gone, or cannot be read
  }
}

// Does the `.git` of this worktree name a folder in the repository's own .git/worktrees, and nothing more? The question draws the
// repository from it, and a path with a line break, or one that breaks at a space, can look like another there.
function isOf(worktree: string, repo: string): boolean {
  try {
    const at = /^gitdir: ((?:\.\.\/)*(?!\.\.)(?!.*\/\.\.\/)[^\r\n]+)\n?$/.exec(readPlain(path.join(worktree, '.git'), GIT_FILE))?.[1];
    return !!at && path.dirname(path.resolve(worktree, at)).normalize('NFC') === path.join(repo, '.git', 'worktrees').normalize('NFC');
  } catch {
    return false; // none there, or a folder
  }
}

// Null: the app does not answer for this chat, whatever the user says of the project.
export function folderTrust(chat: Chat, project: Project | undefined, tasks: Iterable<Task>, home: string, worktrees: string): FolderTrust | null {
  if (!project || project.found || tooWide(project.repoPath, home)) return null;
  const repo = real(project.repoPath);
  const cwd = real(chat.cwd);
  const isIts = (t: Task) => t.projectId === project.id && !!t.worktreePath && real(t.worktreePath) === cwd && !isLinked(t.worktreePath, worktrees);
  if (cwd !== repo && !([...tasks].some(isIts) && isOf(cwd, repo))) return null;
  return { repo: [repo, project.repoPath], cwd: [cwd, chat.cwd], given: trusts(project) };
}

export const leftLog = (why: TrustLeft): string =>
  `the app did not answer whether the folder of its trusted project is trusted: ${{ folder: 'it names another folder', words: 'its words are not known', typed: 'a key was pressed on its screen', stays: 'the question stayed after the answer' }[why]}.`;

const LEFT: Record<TrustLeft, (folder: string) => string> = {
  folder: (folder) => `It asks about another folder: ${folder}.`,
  words: () => 'It asks in words that the app does not know.',
  typed: () => 'You typed in its terminal, so the answer is yours.',
  stays: () => 'The app answered, but the question is still there.',
};

// A question about the folder that the user answers on the chat's screen.
export function trustText(asks: Exclude<AsksTrust, { of: 'project' }>, project: Project | undefined, home: string): string {
  if (asks.of === 'left') return `You trust this project, but the app did not answer here. ${LEFT[asks.why](shown(asks.folder ?? '', real(home)))}`;
  return project?.tooWide ? 'Asks whether you trust this folder. It holds your home folder, so the app does not answer for you.' : TRUST;
}
