// The product, running once in the folder of a project's mix (mix.ts), with a command that the user gave.
// - Only the user gives the command, in the window. What a file of the repository says is only offered: it stands beside the
//   command with its own words, and nothing runs before the user confirmed the command.
// - It runs as the setup command does, through the user's shell and in a process group of its own, and ends with all that it started.
// - A switch changes the files under it and does not end it. Only a setup does: it ends first and starts again afterwards.

import { stripVTControlCharacters } from 'node:util';
import type { Id, IsoTime, MixRun, Project } from '../shared/protocol.js';
import { clean } from './handover-facts.js';
import { isMap, isText, mapOf, saved } from './saved.js';
import { runShell, ShellOutput, type ShellRun } from './shell.js';
import type { Store } from './store.js';

const KEPT = 'mixCommands'; // setting: by project, what the user confirmed
const MOST = 2_000; // characters of a command
const LAST_LINES = 12;
const LOOKS_IN = 64_000; // characters of the output in which the address must stand

export interface RunDeps {
  store: Store;
  now(): IsoTime;
  changed(projectId: Id): void; // its state is another
  started(projectId: Id, run: ShellRun): void; // keeps its number for an engine that comes after this one
  ended(run: ShellRun): void;
  log(line: string): void;
}

interface Running {
  run: ShellRun;
  output: ShellOutput;
  over: Promise<void>; // nothing of it is left
}

interface Its {
  state: MixRun;
  now: Running | null;
  output: ShellOutput | null; // of the one that ran last
  gone: Promise<unknown>; // what an engine that died left running
}

export class MixRuns {
  private readonly all = new Map<Id, Its>();
  private closing = false;

  constructor(private readonly deps: RunDeps) {
    for (const [projectId, command] of Object.entries(mapOf(saved(deps.store, KEPT), isText))) this.of(projectId).state.command = command;
  }

  state(projectId: Id): MixRun {
    return { ...this.of(projectId).state };
  }

  // Its files, or its command, are not those it was started with.
  filesChanged(projectId: Id): void {
    const its = this.of(projectId);
    if (its.now) its.state.behind = true;
  }

  offers(projectId: Id, offer: MixRun['offer']): void {
    this.of(projectId).state.offer = offer;
  }

  setCommand(projectId: Id, given: string | null): void {
    const command = given === null ? null : commandOf(given);
    const its = this.of(projectId);
    if (command === its.state.command) return;
    its.state.command = command;
    const all = [...this.all].flatMap(([id, { state }]) => (state.command === null ? [] : [[id, state.command] as const]));
    this.deps.store.putSetting(KEPT, JSON.stringify(Object.fromEntries(all)));
    this.filesChanged(projectId);
    this.deps.changed(projectId);
  }

  // The setup goes first: it starts when that is done (start again).
  waits(projectId: Id): void {
    if (this.of(projectId).state.command === null) throw new Error(NO_COMMAND);
    this.set(projectId, { ...REST, is: 'waits', at: this.deps.now() });
  }

  // Starts it, or starts it again.
  async start(project: Project, folder: string): Promise<void> {
    const its = this.of(project.id);
    const { command } = its.state;
    if (command === null) {
      await this.stop(project.id, ''); // it may wait for the setup
      throw new Error(NO_COMMAND);
    }
    if (its.now) await this.stop(project.id, 'It is started again.');
    await its.gone;
    if (this.closing) throw new Error('The app is closing.');
    const output = new ShellOutput();
    let head = ''; // until the address is known
    const run = runShell(command, folder, (text) => {
      output.push(text);
      if (its.now?.run !== run || its.state.address || head.length > LOOKS_IN) return;
      head += text;
      const address = addressIn(head);
      if (address) this.set(project.id, { address });
    });
    // It runs as long as one of its group lives: a command can leave the server in the background.
    const over = Promise.all([run.done, run.gone]).then(([end]) => {
      this.deps.ended(run);
      if (its.now?.run !== run) return;
      its.now = null;
      if (end.ended !== null) return this.set(project.id, { ...REST, is: 'off' });
      const why = end.error ? `It could not start: ${end.error}` : end.signal ? `Ended by ${end.signal}` : `It ended with exit code ${end.code}`;
      this.set(project.id, { ...REST, is: 'ended', at: this.deps.now(), code: end.code, why, last: clean(output.text).split('\n').slice(-LAST_LINES).join('\n') });
    });
    over.catch((err: unknown) => this.deps.log(`the product of a mix: ${String(err)}`));
    its.now = { run, output, over };
    its.output = output;
    this.set(project.id, { ...REST, is: 'running', at: this.deps.now() });
    this.deps.started(project.id, run);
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

  runs(projectId: Id): boolean {
    return !!this.of(projectId).now;
  }

  is(projectId: Id, run: ShellRun): boolean {
    return this.of(projectId).now?.run === run;
  }

  // It was ended for the setup, and that failed.
  failed(projectId: Id): void {
    if (this.of(projectId).state.is === 'waits') this.set(projectId, { ...REST, is: 'ended', at: this.deps.now(), why: 'The setup command failed, so it was not started.' });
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

  private of(projectId: Id): Its {
    let its = this.all.get(projectId);
    if (!its) this.all.set(projectId, (its = { state: { command: null, offer: null, is: 'off', ...REST }, now: null, output: null, gone: Promise.resolve() }));
    return its;
  }

  private set(projectId: Id, patch: Partial<MixRun>): void {
    if (this.closing) return;
    Object.assign(this.of(projectId).state, patch);
    this.deps.changed(projectId);
  }
}

const NO_COMMAND = 'Say first how the product starts.';
const REST = { at: null, address: null, behind: false, code: null, why: null, last: '' };

// What the user confirmed, to the letter: he must have seen all of it.
function commandOf(given: string): string {
  const command = String(given).trim();
  if (!command) throw new Error('Write the command that starts the product.');
  if (command.length > MOST) throw new Error(`The command is too long: at most ${MOST} characters.`);
  if (/[\p{C}\p{Zl}\p{Zp}]/u.test(command)) throw new Error('The command must be one line, without signs that cannot be seen.');
  return command;
}

// The first address on this Mac that the product wrote, without what stands behind a ? in it, as that can be a key. A number that
// is not at its end yet can still grow.
export function addressIn(output: string): string | null {
  const m = /\bhttps?:\/\/(?:localhost|127\.0\.0\.1)(?::\d{1,5})?(?:\/[\w.~%/-]*)?(?=[^\w.~%/:-])/.exec(stripVTControlCharacters(output));
  return m ? m[0].replace(/[.:]+$/, '') : null;
}

const SCRIPTS = ['dev', 'start', 'serve'];
const SHOWN = 500; // a longer script is not offered: the user could not see it whole

// What package.json offers. files: the names at the root of the repository, which say by whom it is run.
export function offerOf(packageJson: string, files: readonly string[]): MixRun['offer'] {
  let scripts: unknown;
  try {
    scripts = (JSON.parse(packageJson) as { scripts?: unknown } | null)?.scripts;
  } catch {
    return null;
  }
  const name = isMap(scripts) ? SCRIPTS.find((s) => isText((scripts as Record<string, unknown>)[s])) : undefined;
  const runs = name && ((scripts as Record<string, string>)[name] ?? '').trim();
  if (!runs || runs.length > SHOWN || /[\p{C}\p{Zl}\p{Zp}]/u.test(runs)) return null;
  const by = files.includes('pnpm-lock.yaml') ? 'pnpm' : files.includes('yarn.lock') ? 'yarn' : files.some((f) => /^bun\.lockb?$/.test(f)) ? 'bun' : 'npm';
  return { command: `${by} run ${name}`, runs, file: 'package.json' };
}
