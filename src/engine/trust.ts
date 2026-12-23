// The user's trust in a project (trust_project): the CLIs of its chats ask for each new pair of account and folder, and the
// app then answers for him (adapters/start-screen.ts). It is for the project's folder and for the worktrees that the app
// makes of it, and for no other folder.

import path from 'node:path';
import type { Chat, Project, Task } from '../shared/protocol.js';
import type { FolderTrust } from './adapters/folder-question.js';
import { TRUST } from './adapters/cli-screen.js';
import type { AsksTrust, TrustLeft } from './adapters/start-screen.js';
import { isLinked } from './open-in.js';
import { GIT_FILE, readPlain } from './plain-file.js';
import { shown } from './request-facts.js';
import { inside, real } from './worktrees.js';

// Is this the home folder, or one that holds it? A trust in all of that would be one in everything.
export function tooWide(folder: string, home: string): boolean {
  const [at, own] = [real(folder), real(home)].map((p) => p.normalize('NFC').toLowerCase()) as [string, string]; // as the Mac compares them
  return at === path.dirname(at) || inside(own, at);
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
  return { repo: [repo, project.repoPath], cwd: [cwd, chat.cwd], given: !!project.trusted && project.trusted.folder === repo };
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
