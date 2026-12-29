// Which command started a run that has nobody above it any more: `nohup ask.py new basket-tax &` goes on when its shell has
// ended. Its line in the list of processes must be what the command runs, in the same folder: the program and every argument,
// or, where only the shell knows one of them, all the others and with them the name or the prompt file. Reads only.
import { statSync } from 'node:fs';
import { realPath } from './adapters/common.js';
import { SHELL, shellText, tellsWhich } from './run-name.js';
import { readShell, type Command } from './shell-read.js';
import { letters } from './started.js';

export interface Ran {
  command: string; // whole
  cwd: string | null; // where its shell began. null: not known
}

const AROUND = new Set(['nohup', 'setsid', 'exec']);
const MOST_UNKNOWN = 5;
const SHOWN = 20_000; // so much is kept of a line of the list
const isFolder = (dir: string): boolean => statSync(dir, { throwIfNoEntry: false })?.isDirectory() ?? false;
const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const base = (file: string): string => file.split('/').at(-1)!;
// Python shows as the file that runs in the end: ".../MacOS/Python".
const program = (file: string): string => (/^python[\d.]*$/i.test(base(file)) ? 'python' : base(file));

const read = new WeakMap<Ran, Command[]>();
const commandsOf = (ran: Ran, home: string): Command[] => {
  let all = read.get(ran);
  if (!all) read.set(ran, (all = readShell(ran.command, { cwd: ran.cwd && realPath(ran.cwd), home, isFolder })?.commands ?? []));
  return all;
};

// line: what the list of processes shows of the run. folder: where it runs.
export function isLeftBy(line: string, folder: string, ran: Ran, home: string): boolean {
  const commands = commandsOf(ran, home);
  const here = (cwd: string | null) => cwd !== null && realPath(cwd) === realPath(folder);
  // A part in brackets, or a chain, runs in a copy of the shell, which shows all of the command.
  if (SHELL.test(line)) {
    const [shown, whole] = [letters(shellText(line)), letters(ran.command)];
    return (line.length >= SHOWN ? shown.length > 1_000 && whole.startsWith(shown.slice(0, -10)) : shown === whole) && (here(ran.cwd) || commands.some((c) => here(c.cwd)));
  }
  const parts = line.split(' ');
  return commands.some((c) => {
    if (!here(c.cwd)) return false;
    const words = [...c.words];
    while (words.length > 1 && AROUND.has(words[0]!.text ?? '')) words.shift();
    const name = words[0]?.text;
    if (!name) return false;
    const args = words.slice(1);
    const unsure = args.filter((w) => w.text === null || w.glob).length;
    if (unsure && (unsure > MOST_UNKNOWN || !tellsWhich(words.map((w) => (w.glob ? null : w.text))))) return false;
    const fits = new RegExp(`^${args.map((w) => (w.text === null || w.glob ? '[^]*' : escaped(solid(w.text)))).join('')}$`);
    // A script stands behind the program that its first line names, and that can have an option.
    return [0, 1, 2].some((i) => parts[i] && program(parts[i]).toLowerCase() === program(name).toLowerCase() && fits.test(solid(parts.slice(i + 1).join(' '))));
  });
}

// Without white space and what the list shows in signs of its own.
const solid = (text: string): string => text.replace(/\\\d{3}|M[-^]./g, '').replace(/[^\x21-\x7e]+/g, '');
