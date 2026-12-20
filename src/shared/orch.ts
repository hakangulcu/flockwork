// What the `orch` command in a terminal and the engine say to each other: one JSON object per line, over a Unix socket
// that only the user can open. Far less than a window can do: one new chat per connection, and that chat's screen.
import os from 'node:os';
import path from 'node:path';

export const ORCH_VERSION = 1; // raise it with every change here: the app may still run an older build than the command
export const LINE_MAX = 4_000_000; // characters of one line
export const IN_CHAT = 'ORCHESTRATOR_CHAT'; // set in the environment of everything the engine starts

export type OrchCli = 'claude' | 'agy';
interface Size {
  cols: number;
  rows: number;
}

export interface OrchStart extends Size {
  type: 'start';
  version: number;
  cli: OrchCli;
  cwd: string;
  configDir: string | null; // CLAUDE_CONFIG_DIR in that terminal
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
  | { type: 'ask_project'; folder: string }
  | { type: 'opened'; text: string }
  | { type: 'screen'; data: string; start?: Size; size?: Size } // as the window's 'screen' event
  | { type: 'end'; ok: boolean; text: string }; // the last one

export const dataDirOf = (env: NodeJS.ProcessEnv): string =>
  path.resolve(env.ORCHESTRATOR_DATA_DIR || path.join(os.homedir(), 'Library', 'Application Support', 'Orchestrator'));

export const doorDir = (dataDir: string): string => path.join(dataDir, 'orch');
export const doorPath = (dataDir: string): string => path.join(doorDir(dataDir), 'door');
export const pathFits = (socket: string): boolean => Buffer.byteLength(socket) < 104; // what macOS takes

// Cuts what arrives into lines. False: one is too long, and nothing more is read.
export function lineReader(onLine: (line: string) => void, max = LINE_MAX): (chunk: string) => boolean {
  let parts: string[] = [];
  let size = 0;
  return (chunk) => {
    const lines = chunk.split('\n');
    for (const [i, part] of lines.entries()) {
      size += part.length;
      if (size > max) return false;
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
