// The product, running once in the folder of a project's mix (mix.ts), with a command that the user gave.
// - Only the user gives the command, in the window. What package.json says that it runs is text from outside: he sees it whole, and
//   when it is another one than he confirmed nothing starts before he confirmed that too.
// - It runs as the setup command does, through the user's shell and in a process group of its own, and ends with all that it started.
// - A switch changes the files under it and does not end it. Only a setup does: it ends first and starts again afterwards.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import type { Id, IsoTime, MixRun } from '../shared/protocol.js';
import { clean } from './handover-facts.js';
import { isMap, isText, mapOf, saved } from './saved.js';
import { runShell, ShellOutput, type ShellRun } from './shell.js';
import type { Store } from './store.js';

const KEPT = 'mixCommands'; // setting: by project, what the user confirmed
const MOST = 2_000; // characters of a command
const LAST_LINES = 12;
const LOOKS_IN = 64_000; // characters of the output in which the address must stand
const RAN_MS = 10_000; // a product without an address that runs this long has started
const FILE = 'package.json';

export interface RunDeps {
  store: Store;
  now(): IsoTime;
  changed(projectId: Id): void; // its state is another
  started(projectId: Id, run: ShellRun): void; // keeps its number for an engine that comes after this one
  ended(run: ShellRun): void;
  ran(projectId: Id, tree: string): void; // it runs with these files: it named its address, or did not end
  log(line: string): void;
}

// The files that it starts with.
export interface StartedWith {
  tree: string;
  base: string;
  parts: readonly { taskId: Id; commit: string }[];
}

interface Running {
  run: ShellRun;
  command: string;
  files: StartedWith;
  over: Promise<void>; // nothing of it is left
}

interface Its {
  state: Omit<MixRun, 'behind'>;
  confirmed: string; // what package.json said that the command runs, as the user saw it. '': nothing
  now: Running | null;
  output: ShellOutput | null; // of the one that ran last
  gone: Promise<unknown>; // what an engine that died left running
}

export class MixRuns {
  private readonly all = new Map<Id, Its>();
  private closing = false;

  constructor(private readonly deps: RunDeps) {
    for (const [projectId, v] of Object.entries(mapOf(saved(deps.store, KEPT), isMap))) {
      if (!isText(v.command)) continue;
      const its = this.of(projectId);
      its.state.command = v.command;
      its.confirmed = isText(v.runs) ? v.runs : '';
    }
  }

  state(projectId: Id): MixRun {
    const { state, now } = this.of(projectId);
    return { ...state, behind: !!now && (state.since !== null || now.command !== state.command) };
  }

  // The files that it was started with; null when it does not run.
  startedWith(projectId: Id): StartedWith | null {
    return this.of(projectId).now?.files ?? null;
  }

  filesAre(projectId: Id, since: MixRun['since']): void {
    const its = this.of(projectId);
    if (its.now) its.state.since = since;
  }

  // What package.json says now. files: the names beside it, which say by whom it is run.
  reads(projectId: Id, packageJson: string | null, files: readonly string[]): void {
    const its = this.of(projectId);
    its.state.offer = offerOf(packageJson, files);
    its.state.confirm = this.toConfirm(its, packageJson);
  }

  // runs: what he saw beside the command, if he saw something there.
  setCommand(projectId: Id, given: string | null, runs = ''): void {
    const its = this.of(projectId);
    its.state.command = given === null ? null : commandOf(given);
    its.confirmed = runs;
    this.keep();
  }

  // Throws when it cannot start now: no command, or it would run something that the user has not seen. runs: what he saw just now.
  assertMayStart(projectId: Id, packageJson: string | null, runs?: string): void {
    const its = this.of(projectId);
    const { command } = its.state;
    if (command === null) throw new Error('Say first how the product starts.');
    const seen = runs === undefined || runs === runsOf(command, packageJson);
    if (runs !== undefined && seen) {
      its.confirmed = runs;
      this.keep();
    }
    its.state.confirm = this.toConfirm(its, packageJson);
    if (!seen) throw new Error(`${FILE} says something else by now than the page showed. Look at it again.`);
    if (its.state.confirm) throw new Error(`${FILE} says something else for this command than you confirmed. Look at it first.`);
  }

  // The setup goes first: it starts when that is done.
  waits(projectId: Id): void {
    this.set(projectId, { ...REST, is: 'waits', at: this.deps.now() });
  }

  // Starts it, or starts it again.
  async start(projectId: Id, folder: string, files: StartedWith): Promise<void> {
    const its = this.of(projectId);
    this.assertMayStart(projectId, readPackage(folder).text);
    if (its.now) await this.stop(projectId, 'It is started again.');
    await its.gone;
    this.assertMayStart(projectId, readPackage(folder).text); // once more: that took a while
    if (this.closing) throw new Error('The app is closing.');
    const command = its.state.command!;
    const output = new ShellOutput();
    const isNow = () => its.now?.run === run;
    const ran = () => {
      if (isNow() && its.state.since === null) this.deps.ran(projectId, files.tree);
    };
    let head = ''; // until the address is known
    const run = runShell(command, folder, (text) => {
      output.push(text);
      if (!isNow() || its.state.address || head.length > LOOKS_IN) return;
      head += text;
      const address = addressIn(head);
      if (!address) return;
      ran();
      this.set(projectId, { address });
    });
    const long = setTimeout(ran, RAN_MS);
    // It runs as long as one of its group lives: a command can leave the server in the background.
    const over = Promise.all([run.done, run.gone]).then(([end]) => {
      clearTimeout(long);
      this.deps.ended(run);
      if (!isNow()) return;
      its.now = null;
      if (end.ended !== null) return this.set(projectId, { ...REST, is: 'off' });
      const why = end.error ? `It could not start: ${end.error}` : end.signal ? `Ended by ${end.signal}` : `It ended with exit code ${end.code}`;
      this.set(projectId, { ...REST, is: 'ended', at: this.deps.now(), code: end.code, why, last: clean(output.text).split('\n').slice(-LAST_LINES).join('\n') });
    });
    over.catch((err: unknown) => this.deps.log(`the product in the Switches folder: ${String(err)}`));
    its.now = { run, command, files, over };
    its.output = output;
    this.set(projectId, { ...REST, is: 'running', at: this.deps.now() });
    this.deps.started(projectId, run);
  }

  // Ends it with all that it started. Resolves when nothing of it is left.
  async stop(projectId: Id, why: string): Promise<void> {
    const its = this.of(projectId);
    if (its.now) {
      const { run, over } = its.now;
      await run.end(why);
      await over;
    } else if (its.state.is === 'waits') this.set(projectId, { ...REST, is: 'off' });
  }

  is(projectId: Id, run: ShellRun): boolean {
    return this.of(projectId).now?.run === run;
  }

  // It waited for the setup, and does not start after it.
  notAfterSetup(projectId: Id, why: string): void {
    const { state } = this.of(projectId);
    if (state.is === 'waits') this.set(projectId, state.confirm ? { ...REST, is: 'off' } : { ...REST, is: 'ended', at: this.deps.now(), why });
  }

  outputOf(projectId: Id): string {
    return clean(this.of(projectId).output?.text ?? '');
  }

  // An engine that died left it running: the next start waits until it is gone.
  left(projectId: Id, gone: Promise<unknown>): void {
    this.of(projectId).gone = gone.catch(() => {});
  }

  async shutdown(): Promise<void> {
    this.closing = true;
    await Promise.all([...this.all.values()].map((its) => its.now?.run.end('The app closed.')));
  }

  private toConfirm(its: Its, packageJson: string | null): MixRun['confirm'] {
    if (its.state.command === null) return null;
    const runs = runsOf(its.state.command, packageJson);
    return runs === its.confirmed ? null : { file: FILE, was: its.confirmed, runs };
  }

  private keep(): void {
    const all = [...this.all].flatMap(([id, { state, confirmed }]) => (state.command === null ? [] : [[id, { command: state.command, runs: confirmed }] as const]));
    this.deps.store.putSetting(KEPT, JSON.stringify(Object.fromEntries(all)));
  }

  private of(projectId: Id): Its {
    let its = this.all.get(projectId);
    if (!its) this.all.set(projectId, (its = { state: { command: null, offer: null, confirm: null, is: 'off', ...REST }, confirmed: '', now: null, output: null, gone: Promise.resolve() }));
    return its;
  }

  private set(projectId: Id, patch: Partial<Its['state']>): void {
    if (this.closing) return;
    Object.assign(this.of(projectId).state, patch);
    this.deps.changed(projectId);
  }
}

const REST = { at: null, address: null, since: null, code: null, why: null, last: '' };

const UNSEEN = /[\p{C}\p{Zl}\p{Zp}]/u;

// What the user confirmed, to the letter: he must have seen all of it.
function commandOf(given: string): string {
  const command = String(given).trim();
  if (!command) throw new Error('Write the command that starts the product.');
  if (command.length > MOST) throw new Error(`The command is too long: at most ${MOST} characters.`);
  if (UNSEEN.test(command)) throw new Error('The command must be one line, without signs that cannot be seen.');
  return command;
}

// The first address on this Mac that the product wrote, without what stands behind a ? in it, as that can be a key. A number that
// is not at its end yet can still grow.
export function addressIn(output: string): string | null {
  const m = /\bhttps?:\/\/(?:localhost|127\.0\.0\.1)(?::\d{1,5})?(?:\/[\w.~%/-]*)?(?=[^\w.~%/:-])/.exec(stripVTControlCharacters(output));
  return m ? m[0].replace(/[.:]+$/, '') : null;
}

/* ---------- what package.json says ---------- */

// Of a folder on disk: what runs there reads it there too.
export function readPackage(folder: string): { text: string | null; files: string[] } {
  try {
    const files = readdirSync(folder);
    const file = path.join(folder, FILE);
    const st = statSync(file, { throwIfNoEntry: false });
    return { files, text: st?.isFile() && st.size < 1e6 ? readFileSync(file, 'utf8') : null }; // no device behind a link, that never ends
  } catch {
    return { text: null, files: [] };
  }
}

function scriptsOf(packageJson: string | null): Map<string, string> {
  try {
    const all = (JSON.parse(packageJson ?? 'null') as { scripts?: unknown } | null)?.scripts;
    return new Map(Object.entries(isMap(all) ? all : {}).filter((e): e is [string, string] => isText(e[1])));
  } catch {
    return new Map();
  }
}

// "npm run dev", "pnpm dev", "npm start": the name of the script. npm itself knows only these few without "run".
const FLAGS = String.raw`\s+(?:--?[\w=.-]+\s+)*`; // one with a value behind a space is no such call: it can name another folder
const CALL = String.raw`(?:(?:npm|pnpm|yarn|bun)${FLAGS}(?:run|run-script)${FLAGS}|(?:pnpm|yarn|bun)${FLAGS}|npm${FLAGS}(?=(?:start|stop|restart|test)(?![\w:.-])))([\w:.@/][\w:.@/-]*)`;

// What the command runs, whole: the script that it names, with those that go before and after it and those that they call. More
// than one stand in a line each, with their names. '' when package.json has nothing to say about this command.
export function runsOf(command: string, packageJson: string | null): string {
  const first = new RegExp(String.raw`^(?:\w+=\S*\s+)*${CALL}(?=\s|$)`).exec(command)?.[1];
  const scripts = scriptsOf(packageJson);
  if (!first || !scripts.has(first)) return '';
  const found = new Set<string>();
  const add = (name: string): void => {
    for (const n of [`pre${name}`, name, `post${name}`]) {
      const text = scripts.get(n);
      if (text === undefined || found.has(n)) continue;
      found.add(n);
      for (const m of text.matchAll(new RegExp(String.raw`(?<![\w-])${CALL}`, 'g'))) add(m[1]!);
    }
  };
  add(first);
  const shown = (name: string) => scripts.get(name)!.replace(new RegExp(UNSEEN, 'gu'), (c) => `\\u{${c.codePointAt(0)!.toString(16)}}`);
  return found.size === 1 ? shown(first) : [...found].map((n) => `${n}: ${shown(n)}`).join('\n');
}

const OFFERED = ['dev', 'start', 'serve'];

function offerOf(packageJson: string | null, files: readonly string[]): MixRun['offer'] {
  const scripts = scriptsOf(packageJson);
  const name = OFFERED.find((s) => scripts.get(s)?.trim());
  if (!name) return null;
  const by = files.includes('pnpm-lock.yaml') ? 'pnpm' : files.includes('yarn.lock') ? 'yarn' : files.some((f) => /^bun\.lockb?$/.test(f)) ? 'bun' : 'npm';
  const command = `${by} run ${name}`;
  return { command, runs: runsOf(command, packageJson), file: FILE };
}
