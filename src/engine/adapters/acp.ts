// What the app needs to run any program that speaks the Agent Client Protocol (ACP). The chat itself is in acp-chat.ts.
// A vendor's adapter supplies an AcpProgram and keeps what is its own: accounts, sign-in, limits, log files, its screen.

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import * as acp from '@agentclientprotocol/sdk';
import { isAuthError } from '../../shared/clean.js';
import type { ExistingChat, LimitWindow, PermissionMode, Provider, TranscriptItem } from '../../shared/protocol.js';
import { AcpChat, acpStream, initializeParams } from './acp-chat.js';
import { stopProcess, withTimeout } from './common.js';
import { SessionLoadError, type ChatProcess, type StartOptions } from './types.js';
import type { UnreadableLine } from './unreadable.js';

type Json = Record<string, any>;

// One program, for one chat. What is optional may be left out when the program has nothing of the kind.
export interface AcpProgram {
  provider: Provider;
  name: string; // what the user knows it by, in the texts of errors: "agy could not open the chat"
  // The ids of its session config options, as session/new lists them. One that the session does not have is passed over when
  // the chat opens, and is an error when the user changes it. mode null: its mode goes by session/set_mode instead.
  optionIds: { model: string; effort: string; mode: string | null };
  // Its own mode for the app's mode. readOnly: a chat that may not change files needs the mode in which the program asks before
  // every change, whatever `mode` says: the app refuses there, and it can refuse only what it is asked.
  mode(mode: PermissionMode, readOnly: boolean): string;
  // How a message gets into a turn that runs; ACP has no way for it.
  // 'prompt': by a second session/prompt, which it reads at its next step. The earlier request must then end without ending the turn.
  // A function: by this call of the vendor's own. When it refuses (the turn just ended), the message goes as the next prompt.
  // 'wait': not at all, the message goes when the turn ends.
  steer: 'prompt' | 'wait' | ((sessionId: string, prompt: acp.ContentBlock[]) => { method: string; params: Json });
  // Is this error of a prompt the account's limit? ACP has no code for it.
  isLimit(error: string): boolean;
  // Models that have a limit of their own: the name of the one that is full when a chat on `model` hits it. Null: it is the account's.
  limitModel?(model: string): string | null;
  // The MCP server and tool behind a tool call, from the name of the program's own tool and what it was given (rawInput). Null:
  // another tool. Only for the tool that the program calls MCP tools with: in the input of any other the model can write what it
  // likes, and the app lets its own tools run unasked. A call without a name is never asked about here, nor taken for the app's.
  // Without it the app does not know its own tools: each call of them asks the user, and a chat that reads only cannot use them.
  mcpTool(name: string, input: Json): { server: string; tool: string } | null;
  // The id of the option that lets a tool call run this once, or refuses it this once, among those of a request. The app never
  // answers for later calls when it can help it. Without this: by the kinds that ACP gives them. Undefined: there is none, and
  // the request is answered as cancelled.
  permissionOption?(options: acp.PermissionOption[], allow: boolean): string | undefined;
  // Goes as _meta with session/new and session/load. A program that takes the app's instructions here must not get them again with
  // the first message: give startAcpChat() empty ones.
  meta?: Json;
  // The exit code of a command in a call the program says is completed; 0: none, or it went well. For a program that calls a command
  // completed when it ran, whatever came of it.
  exitCode?(update: Json, text: string): number;
  // The slash command whose answer holds the account's limits, and how to read them. Null: they are not in it.
  limits?: { command: string; read(text: string): { fiveHour: LimitWindow | null; weekly: LimitWindow | null } | null };
  // What session/new or session/load answered: for what the vendor puts into _meta.
  opened?(answer: Json): void;
  // Throws, with a sentence for the user, when this account may not go into the mode.
  checkMode?(mode: PermissionMode): void;
  // What it tells or takes outside ACP: its subagents in log files, methods of its own. Called once, before the program is asked anything.
  aside?(to: AcpSink): AcpAside;
}

// Where an aside puts what it finds: the same places as what comes through ACP. And the vendor's own calls to the program.
export interface AcpSink {
  item(item: TranscriptItem): void;
  unreadable(line: UnreadableLine): void;
  alive(): void; // the program does something
  request(method: string, params: Json): Promise<unknown>; // rejects with the program's error
  notify(method: string, params: Json): Promise<void>;
}

// What an aside hears of its chat.
export interface AcpAside {
  // The vendor's own requests and notifications to the app, by method. What a handler returns, or resolves to, answers a request; when
  // it throws, the request fails. A method that is not here is refused, as ACP wants it.
  methods?: Record<string, (params: Json) => unknown>;
  opened(sessionId: string): void; // before the chat reports its session
  called(callId: string, name: string, input: unknown): void; // after the item of a tool call
  answered(callId: string, text: string, ok: boolean): void; // after the item of its result
  exited(): void; // the process is gone: nothing more may come
}

// Starts a program as its own process group (stop() ends what it started too). Rejects if it cannot start.
export async function startAcpProcess(command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv): Promise<ChildProcessWithoutNullStreams> {
  const child = spawn(command, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], detached: true });
  await new Promise<void>((resolve, reject) => {
    child.once('spawn', resolve);
    child.once('error', reject);
  });
  child.on('error', () => {}); // later errors (a failed kill) show up as the exit event
  return child;
}

// Opens a chat in a process that startAcpProcess started: a new session, or the one to continue. Resolves when it takes a
// prompt; when it cannot, the process is gone and the error says why. folder: one outside the chat's own that it may use.
export async function startAcpChat(
  child: ChildProcessWithoutNullStreams,
  options: StartOptions,
  program: AcpProgram,
  { timeoutMs, stopGraceMs, folder }: { timeoutMs: number; stopGraceMs: number; folder: string | null },
): Promise<ChatProcess> {
  const chat = new AcpChat(child, options, program, stopGraceMs, folder);
  try {
    await withTimeout(chat.open(), timeoutMs, program.name);
  } catch (error) {
    const why = await chat.failureDetail();
    const killed = chat.killedBySignal;
    await chat.stop();
    const message = error instanceof Error ? error.message : String(error);
    const text = why ? `${program.name} could not open the chat: ${why} (${message})` : `${program.name} could not open the chat: ${message}`;
    if (error instanceof SessionLoadError && !killed && !isAuthError(text)) {
      throw new SessionLoadError(text);
    }
    throw new Error(text);
  }
  return chat;
}

// The program's sessions, as session/list gives them: none is created. Ends the process.
export async function listAcpChats(child: ChildProcessWithoutNullStreams, name: string, accountId: string, timeoutMs: number): Promise<ExistingChat[]> {
  const connection = acp.client().connect(acpStream(child));
  try {
    return await withTimeout(listSessions(connection, accountId), timeoutMs, `${name} session/list`);
  } finally {
    connection.close();
    await stopProcess(child, 1_000);
  }
}

async function listSessions(connection: acp.ClientConnection, accountId: string): Promise<ExistingChat[]> {
  await connection.agent.request('initialize', initializeParams());
  const chats: ExistingChat[] = [];
  let cursor: string | null | undefined;
  do {
    const page = await connection.agent.request('session/list', cursor ? { cursor } : {});
    for (const s of page.sessions) {
      chats.push({
        accountId,
        sessionId: s.sessionId,
        cwd: s.cwd,
        title: s.title || 'Untitled chat',
        model: null, // not in the list; it is known when the session is loaded
        lastUsedAt: s.updatedAt ? new Date(s.updatedAt).toISOString() : new Date(0).toISOString(),
        openElsewhere: false, // ACP does not say which sessions run elsewhere
      });
    }
    cursor = page.nextCursor;
  } while (cursor);
  return chats.sort((a, b) => b.lastUsedAt.localeCompare(a.lastUsedAt));
}
