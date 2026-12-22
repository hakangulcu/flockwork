// Which git the app runs. /usr/bin/git on macOS only stands in for the one of Apple's developer tools and looks for that at
// every call, which takes three times as long as the call. When it is the first one on the PATH, the app runs the real one
// itself. Its hooks get the same git and the same GIT_EXEC_PATH either way.
import { execFile } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import path from 'node:path';
import { findCli } from './adapters/common.js';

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

// Once, when the engine starts. Until it is known, and when it cannot be found, git is started by its name.
export async function findGit(pathEnv: string | undefined = process.env.PATH, tools = toolsFolder): Promise<void> {
  real = null;
  if (process.platform !== 'darwin' || findCli('git', undefined, pathEnv) !== STAND_IN) return;
  const folder = await tools();
  const file = folder && path.join(folder, 'usr/bin/git');
  if (file && runs(file)) real = file;
}

// The tools can be moved or taken away while the app runs.
export const gitCommand = (): string => (real && runs(real) ? real : 'git');
