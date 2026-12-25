// Which git the app runs. /usr/bin/git on macOS only stands in for the one of Apple's developer tools and looks for that at
// every call, which takes three times as long as the call. When it is the first one on the PATH, the app runs the real one
// itself. Its hooks get the same git and the same GIT_EXEC_PATH either way.
import { execFile } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import path from 'node:path';
import { findCli } from './adapters/common.js';
import { USER_SAYS, type ChatsGit } from './git-config.js';

const STAND_IN = '/usr/bin/git';
let real: string | null = null;

const runs = (file: string): boolean => {
  try {
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

// The folder of the developer tools in use. Not from xcrun: without tools that opens a window which offers to install them.
const toolsFolder = (): Promise<string | null> =>
  new Promise((resolve) => execFile('/usr/bin/xcode-select', ['-p'], { timeout: 5_000 }, (err, stdout) => resolve(err ? null : stdout.trim() || null)));

// Asked outside of every repository: what is set for all of them. Null: git did not say, or there is nothing.
const says = (git: string, args: string[], PATH: string | undefined): Promise<string | null> =>
  new Promise((resolve) => execFile(git, args, { cwd: '/', env: { ...process.env, PATH }, timeout: 5_000 }, (err, stdout) => resolve(err ? null : stdout)));
const chatsGit = async (git: string, pathEnv: string | undefined): Promise<ChatsGit> => {
  const [version, set] = await Promise.all([says(git, ['--version'], pathEnv), says(git, ['config', '--get-regexp', USER_SAYS], pathEnv)]);
  return { version: /^git version (\S+)/.exec(version ?? '')?.[1] ?? null, userSays: !!set };
};

// Once, when the engine starts. Until it is known, and when it cannot be found, git is started by its name.
// Returns what the git on this PATH says of itself. The stand-in without tools is not asked: it would offer to install them.
export async function findGit(pathEnv: string | undefined = process.env.PATH, tools = toolsFolder): Promise<ChatsGit> {
  real = null;
  if (process.platform !== 'darwin' || findCli('git', undefined, pathEnv) !== STAND_IN) return chatsGit('git', pathEnv);
  const folder = await tools();
  const file = folder && path.join(folder, 'usr/bin/git');
  if (!file || !runs(file)) return { version: null, userSays: false };
  real = file;
  return chatsGit(file, pathEnv);
}

// The tools can be moved or taken away while the app runs.
export const gitCommand = (): string => (real && runs(real) ? real : 'git');
