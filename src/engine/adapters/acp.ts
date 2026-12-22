// What the app needs to run any program that speaks the Agent Client Protocol (ACP). The chat itself is in acp-chat.ts.
// A vendor's adapter supplies an AcpProgram and keeps what is its own: accounts, sign-in, limits, log files, its screen.

import type { LimitWindow, PermissionMode, Provider, TranscriptItem } from '../../shared/protocol.js';
import type { UnreadableLine } from './unreadable.js';

type Json = Record<string, any>;

// One program, for one chat. What is optional may be left out when the program has nothing of the kind.
export interface AcpProgram {
  provider: Provider;
  name: string; // what the user knows it by, in the texts of errors: "agy could not open the chat"
  // The ids of its session config options, as session/new lists them. One that the session does not have is passed over when
  // the chat opens, and is an error when the user changes it.
  optionIds: { model: string; effort: string; mode: string };
  // The value of its mode option for the app's mode. readOnly: a chat that may not change files needs the mode in which the
  // program asks before every change, whatever `mode` says: the app refuses there, and it can refuse only what it is asked.
  mode(mode: PermissionMode, readOnly: boolean): string;
  // Does it take a second session/prompt while one runs, and read it at its next step? The earlier request must then end
  // without ending the turn. ACP does not promise this. False: a message waits for the end of the turn.
  promptsInTurn: boolean;
  // Is this error of a prompt the account's limit? ACP has no code for it.
  isLimit(error: string): boolean;
  // The MCP server and tool behind a tool call, from what it was given (rawInput). Null: another tool. Without it the app does not
  // know its own tools: each call of them asks the user, and a chat that reads only cannot use them.
  mcpTool(input: Json): { server: string; tool: string } | null;
  // The exit code of a command in a call the program says is completed; 0: none, or it went well. For a program that calls a command
  // completed when it ran, whatever came of it.
  exitCode?(update: Json, text: string): number;
  // The slash command whose answer holds the account's limits, and how to read them. Null: they are not in it.
  limits?: { command: string; read(text: string): { fiveHour: LimitWindow | null; weekly: LimitWindow | null } | null };
  // What session/new or session/load answered: for what the vendor puts into _meta.
  opened?(answer: Json): void;
  // Throws, with a sentence for the user, when this account may not go into the mode.
  checkMode?(mode: PermissionMode): void;
  // What it tells outside ACP, e.g. of its subagents in log files. Called once, before the program is asked anything.
  aside?(to: AcpSink): AcpAside;
}

// Where an aside puts what it finds: the same places as what comes through ACP.
export interface AcpSink {
  item(item: TranscriptItem): void;
  unreadable(line: UnreadableLine): void;
  alive(): void; // the program does something
}

// What an aside hears of its chat.
export interface AcpAside {
  opened(sessionId: string): void; // before the chat reports its session
  called(callId: string, name: string, input: unknown): void; // after the item of a tool call
  answered(callId: string, text: string, ok: boolean): void; // after the item of its result
  exited(): void; // the process is gone: nothing more may come
}
