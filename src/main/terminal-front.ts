// The folder that stands first on the user's PATH when he wants to see his own terminals in the app: a small `claude` and `agy` that start
// the CLI of that name as he typed it, inside the companion (src/orch/companion.cts). It is in the app's data folder with all that it needs,
// so it works on while `dist` is being built. In doubt the CLI starts by itself, as if this were not there.
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { doorPath } from '../shared/orch.js';
import { quoted } from './orch-command.js';

export const FRONT_NAMES = ['claude', 'agy'];
const MARK = '.flockwork'; // in this folder: no CLI is looked for here

// What opens no chat in this terminal. A new command of a CLI that is not here yet runs inside the companion, which changes nothing for it.
const COMMANDS: Record<string, string> = {
  claude:
    'agents attach auth auto-mode daemon doctor gateway help import install kill logs mcp plugin plugins project purge rc remote-control respawn rm self-hosted-agent-proxy self-hosted-runner setup-token stop ultrareview update upgrade',
  agy: 'acp agent agents agentview changelog conversations help hub install login logout mcp mic-serve models plugin plugins remote-control server update usage',
};
const FLAGS = '-p|--print|--print=*|--prompt|--prompt=*|--output-format|--output-format=*|--version|--help|--bg|--background|--cloud|--cloud=*|--remote|--remote=*|--exec|--exec=*|--init-only|--tmux|--tmux=*|--desktop|--hub|--hub=*|--server|--remote-agent|--remote-agent=*';

export interface FrontPlace {
  binary: string; // runs the companion, as Node
  dataDir: string;
}

// A PATH on which the CLIs themselves are found.
export const withoutFront = (pathEnv: string): string => pathEnv.split(path.delimiter).filter((dir) => !existsSync(path.join(dir, MARK))).join(path.delimiter);

export const frontDir = (dataDir: string): string => path.join(dataDir, 'terminal', 'bin');

// Ends a CLI's marks on the terminal: focus, paste, mouse, the second screen, the newer key codes, colours, the cursor.
const MARKS_OFF = '\\033\\\\\\033[?2026l\\033[?1004l\\033[?2004l\\033[?2031l\\033[?1000l\\033[?1002l\\033[?1003l\\033[?1006l\\033[<9u\\033[=0u\\033[>4m\\033[?1047l\\033[<9u\\033[=0u\\033[>4m\\033(B\\033[0m\\033[?7h\\033[?25h\\r\\n';

function frontText(name: string, companion: string, { binary, dataDir }: FrontPlace): string {
  return `#!/bin/sh
# Shows this terminal in the Flockwork app too. The app's Settings make this file and remove it. In doubt it starts the CLI alone.
set +eumvx # a bash of the user's may hand its own on
app=${quoted(binary)}
companion=${quoted(companion)}
door=${quoted(doorPath(dataDir))}

# The CLI itself: the first one on the PATH that is not in a folder like this one. A script there may look for the CLI on the PATH too, and find
# this file again: then the next one after it is meant, or, where that script took its folder out of the PATH, the first. A chat that runs in
# between has set what is in front of the name.
name=${name} ran= real= first=
in="\${CLAUDECODE-}|\${ANTIGRAVITY_CONVERSATION_ID-}|"
case \${FLOCKWORK_RAN-} in "$in"*"/$name") ran=\${FLOCKWORK_RAN#"$in"} ;; esac
unset FLOCKWORK_RAN
after=$ran
set -f
IFS=:
for dir in $PATH; do
  dir=\${dir:-.}
  [ ! -e "$dir/${MARK}" ] && [ -f "$dir/$name" ] && [ -x "$dir/$name" ] || continue
  first=\${first:-$dir/$name}
  if [ -z "$after" ]; then
    real=$dir/$name
    break
  fi
  [ "$dir/$name" != "$after" ] || after=
done
unset IFS
set +f
[ "$after" ] || first=$ran
real=\${real:-$first}
if [ -z "$real" ]; then
  echo "$name: command not found" >&2
  exit 127
fi
IFS= read -r line 2>/dev/null <"$real"
case $line in
  '#!'*node* | '#!'*bun*) ;; # a CLI
  '#!'*) export FLOCKWORK_RAN="$in$real" ;;
esac

[ -t 0 ] && [ -t 1 ] && [ -t 2 ] && [ -n "$TERM" ] && [ -x "$app" ] && [ -r "$companion" ] && [ -x /bin/dash ] || exec "$real" "$@"
# In a chat of the app or of a CLI, or where another program has set what would change ours.
[ -z "$ran\${ORCHESTRATOR_CHAT-}\${CLAUDECODE-}\${ANTIGRAVITY_CONVERSATION_ID-}\${ELECTRON_RUN_AS_NODE-}" ] || exec "$real" "$@"
for word; do
  case $word in
    --) break ;;
    ${FLAGS}) exec "$real" "$@" ;;
    --*) ;;
    -*[hpv]*) exec "$real" "$@" ;;
  esac
  case ' ${COMMANDS[name]} ' in *" $word "*) exec "$real" "$@" ;; esac
done

settings=$(/bin/stty -g)
exec 3>&2 2>/dev/null # nothing that this shell or the companion has to say is for the user
up= back= told= code=
trap 'up=yes' USR1
trap 'back=yes' USR2
(
  trap - USR1 USR2
  [ -z "\${NODE_OPTIONS+set}" ] || export FLOCKWORK_NODE_OPTIONS="$NODE_OPTIONS"
  unset NODE_OPTIONS
  ELECTRON_RUN_AS_NODE=1 exec "$app" "$companion" "$door" "$settings" "$real" "$@" 3>&-
) <&0 &
child=$!
for signal in HUP INT QUIT TERM; do trap "told=yes; kill -$signal $child" $signal; done
while
  wait $child
  code=$?
  kill -0 $child
do :; done

if [ -z "$up$told" ]; then # it never came to start the CLI
  trap - HUP INT QUIT TERM USR1 USR2
  exec "$real" "$@" 2>&3 3>&-
fi
if [ "$back" ] && [ "$code" -le 128 ]; then exit "$code"; fi
# Something ended by force. The terminal is mended, unless it is the shell's again: a job was ended that stood in the background.
case $(/bin/ps -o stat= -p $$) in *+*)
  /bin/stty "$settings"
  printf '${MARKS_OFF}' ;;
esac
exit "$code"
`;
}

// Makes the folder, or brings it up to date. A chat that is open goes on: its companion has loaded all it needs.
export function writeFront(place: FrontPlace, from = path.resolve(import.meta.dirname, '..')): string {
  const root = path.join(place.dataDir, 'terminal');
  const bin = frontDir(place.dataDir);
  const pty = path.dirname(createRequire(import.meta.url).resolve('node-pty/package.json'));
  const files = ['package.json', 'lib', `prebuilds/${process.platform}-${process.arch}`];
  const code = readFileSync(path.join(from, 'orch', 'companion.cjs'));
  const sum = createHash('sha256').update(code).update(readFileSync(path.join(pty, 'package.json'))).update(process.arch).digest('hex').slice(0, 12);
  const ours = path.join(root, `companion-${sum}`);
  mkdirSync(bin, { recursive: true, mode: 0o700 });
  if (!existsSync(ours)) {
    const next = `${ours}.${process.pid}`; // whole, or not there
    rmSync(next, { recursive: true, force: true });
    for (const file of files) cpSync(path.join(pty, file), path.join(next, 'node_modules', 'node-pty', file), { recursive: true, filter: (f) => !/\\.(?:map|test\\.js)$/.test(f) });
    chmodSync(path.join(next, 'node_modules', 'node-pty', files[2]!, 'spawn-helper'), 0o755);
    writeFileSync(path.join(next, 'companion.cjs'), code);
    renameSync(next, ours);
  }
  writeFileSync(path.join(bin, MARK), '');
  for (const name of FRONT_NAMES) {
    const file = path.join(bin, name);
    const text = frontText(name, path.join(ours, 'companion.cjs'), place);
    if (existsSync(file) && readFileSync(file, 'utf8') === text) continue;
    writeFileSync(`${file}.next`, text, { mode: 0o755 });
    renameSync(`${file}.next`, file); // a shell that reads the old one reads it to its end
  }
  for (const old of readdirSync(root)) if (old.startsWith('companion-') && path.join(root, old) !== ours) rmSync(path.join(root, old), { recursive: true, force: true });
  return bin;
}

// The small files stay and start the CLI alone from now on: a bash that is open still goes to where it found them once.
export function restFront(dataDir: string): void {
  const root = path.join(dataDir, 'terminal');
  if (existsSync(root)) for (const old of readdirSync(root)) if (old.startsWith('companion-')) rmSync(path.join(root, old), { recursive: true, force: true });
}

// At a start of the app: what it made is of this version, and knows where the app is now.
export function followFront(place: FrontPlace): void {
  const root = path.join(place.dataDir, 'terminal');
  if (existsSync(root) && readdirSync(root).some((f) => f.startsWith('companion-'))) writeFront(place);
}
