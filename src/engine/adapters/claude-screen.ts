// A Claude chat on a screen of its own: the same interactive `claude` the user knows from the terminal, in a
// pseudo-terminal. The user types into it, and the app types the messages of the map and of other chats.
//
// What the chat does is read from the CLI's hooks (claude-hooks.ts), the transcript it writes and its own entry in
// <config>/sessions, never from what it draws. How the CLI behaves (2.1.352, checked live):
// - UserPromptSubmit comes for every message it took, also during a turn: the model then reads it at the next tool
//   boundary (the transcript gets a "queued_command"), or the CLI runs it right after the turn, with no second
//   UserPromptSubmit.
// - Stop or StopFailure ends a turn. Esc fires no hook: the transcript gets "[Request interrupted by user…]"; before the
//   model's first word it gets nothing, and the prompt goes back into the line. Messages that wait then run at once, as
//   they do after an API error or the account's limit.
// - A question before its start (trust this folder? use this MCP server?) comes before any hook.
// - <config>/sessions/<pid>.json says idle, busy or waiting (a question or a menu is open).
// - A paste of four lines or more, or of some 800 signs, reaches the model in a <pasted_content> tag; line by line it
//   does not. A line that ends in "\" makes Enter a new line. Control signs, zero-width signs and the like are dropped.
// - Ctrl+S puts a draft away, and the CLI brings it back after the next message; not one that starts with "/" or "!".
// - An MCP call that takes over two minutes goes to the background unless CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS says later.
// - Its list of background agents moves the session into a process that outlives it: CLAUDE_CODE_DISABLE_AGENT_VIEW.

import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { closeSync, fstatSync, openSync, readFileSync, readSync, statSync, watch, writeFileSync, type FSWatcher } from 'node:fs';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import type { IPty } from 'node-pty';
import type { Effort, ImageRef, LimitWindow, PermissionMode, SlashCommand, TranscriptItem } from '../../shared/protocol.js';
import { EDIT_TOOLS, QUESTION_TOOL, epochToIso, num, ownPids, parseLine, toQuestions, toolResult, type Json } from './claude-common.js';
import type { HookCall } from './claude-hooks.js';
import { InputLine } from './claude-line.js';
import { EventHub, killTree, slashName, stopProcess } from './common.js';
import { PtyScreen } from './pty-screen.js';
import { TOOL_TIMEOUT_MS, type ChatProcess, type ChatProcessEvent, type PromptImage } from './types.js';

export const SCREEN_ENV = { CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS: String(TOOL_TIMEOUT_MS), CLAUDE_CODE_DISABLE_AGENT_VIEW: '1', COLORTERM: 'truecolor' };

const TYPING_MS = 1_500; // the user pressed a key this recently: the app types nothing
const CONFIRM_MS = 5_000; // the CLI takes a message the app typed within this
const START_MS = 8_000; // a CLI that has not started by then asks something first
const MOUNT_MS = 3_000; // after its first hook, its interface is there by then
const SETTLE_MS = 800; // after a turn: for its last lines in the transcript and its cost
const LATE_MS = 10_000; // a message the app gave up on can still be taken within this
const CHOICE_MS = 2_000; // a key that changes the mode is reported within this
const MENU_MS = 1_000; // a menu that has just opened takes no key yet
const PIECE = /[\s\S]{1,600}(?<!\s)(?!\s)|[\s\S]{1,600}/gu; // of one line: no cut beside a space, which the CLI would drop

const ASKS_FIRST = 'It has not started yet. It may ask something first, such as whether you trust this folder: look at its screen.';
const NO_HOOKS = 'Claude runs, but its hooks do not reach the app: your Claude settings may turn them off. Turn them on, or choose "No screen" for Claude chats in Setup.';
const HALF_TYPED = 'A message waits: something may be half typed on its screen. Send it, or clear the line with Ctrl+C.';
const MENU_OPEN = 'A message waits: a menu is open on its screen. Close it there.';
const NOT_TAKEN = 'The app typed a message on its screen, and Claude did not take it. Look there: press Enter if it still stands in the line, or clear the line with Ctrl+C, and the app types it again.';
const INTERRUPTED = 'You interrupted it on its screen.';

// As the app types it: without colours, and no text can end its own paste.
const plain = (text: string): string => stripVTControlCharacters(text).replaceAll('\x1b', '');
// The same text, whatever the CLI did to its spaces, line ends, accents and the signs nobody sees.
const squash = (text: string): string => plain(text).replace(/\[Image #\d+\]/g, '').normalize('NFC').replace(/[\s\p{C}\p{M}\ufffd]+/gu, '');
const paste = (text: string): string => `\x1b[200~${text}\x1b[201~`;

// The keys that put a text into the line as it is, and send it.
export function typed(text: string): string {
  // A sign that means something at the start of the line does not after a space.
  let safe = plain(text);
  if (/^[!?#]/.test(safe)) safe = ` ${safe}`;
  if (safe.endsWith('\\')) safe += ' ';
  const lines = safe.split(/\r\n|\r|\n/);
  return `${lines.map((l) => (l.match(PIECE) ?? ['']).map(paste).join('')).join('\n')}\r`;
}

const sizeOf = (file: string): number => statSync(file, { throwIfNoEntry: false })?.size ?? 0;

// The new lines of a file that is only ever added to.
class Tail {
  private rest = Buffer.alloc(0);
  private watcher: FSWatcher | null = null;

  constructor(
    readonly file: string,
    private offset: number,
    private readonly onChange: () => void,
  ) {}

  read(): Json[] {
    let fd: number;
    try {
      fd = openSync(this.file, 'r');
    } catch {
      return []; // not made yet
    }
    try {
      this.watcher ??= watch(this.file, () => this.onChange()).on('error', () => {});
      const chunk = Buffer.alloc(Math.max(0, fstatSync(fd).size - this.offset));
      if (!chunk.length) return [];
      const n = readSync(fd, chunk, 0, chunk.length, this.offset);
      this.offset += n;
      const all = Buffer.concat([this.rest, chunk.subarray(0, n)]);
      const end = all.lastIndexOf(10) + 1;
      this.rest = Buffer.from(all.subarray(end));
      return all.subarray(0, end).toString('utf8').split('\n').flatMap((l) => parseLine(l) ?? []);
    } finally {
      closeSync(fd);
    }
  }

  close(): void {
    this.watcher?.close();
  }
}

// A message on its way into the CLI's line. typed: written there, and not confirmed yet.
interface Out {
  text: string;
  images: PromptImage[];
  prompt: boolean; // it starts the turn
  typed: boolean;
  stuck?: boolean; // typed long ago: it goes again once the line is known to be empty
}

export interface ScreenChatOptions {
  pty: IPty;
  sessionId: string;
  resumed: boolean;
  configRoot: string; // the account's ~/.claude
  dir: string; // the chat's own folder for files
  permissionMode: PermissionMode;
  costSoFar: number; // the last total the CLI reported for this session
  stopGraceMs: number;
  saveImage: (mimeType: string, base64: string) => ImageRef | null;
  commands: () => Promise<SlashCommand[]>; // asked once the CLI has started: the user trusts the folder by then
  onExit: () => void;
}

export class ScreenChat implements ChatProcess {
  readonly provider = 'claude' as const;
  readonly screen: PtyScreen;
  private readonly hub = new EventHub();
  private readonly pty: IPty;
  private readonly child: EventEmitter & { pid: number; exitCode: number | null; signalCode: null; stdin: { end(): void } };
  private readonly line: InputLine;
  private state: 'working' | 'needs_permission' | 'idle' = 'idle';
  private ready = false; // its first hook came
  private takesKeys = false; // before that its line takes a text, but loses the Enter
  private exited = false;
  private stopping = false;
  private interrupting = false;
  private sessionId: string;
  private tail: Tail | null = null;
  private readonly lines: Json[] = []; // of the transcript, not handled yet
  private reading = false;

  private turnOpen = false; // the engine's turn: from prompt() or 'typed' to its one turn_end
  private busy = false; // the CLI works on a prompt
  private earlier: string[] = []; // results of this turn from before a message that the CLI ran after them
  private readonly spent = new Map<string, { input: number; cached: number; output: number }>(); // by reply: each of its blocks repeats it
  private lastWords = ''; // the last text of this prompt in the transcript
  private said = ''; // a last text that went out before the transcript had it
  private partial = { id: '', text: '' };
  private ending: { now(): void; written: boolean; cost: boolean; limit: boolean } | null = null; // a turn that waits for its last lines
  private endedAt = 0;
  private idleSeen = 0;
  private escaped = false; // the user pressed Esc or Ctrl+C in this prompt
  private lastPrompt = '';

  private readonly outbox: Out[] = [];
  private unread: string[] = []; // taken during a prompt, and not read by the model yet
  private late: { text: string; at: number }[] = []; // typed, and given up on before the CLI took them
  private left: string[] = []; // while the app stops it: what the model has not read
  private runs: string[] = []; // while the app stops it: what the CLI had waiting and runs now instead
  private command: { at: number } | null = null; // the first of the outbox is a slash command, and runs
  private held: string | null = null; // the user's keys while the app types
  private waits: string | null = null;
  private limitMenu: number | null = null; // the CLI's own question at the account's limit: when to close it
  private readonly requests = new Map<string, { call: HookCall; tool: string; input: Json; at: number }>();
  private readonly edits = new Map<string, { name: string; input: Json }>(); // edit tool calls waiting for their result
  private readonly subagents = new Map<string, string>(); // agent id -> the call that started it
  private agentCalls: { callId: string; type: string; description: string }[] = []; // whose subagent has not started yet
  private background = 0; // tasks that run on after the turn

  private cost: number | null = null;
  private costSoFar: number | null; // null: what it says next
  private contextTokens: number | null = null;
  private contextWindow: number | null = null;
  private limits = '';
  private limitResets: string | null = null;
  private shown: { model: string | null; effort: string | null; mode: PermissionMode }; // as the CLI last reported them

  private chosen: PermissionMode; // the mode outside of plan mode
  private manualAt = 0; // when the CLI said, unasked, that it asks first
  private mayPlan = false; // in plan mode the CLI may use another model, which is no choice of the user

  private readonly timers = new Set<NodeJS.Timeout>();
  private pumpTimer: NodeJS.Timeout | undefined;
  private confirmTimer: NodeJS.Timeout | undefined;
  private readonly lookTimer: NodeJS.Timeout;
  private lastAlive = 0;
  private firstOutput = ''; // until it starts: why it could not

  constructor(private readonly options: ScreenChatOptions) {
    this.pty = options.pty;
    this.sessionId = options.sessionId;
    this.costSoFar = options.costSoFar;
    this.shown = { model: null, effort: null, mode: options.permissionMode };
    this.chosen = options.permissionMode;
    this.child = Object.assign(new EventEmitter(), { pid: this.pty.pid, exitCode: null, signalCode: null, stdin: { end: () => this.terminate() } });
    this.screen = new PtyScreen(this.pty, (data) => this.userTyped(data));
    this.line = new InputLine(
      () => (this.requests.size || this.status() === 'waiting' ? 'menu' : this.busy ? 'busy' : null),
      () => this.screen.size.cols,
    );
    this.screen.onData((data) => {
      if (!this.ready) this.firstOutput = (this.firstOutput + data).slice(-4_000);
      else this.alive(); // it draws all the time while it works
    });
    ownPids.add(this.pty.pid);
    this.emit({ type: 'session', sessionId: this.sessionId });
    this.pty.onExit(({ exitCode, signal }) => this.onExit(exitCode, signal ?? 0));
    this.after(START_MS, () => this.notStarted());
    this.lookTimer = setInterval(() => this.look(), 500);
    this.lookTimer.unref();
  }

  get pid(): number | null {
    return this.pty.pid;
  }

  on(listener: (event: ChatProcessEvent) => void): () => void {
    return this.hub.on(listener);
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

  answerPermission(requestId: string, allow: boolean): void {
    this.answer(requestId, allow ? { behavior: 'allow' } : { behavior: 'deny', message: 'The user refused this in Orchestrator.' });
  }

  answerQuestion(requestId: string, answers: Record<string, string> | null, note?: string): void {
    const input = this.requests.get(requestId)?.input;
    this.answer(requestId, answers ? { behavior: 'allow', updatedInput: { ...input, answers } } : { behavior: 'deny', message: note ?? 'The user skipped this question.' });
  }

  // Typing /model or /effort would change the user's own default for every new chat.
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
    return this.ready && !this.turnOpen && !this.background && this.line.clear && !this.justTyped() && this.status() !== 'waiting';
  }

  async interrupt(): Promise<string[]> {
    this.interrupting = true;
    // What the app has just typed is the CLI's a moment later: only then can Esc end it, and is it known who said it.
    const typing = this.command ? undefined : this.outbox.find((o) => o.typed);
    const waiting = () => !!typing && this.outbox.includes(typing) && !this.exited;
    for (const until = Date.now() + 1_000; waiting() && Date.now() < until; ) await new Promise((r) => setTimeout(r, 20));
    const lost = waiting();
    if (lost) this.late.push({ text: typing!.text, at: Date.now() });
    clearTimeout(this.confirmTimer);
    this.left = [...this.unread, ...this.outbox.filter((o) => !o.prompt).map((o) => o.text)];
    this.outbox.length = 0;
    this.command = null;
    this.releaseKeys();
    // Esc may close a menu first, and messages that wait in the CLI run at once as a new prompt: both need another one.
    for (let i = 0; i < 4 && this.busy && !this.exited; i++) {
      this.pty.write('\x1b');
      const pressed = Date.now();
      const waited = this.runs;
      this.runs = [];
      while (this.busy && !this.runs.length && Date.now() - pressed < 1_500 && !this.exited) {
        await new Promise((r) => setTimeout(r, 50));
        this.readTranscript();
        if (this.busy && Date.now() - pressed > 700 && this.status() === 'idle') {
          this.left.push(...waited);
          this.cliDone(''); // no word in the transcript: the prompt stands in the line again
          if (this.line.state === 'empty') this.pty.write('\x03');
        }
      }
    }
    if (lost && !this.exited) {
      this.pty.write('\x03'); // it may stand in the line
      this.line.cleared();
    }
    this.interrupting = false;
    if (this.turnOpen) this.endTurn('');
    const { left } = this;
    this.left = this.runs = [];
    return left;
  }

  async stop(): Promise<void> {
    if (this.exited) return;
    this.stopping = true;
    await stopProcess(this.child, this.options.stopGraceMs, this.busy ? () => this.interrupt() : undefined);
  }

  async kill(): Promise<void> {
    this.stopping = true;
    await killTree(this.child);
  }

  /* ---------- the line: the user's keys, and the app's messages ---------- */

  private userTyped(data: string): void {
    const keys = data.replaceAll('\x1a', ''); // Ctrl+Z would stop the CLI for good: no shell is there to bring it back
    if (!keys || this.exited) return;
    if (this.held !== null) {
      this.held += keys;
      return;
    }
    this.line.push(keys);
    this.limitMenu = null; // the user answers it, or has
    if (this.busy && (keys === '\x1b' || keys === '\x03')) this.escaped = true;
    if (keys.includes('\x1b[Z')) this.mayPlan = true; // Shift+Tab: the next hook tells the mode
    this.pty.write(keys);
  }

  private releaseKeys(): void {
    const keys = this.held;
    this.held = null;
    if (keys) this.userTyped(keys);
  }

  private justTyped(): boolean {
    return Date.now() - this.line.lastKey < TYPING_MS;
  }

  // Why nothing can be typed now: '' for a moment, else what the user can do about it. Null when the line is free.
  private blocked(): string | null {
    if (this.requests.size || this.ending || this.justTyped()) return '';
    if (this.status() !== 'waiting') {
      this.limitMenu = null;
      return ['command', 'unknown'].includes(this.line.state) ? HALF_TYPED : null;
    }
    if (this.limitMenu === null) return MENU_OPEN;
    if (Date.now() >= this.limitMenu) {
      this.pty.write('\x1b'); // "Stop and wait": the map has told the user of the limit
      this.limitMenu = Date.now() + MENU_MS;
    }
    return '';
  }

  // Types the next message once the line is free, one at a time.
  private pump(): void {
    clearTimeout(this.pumpTimer);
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

  private async type(out: Out): Promise<void> {
    out.typed = true;
    this.held = '';
    let keys = this.line.state === 'text' ? '\x13' : '';
    for (const image of out.images) {
      const file = path.join(this.options.dir, `${randomUUID()}.${image.mimeType.split('/')[1]}`);
      writeFileSync(file, Buffer.from(image.data, 'base64'), { mode: 0o600 });
      this.pty.write(keys + paste(file.replaceAll(' ', '\\ ')));
      keys = '';
      await new Promise((r) => setTimeout(r, 500)); // the CLI reads the file
    }
    if (this.exited || !this.outbox.includes(out)) return this.releaseKeys();
    this.pty.write(keys + typed(out.text));
    if (slashName(out.text)) this.command = { at: Date.now() };
    this.after(1_000, () => {
      if (this.outbox[0] === out && !this.command) this.line.appText = true;
      this.releaseKeys();
    });
    this.confirmTimer = setTimeout(() => {
      if (this.outbox[0] !== out || this.command) return;
      out.stuck = true;
      this.setWaits(NOT_TAKEN);
      this.pump();
    }, CONFIRM_MS);
  }

  // The CLI took a message: one the app typed, the user's, or one of its own.
  private took(prompt: string): void {
    const text = squash(prompt);
    const own = /^\s*<[a-z-]+>/.test(prompt); // the CLI's own news, such as a background task that ended
    const out = this.outbox[0];
    const isOut = !!out?.typed && (!!this.command || text.includes(squash(out.text)));
    // Only an Enter in the window makes it the user's word: a command that runs in the chat could call the hook too.
    const byUser = !own && (!isOut || out.stuck) && this.line.entered() && !isOut;
    if (isOut || (out?.typed && !byUser && !own)) {
      this.outbox.shift();
      this.command = null;
      clearTimeout(this.confirmTimer);
      this.line.took();
      this.setWaits(null);
      if ((prompt.match(/\[Image #\d+\]/g)?.length ?? 0) < out.images.length) {
        this.item({ type: 'error', text: 'Claude did not take the image of this message, only its text. Paste the image on its screen instead.' });
      }
      if (this.busy) this.unread.push(out.text);
      this.lastPrompt = out.text;
      this.ending?.now(); // the turn goes on with it
    } else {
      this.late = this.late.filter((l) => Date.now() - l.at < LATE_MS);
      const late = this.late.findIndex((l) => !byUser && text.includes(squash(l.text)));
      // The engine has this one back, and sends it again; the CLI was told to stop it.
      if (late >= 0) return void this.late.splice(late, 1);
      this.ending?.now();
      if (byUser) {
        this.line.sent();
        this.lastPrompt = prompt.trim();
      }
      if (this.busy) this.unread.push(prompt);
      this.began(byUser ? prompt.trim() : null);
    }
    if (!this.busy) this.works();
    this.releaseKeys();
    this.setState(this.asking() ? 'needs_permission' : 'working');
    this.pump();
  }

  // A turn the engine did not start, or a word of the user in one that runs.
  private began(text: string | null): void {
    const opens = !this.turnOpen;
    if (opens) this.openTurn();
    if (opens || text !== null) this.emit({ type: 'typed', text });
  }

  // The CLI is at work on a new prompt.
  private works(): void {
    this.busy = true;
    this.escaped = false;
    this.idleSeen = 0;
    this.lastWords = '';
    this.setState('working');
  }

  /* ---------- the hooks ---------- */

  onHook(call: HookCall): void {
    const { event, body } = call;
    if (event !== 'PermissionRequest') call.reply();
    if (this.exited) return;
    this.alive();
    if (event === 'StatusLine') return this.onStatus(body);
    this.follow(event, body);
    this.readTranscript();
    if (!this.ready) this.started();
    const main = !body.agent_id;
    if (main) this.settings({ mode: body.permission_mode });
    const callId = String(body.tool_use_id);
    switch (event) {
      case 'UserPromptSubmit':
        return this.took(String(body.prompt ?? ''));
      case 'MessageDisplay':
        return main ? this.onWords(body) : undefined;
      case 'PreToolUse':
        if (main) {
          this.modelWorks();
          if (body.tool_name === 'Agent' || body.tool_name === 'Task') this.agentCalls.push({ callId, type: String(body.tool_input?.subagent_type ?? ''), description: String(body.tool_input?.description ?? '') });
        } else this.item({ type: 'tool_call', callId, name: String(body.tool_name), input: body.tool_input, subagentOf: this.callOf(body) });
        return;
      case 'PostToolUse':
      case 'PostToolUseFailure':
        this.answeredThere(body);
        if (!main) this.item({ type: 'tool_result', callId, ok: event === 'PostToolUse', text: responseText(body.error ?? body.tool_response) });
        return;
      case 'PermissionRequest':
        return this.onRequest(call);
      case 'SubagentStart': {
        const i = Math.max(0, this.agentCalls.findIndex((c) => c.type === body.agent_type));
        const [from] = this.agentCalls.splice(i, 1);
        this.subagents.set(String(body.agent_id), from?.callId ?? String(body.agent_id));
        this.item({ type: 'subagent', callId: this.callOf(body), status: 'started', description: from?.description ?? String(body.agent_type ?? '') });
        return;
      }
      case 'SubagentStop':
        if (this.subagents.has(String(body.agent_id))) this.item({ type: 'subagent', callId: this.callOf(body), status: 'done', description: '' });
        return;
      case 'Stop':
        this.background = Array.isArray(body.background_tasks) ? body.background_tasks.length : 0;
        this.contextWindow = num(body.context_window?.context_window_size) ?? this.contextWindow;
        return this.ends(String(body.last_assistant_message ?? ''));
      case 'StopFailure':
        return this.ends('', String(body.last_assistant_message || body.error || 'The turn ended with an error.'), body.error === 'rate_limit');
    }
  }

  private callOf(body: Json): string {
    return this.subagents.get(String(body.agent_id)) ?? String(body.agent_id);
  }

  // The session can change on the screen: /clear starts a new one, /resume goes to another.
  private follow(event: string, body: Json): void {
    if (event === 'SessionEnd') return;
    const file = typeof body.transcript_path === 'string' ? body.transcript_path : null;
    if (file && file !== this.tail?.file) {
      // Of a session that was there before, only what is new.
      const before = body.source === 'resume' || (!this.tail && this.options.resumed);
      this.tail?.close();
      this.tail = new Tail(file, before ? sizeOf(file) : 0, () => this.readTranscript());
    }
    const id = String(body.session_id ?? this.sessionId);
    if (id === this.sessionId) return;
    this.sessionId = id;
    this.cost = null;
    this.costSoFar = body.source === 'resume' ? null : 0;
    this.contextTokens = null;
    this.line.ran();
    this.emit({ type: 'session', sessionId: id });
  }

  private started(): void {
    this.ready = true;
    this.setWaits(null);
    this.options.commands().then(
      (commands) => this.emit({ type: 'commands', commands }),
      () => {},
    );
    this.after(MOUNT_MS, () => this.mounted()); // whatever kept its status line away
  }

  private mounted(): void {
    if (this.takesKeys) return;
    this.takesKeys = true;
    if (!this.ready) this.started();
    this.pump();
  }

  private notStarted(): void {
    if (this.ready) return;
    this.setWaits(this.status() === 'idle' ? NO_HOOKS : ASKS_FIRST); // it has a status once it is past its questions
    this.after(2_000, () => this.notStarted());
  }

  private onStatus(body: Json): void {
    this.cost = num(body.cost?.total_cost_usd) ?? this.cost;
    this.costSoFar ??= this.cost;
    this.contextWindow = num(body.context_window?.context_window_size) ?? this.contextWindow;
    this.settings({ model: body.model?.id, effort: body.effort?.level }, body.model?.display_name);
    const window = (w: Json | undefined): LimitWindow | null => {
      const used = num(w?.used_percentage);
      return used === null ? null : { usedPct: Math.round(used * 10) / 10, resetsAt: epochToIso(w!.resets_at) };
    };
    const [fiveHour, weekly] = [window(body.rate_limits?.five_hour), window(body.rate_limits?.seven_day)];
    this.limitResets = [weekly, fiveHour].find((w) => w && w.usedPct >= 100)?.resetsAt ?? null;
    const now = JSON.stringify([fiveHour, weekly]);
    if ((fiveHour || weekly) && now !== this.limits) {
      this.limits = now;
      this.emit({ type: 'limits', fiveHour, weekly });
    }
    if (this.ending) this.ending.cost = true;
    this.settled();
    this.mounted(); // only its drawn interface asks for a status line
  }

  // Tells the engine what the user changed on the screen: what differs from what the CLI said before.
  private settings(now: { model?: unknown; effort?: unknown; mode?: unknown }, label?: unknown): void {
    const was = { ...this.shown };
    if (typeof now.mode === 'string') this.mayPlan = now.mode === 'plan';
    if (typeof now.model === 'string' && !this.mayPlan) this.shown.model = now.model;
    if (typeof now.effort === 'string') this.shown.effort = now.effort;
    if (typeof now.mode === 'string') {
      const mode = ['auto', 'bypassPermissions'].includes(now.mode) ? 'auto' : 'manual';
      // Asking less is the user's choice: a key of the user's comes before it, or somebody else called the hook.
      if (mode === 'manual' || this.chosen === 'auto' || this.line.lastKey > this.manualAt) {
        this.shown.mode = mode;
        if (!this.mayPlan) this.chosen = mode;
      }
      if (mode === 'manual' && Date.now() - this.line.lastKey > CHOICE_MS) this.manualAt = Date.now();
    }
    const { model, effort, mode } = this.shown;
    const changed = {
      ...(was.model && model !== was.model ? { model: { id: model!, label: typeof label === 'string' ? label : null } } : {}),
      ...(was.effort && effort !== was.effort ? { effort: effort as Effort } : {}),
      ...(mode !== was.mode ? { permissionMode: mode } : {}),
    };
    if (Object.keys(changed).length) this.emit({ type: 'settings', ...changed });
  }

  // The main model wrote or called a tool. Without a prompt before it, the CLI goes on by itself: it answers what a
  // "!command" of the user printed, for example.
  private modelWorks(): void {
    this.ending?.now();
    if (!this.busy) {
      this.began(null);
      this.works();
    }
    this.tookUp();
  }

  private tookUp(): void {
    if (!this.outbox.some((o) => o.prompt)) this.emit({ type: 'works' });
  }

  private onWords(body: Json): void {
    if ((!this.busy || this.ending) && Date.now() - this.endedAt < 500) return; // of the turn that has just ended
    this.modelWorks();
    const id = String(body.message_id);
    if (this.partial.id !== id) this.partial = { id, text: '' };
    this.partial.text += String(body.delta ?? '');
    if (!body.final) this.emit({ type: 'partial', kind: 'assistant_text', text: this.partial.text }); // the whole text comes with the transcript
  }

  /* ---------- questions to the user ---------- */

  private onRequest(call: HookCall): void {
    const requestId = randomUUID();
    const tool = String(call.body.tool_name);
    const input = (call.body.tool_input ?? {}) as Json;
    this.requests.set(requestId, { call, tool, input, at: Date.now() });
    call.onDropped(() => this.closeRequest(requestId));
    if (tool === QUESTION_TOOL) {
      const questions = toQuestions(input);
      // One it cannot read still shows, raw, so the user can skip it: the CLI waits for an answer.
      this.item({ type: 'question', requestId, questions, ...(questions.length ? {} : { raw: JSON.stringify(input, null, 1) }) });
      return;
    }
    // State first: a listener that answers at once must find the chat waiting.
    this.setState('needs_permission');
    this.item({ type: 'permission_request', requestId, tool, input });
  }

  private answer(requestId: string, decision: Json): void {
    const request = this.requests.get(requestId);
    if (!request) return;
    this.requests.delete(requestId);
    request.call.reply({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } });
    if (this.state === 'needs_permission' && !this.asking()) this.setState('working');
  }

  private closeRequest(requestId: string, answer?: string): void {
    const request = this.requests.get(requestId);
    if (!request) return;
    this.requests.delete(requestId);
    request.call.reply(); // nobody waits for it any more
    this.emit({ type: 'request_closed', requestId, ...(answer ? { answer } : {}) });
    if (this.state === 'needs_permission' && !this.asking()) this.setState('working');
  }

  private closeRequests(): void {
    for (const id of [...this.requests.keys()]) this.closeRequest(id);
  }

  private asking(): boolean {
    return [...this.requests.values()].some((r) => r.tool !== QUESTION_TOOL);
  }

  // The tool ran, so its question was answered on the screen: the CLI then leaves the held hook alone.
  private answeredThere(body: Json): void {
    const input = (body.tool_input ?? {}) as Json;
    const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
    for (const [id, r] of this.requests) {
      if (r.tool !== body.tool_name) continue;
      const question = r.tool === QUESTION_TOOL; // its input comes back with the answers in it
      if (question ? !same(r.input.questions, input.questions) : !same(r.input, input)) continue;
      const byUser = question && this.line.lastKey > r.at;
      return this.closeRequest(id, byUser ? Object.values((input.answers ?? {}) as Json).join('; ') : undefined);
    }
  }

  /* ---------- the transcript ---------- */

  private readTranscript(): void {
    this.lines.push(...(this.tail?.read() ?? []));
    if (this.reading) return; // what a line led to asks for more: they follow in order
    this.reading = true;
    for (let line = this.lines.shift(); line; line = this.lines.shift()) {
      try {
        this.onLine(line);
      } catch {
        // A line this adapter does not understand must never reach the engine as an exception.
      }
    }
    this.reading = false;
  }

  private onLine(m: Json): void {
    if (m.isSidechain) return; // a subagent's: its calls come with the hooks
    if (m.type === 'assistant') return this.onAssistant(m.message ?? {});
    if (m.type === 'permission-mode') return this.settings({ mode: m.permissionMode });
    if (m.type === 'attachment' && m.attachment?.type === 'queued_command') return this.read(textOf(m.attachment.prompt));
    if (m.type === 'system' && m.subtype === 'turn_duration') {
      if (this.ending) this.ending.written = true;
      return this.settled();
    }
    // What a command of the user's left: it ran, so the line is empty again.
    if (m.type !== 'assistant' && /^\s*<command-name>|^Unknown command/.test(textOf(m.content ?? m.message?.content))) this.line.ran();
    if (m.type === 'system' && m.subtype === 'informational' && this.command) return this.commandDone(String(m.content ?? ''));
    if (m.type !== 'user') return;
    const content = m.message?.content;
    const text = textOf(content);
    if (m.interruptedMessageId || /^\s*\[Request interrupted by user/.test(text)) return this.stopped();
    const results = Array.isArray(content) ? content.filter((b) => b?.type === 'tool_result') : [];
    for (const block of results) {
      const edit = this.edits.get(String(block.tool_use_id));
      this.edits.delete(String(block.tool_use_id));
      // toolUseResult describes the message's one result.
      this.item(toolResult(block, edit, results.length === 1 ? m.toolUseResult : undefined, this.options.saveImage));
    }
    if (results.length) return;
    const printed = /<local-command-std(?:out|err)>([\s\S]*?)<\/local-command-std(?:out|err)>/.exec(text);
    if (printed && this.command) return this.commandDone(stripVTControlCharacters(printed[1]!).trim());
    if (this.unread.some((u) => squash(text).includes(squash(u)))) this.ending?.now(); // it runs what waited: the turn before is over
    this.read(text);
  }

  // The model has this message now.
  private read(text: string): void {
    const got = squash(text);
    const isIn = (u: string) => got.includes(squash(u));
    this.unread = this.unread.filter((u) => !isIn(u));
    this.runs.push(...this.left.filter(isIn));
    this.left = this.left.filter((u) => !isIn(u));
  }

  private onAssistant(message: Json): void {
    if (message.model === '<synthetic>') return; // an error or a limit: StopFailure says it
    if (this.busy) this.tookUp();
    const u = message.usage;
    if (u) {
      const input = (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
      this.spent.set(String(message.id), { input, cached: u.cache_read_input_tokens ?? 0, output: u.output_tokens ?? 0 });
      this.contextTokens = input + (u.cache_read_input_tokens ?? 0) + (u.output_tokens ?? 0);
    }
    for (const block of Array.isArray(message.content) ? message.content : []) {
      if (block?.type === 'tool_use') {
        const callId = String(block.id);
        const name = String(block.name);
        const input = (block.input ?? {}) as Json;
        if (EDIT_TOOLS.includes(name)) this.edits.set(callId, { name, input });
        this.item({ type: 'tool_call', callId, name, input, subagentOf: null });
      } else if (block?.type === 'text' && block.text) {
        this.lastWords = squash(block.text);
        if (this.lastWords === this.said) this.said = '';
        else this.item({ type: 'assistant_text', text: block.text });
      } else if (block?.type === 'thinking' && block.thinking) {
        this.item({ type: 'thinking', text: block.thinking });
      }
    }
  }

  /* ---------- the turn ---------- */

  private openTurn(): void {
    this.turnOpen = true;
    this.earlier = [];
    this.unread = [];
    this.spent.clear();
  }

  // The CLI says that it is done. Its last lines, and what it cost, come a moment later.
  private ends(text: string, error?: string, limit = false): void {
    this.ending?.now();
    if (!this.busy) this.modelWorks();
    this.endedAt = Date.now();
    const timer = this.after(SETTLE_MS, () => this.ending?.now());
    const now = () => {
      this.ending = null;
      clearTimeout(timer);
      this.readTranscript();
      if (text && !(this.lastWords && squash(text).endsWith(this.lastWords))) {
        this.said = squash(text);
        this.item({ type: 'assistant_text', text });
      }
      this.cliDone(text, error, limit);
    };
    this.ending = { now, written: false, cost: false, limit };
    this.readTranscript();
  }

  private settled(): void {
    if (this.ending?.written && this.ending.cost && (!this.ending.limit || this.limitResets)) this.ending.now();
  }

  // Esc, of the user or of the app.
  private stopped(): void {
    if (!this.busy) return;
    if (this.ending) return this.ending.now();
    this.cliDone('', this.interrupting ? undefined : INTERRUPTED);
  }

  private cliDone(text: string, error?: string, limit = false): void {
    this.busy = false;
    this.closeRequests();
    if (limit) this.limitMenu = Date.now() + MENU_MS;
    const goesOn = this.unread.length > 0;
    // What the CLI took during this prompt runs now, also after an error. What the app has typed, or types once the line is
    // free, belongs to this turn too.
    if (goesOn || this.outbox[0]?.typed || (this.outbox.length && !limit && error !== INTERRUPTED)) {
      if (error) this.item({ type: error === INTERRUPTED ? 'note' : 'error', text: error });
      if (text || (error && error !== INTERRUPTED)) this.earlier.push(text || error!);
      this.unread = [];
      if (goesOn) this.works();
      return this.pump();
    }
    if (this.turnOpen) this.endTurn(text, error, limit);
  }

  private endTurn(resultText: string, error?: string, limit = false): void {
    this.outbox.length = 0;
    this.unread = [];
    this.command = null;
    clearTimeout(this.confirmTimer);
    this.setWaits(null);
    this.turnOpen = false;
    const spent = [...this.spent.values()];
    const sum = (of: 'input' | 'cached' | 'output') => (spent.length ? spent.reduce((n, s) => n + s[of], 0) : null);
    const before = this.costSoFar ?? 0;
    const costUsd = this.cost === null ? null : this.cost >= before ? this.cost - before : this.cost;
    if (this.cost !== null) this.costSoFar = this.cost;
    if (error) this.item({ type: error === INTERRUPTED ? 'note' : 'error', text: error });
    // Before turn_end, so the core knows the chat is at its limit when the turn ends.
    if (limit) this.emit({ type: 'account_limit', resetsAt: this.limitResets });
    this.emit({
      type: 'turn_end',
      resultText,
      ...(this.earlier.length ? { earlierText: this.earlier.join('\n\n') } : {}),
      ...(error ? { error } : {}),
      usage: {
        inputTokens: sum('input'),
        outputTokens: sum('output'),
        cacheReadTokens: sum('cached'),
        costUsd,
        sessionCostUsd: this.cost,
        contextTokens: this.contextTokens,
        contextWindow: this.contextWindow,
      },
    });
    if (!this.turnOpen) this.setState('idle'); // a listener may already have started the next prompt
  }

  // A slash command of the app that the CLI ran by itself, without the model.
  private commandDone(text: string): void {
    this.command = null;
    this.outbox.shift();
    if (text) this.item({ type: 'assistant_text', text });
    this.cliDone(text);
  }

  // Twice a second while a turn is open: what no hook tells.
  private look(): void {
    if (!this.turnOpen || this.interrupting) return;
    this.readTranscript();
    const status = this.status();
    if (this.command) {
      const waited = Date.now() - this.command.at;
      if (status === 'waiting' && waited > 1_000) this.commandDone('It opened a menu on its screen.');
      else if (status === 'idle' && waited > CONFIRM_MS) this.commandDone('');
      return;
    }
    if (!this.busy || this.ending || status !== 'idle') {
      this.idleSeen = 0;
      return;
    }
    if (++this.idleSeen < (this.escaped ? 2 : 6)) return;
    if (this.escaped) {
      // Esc before the model's first word: the prompt stands in the line again, so it is the user's now and not sent again.
      this.line.set(this.lastPrompt);
      this.tookUp();
    }
    this.stopped();
  }

  /* ---------- the process ---------- */

  // What the CLI says of itself: idle, busy or waiting. Null before it has started, and after its end.
  private status(): string | null {
    try {
      const entry = JSON.parse(readFileSync(path.join(this.options.configRoot, 'sessions', `${this.pty.pid}.json`), 'utf8')) as Json;
      return typeof entry.status === 'string' ? entry.status : null;
    } catch {
      return null;
    }
  }

  // At most one sign a second.
  private alive(): void {
    if (Date.now() - this.lastAlive < 1_000) return;
    this.lastAlive = Date.now();
    this.emit({ type: 'alive' });
  }

  private onExit(code: number, signal: number): void {
    this.readTranscript();
    this.exited = true;
    this.child.exitCode = code;
    for (const t of this.timers) clearTimeout(t);
    clearTimeout(this.pumpTimer);
    clearTimeout(this.confirmTimer);
    clearInterval(this.lookTimer);
    this.tail?.close();
    ownPids.delete(this.pty.pid);
    for (const r of this.requests.values()) r.call.reply();
    this.requests.clear();
    this.options.onExit();
    const byUser = !this.stopping && this.ready && code === 0 && !signal;
    const said = this.ready ? '' : stripVTControlCharacters(this.firstOutput).split(/[\r\n]+/).map((l) => l.trim()).filter(Boolean).slice(-5).join('\n');
    const error = this.stopping || byUser ? null : said || `claude exited unexpectedly (${signal ? `signal ${signal}` : `code ${code}`})`;
    this.emit({ type: 'exit', code, error, ...(byUser ? { byUser } : {}) });
    this.child.emit('exit');
  }

  private terminate(): void {
    try {
      this.pty.kill('SIGTERM');
    } catch {
      // already gone
    }
  }

  private after(ms: number, then: () => void): NodeJS.Timeout {
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      then();
    }, ms);
    timer.unref();
    this.timers.add(timer);
    return timer;
  }

  private emit(event: ChatProcessEvent): void {
    this.hub.emit(event);
  }

  private item(item: TranscriptItem): void {
    this.emit({ type: 'item', item });
  }

  private setState(state: 'working' | 'needs_permission' | 'idle'): void {
    if (this.state === state) return;
    this.state = state;
    this.emit({ type: 'state', state });
  }

  private setWaits(why: string | null): void {
    if (this.waits === why) return;
    this.waits = why;
    this.emit({ type: 'waits', why });
  }
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  return Array.isArray(content) ? content.map((b) => (typeof b?.text === 'string' ? b.text : '')).join('\n') : '';
}

// What a subagent's tool returned, as the hook has it.
function responseText(response: unknown): string {
  if (typeof response === 'string') return response;
  const r = (response ?? {}) as Json;
  return typeof r.stdout === 'string' ? [r.stdout, r.stderr].filter(Boolean).join('\n') : textOf(r.content) || JSON.stringify(r);
}
