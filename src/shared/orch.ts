// What the `flockwork` command in a terminal and the engine say to each other: one JSON object per line, over a Unix socket
// that only the user can open. Far less than a window can do: one new chat per connection, and that chat's screen. Beside it a chat may ask what
// the user was not told of its own branches, and gets a text.
import os from 'node:os';
import path from 'node:path';

export const ORCH_VERSION = 5; // raise it with every change here: the app may still run an older build than the command
// Characters of one line. A start holds at most a first message of MESSAGE_MAX; keys at most a paste of PASTE_MAX, which
// JSON may make six times as long. What the engine keeps for each of its terminals stays small.
export const MESSAGE_MAX = 200_000;
export const PASTE_MAX = 250_000; // a longer paste goes in pieces
export const START_MAX = MESSAGE_MAX + 50_000;
export const LINE_MAX = PASTE_MAX * 6 + 1_000;
export const SCREEN_LINE_MAX = 16_000_000; // from the engine: a whole picture
export const IN_CHAT = 'ORCHESTRATOR_CHAT'; // set in the environment of everything the engine starts

export type OrchCli = 'claude' | 'agy';
export interface Size {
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
  configDir: string | null; // the folder the CLI itself would use in that terminal; for agy its HOME
  account: string | null;
  model: string | null;
  effort: string | null;
  message: string | null;
}

// From the shell of a chat that led work: what did the user not hear of its pushed branches? Which chat that is it does not say: the app finds out
// itself, or answers nothing.
export interface OrchUnheard {
  type: 'unheard';
  version: number;
  branches: string[]; // none: all of its last work
  all: boolean; // also what the model thought less worth a stop, which is only counted else
}
export const BRANCHES_MAX = 50;
export const BRANCH_MAX = 300; // letters
// What an app says that is older than the question.
export const NOT_UNDERSTOOD = 'The app did not understand the flockwork command.';
export const OTHER_VERSION = "The app and the flockwork command are not of the same version. Press Restart in the app's window, or quit the app and start it again.";

export type ToDoor =
  | OrchStart
  | OrchUnheard
  | { type: 'add_project' } // yes to 'ask_project'
  | { type: 'keys'; data: string }
  | ({ type: 'size' } & Size)
  | { type: 'focus' };

export type FromDoor =
  | { type: 'could' }
  | { type: 'ask_project'; folder: string }
  | { type: 'opened'; text: string }
  | { type: 'screen'; data: string; start?: Size; size?: Size } // as the window's 'screen' event
  | { type: 'unheard'; text: string } // the answer, in lines; the last one too
  | { type: 'end'; ok: boolean; text: string }; // the last one

// The other visit: the companion of a chat that the user started in his own terminal (companion.cts) shows the app that terminal. Companions
// live for days and meet newer apps, and older ones after a step back: what stands here never changes. `form` is 2 for another
// kind. What one side does not know the other leaves out, and an app that wants none of it ends the visit: the companion then asks again later.
export type FromCompanion =
  | { type: 'shows'; form: 1; pid: number } // the first line. pid: the process that holds the CLI in the terminal shown
  // After the answer below: first all that was drawn so far, then what is drawn, in its order.
  | ({ type: 'size' } & Size) // what follows is drawn at this size
  | { type: 'data'; data: string } // base64: a piece may end in the middle of a sign
  | ({ type: 'gap' } & Size) // what stood here is not kept any more
  | { type: 'suspended'; on: boolean }; // Ctrl+Z, and fg
export const WATCHING = { type: 'watching' } as const; // the only thing the app says to it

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
