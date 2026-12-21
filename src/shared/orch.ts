// What the `orch` command in a terminal and the engine say to each other: one JSON object per line, over a Unix socket
// that only the user can open. Far less than a window can do: one new chat per connection, and that chat's screen.
import os from 'node:os';
import path from 'node:path';

export const ORCH_VERSION = 2; // raise it with every change here: the app may still run an older build than the command
// Characters of one line. A start holds at most a first message of MESSAGE_MAX; keys at most a paste of PASTE_MAX, which
// JSON may make six times as long. What the engine keeps for each of its terminals stays small.
export const MESSAGE_MAX = 200_000;
export const PASTE_MAX = 250_000; // a longer paste goes in pieces
export const START_MAX = MESSAGE_MAX + 50_000;
export const LINE_MAX = PASTE_MAX * 6 + 1_000;
export const SCREEN_LINE_MAX = 16_000_000; // from the engine: a whole picture
export const IN_CHAT = 'ORCHESTRATOR_CHAT'; // set in the environment of everything the engine starts

export type OrchCli = 'claude' | 'agy';
interface Size {
  cols: number;
  rows: number;
}

export interface OrchStart extends Size {
  // 'could': would a start with this open a chat, as far as the app knows without a look at git or at who calls? The answer is
  // 'could' or an 'end' without a reason. It lets a plain `claude` start the CLI itself at once where nothing could open.
  type: 'start' | 'could';
  version: number;
  cli: OrchCli;
  cwd: string;
  configDir: string | null; // CLAUDE_CONFIG_DIR in that terminal; for agy its HOME, when that is not the user's own
  account: string | null;
  model: string | null;
  effort: string | null;
  message: string | null;
}

export type ToDoor =
  | OrchStart
  | { type: 'add_project' } // yes to 'ask_project'
  | { type: 'keys'; data: string }
  | ({ type: 'size' } & Size)
  | { type: 'focus' };

export type FromDoor =
  | { type: 'could' }
  | { type: 'ask_project'; folder: string }
  | { type: 'opened'; text: string }
  | { type: 'screen'; data: string; start?: Size; size?: Size } // as the window's 'screen' event
  | { type: 'end'; ok: boolean; text: string }; // the last one

export const dataDirOf = (env: NodeJS.ProcessEnv): string =>
  path.resolve(env.ORCHESTRATOR_DATA_DIR || path.join(os.homedir(), 'Library', 'Application Support', 'Orchestrator'));

export const doorDir = (dataDir: string): string => path.join(dataDir, 'orch');
export const doorPath = (dataDir: string): string => path.join(doorDir(dataDir), 'door');
// Beside the door while the app is open, one to a line: "folder <path>" for each project and task folder of the user's,
// "claude <path>" and "agy <path>" for each account (its config folder; for agy the HOME it runs with). By it the installed
// command decides in a few milliseconds, without the app, whether a plain `claude` or `agy` can open here.
export const placesPath = (dataDir: string): string => path.join(doorDir(dataDir), 'places');
export const pathFits = (socket: string): boolean => Buffer.byteLength(socket) < 104; // what macOS takes

// Cuts what arrives into lines. False: one is too long, and nothing more is read.
export function lineReader(onLine: (line: string) => void, max: () => number): (chunk: string) => boolean {
  let parts: string[] = [];
  let size = 0;
  return (chunk) => {
    const lines = chunk.split('\n');
    for (const [i, part] of lines.entries()) {
      size += part.length;
      if (size > max()) return false;
      parts.push(part);
      if (i === lines.length - 1) break;
      const line = parts.join('');
      parts = [];
      size = 0;
      onLine(line);
    }
    return true;
  };
}
