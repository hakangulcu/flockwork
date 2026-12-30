// Runs a shell command of the user: a project's setup command, or one typed with "!" in a chat. Each gets the user's
// login shell (for their PATH) and its own process group, so it ends with everything it started.

import { spawn } from 'node:child_process';
import { stripVTControlCharacters } from 'node:util';
import { ask } from '../main/shell-lines.js';
import { withoutFront } from '../main/terminal-front.js';
import { dropClaudeCodeVars, killTree } from './adapters/common.js';
import { ENGINE_MARK, signalGroup, watchGroup } from './adapters/own-group.js';
import { chatGitConfig } from './git-config.js';
import { quoteMarkers } from './letters.js';

const KILL_GRACE_MS = 3_000;
const OUTPUT_GRACE_MS = 500;
// What is kept of a command's output, for the transcript and for the chat: how it began and how it ended.
const HEAD = 10_000;
const TAIL = 20_000;
const LIVE_TAIL = 6_000; // what the window gets while it runs

export interface ShellEnd {
  code: number | null; // null: a signal ended it, or it never started
  signal: NodeJS.Signals | null;
  error: string | null; // why it could not start
  ended: string | null; // the `why` of the stop that ended it
}

export interface ShellRun {
  pid: number | undefined;
  done: Promise<ShellEnd>; // the shell has ended; what it left in the background may still run
  gone: Promise<void>; // no process of its group is left (polled once the shell has ended), and its output is all here
  stop(why: string): void; // SIGTERM to its group, SIGKILL after a grace
  // Stops it and everything below it, in any group, and waits until none is left.
  end(why: string): Promise<void>;
}

// The user's own environment: without what the app and a Claude Code session around it set for their own processes.
export function userEnv(): NodeJS.ProcessEnv {
  const env = dropClaudeCodeVars({ ...process.env });
  for (const key of Object.keys(env)) if (key === 'ELECTRON_RUN_AS_NODE' || key.startsWith('ORCHESTRATOR_')) delete env[key];
  return env;
}

// Adds the folders that the user's shell has on its PATH now and `env` has not: Homebrew or a Node version can be newer than
// the terminal the app was started from. As in a new terminal window: login and interactive, since nvm stands in .zshrc.
export async function addShellPath(env: NodeJS.ProcessEnv): Promise<void> {
  const said = await ask(env.SHELL || '/bin/zsh', ['-ilc', 'echo; echo its-path; /usr/bin/printenv PATH'], userEnv());
  const now = /^its-path\n(\/.*)$/m.exec(said ?? '')?.[1]?.split(':') ?? [];
  const has = (env.PATH ?? '').split(':').filter(Boolean);
  env.PATH = withoutFront([...has, ...now.filter((dir) => dir.startsWith('/') && !has.includes(dir))].join(':'));
}

export function runShell(command: string, cwd: string, onOutput: (text: string) => void): ShellRun {
  const env = userEnv();
  const child = spawn(process.env.SHELL || '/bin/sh', ['-lc', command], { cwd, env: { ...env, ...chatGitConfig(env), [ENGINE_MARK]: process.env[ENGINE_MARK] }, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  const group = child.pid;
  let ended: string | null = null;
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', onOutput);
  const signal = (sig: NodeJS.Signals | 0): boolean => signalGroup(child, sig);
  const empty = watchGroup(child);
  const until = async (ms: number) => {
    const limit = Date.now() + ms;
    while (signal(0) && Date.now() < limit) await new Promise((r) => setTimeout(r, 50));
  };
  const closed = new Promise<void>((resolve) => child.once('close', () => resolve()));
  const done = new Promise<ShellEnd>((resolve) => {
    child.once('error', (e) => resolve({ code: null, signal: null, error: e.message, ended }));
    child.once('exit', (code, sig) => resolve({ code, signal: sig, error: null, ended }));
  });
  // Children can outlive the shell (one that ignores SIGTERM waits for the SIGKILL): the group is watched until it is gone.
  const gone = done.then(async ({ error }) => {
    if (error) return;
    await empty;
    // A process in another group can hold the pipes open for good.
    await Promise.race([closed, new Promise((r) => setTimeout(r, OUTPUT_GRACE_MS))]);
  });
  const stop = (why: string) => {
    if (ended !== null || !signal('SIGTERM')) return;
    ended = why;
    setTimeout(() => signal('SIGKILL'), KILL_GRACE_MS).unref();
  };
  return {
    pid: group,
    done,
    gone,
    stop,
    end: async (why) => {
      if (ended === null && group && child.exitCode === null && child.signalCode === null) {
        // Looks first, then sends SIGTERM: once the shell is gone nobody can tell what it started in other groups.
        ended = why;
        await killTree(child, KILL_GRACE_MS);
      } else {
        stop(why);
        await until(KILL_GRACE_MS);
      }
      signal('SIGKILL');
      await until(1_000);
    },
  };
}

// The output so far: its start and its end, with a line in between that says how much is left out.
export class ShellOutput {
  private head = '';
  private tail = '';
  private cut = 0;

  push(text: string): void {
    const room = HEAD - this.head.length;
    this.head += text.slice(0, room);
    this.tail += text.slice(room);
    const over = this.tail.length - TAIL;
    if (over <= TAIL) return; // cut now and then, not with every chunk
    this.cut += over;
    this.tail = this.tail.slice(over);
  }

  get live(): string {
    return plain((this.head + this.tail).slice(-LIVE_TAIL));
  }

  get text(): string {
    const over = Math.max(0, this.tail.length - TAIL);
    const cut = this.cut + over;
    const middle = cut ? `\n[… ${cut.toLocaleString('en-US')} characters left out …]\n` : '';
    return plain(this.head + middle + this.tail.slice(over)).trimEnd();
  }
}

// As a terminal would show it in the end: no colour codes, and of a line that was drawn again and again the last state.
function plain(text: string): string {
  const lines = stripVTControlCharacters(text).split('\n');
  return lines
    .map((line, i) => {
      let end = line.length;
      if (i < lines.length - 1) while (line[end - 1] === '\r') end--;
      else if (line.endsWith('\r')) end--; // more may come after it
      const drawn = line.slice(0, end);
      return drawn.slice(drawn.lastIndexOf('\r') + 1);
    })
    .join('\n')
    .replace(/[\0-\x08\x0b-\x1f\x7f]|\p{Surrogate}/gu, ''); // also half an emoji, where the output was cut
}

// What the chat reads, in the form Claude Code gives its own "!" commands. Nothing in it can close a tag or pass for a
// line of the app.
export function shellLetter(command: string, text: string, how: string | null): string {
  const inside = (s: string) => quoteMarkers(s).replace(/<(?=\/?bash-)/g, '<\\');
  return [
    'The user ran this shell command in your folder. It is no request; use it for what the user writes.',
    `<bash-input>${inside(command)}</bash-input>`,
    `<bash-stdout>${inside(text)}</bash-stdout>`,
    ...(how ? [`(${how})`] : []),
  ].join('\n');
}
