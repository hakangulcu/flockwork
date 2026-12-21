// The lines that make a plain `claude` or `agy` open in the app too: two functions between two marker lines in the file
// the user's shell reads. Written only on the user's click below a preview, and only if the file is still the one shown.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { accessSync, appendFileSync, chmodSync, constants, existsSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { ShellLines } from './bridge.js';
import { quoted } from './orch-command.js';

const START = '# >>> Orchestrator: claude and agy open in the app too >>>';
const END = '# <<< Orchestrator <<<';
const NAMES = ['claude', 'agy'];
const ASK_MS = 5_000;

export interface ShellPlace {
  home: string;
  shell: string; // the login shell
  env: NodeJS.ProcessEnv;
  orch: string; // the installed command
}

// Self-contained, one for each name: Claude Code gives its own shell tool the user's functions, but none whose name starts
// with "_", so a shared helper could be missing there. fd 3 tells that the chat is open: whatever ends orch before that,
// the CLI itself starts. 130 is Ctrl+C.
const functionFor = (name: string, orch: string): string => `function ${name} {
  local orch_opened orch_code
  if [ -t 0 ] && [ -t 1 ] && [ -t 2 ] && [ -z "\${ORCHESTRATOR_CHAT-}\${CLAUDECODE-}\${ANTIGRAVITY_CONVERSATION_ID-}" ] && [ -x ${orch} ]; then
    { orch_opened=$(${orch} instead ${name} "$@" 3>&1 >&4 2>/dev/null); } 4>&1
    orch_code=$?
    if [ -n "$orch_opened" ] || [ "$orch_code" = 130 ]; then return "$orch_code"; fi
  fi
  command ${name} "$@"
}`;

export const linesFor = (orch: string): string =>
  [
    START,
    '# Setup in the app made these lines and takes them out again. Where no chat can open in the app, the CLI itself starts.',
    '# To get the CLI itself at any time: command claude, command agy',
    ...NAMES.map((name) => functionFor(name, quoted(orch))),
    END,
    '',
  ].join('\n');

// Runs the user's shell away from any terminal. Null: it did not end in time, or not well.
function ask(shell: string, args: string[], env: NodeJS.ProcessEnv): Promise<string | null> {
  return new Promise((resolve) => {
    const child = spawn(shell, args, { env, stdio: ['ignore', 'pipe', 'ignore'], detached: true });
    let out = '';
    const done = (answer: string | null): void => {
      clearTimeout(timer);
      child.stdout.destroy();
      resolve(answer);
    };
    const timer = setTimeout(() => {
      try {
        process.kill(-child.pid!, 'SIGKILL');
      } catch {
        // it has just ended
      }
      done(null);
    }, ASK_MS);
    child.stdout.setEncoding('utf8').on('data', (text: string) => (out += text));
    child.on('error', () => done(null));
    child.on('close', (code) => done(code === 0 ? out : null));
    child.on('exit', (code) => setTimeout(() => done(code === 0 ? out : null), 300)); // what its files left running can keep it from closing
  });
}

const kindOf = (shell: string): 'zsh' | 'bash' | null => (['zsh', 'bash'] as const).find((k) => k === path.basename(shell)) ?? null;

// The file a new terminal window's shell reads. macOS terminals start login shells, for which bash takes the first of three.
async function fileOf({ home, shell, env }: ShellPlace): Promise<string | null> {
  const kind = kindOf(shell);
  if (kind === 'bash') {
    const all = ['.bash_profile', '.bash_login', '.profile'].map((name) => path.join(home, name));
    return all.find((file) => existsSync(file)) ?? all[0]!;
  }
  if (kind !== 'zsh') return null;
  const dir = (await ask(shell, ['-c', 'print -r -- "$ZDOTDIR"'], env))?.trim(); // its .zshenv may set it
  return path.join(dir && path.isAbsolute(dir) ? dir : home, '.zshrc');
}

interface Content {
  bytes: Buffer | null; // null: there is no file
  block: { from: number; to: number } | null;
  problem: string | null;
}

const count = (bytes: Buffer, text: string): number => bytes.toString('latin1').split(text).length - 1;

function read(file: string): Content {
  let bytes: Buffer;
  try {
    bytes = readFileSync(file);
    accessSync(file, constants.W_OK);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { bytes: null, block: null, problem: null };
    return { bytes: null, block: null, problem: 'The app cannot change this file.' };
  }
  const [starts, ends] = [count(bytes, START), count(bytes, END)];
  if (!starts && !ends) return { bytes, block: null, problem: null };
  const from = bytes.indexOf(START);
  const to = bytes.indexOf(END) + END.length;
  if (starts !== 1 || ends !== 1 || from > to) return { bytes, block: null, problem: `Its lines of the app are not as the app wrote them. Take them out by hand: they are between "${START}" and "${END}".` };
  return { bytes, block: { from, to: bytes[to] === 10 ? to + 1 : to }, problem: null };
}

// Which names the user's shell gives another meaning already, in this file or in one it reads.
const ASK = `for name in ${NAMES.join(' ')}; do
  if alias "$name" >/dev/null 2>&1; then echo "TAKEN alias $name"
  else case $(typeset -f "$name" 2>/dev/null) in ''|*orch_opened*) ;; *) echo "TAKEN function $name" ;; esac; fi
done; echo ASKED`;

async function taken({ shell, env }: ShellPlace, bytes: Buffer | null): Promise<string[]> {
  const said = await ask(shell, ['-l', '-i', '-c', ASK], env);
  if (said?.includes('ASKED')) return [...said.matchAll(/^TAKEN (\w+ \w+)$/gm)].map((m) => m[1]!);
  const text = bytes?.toString('utf8') ?? '';
  return NAMES.flatMap((name) => {
    if (new RegExp(`^\\s*alias\\s(?:.*\\s)?${name}=`, 'm').test(text)) return [`alias ${name}`];
    return new RegExp(`^\\s*(?:function\\s+${name}\\b|${name}\\s*\\(\\))`, 'm').test(text) && !text.includes(START) ? [`function ${name}`] : [];
  });
}

const stampOf = (file: string, bytes: Buffer | null, lines: string): string => createHash('sha256').update(JSON.stringify([file, bytes?.toString('base64') ?? null, lines])).digest('hex');

// preview: also asks the shell, which runs its files as a new terminal window does.
export async function lookAtLines(place: ShellPlace, preview = false): Promise<ShellLines> {
  const lines = linesFor(place.orch);
  const file = await fileOf(place);
  if (!file) return { file, state: 'none', lines, after: 0, problem: `Your login shell is ${path.basename(place.shell) || 'not known'}. These lines are for zsh and bash: copy them if you use one of those.`, stamp: '' };
  const { bytes, block, problem } = read(file);
  const there = block && bytes!.subarray(block.from, block.to).toString('utf8').trimEnd();
  const above = bytes?.subarray(0, block?.from).toString('latin1').replace(/\n$/, '');
  const names = preview && !problem ? await taken(place, bytes) : [];
  return {
    file,
    state: !block ? 'none' : there === lines.trimEnd() ? 'added' : 'outdated',
    lines,
    after: above ? above.split('\n').length : 0,
    problem: problem ?? (names.length ? `Your shell has its own ${names.join(' and ')} already, so the app adds nothing. If you want these lines in its place, take yours out and copy them.` : null),
    stamp: stampOf(file, bytes, lines),
  };
}

// The whole new file in one step, under the name the old one had. A link stays a link.
function replace(file: string, bytes: Buffer): void {
  const real = realpathSync(file);
  const next = `${real}.orchestrator-${process.pid}`;
  const mode = statSync(real).mode & 0o7777;
  writeFileSync(next, bytes, { flag: 'wx', mode });
  chmodSync(next, mode); // the user's umask cut it
  renameSync(next, real);
}

// Writes what the preview with this stamp showed. If that is not what it would write now, the new preview comes back instead.
export async function addLines(place: ShellPlace, stamp: string): Promise<ShellLines> {
  const now = await lookAtLines(place, true);
  if (now.stamp !== stamp) return { ...now, changed: true };
  if (!now.file || now.problem) return now;
  const { bytes, block } = read(now.file);
  if (stampOf(now.file, bytes, now.lines) !== stamp) return { ...(await lookAtLines(place, true)), changed: true }; // while the shell was asked
  if (block) replace(now.file, Buffer.concat([bytes!.subarray(0, block.from), Buffer.from(now.lines), bytes!.subarray(block.to)]));
  else appendFileSync(now.file, `${bytes?.length ? '\n' : ''}${now.lines}`, { mode: 0o644 }); // whatever came meanwhile stays
  return lookAtLines(place);
}

export async function removeLines(place: ShellPlace): Promise<ShellLines> {
  const file = await fileOf(place);
  const { bytes, block } = file ? read(file) : { bytes: null, block: null };
  if (file && bytes && block) {
    // The line break in front came with the block, unless something was added below it to a file that had none at its end.
    const { from, to } = block;
    const own = from > 0 && bytes[from - 1] === 10 && (from === 1 || bytes[from - 2] === 10 || to === bytes.length);
    replace(file, Buffer.concat([bytes.subarray(0, own ? from - 1 : from), bytes.subarray(to)]));
  }
  return lookAtLines(place);
}
