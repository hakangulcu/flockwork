// A Claude chat on a screen of its own: the same interactive `claude` the user knows from the terminal, in a
// pseudo-terminal. The user types into it, and the app types the messages of the map and of other chats.
//
// What the chat does is read from the CLI's hooks (claude-hooks.ts), the transcript it writes and its own entry in
// <config>/sessions, never from what it draws. How the CLI behaves (2.1.352, checked live):
// - UserPromptSubmit comes for every message it took, also during a turn: the model then reads it at the next tool
//   boundary (the transcript gets a "queued_command"), or the CLI runs it right after the turn, with no second
//   UserPromptSubmit. An answer of decision "block" keeps the prompt from the model (from the CLI's docs, not tried live).
//   One that comes just as a prompt begins can wait in the CLI until that turn is over, and only then has its
//   UserPromptSubmit (2.1.357: 12 s later).
// - Stop or StopFailure ends a turn. Esc fires no hook: the transcript gets "[Request interrupted by user…]"; before the
//   model's first word it gets nothing, and the prompt goes back into the line. Messages that wait then run at once, as
//   they do after an API error or the account's limit.
// - A Stop hook of the user's own runs beside the app's, and can send Claude back to work (from the CLI's docs). Until every
//   one has answered the CLI is busy, and the transcript lacks the turn's "turn_duration".
// - A question before its start (trust this folder? use this MCP server?) comes before any hook. The two about a session
//   of another account (claude-account.ts) come after SessionStart, and the CLI says "waiting" (2.1.353).
// - <config>/sessions/<pid>.json says idle, busy or waiting (a question or a menu is open), or shell in place of idle while a
//   command of it runs on behind the turn.
// - A paste of four lines or more, or of some 800 signs, reaches the model in a <pasted_content> tag; line by line it
//   does not. A line that ends in "\" makes Enter a new line. Control signs, zero-width signs and the like are dropped.
// - An empty paste makes it look for something else to paste ("Pasting…"). Just after its start, on a busy Mac, it can lose
//   the Enter behind one, and the message stands in the line (2.1.358: 20 of 140; without an empty paste 0 of 188).
// - Ctrl+S puts a draft away, and the CLI brings it back after the next message; not one that starts with "/" or "!".
// - It asks for a permission only once every PreToolUse hook has answered, the user's own too: PermissionRequest comes
//   10-80 ms after the last answer (2.1.353), and the dialog is drawn 5-13 ms after that. Until they have answered it still
//   takes a message, within some 15 ms.
// - An MCP call that takes over two minutes goes to the background unless CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS says later.
// - Its list of background agents moves the session into a process that outlives it: CLAUDE_CODE_DISABLE_AGENT_VIEW.
// - With the agent type "fork" every agent goes to the background: CLAUDE_CODE_FORK_SUBAGENT=0 takes that type away, and
//   run_in_background: false holds again (2.1.353). Each agent's report is a UserPromptSubmit too, in the same turn.

import { randomUUID } from 'node:crypto';
import { createReadStream, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import type { IPty } from 'node-pty';
import { permissionRank } from '../../shared/local.js';
import type { Effort, ImageRef, LimitWindow, PermissionMode, SlashCommand } from '../../shared/protocol.js';
import { AccountQuestion } from './claude-account.js';
import { ClaudeAgents } from './claude-agents.js';
import { EDIT_TOOLS, epochToIso, findTranscript, type Json, num, ownPids, QUESTION_TOOL, startsInMode, toolResult, toQuestions, usedBy } from './claude-common.js';
import { CLI_TAG, peerNote, peersIn } from './claude-history.js';
import type { HookCall } from './claude-hooks.js';
import { InputLine } from './claude-line.js';
import { notified } from './claude-past.js';
import { isClaudeThrottle, parseClaudeLimit } from './claude-usage.js';
import { ASKS_FIRST, BACKGROUND, CliScreen, INTERRUPTED, TRUST, Tail, paste, plain, sizeOf, squash, type Out } from './cli-screen.js';
import { capText, parseLine, realPath, slashName } from './common.js';
import type { FolderTrust } from './folder-question.js';
import type { StartAsks } from './start-screen.js';
import { type ChatAtRest, type ChatProcess, type PromptImage, type StartOptions, TOOL_TIMEOUT_MS } from './types.js';
import { CLAUDE_FILE_LINES, TurnLines, failedOn } from './unreadable.js';

export const SCREEN_ENV = { CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS: String(TOOL_TIMEOUT_MS), CLAUDE_CODE_DISABLE_AGENT_VIEW: '1', CLAUDE_CODE_FORK_SUBAGENT: '0', COLORTERM: 'truecolor' };

const CONFIRM_MS = 5_000; // the CLI takes a message the app typed within this
const START_MS = 8_000; // a CLI that has not started by then, or so long after an answer, asks something first
const MOUNT_MS = 3_000; // after its first hook, its interface is there by then
const SETTLE_MS = 800; // after a turn: for its last lines in the transcript and its cost
const STOP_HOOKS_MS = 10 * 60_000; // no Stop hook of the user's own holds the end of a turn longer than this
const CHOICE_MS = 2_000; // a key that changes the mode is reported within this
const ASK_MS = 300; // a tool that has been let go asks for its permission within this, unless a hook of the user's is slow
// Where the CLI asks, a message waits this long for a tool that has neither asked nor ended, and LATE_WAIT_MS in all: many agents
// can begin tools without a pause. After that it goes as in Auto, ASK_MS after the last tool that was let go. What is still open:
// a hook of the user's that takes longer than SLOW_ASK_MS, or than ASK_MS in Auto and, while many agents begin tools, for a message
// that has waited LATE_WAIT_MS.
const SLOW_ASK_MS = 5_000;
const LATE_WAIT_MS = 10_000;
const ASKS_NOTHING = ['auto', 'bypassPermissions']; // the CLI's modes that are Auto in the app
const HOLD_MS = 3_000; // no tool waits longer than this for the app's typing
const MENU_MS = 1_000; // a menu that has just opened takes no key yet
const ODD_RESULT_MAX = 4_000; // signs of a subagent's result in a shape that the app does not know
// Claude can ask whether to go on with a long conversation after a break, or with a summary of it, before it starts: at about
// 100,000 tokens, as its users report. On a screen only the user could answer that.
const LONG_TOKENS = 80_000;
const PIECE = /[\s\S]{1,600}(?<!\s)(?!\s)|[\s\S]{1,600}/gu; // of one line: no cut beside a space, which the CLI would drop

const NO_HOOKS = 'Claude runs, but its hooks do not reach the app: your Claude settings may turn them off. Turn them on, or choose "No screen" for Claude chats in Settings.';
const HALF_TYPED = 'A message waits: something may be half typed in its terminal. Send it, or clear the line with Ctrl+C.';
const MENU_OPEN = 'A message waits: a menu is open in its terminal.';
const GIVEN_BACK = 'The turn was stopped before Claude took this message. The app sends it again if it still has to be read.'; // on its screen
const NOT_TAKEN = 'The app typed a message in its terminal, and Claude did not take it. Look there: press Enter if it still stands in the line, or clear the line with Ctrl+C, and the app types it again.';
// The keys that put a text into the line as it is, and send it. An empty line is no paste: that can cost the Enter. But a
// line break beside another key, with no paste between, makes Claude read both as text: the Enter then only breaks the line,
// and Ctrl+S puts no draft away. So line breaks at the end go off, and one at the start is a paste.
export function typed(text: string): string {
  // A sign that means something at the start of the line does not after a space.
  let safe = plain(text).replace(/[\r\n]+$/, '');
  if (/^[!?#]/.test(safe)) safe = ` ${safe}`;
  if (safe.endsWith('\\')) safe += ' ';
  const lines = safe.split(/\r\n|\r|\n/);
  return `${lines.map((l) => (l.match(PIECE) ?? []).map(paste).join('')).join('\n').replace(/^\n/, paste('\n'))}\r`;
}

interface Request {
  call: HookCall;
  tool: string;
  input: Json;
  agent: string | null; // whose it is, if not the chat's own
  at: number;
  shown: boolean; // the CLI has said since that it waits
}

export interface ScreenChatOptions {
  pty: IPty;
  sessionId: string;
  resumed: boolean;
  forkSession?: boolean; // --fork-session: wait for the CLI's new session_id and start Tail at end of copied transcript
  moved?: { login: string | null } | null; // the app moved the chat here with a copy of its session: whose login the CLI has
  configRoot: string; // the account's ~/.claude
  cwd?: string; // used to locate the source transcript before a fork starts
  startedAt?: number; // timestamp captured before spawning the CLI, for filtering late-written copied lines
  dir: string; // the chat's own folder for files
  permissionMode: PermissionMode;
  costSoFar: number | null; // the last total the CLI reported for this session; null = read from first status line
  stopGraceMs: number;
  saveImage: (mimeType: string, base64: string) => ImageRef | null;
  nudge?: (title: string, prompt: string) => string | null; // see StartOptions
  mayStartAgent?: StartOptions['mayStartAgent']; // the same
  answersChat?: () => boolean; // the same
  folderTrust?: () => FolderTrust | null; // the same
  commands: () => Promise<SlashCommand[]>; // asked once the CLI has started: the user trusts the folder by then
  onExit: () => void;
}

export class ScreenChat extends CliScreen implements ChatProcess {
  readonly provider = 'claude' as const;
  protected readonly cli = 'claude';
  protected readonly line: InputLine;
  private sessionId: string;
  private forked = false;
  private readonly startedAt: number;
  // Prepared before the fork writes anything: uuids from the source file + start time, to skip copied lines written late.
  private readonly forkFilter: { uuids: Set<string>; beforeMs: number; inPrefix: boolean } | null;
  private lineFilter: { uuids: Set<string>; beforeMs: number; inPrefix: boolean } | null = null;
  private tail: Tail | null = null;
  private readonly lines: Json[] = []; // of the transcript, not handled yet
  private reading = false;
  private readonly turnLines = new TurnLines(CLAUDE_FILE_LINES);

  private turnOpen = false; // the engine's turn: from prompt() or 'typed' to its one turn_end
  private earlier: string[] = []; // results of this turn from before a message that the CLI ran after them
  private readonly spent = new Map<string, { input: number; cached: number; output: number }>(); // by reply: each of its blocks repeats it
  private lastWords = ''; // the last text of this prompt in the transcript
  private lastText = ''; // the same, as it was written
  private ownError = false; // its session file says that an API error ended this turn itself
  private dropped: string | null = null; // what a Stop ended with, after which the CLI seemed to go on
  private said = ''; // a last text that went out before the transcript had it
  private partial = { id: '', text: '' };
  private ending: { text: string; now(): void; drop(): void; failed: boolean; written: boolean; cost: boolean; limit: boolean; limitKnown: boolean } | null = null; // a turn that waits for its last lines
  private endedAt = 0;
  private idleSeen = 0;
  private escaped = false; // the user pressed Esc or Ctrl+C in this prompt
  private escLast = false; // and no other key since
  private outlivesEsc = false; // as he did, nothing but a tool held the next message back: it goes all the same
  private lastPrompt = '';
  private touched = false; // the user typed into the line since the app began to

  private unread: string[] = []; // taken during a prompt, and not read by the model yet
  private left: string[] = []; // while the app stops it: what the model has not read
  private next: string[] = []; // after that: what had waited in the CLI, and runs now
  private atWork = ''; // the prompt that runs
  private limitMenu: number | null = null; // the CLI's own question at the account's limit: when to close it
  private readonly requests = new Map<string, Request>();
  private allowed: Request[] = []; // answered in the app, and the tool has not run yet
  private freeSeen = 0; // how often in a row no question stood on its screen while requests were open
  private readonly peers = new Set<string>(); // messages of other Claude chats that show already
  // PreToolUse calls held while the app types, so that no permission can open; with the answer to each.
  private readonly tools = new Map<HookCall, Json | undefined>();
  private readonly starts = new Set<HookCall>(); // of agents that the user is asked about first
  private readonly refused = new Map<string, string>(); // agents of a workflow that run all the same, and why they may do nothing
  private toolAt = 0; // when the last one was let go
  private readonly unasked = new Map<HookCall, number>(); // let go at this time, and has neither asked nor ended since
  private readonly edits = new Map<string, { name: string; input: Json }>(); // edit tool calls waiting for their result
  private readonly agents = new ClaudeAgents((item) => this.item(item));
  private background = 0; // tasks that run on after the turn
  // The prompts that it has planned for later, as it says at the end of a turn. 'unsaid': only the chat's history can tell.
  // 'cut': nobody knows what it left, because its turn was cut or it went to another session.
  private planned: number | 'unsaid' | 'cut' = 'unsaid';
  private granted = false; // the user gave this process a folder, or a yes on its screen: a new one may not know of it
  private mode: string | null = null; // as it last named it
  private folder: string | null = null; // where its shell stands

  private cost: number | null = null;
  private costSoFar: number | null; // null: what it says next
  private contextTokens: number | null = null;
  private contextWindow: number | null = null;
  private limits = '';
  private limitResets: string | null = null;
  private shown: { model: string | null; effort: string | null; mode: PermissionMode }; // as the CLI last reported them

  private chosen: PermissionMode; // the mode outside of plan mode
  private stricterAt = 0; // when the CLI said, unasked, that it asks (manual or accept_edits)
  private owed = false; // the user chose a stricter one in the app: it counts after the restart
  private saidMode = ''; // by the CLI's last hook, in its own words
  private modeKey = false; // Shift+Tab since the CLI last said another one
  private mayPlan = false; // in plan mode the CLI may use another model, which is no choice of the user

  private readonly lookTimer: NodeJS.Timeout;
  private mountTimer: NodeJS.Timeout | undefined;
  private readonly account: AccountQuestion | null = null;
  private learns: Promise<void> | null = null; // while the lines of the session it goes on from are read

  constructor(private readonly options: ScreenChatOptions) {
    super(options.pty, options.stopGraceMs, options.folderTrust);
    this.sessionId = options.sessionId;
    this.startedAt = options.startedAt ?? Date.now();
    const forkSource = options.forkSession ? (findTranscript(options.configRoot, options.sessionId, options.cwd)?.file ?? null) : null;
    this.forkFilter = options.forkSession ? { uuids: new Set(), beforeMs: this.startedAt, inPrefix: true } : null;
    if (forkSource) this.learns = addLineUuids(forkSource, this.forkFilter!.uuids).then(() => void (this.learns = null));
    this.costSoFar = options.costSoFar;
    this.shown = { model: null, effort: null, mode: options.permissionMode };
    this.chosen = options.permissionMode;
    // Until it has started, what it asks first (trust this folder? use this MCP server?) takes the keys, and the line is empty.
    this.line = new InputLine(
      () => (!this.ready || this.menuOpen() ? 'menu' : this.busy ? 'busy' : null),
      () => this.screen.size.cols,
    );
    ownPids.add(this.pty.pid);
    if (!options.forkSession) this.emit({ type: 'session', sessionId: this.sessionId });
    this.after(START_MS, () => this.notStarted());
    this.lookTimer = setInterval(() => this.look(), 500);
    this.lookTimer.unref();
    if (!options.moved) return;
    const account = new AccountQuestion(options.moved.login, {
      size: () => this.screen.size,
      waits: () => this.status() === 'waiting',
      press: (key) => this.pty.write(key),
      answered: () => {
        this.takesKeys = false; // its line comes back first
        if (this.ready) this.mountSoon();
      },
    });
    this.account = account;
    this.screen.onData((data) => account.draw(data));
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
    this.answer(requestId, allow ? { behavior: 'allow' } : { behavior: 'deny', message: 'The user refused this in Flockwork.' });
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
  async setPermissionMode(mode: PermissionMode): Promise<'restart'> {
    this.owed = permissionRank(mode) < permissionRank(this.chosen);
    return 'restart';
  }

  // Outside of plan mode: it goes back to that by itself.
  get runsIn(): PermissionMode {
    return this.chosen;
  }

  canRestart(): boolean {
    return this.ready && !this.turnOpen && !this.background && this.line.clear && !this.justTyped() && this.status() !== 'waiting';
  }

  restartNeeds(): string | null {
    if (!this.ready || this.turnOpen || this.requests.size) return null;
    if (this.status() === 'waiting') return 'A menu is open in its terminal.';
    if (!this.line.clear) return 'Something may be half typed in its terminal. Clear the line with Ctrl+C.';
    return this.background ? BACKGROUND : null;
  }

  // Its own word, that it is idle, also covers a command behind its turn ('shell').
  canSleep({ contextTokens, permissionMode, scheduled }: ChatAtRest): boolean {
    if (this.granted || contextTokens === null || contextTokens >= LONG_TOKENS) return false;
    if (this.mayPlan || (this.mode && !startsInMode(this.mode, permissionMode))) return false;
    if (this.folder && this.options.cwd && realPath(this.folder) !== realPath(this.options.cwd)) return false;
    if (this.planned === 'unsaid' ? scheduled() : this.planned !== 0) return false;
    const now = this.entry();
    return this.canRestart() && now?.status === 'idle' && !now.bridgeSessionId; // Remote Control: the user goes on from elsewhere
  }

  async interrupt(): Promise<string[]> {
    this.interrupting = true;
    // What the app has just typed is the CLI's a moment later: only then can Esc end it, and is it known who said it.
    const typing = this.command ? undefined : this.outbox.find((o) => o.typed);
    const waiting = () => !!typing?.typed && this.outbox.includes(typing) && !this.exited;
    for (const until = Date.now() + 1_000; waiting() && Date.now() < until; ) await new Promise((r) => setTimeout(r, 20));
    const lost = waiting();
    if (lost) this.late.push({ text: typing!.text, at: Date.now() });
    this.confirmed();
    this.left = [...this.unread, ...this.outbox.filter((o) => !o.prompt).map((o) => o.text)];
    this.outbox.length = 0;
    this.command = null;
    this.releaseKeys();
    // One Esc ends the turn, and what waits in the CLI runs at once: that is the next turn, which no other Esc may reach. But
    // something else can take the first one: a menu, a list over what the user has half typed, or what the app does not know
    // of, such as the help or vim's INSERT mode. So more are pressed while nothing waits, or for a menu or a draft. Else a CLI
    // that is slow looks the same: the turn stays open then, and the engine ends the CLI.
    this.readTranscript();
    if (!this.stopHookRuns()) this.ending?.now(); // else Esc ends that too
    const from = Date.now();
    let pressed = -Infinity;
    const over = () => !this.busy || this.next.length > 0 || this.exited;
    for (let i = 0, other = true; !over(); ) {
      if (i < 4 && Date.now() - pressed > 1_500 && (other || !this.unread.length)) {
        other = (this.status() === 'waiting' && !this.requests.size) || this.line.state !== 'empty';
        this.pty.write('\x1b');
        pressed = Date.now();
        i++;
      }
      await new Promise((r) => setTimeout(r, 50));
      this.readTranscript();
      if (!over() && Date.now() - pressed > 700 && rests(this.status())) this.ending ? this.ending.now() : this.putBack(); // no word of it in the transcript
    }
    // The first one did it after all, only late: what the second one ends goes out again.
    const late = pressed > from + 1_000 ? pressed + (Date.now() - from) + 500 : 0;
    while (this.next.length && !this.exited && Date.now() < late) {
      await new Promise((r) => setTimeout(r, 50));
      this.readTranscript();
      if (!this.lines.some(isStop)) continue;
      const cut = this.next.splice(0);
      this.readTranscript();
      this.left.unshift(...cut);
    }
    if (lost && !this.exited) this.emptyLine(typing!.text); // it may stand in the line
    this.interrupting = false;
    this.turnLines.begins(); // what it was stopped in need not have a reply
    if (this.turnOpen && !this.exited) this.endTurn('');
    const left = [...this.next, ...this.left];
    this.left = [];
    if (this.next.length) {
      this.openTurn();
      this.setState('working');
    }
    return left;
  }

  goesOnWith(): string[] {
    setImmediate(() => this.readTranscript());
    return this.next.splice(0);
  }

  // The turn was stopped before the model's first word: the CLI put its prompt into the line.
  private putBack(): void {
    const text = this.atWork;
    this.cliDone('');
    if (this.line.state === 'empty') this.emptyLine(text);
  }

  // Ctrl+C would end what runs: then the lines go one by one, as they are drawn.
  private emptyLine(text: string): void {
    const rows = text.split('\n').reduce((n, l) => n + 1 + Math.ceil(l.length / Math.max(1, this.screen.size.cols - 4)), 0);
    this.pty.write(this.busy ? '\x15'.repeat(2 * rows) : '\x03');
    this.line.cleared();
  }

  /* ---------- the line: the user's keys, and the app's messages ---------- */

  protected onKeys(keys: string): void {
    if (this.line.lastKey) this.account?.end(); // not for what the terminal sends by itself
    if (!this.menuOpen()) this.touched = true;
    this.limitMenu = null; // the user answers it, or has
    const esc = this.busy && (keys === '\x1b' || keys === '\x03');
    if (esc) {
      this.escaped = true;
      this.outlivesEsc = (this.escLast && this.outlivesEsc) || (!this.asks() && this.outbox[0]?.wanted?.at != null);
    } else this.wantsNot();
    this.escLast = esc;
    if (keys.includes('\x1b[Z')) this.mayPlan = this.modeKey = true; // Shift+Tab: the next hook tells the mode
    if (!this.ready && this.start.trust && keys.endsWith('\r')) this.answersTrust();
  }

  protected override folderAnswered(): void {
    super.folderAnswered();
    this.answersTrust();
  }

  // Claude has its line, or a question of its own from after its start: that gets none of what the user typed for the line.
  private typeEarly(): void {
    if (!this.trustAnswer && !this.early) return;
    this.trustAnswer = null;
    this.held = this.early + (this.held ?? '');
    this.early = '';
    this.releaseKeys();
  }

  protected blocked(): string | null {
    const why = this.inTheWay();
    if (why === null) return this.waitsLate() ? '' : null;
    this.wantsNot();
    return why;
  }

  private inTheWay(): string | null {
    if (this.requests.size || this.ending || this.justTyped()) return '';
    if (this.status() !== 'waiting') {
      this.limitMenu = null;
      return ['command', 'unknown'].includes(this.line.state) ? HALF_TYPED : null;
    }
    if (this.limitMenu === null) return this.account?.mine ? '' : MENU_OPEN;
    if (Date.now() >= this.limitMenu) {
      this.pty.write('\x1b'); // "Stop and wait": the map has told the user of the limit
      this.limitMenu = Date.now() + MENU_MS;
    }
    return '';
  }

  protected asks(): boolean {
    return this.requests.size > 0 || this.status() === 'waiting';
  }

  // Does a question or a menu take the user's keys now? A request that is open says so only until the CLI has shown it: after a
  // yes on the screen its hook stays open while the command runs, and the keys go into the line again.
  private menuOpen(status = this.status()): boolean {
    if (status === 'waiting') for (const r of this.requests.values()) r.shown = true;
    return status === 'waiting' || [...this.requests.values()].some((r) => !r.shown);
  }

  // Closes what the user answered on the screen before the tool that asked is done. Seen twice: between two questions the CLI
  // can look free for a moment. A question of AskUserQuestion has no tool behind it, and its answer comes with the hook.
  private closeAnswered(): void {
    const open = [...this.requests].filter(([, r]) => r.tool !== QUESTION_TOOL && this.line.lastKey >= r.at);
    const status = open.length ? this.status() : null;
    if (status === null || this.menuOpen(status)) this.freeSeen = 0;
    else if (++this.freeSeen >= 2) {
      for (const [id, r] of open) {
        this.granted = true; // it may have been a yes, for the rest of the session too
        this.allowed.push(r); // when that tool is done, it closes no other request like it
        this.closeRequest(id);
      }
    }
  }

  // With the user's keys: the next tool, which could ask for a permission.
  protected override releaseKeys(): void {
    if (!this.trustAnswer) super.releaseKeys(); // else typeEarly does it
    for (const call of [...this.tools.keys()]) this.letGo(call);
  }

  private letGo(call: HookCall): void {
    const answer = this.tools.get(call);
    if (!this.tools.delete(call)) return;
    this.toolAt = Date.now();
    if (answer?.hookSpecificOutput.permissionDecision !== 'deny') this.unasked.set(call, this.toolAt);
    call.reply(answer);
  }

  private mayAsk(): boolean {
    return Date.now() - this.toolAt < ASK_MS;
  }

  // The same where a hook of the user's own holds the question back. Neither his keys nor another tool wait for this one. The hook
  // of a subagent's tool can know of another mode before the chat itself says it.
  private mayAskLate(): boolean {
    const auto = (body: Json) => this.shown.mode === 'auto' && [this.mode, body.permission_mode].every((m) => m == null || ASKS_NOTHING.includes(m));
    return [...this.unasked].some(([call, at]) => Date.now() - at < SLOW_ASK_MS && !auto(call.body));
  }

  // Asked each time that only the tools can be in the way of the next message. The time counts for those behind it too, and goes on
  // when type() puts it back; while a question or the user is in the way it does not count (wantsNot).
  private waitsLate(): boolean {
    const now = Date.now();
    for (const o of this.outbox) o.wanted = { ms: (o.wanted?.ms ?? 0) + (now - (o.wanted?.at ?? now)), at: now };
    return this.mayAskLate() && (this.outbox[0]?.wanted?.ms ?? 0) < LATE_WAIT_MS;
  }

  private wantsNot(): void {
    for (const o of this.outbox) if (o.wanted) o.wanted.at = null;
  }

  // The request names no call, and a hook of the user's can have changed the input: in doubt all of them wait on.
  private hasAsked(body: Json): void {
    const alike = [...this.unasked.keys()].filter((c) => c.body.tool_name === body.tool_name && agentOf(c.body) === agentOf(body));
    const call = alike.find((c) => JSON.stringify(c.body.tool_input) === JSON.stringify(body.tool_input)) ?? (alike.length === 1 ? alike[0] : undefined);
    if (call) this.unasked.delete(call);
  }

  private haveEnded(which: (body: Json, at: number) => boolean): void {
    for (const [call, at] of [...this.unasked]) if (which(call.body, at)) this.unasked.delete(call);
  }

  // From here until the CLI has the message no permission may open: the Enter would allow it. So a tool that has just been
  // let go gets the time to ask, and the next ones are held (onHook).
  protected async type(out: Out): Promise<void> {
    this.account?.end();
    out.typed = true;
    out.sent = false;
    this.held = '';
    this.touched = false;
    const gone = () => this.exited || !this.outbox.includes(out);
    while (!gone() && !this.asks() && this.mayAsk()) await new Promise((r) => setTimeout(r, 20));
    if (!gone() && (this.asks() || this.waitsLate())) {
      out.typed = false; // nothing is written yet
      this.releaseKeys();
      return this.pump();
    }
    // A question that opens meanwhile would take the text and its Enter for the answer. What is in the line stays, under it.
    const answered = async () => {
      while (!gone() && (this.asks() || this.mayAsk() || this.waitsLate())) {
        if (this.asks()) this.wantsNot();
        if (this.asks() || this.waitsLate()) this.releaseKeys(); // the user answers it, or types on
        else this.held ??= '';
        await new Promise((r) => setTimeout(r, 50));
      }
      return !gone() && !this.touched;
    };
    let keys = this.line.state === 'text' ? '\x13' : '';
    for (const image of out.images) {
      if (!(await answered())) break;
      const file = path.join(this.options.dir, `${randomUUID()}.${image.mimeType.split('/')[1]}`);
      writeFileSync(file, Buffer.from(image.data, 'base64'), { mode: 0o600 });
      this.pty.write(keys + paste(file.replaceAll(' ', '\\ ')));
      keys = '';
      await new Promise((r) => setTimeout(r, 500)); // the CLI reads the file
    }
    const free = await answered();
    if (gone()) return this.releaseKeys();
    if (!free) {
      // The user typed next to the image: it goes again, whole, once the line is empty.
      out.stuck = this.line.appText = true;
      this.setWaits(NOT_TAKEN);
      this.wantsNot();
      this.releaseKeys();
      return this.pump();
    }
    this.held ??= '';
    this.pty.write(keys + typed(out.text));
    this.wantsNot();
    out.sent = true;
    if (slashName(out.text)) this.command = { at: Date.now() };
    this.after(1_000, () => {
      const next = this.outbox[0];
      if (next === out && !this.command) this.line.appText = true;
      if (next === out || !next?.typed) this.releaseKeys(); // else the app types the next one
    });
    if (!this.busy) this.confirm(out, CONFIRM_MS, NOT_TAKEN); // else once the turn is over (cliDone)
  }

  // Whose a prompt is that the CLI took. own: news of the CLI's own. isOut: the message the app types now.
  private whose(prompt: string): { own: boolean; isOut: boolean } {
    const text = squash(prompt);
    const report = /^\s*<(?:agent-message|task-notification)\b/.test(prompt); // of a subagent or a background task
    const out = this.outbox[0];
    return {
      own: report || CLI_TAG.test(prompt.trimStart()),
      // A report can have the words that the app is typing: only the same text as a whole is the app's then.
      isOut: !!out?.typed && (report ? text === squash(out.text) : !!this.command || text.includes(squash(out.text))),
    };
  }

  // The CLI only now says that it took a message which the engine has back since an interrupt: the model must not read it
  // here too.
  private gaveBack(prompt: string): boolean {
    const { own, isOut } = this.whose(prompt);
    return !own && !isOut && this.isLate(prompt);
  }

  // The CLI took a message: one the app typed, the user's, or one of its own.
  private took(prompt: string): void {
    const { own, isOut } = this.whose(prompt);
    const out = this.outbox[0];
    // Only an Enter in the window makes it the user's word: a command that runs in the chat could call the hook too.
    if (!own && !isOut && this.tookLate(prompt)) return; // blocked (onHook)
    const byUser = !own && (!isOut || out?.stuck) && this.line.entered(prompt) && !isOut;
    if (out && (isOut || (out.typed && !byUser && !own))) {
      this.outbox.shift();
      this.command = null;
      this.confirmed();
      this.line.took();
      this.setWaits(null);
      if ((prompt.match(/\[Image #\d+\]/g)?.length ?? 0) < out.images.length) {
        this.item({ type: 'error', text: 'Claude did not take the image of this message, only its text. Paste the image in its terminal instead.' });
      }
      if (this.busy) this.unread.push(out.text);
      this.lastPrompt = out.text;
      this.ending?.now(); // the turn goes on with it
    } else {
      if (!byUser && this.tookLate(prompt, true)) return;
      if (!this.stopHookRuns()) this.ending?.now(); // else it waits, as in any turn
      if (byUser) {
        this.line.sent();
        this.lastPrompt = prompt.trim();
      }
      if (this.busy) this.unread.push(prompt);
      this.began(byUser ? prompt.trim() : null);
    }
    if (!this.busy) {
      this.atWork = prompt;
      this.works();
    }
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
    this.account?.end();
    this.confirmed(); // what the app has typed may wait in the CLI until this turn is over
    this.busy = true;
    this.planned = 'cut';
    this.escaped = this.outlivesEsc = false;
    this.idleSeen = 0;
    this.ownError = false;
    this.lastWords = this.lastText = '';
    this.dropped = null;
    this.setState('working');
  }

  /* ---------- the hooks ---------- */

  // Most are answered only once what they say counts: the CLI goes on at once, and what it writes then can come in first.
  onHook(call: HookCall): void {
    if (this.learns) return void this.learns.then(() => this.onHook(call)); // the CLI waits, so all stays in order
    const { event, body } = call;
    const back = event === 'UserPromptSubmit' && this.gaveBack(String(body.prompt ?? ''));
    let answers: true | void = undefined; // it does so itself
    try {
      answers = this.heard(call);
    } finally {
      if (!answers && event !== 'PreToolUse' && event !== 'PermissionRequest') call.reply(back ? { decision: 'block', reason: GIVEN_BACK } : undefined);
    }
  }

  private heard(call: HookCall): true | void {
    const { event, body } = call;
    const main = !body.agent_id;
    const startsAgent = body.tool_name === 'Agent' || body.tool_name === 'Task';
    const nudge = event === 'PreToolUse' && startsAgent && main && !this.exited ? (this.options.nudge?.(String(body.tool_input?.description ?? ''), String(body.tool_input?.prompt ?? '')) ?? null) : null;
    if (event === 'PreToolUse' && !this.exited) {
      const no = nudge ?? this.refused.get(String(body.agent_id)) ?? null;
      if (no !== null || !startsAgent) this.answerTool(call, no);
      else this.asksToStart(call, !main, (why) => {
        if (why === null) this.agents.called(String(body.tool_use_id), body.tool_input, main ? null : String(body.agent_id));
        this.answerTool(call, why);
      });
    }
    if (this.exited) return;
    this.alive();
    if (event === 'StatusLine') return this.onStatus(body);
    this.follow(event, body);
    this.readTranscript();
    if (!this.ready) this.started();
    if (main || this.agents.tellsMode(String(body.agent_id), body.permission_mode)) this.settings({ mode: body.permission_mode });
    if (main && typeof body.cwd === 'string') this.folder = body.cwd;
    const callId = String(body.tool_use_id);
    switch (event) {
      case 'SessionStart':
        return main && body.source === 'compact' ? this.emit({ type: 'compacted' }) : undefined;
      case 'UserPromptSubmit':
        return this.took(String(body.prompt ?? ''));
      case 'MessageDisplay':
        return main ? this.onWords(body) : undefined;
      case 'PreToolUse':
        if (main) this.modelWorks();
        else this.agents.report(String(body.agent_id), (subagentOf) => ({ type: 'tool_call', callId, name: String(body.tool_name), input: body.tool_input, subagentOf }));
        return;
      case 'PostToolUse':
      case 'PostToolUseFailure':
        this.haveEnded((b) => b.tool_use_id === body.tool_use_id);
        this.answeredThere(body);
        if (startsAgent) this.agents.returned(callId, body.tool_response);
        if (!main) this.agents.report(String(body.agent_id), () => ({ type: 'tool_result', callId, ok: event === 'PostToolUse', text: responseText(body.error ?? body.tool_response) }));
        return;
      case 'PermissionRequest':
        return this.onRequest(call);
      case 'SubagentStart':
        if (!this.agents.uncalled(body)) return this.agents.started(body);
        this.asksToStart(call, true, (why) => {
          if (why === null) this.agents.started(body);
          else this.refused.set(String(body.agent_id), why); // the CLI starts it all the same: it reads why, and none of its calls goes through
          call.reply(why === null ? undefined : { hookSpecificOutput: { hookEventName: event, additionalContext: why } });
        });
        return true;
      case 'SubagentStop':
        this.agentOver(body);
        return this.agents.stopped(body);
      case 'Stop':
        this.haveEnded((b) => !b.agent_id); // here, not in cliDone: a tool of the next turn may be let go before that
        this.background = Array.isArray(body.background_tasks) ? body.background_tasks.length : 0;
        this.agents.promptEnded(Array.isArray(body.background_tasks) ? body.background_tasks.map((t: Json) => String(t?.id)) : null);
        if (Array.isArray(body.background_tasks) && !this.background) this.emit({ type: 'agents_rest' });
        this.contextWindow = num(body.context_window?.context_window_size) ?? this.contextWindow;
        this.ends(String(body.last_assistant_message ?? ''));
        if (Array.isArray(body.background_tasks)) this.planned = Array.isArray(body.session_crons) ? body.session_crons.length : 'unsaid';
        return;
      case 'StopFailure': {
        const error = String(body.last_assistant_message || body.error || 'The turn ended with an error.');
        if (!main) {
          this.agentOver(body);
          return void this.agents.broke(String(body.agent_id), error);
        }
        this.haveEnded((b) => !b.agent_id);
        this.agents.promptEnded(null);
        return this.ends('', error, body.error === 'rate_limit' && !isClaudeThrottle(error));
      }
    }
  }

  // Nothing of it waits any more.
  private agentOver(body: Json): void {
    this.closeRequests((r) => r.agent === String(body.agent_id));
    this.haveEnded((b) => agentOf(b) === agentOf(body));
  }

  // The session file says that an error ended an agent. A StopFailure that named nobody was of that one, unless the file has an error
  // of the chat itself: then the chat goes on. Should it rest all the same, its turn ends by itself (endsAfterAll).
  private agentBroke(id: string, why: string): void {
    if (!this.agents.broke(id, why) || !this.ending?.failed || this.ownError || !/\bAPI error\b/i.test(why)) return;
    this.dropped = '';
    this.ending.drop();
  }

  // A tool goes on as it would, also to a question, or it is refused. The CLI starts agents in the background otherwise.
  private answerTool(call: HookCall, refused: string | null): void {
    const { tool_name: tool, tool_input: input } = call.body;
    const answer = refused !== null ? { permissionDecision: 'deny', permissionDecisionReason: refused } : (tool === 'Agent' || tool === 'Task') && this.options.answersChat?.() ? { updatedInput: { ...input, run_in_background: false } } : null;
    this.tools.set(call, answer ? { hookSpecificOutput: { hookEventName: 'PreToolUse', ...answer } } : undefined);
    if (this.held === null) this.letGo(call);
    else this.after(HOLD_MS, () => this.letGo(call));
  }

  // `then` hears whether the agent may start: null, or why not. Until then the CLI waits.
  private asksToStart(call: HookCall, inside: boolean, then: (why: string | null) => void): void {
    const gone = new AbortController();
    const may = this.options.mayStartAgent?.(inside, gone.signal) ?? null;
    if (may === null || typeof may === 'string') return then(may);
    this.starts.add(call);
    call.onDropped(() => gone.abort());
    void may.then((why) => void (this.starts.delete(call) && then(why)));
  }

  // The session can change on the screen: /clear starts a new one, /resume or /branch goes to another.
  private follow(event: string, body: Json): void {
    if (event === 'SessionEnd') return;
    const file = typeof body.transcript_path === 'string' ? body.transcript_path : null;
    const expectingFork = !!this.options.forkSession && !this.forked;
    let branched = false;
    if (file && file !== this.tail?.file) {
      const firstTail = !this.tail;
      const switching = !firstTail && body.source !== 'clear';
      // Of a session that was there before (resumed, forked, or branched), only what is new.
      const before =
        body.source === 'resume' ||
        body.source === 'fork' ||
        body.source === 'branch' ||
        switching ||
        (firstTail && (this.options.resumed || !!this.options.forkSession)) ||
        expectingFork;
      const prevFile = this.tail?.file ?? null;
      this.tail?.close();
      const offset = before ? sizeOf(file) : 0;
      this.tail = new Tail(file, offset, () => this.readTranscript(), (line) => this.unreadable(line));
      if (!before) {
        this.lineFilter = null;
      } else if (expectingFork && this.forkFilter) {
        this.lineFilter = this.forkFilter;
      } else {
        // When a forked/branched/resumed file is not on disk yet (or mid-flush), skip copied lines by uuid and timestamp.
        const prevUuids = readLineUuids(prevFile);
        const uuids = new Set(prevUuids);
        if (offset === 0) for (const u of readLineUuids(file)) uuids.add(u);
        this.lineFilter = { uuids, beforeMs: firstTail ? this.startedAt : Date.now(), inPrefix: true };
        // Tell /branch or /fork apart from /resume of another session: by hook source, late file (not on disk yet),
        // or shared copied uuids.
        if (switching) {
          branched =
            body.source === 'branch' ||
            body.source === 'fork' ||
            offset === 0 ||
            sharesHistory(file, prevUuids);
        }
      }
    }
    const id = String(body.session_id ?? this.sessionId);
    if (id === this.sessionId) return;
    if (expectingFork) this.forked = true;
    this.sessionId = id;
    this.cost = null;
    this.costSoFar = expectingFork ? (this.options.costSoFar ?? null) : body.source === 'clear' ? 0 : null;
    if (!branched) this.contextTokens = null;
    this.planned = 'cut';
    this.line.ran();
    this.emit({ type: 'session', sessionId: id, ...(branched ? { branched: true } : {}) });
  }

  private started(): void {
    this.nowReady();
    this.setWaits(null);
    this.options.commands().then(
      (commands) => this.emit({ type: 'commands', commands }),
      () => {},
    );
    this.mountSoon();
  }

  // Whatever keeps its status line away.
  private mountSoon(): void {
    clearTimeout(this.mountTimer);
    this.mountTimer = this.after(MOUNT_MS, () => this.mounted());
  }

  private mounted(): void {
    if (this.takesKeys) return;
    this.takesKeys = true;
    if (!this.ready) this.started();
    this.typeEarly();
    this.pump();
  }

  protected onAsks(asks: StartAsks | null): void {
    if (this.trustAnswer && asks?.of === 'cli') {
      this.held = this.held!.replace(/(?:\r|\x1b[[O][A-D])+$/, ''); // these may be for this question, which stood there a moment before
      this.handBack();
    } else if (this.trustAnswer?.late && asks) this.handBack(); // it stands there again
    if (asks?.of !== 'cli') this.setWaits(asks && TRUST, asks ?? undefined);
    else if (!this.answersAccount()) this.setWaits(ASKS_FIRST);
  }

  private answersAccount(): boolean {
    return !!this.account?.mine && this.status() === 'waiting';
  }

  private notStarted(): void {
    if (this.ready) return;
    // It has a status once it is past its questions.
    if (!this.start.askedWithin(START_MS) && !this.answersAccount()) {
      const idle = this.status() === 'idle';
      this.setWaits(idle ? NO_HOOKS : ASKS_FIRST);
      if (idle) this.typeEarly();
      else if (this.trustAnswer) this.handBack();
    }
    this.after(2_000, () => this.notStarted());
  }

  private onStatus(body: Json): void {
    this.cost = num(body.cost?.total_cost_usd) ?? this.cost;
    if (this.cost !== null && (this.costSoFar === null || (!this.turnOpen && this.cost < this.costSoFar))) this.costSoFar = this.cost;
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
    if (typeof now.mode === 'string') this.mayPlan = (this.mode = now.mode) === 'plan';
    if (typeof now.model === 'string' && !this.mayPlan) this.shown.model = now.model;
    if (typeof now.effort === 'string') this.shown.effort = now.effort;
    if (typeof now.mode === 'string' && this.modeCounts(now.mode)) {
      const mode: PermissionMode = ASKS_NOTHING.includes(now.mode)
        ? 'auto'
        : now.mode === 'acceptEdits'
          ? 'accept_edits'
          : 'manual';
      // Asking less is the user's choice: a key of the user's comes before it, or somebody else called the hook.
      const allowed =
        permissionRank(mode) <= permissionRank(this.shown.mode) ||
        permissionRank(mode) <= permissionRank(this.chosen) ||
        this.line.lastKey > this.stricterAt;
      if (allowed) {
        this.shown.mode = mode;
        if (!this.mayPlan) this.chosen = mode;
      }
      if (mode !== 'auto' && Date.now() - this.line.lastKey > CHOICE_MS) this.stricterAt = Date.now();
    }
    const { model, effort, mode } = this.shown;
    const changed = {
      ...(was.model && model !== was.model ? { model: { id: model!, label: typeof label === 'string' ? label : null } } : {}),
      ...(was.effort && effort !== was.effort ? { effort: effort as Effort } : {}),
      ...(mode !== was.mode ? { permissionMode: mode } : {}),
    };
    if (changed.permissionMode) this.owed = false;
    if (Object.keys(changed).length) this.emit({ type: 'settings', ...changed });
  }

  // While a stricter mode waits for the restart, only one that the user goes to with Shift+Tab takes its place. Plan mode
  // does not: from there the CLI goes back to the looser one by itself.
  private modeCounts(mode: string): boolean {
    const byKey = mode !== this.saidMode && this.modeKey;
    if (mode !== this.saidMode) this.modeKey = false;
    this.saidMode = mode;
    return !this.owed || (byKey && mode !== 'plan');
  }

  // The main model wrote or called a tool. Without a prompt before it, the CLI goes on by itself: it answers what a
  // "!command" of the user printed, for example.
  private modelWorks(): void {
    this.goesOn();
    if (!this.busy) {
      this.began(null);
      this.works();
    }
    this.tookUp();
  }

  // The CLI works after its Stop. If that turn was not over yet, a Stop hook of the user's own sent it back.
  private goesOn(): void {
    const { ending } = this;
    if (ending?.failed || ending?.written) return ending.now();
    if (!ending) return;
    this.dropped = ending.text;
    ending.drop();
  }

  // It did not: that was a late sign of the work before, and no other Stop comes.
  private endsAfterAll(): boolean {
    if (this.ending || this.dropped === null) return false;
    this.ends(this.lastText || this.dropped);
    return true;
  }

  // Can a Stop hook of the user's own still send Claude back to work?
  private stopHookRuns(): boolean {
    return !!this.ending && !this.ending.failed && !this.ending.written && this.status() === 'busy';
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
    this.requests.set(requestId, { call, tool, input, agent: agentOf(call.body), at: Date.now(), shown: false });
    this.hasAsked(call.body);
    this.outlivesEsc = false;
    this.wantsNot();
    this.releaseKeys(); // the next ones answer it
    call.onDropped(() => this.closeRequest(requestId));
    if (tool === QUESTION_TOOL) {
      const questions = toQuestions(input);
      // One it cannot read still shows, raw, so the user can skip it: the CLI waits for an answer.
      this.item({ type: 'question', requestId, questions, ...(questions.length ? {} : { raw: JSON.stringify(input, null, 1) }) });
      return;
    }
    // State first: a listener that answers at once must find the chat waiting.
    this.setState('needs_permission');
    const { cwd, agent_id: agent } = call.body;
    // What was typed there may have been read a moment ago: its transcript tells of that a little later.
    const waits = this.outbox.map((o) => o.text);
    this.emit({ type: 'item', item: { type: 'permission_request', requestId, tool, input }, call: { ...(typeof cwd === 'string' ? { cwd } : {}), byAgent: !!agent, ...(agent ? { agentId: String(agent) } : {}), waits, unsure: [...this.unread] } });
  }

  private answer(requestId: string, decision: Json): void {
    const request = this.requests.get(requestId);
    if (!request) return;
    this.requests.delete(requestId);
    if (decision.behavior === 'allow') this.allowed.push(request);
    request.call.reply({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } });
    this.answered();
  }

  private answered(): void {
    if (this.state === 'needs_permission' && !this.asking()) this.setState(this.turnOpen ? 'working' : 'idle'); // of an agent that works on after the turn
  }

  private closeRequest(requestId: string, answer?: string): void {
    const request = this.requests.get(requestId);
    if (!request) return;
    this.requests.delete(requestId);
    request.call.reply(); // nobody waits for it any more
    this.emit({ type: 'request_closed', requestId, ...(answer ? { answer } : {}) });
    this.answered();
  }

  private closeRequests(which: (r: Request) => boolean): void {
    this.allowed = this.allowed.filter((r) => !which(r));
    for (const [id, r] of [...this.requests]) if (which(r)) this.closeRequest(id);
  }

  private asking(): boolean {
    return [...this.requests.values()].some((r) => r.tool !== QUESTION_TOOL);
  }

  // The tool ran, so its question was answered on the screen: the CLI then leaves the held hook alone.
  private answeredThere(body: Json): void {
    const input = (body.tool_input ?? {}) as Json;
    const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
    const isFor = (r: Request) =>
      r.tool === body.tool_name && r.agent === agentOf(body) && (r.tool === QUESTION_TOOL ? same(r.input.questions, input.questions) : same(r.input, input)); // a question's comes back with the answers in it
    const here = this.allowed.findIndex(isFor);
    if (here >= 0) return void this.allowed.splice(here, 1);
    for (const [id, r] of this.requests) {
      if (!isFor(r)) continue;
      const question = r.tool === QUESTION_TOOL;
      if (!question) this.granted = true;
      const byUser = question && this.line.lastKey >= r.at;
      return this.closeRequest(id, byUser ? Object.values((input.answers ?? {}) as Json).join('; ') : undefined);
    }
  }

  /* ---------- the transcript ---------- */

  private readTranscript(): void {
    this.lines.push(...(this.tail?.read() ?? []));
    if (this.reading) return; // what a line led to asks for more: they follow in order
    this.reading = true;
    // What it writes of the next turn waits until the engine has begun that (goesOnWith).
    while (this.lines.length && !this.next.length) {
      const line = this.lines.shift()!;
      try {
        this.onLine(line);
      } catch (error) {
        // A line this adapter does not understand must never reach the engine as an exception.
        this.unreadable(failedOn(line.type, error));
      }
    }
    this.reading = false;
  }

  // Skips lines copied from the source session when a forked/branched/resumed transcript appears on disk after SessionStart.
  private skipCopied(m: Json): boolean {
    const f = this.lineFilter;
    if (!f) return false;
    if (typeof m.uuid === 'string' && m.uuid && f.uuids.has(m.uuid)) return true;
    if (typeof m.timestamp === 'string') {
      const ts = Date.parse(m.timestamp);
      if (Number.isFinite(ts) && ts < f.beforeMs) return true;
    }
    // Copied header/metadata lines (mode, session-owner, derived-from, permission-mode) have no timestamp or uuid.
    if (m.type === 'permission-mode' && f.inPrefix) return true;
    if (m.type === 'user' || m.type === 'assistant' || m.type === 'system' || m.type === 'attachment') {
      f.inPrefix = false;
    }
    return false;
  }

  private onLine(m: Json): void {
    if (m.isSidechain) return; // a subagent's: its calls come with the hooks
    if (this.skipCopied(m)) return;
    const over = m.type === 'queue-operation' && m.operation === 'enqueue' && notified(m.content);
    if (over) this.emit({ type: 'command_over', task: over.id });
    if (over && over.status === 'failed') this.agentBroke(over.id, over.text);
    this.turnLines.got(m);
    if (m.type === 'assistant') return this.onAssistant(m.message ?? {});
    if (m.type === 'permission-mode') return this.settings({ mode: m.permissionMode });
    this.fromPeers(m);
    if (m.type === 'attachment' && m.attachment?.type === 'queued_command') return this.read(textOf(m.attachment.prompt));
    if (m.type === 'system' && m.subtype === 'turn_duration') {
      this.endsAfterAll();
      if (this.ending) this.ending.written = true;
      return this.settled();
    }
    if (m.type === 'system' && m.subtype === 'compact_boundary') {
      this.contextTokens = num(m.compactMetadata?.postTokens);
      return this.emit({ type: 'compacted', contextTokens: this.contextTokens });
    }
    // What a command of the user's left: it ran, so the line is empty again.
    if (m.type !== 'assistant' && /^\s*<command-name>|^Unknown command/.test(textOf(m.content ?? m.message?.content))) this.line.ran();
    if (m.type !== 'assistant' && /^\s*<command-name>\/add-dir\b/.test(textOf(m.content ?? m.message?.content))) this.granted = true;
    if (m.type === 'system' && m.subtype === 'informational' && this.command) return this.commandDone(String(m.content ?? ''));
    if (m.type !== 'user') return;
    const content = m.message?.content;
    const text = textOf(content);
    if (isStop(m)) {
      this.haveEnded((b, at) => !b.agent_id && at <= Date.parse(m.timestamp)); // what waited in the CLI may use tools already
      return this.stopped();
    }
    const results = Array.isArray(content) ? content.filter((b) => b?.type === 'tool_result') : [];
    for (const block of results) {
      const edit = this.edits.get(String(block.tool_use_id));
      this.edits.delete(String(block.tool_use_id));
      this.haveEnded((b) => b.tool_use_id === block.tool_use_id); // no hook tells of one that was refused by a rule or a hook of the user's
      // toolUseResult describes the message's one result.
      this.item(toolResult(block, edit, results.length === 1 ? m.toolUseResult : undefined, this.options.saveImage));
    }
    if (results.length) return;
    const printed = /<local-command-std(?:out|err)>([\s\S]*?)<\/local-command-std(?:out|err)>/.exec(text);
    if (printed && this.command) return this.commandDone(stripVTControlCharacters(printed[1]!).trim());
    // It runs what waited: the turn before is over.
    if (this.unread.some((u) => squash(text).includes(squash(u)))) {
      if (this.ending) this.ending.now();
      else if (this.interrupting) this.putBack();
    }
    this.read(text);
  }

  // What another Claude chat wrote to this one with Claude Code's own messaging, past the app: it shows who did.
  private fromPeers(m: Json): void {
    for (const peer of peersIn(m, String(m.uuid))) {
      if (this.peers.has(peer.msgId)) continue; // one that waited stands there again once the CLI runs it
      this.peers.add(peer.msgId);
      this.emit({ type: 'item', item: peerNote(peer), peer: true });
    }
  }

  // The model has this message now.
  private read(text: string): void {
    const got = squash(text);
    const isIn = (u: string) => got.includes(squash(u));
    this.unread = this.unread.filter((u) => !isIn(u));
    this.left = this.left.filter((u) => !isIn(u));
  }

  private onAssistant(message: Json): void {
    if (message.model === '<synthetic>') return void (this.ownError = true); // an error or a limit: StopFailure says it
    if (this.busy) this.tookUp();
    const u = message.usage;
    if (u) {
      const input = (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
      this.spent.set(String(message.id), { input, cached: u.cache_read_input_tokens ?? 0, output: u.output_tokens ?? 0 });
      this.contextTokens = input + (u.cache_read_input_tokens ?? 0) + (u.output_tokens ?? 0);
      const used = this.turnOpen && usedBy(message, new Date().toISOString());
      if (used) this.emit({ type: 'used', by: [used] });
    }
    for (const block of Array.isArray(message.content) ? message.content : []) {
      if (block?.type === 'tool_use') {
        const callId = String(block.id);
        const name = String(block.name);
        const input = (block.input ?? {}) as Json;
        if (EDIT_TOOLS.includes(name)) this.edits.set(callId, { name, input });
        this.turnLines.said();
        this.item({ type: 'tool_call', callId, name, input, subagentOf: null });
      } else if (block?.type === 'text' && block.text) {
        this.turnLines.said();
        this.lastWords = squash(block.text);
        this.lastText = block.text;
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
    this.turnLines.begins();
    this.earlier = [];
    this.unread = [];
    this.spent.clear();
  }

  // The CLI says that it is done. Its last lines, and what it cost, come a moment later.
  private ends(text: string, error?: string, limit = false): void {
    this.goesOn();
    if (!this.busy) this.modelWorks();
    this.endedAt = Date.now();
    const parsedLimit = limit ? parseClaudeLimit(null, error) : null;
    const until = Date.now() + STOP_HOOKS_MS;
    const due = () => {
      if (Date.now() < until && this.stopHookRuns()) timer = this.after(SETTLE_MS, due);
      else this.ending?.now();
    };
    let timer = this.after(SETTLE_MS, due);
    const drop = () => {
      this.ending = null;
      clearTimeout(timer);
    };
    const now = () => {
      drop();
      this.readTranscript();
      if (text && !(this.lastWords && squash(text).endsWith(this.lastWords))) {
        this.said = squash(text);
        this.item({ type: 'assistant_text', text });
      }
      this.cliDone(text, error, limit, parsedLimit);
    };
    this.dropped = null;
    this.ending = { text, now, drop, failed: error !== undefined, written: false, cost: false, limit, limitKnown: !!parsedLimit && (!!parsedLimit.model || !!parsedLimit.resetsAt) };
    this.readTranscript();
  }

  private settled(): void {
    if (this.ending?.written && this.ending.cost && (!this.ending.limit || this.ending.limitKnown || this.limitResets)) this.ending.now();
  }

  // Esc, of the user or of the app.
  private stopped(): void {
    if (!this.busy) return;
    if (this.ending) return this.ending.now();
    this.agents.promptEnded(null, true);
    this.cliDone('', this.interrupting ? undefined : INTERRUPTED);
  }

  private cliDone(text: string, error?: string, limit = false, parsedLimit: { model: string | null; resetsAt: string | null } | null = null): void {
    this.busy = false;
    this.dropped = null;
    // An agent that works on still waits for the answer, unless what ended the prompt ended that too.
    const all = limit || this.interrupting || error === INTERRUPTED;
    this.closeRequests((r) => all || !r.agent || !this.agents.works(r.agent));
    if (limit) this.limitMenu = Date.now() + MENU_MS;
    const goesOn = this.unread.length > 0;
    if (this.interrupting) {
      this.left = [...this.next, ...this.left].filter((t) => !this.unread.includes(t));
      this.next = [...this.unread];
    }
    // What the CLI took during this prompt runs now, also after an error. What the app has typed, or types once the line is
    // free, belongs to this turn too. After an Esc of the user that holds only for what a tool alone kept from the CLI.
    if (goesOn || this.outbox[0]?.typed || (this.outbox.length && !limit && (error !== INTERRUPTED || this.outlivesEsc))) {
      if (error) this.item({ type: error === INTERRUPTED ? 'note' : 'error', text: error });
      if (text || (error && error !== INTERRUPTED)) this.earlier.push(text || error!);
      if (!error && !this.interrupting) this.emit({ type: 'answered', waits: [...this.unread, ...this.outbox.map((o) => o.text)] });
      this.atWork = this.unread.join('\n');
      this.unread = [];
      const out = this.outbox[0];
      if (goesOn) this.works();
      else if (out?.sent && !out.stuck) this.confirm(out, CONFIRM_MS, NOT_TAKEN); // the CLI takes it now, or it was lost
      return this.pump();
    }
    if (this.turnOpen) this.endTurn(text, error, limit, parsedLimit);
  }

  private endTurn(resultText: string, error?: string, limit = false, parsedLimit: { model: string | null; resetsAt: string | null } | null = null): void {
    this.outbox.length = 0;
    this.unread = [];
    this.command = null;
    this.confirmed();
    this.setWaits(null);
    this.turnOpen = false;
    const odd = this.turnLines.ends();
    if (!error) this.unreadable(...odd);
    const spent = [...this.spent.values()];
    const open = [...this.requests].flatMap(([id, r]) => (r.agent ? [id] : []));
    const sum = (of: 'input' | 'cached' | 'output') => (spent.length ? spent.reduce((n, s) => n + s[of], 0) : null);
    const before = this.costSoFar ?? 0;
    const costUsd = this.cost === null ? null : this.cost >= before ? this.cost - before : this.cost;
    if (this.cost !== null) this.costSoFar = this.cost;
    if (error) this.item({ type: error === INTERRUPTED ? 'note' : 'error', text: error });
    // Before turn_end, so the core knows the chat is at its limit when the turn ends.
    if (limit) {
      const model = parsedLimit?.model ?? null;
      // For a single-model limit, do not substitute the account's five_hour/seven_day reset time.
      const resetsAt = model ? (parsedLimit?.resetsAt ?? null) : (this.limitResets ?? parsedLimit?.resetsAt ?? null);
      this.emit({ type: 'account_limit', resetsAt, ...(model ? { model } : {}) });
    }
    this.emit({
      type: 'turn_end',
      resultText,
      ...(this.earlier.length ? { earlierText: this.earlier.join('\n\n') } : {}),
      ...(error ? { error } : {}),
      ...(open.length ? { open } : {}),
      usage: {
        inputTokens: sum('input'),
        outputTokens: sum('output'),
        cacheReadTokens: sum('cached'),
        costUsd,
        sessionCostUsd: this.cost,
        contextTokens: this.contextTokens,
        contextWindow: this.contextWindow,
        replies: [...this.spent.keys()],
      },
    });
    if (!this.turnOpen) this.setState(this.asking() ? 'needs_permission' : 'idle'); // a listener may already have started the next prompt
  }

  // A slash command of the app that the CLI ran by itself, without the model.
  private commandDone(text: string): void {
    this.command = null;
    this.turnLines.said(); // the CLI's own words, or none
    this.outbox.shift();
    if (text) this.item({ type: 'assistant_text', text });
    this.cliDone(text);
  }

  // Twice a second: what no hook tells.
  private look(): void {
    this.closeAnswered();
    if (this.ready && this.trustAnswer && this.asks()) this.typeEarly();
    this.giveBack();
    if (!this.turnOpen || this.interrupting) return;
    this.readTranscript();
    const status = this.status();
    if (this.command) {
      const waited = Date.now() - this.command.at;
      if (status === 'waiting' && waited > 1_000) this.commandDone('It opened a menu in its terminal.');
      else if (rests(status) && waited > CONFIRM_MS) this.commandDone('');
      return;
    }
    if (!this.busy || this.ending || !rests(status)) {
      this.idleSeen = 0;
      return;
    }
    if (++this.idleSeen < (this.escaped ? 2 : 6)) return;
    if (this.escaped) {
      // Esc before the model's first word: the prompt stands in the line again, so it is the user's now and not sent again.
      this.line.set(this.lastPrompt);
      this.tookUp();
    } else if (this.endsAfterAll()) return;
    this.stopped();
  }

  /* ---------- the process ---------- */

  // What the CLI says of itself: idle, busy or waiting. Null before it has started, and after its end.
  private status(): string | null {
    const status = this.entry()?.status;
    return typeof status === 'string' ? status : null;
  }

  private entry(): Json | null {
    try {
      return JSON.parse(readFileSync(path.join(this.options.configRoot, 'sessions', `${this.pty.pid}.json`), 'utf8')) as Json;
    } catch {
      return null;
    }
  }

  protected onEnd(): void {
    this.next = [];
    this.readTranscript();
    clearInterval(this.lookTimer);
    this.account?.end();
    this.agents.close();
    this.tail?.close();
    ownPids.delete(this.pty.pid);
    for (const call of [...this.starts, ...this.tools.keys(), ...[...this.requests.values()].map((r) => r.call)]) call.reply();
    this.starts.clear();
    this.requests.clear();
    this.options.onExit();
  }
}

const agentOf = (body: Json): string | null => (body.agent_id ? String(body.agent_id) : null);
const rests = (status: string | null): boolean => status === 'idle' || status === 'shell'; // no turn runs

const isStop = (m: Json): boolean => m.type === 'user' && !m.isSidechain && (!!m.interruptedMessageId || /^\s*\[Request interrupted by user/.test(textOf(m.message?.content)));

// The same in pieces, for a session at whose size the engine would stand still (they get hundreds of MB). A quote inside a
// text of the file is escaped, so only a key matches.
const UUID = /"uuid":"([^"\\]+)"/g;
const UUID_MAX = 200; // letters that a match cut in two can have
async function addLineUuids(file: string, ids: Set<string>): Promise<void> {
  let rest = '';
  try {
    for await (const piece of createReadStream(file, { encoding: 'latin1', highWaterMark: 1 << 20 }) as AsyncIterable<string>) {
      const text = rest + piece;
      for (const m of text.matchAll(UUID)) ids.add(m[1]!);
      rest = text.slice(-UUID_MAX);
    }
  } catch {
    // As in readLineUuids.
  }
}

function readLineUuids(file: string | null): Set<string> {
  const ids = new Set<string>();
  if (!file) return ids;
  try {
    for (const raw of readFileSync(file, 'utf8').split('\n')) {
      const m = parseLine(raw);
      if (typeof m?.uuid === 'string' && m.uuid) ids.add(m.uuid);
    }
  } catch {
    // Source file missing or unreadable: timestamp cutoff still protects copied lines.
  }
  return ids;
}

// True when `file` holds copied lines from the previous session.
function sharesHistory(file: string, prevUuids: ReadonlySet<string>): boolean {
  try {
    for (const raw of readFileSync(file, 'utf8').split('\n')) {
      const m = parseLine(raw);
      if (!m) continue;
      if (typeof m.uuid === 'string' && prevUuids.has(m.uuid)) return true;
    }
  } catch {
    return false;
  }
  return false;
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  return Array.isArray(content) ? content.map((b) => (typeof b?.text === 'string' ? b.text : '')).join('\n') : '';
}

// What a subagent's tool returned, as the hook has it.
function responseText(response: unknown): string {
  if (typeof response === 'string') return response;
  const r = (response ?? {}) as Json;
  if (typeof r.stdout === 'string') return [r.stdout, r.stderr].filter(Boolean).join('\n');
  if (typeof r.file?.content === 'string') return r.file.content;
  const blocks = Array.isArray(r) ? r : r.content;
  const image = r.type === 'image' || (Array.isArray(blocks) && blocks.some((b) => b?.type === 'image'));
  return textOf(blocks) || (image ? '[image omitted]' : capText(JSON.stringify(r), ODD_RESULT_MAX));
}
