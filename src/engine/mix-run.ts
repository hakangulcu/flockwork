// The product, running once in the folder of a project's mix (mix.ts), with a command that the user gave.
// - Only the user gives the command, in the window. What package.json says that it runs is text from outside: he sees it whole, and
//   when it is another one than he confirmed nothing starts before he confirmed that too. Where the app cannot tell, it says so.
// - It runs as the setup command does, through the user's shell and in a process group of its own, and ends with all that it started.
// - A switch changes the files under it and does not end it. Only a setup does: it ends first and starts again afterwards.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { literal } from '../shared/literal.js';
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
  stopped?: true; // by Stop, and on its way out
}

interface Its {
  state: Omit<MixRun, 'behind'>;
  confirmed: Runs; // what package.json said that the command runs, as the user saw it
  stops: number; // how often somebody ended it: a start that began before the last time does not go on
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
      its.confirmed = { runs: isText(v.runs) ? v.runs : '', unclear: v.unclear === true };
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

  // seen: what he saw beside the command, if he saw something there.
  setCommand(projectId: Id, given: string | null, seen: Partial<Runs>): void {
    const its = this.of(projectId);
    its.state.command = given === null ? null : commandOf(given);
    its.confirmed = { ...NOTHING, ...seen };
    this.keep();
  }

  // Throws when it cannot start now: no command, or it would run something that the user has not seen. saw: what he saw just now.
  assertMayStart(projectId: Id, packageJson: string | null, saw?: Runs): void {
    const its = this.of(projectId);
    const { command } = its.state;
    if (command === null) throw new Error('Say first how the product starts.');
    const seen = !saw || covers(saw, runsOf(command, packageJson));
    if (saw && seen) {
      its.confirmed = saw;
      this.keep();
    }
    its.state.confirm = this.toConfirm(its, packageJson);
    if (!seen) throw new Error(`${FILE} says something else by now than the page showed. Look at it again.`);
    if (its.state.confirm) throw new Error(`${FILE} says something else for this command than you confirmed. Look at it first.`);
  }

  // Take it before a start, and give it back with it: one that was stopped meanwhile does not go on.
  turn(projectId: Id): number {
    return this.of(projectId).stops;
  }

  // It runs, and nobody has stopped it: after Stop it can still be there for a while.
  isWanted(projectId: Id): boolean {
    const { now } = this.of(projectId);
    return !!now && !now.stopped;
  }

  // The setup goes first: it starts when that is done.
  waits(projectId: Id, turn: number): void {
    if (this.of(projectId).stops === turn) this.set(projectId, { ...REST, is: 'waits', at: this.deps.now() });
  }

  // Starts it, or starts it again. may: asked last of all, right before it runs.
  async start(projectId: Id, folder: string, files: StartedWith, turn: number, may: () => boolean): Promise<void> {
    const its = this.of(projectId);
    this.assertMayStart(projectId, readPackage(folder).text);
    await this.end(its, 'It is started again.');
    await its.gone;
    if (its.stops !== turn || !may()) return this.set(projectId, { ...REST, is: 'off' });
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
      this.set(projectId, { ...REST, is: 'ended', at: this.deps.now(), code: end.code, why, last: whyIn(clean(output.text)) });
    });
    over.catch((err: unknown) => this.deps.log(`the product in the Switches folder: ${String(err)}`));
    its.now = { run, command, files, over };
    its.output = output;
    this.set(projectId, { ...REST, is: 'running', at: this.deps.now() });
    this.deps.started(projectId, run);
  }

  // Ends it with all that it started, and what is on its way to start. Resolves when nothing of it is left.
  async stop(projectId: Id, why: string): Promise<void> {
    const its = this.of(projectId);
    its.stops++;
    if (its.now) its.now.stopped = true;
    await this.end(its, why);
    if (its.state.is === 'waits') this.set(projectId, { ...REST, is: 'off' });
  }

  // For what comes next: the setup.
  makeRoom(projectId: Id, why: string): Promise<void> {
    return this.end(this.of(projectId), why);
  }

  private async end({ now }: Its, why: string): Promise<void> {
    await now?.run.end(why);
    await now?.over;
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
    const now = runsOf(its.state.command, packageJson);
    return covers(its.confirmed, now) ? null : { file: FILE, was: its.confirmed.runs, ...now };
  }

  private keep(): void {
    const all = [...this.all].flatMap(([id, { state, confirmed }]) => (state.command === null ? [] : [[id, { command: state.command, ...confirmed }] as const]));
    this.deps.store.putSetting(KEPT, JSON.stringify(Object.fromEntries(all)));
  }

  private of(projectId: Id): Its {
    let its = this.all.get(projectId);
    if (!its) this.all.set(projectId, (its = { state: { command: null, offer: null, confirm: null, is: 'off', ...REST }, confirmed: NOTHING, stops: 0, now: null, output: null, gone: Promise.resolve() }));
    return its;
  }

  private set(projectId: Id, patch: Partial<Its['state']>): void {
    if (this.closing) return;
    Object.assign(this.of(projectId).state, patch);
    this.deps.changed(projectId);
  }
}

const REST = { at: null, address: null, since: null, code: null, why: null, last: '' };

// What the user confirmed, to the letter: he must have seen all of it.
function commandOf(given: string): string {
  const command = String(given).trim();
  if (!command) throw new Error('Write the command that starts the product.');
  if (command.length > MOST) throw new Error(`The command is too long: at most ${MOST} characters.`);
  if (oneLine(command) !== command) throw new Error('The command must be one line, without signs that cannot be seen.');
  return command;
}

// The first address on this Mac that the product wrote, without what stands behind a ? in it, as that can be a key. A number that
// is not at its end yet can still grow.
export function addressIn(output: string): string | null {
  const m = /\bhttps?:\/\/(?:localhost|127\.0\.0\.1)(?::\d{1,5})?(?:\/[\w.~%/-]{0,200})?(?=[^\w.~%/:-])/.exec(stripVTControlCharacters(output));
  return m ? m[0].replace(/[.:]+$/, '') : null;
}

// Of what a product wrote that fell over, the part that says why: its last lines. A Node error says it in its first line, and what
// follows can be longer than that: then from there on. Not when the product went on after the error: then it says nothing for certain.
export function whyIn(output: string): string {
  const lines = output.split('\n');
  const at = lines.findLastIndex((l) => ERROR.test(l));
  const stack = lines.slice(at + 1, at + 1 + LAST_LINES).findIndex((l) => /^\s+at /.test(l)); // its words can take more lines than one
  const all = at >= 0 && lines.length - at > LAST_LINES && lines.slice(at + 1 + Math.max(0, stack)).every((l) => AFTER_ERROR.test(l));
  return (all ? lines.slice(at, at + LAST_LINES) : lines.slice(-LAST_LINES)).join('\n');
}
const ERROR = /^(?:Uncaught )?[\w$.]*(?:Error|Exception|Rejection)(?: \[\w+\])?(?::|$)/;
// The rest of the error, and the word of npm, yarn, pnpm or bun that the script failed.
const AFTER_ERROR = /^(?:\s|$|[\])}]|Node\.js v\d|npm (?:error|ERR!)|error Command failed|error: script |info Visit https:\/\/yarnpkg\.com)/;

/* ---------- what package.json says ---------- */

// What a command runs, as package.json has it.
export interface Runs {
  runs: string; // the scripts. '': nothing of package.json
  unclear: boolean; // it runs more than that, or something else: the app cannot tell what
}
const NOTHING: Runs = { runs: '', unclear: false };

// Did he who saw this see what runs now?
const covers = (saw: Runs, now: Runs): boolean => saw.runs === now.runs && (saw.unclear || !now.unclear);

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

// null: there is none that can be read. Then npm takes the one of a folder above, or none.
function scriptsOf(packageJson: string | null): Map<string, string> | null {
  try {
    const all = JSON.parse((packageJson ?? '').replace(/^\uFEFF/, '')) as unknown;
    return isMap(all) ? new Map(Object.entries(isMap(all.scripts) ? all.scripts : {}).filter((e): e is [string, string] => isText(e[1]))) : null;
  } catch {
    return null;
  }
}

/* A small part of what a shell understands, and of what npm, pnpm, yarn and bun do: plain words, quoted ones without a $, and commands
   one after the other. A line that names one of the four with anything else in it is unclear. Each pattern reads a text once, however it is written. */

const PART = /[ \t]*(?:(&&|\|\||[;|&\n])|((?:[\w./:@=,+%~^-]|"[^"$`\\]*"|'[^']*')+))/y;
const NAMED = /\b(?:npm|pnpm|yarn|bun|run-s|run-p)\b/i;
// What can stand beside a call: programs that leave the shell where it is, and variables that npm does not go by. Few, on purpose:
// with anything else in the line npm may be another one, or work elsewhere.
const BESIDE = new Set(['echo', 'true', 'sleep', 'node', 'tsc', 'vite', 'next', 'rm', 'mkdir', 'cp', 'rimraf']);
const HARMLESS = /^(?:NODE_ENV|PORT|HOST|BROWSER|CI|DEBUG|FORCE_COLOR|NO_COLOR|VITE_\w+|NEXT_PUBLIC_\w+)=/;
const QUIET = new Set(['-s', '--silent', '--if-present']);
const ELSEWHERE = /^(?:-[wCF]|--(?:workspaces?|include-workspace-root|prefix|dir|cwd|filter|filter-prod|recursive)|-r|-T|--top-level)(?:=|$)/;
const DEEPEST = 50; // scripts that call one another
const PLAIN = new Set(['dev', 'start', 'serve', 'preview', 'watch', 'build']); // no command of pnpm or yarn has such a name, so `pnpm dev` is the script
const NPM_OWN = new Set(['start', 'stop', 'test', 'restart']); // npm runs these scripts without "run"

interface Call {
  by: string;
  script: string;
}

// The simple commands of a line, as words; null when it has more than those.
function commandsOf(given: string): string[][] | null {
  const line = given.trimEnd(); // a line break at the end starts nothing
  const all: string[][] = [[]];
  PART.lastIndex = 0;
  while (PART.lastIndex < line.length) {
    const m = PART.exec(line);
    if (!m) return null;
    if (m[1]) all.push([]);
    else all.at(-1)!.push(m[2]!.replace(/"([^"]*)"|'([^']*)'/g, (_, a?: string, b?: string) => a ?? b ?? ''));
  }
  return all;
}

// The scripts that a line calls. unclear: it names one of the four, and not all that stands in it is known here.
function callsOf(line: string): { calls: Call[]; unclear: boolean } {
  const no = { calls: [], unclear: true };
  if (!NAMED.test(line) && !NAMED.test(line.replace(/["'\\]/g, ''))) return { calls: [], unclear: false };
  const calls: Call[] = [];
  for (const all of commandsOf(line) ?? [['']]) {
    const first = all.findIndex((w) => !HARMLESS.test(w));
    if (first < 0) continue; // nothing, or variables alone
    const [by = '', ...rest] = all.slice(first);
    const script = /^(?:npm|pnpm|yarn|bun)$/.test(by) ? scriptIn(by, rest) : null;
    if (script) calls.push({ by, script });
    else if (!BESIDE.has(by) || rest.some((w) => NAMED.test(w))) return no;
  }
  return { calls, unclear: false };
}

function scriptIn(by: string, given: string[]): string | null {
  const end = given.indexOf('--');
  const words = end < 0 ? given : given.slice(0, end); // what stands behind it goes to the script
  if (words.some((w) => ELSEWHERE.test(w))) return null;
  const quiet = (w: string) => QUIET.has(w);
  const at = words.findIndex((w) => !quiet(w));
  if (at < 0) return null;
  const run = words[at] === 'run' || words[at] === 'run-script' || (by === 'npm' && ['rum', 'urn'].includes(words[at]!));
  const from = run ? words.findIndex((w, i) => i > at && !quiet(w)) : at;
  const name = words[from];
  if (!name || name.startsWith('-')) return null;
  if (by === 'npm' && words.slice(from + 1).some((w) => w.startsWith('-') && !quiet(w))) return null; // npm takes a flag there for its own
  if (run) return name;
  return (by === 'npm' ? NPM_OWN : PLAIN).has(name) && !(by === 'bun' && name === 'build') ? name : null;
}

const oneLine = (text: string) => literal(text).replace(/[\n\t]/g, (c) => (c === '\n' ? '⟨U+000A⟩' : '⟨U+0009⟩'));

// What the command runs, whole: the scripts that it calls, with those that go before and after them and those that they call. More
// than one stand in a line each, with their names.
export function runsOf(command: string, packageJson: string | null): Runs {
  const top = callsOf(command);
  if (top.unclear) return { runs: '', unclear: true };
  if (!top.calls.length) return NOTHING;
  const scripts = scriptsOf(packageJson);
  if (!scripts) return { runs: '', unclear: true };
  const found = new Set<string>();
  let unclear = false;
  const add = ({ by, script }: Call, deep = 0): void => {
    if (deep > DEEPEST) return void (unclear = true);
    // `npm run` ends with an error then; the others, and `npm start`, run something else of that name.
    if (!scripts.has(script)) return void (unclear ||= by !== 'npm' || NPM_OWN.has(script));
    for (const name of [`pre${script}`, script, `post${script}`]) {
      const text = scripts.get(name);
      if (text === undefined) continue;
      if (name !== script && (by === 'pnpm' || by === 'yarn')) unclear = true; // that depends on their version and settings
      if (found.has(name)) continue;
      found.add(name);
      const its = callsOf(text);
      unclear ||= its.unclear;
      for (const c of its.calls) add(c, deep + 1);
    }
  };
  for (const c of top.calls) add(c);
  const names = [...found];
  return { runs: names.length === 1 ? oneLine(scripts.get(names[0]!)!) : names.map((n) => `${oneLine(n)}: ${oneLine(scripts.get(n)!)}`).join('\n'), unclear };
}

const OFFERED = ['dev', 'start', 'serve'];

function offerOf(packageJson: string | null, files: readonly string[]): MixRun['offer'] {
  const scripts = scriptsOf(packageJson);
  const name = OFFERED.find((s) => scripts?.get(s)?.trim());
  if (!name) return null;
  const by = files.includes('pnpm-lock.yaml') ? 'pnpm' : files.includes('yarn.lock') ? 'yarn' : files.some((f) => /^bun\.lockb?$/.test(f)) ? 'bun' : 'npm';
  const command = `${by} run ${name}`;
  return { command, ...runsOf(command, packageJson), file: FILE };
}
