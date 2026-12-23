// The app was called Orchestrator before it was called Flockwork, and so was the Mac app in out/. After the update the old
// one may still run, and Restart starts it again: such a start opens the new one, which then takes the old one away.
import { execFileSync } from 'node:child_process';
import { existsSync, realpathSync, rmSync } from 'node:fs';
import path from 'node:path';

const APP = 'Flockwork.app'; // made by scripts/mac-app.mjs, like the file beside it that is there while the app is whole
const OLD = 'Orchestrator.app';
const LSREGISTER = '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';

type Run = (command: string, args: string[]) => void;
const runs: Run = (command, args) => void execFileSync(command, args, { stdio: 'ignore', timeout: 10_000 });

const bundleOf = (binary: string): string => path.resolve(binary, '../../..');
const real = (file: string): string => {
  try {
    return realpathSync(file);
  } catch {
    return file;
  }
};

// Null: the stock Electron, whose notifications macOS refuses.
export function appOf(binary: string): 'new' | 'old' | null {
  const name = path.basename(bundleOf(binary));
  return name === APP ? 'new' : name === OLD ? 'old' : null;
}
export const oldApp = (folder: string): string => path.join(folder, 'out', OLD);

// True: this is the old app and the new one is opening, so this one ends. -n: macOS takes both for the same app, and the old
// one still runs.
export function passOn({ binary, folder, args, run = runs }: { binary: string; folder: string; args: string[]; run?: Run }): boolean {
  const app = path.join(folder, 'out', APP);
  if (real(bundleOf(binary)) !== real(oldApp(folder)) || !existsSync(`${app}.from`)) return false;
  try {
    run('/usr/bin/open', ['-n', app, ...(args.length ? ['--args', ...args] : [])]);
    return true;
  } catch {
    return false; // then the old one goes on, on the same data
  }
}

// False: something still runs from it, an app or a `flockwork` in a terminal.
export function removeOldApp(folder: string, run: Run = runs): boolean {
  const old = oldApp(folder);
  if (!existsSync(old)) return true;
  const running = execFileSync('/bin/ps', ['-Aww', '-o', 'comm='], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }).split('\n');
  // One that was started by a relative path may be of this folder.
  if (running.some((file) => [old, real(old)].some((app) => file.startsWith(`${app}/`)) || (!file.startsWith('/') && file.includes(`${OLD}/`)))) return false;
  run(LSREGISTER, ['-u', old]); // while it is there: macOS keeps the user's permissions by an id that both have
  const { noAsar } = process;
  process.noAsar = true; // Electron takes the .asar files in it for folders
  try {
    rmSync(old, { recursive: true, force: true });
    rmSync(`${old}.from`, { force: true });
  } finally {
    process.noAsar = noAsar;
  }
  return true;
}
