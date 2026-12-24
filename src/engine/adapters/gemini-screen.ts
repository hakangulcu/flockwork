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
//   step, and a command that runs then goes on in the background. On an idle chat Alt+M sends too, also a command.
// - An open permission takes Enter for "Yes": it can open at any moment, between a look and a key. So the app never presses
//   Enter. Alt+M does nothing in an open menu.
// - A paste arrives as it was, only without zero-width signs. Nothing takes an attached image out of the line again.
// - Esc ends the turn. What had not reached the model goes back into the line.
// - Nothing tells that a menu is open, and there is no place for a draft: the app types only into a line that the user's keys
//   left empty (gemini-line.ts).

import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { IPty } from 'node-pty';
import type { Effort, LimitWindow, PermissionMode } from '../../shared/protocol.js';
import { ASKS_FIRST, BACKGROUND, CliScreen, INTERRUPTED, TRUST, Tail, paste, plain, sizeOf, squash, type Out } from './cli-screen.js';
import { parseLine, slashName } from './common.js';
import { GeminiAgents, SILENT_MS } from './gemini-agents.js';
import type { FolderTrust } from './folder-question.js';
import { AgyChoice } from './gemini-choice.js';
import { ownLimitOf, usedPct } from './gemini-common.js';
import { AgyLine } from './gemini-line.js';
import { callsIn, logOf, resultOf, type Call } from './gemini-log.js';
import type { AsksTrust, StartAsks } from './start-screen.js';
import type { ChatAtRest, ChatProcess, PromptImage } from './types.js';
import { AGY_LOG_LINES, TurnLines, failedOn } from './unreadable.js';

type Json = Record<string, any>;

export const AGY_SCREEN_ENV = { AGY_CLI_OSC7501: 'on', COLORTERM: 'truecolor' };

const START_MS = 8_000; // an agy that has not started by then asks something first
const SIGN_IN_MS = 1_500; // it says "sign in" at every start, until it has read who is signed in
const TOOLS_MS = 6_000; // the app's tools are there within this
const CONFIRM_MS = 8_000; // agy takes a message the app typed within this
const LAG_MS = 1_500; // its state and the log agree within this
const LOST_MS = 3_000; // a turn that agy says is over, and whose log has no end
const FALSE_MS = 2_000; // a state that only a command printed
const READ_MS = 1_500; // the question about the folder is read from its screen within this
const HOLD_MS = 3_000; // after an answer of the user's at the start, agy goes on within this; one about the folder it has taken by then
const ESC_MS = 6_000; // a turn ends within this after an Esc
const SEND = '\x1bm'; // Alt+M
const SIGNAL = /\x1b\]7501;([^\x07\x1b]*)(?:\x07|\x1b\\)/g;

const SIGN_IN = 'agy asks you to sign in: do it in its terminal.';
const NO_SIGNAL = 'agy runs, but does not tell the app what it does. Choose "No screen" for Gemini chats in Settings.';
const NO_TOOLS = 'The app\'s tools did not start in this chat, so it cannot reach other chats. Stop it and start it again; in its terminal, /mcp shows why.';
const HALF_TYPED = 'A message waits: something may be half typed in its terminal. Send it, or delete it: press End, then hold Ctrl+U.';
const MENU_OPEN = 'A message waits: a menu may be open in its terminal. Esc closes it.';
const NOT_TAKEN = 'The app typed a message in its terminal, and agy did not take it. Look there: press Enter if it still stands in the line, or press End and hold Ctrl+U to delete it, and the app types it again.';
const LEFT_IN_LINE = 'A message of the app stands in the line in its terminal, next to words of yours: the chat has not read it. Send it or delete it there.';
const NO_REPORT = '(The app: a subagent that this chat waited for ended without a report.)';
const NO_RESULT = '(The app: a command that this chat started runs on, or ended without a word.)';
const ACCEPTS_EDITS = 'On its screen it edits files without asking now (accept-edits). The map has no name for that and says "Ask first"; the chat starts with that the next time.';

const num = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);

export interface GeminiScreenOptions {
  pty: IPty;
  sessionId: string | null; // the one it continues
  brain: string; // where agy keeps its sessions
  dir: string; // the chat's own folder, see gemini-config.ts
  server: string; // the name of the app's MCP server
  modelId: string; // that it was started with
  model: string | null; // its name, as agy shows it; null: not known
  effort: Effort | null; // the level it starts with; null: the model's own
  permissionMode: PermissionMode;
  stopGraceMs: number;
  answersChat?: () => boolean; // see StartOptions
  folderTrust?: () => FolderTrust | null; // the same
  onExit: () => void;
}

export class GeminiScreen extends CliScreen implements ChatProcess {
  readonly provider = 'gemini' as const;
  protected readonly cli = 'agy';
  protected readonly line: AgyLine;
  private readonly lookTimer: NodeJS.Timeout;

  private signal = { state: '', kind: '', at: 0 };
  private signalRest = ''; // the start of a signal whose end follows
  private starting = false;
  private asking: string | null = null; // what agy itself waits for
  private known: Json = {}; // state.json
  private knownText = '';
  private sessionId = '';
  private tail: Tail | null = null;
  private since = 0; // older lines of the log are of before
  private readonly lines: Json[] = []; // of the log, not handled yet
  private reading = false;
  private readonly turnLines = new TurnLines(AGY_LOG_LINES);

  private turnOpen = false; // the engine's turn: from prompt() or 'typed' to its one turn_end
  private workAt = 0; // when it took the last prompt
  private workedAt = 0; // when it last said that it works
  private endedAt = 0;
  private escaped = false; // the user pressed Esc or Ctrl+C in this prompt
  private final = false; // the model's last word called no tool
  private failed: string | null = null; // the model's last step ended with this
  private calls: Call[] = []; // without a result yet
  // While agents of its own work, agy is idle, and goes on by itself with what each reports: the turn is not over before the
  // last, as without a screen.
  private readonly agents: GeminiAgents;
  // Its commands that went to the background, by the task id in their result. agy goes on by itself with a message of that task
  // when one ends. A turn that another chat waits for is not over before that: "I wait for the tests" is no answer.
  private readonly tasks = new Set<string>();
  private taskSeen = 0; // when agy last counted a task of its own, since the newest of them began
  private lineAt = 0; // when its log last grew
  private ran = false; // agy or one of its subagents was at work at the last look
  // As in gemini.ts: the last texts with no tool call between them, and those from before a message that came during the turn.
  private lastTexts: string[] = [];
  private textOpen = false;
  private kept: string[] = [];
  private sentDuring = false;
  private spent = { input: null as number | null, cached: null as number | null, output: null as number | null };
  private readonly attached = new Set<string>(); // images that stand in the line
  private unsent: Out | null = null; // a question opened while the app typed it: it may stand in the line
  private menuIsOurs = false; // a command of the app's may have opened one
  private limits = '';
  private readonly choice: AgyChoice;
  private model: string; // the one that the engine knows of
  private saidEdits = false;
  private permitted = false; // it asked for a permission: the app cannot see whether the answer counts for all of the conversation
  private keysFrom = Infinity; // since when the user's keys are for the chat, and not for what it asks first

  // The user pressed Enter at the question about the folder: what he types from then on waits until agy has started. late:
  // agy had its time to take that answer.
  private answered: { late: boolean } | null = null;
  private early = ''; // what he typed so, when the keyboard went back to him before that: it goes into the line first

  constructor(private readonly options: GeminiScreenOptions) {
    super(options.pty, options.stopGraceMs, options.folderTrust);
    this.agents = new GeminiAgents(options.brain, options.server, (item) => this.item(item), (line) => this.unreadable(line), () => this.alive(), (by) => this.emit({ type: 'used', by }));
    this.model = options.modelId;
    this.choice = new AgyChoice({ model: options.model, effort: options.effort, mode: options.permissionMode });
    this.line = new AgyLine(() => {
      if (!this.ready && this.asking) return this.asking === TRUST ? 'menu' : 'question'; // a sign-in takes a text
      if (this.signal.state === 'blocked' || this.known.tool_confirmation_pending) return this.calls.some((c) => c.name === 'ask_question') ? 'question' : 'menu';
      return this.works() && !this.agentsWork() ? 'busy' : null;
    });
    this.held = ''; // a key before it has started would answer what it asks first, unseen
    this.screen.onData((data) => this.readSignals(data));
    this.emit({ type: 'image_input', supported: true });
    if (options.sessionId) this.follow(options.sessionId, sizeOf(logOf(options.brain, options.sessionId)));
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
  async setPermissionMode(mode: PermissionMode): Promise<'restart'> {
    this.choice.chosen(mode);
    return 'restart';
  }

  get runsIn(): PermissionMode {
    return this.choice.runsIn;
  }

  canRestart(): boolean {
    return this.takesKeys && !this.turnOpen && !this.works() && !this.asks() && !this.known.task_count && (this.menuIsOurs || (this.line.state === 'empty' && this.line.free)) && !this.justTyped();
  }

  restartNeeds(): string | null {
    if (!this.takesKeys || this.turnOpen || this.works() || this.asks()) return null;
    if (this.known.task_count) return BACKGROUND;
    return this.menuIsOurs || (this.line.state === 'empty' && this.line.free) ? null : 'Something may be half typed in its terminal, or a menu is open. Close it with Esc, or press End and hold Ctrl+U.';
  }

  canSleep({ permissionMode, scheduled }: ChatAtRest): boolean {
    if (this.permitted || (this.known.cycle_mode ?? 'default') !== (permissionMode === 'auto' ? 'auto' : 'default')) return false;
    return this.canRestart() && !this.agents.busy && this.known.agent_state === 'idle' && !scheduled();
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
    if (this.agentsWork()) this.busy = false; // Esc reaches none of them, and a second one would open a menu (1.6.1)
    // Esc may close a question or a menu first. Twice at once it would open one, and agy can be slow: so it is pressed again
    // only if something else may have been open.
    const from = Date.now();
    for (let i = 0; i < 3 && this.busy && !this.exited && Date.now() - from < ESC_MS; i++) {
      const asked = this.asks();
      const other = asked || this.menuIsOurs || !this.line.free || this.line.state !== 'empty';
      const pressed = Date.now();
      this.pty.write('\x1b');
      const over = () => this.signal.at >= pressed && ['idle', 'done'].includes(this.signal.state);
      await until(1_500, over);
      await until(from + ESC_MS - Date.now(), () => over() || (asked ? !this.asks() : other));
      if (!over()) continue;
      this.readLog();
      this.busy = false;
    }
    const unread = this.outbox.filter((o) => !o.prompt);
    if (waits()) {
      if (free) {
        this.late.push({ text: typed!.text, at: Date.now() });
        this.clearLine(typed!);
      } else {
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
    this.turnLines.begins(); // what it was stopped in need not have a reply
    // Still at work, e.g. on a question that Esc does not close: the engine ends the CLI then.
    if (this.turnOpen && !this.busy) this.endTurn();
    return unread.map((o) => o.text);
  }

  /* ---------- the line: the user's keys, and the app's messages ---------- */

  protected onKeys(keys: string): void {
    this.menuIsOurs = false; // the user is in it
    if (this.busy && !this.agentsWork() && (keys === '\x1b' || keys === '\x03')) this.escaped = true;
    // It answered what agy asks first, perhaps: what follows is for the line.
    if (!this.ready && this.asking && keys.endsWith('\r')) {
      this.held = '';
      if (this.asking === TRUST) return this.answersTrust();
      const { signal } = this;
      this.after(HOLD_MS, () => this.signal === signal && this.releaseKeys());
    }
  }

  // Its screen says whether agy took the answer. While the question is gone, nothing there takes a key. When that cannot be
  // read, he gets the keyboard back as after any other answer.
  private answersTrust(): void {
    const answer = { late: false };
    this.answered = answer;
    this.start.after(HOLD_MS, () => {
      answer.late = true;
      if (this.answered === answer && (this.start.trust || !this.start.trustSeen)) this.handBack();
    });
  }

  // He sees what the next keys answer. What he typed before was for the line.
  private handBack(): void {
    this.answered = null;
    this.early += this.held ?? '';
    this.held = null;
  }

  // agy's signal and what it says of itself must both have nothing open: a command's output could print the one.
  protected asks(): boolean {
    this.readState();
    const { agent_state: state, tool_confirmation_pending: pending } = this.known;
    return this.signal.state === 'blocked' || !!pending || !state || ['authenticating', 'initializing'].includes(state) || this.calls.some((c) => c.name === 'ask_question');
  }

  protected blocked(): string | null {
    if (this.asks() || this.justTyped()) return '';
    // A command waits for the end of the turn.
    if (this.works() && slashName(this.outbox[0]!.text)) return '';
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
    this.unsent = null;
    this.held = '';
    this.line.appRows = out.text.split('\n').length;
    const gone = () => this.exited || !this.outbox.includes(out);
    const command = !!slashName(out.text);
    const pieces: (() => number)[] = out.images.filter((i) => !this.attached.has(i.data)).map((image) => () => {
      const file = path.join(this.options.dir, `${randomUUID()}.${image.mimeType.split('/')[1]}`);
      writeFileSync(file, Buffer.from(image.data, 'base64'), { mode: 0o600 });
      this.pty.write(paste(file.replaceAll(' ', '\\ '))); // it takes the path of an image for the image
      this.attached.add(image.data);
      return 500;
    });
    pieces.push(() => {
      this.pty.write(paste(command ? out.text.trim() : typedText(out.text)));
      return 60;
    });
    for (const write of pieces) {
      if (!gone() && !this.asks()) await new Promise((r) => setTimeout(r, write()));
    }
    if (gone()) return this.releaseKeys();
    if (this.asks()) {
      // A question has opened: what the app has typed may stand in the line under it.
      this.unsent = out;
      out.stuck = this.line.appText = true;
      this.releaseKeys();
      return this.pump();
    }
    const during = this.works();
    this.pty.write(SEND);
    if (command) this.command = { at: Date.now() };
    this.after(1_000, () => {
      if (this.outbox[0] === out && !this.command) this.line.appText = true;
      this.releaseKeys();
    });
    // During a turn the model reads it at its next step, whenever that is.
    if (!during) this.confirm(out, CONFIRM_MS, NOT_TAKEN);
  }

  // The question is closed: the app takes out of the line what it had typed, and types it again.
  private typeAgain(): void {
    const out = this.unsent;
    if (!out || this.interrupting || this.asks() || this.justTyped()) return;
    if (this.outbox[0] !== out || !out.stuck) this.unsent = null;
    else if (!this.line.free) this.setWaits(NOT_TAKEN);
    else {
      this.unsent = null;
      this.clearLine(out);
      this.pump();
    }
  }

  // Deletes a message of the app's, which stands alone in the line.
  private clearLine(out: Out): void {
    this.pty.write('\x15'.repeat(2 * typedText(out.text).split('\n').length + 2));
    this.line.took();
  }

  // agy took a message: one the app typed, the user's, or what the user's command asked for.
  private took(prompt: string, images: number): void {
    const out = this.outbox[0];
    const isOut = !!out?.typed && (!!this.command || squash(prompt).includes(squash(out.text)));
    this.attached.clear();
    if (!isOut && this.tookLate(prompt)) return;
    if (isOut) {
      if (out.stuck) this.line.entered(prompt); // the user sent it
      this.outbox.shift();
      this.command = null;
      this.confirmed();
      this.line.took();
      this.setWaits(null);
      if (images < out.images.length) this.item({ type: 'error', text: 'agy did not take the image of this message, only its text. Paste the path of the image in its terminal instead.' });
    } else {
      // Only an Enter in the window makes it the user's word: what a chat runs could write to the log too.
      const byUser = this.line.entered(prompt);
      if (!byUser && this.tookLate(prompt, true)) return;
      this.began(byUser ? prompt.trim() : null);
    }
    if (!this.busy) this.begins();
    else {
      this.sentDuring = true;
      this.workAt = Date.now(); // its state says so a moment later, also when it was idle while agents of its own work
    }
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

  private agentsWork(): boolean {
    return this.final && this.signal.state !== 'working' && this.runsOn();
  }

  // Does the turn wait for what works behind its last word?
  private runsOn(): boolean {
    return this.agents.hold(this.sessionId) || this.tasksHold();
  }

  private tasksHold(): boolean {
    if (!this.tasks.size || !this.options.answersChat?.()) return false;
    const now = Date.now();
    if (this.known.task_count > 0) this.taskSeen = now;
    // One that the user ended on the screen may send no message.
    const gone = this.taskSeen > 0 && now - this.taskSeen > LOST_MS;
    return !gone && now - this.lineAt < SILENT_MS;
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
    if (!this.ready || !this.asks()) this.waitsFor(null);
    if (!this.ready && state === 'idle') void this.started();
    this.settle();
    this.pump();
  }

  private onBlocked(kind: string, what: string): void {
    if (!this.ready) {
      const { signal } = this; // two of them can be read in the same millisecond
      const ask = (why: string) => {
        if (this.signal === signal && !this.start.trust) this.asksUser(why);
      };
      if (kind === 'auth') this.start.after(SIGN_IN_MS, () => ask(SIGN_IN));
      else if (this.start.mayAnswer) this.start.after(READ_MS, () => !this.start.trustSeen && ask(TRUST)); // its screen says first whose the answer is, and what the user types after his answer stays
      else ask(TRUST);
      return;
    }
    this.releaseKeys(); // the next ones answer it
    const ends = /[.?!…]$/.test(what) ? '' : '.';
    if (kind === 'question') this.waitsFor(`It asks you: ${what}${ends} Answer in its terminal.`);
    else if (kind === 'auth') this.waitsFor(SIGN_IN);
    else {
      this.permitted = true;
      this.waitsFor(`It asks for your permission: ${what.replace(/^Approve /, '')}${ends} Answer in its terminal.`);
    }
  }

  // What was pressed before goes nowhere; from here on the user sees what the keys answer.
  private asksUser(why: string, trust?: AsksTrust): void {
    this.answered = null;
    this.early = '';
    this.held = null;
    this.waitsFor(why, trust);
  }

  protected onAsks(asks: StartAsks | null): void {
    if (asks?.of === 'cli' && this.answered) this.asksUser(ASKS_FIRST); // agy went on to another question
    else if (asks?.of === 'cli') this.notKnown(ASKS_FIRST);
    else if (asks) {
      // agy's signal can come before its screen is read, and the user can have answered since: then the keys are held again.
      if (this.asking !== TRUST) this.asksUser(TRUST, asks);
      else this.waitsFor(TRUST, asks);
      if (this.answered?.late) this.handBack(); // it stands there again
    } else if (this.start.trust) {
      this.held = ''; // the app answers it, and what is typed now is for the chat
      this.waitsFor(null);
    } else if (this.asking === TRUST && !(this.signal.state === 'blocked' && this.signal.kind !== 'auth')) this.waitsFor(null);
    else if (!this.asking && !this.signal.state) this.setWaits(null);
  }

  protected override asksFirst(): boolean {
    return this.asking !== null;
  }

  // What agy waits for goes before what a message of the app waits for.
  private waitsFor(why: string | null, trust?: AsksTrust): void {
    if (!why && !this.asking) return;
    this.asking = why;
    super.setWaits(why, trust);
  }

  protected override setWaits(why: string | null): void {
    if (!this.asking) super.setWaits(why);
  }

  // Past its first questions. The MCP servers start with the first message, too late for the first turn, or when the /mcp
  // panel opens: the app opens it, and closes it again. A question can open here too, and the user may have typed already.
  private async started(): Promise<void> {
    if (this.starting) return;
    this.starting = true;
    this.nowReady();
    this.keysFrom = Date.now();
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const listed = () => existsSync(path.join(this.options.dir, 'listed'));
    // Any key of the app's could answer a question.
    const closed = async () => {
      while (this.asks() && !this.exited) await wait(50);
      this.held ??= '';
      return !this.exited;
    };
    this.held = this.early + (this.held ?? '');
    this.early = '';
    if (this.options.sessionId) await wait(300); // it draws what was said before
    for (let asked = true; asked && !this.exited; ) {
      await this.untilFree();
      if (this.exited) return;
      this.pty.write(paste('/mcp'));
      await wait(60);
      asked = this.asks();
      if (!asked) this.pty.write(SEND);
      for (const end = Date.now() + TOOLS_MS; !asked && !listed() && Date.now() < end && !this.exited; asked = this.asks()) await wait(50);
      await wait(150);
      if (!(await closed())) return;
      this.pty.write('\x1b');
      await wait(200); // read together with the next key it would be Alt
      if (!(await closed())) return;
      // A question that opened on the way may have left it in the line, next to words of the user's perhaps.
      if (this.line.free) this.pty.write('\x15\x15');
      else this.line.appText = asked;
      asked &&= !listed();
    }
    if (this.exited) return;
    if (!listed()) this.item({ type: 'error', text: NO_TOOLS });
    this.takesKeys = true;
    this.releaseKeys();
    this.pump();
  }

  // Until no question is open and nothing stands in the line. The user's keys wait only while the app types.
  private async untilFree(): Promise<void> {
    for (const since = Date.now(); !this.exited; await new Promise((r) => setTimeout(r, 50))) {
      const asks = this.asks();
      if (!asks && this.line.state === 'empty' && this.line.free && !this.works()) break;
      if (asks && this.signal.state !== 'blocked' && Date.now() - since < START_MS) continue; // state.json comes a moment later
      if (this.held !== null) this.releaseKeys();
      this.setWaits(!this.known.agent_state ? NO_SIGNAL : this.works() ? null : HALF_TYPED);
    }
    this.held ??= '';
    this.setWaits(null);
  }

  private notStarted(): void {
    if (this.ready) return;
    if (!this.start.askedWithin(START_MS)) {
      const why = this.known.agent_state === 'idle' ? NO_SIGNAL : ASKS_FIRST;
      if (this.answered?.late) {
        this.handBack();
        this.asking = null; // that question is gone
        super.setWaits(why);
      } else this.notKnown(why);
    }
    this.after(2_000, () => this.notStarted());
  }

  // It says nothing itself, so the keys go to what may stand there.
  private notKnown(why: string): void {
    if (this.asking || this.signal.state) return;
    this.held = null;
    super.setWaits(why);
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
    this.onQuota((now.quota ?? {}) as Json);
  }

  // A new chat has no session before its first prompt. /clear starts another one, and /resume goes to one that was there.
  private follow(id: string, from: number): void {
    const first = !this.sessionId;
    this.tail?.close();
    this.tail = new Tail(logOf(this.options.brain, id), from, () => this.readLog(), (line) => this.unreadable(line));
    this.since = first ? 0 : Date.now() - 5_000;
    this.sessionId = id;
    this.tasks.clear();
    if (!first) this.line.ran();
    this.emit({ type: 'session', sessionId: id });
  }

  // Tells the engine what the user changed on the screen.
  private settings(): void {
    if (!this.knownText) return;
    const { model: is, cycle_mode: mode } = this.known;
    const effort = String(is?.effort ?? '');
    const name = String(is?.display_name ?? is?.id ?? '');
    const model = effort && name.toLowerCase().endsWith(` (${effort})`) ? name.slice(0, -effort.length - 3) : name; // "Gemini Neon (Low)"
    const { lastKey } = this.line;
    const change = this.choice.see({ model, effort, mode: String(mode ?? 'default') }, lastKey > this.keysFrom ? lastKey : 0);
    if (!change) return;
    if (change.model || change.effort) this.line.ran();
    this.model = change.model?.id ?? this.model;
    if (Object.keys(change).length) this.emit({ type: 'settings', ...change });
    // Shift+Tab also passes it on the way to auto.
    const edits = () => this.known.cycle_mode === 'accept-edits';
    if (!edits()) this.saidEdits = false;
    else this.after(5_000, () => {
      if (!edits() || this.saidEdits) return;
      this.saidEdits = true;
      this.item({ type: 'note', text: ACCEPTS_EDITS });
    });
  }

  private onQuota(quota: Json): void {
    const window = (w: Json | undefined): LimitWindow | null => {
      const left = num(w?.remaining_fraction);
      return left === null ? null : { usedPct: usedPct(left), resetsAt: typeof w!.reset_time === 'string' ? w!.reset_time : null };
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
      } catch (error) {
        // A line this adapter does not understand must never reach the engine as an exception.
        this.unreadable(failedOn(line.type, error));
      }
    }
    this.reading = false;
  }

  private onLine(l: Json): void {
    this.turnLines.got(l);
    this.lineAt = Date.now();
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
      case 'SYSTEM_MESSAGE': {
        const text = String(l.content ?? '');
        const ended = this.tasks.delete(/ sender=([\w/-]+) /.exec(text)?.[1] ?? '');
        if (!this.agents.told(this.sessionId, text) && !(ended && this.busy)) return;
        if (!this.busy) {
          this.began(null);
          this.begins();
        }
        this.final = false; // the model reads the report now
        this.workAt = Date.now();
      }
    }
  }

  private onModel(l: Json): void {
    if (this.signal.state === 'blocked' && this.ready && Date.parse(String(l.created_at)) > this.signal.at) this.corrected('working'); // it goes on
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
      this.turnLines.said();
      this.item({ type: 'assistant_text', text: String(l.content) });
      this.lastTexts = this.textOpen ? [...this.lastTexts, String(l.content)] : [String(l.content)];
      this.textOpen = true;
    }
    const calls = callsIn(l, this.sessionId, this.options.server);
    if (calls.length) this.turnLines.said();
    for (const call of calls) {
      this.calls.push(call);
      if (call.name !== `mcp__${this.options.server}__tell`) {
        if (this.sentDuring && this.textOpen) this.kept.push(...this.lastTexts.splice(0));
        this.textOpen = false;
      }
      this.item({ type: 'tool_call', callId: call.callId, name: call.name, input: call.args, subagentOf: null });
    }
    this.final = !calls.length;
    this.settle();
  }

  // The log does not say which call a result is of: they come in the order of the calls.
  private onResult(l: Json): void {
    const call = this.calls.shift();
    if (!call) return;
    const result = resultOf(call, l);
    this.item(result);
    this.agents.started(this.sessionId, call, result.text);
    const task = l.status === 'RUNNING' && /task id: ([\w/-]+)/.exec(result.text)?.[1];
    if (task) {
      this.tasks.add(task);
      this.taskSeen = 0;
    }
  }

  /* ---------- the turn ---------- */

  private openTurn(): void {
    this.turnOpen = true;
    this.turnLines.begins();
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
    if (this.final && !this.runsOn()) return this.cliDone();
    if (this.escaped && this.signal.state === 'idle') return this.cliDone(INTERRUPTED);
    if (this.final) return;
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
    const gone = this.agents.release(this.sessionId);
    const runs = this.tasks.size > 0 && !!this.options.answersChat?.();
    this.tasks.clear();
    this.command = null;
    this.confirmed();
    this.setWaits(null);
    this.turnOpen = false;
    const odd = this.turnLines.ends();
    if (!error) this.unreadable(...odd);
    this.readState();
    this.settings();
    if (error) this.item({ type: error === INTERRUPTED ? 'note' : 'error', text: error });
    // Before turn_end, so the core knows the chat is at its limit when the turn ends.
    if (error && /quota|rate.?limit|resource.?exhausted|429|limit remaining/i.test(error)) {
      const model = ownLimitOf(this.model);
      const used = Object.entries((this.known.quota ?? {}) as Record<string, Json>).filter(([name, w]) => name.startsWith('gemini-') === !model && w?.remaining_fraction === 0);
      this.emit({ type: 'account_limit', resetsAt: used.map(([, w]) => String(w.reset_time ?? '')).sort().at(-1) || null, ...(model ? { model } : {}) });
    }
    const texts = [...this.kept, ...this.lastTexts];
    const earlier = this.sentDuring ? texts.slice(0, -1).join('\n\n') : '';
    const context = (this.known.context_window ?? {}) as Json;
    const current = context.current_usage as Json | null;
    this.emit({
      type: 'turn_end',
      resultText: [texts.at(-1), gone && !error ? NO_REPORT : '', runs && !error ? NO_RESULT : ''].filter(Boolean).join('\n\n'),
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
    this.turnLines.said();
    this.outbox.shift();
    this.line.opened();
    this.menuIsOurs = true;
    const text = 'It ran in its terminal: what it says is there.';
    this.item({ type: 'assistant_text', text });
    this.lastTexts = [text];
    this.cliDone();
  }

  // Four times a second: state.json, and what a change there or the time decides.
  private look(): void {
    this.readState();
    this.readLog();
    this.agents.look();
    const runs = this.busy || this.agents.running;
    if (this.ran && !runs) this.emit({ type: 'agents_rest' });
    this.ran = runs;
    this.settings();
    // Work or a question that only a command printed: agy itself is idle.
    if (this.ready && ['blocked', 'working'].includes(this.signal.state) && !this.calls.length && this.known.agent_state === 'idle' && Date.now() - this.signal.at > FALSE_MS) this.corrected('idle');
    if (this.ready && this.asking && !this.asks()) this.waitsFor(null);
    this.giveBack();
    this.typeAgain();
    if (this.command && !this.works() && Date.now() - this.command.at > LAG_MS) this.commandDone();
    this.settle();
  }

  private corrected(state: 'working' | 'idle'): void {
    this.signal = { state, kind: '', at: Date.now() };
    this.waitsFor(null);
    this.pump();
  }

  protected onEnd(): void {
    this.readState();
    this.readLog();
    clearInterval(this.lookTimer);
    this.agents.close();
    this.tail?.close();
    this.options.onExit();
  }
}

// The text as it goes into the line. At its start "/" and "!" mean something, and at its end "\" and "@name" take the Enter.
function typedText(text: string): string {
  const safe = plain(text).replace(/\r\n?/g, '\n');
  return `${/^[/!?]/.test(safe) ? ' ' : ''}${safe}${/\\$|(^|\s)@\S*$/.test(safe) ? ' ' : ''}`;
}
