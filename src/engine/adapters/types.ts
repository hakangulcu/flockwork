// The contract between the engine core and the provider adapters (Claude, Gemini).
// The core only talks to chats through these types; the adapters only talk to the CLIs.

import type {
  Account,
  Effort,
  ExistingChat,
  ImageRef,
  LimitWindow,
  ModelInfo,
  PermissionMode,
  Provider,
  SlashCommand,
  TranscriptItem,
} from '../../shared/protocol.js';

// An ask waits this long for the answer inside the tool call, then returns a ticket
// and the asker is woken once when the answer comes.
export const ASK_WAIT_MS = 8 * 60_000;
// agy ends any MCP tool call after 3 minutes and ACP gives no way to raise that: a Gemini chat's ask returns its
// ticket before then.
export const GEMINI_ASK_WAIT_MS = 150_000;
// Claude's CLI ends an MCP call that sends no response or progress for 5 minutes, whatever MCP_TOOL_TIMEOUT says: a
// Claude chat's waiting ask reports progress this often.
export const ASK_PROGRESS_MS = 60_000;
// Adapters must let a tool call of the app's MCP server run at least this long.
export const TOOL_TIMEOUT_MS = 15 * 60_000;

export interface AccountProbe {
  installed: boolean; // the CLI was found; false: nothing else could be read
  signedIn: boolean | null; // null: the CLI could not be asked, or did not say
  plan: string | null;
  models: ModelInfo[];
  cliVersion: string | null;
  testedVersion: boolean; // false: the app warns that this CLI version is untested
}

export interface StartOptions {
  account: Account;
  cwd: string;
  model: string;
  effort: Effort | null;
  permissionMode: PermissionMode;
  // Every chat but a task's coder reads only: its edit tools are off (plan rule 1). Shell commands stay allowed.
  readOnly: boolean;
  resumeSessionId: string | null; // continue this session; null = a new chat
  // Claude: the session's running cost total as its CLI last reported it, in any process: a resumed CLI reports the
  // session's total, so the first turn costs only what it adds.
  sessionCostUsd?: number;
  // The app's intro, the chat's card and the merged rule text.
  // Claude: appended to the system prompt. Gemini: sent ahead of the first prompt of a new session.
  instructions: string;
  // The app's MCP server for this chat. The chat's own MCP servers stay loaded too.
  mcp: { name: string; url: string; headers: Record<string, string> };
  // Keeps an image a tool returned (base64) as a file and returns its reference for the transcript;
  // null when it is not kept (too large, an unknown type): the adapter then says so in the result text.
  saveImage(mimeType: string, base64: string): ImageRef | null; // the engine reads the type from the bytes
}

// An image the user sends with a message.
export interface PromptImage {
  mimeType: string;
  data: string; // base64
}

export interface TurnUsage {
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  costUsd: number | null;
  sessionCostUsd?: number | null; // Claude: the CLI's running cost total after this turn, kept for the next process
  contextTokens: number | null;
  contextWindow: number | null;
}

export type ChatProcessEvent =
  | { type: 'session'; sessionId: string } // as soon as the CLI reports it
  | { type: 'item'; item: TranscriptItem }
  | { type: 'state'; state: 'working' | 'needs_permission' | 'idle' }
  | { type: 'turn_end'; resultText: string; usage: TurnUsage }
  | { type: 'limits'; fiveHour: LimitWindow | null; weekly: LimitWindow | null }
  | { type: 'account_limit'; resetsAt: string | null } // the account hit its limit; the turn could not run
  | { type: 'commands'; commands: SlashCommand[] } // the chat's slash commands, whenever the CLI reports them
  | { type: 'image_input'; supported: boolean } // whether prompts may carry images (Gemini: as agy advertises)
  | { type: 'exit'; code: number | null; error: string | null }; // without a stop() call this means crashed

export interface ChatProcess {
  readonly provider: Provider;
  // Start a turn. The core calls it only when the chat is not in a turn.
  prompt(text: string, images?: PromptImage[]): void;
  // A message from the user while a turn runs: delivered as soon as the CLI allows.
  sendNow(text: string, images?: PromptImage[]): void;
  answerPermission(requestId: string, allow: boolean): void;
  // The user's answer to a 'question' item: question text -> answer. Null refuses the question (the user skipped it,
  // or it could not be read); `note` then says why or holds the user's own words.
  answerQuestion(requestId: string, answers: Record<string, string> | null, note?: string): void;
  setModel(model: string): Promise<void>;
  setEffort(effort: Effort): Promise<void>;
  setPermissionMode(mode: PermissionMode): Promise<void>;
  interrupt(): Promise<void>; // end the current turn, keep the chat
  stop(): Promise<void>; // end the process; the session can be continued later
  kill(): Promise<void>; // for a stop that takes too long: ends the process and everything below it, in any group
  on(listener: (event: ChatProcessEvent) => void): () => void; // returns unsubscribe
}

export interface Adapter {
  readonly provider: Provider;
  probe(account: Account): Promise<AccountProbe>; // no model call, no tokens
  start(options: StartOptions): Promise<ChatProcess>;
  // Chats already on this Mac. Metadata only: never return or store message content beyond the title.
  listExisting(account: Account): Promise<ExistingChat[]>;
}

export type Adapters = Record<Provider, Adapter>;
