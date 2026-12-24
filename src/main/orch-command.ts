// Puts the `flockwork` command into a folder of the user's that their shell looks in, and takes it away again: one small
// file, which starts the app's own Electron as Node. Never touches a `flockwork` that is not ours.
import { accessSync, constants, lstatSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { OrchCommand } from './bridge.js';

const NAME = 'flockwork';
const EARLIER = 'orch'; // the command's name before: one of ours goes when the user presses Install or Remove
const MARKS: Record<string, string> = { [NAME]: '# The flockwork command.', [EARLIER]: '# The orch command of Orchestrator.' }; // what makes the file ours
const READ_MAX = 10_000;

export interface OrchPlace {
  home: string;
  pathEnv: string;
  binary: string; // runs the command, as Node
  folder: string; // the checkout the app runs from
  dataDir: string;
}

// Variables that choose the account, the bill or the endpoint: a chat of the app would run on something else than they say.
const CHOICES = {
  claude: [
    ...['API_KEY', 'AUTH_TOKEN', 'BASE_URL', 'CUSTOM_HEADERS', 'IDENTITY_TOKEN', 'ORGANIZATION_ID', 'PROFILE', 'UNIX_SOCKET'].map((name) => `ANTHROPIC_${name}`),
    ...['USE_BEDROCK', 'USE_VERTEX', 'USE_FOUNDRY', 'USE_ANTHROPIC_AWS', 'USE_GATEWAY', 'OAUTH_TOKEN', 'OAUTH_REFRESH_TOKEN', 'CUSTOM_OAUTH_URL', 'OAUTH_TOKEN_FILE_DESCRIPTOR', 'API_KEY_FILE_DESCRIPTOR'].map((name) => `CLAUDE_CODE_${name}`),
  ],
  agy: ['AGY_ACCOUNT', 'AGY_ADC_AUTH', 'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_GEMINI_BASE_URL', 'GOOGLE_GENAI_USE_VERTEXAI', 'GOOGLE_GENAI_USE_ENTERPRISE', 'GOOGLE_APPLICATION_CREDENTIALS', 'GOOGLE_CLOUD_PROJECT'],
};

// `flockwork instead claude …` comes from the lines in the shell's own file (shell-lines.ts). What cannot open in the
// app ends here within a few milliseconds, and the shell starts the CLI itself. The app writes the list it reads (placesPath in orch.ts).
const INSTEAD = `if [ "$1" = instead ]; then
  shift
  case $1 in
    claude) account=\${CLAUDE_CONFIG_DIR:-$HOME/.claude}
      choices='${CHOICES.claude.join(' ')}' ;;
    agy) account=$HOME
      choices='${CHOICES.agy.join(' ')}' ;;
    *) exit 1 ;;
  esac
  for name in $choices; do eval "[ -z \\"\\\${$name+set}\\" ]" || exit 1; done # the app would not follow it
  value=yes # the next word belongs to the one before
  for word; do
    if [ "$value" ]; then value=; continue; fi
    case $word in
      --account|--model|--effort) value=yes ;;
      --account=*|--model=*|--effort=*) ;;
      -*) exit 1 ;;
      *[[:space:]]*) ;; # a first message
      *) exit 1 ;; # one word may be a command of the CLI
    esac
  done
  dir=$ORCHESTRATOR_DATA_DIR/orch
  [ -S "$dir/door" ] && [ -r "$dir/places" ] || exit 1
  here=$(/bin/pwd -P) && account=$(unset CDPATH; cd -- "$account" 2>/dev/null && /bin/pwd -P) || exit 1
  known= mine=
  while IFS= read -r line; do
    [ "$line" = "$1 $account" ] && known=yes
    folder=\${line#folder }
    [ "$folder" != "$line" ] || continue
    case $here/ in "$folder"/*) ;; *) continue ;; esac
    at=$here # a repository of its own inside the folder is not the project
    while [ "$at" != "$folder" ] && [ ! -e "$at/.git" ]; do at=\${at%/*}; done
    [ "$at" = "$folder" ] && mine=yes
  done < "$dir/places"
  [ "$known" ] && [ "$mine" ] || exit 1
  set -- checked "$@"
fi
`;

export const quoted = (s: string): string => `'${s.replaceAll("'", "'\\''")}'`;

const appLine = (binary: string): string => `app=${quoted(binary)}`;

function fileText({ binary, folder, dataDir }: OrchPlace): string {
  return `#!/bin/sh
${MARKS[NAME]} The Settings of the Flockwork app make this file and remove it.
${appLine(binary)}
folder=${quoted(folder)}
cli=$folder/dist/orch/main.js
if [ ! -f "$cli" ]; then
  echo "Flockwork is not where it was when you installed this command. Start the app from its new folder and press Install in its Settings again." >&2
  exit 1
elif [ ! -x "$app" ]; then
  printf 'Flockwork.app is not there. Run \`npm run open\` in %s to make it and open it.\\n' "$folder" >&2
  exit 1
fi
# Without words it opens the app that installed it, on that app's data, whatever this terminal has set for another one.
[ $# -gt 0 ] && [ -n "$ORCHESTRATOR_DATA_DIR" ] || ORCHESTRATOR_DATA_DIR=${quoted(dataDir)}
export ORCHESTRATOR_DATA_DIR
${INSTEAD}ELECTRON_RUN_AS_NODE=1 exec "$app" "$cli" "$@"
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
  return { ours: text.split('\n')[1]?.startsWith(MARKS[path.basename(file)]!) ? text : null };
}

const earlier = (place: OrchPlace): string[] => folders(place).map((dir) => path.join(dir, EARLIER)).filter((file) => found(file)?.ours);

// The flockwork a shell with this PATH runs.
function firstOnPath(pathEnv: string): string | null {
  for (const dir of pathEnv.split(path.delimiter).filter((d) => path.isAbsolute(d))) {
    const file = path.join(path.resolve(dir), NAME);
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
  const files = dirs.map((dir) => ({ file: path.join(dir, NAME), there: found(path.join(dir, NAME)) }));
  const ours = files.find((f) => f.there?.ours);
  if (ours) {
    const first = firstOnPath(place.pathEnv);
    const problem = first && first !== ours.file ? `Your shell runs ${first} first, not this one at ${ours.file}. Rename or remove the other one, or put ${path.dirname(ours.file)} earlier on your PATH.` : null;
    return { file: ours.file, state: ours.there!.ours === fileText(place) ? 'installed' : 'outdated', problem };
  }
  const taken = files.find((f) => f.there);
  if (taken) return { file: taken.file, state: 'none', problem: `Another ${NAME} is at ${taken.file}. The app leaves it alone: rename or remove it, then open Settings again.` };
  const [old] = earlier(place);
  if (old) return { file: old, state: 'outdated', problem: null };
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
  const { file: at, state, problem } = lookAtOrch(place);
  const file = at && path.join(path.dirname(at), NAME);
  if (!file || (state === 'none' && problem)) throw new Error(problem ?? 'There is no folder for it.');
  mkdirSync(path.dirname(file), { recursive: true });
  if (state === 'none' || file !== at) writeFileSync(file, fileText(place), { flag: 'wx', mode: 0o755 }); // wx: whatever came meanwhile stays
  else {
    const next = `${file}.${process.pid}`; // a command that starts now reads the old file or the new one, whole
    writeFileSync(next, fileText(place), { flag: 'wx', mode: 0o755 });
    renameSync(next, file);
  }
  for (const old of earlier(place)) unlinkSync(old);
  return lookAtOrch(place);
}

// Writes our file anew when only the place of the app differs in it. True: no file of ours needs the app at `old` any more.
// One under the earlier name stays as it is: a command that the user types does not vanish without a word.
export function followApp(place: OrchPlace, old: string): boolean {
  if (earlier(place).some((file) => found(file)?.ours?.includes(old))) return false;
  const { file, state } = lookAtOrch(place);
  const text = (file && state === 'outdated' && found(file)?.ours) || '';
  if (!text.includes(old)) return true;
  if (text.replace(/^app=.*$/m, () => appLine(place.binary)) !== fileText(place)) return false;
  installOrch(place);
  return true;
}

export function removeOrch(place: OrchPlace): OrchCommand {
  const { file, state } = lookAtOrch(place);
  if (file && state !== 'none') unlinkSync(file);
  for (const old of earlier(place)) unlinkSync(old);
  return lookAtOrch(place);
}
