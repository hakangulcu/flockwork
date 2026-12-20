// Puts the `orch` command into a folder of the user's that their shell looks in, and takes it away again: one small file,
// which starts the app's own Electron as Node. Never edits a shell's files, never touches an `orch` that is not ours.
import { accessSync, constants, lstatSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { OrchCommand } from './bridge.js';

const MARK = '# The orch command of Orchestrator.'; // what makes the file ours
const READ_MAX = 10_000;

export interface OrchPlace {
  home: string;
  pathEnv: string;
  binary: string; // runs the command, as Node
  folder: string; // the checkout the app runs from
  dataDir: string;
}

const quoted = (s: string): string => `'${s.replaceAll("'", "'\\''")}'`;

function fileText({ binary, folder, dataDir }: OrchPlace): string {
  return `#!/bin/sh
${MARK} Its Setup makes this file and removes it.
app=${quoted(binary)}
cli=${quoted(path.join(folder, 'dist', 'orch', 'main.js'))}
if [ ! -x "$app" ] || [ ! -f "$cli" ]; then
  echo "Orchestrator is not where it was when you installed orch. Start the app from its new folder and press Install in its Setup again." >&2
  exit 1
fi
[ -n "$ORCHESTRATOR_DATA_DIR" ] || ORCHESTRATOR_DATA_DIR=${quoted(dataDir)}
export ORCHESTRATOR_DATA_DIR
ELECTRON_RUN_AS_NODE=1 exec "$app" "$cli" "$@"
`;
}

const isWritableDir = (dir: string): boolean => {
  try {
    accessSync(dir, constants.W_OK | constants.X_OK);
    return statSync(dir).isDirectory();
  } catch {
    return false;
  }
};

// Where the user keeps commands of their own: on their PATH, in their home folder, and not a tool's private place.
function folders({ home, pathEnv }: OrchPlace): string[] {
  const usual = [path.join(home, '.local', 'bin'), path.join(home, 'bin')];
  const onPath = pathEnv.split(path.delimiter).filter((d) => path.isAbsolute(d)).map((d) => path.resolve(d));
  const others = onPath.filter((d) => {
    const parts = path.relative(home, d).split(path.sep);
    return parts[0] !== '' && !parts.some((p) => p.startsWith('.') || p === 'node_modules');
  });
  return [...new Set([...usual.filter((d) => onPath.includes(d)), ...others])].filter((d) => d === usual[0] || isWritableDir(d));
}

// What is at this path: nothing, our file (its text), or something else.
function found(file: string): { ours: string | null } | null {
  let stat;
  try {
    stat = lstatSync(file);
  } catch {
    return null;
  }
  if (!stat.isFile() || stat.size > READ_MAX) return { ours: null };
  const text = readFileSync(file, 'utf8');
  return { ours: text.split('\n')[1]?.startsWith(MARK) ? text : null };
}

// The orch a shell with this PATH runs.
function firstOnPath(pathEnv: string): string | null {
  for (const dir of pathEnv.split(path.delimiter).filter((d) => path.isAbsolute(d))) {
    const file = path.join(path.resolve(dir), 'orch');
    try {
      accessSync(file, constants.X_OK);
      if (statSync(file).isFile()) return file;
    } catch {
      // not here
    }
  }
  return null;
}

export function lookAtOrch(place: OrchPlace): OrchCommand {
  const dirs = folders(place);
  const files = dirs.map((dir) => ({ file: path.join(dir, 'orch'), there: found(path.join(dir, 'orch')) }));
  const ours = files.find((f) => f.there?.ours);
  if (ours) {
    const first = firstOnPath(place.pathEnv);
    const problem = first && first !== ours.file ? `Your shell runs ${first} first, not this one at ${ours.file}. Rename or remove the other one, or put ${path.dirname(ours.file)} earlier on your PATH.` : null;
    return { file: ours.file, state: ours.there!.ours === fileText(place) ? 'installed' : 'outdated', problem };
  }
  const taken = files.find((f) => f.there);
  if (taken) return { file: taken.file, state: 'none', problem: `Another orch is at ${taken.file}. The app leaves it alone: rename or remove it, then open Setup again.` };
  if (!files.length) {
    return {
      file: null,
      state: 'none',
      problem: 'The PATH the app was started with has no folder of your own to put it in. Start the app from a terminal window. If this stays, add this line to your shell\'s settings (~/.zshrc for zsh) and start the app from a new terminal window: export PATH="$HOME/.local/bin:$PATH"',
    };
  }
  return { file: files[0]!.file, state: 'none', problem: null };
}

export function installOrch(place: OrchPlace): OrchCommand {
  const { file, state, problem } = lookAtOrch(place);
  if (!file || (state === 'none' && problem)) throw new Error(problem ?? 'There is no folder for it.');
  mkdirSync(path.dirname(file), { recursive: true });
  if (state === 'none') writeFileSync(file, fileText(place), { flag: 'wx', mode: 0o755 }); // wx: whatever came meanwhile stays
  else {
    const next = `${file}.${process.pid}`; // a command that starts now reads the old file or the new one, whole
    writeFileSync(next, fileText(place), { flag: 'wx', mode: 0o755 });
    renameSync(next, file);
  }
  return lookAtOrch(place);
}

export function removeOrch(place: OrchPlace): OrchCommand {
  const { file, state } = lookAtOrch(place);
  if (file && state !== 'none') unlinkSync(file);
  return lookAtOrch(place);
}
