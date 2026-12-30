// The lines of two settings in the file that the user's shell reads, each between two marker lines of its own. 'opens': two functions that make
// a plain `claude` or `agy` open a chat of the app. 'shows': a folder first on the PATH, whose `claude` and `agy` start the CLI as always and
// show its terminal in the app (terminal-front.ts). With both, a function comes before the PATH, and what it does not open goes on to the folder.
// Written only on the user's click below a preview, and only if the file is still the one shown.
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { accessSync, appendFileSync, closeSync, constants, existsSync, fsyncSync, ftruncateSync, openSync, readFileSync, realpathSync, unlinkSync, writeFileSync, writeSync } from 'node:fs';
import path from 'node:path';
import { signalGroup, watchGroup } from '../engine/adapters/own-group.js';
import type { ShellLines } from './bridge.js';
import { quoted } from './orch-command.js';

// end: with a sum of the lines above it, so that an edited block is seen. trace: what may be left of it.
const MARKS = {
  opens: {
    start: '# >>> Orchestrator: claude and agy open in the app too >>>',
    end: /^# <<< Orchestrator ([0-9a-f]{12}) <<<$/,
    name: 'Orchestrator',
    trace: /# >>> Orchestrator: |# <<< Orchestrator |\b(?:flockwork|orch)_opened\b/, // orch: from when the command was called that
  },
  shows: {
    start: '# >>> Flockwork: the app shows the terminals of claude and agy >>>',
    end: /^# <<< Flockwork ([0-9a-f]{12}) <<<$/,
    name: 'Flockwork',
    trace: /# >>> Flockwork: |# <<< Flockwork |\bflockwork_front\b/,
  },
};
const OPEN_END = /^# The file ended without a line break before these lines \(([0-9a-f]{12})\)\.$/m;
const NAMES = ['claude', 'agy'];
const ASK_MS = 5_000;

export interface ShellPlace {
  home: string;
  shell: string; // the login shell
  env: NodeJS.ProcessEnv;
  orch: string; // the installed command
  front?: string; // the folder of terminal-front.ts: these are the lines of 'shows'
}
const kindOfLines = (place: ShellPlace): keyof typeof MARKS => (place.front === undefined ? 'opens' : 'shows');

// Self-contained, one for each name: Claude Code gives its own shell tool the user's functions, but none whose name starts
// with "_", so a shared helper could be missing there. fd 3 tells that the chat is open: whatever ends flockwork before that,
// the CLI itself starts. 130 is Ctrl+C. No command may fail outside a condition: a shell with `set -e` would end there.
const functionFor = (name: string, orch: string): string => `function ${name} {
  local flockwork_opened= flockwork_code=0
  if [ -t 0 ] && [ -t 1 ] && [ -t 2 ] && [ -z "\${ORCHESTRATOR_CHAT-}\${CLAUDECODE-}\${ANTIGRAVITY_CONVERSATION_ID-}" ] && [ -x ${orch} ]; then
    { flockwork_opened=$(${orch} instead ${name} "$@" 3>&1 >&4 2>/dev/null) || flockwork_code=$?; } 4>&1
    if [ -n "$flockwork_opened" ] || [ "$flockwork_code" = 130 ]; then return "$flockwork_code"; fi
  fi
  command ${name} "$@"
}`;

const sumOf = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 12);

// openEnd: the sum of the file's last line, when that has no line break. Remove then knows whose the one after it is.
export function linesFor(place: Pick<ShellPlace, 'orch' | 'front'>, openEnd: string | null = null): string {
  const { front } = place;
  const kind = front === undefined ? 'opens' : 'shows';
  const lines = [
    MARKS[kind].start,
    ...(front === undefined
      ? [
          '# Settings in the app made these lines and takes them out again. Where no chat can open in the app, the CLI itself starts.',
          '# To get the CLI itself at any time: command claude, command agy',
        ]
      : ['# Settings in the app made these lines and takes them out again. claude and agy start as always, and the app gets a copy of what they draw.']),
    ...(openEnd ? [`# The file ended without a line break before these lines (${openEnd}).`] : []),
    ...(front === undefined ? NAMES.map((name) => functionFor(name, quoted(place.orch))) : [`flockwork_front=${quoted(front)}`, 'if [ -d "$flockwork_front" ]; then PATH=$flockwork_front:${PATH//"$flockwork_front:"/}; fi', 'unset flockwork_front']),
  ].join('\n');
  return `${lines}\n# <<< ${MARKS[kind].name} ${sumOf(lines)} <<<\n`;
}

// Runs the user's shell away from any terminal. Null: it did not end in time, or not well.
export function ask(shell: string, args: string[], env: NodeJS.ProcessEnv): Promise<string | null> {
  return new Promise((resolve) => {
    const child = spawn(shell, args, { env, stdio: ['ignore', 'pipe', 'ignore'], detached: true });
    void watchGroup(child);
    let out = '';
    const done = (answer: string | null): void => {
      clearTimeout(timer);
      child.stdout.destroy();
      resolve(answer);
    };
    const timer = setTimeout(() => {
      signalGroup(child, 'SIGKILL');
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
  block: { from: number; to: number; text: string } | null; // whole, and as the app wrote it
  openEnd: string | null; // see linesFor
  broken: boolean; // there is something of the app's lines, but not that
  problem: string | null;
}

// Bytes as text of the same length: what is in the file need not be UTF-8.
const raw = (bytes: Buffer): string => bytes.toString('latin1');

function read(file: string, kind: keyof typeof MARKS): Content {
  const { start: START, end: END, trace: TRACE } = MARKS[kind];
  const nothing = { bytes: null, block: null, openEnd: null, broken: false, problem: null };
  let bytes: Buffer;
  try {
    bytes = readFileSync(file);
    accessSync(file, constants.W_OK);
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT' ? nothing : { ...nothing, problem: 'The app cannot change this file.' };
  }
  const lines = raw(bytes).split('\n');
  const last = lines.at(-1)!;
  const marks = lines.flatMap((line, i) => (line === START || END.test(line) ? [i] : []));
  const [first, end] = marks as [number, number];
  if (marks.length === 2 && lines[first] === START && lines[end] !== START) {
    const inside = Buffer.from(lines.slice(first, end).join('\n'), 'latin1').toString('utf8');
    if (END.exec(lines[end]!)![1] === sumOf(inside)) {
      const at = (line: number): number => lines.slice(0, line).reduce((sum, l) => sum + l.length + 1, 0);
      const block = { from: at(first), to: Math.min(at(end + 1), bytes.length), text: `${inside}\n${lines[end]}\n` };
      return { ...nothing, bytes, block, openEnd: OPEN_END.exec(inside)?.[1] ?? null };
    }
  }
  const traces = lines.flatMap((line, i) => (TRACE.test(line) ? [i + 1] : []));
  if (!traces.length) return { ...nothing, bytes, openEnd: last && sumOf(last) };
  const [from, to] = [traces[0]!, traces.at(-1)!];
  return {
    ...nothing,
    bytes,
    broken: true,
    problem: `The file has ${from === to ? `text of the app in line ${from}` : `lines of the app between line ${from} and ${to}`}, but not as the app wrote them, so the app leaves the file alone. Take them out yourself, then open Settings again.`,
  };
}

// Which names the user's shell gives another meaning already, in this file or in one it reads.
const ASK = `for name in ${NAMES.join(' ')}; do
  if alias "$name" >/dev/null 2>&1; then echo "TAKEN alias $name"
  else case $(typeset -f "$name" 2>/dev/null) in ''|*flockwork_opened*|*orch_opened*) ;; *) echo "TAKEN function $name" ;; esac; fi
done; echo ASKED`;

// An alias that names the CLI's file goes past the PATH.
const PAST = `for name in ${NAMES.join(' ')}; do alias "$name" 2>/dev/null; done; echo ASKED`;

async function past({ shell, env }: ShellPlace): Promise<string[]> {
  const said = (await ask(shell, ['-l', '-i', '-c', PAST], env)) ?? '';
  return NAMES.filter((name) => new RegExp(`^(?:alias )?${name}=['"]*(?:\\w+=\\S+ +)*\\S*/${name}(?=['"\\s]|$)`, 'm').test(said));
}

async function taken({ shell, env }: ShellPlace, bytes: Buffer | null): Promise<string[]> {
  const said = await ask(shell, ['-l', '-i', '-c', ASK], env);
  if (said?.includes('ASKED')) return [...said.matchAll(/^TAKEN (\w+ \w+)$/gm)].map((m) => m[1]!);
  const text = bytes?.toString('utf8') ?? '';
  return NAMES.flatMap((name) => {
    if (new RegExp(`^\\s*alias\\s(?:.*\\s)?${name}=`, 'm').test(text)) return [`alias ${name}`];
    return new RegExp(`^\\s*(?:function\\s+${name}\\b|${name}\\s*\\(\\))`, 'm').test(text) ? [`function ${name}`] : [];
  });
}

const stampOf = (file: string, bytes: Buffer | null, lines: string): string => createHash('sha256').update(JSON.stringify([file, bytes?.toString('base64') ?? null, lines])).digest('hex');

// preview: also asks the shell, which runs its files as a new terminal window does.
export async function lookAtLines(place: ShellPlace, preview = false): Promise<ShellLines> {
  const file = await fileOf(place);
  const kind = kindOfLines(place);
  const unknown = `Your login shell is ${path.basename(place.shell) || 'not known'}. These lines are for zsh and bash${kind === 'opens' ? ': copy them if you use one of those' : ', so the app adds nothing'}.`;
  if (!file) return { file, state: 'none', lines: linesFor(place), after: 0, problem: unknown, stamp: '' };
  const { bytes, block, openEnd, broken, problem } = read(file, kind);
  const lines = linesFor(place, openEnd);
  const above = bytes && raw(bytes.subarray(0, block?.from)).replace(/\n$/, '');
  const names = preview && !problem ? await (kind === 'opens' ? taken(place, bytes) : past(place)) : [];
  const has =
    kind === 'opens'
      ? `Your shell has its own ${names.join(' and ')} already, so the app adds nothing. If you want these lines in its place, take yours out and copy them.`
      : `Your shell has an alias for ${names.join(' and ')} that names the file of the CLI, so these lines would do nothing. Let the alias say only the name, then open Settings again.`;
  return {
    file,
    state: broken ? 'broken' : !block ? 'none' : block.text === lines ? 'added' : 'outdated',
    lines,
    after: above ? above.split('\n').length : 0,
    problem: problem ?? (names.length ? has : null),
    stamp: stampOf(file, bytes, lines),
  };
}

function writeAll(fd: number, bytes: Buffer): void {
  for (let at = 0; at < bytes.length; ) at += writeSync(fd, bytes, at, bytes.length - at, at);
  ftruncateSync(fd, bytes.length);
  fsyncSync(fd);
}

// Writes into the file itself, so that its links, rights and attributes stay. Until the new content is read back whole,
// the old one is in a copy beside it, and it is put back when anything goes wrong.
function rewrite(file: string, old: Buffer, next: Buffer): void {
  const real = realpathSync(file);
  const copy = `${real}.orchestrator-${randomUUID().slice(0, 8)}`;
  let fd: number | null = null;
  let touched = false;
  let keep = false;
  try {
    writeFileSync(copy, old, { flag: 'wx', mode: 0o600, flush: true });
    fd = openSync(real, 'r+');
    if (!readFileSync(real).equals(old)) throw new Error('it was changed at the same moment');
    touched = true;
    writeAll(fd, next);
    if (!readFileSync(real).equals(next)) throw new Error('what was written is not what is there');
  } catch (e) {
    const why = (e as Error).message;
    try {
      if (touched && fd !== null) writeAll(fd, old);
      keep = touched && !readFileSync(real).equals(old);
    } catch {
      keep = true;
    }
    throw new Error(keep ? `The app could not write ${file} (${why}), and could not put its old content back. The old content is in ${copy}.` : `The app could not write ${file} (${why}). The file is as it was.`);
  } finally {
    if (fd !== null) closeSync(fd);
    if (!keep && existsSync(copy)) unlinkSync(copy);
  }
}

// Writes what the preview with this stamp showed. If that is not what it would write now, the new preview comes back instead.
export async function addLines(place: ShellPlace, stamp: string): Promise<ShellLines> {
  const now = await lookAtLines(place, true);
  if (now.stamp !== stamp) return { ...now, changed: true };
  if (!now.file || now.problem) return now;
  const { bytes, block, openEnd } = read(now.file, kindOfLines(place));
  if (stampOf(now.file, bytes, now.lines) !== stamp) return { ...(await lookAtLines(place, true)), changed: true }; // while the shell was asked
  const lines = Buffer.from(now.lines);
  if (!bytes) appendFileSync(now.file, lines, { mode: 0o644 }); // also where a link points to a file that is not there
  else if (block) rewrite(now.file, bytes, Buffer.concat([bytes.subarray(0, block.from), lines, bytes.subarray(block.to)]));
  else rewrite(now.file, bytes, Buffer.concat([bytes, Buffer.from(openEnd ? '\n' : ''), lines]));
  return lookAtLines(place);
}

export async function removeLines(place: ShellPlace): Promise<ShellLines> {
  const file = await fileOf(place);
  const { bytes, block, openEnd } = file ? read(file, kindOfLines(place)) : { bytes: null, block: null, openEnd: null };
  if (file && bytes && block) {
    const [above, below] = [bytes.subarray(0, block.from), bytes.subarray(block.to)];
    // The line break in front is the app's only while the line it ended is still the one above and nothing came below.
    const own = openEnd !== null && !below.length && raw(above).endsWith('\n') && sumOf(raw(above).slice(0, -1).split('\n').at(-1)!) === openEnd;
    rewrite(file, bytes, Buffer.concat([own ? above.subarray(0, -1) : above, below]));
  }
  return lookAtLines(place);
}
