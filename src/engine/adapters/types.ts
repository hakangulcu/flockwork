// The contract between the engine core and the provider adapters (Claude, Gemini, Codex).
// The core only talks to chats through these types; the adapters only talk to the CLIs.

import type { Process } from './common.js';
import type {
  Account,
  Chat,
  ChatPull,
  Effort,
  ExistingChat,
  Id,
  ImageRef,
  IsoTime,
  LimitWindow,
  LocalAccountStatus,
  LocalProbeResult,
  ModelInfo,
  PermissionMode,
  Provider,
  SlashCommand,
  TranscriptItem,
} from '../../shared/protocol.js';
import type { FolderTrust } from './folder-question.js';
import type { AsksTrust } from './start-screen.js';
import type { TurnState, UnreadableLine } from './unreadable.js';

// An ask waits this long for the answer inside the tool call, then returns a ticket
// and the asker is woken once when the answer comes.
export const ASK_WAIT_MS = 8 * 60_000;
// agy ends any MCP tool call after 3 minutes and ACP gives no way to raise that: a Gemini chat's ask returns its
// ticket before then.
export const GEMINI_ASK_WAIT_MS = 150_000;
// Claude's CLI ends an MCP call that sends no response or progress for 5 minutes, whatever MCP_TOOL_TIMEOUT says: a
// Claude chat's waiting ask reports progress this often.
export const ASK_PROGRESS_MS = 60_000;
// A chat in a turn whose CLI sent nothing for this long counts as quiet: whoever waits on it is told, else the user.
// Claude's CLI sends a line about every second while it thinks and every 30 s while a command runs (2.1, measured), so
// this is mostly about agy, which sends nothing while a command runs.
export const QUIET_MS = 5 * 60_000;
export const QUIET_CHECK_MS = 5_000;
// An interrupted turn must end within this; then the CLI and everything below it is ended. Both CLIs took under 1 s.
export const INTERRUPT_MS = 10_000;
// Adapters must let a tool call of the app's MCP server run at least this long.
export const TOOL_TIMEOUT_MS = 15 * 60_000;

export interface AccountProbe {
  installed: boolean; // the CLI was found; false: nothing else could be read
  signedIn: boolean | null; // null: the CLI could not be asked, or did not say
  plan: string | null;
  email?: string | null;
  orgName?: string | null;
  loginExpiresAt?: string | null;
  models: ModelInfo[];
  cliVersion: string | null;
  testedVersion: boolean; // false: the app warns that this CLI version is untested
  shareSettings?: boolean; // Gemini secondary account: current sharing choice with ~/.gemini
  securityWarning?: string | null; // Gemini secondary account: plain warning when managed files diverged or hooks are weaker
  localStatus?: LocalAccountStatus | null; // Local accounts: reachability and loaded models
}

// Positive error thrown by an adapter when the CLI itself rejected loading/opening a resumed conversation (e.g. session/load).
export class SessionLoadError extends Error {
  readonly code = 'SESSION_LOAD_FAILED';
  constructor(message: string) {
    super(message);
    this.name = 'SessionLoadError';
  }
}

export function isSessionLoadError(err: unknown): err is SessionLoadError {
  return err instanceof SessionLoadError || (!!err && typeof err === 'object' && (err as { code?: unknown }).code === 'SESSION_LOAD_FAILED');
}

export type SignInMethod = 'claudeai' | 'console' | 'sso';

// An interactive CLI login running in a PTY (claude auth login / agy login).
// Its output holds one-time URLs: never logged, never stored, only streamed to a window that opens Show CLI.
export interface AuthProcess {
  readonly pid: number | null;
  readonly screen: ChatScreen;
  readonly done: Promise<{ code: number | null; signal?: number }>;
  cancel(): Promise<void>;
}

export interface StartOptions {
  account: Account;
  cwd: string;
  // Main repository checkout path when `cwd` is a task worktree (used to carry over gitignored repo settings).
  repoPath?: string;
  trusted?: boolean; // the user trusts the project: what its files name may run
  model: string;
  effort: Effort | null;
  permissionMode: PermissionMode;
  // Every chat but a task's coder reads only: its edit tools are off (plan rule 1), in its subagents too. Shell commands
  // stay allowed.
  readOnly: boolean;
  // Folders of the user's in which its edit tools change nothing (mix.ts). Only Claude's CLI refuses it by itself.
  noEdits?: string[];
  // What the company's rules forbid, for the CLI to refuse by itself: git push, or Auto chosen on its own screen.
  forbids?: { push?: true; auto?: true };
  // Codex: folders that this chat may not read, as its sandbox lets it read the whole disk otherwise (codex-gate.ts).
  closed?: string[];
  resumeSessionId: string | null; // continue this session; null = a new chat
  // Claude: pass --fork-session with --resume so the CLI forks under a new session id.
  forkSession?: boolean;
  // Claude: that session is the app's own copy, made when it moved the chat here from another account. On a screen the CLI
  // asks about that before the first prompt, and the adapter answers (claude-account.ts).
  movedHere?: boolean;
  // Claude: the session's running cost total as its CLI last reported it, in any process: a resumed CLI reports the
  // session's total, so the first turn costs only what it adds.
  sessionCostUsd?: number;
  // The app's intro, the chat's card and the merged rule text.
  // Claude: appended to the system prompt. Gemini: sent ahead of the first prompt of a new session; on a screen, a rule of
  // the app's plugin.
  instructions: string;
  // The app's MCP server for this chat. The chat's own MCP servers stay loaded too.
  mcp: { name: string; url: string; headers: Record<string, string> };
  // The chat itself is about to start a subagent for this job: what to refuse that with, once, or null to let it go. Only a Claude chat
  // on a screen asks; the others have the instructions.
  nudge?(title: string, prompt: string): string | null;
  // An agent is about to start: one of the chat's own, or (inside) one that an agent of it starts. Null lets it go, a text is why it
  // may not; a promise: the user is asked first, and the agent waits. gone: its CLI does not wait any more. Asked by the same chats.
  mayStartAgent?(inside: boolean, gone: AbortSignal): string | null | Promise<string | null>;
  // Does another chat wait for what the current turn says? Then no subagent may be left running when it ends: a Claude chat
  // on a screen starts them all in the foreground, and a Gemini chat there also waits for its commands in the background.
  answersChat?(): boolean;
  // On a screen: the folders that a question of the CLI about its folder may name, and whether the user trusts their project:
  // then the adapter answers it (start-screen.ts). Null: the user does, on the screen. Asked while the question stands there.
  folderTrust?(): FolderTrust | null;
  // Run the CLI on a screen of its own, this large, as in a terminal. Null: without one.
  screen?: { cols: number; rows: number } | null;
  // Keeps an image a tool returned (base64) as a file and returns its reference for the transcript;
  // null when it is not kept (too large, an unknown type): the adapter then says so in the result text.
  saveImage(mimeType: string, base64: string): ImageRef | null; // the engine reads the type from the bytes
}

// An image the user sends with a message.
export interface PromptImage {
  mimeType: string;
  data: string; // base64
}

// What one reply of a model used. id: the same wherever that reply is read again, also in a copy of the session.
export interface Used {
  id: string;
  at: IsoTime;
  input: number; // with what went into the cache
  output: number;
  cached: number | null; // read from the cache
  agent?: string; // the agent of the chat that it is of
}

export interface TurnUsage {
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  costUsd: number | null;
  sessionCostUsd?: number | null; // Claude: the CLI's running cost total after this turn, kept for the next process
  contextTokens: number | null;
  contextWindow: number | null;
  replies?: string[]; // Claude: the ids of the replies that are in it, to know them in its session file
}

export interface RequestCall {
  cwd?: string;
  byAgent?: boolean;
  agentId?: string; // which one, where the CLI says it
  // Texts of prompt() and sendNow() that the model had not read when it asked, and those of which that is not known. Missing: the
  // adapter cannot tell.
  waits?: string[];
  unsure?: string[];
}

export type ChatProcessEvent =
  | { type: 'session'; sessionId: string; branched?: boolean } // as soon as the CLI reports it; branched: /branch or /fork on screen keeps context
  // call, of a permission request: the folder it runs in, where the CLI says it, and whether an agent of the chat makes it.
  // peer: a message of another Claude chat, with Claude Code's own messaging.
  | { type: 'item'; item: TranscriptItem; call?: RequestCall; peer?: true }
  // What the main model is writing, all of this piece so far; its 'item' follows. Only to look at: an error can still take
  // its place, so it is no sign that the chat took up what it was given ('works' is).
  | { type: 'partial'; kind: 'assistant_text' | 'thinking'; text: string }
  | { type: 'state'; state: 'working' | 'needs_permission' | 'idle' }
  // earlierText: final texts the turn had already when a message sent during it made it go on; resultText is the last.
  // error: the turn broke off with it. open: the requests that stay open, of agents that work on.
  | { type: 'turn_end'; resultText: string; earlierText?: string; error?: string; open?: string[]; usage: TurnUsage }
  | { type: 'used'; by: Used[] } // Claude: a reply of the turn that runs, for when no turn_end comes. Gemini: by the chat's agents, as no turn_end has it; of Claude's their files tell (agent-files.ts)
  | { type: 'works' } // the chat's main model wrote, thought or called a tool: not a subagent, a tool's result, an error or a limit
  // The CLI ended a prompt without an error and goes on in the same turn with what `waits` there: the model has read and
  // answered what else was sent into this turn.
  | { type: 'answered'; waits: string[] }
  // The CLI put a summary in place of what the chat had read; Gemini's does not say so. contextTokens: what is left of it, once known.
  | { type: 'compacted'; contextTokens?: number | null }
  | { type: 'command_over'; task: string } // a command of the chat in the background ended, by the id that its result named
  | { type: 'agents_rest' } // the CLI says that none of the chat's agents runs
  | { type: 'alive' } // the CLI sent something, whatever it was
  | { type: 'limits'; fiveHour: LimitWindow | null; weekly: LimitWindow | null }
  | { type: 'account_limit'; resetsAt: string | null; model?: string | null } // the account or one model hit its limit; the turn could not run
  | { type: 'commands'; commands: SlashCommand[] } // the chat's slash commands, whenever the CLI reports them
  | { type: 'image_input'; supported: boolean } // whether prompts may carry images (Gemini: as agy advertises)
  // byUser: the user ended it on its screen (/exit); else, without a stop() call, this means crashed
  // signal: what ended it, when one did; a screen gives its number
  // asked: it ended before it had started, at a question on its screen
  | { type: 'exit'; code: number | null; signal?: string | number; error: string | null; byUser?: boolean; asked?: boolean }
  | { type: 'started' } // a CLI on a screen is past what it asks first: `sessionOpened` is true from here on
  | { type: 'unreadable'; lines: UnreadableLine[] } // of what the CLI wrote; the ones after them are read
  // Only a CLI with a screen of its own sends these, as the user can use it there without the app:
  // Not from prompt() or sendNow(). Outside a turn it starts one, which ends with a turn_end like any other. Null: the CLI
  // went on by itself, e.g. because a background task ended.
  | { type: 'typed'; text: string | null }
  // Answered on the screen, or withdrawn: that also without a screen. allow: by what the user chose in the app.
  | { type: 'request_closed'; requestId: string; answer?: string; allow?: boolean }
  | { type: 'settings'; model?: { id: string; label: string | null }; effort?: Effort; permissionMode?: PermissionMode } // changed on the screen
  | { type: 'folder_answered' } // the app said yes to the CLI's question about the folder, as the user trusts the project
  // What the user must do on the screen before the CLI starts, or before a message can go in. trust: it is the question about
  // the folder.
  | { type: 'waits'; why: string | null; trust?: AsksTrust };

// The terminal a CLI draws on. Only the user's window reads it or types into it: no tool and no other chat.
export interface ChatScreen {
  readonly size: { cols: number; rows: number };
  readonly text: string; // all a terminal needs to show it as it is now
  onData(listener: (data: string) => void): void; // what is drawn from now on
  type(data: string): void; // the user's keys and pastes
  resize(cols: number, rows: number): void;
  repaint(): void; // draws it again when `text` may lack something: its oldest part is not kept for ever
  // Only of the user's own terminal (terminal-copies.ts), which leads: `text` in the sizes that it was drawn at, and when that changes.
  readonly parts?: ScreenPart[];
  onSize?(listener: () => void): void;
}

export interface ScreenPart {
  size: { cols: number; rows: number };
  data: string;
}

export interface ChatAtRest {
  contextTokens: number | null;
  permissionMode: PermissionMode; // a new process starts with it
  scheduled(): boolean;
}

export interface ChatProcess {
  readonly provider: Provider;
  readonly pid: number | null;
  readonly screen?: ChatScreen;
  // False while a screen CLI is still starting and has not yet opened its session; true once loaded/opened.
  readonly sessionOpened?: boolean;
  // Start a turn. The core calls it only when the chat is not in a turn.
  prompt(text: string, images?: PromptImage[]): void;
  // A message while a turn runs, from the user or another chat: part of that turn, read at the CLI's next step (Claude:
  // the next tool boundary, so not while a call runs; agy: also while a command runs).
  sendNow(text: string, images?: PromptImage[]): void;
  answerPermission(requestId: string, allow: boolean): void;
  // The user's answer to a 'question' item: question text -> answer. Null refuses the question (the user skipped it,
  // or it could not be read); `note` then says why or holds the user's own words.
  answerQuestion(requestId: string, answers: Record<string, string> | null, note?: string): void;
  // 'restart': this CLI takes it only when it starts. The engine then ends it and continues the session, once canRestart().
  setModel(model: string): Promise<void | 'restart'>;
  setEffort(effort: Effort): Promise<void | 'restart'>;
  setPermissionMode(mode: PermissionMode): Promise<void | 'restart'>;
  canRestart?(): boolean; // nothing would be lost: no turn, no background task, nothing half typed
  readonly runsIn?: PermissionMode; // the mode it is in until then
  restartNeeds?(): string | null; // what the user can do so that it can; null: nothing, or only wait
  // May the app end it while nobody needs it, and go on later in a new process, as if nothing had happened? So nothing of it
  // may be planned for later either, and the new one must start in the same mode, without a question to the user. In doubt, no.
  // Missing: never. scheduled: did the chat ever order a prompt for later? Asked where the CLI does not say what is left of that.
  canSleep?(chat: ChatAtRest): boolean;
  // End the current turn and the command that runs in it, keep the chat. Returns the sendNow texts the CLI had not read.
  interrupt(): Promise<string[]>;
  // Which of those the CLI runs by itself now, as its next turn: right after an interrupt, where it cannot give them back.
  goesOnWith?(): string[];
  // End the turn, the process and everything it runs; the session can be continued later. Resolves when all is gone.
  stop(): Promise<void>;
  kill(): Promise<void>; // for a stop that takes too long: ends the process and everything below it, in any group
  on(listener: (event: ChatProcessEvent) => void): () => void; // returns unsubscribe
}

export interface ImportedTranscriptEntry {
  at: IsoTime;
  item: TranscriptItem;
  key?: string; // line deduplication key (Claude uuid or raw-line hash), kept out of stored transcript items
  use?: Used; // of the reply that it is a part of
  peer?: PeerLine; // Claude: a message this chat sent to, or got from, another Claude chat with Claude Code's own messaging
  ran?: { command: string; cwd: string | null }; // Claude: the command of this call, whole, and the folder of the shell then
  starts?: string; // Claude: this chat started another one in the Claude app: the id that one has there
}

// One side of a message between two Claude chats outside the app (Claude Code's SendMessage). msgId is the same on both
// sides. sent: `to` is the recipient's name as the sender gave it. received: `fromPid` and `fromSocket` name the sender's
// process, `fromName` its name.
// app: the id that the other chat has in the Claude app (claude-app.ts). A message that went through that app names no
// process, and nothing on its two sides is the same but the text: apart is true, and msgId is that of the one side.
export interface PeerLine {
  msgId: string;
  side: 'sent' | 'received';
  to?: string;
  fromPid?: number;
  fromSocket?: string;
  fromName?: string;
  app?: string;
  apart?: true;
  waits?: true; // sent: the Claude app said that it holds the message until that chat is free
  summary: string | null;
  text: string;
}

// Persisted file cursor for live-following an outside chat without duplicating lines across ticks or restarts.
export interface FollowCursor {
  file: string;
  dev: number;
  ino: number;
  offset: number; // byte offset immediately after the last complete '\n'-terminated line parsed
  seenKeys: string[]; // recent line keys (bounded) for dedup across file shrink/replace/re-import
  lastAt: IsoTime;
  inTurn: boolean;
  step: { text: string; since: IsoTime } | null;
  claudeCalls?: { callId: string; name: string; stepText: string; since: IsoTime; edit?: boolean; input?: Record<string, unknown> }[];
  geminiCalls?: { callId: string; name: string; stepText: string; since: IsoTime; args: Record<string, unknown> }[];
  // Codex. shown: the transcript has the call. behind: it runs on, and the model got its first result.
  codexCalls?: { callId: string; name: string; stepText: string; since: IsoTime; shown?: true; behind?: true }[];
  lastActivityMs?: number;
  tasks?: { id: string; text: string; since: IsoTime }[]; // Gemini: what runs on behind its turn: commands and subagents
  agents?: Record<string, number>; // Claude and Codex: the offset in the file of each subagent
  // The app's own turns are in the same file. own: one runs, or the app ended in it. floor: up to this time the lines are in
  // the transcript already; with `gate` they are up to the next prompt.
  own?: boolean;
  floor?: IsoTime | null;
  gate?: boolean;
  ownTo?: number; // with `gate`: the size of the file when the app's own CLI ended, so all behind it is of an outside one
  lines?: TurnState; // of the turn that runs
  failed?: { at: IsoTime; text: string } | null; // Gemini: the last step of the turn ended with this, and nothing came after it yet
}

// What a CLI that runs outside the app says of itself, apart from its session file.
export interface OutsideStatus {
  state: 'busy' | 'idle' | 'shell' | 'waiting'; // shell: its turn is over, a command of it runs on; waiting: for the user
  at: number; // since when, in ms
}

// A CLI process outside the app, and the session it has open.
export interface OpenSession {
  pid: number;
  sessionId: string | null; // null: none now, e.g. right after /clear
  accountId: Id | null; // null: the CLI has written nothing of the session yet, so nothing says whose it is
  cwd: string;
  name: string | null; // what the CLI calls it before the session has a title
  where: NonNullable<Chat['found']>;
  runsOn?: Id | null; // Chat.runsOn
  headless: boolean; // nobody sits at it: it runs one prompt, or a program drives it
}

// untitled: its file holds nothing to name it by yet; the title is what its CLI calls it, if it does. byWords: the title is made
// of its first message, and the session can still get one of its own. titled: it has a title of its own,
// by the user or the CLI; without any of the three nobody looked. first: how that message begins, as it is.
// unplaced: its file is in the folder of another cwd, which no line of it names yet.
export type DescribedSession = ExistingChat & { untitled?: boolean; byWords?: boolean; titled?: boolean; first?: string; unplaced?: boolean };

export interface ImportedTranscript {
  entries: ImportedTranscriptEntry[]; // oldest first, capped
  truncated: boolean; // earlier part of the session was left out
  userPrompts: string[]; // real user prompts in order, for the default card
  model?: string | null; // latest model seen in what was read, when the shorter list scan missed it
  costUsd?: number | null; // Claude: last valid cost-state totalCostUSD seen in the file
  contextTokens?: number | null; // Claude: what its last turn read
  pulls?: ChatPull[]; // Claude: that the file names
  cursor?: FollowCursor | null; // offset and parser state at end of read, for live following
}

export type LimitsRead =
  | { fiveHour: LimitWindow | null; weekly: LimitWindow | null; models?: Record<string, LimitWindow> }
  | 'unsupported'
  | null;

// One question to a model, without a chat.
export interface LoneQuestion {
  model: string;
  effort: Effort;
  system: string; // one line, in the place of all that the CLI would tell its model
  text: string;
}
export interface LoneUsage {
  input: number | null; // null: the CLI did not say
  output: number | null;
  cached: number | null; // read from the cache
  costUsd: number | null;
}
// why: 'cli': it does not know one of the switches, and asked no model. limit: the account or this model there is used up. refused: the
// model would not read it: that is its answer.
export type LoneAnswer = { text: string; usage: LoneUsage } | { why: 'cli' | 'limit' | 'refused' | 'failed'; resetsAt?: string | null; usage?: LoneUsage };

export interface Adapter {
  readonly provider: Provider;
  probe(account: Account, options?: { signal?: AbortSignal }): Promise<AccountProbe>; // no model call, no tokens
  // Probes a local model endpoint read-only before an account is added.
  probeUrl?(kind: 'ollama' | 'server', baseUrl: string, options?: { signal?: AbortSignal }): Promise<LocalProbeResult>;
  // Reads the account's limits without a chat and without spending tokens, when this CLI can.
  // 'unsupported': this CLI cannot report them at all; null: failed, slow, signed out or missing.
  readLimits?(account: Account, options?: { signal?: AbortSignal; timeoutMs?: number }): Promise<LimitsRead>;
  // The model gets no tools, and nothing of the user's or of a project: no settings, hooks, servers, commands or memory. No session is
  // kept. Never throws.
  askAlone?(account: Account, question: LoneQuestion, options?: { signal?: AbortSignal; timeoutMs?: number }): Promise<LoneAnswer>;
  // Interactive CLI sign-in in a PTY (window command only).
  signIn?(account: Account, options?: { method?: SignInMethod; screen?: { cols: number; rows: number } }): Promise<AuthProcess>;
  // Non-interactive CLI sign-out (window command only).
  signOut?(account: Account, options?: { signal?: AbortSignal; timeoutMs?: number }): Promise<void>;
  start(options: StartOptions): Promise<ChatProcess>;
  // Chats already on this Mac. Metadata only: never return or store message content beyond the title.
  listExisting(account: Account): Promise<ExistingChat[]>;
  // Fast check of which of `sessionIds` are currently open outside the app (no full session scan). `look`: one of the
  // regular looks, which may answer from what it knows as long as nothing changed on disk; else it is asked anew.
  // ownUntil: when the app itself last wrote a session (ms). copied: how the lock file and the logs of one stood when the app
  // had copied it there; while they stand so, nobody else used it.
  openElsewhereIds?(account: Account, sessionIds: readonly string[], opts?: { look?: boolean; ownUntil?: ReadonlyMap<string, number>; copied?: ReadonlyMap<string, string> }): Promise<ReadonlySet<string>>;
  // What this provider's CLIs outside the app have open now, on any of these accounts. Asked at every look: read only, and
  // cheap while nothing changes. Throws when it cannot tell. asked: which of those nobody sits at are worth asking for,
  // where that costs something; without it, none.
  openSessions?(accounts: readonly Account[], processes: readonly Process[], asked?: (p: Process) => boolean): Promise<OpenSession[]>;
  // Cheap, and asked before each of these looks: a text for each of these CLIs that runs, which begins with its pid, and for
  // what else changes when one starts. A new one says that the list of processes must be read again. Null: it cannot tell.
  openSigns?(accounts: readonly Account[]): Promise<string[] | null>;
  // One of them, as listExisting gives it. Null: there is nothing to show yet.
  describeSession?(account: Account, session: OpenSession & { sessionId: string }): Promise<DescribedSession | null>;
  // Claude: what a session wrote to other Claude chats, and got from them, since this time (ms).
  peerLines?(account: Account, sessionId: string, since: number): Promise<ImportedTranscriptEntry[]>;
  // Of a session that is open outside. Null: the CLI does not say.
  outsideStatus?(sessionId: string): Promise<OutsideStatus | null>;
  // Gemini: which of these sessions, chats or subagents, wait for the user's permission or answer. None: also when nobody can tell.
  waitForUser?(account: Account, sessionIds: readonly string[]): ReadonlySet<string>;
  // When the process that has it open began (ms). Null: not known yet.
  openSince?(sessionId: string): number | null;
  // Resolves the session transcript file path on disk (read only), if available.
  sessionFile?(account: Account, sessionId: string, cwd: string): string | null;
  // Whose sign-in the last of a session in this account's folder used, where that is not the account's own: Chat.runsOn.
  ranOn?(accounts: readonly Account[], account: Account, sessionId: string, cwd: string): Promise<Id | null | undefined>;
  // Reads recent transcript items of an existing session on disk (read only). Null when no session file is available.
  readTranscript?(account: Account, sessionId: string, cwd: string): Promise<ImportedTranscript | null>;
}

export type Adapters = Record<Provider, Adapter>;
