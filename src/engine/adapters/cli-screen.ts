// What the chats on their CLI's own screen share, Claude's (claude-screen.ts) and agy's (gemini-screen.ts): the process in
// its pseudo-terminal, the user's keys, the messages the app types into the CLI's line, and the file the CLI writes its
// session to. What a CLI does, and how it says so, is its own adapter's.

import { EventEmitter } from 'node:events';
import { closeSync, fstatSync, openSync, readSync, statSync, watch, type FSWatcher } from 'node:fs';
import { stripVTControlCharacters } from 'node:util';
import type { IPty } from 'node-pty';
import type { TranscriptItem } from '../../shared/protocol.js';
import { EventHub, killTree, parseLine, stopProcess } from './common.js';
import type { FolderTrust } from './folder-question.js';
import { leaderEnded } from './own-group.js';
import { PtyScreen } from './pty-screen.js';
import { CLICK, keysOf } from './screen-keys.js';
import { StartScreen, type AsksTrust, type StartAsks } from './start-screen.js';
import type { ChatProcessEvent, PromptImage } from './types.js';
import { NOT_JSON, type UnreadableLine } from './unreadable.js';

type Json = Record<string, any>;

const LATE_MS = 10_000; // a message the app gave up on can still be taken within this
const TYPING_MS = 1_500; // the user pressed a key this recently: the app types nothing
export const HOLD_MS = 3_000; // after an answer at the start the CLI goes on within this; one about the folder it has taken by then

export const ASKS_FIRST = 'It has not started yet. It may ask something first; your message goes in after that.';
// Why it cannot be started again now (restartNeeds).
export const BACKGROUND = 'A command still runs in its background, and would end too. Let it end, or stop the chat and write to it again.';
export const TRUST = 'It asks in its terminal whether you trust this folder, and starts once you have answered there.';
export { INTERRUPTED_HERE as INTERRUPTED } from '../../shared/cuts.js';

// As the app types it: without colours, and no text can end its own paste.
export const plain = (text: string): string => stripVTControlCharacters(text).replaceAll('\x1b', '');
// The same text, whatever the CLI did to its spaces, line ends, accents, the signs nobody sees and the "\" that the app puts before some (others.ts).
export const squash = (text: string): string => plain(text).replace(/\[Image #\d+\]/g, '').normalize('NFC').replace(/[\s\\\p{C}\p{M}\ufffd]+/gu, '');
export const paste = (text: string): string => `\x1b[200~${text}\x1b[201~`;

export const sizeOf = (file: string): number => statSync(file, { throwIfNoEntry: false })?.size ?? 0;

// The new lines of a file that is only ever added to.
export class Tail {
  private half = Buffer.alloc(0); // of a line
  private watcher: FSWatcher | null = null;
  private began = false;
  private midLine = false; // reading began inside a line, whose rest says nothing

  constructor(
    readonly file: string,
    private offset: number,
    private readonly onChange: () => void,
    private readonly onUnreadable: (line: UnreadableLine) => void,
  ) {}

  read(): Json[] {
    if (this.began && sizeOf(this.file) <= this.offset) return []; // most often: many files are asked at every look
    let fd: number;
    try {
      fd = openSync(this.file, 'r');
    } catch {
      return []; // not made yet
    }
    try {
      if (!this.began && this.offset) {
        const before = Buffer.alloc(1);
        this.midLine = readSync(fd, before, 0, 1, this.offset - 1) === 1 && before[0] !== 10;
      }
      this.began = true;
      this.watcher ??= watch(this.file, () => this.onChange()).on('error', () => {});
      const chunk = Buffer.alloc(Math.max(0, fstatSync(fd).size - this.offset));
      if (!chunk.length) return [];
      const n = readSync(fd, chunk, 0, chunk.length, this.offset);
      this.offset += n;
      const all = Buffer.concat([this.half, chunk.subarray(0, n)]);
      const end = all.lastIndexOf(10) + 1;
      this.half = Buffer.from(all.subarray(end));
      if (!end) return [];
      return all.subarray(0, end).toString('utf8').split('\n').flatMap((l) => {
        const line = parseLine(l);
        if (!line && l.trim() && !this.midLine) this.onUnreadable(NOT_JSON);
        this.midLine = false;
        return line ?? [];
      });
    } finally {
      closeSync(fd);
    }
  }

  // Nothing more is expected: it holds no file open. What comes all the same is seen by the next read().
  rest(): void {
    this.watcher?.close();
    this.watcher = null;
  }

  close(): void {
    this.watcher?.close();
  }
}

// A message on its way into the CLI's line. typed: written there, and not confirmed yet.
export interface Out {
  text: string;
  images: PromptImage[];
  prompt: boolean; // it starts the turn
  typed: boolean;
  sent?: boolean; // all of it is written, and its Enter (claude-screen.ts)
  wanted?: { ms: number; at: number | null }; // how long the app has wanted to type it, up to `at`; null: something else is in the way (claude-screen.ts)
  stuck?: boolean; // typed long ago: it goes again once the line is known to be empty
}

// What the user has half typed (claude-line.ts, gemini-line.ts).
interface Line {
  lastKey: number; // when the user last pressed one
  appText: boolean; // a message the app typed may still stand in it
  readonly state: string; // 'empty': nothing is in it
  push(keys: string): void;
}

export abstract class CliScreen {
  readonly screen: PtyScreen;
  protected readonly hub = new EventHub();
  protected abstract readonly cli: string; // its command
  protected abstract readonly line: Line;
  protected ready = false; // the CLI has started: it is past what it asks first
  protected takesKeys = false; // from here on it can be typed into
  protected exited = false;
  protected stopping = false;
  protected interrupting = false;
  protected busy = false; // the CLI works on a prompt
  protected readonly outbox: Out[] = [];
  protected command: { at: number } | null = null; // the first of the outbox is a slash command, and runs
  protected held: string | null = null; // the user's keys while the app types
  // The question about the folder is answered: what the user types from then on waits until the CLI has started. late: the CLI had
  // its time to take that answer.
  protected trustAnswer: { late: boolean } | null = null;
  protected early = ''; // what he typed so, when the keyboard went back to him before that: it goes into the line first
  private aside = ''; // of these, what was pressed before a question opened: it would answer that, unseen
  private readonly child: EventEmitter & { pid: number; exitCode: number | null; signalCode: null; stdin: { end(): void } };
  protected state: 'working' | 'needs_permission' | 'idle' = 'idle';
  private waits: string | null = null;
  private waitsTrust: AsksTrust | undefined;
  protected late: { text: string; at: number }[] = []; // typed, and given back to the engine before the CLI took them
  private lastAlive = 0;
  protected readonly start: StartScreen; // until it has started
  private readonly timers = new Set<NodeJS.Timeout>();
  private pumpTimer: NodeJS.Timeout | undefined;
  private confirmTimer: NodeJS.Timeout | undefined;

  constructor(
    protected readonly pty: IPty,
    private readonly stopGraceMs: number,
    folder?: () => FolderTrust | null, // see StartOptions
  ) {
    this.child = Object.assign(new EventEmitter(), { pid: pty.pid, exitCode: null, signalCode: null, stdin: { end: () => this.terminate() } });
    this.screen = new PtyScreen(pty, (data) => this.userTyped(data));
    this.start = new StartScreen({
      size: () => this.screen.size,
      asks: () => this.asksFirst(),
      onAsks: (asks) => this.onAsks(asks),
      folder,
      press: (key) => this.pty.write(key),
      onAnswer: () => this.folderAnswered(),
    });
    this.screen.onData((data) => {
      if (!this.ready) this.start.draw(data);
      else this.alive(); // it draws all the time while it works
    });
    pty.onExit(({ exitCode, signal }) => this.ended(exitCode, signal ?? 0));
  }

  get pid(): number | null {
    return this.pty.pid;
  }

  get sessionOpened(): boolean {
    return this.ready;
  }

  on(listener: (event: ChatProcessEvent) => void): () => void {
    return this.hub.on(listener);
  }

  async stop(): Promise<void> {
    if (this.exited) return;
    this.stopping = true;
    await stopProcess(this.child, this.stopGraceMs, this.busy ? () => this.interrupt() : undefined);
  }

  async kill(): Promise<void> {
    this.stopping = true;
    await killTree(this.child);
  }

  abstract interrupt(): Promise<string[]>;

  /* ---------- the line: the user's keys, and the app's messages ---------- */

  protected abstract onKeys(keys: string): void; // of the user, on their way to the CLI, as terminals always sent them
  protected abstract blocked(): string | null; // why nothing can be typed now: '' for a moment, else what the user can do. Null: it can.
  protected abstract type(out: Out): Promise<void>;
  protected abstract asks(): boolean; // a question is open, or a menu: it takes the next key

  private userTyped(data: string): void {
    // Ctrl+Z would stop the CLI for good: no shell is there to bring it back.
    const all = [...keysOf(data)].filter((k) => k.usual !== '\x1a');
    const keys = all.map((k) => k.key).join('').replaceAll('\x1a', '');
    if (!keys || this.exited) return;
    if (!this.ready && all.some((k) => (k.typed ? k.usual : CLICK.test(k.key)))) this.start.touch();
    if (this.held !== null) {
      this.held += keys;
      return;
    }
    if (!this.ready) this.start.key();
    this.line.push(keys);
    const pressed = all.map((k) => k.usual).join('');
    if (pressed) this.onKeys(pressed);
    this.pty.write(keys);
  }

  // To the line, so after the question when one has opened meanwhile.
  protected releaseKeys(): void {
    const keys = this.held;
    this.held = null;
    if (keys && this.asks()) this.aside += keys;
    else if (keys) this.userTyped(keys);
  }

  protected giveBack(): void {
    if (!this.aside || this.held !== null || this.asks()) return;
    const keys = this.aside;
    this.aside = '';
    this.userTyped(keys);
  }

  // The app has pressed the yes.
  protected folderAnswered(): void {
    this.emit({ type: 'folder_answered' });
  }

  // The CLI's screen says whether it took the answer. While the question is gone, nothing there takes a key. When that cannot be
  // read, the user gets the keyboard back as after any other answer.
  protected answersTrust(): void {
    const answer = { late: false };
    this.trustAnswer = answer;
    this.held ??= '';
    this.start.after(HOLD_MS, () => {
      answer.late = true;
      if (this.trustAnswer === answer && (this.start.trust || !this.start.trustSeen)) this.handBack();
    });
  }

  // He sees what the next keys answer. What he typed before was for the line.
  protected handBack(): void {
    this.trustAnswer = null;
    this.early += this.held ?? '';
    this.held = null;
  }

  protected justTyped(): boolean {
    return Date.now() - this.line.lastKey < TYPING_MS;
  }

  // Types the next message once the line is free, one at a time.
  protected pump(): void {
    clearTimeout(this.pumpTimer);
    this.giveBack();
    const out = this.outbox[0];
    if (!out || !this.takesKeys || this.exited || this.interrupting) return;
    if (out.typed && !out.stuck) return;
    if (out.stuck && this.line.state === 'empty') out.typed = out.stuck = false;
    if (!out.typed) {
      const why = this.blocked();
      this.setWaits(why || null);
      if (why === null) return void this.type(out);
    }
    this.pumpTimer = setTimeout(() => this.pump(), 200);
    this.pumpTimer.unref();
  }

  // A message the CLI does not take within this time stays where it is, and the user is told (`why`).
  protected confirm(out: Out, ms: number, why: string): void {
    this.confirmed();
    this.confirmTimer = setTimeout(() => {
      if (this.outbox[0] !== out || this.command) return;
      out.stuck = true;
      this.setWaits(why);
      this.pump();
    }, ms);
  }

  protected confirmed(): void {
    clearTimeout(this.confirmTimer);
  }

  // Did the CLI take one of those after all? The engine has it back, and sends it again. This comes before the question
  // whether the user sent it: an Enter of the user's could be for something else. more: it may be a part of the prompt.
  protected tookLate(prompt: string, more = false): boolean {
    const i = this.lateAt(prompt, more);
    if (i >= 0) this.late.splice(i, 1);
    return i >= 0;
  }

  protected isLate(prompt: string): boolean {
    return this.lateAt(prompt, false) >= 0;
  }

  private lateAt(prompt: string, more: boolean): number {
    this.late = this.late.filter((l) => Date.now() - l.at < LATE_MS);
    const text = squash(prompt);
    return this.late.findIndex((l) => (more ? text.includes(squash(l.text)) : text === squash(l.text)));
  }

  /* ---------- the process ---------- */

  // A question from before its start, such as whether the user trusts the folder, stands on its screen for him to answer, or no more.
  protected abstract onAsks(asks: StartAsks | null): void;

  // Does the CLI say itself, and not only on its screen, that it asks something before it starts?
  protected asksFirst(): boolean {
    return false;
  }

  protected nowReady(): void {
    this.ready = true;
    this.start.close();
    this.emit({ type: 'started' });
  }

  protected abstract onEnd(): void; // reads what the CLI still wrote, and lets go of what is the adapter's own

  private ended(code: number, signal: number): void {
    this.onEnd();
    this.exited = true;
    this.child.exitCode = code;
    void leaderEnded(this.child);
    for (const t of this.timers) clearTimeout(t);
    clearTimeout(this.pumpTimer);
    clearTimeout(this.confirmTimer);
    const tell = (how: { byUser?: boolean; asked?: boolean; said?: string }) => {
      const { byUser, asked, said } = how;
      const error = this.stopping || byUser || asked ? null : said || `${this.cli} exited unexpectedly (${signal ? `signal ${signal}` : `code ${code}`})`;
      this.emit({ type: 'exit', code, ...(signal ? { signal } : {}), error, ...(byUser ? { byUser } : {}), ...(asked ? { asked } : {}) });
      this.child.emit('exit');
    };
    if (!this.ready && !this.stopping) return this.start.end(tell);
    this.start.close();
    tell({ byUser: !this.stopping && code === 0 && !signal });
  }

  private terminate(): void {
    if (this.child.exitCode !== null) return; // its number may belong to others
    try {
      this.pty.kill('SIGTERM');
    } catch {
      // already gone
    }
  }

  protected after(ms: number, then: () => void): NodeJS.Timeout {
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      then();
    }, ms);
    timer.unref();
    this.timers.add(timer);
    return timer;
  }

  /* ---------- what the engine hears ---------- */

  // At most one sign a second.
  protected alive(): void {
    if (Date.now() - this.lastAlive < 1_000) return;
    this.lastAlive = Date.now();
    this.emit({ type: 'alive' });
  }

  protected emit(event: ChatProcessEvent): void {
    this.hub.emit(event);
  }

  protected unreadable(...lines: UnreadableLine[]): void {
    if (lines.length) this.emit({ type: 'unreadable', lines });
  }

  protected item(item: TranscriptItem): void {
    this.emit({ type: 'item', item });
  }

  protected setState(state: 'working' | 'needs_permission' | 'idle'): void {
    if (this.state === state) return;
    this.state = state;
    this.emit({ type: 'state', state });
  }

  protected setWaits(why: string | null, trust?: AsksTrust): void {
    if (this.waits === why && this.waitsTrust?.of === trust?.of) return;
    this.waits = why;
    this.waitsTrust = trust;
    this.emit({ type: 'waits', why, ...(trust ? { trust } : {}) });
  }
}
