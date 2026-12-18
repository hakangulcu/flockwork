// A Gemini chat on a screen of its own: the same interactive `agy` the user knows from the terminal, in a pseudo-terminal.
// The user types into it, and the app types the messages of the map and of other chats.
//
// What the chat does is never read from what agy draws. How agy behaves (1.6.0, checked live), and what is used for what:
// - The log of the session (<brain>/<id>/.system_generated/logs/transcript_full.jsonl) is written line by line as it happens:
//   every prompt it took (USER_INPUT), what the model wrote and called (PLANNER_RESPONSE), each call's result (GENERIC, in
//   the order of the calls). Only it says that a message was taken, and what the chat answered.
// - AGY_CLI_OSC7501=on makes it write its state to the terminal: working, blocked (a permission, a question, its trust
//   question, a sign-in), done, and idle after Esc. A command's output could print the same, so this alone proves nothing: a
//   turn ends only when the log or agy's own data (next) agrees, and it never counts as a word of the user.
// - Its "title" command (gemini-config.ts) gets its session, model, mode, context and quota at each change: state.json here.
// - Enter sends a message. During a turn it waits for the turn's end; Alt+M sends it at once: the model reads it at its next
//   step, and a command that runs then goes on in the background. A paste arrives as it was, only without zero-width signs.
// - Esc ends the turn. What had not reached the model goes back into the line.
// - Nothing tells that a menu is open, and there is no place for a draft: the app types only into a line that the user's keys
//   left empty (gemini-line.ts).

import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { IPty } from 'node-pty';
import type { Effort, LimitWindow, PermissionMode } from '../../shared/protocol.js';
import { ASKS_FIRST, CliScreen, INTERRUPTED, Tail, paste, plain, sizeOf, squash, type Out } from './cli-screen.js';
import { parseLine, slashName } from './common.js';
import { lineDiff } from './diff.js';
import { serverIn } from './gemini-config.js';
import { AgyLine } from './gemini-line.js';
import type { ChatProcess, PromptImage } from './types.js';

type Json = Record<string, any>;

export const AGY_SCREEN_ENV = { AGY_CLI_OSC7501: 'on', COLORTERM: 'truecolor' };

const START_MS = 8_000; // an agy that has not started by then asks something first
const SIGN_IN_MS = 1_500; // it says "sign in" at every start, until it has read who is signed in
const TOOLS_MS = 6_000; // the app's tools are there within this
const CONFIRM_MS = 8_000; // agy takes a message the app typed within this
const LAG_MS = 1_500; // its state and the log agree within this
const LOST_MS = 3_000; // a turn that agy says is over, and whose log has no end
const LATE_MS = 10_000; // a message the app gave up on can still be taken within this
const CHOICE_MS = 5_000; // a key that changes the model or the mode shows in state.json within this
const SETTLED_MS = 10_000; // while it starts, agy names another model and mode there for some seconds
const SIGNAL = /\x1b\]7501;([^\x07\x1b]*)(?:\x07|\x1b\\)/g;

const TRUST = 'It asks on its screen whether you trust this folder, and starts once you have answered there.';
const SIGN_IN = 'agy asks you to sign in: do it on its screen.';
const NO_SIGNAL = 'agy runs, but does not tell the app what it does. Choose "No screen" for Gemini chats in Setup.';
const NO_TOOLS = 'The app\'s tools did not start in this chat, so it cannot reach other chats. Stop it and start it again; on its screen, /mcp shows why.';
const HALF_TYPED = 'A message waits: something may be half typed on its screen. Send it, or delete it: press End, then hold Ctrl+U.';
const MENU_OPEN = 'A message waits: a menu may be open on its screen. Close it there with Esc.';
const NOT_TAKEN = 'The app typed a message on its screen, and agy did not take it. Look there: press Enter if it still stands in the line, or press End and hold Ctrl+U to delete it, and the app types it again.';
const LEFT_IN_LINE = 'A message of the app stands in the line on its screen, next to words of yours: the chat has not read it. Send it or delete it there.';
const ACCEPTS_EDITS = 'On its screen it edits files without asking now (accept-edits). The map has no name for that and says "Ask first"; the chat starts with that the next time.';

const num = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);

export interface GeminiScreenOptions {
  pty: IPty;
  sessionId: string | null; // the one it continues
  brain: string; // where agy keeps its sessions
  dir: string; // the chat's own folder, see gemini-config.ts
  server: string; // the name of the app's MCP server
  model: string | null; // its name, as agy shows it; null: not known
  effort: Effort | null; // the level it starts with; null: the model's own
  permissionMode: PermissionMode;
  sendsAtOnce: boolean;
  stopGraceMs: number;
  onExit: () => void;
}

interface Call {
  callId: string;
  name: string;
  args: Json;
}

export class GeminiScreen extends CliScreen implements ChatProcess {
  readonly provider = 'gemini' as const;
  protected readonly cli = 'agy';
  protected readonly line: AgyLine;
  private readonly lookTimer: NodeJS.Timeout;

  private signal = { state: '', kind: '', at: 0 };
  private signalRest = ''; // the start of a signal whose end follows
  private starting = false;
  private readonly startedAt = Date.now();
  private asks: string | null = null; // what agy itself waits for
  private known: Json = {}; // state.json
  private knownText = '';
  private sessionId = '';
  private tail: Tail | null = null;
  private since = 0; // older lines of the log are of before
  private readonly lines: Json[] = []; // of the log, not handled yet
  private reading = false;

  private turnOpen = false; // the engine's turn: from prompt() or 'typed' to its one turn_end
  private workAt = 0; // when it took the last prompt
  private workedAt = 0; // when it last said that it works
  private endedAt = 0;
  private escaped = false; // the user pressed Esc or Ctrl+C in this prompt
  private final = false; // the model's last word called no tool
  private failed: string | null = null; // the model's last step ended with this
  private calls: Call[] = []; // without a result yet
  // As in gemini.ts: the last texts with no tool call between them, and those from before a message that came during the turn.
  private lastTexts: string[] = [];
  private textOpen = false;
  private kept: string[] = [];
  private sentDuring = false;
  private spent = { input: null as number | null, cached: null as number | null, output: null as number | null };
  private late: { text: string; at: number }[] = []; // typed, and given back to the engine before agy took them
  private menuIsOurs = false; // a command of the app's may have opened one
  private limits = '';
  private shown: { model: string; effort: string; mode: string } | null = null; // as agy last said them
  private chosen: PermissionMode;

  constructor(private readonly options: GeminiScreenOptions) {
    super(options.pty, options.stopGraceMs);
    this.chosen = options.permissionMode;
    this.line = new AgyLine(() => {
      if (!this.ready) return 'question';
      if (this.signal.state === 'blocked') return this.calls.some((c) => c.name === 'ask_question') ? 'question' : 'menu';
      return this.works() ? 'busy' : null;
    });
    this.held = ''; // a key before it has started would answer what it asks first, unseen
    this.screen.onData((data) => this.readSignals(data));
    this.emit({ type: 'image_input', supported: true });
    if (options.sessionId) this.follow(options.sessionId, sizeOf(this.logOf(options.sessionId)));
    this.after(START_MS, () => this.notStarted());
    this.lookTimer = setInterval(() => this.look(), 250);
    this.lookTimer.unref();
  }

  /* ---------- what the engine asks for ---------- */

  prompt(text: string, images: PromptImage[] = []): void {
    this.openTurn();
    this.outbox.push({ text, images, prompt: true, typed: false });
    this.setState('working');
    this.pump();
  }

  sendNow(text: string, images: PromptImage[] = []): void {
    if (!this.turnOpen) return this.prompt(text, images);
    this.outbox.push({ text, images, prompt: false, typed: false });
    this.pump();
  }

  // Each of agy's questions has keys of its own, and the app cannot see which one is open: they are answered on the screen.
  answerPermission(): void {}
  answerQuestion(): void {}

  // /model and the like would change the user's own default for every new chat.
  async setModel(): Promise<'restart'> {
    return 'restart';
  }
  async setEffort(): Promise<'restart'> {
    return 'restart';
  }
  async setPermissionMode(): Promise<'restart'> {
    return 'restart';
  }

  canRestart(): boolean {
    return this.takesKeys && !this.turnOpen && !this.works() && this.signal.state !== 'blocked' && !this.known.task_count && (this.menuIsOurs || (this.line.state === 'empty' && this.line.free)) && !this.justTyped();
  }

  async interrupt(): Promise<string[]> {
    this.interrupting = true;
    this.confirmed();
    const until = async (ms: number, test: () => boolean) => {
      for (const end = Date.now() + ms; !this.exited && !test() && Date.now() < end; ) await new Promise((r) => setTimeout(r, 25));
    };
    // A prompt that has just been typed is agy's a moment later: only then can Esc end it.
    const typed = this.command ? undefined : this.outbox.find((o) => o.typed);
    const waits = () => !!typed && this.outbox.includes(typed);
    if (!this.busy) await until(1_000, () => !waits());
    const { free } = this.line;
    // Esc may close a menu first. Twice at once it would open one.
    for (let i = 0; i < 3 && this.busy && !this.exited; i++) {
      const pressed = Date.now();
      this.pty.write('\x1b');
      const over = () => this.signal.at >= pressed && ['idle', 'done'].includes(this.signal.state);
      await until(1_500, over);
      if (!over()) continue;
      this.readLog();
      this.busy = false;
    }
    const unread = this.outbox.filter((o) => !o.prompt);
    if (waits()) {
      this.late.push({ text: typed!.text, at: Date.now() });
      if (free) this.clearLine(typed!);
      else {
        // It stands between words of the user's, who decides about both: sent again, the chat could read it twice.
        unread.splice(0, unread.length, ...unread.filter((o) => o !== typed));
        this.item({ type: 'error', text: LEFT_IN_LINE });
      }
    }
    this.outbox.length = 0;
    this.command = null;
    this.releaseKeys();
    this.interrupting = false;
    this.line.turnEnded(true);
    // Still at work, e.g. on a question that Esc does not close: the engine ends the CLI then.
    if (this.turnOpen && !this.busy) this.endTurn();
    return unread.map((o) => o.text);
  }

  /* ---------- the line: the user's keys, and the app's messages ---------- */

  protected onKeys(keys: string): void {
    this.menuIsOurs = false; // the user is in it
    if (this.busy && (keys === '\x1b' || keys === '\x03')) this.escaped = true;
  }

  protected blocked(): string | null {
    if (this.signal.state === 'blocked' || this.justTyped()) return '';
    if (this.menuIsOurs && !this.line.free) {
      this.menuIsOurs = false;
      this.pty.write('\x1b'); // what a command of the app's opened, if it did
      this.line.ran();
      return '';
    }
    const { state } = this.line;
    return state === 'empty' ? null : state === 'menu' ? MENU_OPEN : HALF_TYPED;
  }

  protected async type(out: Out): Promise<void> {
    out.typed = true;
    this.held = '';
    this.line.appRows = out.text.split('\n').length;
    for (const image of out.images) {
      const file = path.join(this.options.dir, `${randomUUID()}.${image.mimeType.split('/')[1]}`);
      writeFileSync(file, Buffer.from(image.data, 'base64'), { mode: 0o600 });
      this.pty.write(paste(file.replaceAll(' ', '\\ '))); // it takes the path of an image for the image
      await new Promise((r) => setTimeout(r, 500));
    }
    const command = !!slashName(out.text);
    this.pty.write(paste(command ? out.text.trim() : typedText(out.text)));
    await new Promise((r) => setTimeout(r, 60));
    if (this.exited || !this.outbox.includes(out)) return this.releaseKeys();
    const during = this.works();
    this.pty.write(during && !command && !this.options.sendsAtOnce ? '\x1bm' : '\r');
    if (command) this.command = { at: Date.now() };
    this.after(1_000, () => {
      if (this.outbox[0] === out && !this.command) this.line.appText = true;
      this.releaseKeys();
    });
    // During a turn the model reads it at its next step, whenever that is.
    if (!during) this.confirm(out, CONFIRM_MS, NOT_TAKEN);
  }

  // Deletes a message of the app's, which stands alone in the line.
  private clearLine(out: Out): void {
    this.pty.write('\x15'.repeat(2 * typedText(out.text).split('\n').length + 2));
    this.line.took();
  }

  // agy took a message: one the app typed, the user's, or what the user's command asked for.
  private took(prompt: string, images: number): void {
    const text = squash(prompt);
    const out = this.outbox[0];
    const isOut = !!out?.typed && (!!this.command || text.includes(squash(out.text)));
    if (isOut) {
      if (out.stuck) this.line.entered(); // the user sent it
      this.outbox.shift();
      this.command = null;
      this.confirmed();
      this.line.took();
      this.setWaits(null);
      if (images < out.images.length) this.item({ type: 'error', text: 'agy did not take the image of this message, only its text. Paste the path of the image on its screen instead.' });
    } else {
      // Only an Enter in the window makes it the user's word: what a chat runs could write to the log too.
      const byUser = this.line.entered();
      this.late = this.late.filter((l) => Date.now() - l.at < LATE_MS);
      const late = this.late.findIndex((l) => !byUser && text.includes(squash(l.text)));
      // The engine has this one back, and sends it again.
      if (late >= 0) return void this.late.splice(late, 1);
      this.began(byUser ? prompt.trim() : null);
    }
    if (this.busy) this.sentDuring = true;
    else this.begins();
    this.final = false;
    this.releaseKeys();
    this.setState('working');
    this.pump();
  }

  // A turn the engine did not start, or a word of the user in one that runs.
  private began(text: string | null): void {
    const opens = !this.turnOpen;
    if (opens) this.openTurn();
    if (opens || text !== null) this.emit({ type: 'typed', text });
  }

  // agy is at work on a new prompt.
  private begins(): void {
    this.busy = true;
    this.escaped = this.final = false;
    this.failed = null;
    this.workAt = Date.now();
    this.calls = [];
    this.setState('working');
  }

  private works(): boolean {
    return this.busy || this.signal.state === 'working';
  }

  /* ---------- what agy says of itself ---------- */

  private readSignals(data: string): void {
    const text = this.signalRest + data;
    let end = 0;
    for (const m of text.matchAll(SIGNAL)) {
      end = m.index + m[0].length;
      const fields = Object.fromEntries(m[1]!.split(':').map((f) => [f.slice(0, f.indexOf('=')), f.slice(f.indexOf('=') + 1)]));
      this.onSignal(String(fields.state), String(fields.kind ?? ''), Buffer.from(String(fields.msg ?? ''), 'base64').toString('utf8'));
    }
    this.signalRest = /\x1b(?:\](?:7(?:5(?:0(?:1(?:;[^\x07\x1b]{0,100000}\x1b?)?)?)?)?)?)?$/.exec(text.slice(end))?.[0] ?? '';
  }

  private onSignal(state: string, kind: string, msg: string): void {
    if (!['working', 'blocked', 'done', 'idle'].includes(state)) return;
    // What it did before it said so. A new chat's session is in state.json first.
    if (!this.sessionId) this.readState();
    this.readLog();
    this.signal = { state, kind, at: Date.now() };
    if (state === 'working') this.workedAt = this.signal.at;
    if (state === 'blocked') return this.onBlocked(kind, plain(msg).replace(/\s+/g, ' ').trim().slice(0, 200));
    this.waitsFor(null);
    if (!this.ready && state === 'idle') void this.started();
    this.settle();
    this.pump();
  }

  private onBlocked(kind: string, what: string): void {
    if (!this.ready) {
      const { at } = this.signal;
      const ask = (why: string) => {
        if (this.signal.at !== at) return;
        this.held = null; // from here on the user sees what the keys answer
        this.waitsFor(why);
      };
      if (kind === 'auth') this.after(SIGN_IN_MS, () => ask(SIGN_IN));
      else ask(TRUST);
      return;
    }
    const ends = /[.?!…]$/.test(what) ? '' : '.';
    if (kind === 'question') this.waitsFor(`It asks you: ${what}${ends} Answer on its screen.`);
    else if (kind === 'auth') this.waitsFor(SIGN_IN);
    else this.waitsFor(`It asks for your permission: ${what.replace(/^Approve /, '')}${ends} Answer on its screen.`);
  }

  // What agy waits for goes before what a message of the app waits for.
  private waitsFor(why: string | null): void {
    if (this.asks === why) return;
    this.asks = why;
    super.setWaits(why);
  }

  protected override setWaits(why: string | null): void {
    if (!this.asks) super.setWaits(why);
  }

  // Past its first questions. The MCP servers start with the first message, too late for the first turn, or when the /mcp
  // panel opens: the app opens it, and closes it again.
  private async started(): Promise<void> {
    if (this.starting) return;
    this.starting = true;
    this.ready = true;
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    this.held ??= '';
    if (this.options.sessionId) await wait(300); // it draws what was said before
    this.pty.write(paste('/mcp'));
    await wait(60);
    this.pty.write('\r');
    const listed = path.join(this.options.dir, 'listed');
    for (const end = Date.now() + TOOLS_MS; !existsSync(listed) && Date.now() < end && !this.exited; ) await wait(50);
    await wait(150);
    if (this.exited) return;
    this.pty.write('\x1b');
    if (!existsSync(listed)) this.item({ type: 'error', text: NO_TOOLS });
    await wait(200);
    this.takesKeys = true;
    this.releaseKeys();
    this.pump();
  }

  private notStarted(): void {
    if (this.ready) return;
    if (!this.asks && !this.signal.state) {
      this.held = null;
      super.setWaits(this.known.agent_state === 'idle' ? NO_SIGNAL : ASKS_FIRST);
    }
    this.after(2_000, () => this.notStarted());
  }

  private readState(): void {
    let text: string;
    try {
      text = readFileSync(path.join(this.options.dir, 'state.json'), 'utf8');
    } catch {
      return; // not written yet
    }
    if (text === this.knownText) return;
    this.knownText = text;
    const now = parseLine(text);
    if (!now) return;
    this.known = now;
    const id = typeof now.conversation_id === 'string' ? now.conversation_id : '';
    if (/^[\w-]+$/.test(id) && id !== this.sessionId) this.follow(id, 0);
    if (this.byUser()) this.settings(now);
    this.onQuota((now.quota ?? {}) as Json);
  }

  private logOf(id: string): string {
    return path.join(this.options.brain, id, '.system_generated/logs/transcript_full.jsonl');
  }

  // A new chat has no session before its first prompt. /clear starts another one, and /resume goes to one that was there.
  private follow(id: string, from: number): void {
    const first = !this.sessionId;
    this.tail?.close();
    this.tail = new Tail(this.logOf(id), from, () => this.readLog());
    this.since = first ? 0 : Date.now() - 5_000;
    this.sessionId = id;
    if (!first) this.line.ran();
    this.emit({ type: 'session', sessionId: id });
  }

  // The user pressed a key just now, so what changes is the user's choice.
  private byUser(): boolean {
    return this.takesKeys && Date.now() - this.line.lastKey < CHOICE_MS;
  }

  // Tells the engine what the user changed on the screen: what differs from what agy said before, or from what it was told to
  // start with. Also at a turn's end: agy takes another model, without a word, when it does not know the one it is given.
  private settings(now: Json): void {
    const effort = String(now.model?.effort ?? '');
    const name = String(now.model?.display_name ?? now.model?.id ?? '');
    const model = effort && name.toLowerCase().endsWith(` (${effort})`) ? name.slice(0, -effort.length - 3) : name; // "Gemini Neon (Low)"
    const { options } = this;
    const was = this.shown ?? { model: options.model ?? model, effort: options.effort ?? effort, mode: options.permissionMode === 'auto' ? 'auto' : 'default' };
    this.shown = { model, effort, mode: String(now.cycle_mode ?? 'default') };
    const changed = {
      ...(model && model !== was.model ? { model: { id: model, label: model } } : {}),
      ...(effort && effort !== was.effort ? { effort: effort as Effort } : {}),
      ...this.modeChange(was.mode, this.shown.mode),
    };
    if (changed.model || changed.effort) this.line.ran();
    if (Object.keys(changed).length) this.emit({ type: 'settings', ...changed });
  }

  private modeChange(was: string, now: string): { permissionMode?: PermissionMode } {
    if (now === was || now === 'plan') return {};
    if (now === 'accept-edits') {
      // Between the two that the map knows. Shift+Tab also passes it on the way to auto.
      this.after(CHOICE_MS, () => void (this.shown?.mode === now && this.item({ type: 'note', text: ACCEPTS_EDITS })));
      return this.choose('manual');
    }
    // Asking less is the user's choice: a key of the user's comes before it.
    return now === 'auto' ? (this.byUser() ? this.choose('auto') : {}) : this.choose('manual');
  }

  private choose(mode: PermissionMode): { permissionMode?: PermissionMode } {
    if (mode === this.chosen) return {};
    this.chosen = mode;
    return { permissionMode: mode };
  }

  private onQuota(quota: Json): void {
    const window = (w: Json | undefined): LimitWindow | null => {
      const left = num(w?.remaining_fraction);
      return left === null ? null : { usedPct: Math.round((1 - left) * 100), resetsAt: typeof w!.reset_time === 'string' ? w!.reset_time : null };
    };
    const [fiveHour, weekly] = [window(quota['gemini-5h']), window(quota['gemini-weekly'])];
    const now = JSON.stringify([fiveHour, weekly]);
    if ((!fiveHour && !weekly) || now === this.limits) return;
    this.limits = now;
    this.emit({ type: 'limits', fiveHour, weekly });
  }

  /* ---------- the log ---------- */

  private readLog(): void {
    this.lines.push(...(this.tail?.read() ?? []));
    if (this.reading) return; // what a line led to asks for more: they follow in order
    this.reading = true;
    for (let line = this.lines.shift(); line; line = this.lines.shift()) {
      try {
        if (Date.parse(String(line.created_at)) >= this.since || !this.since) this.onLine(line);
      } catch {
        // A line this adapter does not understand must never reach the engine as an exception.
      }
    }
    this.reading = false;
  }

  private onLine(l: Json): void {
    switch (l.type) {
      case 'USER_INPUT': {
        // agy puts the time, changed settings and the like behind the words.
        const text = String(l.content ?? '');
        const words = /<USER_REQUEST>\n?([\s\S]*)\n?<\/USER_REQUEST>/.exec(text)?.[1] ?? text;
        return this.took(words, Array.isArray(l.media) ? l.media.length : 0);
      }
      case 'PLANNER_RESPONSE':
        return this.onModel(l);
      case 'GENERIC':
        return this.onResult(l);
    }
  }

  private onModel(l: Json): void {
    if (this.signal.state === 'blocked' && this.ready && Date.parse(String(l.created_at)) > this.signal.at) this.unblocked(); // it goes on
    if (!this.busy && this.workedAt > this.endedAt) {
      // Without a prompt before it, agy goes on by itself: a command in the background ended, for example.
      this.began(null);
      this.begins();
    }
    const add = (a: number | null, b: unknown) => (num(b) === null ? a : (a ?? 0) + (b as number));
    this.spent = { input: add(this.spent.input, l.input_tokens), cached: add(this.spent.cached, l.cache_read_tokens), output: add(this.spent.output, l.output_tokens) };
    this.failed = l.status === 'ERROR' ? String(l.error ?? 'The turn ended with an error.') : null; // agy tries again by itself at first
    if (this.failed) return;
    if (!this.outbox.some((o) => o.prompt)) this.emit({ type: 'works' });
    if (l.thinking) this.item({ type: 'thinking', text: String(l.thinking) });
    if (String(l.content ?? '').trim()) {
      this.item({ type: 'assistant_text', text: String(l.content) });
      this.lastTexts = this.textOpen ? [...this.lastTexts, String(l.content)] : [String(l.content)];
      this.textOpen = true;
    }
    const calls = (Array.isArray(l.tool_calls) ? l.tool_calls : []) as Json[];
    calls.forEach((c, i) => {
      const call = { callId: `${this.sessionId}-${l.step_index}-${i}`, name: this.toolName(c), args: (c.args ?? {}) as Json };
      this.calls.push(call);
      if (call.name !== `mcp__${this.options.server}__tell`) {
        if (this.sentDuring && this.textOpen) this.kept.push(...this.lastTexts.splice(0));
        this.textOpen = false;
      }
      this.item({ type: 'tool_call', callId: call.callId, name: call.name, input: call.args, subagentOf: null });
    });
    this.final = !calls.length;
    this.settle();
  }

  // The app's own tools read alike in every chat: mcp__<server>__<tool>.
  private toolName(call: Json): string {
    const own = serverIn(this.options.server);
    const server = (name: unknown) => (name === own ? this.options.server : name);
    if (call.name === 'call_mcp_tool') return `mcp__${server(call.args?.ServerName)}__${call.args?.ToolName}`;
    return String(call.name).startsWith(`mcp_${own}_`) ? `mcp__${this.options.server}__${String(call.name).slice(own.length + 5)}` : String(call.name);
  }

  // The log does not say which call a result is of: they come in the order of the calls.
  private onResult(l: Json): void {
    const call = this.calls.shift();
    if (!call) return;
    const text = String(l.content ?? '').replace(/^(?:(?:Created|Completed) At:?[^\n]*\n)+/, '');
    const ok = l.status !== 'ERROR' && l.status !== 'CANCELED' && !l.exit_code;
    const said = l.status === 'ERROR' ? String(l.error ?? text) : text;
    const { Path: file, Edits: edits, Target: target, Replacement: replacement, Content: content } = call.args;
    const changes = Array.isArray(edits) ? edits : typeof target === 'string' ? [{ Target: target, Replacement: replacement }] : [];
    const diffs = !ok || typeof file !== 'string' ? [] : typeof content === 'string' ? (call.args.Overwrite ? [] : [lineDiff(file, null, content)]) : changes.map((c: Json) => lineDiff(file, String(c.Target ?? ''), String(c.Replacement ?? '')));
    this.item({ type: 'tool_result', callId: call.callId, ok, text: said || (l.status === 'RUNNING' ? 'It runs on in the background.' : ''), ...(diffs.length ? { diffs } : {}) });
  }

  /* ---------- the turn ---------- */

  private openTurn(): void {
    this.turnOpen = true;
    this.kept = [];
    this.lastTexts = [];
    this.textOpen = this.sentDuring = false;
    this.spent = { input: null, cached: null, output: null };
  }

  // Is the prompt done? agy's signal says so, and the log has the model's last word. After Esc the log may have nothing.
  private settle(): void {
    if (!this.busy || this.interrupting || ['working', 'blocked'].includes(this.signal.state)) return;
    const now = Date.now();
    if (this.signal.at < this.workAt && now - this.workAt < LAG_MS) return; // it said this before the prompt
    if (this.final) return this.cliDone();
    if (this.escaped && this.signal.state === 'idle') return this.cliDone(INTERRUPTED);
    if (this.known.agent_state !== 'idle' || now - Math.max(this.signal.at, this.workAt) < (this.failed ? LAG_MS : LOST_MS)) return;
    this.cliDone(this.failed ?? undefined);
  }

  private cliDone(error?: string): void {
    this.busy = false;
    this.endedAt = Date.now();
    this.calls = [];
    const stopped = error === INTERRUPTED;
    const out = this.outbox[0];
    const { free } = this.line;
    this.line.turnEnded(stopped);
    const waits = !!out?.typed;
    // Esc put it back into the line. Alone there, the app takes it out, and the engine keeps it for the next turn.
    if (waits && stopped && free) this.clearLine(out);
    else if (waits && !out.stuck) this.confirm(out, CONFIRM_MS, NOT_TAKEN); // it runs now, or stands next to words of the user's
    // What the app has typed, or types once the line is free, belongs to this turn too.
    if (out && (!stopped || (waits && !free))) {
      if (error) this.item({ type: stopped ? 'note' : 'error', text: error });
      this.sentDuring = true;
      return this.pump();
    }
    if (this.turnOpen) this.endTurn(error);
  }

  private endTurn(error?: string): void {
    this.outbox.length = 0;
    this.command = null;
    this.confirmed();
    this.setWaits(null);
    this.turnOpen = false;
    this.readState();
    if (this.knownText && Date.now() - this.startedAt > SETTLED_MS) this.settings(this.known);
    if (error) this.item({ type: error === INTERRUPTED ? 'note' : 'error', text: error });
    // Before turn_end, so the core knows the chat is at its limit when the turn ends.
    if (error && /quota|rate.?limit|resource.?exhausted|429|limit remaining/i.test(error)) {
      const used = Object.entries((this.known.quota ?? {}) as Record<string, Json>).filter(([name, w]) => name.startsWith('gemini-') && w?.remaining_fraction === 0);
      this.emit({ type: 'account_limit', resetsAt: used.map(([, w]) => String(w.reset_time ?? '')).sort().at(-1) || null });
    }
    const texts = [...this.kept, ...this.lastTexts];
    const earlier = this.sentDuring ? texts.slice(0, -1).join('\n\n') : '';
    const context = (this.known.context_window ?? {}) as Json;
    const current = context.current_usage as Json | null;
    this.emit({
      type: 'turn_end',
      resultText: texts.at(-1) ?? '',
      ...(earlier ? { earlierText: earlier } : {}),
      ...(error ? { error } : {}),
      usage: {
        inputTokens: this.spent.input,
        outputTokens: this.spent.output,
        cacheReadTokens: this.spent.cached,
        costUsd: null, // agy reports tokens, not money
        contextTokens: current ? (num(current.input_tokens) ?? 0) + (num(current.cache_read_input_tokens) ?? 0) + (num(current.output_tokens) ?? 0) : null,
        contextWindow: num(context.context_window_size),
      },
    });
    if (!this.turnOpen) this.setState('idle'); // a listener may already have started the next prompt
  }

  // A slash command of the app that agy ran by itself, without the model.
  private commandDone(): void {
    this.command = null;
    this.outbox.shift();
    this.line.opened();
    this.menuIsOurs = true;
    const text = 'It ran on its screen: what it says is there.';
    this.item({ type: 'assistant_text', text });
    this.lastTexts = [text];
    this.cliDone();
  }

  // Four times a second: state.json, and what a change there or the time decides.
  private look(): void {
    this.readState();
    this.readLog();
    // A question that only a command printed: agy itself has nothing open.
    if (this.ready && this.signal.state === 'blocked' && !this.calls.length && this.known.agent_state === 'idle' && Date.now() - this.signal.at > 2_000) this.unblocked();
    if (this.command && !this.works() && Date.now() - this.command.at > LAG_MS) this.commandDone();
    this.settle();
  }

  private unblocked(): void {
    this.signal = { state: this.busy ? 'working' : 'idle', kind: '', at: Date.now() };
    this.waitsFor(null);
    this.pump();
  }

  protected onEnd(): void {
    this.readState();
    this.readLog();
    clearInterval(this.lookTimer);
    this.tail?.close();
    this.options.onExit();
  }
}

// The text as it goes into the line. At its start "/" and "!" mean something, and at its end "\" and "@name" take the Enter.
function typedText(text: string): string {
  const safe = plain(text).replace(/\r\n?/g, '\n');
  return `${/^[/!?]/.test(safe) ? ' ' : ''}${safe}${/\\$|(^|\s)@\S*$/.test(safe) ? ' ' : ''}`;
}
