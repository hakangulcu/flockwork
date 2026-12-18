// The Claude adapter: drives the installed `claude` CLI in stream-json mode, one process per chat.
//
// How the CLI behaves (claude 2.1.352, checked live):
// - `--permission-prompt-tool stdio` makes every permission question arrive as a `can_use_tool`
//   control request on stdout; without it the CLI refuses whatever would ask.
// - Mid-turn user messages are taken into the running turn at the next tool boundary;
//   a message that arrives after the last model call starts a new CLI turn with its own result.
//   --replay-user-messages echoes each message (with our uuid) when the CLI takes it, so the adapter
//   holds turn_end until every message written during the turn was taken: one turn_end per prompt().
// - set_model, apply_flag_settings {effortLevel} and set_permission_mode are live control requests;
//   there is no set_effort request.
// - A print-mode process registers itself in <config>/sessions/<pid>.json like a terminal chat does.
// - AskUserQuestion comes as a can_use_tool request too (its input: questions with options). The host answers
//   with allow and updatedInput { questions, answers: { <question text>: <label(s), comma separated> } };
//   the CLI's own schema for the tool's input describes `answers` that way. Checked with the fake CLI only.
// - --disallowedTools takes a comma separated list; those tools are not offered to the model at all.
// - The CLI ends an MCP tool call that sends no response or progress for 300 s, whatever MCP_TOOL_TIMEOUT says; it then
//   sends notifications/cancelled and keeps the HTTP connection open. A per-server "timeout" (ms) in --mcp-config
//   raises that limit, and progress notifications on an SSE answer reset it (it sends a progressToken with each call):
//   an ask held 6 min 10 s returned its answer in the call, with either one.
// - The `initialize` control request (as the SDK sends first) answers with the slash commands and their descriptions;
//   it keeps --append-system-prompt. `system/commands_changed` and the init's `slash_commands` update the list.
//   A command runs when its text ("/compact") is sent as a user message; a local one (/cost) answers with a
//   "<synthetic>" assistant message.
// - A user message may carry image blocks ({ type: 'image', source: { type: 'base64', media_type, data } }).
//   Tool results carry image blocks the same way (Read of a PNG), and the user message around an edit's result has
//   tool_use_result: Edit { filePath, structuredPatch: [{ oldStart, newStart, lines }] }, Write { type: 'create',
//   filePath, content } for a new file.

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Account, Effort, FileDiff, ImageRef, LimitWindow, ModelInfo, PermissionMode, SlashCommand, TranscriptItem, UserQuestion } from '../../shared/protocol.js';
import { listClaudeChats } from './claude-history.js';
import { EventHub, StderrTail, chatEnv, expandHome, findCli, imageNote, parseVersion, killTree, runCommand, stopProcess, withEmptyDir } from './common.js';
import { fromStructuredPatch, lineDiff } from './diff.js';
import {
  TOOL_TIMEOUT_MS,
  type AccountProbe,
  type Adapter,
  type ChatProcess,
  type ChatProcessEvent,
  type PromptImage,
  type StartOptions,
  type TurnUsage,
} from './types.js';

export const TESTED_CLAUDE_VERSIONS = ['2.1.352'];

const EFFORTS: readonly Effort[] = ['low', 'medium', 'high', 'xhigh', 'max'];
export const EDIT_TOOLS = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'];
// A reading chat (every chat but a task's coder) runs without these: the edit tools, and the tools that start subagents,
// which would write the code for it. 2.1.352 lists the subagent tool as "Task" in its init message and calls it "Agent"
// in tool calls; Workflow runs scripts of subagents.
export const READER_DISALLOWED_TOOLS = [...EDIT_TOOLS, 'Agent', 'Task', 'Workflow'];
const QUESTION_TOOL = 'AskUserQuestion';
const CONTROL_TIMEOUT_MS = 30_000;

export interface ClaudeAdapterOptions {
  command?: string; // default: `claude` on PATH, else ~/.local/bin/claude
  commandArgs?: string[]; // put before the CLI's own arguments (tests run a fake CLI through node)
  home?: string; // default: the user's home folder
  configDir?: string; // a folder of this adapter's own for the chats' MCP config files; emptied when the adapter is made
  stopGraceMs?: number; // stop(): how long the CLI may take to end by itself before it is killed (default 1 s)
}

// Process ids of every `claude` this app started: they are not "open elsewhere".
const ownPids = new Set<number>();

type Json = Record<string, any>;

export const CLAUDE_MISSING = 'claude (Claude Code) is not installed: not on PATH and not in ~/.local/bin.';

export function createClaudeAdapter(options: ClaudeAdapterOptions = {}): Adapter {
  const commandArgs = options.commandArgs ?? [];
  const home = options.home ?? os.homedir();
  // What an engine that was killed left behind.
  if (options.configDir) rmSync(options.configDir, { recursive: true, force: true });
  // Looked up on every use: a CLI installed while the app runs is found without a restart.
  const findCommand = () => findCli(options.command ?? 'claude', home);

  return {
    provider: 'claude',

    async probe(account) {
      const command = findCommand();
      if (!command) return { installed: false, signedIn: false, plan: null, models: [], cliVersion: null, testedVersion: false };
      const env = claudeEnv(account, home);
      const cliVersion = await runCommand(command, [...commandArgs, '--version'], { env })
        .then(parseVersion)
        .catch(() => null);
      const init = await withEmptyDir((dir) => initializeOnly(command, commandArgs, env, dir)).catch(() => null);
      const info = (init?.account ?? null) as Json | null;
      // Signed out only when the CLI says so (no token); a CLI that failed or said nothing leaves it unknown (null).
      const signedIn =
        info?.tokenSource === 'none' ? false : info && (info.email || info.subscriptionType || info.organization || info.tokenSource) ? true : null;
      return {
        installed: true,
        signedIn,
        plan: signedIn ? (info?.subscriptionType ?? null) : null,
        models: Array.isArray(init?.models) ? init.models.map(toModelInfo) : [],
        cliVersion,
        testedVersion: cliVersion !== null && TESTED_CLAUDE_VERSIONS.includes(cliVersion),
      } satisfies AccountProbe;
    },

    async start(startOptions) {
      const command = findCommand();
      if (!command) throw new Error(CLAUDE_MISSING);
      const sessionId = startOptions.resumeSessionId ?? randomUUID();
      const config = writeMcpConfig(startOptions, options.configDir ?? mkdtempSync(path.join(os.tmpdir(), 'orchestrator-mcp-')));
      const args = [...commandArgs, ...claudeArgs(startOptions, sessionId, config)];
      const child = spawn(command, args, {
        cwd: startOptions.cwd,
        env: claudeEnv(startOptions.account, home),
        stdio: ['pipe', 'pipe', 'pipe'],
        detached: true, // its own process group, so stop() also ends what the CLI started
      });
      const removeConfig = () => rmSync(config, { force: true });
      child.once('exit', removeConfig);
      child.once('error', removeConfig);
      await new Promise<void>((resolve, reject) => {
        child.once('spawn', resolve);
        child.once('error', reject);
      });
      const costSoFar = startOptions.resumeSessionId ? (startOptions.sessionCostUsd ?? 0) : 0;
      return new ClaudeChat(child, sessionId, options.stopGraceMs ?? 1_000, startOptions.saveImage, costSoFar);
    },

    listExisting(account) {
      return listClaudeChats(account, home, ownPids);
    },
  };
}

// The app's MCP server for one chat, with the chat's token: in a file that only the user can read, as every program on
// the Mac can list a command line. Returns the file.
function writeMcpConfig(options: StartOptions, dir: string): string {
  const mcpConfig = {
    mcpServers: {
      // timeout: how long the CLI lets a call of this server run silent (its default ends one after 5 minutes).
      [options.mcp.name]: { type: 'http', url: options.mcp.url, headers: options.mcp.headers, timeout: TOOL_TIMEOUT_MS },
    },
  };
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, `${randomUUID()}.json`);
  writeFileSync(file, JSON.stringify(mcpConfig), { mode: 0o600, flag: 'wx' });
  return file;
}

function claudeArgs(options: StartOptions, sessionId: string, mcpConfigFile: string): string[] {
  const args = [
    '-p',
    '--input-format', 'stream-json',
    '--output-format', 'stream-json',
    '--verbose',
    '--replay-user-messages',
    '--include-partial-messages',
    '--permission-prompt-tool', 'stdio',
    '--model', options.model,
    '--permission-mode', cliPermissionMode(options.permissionMode),
    // Never --strict-mcp-config: the chat's own MCP servers stay loaded next to the app's.
    '--mcp-config', mcpConfigFile,
    '--allowedTools', `mcp__${options.mcp.name}__*`,
  ];
  if (options.readOnly) args.push('--disallowedTools', READER_DISALLOWED_TOOLS.join(','));
  if (options.effort) args.push('--effort', options.effort);
  if (options.instructions) args.push('--append-system-prompt', options.instructions);
  if (options.resumeSessionId) args.push('--resume', options.resumeSessionId);
  else args.push('--session-id', sessionId);
  return args;
}

function cliPermissionMode(mode: PermissionMode): string {
  return mode === 'auto' ? 'auto' : 'manual';
}

export function claudeEnv(account: Account, home: string): NodeJS.ProcessEnv {
  const env = chatEnv();
  if (account.configDir) env.CLAUDE_CONFIG_DIR = expandHome(account.configDir, home);
  else delete env.CLAUDE_CONFIG_DIR; // the account that runs on ~/.claude
  if (!(Number(env.MCP_TOOL_TIMEOUT) >= TOOL_TIMEOUT_MS)) env.MCP_TOOL_TIMEOUT = String(TOOL_TIMEOUT_MS);
  return env;
}

// Asks a short-lived CLI for its `initialize` answer: account, plan and models. No model call;
// --no-session-persistence keeps it out of the chat list.
function initializeOnly(command: string, commandArgs: string[], env: NodeJS.ProcessEnv, cwd: string): Promise<Json> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      command,
      [...commandArgs, '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--no-session-persistence'],
      { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] },
    );
    const stderr = new StderrTail();
    child.stderr.on('data', (d) => stderr.push(d));
    const done = (error: Error | null, value?: Json) => {
      clearTimeout(timer);
      child.stdin.end();
      child.kill();
      if (error) reject(error);
      else resolve(value ?? {});
    };
    const timer = setTimeout(() => done(new Error('claude did not answer initialize in time')), CONTROL_TIMEOUT_MS);
    child.once('error', (e) => done(e));
    child.once('exit', (code) => done(new Error(`claude exited (${code}) before answering initialize: ${stderr.value}`)));
    readline.createInterface({ input: child.stdout }).on('line', (line) => {
      const m = parseLine(line);
      if (m?.type === 'control_response' && m.response?.request_id === 'probe') {
        if (m.response.subtype === 'success') done(null, m.response.response);
        else done(new Error(String(m.response.error ?? 'initialize failed')));
      }
    });
    child.stdin.write(JSON.stringify({ type: 'control_request', request_id: 'probe', request: { subtype: 'initialize' } }) + '\n');
  });
}

// Some CLIs name a model "Sonnet" and give the version only in the description ("Sonnet 5.5 · Most efficient…"),
// others name it "Sonnet 5.5": the description's first part is the label when it starts with the name.
function modelLabel(m: Json): string {
  const name = String(m.displayName ?? m.value);
  const head = typeof m.description === 'string' ? m.description.split(' · ')[0]!.trim() : '';
  return head.length > name.length && head.startsWith(name) && m.description.includes(' · ') ? head : name;
}

function toModelInfo(m: Json): ModelInfo {
  const levels: unknown[] = m.supportsEffort === false ? [] : (m.supportedEffortLevels ?? []);
  return {
    id: String(m.value),
    label: modelLabel(m),
    efforts: levels.filter((e): e is Effort => EFFORTS.includes(e as Effort)),
    contextWindow: null, // the CLI reports it per turn (modelUsage), not in the model list
  };
}

function toQuestions(input: unknown): UserQuestion[] {
  const list = (input as Json | null)?.questions;
  if (!Array.isArray(list)) return [];
  return list
    .filter((q): q is Json => !!q && typeof q === 'object' && typeof q.question === 'string')
    .map((q) => ({
      question: q.question,
      header: typeof q.header === 'string' ? q.header : '',
      options: (Array.isArray(q.options) ? q.options : [])
        .filter((o: unknown): o is Json => !!o && typeof o === 'object' && typeof (o as Json).label === 'string')
        .map((o: Json) => ({ label: o.label, description: typeof o.description === 'string' ? o.description : '' })),
      multiSelect: q.multiSelect === true,
    }));
}

function parseLine(line: string): Json | null {
  try {
    const value = JSON.parse(line);
    return value && typeof value === 'object' ? value : null;
  } catch {
    return null;
  }
}

function epochToIso(value: unknown): string | null {
  return typeof value === 'number' && value > 0 ? new Date(value * 1000).toISOString() : null;
}

function toWindow(w: Json | undefined): LimitWindow | null {
  if (!w || typeof w.utilization !== 'number') return null;
  return { usedPct: Math.round(w.utilization * 1000) / 10, resetsAt: epochToIso(w.resetsAt ?? w.resets_at) };
}

function blockText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((b) => (b && typeof b === 'object' && typeof b.text === 'string' ? b.text : ''))
      .filter(Boolean)
      .join('\n');
  }
  return '';
}

// The command list of initialize or commands_changed: [{ name, description, argumentHint, descriptionEnding? }].
function toCommands(list: unknown): SlashCommand[] | null {
  if (!Array.isArray(list)) return null;
  return list
    .filter((c): c is Json => !!c && typeof c === 'object' && typeof c.name === 'string' && c.name !== '')
    .map((c) => {
      let description = typeof c.description === 'string' ? c.description : '';
      if (typeof c.descriptionEnding === 'string' && c.descriptionEnding && description.endsWith(c.descriptionEnding)) {
        description = description.slice(0, -c.descriptionEnding.length);
      }
      const aliases = Array.isArray(c.aliases) ? c.aliases.filter((a: unknown): a is string => typeof a === 'string' && a !== '') : [];
      return { name: c.name, description, hint: typeof c.argumentHint === 'string' ? c.argumentHint : '', ...(aliases.length ? { aliases } : {}) };
    });
}

// The diff an edit tool made, from the CLI's own tool_use_result, else from the tool's input.
function editDiff(name: string, input: Json | undefined, result: Json | undefined): FileDiff | null {
  const path = String(result?.filePath ?? input?.file_path ?? '');
  if (!path) return null;
  if (result?.type === 'create' && typeof result.content === 'string') return lineDiff(path, null, result.content);
  const patched = fromStructuredPatch(path, result?.structuredPatch, false);
  if (patched) return patched;
  if (!input) return null;
  if (name === 'Write' && typeof input.content === 'string') return lineDiff(path, null, input.content);
  if (name === 'Edit' && typeof input.old_string === 'string' && typeof input.new_string === 'string') {
    return lineDiff(path, input.old_string, input.new_string);
  }
  if (name === 'MultiEdit' && Array.isArray(input.edits)) {
    const edits = (input.edits as Json[]).filter((e) => typeof e?.old_string === 'string' && typeof e?.new_string === 'string');
    const parts = edits.map((e) => lineDiff(path, e.old_string, e.new_string));
    return parts.length ? { path, created: false, truncated: parts.some((p) => p.truncated), hunks: parts.flatMap((p) => p.hunks) } : null;
  }
  return null;
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

interface PendingControl {
  resolve: (value: Json) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

class ClaudeChat implements ChatProcess {
  readonly provider = 'claude' as const;
  private readonly hub = new EventHub();
  private readonly stderr = new StderrTail();
  private readonly controls = new Map<string, PendingControl>();
  private readonly permissions = new Map<string, unknown>(); // request id -> tool input
  private readonly subagentTasks = new Set<string>();
  private readonly edits = new Map<string, { name: string; input: Json }>(); // edit tool calls waiting for their result
  private commands: SlashCommand[] = [];
  private reportedSessionId: string | null = null;
  private state: 'working' | 'needs_permission' | 'idle' = 'idle';
  private lastModel: string | null = null;
  private lastContextTokens: number | null = null;
  private limitResetsAt: string | null | undefined = undefined; // set when the account refused this turn
  private turnOpen = false; // between prompt() and its one turn_end
  private interrupted = false;
  private readonly untaken = new Map<string, string>(); // user messages the CLI has not echoed yet: uuid -> text
  private unseen: string[] = []; // those it took since the model's last word
  private partial = ''; // the block of the reply that the CLI is sending now
  private lastReply: string | null = null; // id of the model's last reply: it comes in several messages, a block each
  private earlier: string[] = []; // results of this turn from before a message that the CLI ran after them
  private promptUuid = '';
  private turn = { input: null as number | null, output: null as number | null, cacheRead: null as number | null, cost: null as number | null, rejected429: false };
  private stopping = false;
  private exited = false;
  private controlCounter = 0;

  constructor(
    private readonly child: ChildProcessWithoutNullStreams,
    sessionId: string,
    private readonly stopGraceMs: number,
    private readonly saveImage: (mimeType: string, base64: string) => ImageRef | null,
    private costSoFar: number, // the last total_cost_usd reported for this session
  ) {
    if (child.pid) ownPids.add(child.pid);
    this.reportSession(sessionId);
    child.stderr.on('data', (d) => this.stderr.push(d));
    child.on('error', (e) => this.stderr.push(`\n${e.message}`));
    child.stdin.on('error', () => {}); // a write after exit; the exit event reports it
    readline.createInterface({ input: child.stdout }).on('line', (line) => {
      try {
        const m = parseLine(line);
        if (m) this.handle(m);
      } catch {
        // A line this adapter does not understand must never reach the engine as an exception.
      }
    });
    child.once('exit', (code, signal) => this.onExit(code, signal));
    // As the SDK does first: the answer lists the slash commands, with descriptions, before the first turn.
    this.control({ subtype: 'initialize' }).then(
      (response) => this.setCommands(toCommands(response.commands)),
      () => {}, // an older CLI without initialize still reports its commands in each turn's init
    );
  }

  get pid(): number | null {
    return this.child.pid ?? null;
  }

  on(listener: (event: ChatProcessEvent) => void): () => void {
    return this.hub.on(listener);
  }

  prompt(text: string, images: PromptImage[] = []): void {
    this.turnOpen = true;
    this.interrupted = false;
    this.earlier = [];
    this.unseen = [];
    this.turn = { input: null, output: null, cacheRead: null, cost: null, rejected429: false };
    this.limitResetsAt = undefined;
    this.promptUuid = this.writeUser(text, images);
    this.setState('working');
  }

  sendNow(text: string, images: PromptImage[] = []): void {
    if (!this.turnOpen) return this.prompt(text, images);
    // Part of the running turn: the CLI takes it at the next tool boundary, or runs it right after.
    this.writeUser(text, images);
  }

  answerQuestion(requestId: string, answers: Record<string, string> | null, note?: string): void {
    if (!this.permissions.has(requestId)) return;
    const input = (this.permissions.get(requestId) ?? {}) as Json;
    this.permissions.delete(requestId);
    const response = answers
      ? { behavior: 'allow', updatedInput: { ...input, answers } }
      : { behavior: 'deny', message: note ?? 'The user skipped this question.' };
    this.write({ type: 'control_response', response: { subtype: 'success', request_id: requestId, response } });
  }

  answerPermission(requestId: string, allow: boolean): void {
    if (!this.permissions.has(requestId)) return;
    const input = this.permissions.get(requestId);
    this.permissions.delete(requestId);
    const response = allow
      ? { behavior: 'allow', updatedInput: input ?? {} }
      : { behavior: 'deny', message: 'The user refused this in Orchestrator.' };
    this.write({ type: 'control_response', response: { subtype: 'success', request_id: requestId, response } });
    if (this.permissions.size === 0 && this.state === 'needs_permission') this.setState('working');
  }

  async setModel(model: string): Promise<void> {
    await this.control({ subtype: 'set_model', model });
  }

  async setEffort(effort: Effort): Promise<void> {
    await this.control({ subtype: 'apply_flag_settings', settings: { effortLevel: effort } });
  }

  async setPermissionMode(mode: PermissionMode): Promise<void> {
    await this.control({ subtype: 'set_permission_mode', mode: cliPermissionMode(mode) });
  }

  async interrupt(): Promise<string[]> {
    this.interrupted = true; // the next result ends the turn
    this.permissions.clear(); // the CLI withdraws its open requests
    // The CLI would run a message it has not taken yet as a turn of its own right after the interrupt: withdraw it.
    const unread = [...this.untaken].filter(([uuid]) => uuid !== this.promptUuid);
    const withdrawn = unread.map(([uuid, text]) =>
      this.control({ subtype: 'cancel_async_message', message_uuid: uuid }).then(
        (r) => (r.cancelled ? [text] : []),
        () => [],
      ),
    );
    await this.control({ subtype: 'interrupt' });
    return [...this.unseen, ...(await Promise.all(withdrawn)).flat()];
  }

  async stop(): Promise<void> {
    if (this.exited) return;
    this.stopping = true;
    // With stdin closed the CLI would first finish its turn, with the command in it.
    await stopProcess(this.child, this.stopGraceMs, this.turnOpen ? () => this.interrupt() : undefined);
  }

  async kill(): Promise<void> {
    this.stopping = true;
    await killTree(this.child);
  }

  private write(message: Json): void {
    if (this.exited || !this.child.stdin.writable) return;
    this.child.stdin.write(JSON.stringify(message) + '\n');
  }

  private writeUser(text: string, images: PromptImage[] = []): string {
    const uuid = randomUUID();
    this.untaken.set(uuid, text);
    const content = images.length
      ? [
          ...images.map((i) => ({ type: 'image', source: { type: 'base64', media_type: i.mimeType, data: i.data } })),
          ...(text ? [{ type: 'text', text }] : []),
        ]
      : text;
    this.write({ type: 'user', uuid, message: { role: 'user', content } });
    return uuid;
  }

  private setCommands(commands: SlashCommand[] | null): void {
    if (!commands) return;
    const same = commands.length === this.commands.length && commands.every((c, i) => JSON.stringify(c) === JSON.stringify(this.commands[i]));
    if (same) return;
    this.commands = commands;
    this.emit({ type: 'commands', commands });
  }

  private control(request: Json): Promise<Json> {
    if (this.exited) return Promise.reject(new Error('The chat process has exited.'));
    const requestId = `orch-${++this.controlCounter}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.controls.delete(requestId);
        reject(new Error(`claude did not answer ${request.subtype} in time`));
      }, CONTROL_TIMEOUT_MS);
      this.controls.set(requestId, { resolve, reject, timer });
      this.write({ type: 'control_request', request_id: requestId, request });
    });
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

  private reportSession(sessionId: string): void {
    if (sessionId === this.reportedSessionId) return;
    this.reportedSessionId = sessionId;
    this.emit({ type: 'session', sessionId });
  }

  private handle(m: Json): void {
    this.emit({ type: 'alive' });
    if (typeof m.session_id === 'string') this.reportSession(m.session_id);
    switch (m.type) {
      case 'control_response':
        return this.onControlResponse(m.response ?? {});
      case 'control_request':
        return this.onControlRequest(m);
      case 'assistant':
        return this.onAssistant(m);
      case 'stream_event':
        return this.onPartial(m);
      case 'user':
        return this.onUser(m);
      case 'system':
        return this.onSystem(m);
      case 'rate_limit_event':
        return this.onRateLimit(m.rate_limit_info ?? {});
      case 'result':
        return this.onResult(m);
    }
  }

  private onControlResponse(response: Json): void {
    const pending = this.controls.get(response.request_id);
    if (!pending) return;
    this.controls.delete(response.request_id);
    clearTimeout(pending.timer);
    if (response.subtype === 'success') pending.resolve(response.response ?? {});
    else pending.reject(new Error(String(response.error ?? 'control request failed')));
  }

  private onControlRequest(m: Json): void {
    const request = m.request ?? {};
    if (request.subtype === 'can_use_tool' && request.tool_name === QUESTION_TOOL) {
      // A question for the user, not a permission: it is asked in every mode, also auto.
      this.permissions.set(m.request_id, request.input);
      const questions = toQuestions(request.input);
      // One it cannot read still shows, raw, so the user can skip it: the CLI waits for an answer.
      this.item({ type: 'question', requestId: m.request_id, questions, ...(questions.length ? {} : { raw: JSON.stringify(request.input ?? null, null, 1) }) });
      return;
    }
    if (request.subtype === 'can_use_tool') {
      this.permissions.set(m.request_id, request.input);
      // State first: a listener that answers at once must find the chat waiting.
      this.setState('needs_permission');
      this.item({ type: 'permission_request', requestId: m.request_id, tool: String(request.tool_name), input: request.input });
      return;
    }
    // Nothing else is registered by this host (no hooks, no SDK MCP servers): say so instead of hanging.
    this.write({
      type: 'control_response',
      response: { subtype: 'error', request_id: m.request_id, error: `Orchestrator does not handle ${request.subtype}` },
    });
  }

  private onAssistant(m: Json): void {
    if (this.state === 'idle') this.setState('working'); // a queued message started a new turn
    const message = m.message ?? {};
    const parent: string | null = m.parent_tool_use_id ?? null;
    // '<synthetic>' is the CLI's own text: an error, a limit. A later block of the same reply was written before what came
    // since its first one, such as the result of a call beside it.
    if (!parent && message.model !== '<synthetic>' && (!message.id || message.id !== this.lastReply)) {
      this.lastReply = message.id ?? null;
      this.unseen = [];
      this.emit({ type: 'works' });
    }
    if (!parent) {
      if (typeof message.model === 'string' && message.model !== '<synthetic>') this.lastModel = message.model;
      const u = message.usage;
      if (u) {
        this.lastContextTokens =
          (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.output_tokens ?? 0);
      }
    }
    for (const block of Array.isArray(message.content) ? message.content : []) {
      if (!block || typeof block !== 'object') continue;
      if (block.type === 'tool_use') {
        if (EDIT_TOOLS.includes(String(block.name)) && block.input && typeof block.input === 'object') {
          this.edits.set(String(block.id), { name: String(block.name), input: block.input });
        }
        this.item({ type: 'tool_call', callId: String(block.id), name: String(block.name), input: block.input, subagentOf: parent });
      } else if (parent) {
        continue; // a subagent's own words stay inside the subagent; its tool calls are shown
      } else if (block.type === 'text' && block.text) {
        this.item({ type: 'assistant_text', text: block.text });
      } else if (block.type === 'thinking' && block.thinking) {
        this.item({ type: 'thinking', text: block.thinking });
      }
    }
  }

  // The CLI streams only the main model's reply (2.1.352, seen with a subagent at work and with an API error). A
  // subagent's would carry its parent.
  private onPartial(m: Json): void {
    const e = m.event ?? {};
    if (m.parent_tool_use_id) return;
    if (e.type === 'content_block_start') this.partial = '';
    if (e.type !== 'content_block_delta') return;
    const kind = e.delta?.type === 'text_delta' ? 'assistant_text' : e.delta?.type === 'thinking_delta' ? 'thinking' : null;
    const more = kind && (kind === 'thinking' ? e.delta.thinking : e.delta.text);
    if (!kind || typeof more !== 'string' || !more) return;
    this.partial += more;
    this.emit({ type: 'partial', kind, text: this.partial });
  }

  private onUser(m: Json): void {
    if (m.isReplay) {
      // The CLI has taken this message.
      if (m.uuid !== this.promptUuid) this.unseen.push(...[this.untaken.get(m.uuid) ?? []].flat());
      this.untaken.delete(m.uuid);
      return;
    }
    const content = m.message?.content;
    if (!Array.isArray(content)) return;
    const results = content.filter((b) => b?.type === 'tool_result');
    for (const block of results) {
      const callId = String(block.tool_use_id);
      let text = blockText(block.content);
      const images: ImageRef[] = [];
      for (const b of Array.isArray(block.content) ? block.content : []) {
        if (b?.type !== 'image' || b.source?.type !== 'base64' || typeof b.source.data !== 'string') continue;
        const ref = this.saveImage(String(b.source.media_type ?? ''), b.source.data);
        if (ref) images.push(ref);
        else text = [text, imageNote(b.source.data)].filter(Boolean).join('\n');
      }
      const edit = this.edits.get(callId);
      this.edits.delete(callId);
      // tool_use_result describes the message's one result.
      const diff = edit && !block.is_error ? editDiff(edit.name, edit.input, results.length === 1 ? m.tool_use_result : undefined) : null;
      this.item({
        type: 'tool_result',
        callId,
        ok: !block.is_error,
        text,
        ...(images.length ? { images } : {}),
        ...(diff ? { diffs: [diff] } : {}),
      });
    }
  }

  private onSystem(m: Json): void {
    if (m.subtype === 'commands_changed') return this.setCommands(toCommands(m.commands));
    if (m.subtype === 'init' && Array.isArray(m.slash_commands)) {
      // Names only (some of them aliases): keep what is already known about each command, once.
      const known = new Map(this.commands.flatMap((c) => [c.name, ...(c.aliases ?? [])].map((n) => [n, c] as const)));
      const names = (m.slash_commands as unknown[]).filter((n): n is string => typeof n === 'string' && n !== '');
      const list = names.map((name) => known.get(name) ?? { name, description: '', hint: '' });
      return this.setCommands(list.filter((c, i) => list.findIndex((x) => x.name === c.name) === i));
    }
    const isSubagent = (m.task_type && /agent/.test(String(m.task_type))) || m.subagent_type != null;
    const callId = String(m.tool_use_id ?? m.task_id);
    if (m.subtype === 'task_started' && isSubagent) {
      this.subagentTasks.add(m.task_id);
      this.item({ type: 'subagent', callId, status: 'started', description: String(m.description ?? '') });
    } else if (m.subtype === 'task_progress' && this.subagentTasks.has(m.task_id)) {
      this.item({ type: 'subagent', callId, status: 'progress', description: String(m.description ?? '') });
    } else if (m.subtype === 'task_notification' && this.subagentTasks.has(m.task_id)) {
      this.subagentTasks.delete(m.task_id);
      this.item({ type: 'subagent', callId, status: 'done', description: String(m.description ?? m.summary ?? '') });
    }
  }

  private onRateLimit(info: Json): void {
    const windows = info.unifiedWindows ?? {};
    let fiveHour = toWindow(windows.five_hour);
    let weekly = toWindow(windows.seven_day);
    if (!windows.five_hour && !windows.seven_day && typeof info.utilization === 'number') {
      const single = toWindow(info);
      if (info.rateLimitType === 'five_hour') fiveHour = single;
      if (info.rateLimitType === 'seven_day') weekly = single;
    }
    if (fiveHour || weekly) this.emit({ type: 'limits', fiveHour, weekly });
    if (info.status === 'rejected') this.limitResetsAt = epochToIso(info.resetsAt);
  }

  private onResult(m: Json): void {
    const u = m.usage ?? {};
    const add = (a: number | null, b: unknown) => (num(b) === null ? a : (a ?? 0) + (b as number));
    this.turn.input = add(this.turn.input, num(u.input_tokens) === null ? null : (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0));
    this.turn.output = add(this.turn.output, u.output_tokens);
    this.turn.cacheRead = add(this.turn.cacheRead, u.cache_read_input_tokens);
    // total_cost_usd is a running total, not this result's cost: the session's, also across a --resume.
    // A total below the last one means the CLI counted from zero again: then all of it is this turn's.
    const total = num(m.total_cost_usd);
    if (total !== null) {
      this.turn.cost = (this.turn.cost ?? 0) + (total >= this.costSoFar ? total - this.costSoFar : total);
      this.costSoFar = total;
    }
    if (m.is_error && m.api_error_status === 429) this.turn.rejected429 = true;
    const text = typeof m.result === 'string' ? m.result : '';
    const resultText = m.is_error ? '' : text; // an error comes as the result's text too
    let error: string | undefined;
    if (m.is_error && !this.interrupted) {
      error = text || (Array.isArray(m.errors) ? m.errors.join('\n') : '') || `The turn ended with ${m.subtype ?? 'an error'}.`;
      this.item({ type: 'error', text: error });
    }
    // A message written during this turn that the CLI has not taken yet runs as another CLI turn:
    // it belongs to this prompt, so its result ends it.
    // If even the prompt itself was never echoed, this CLI does not replay messages: do not wait.
    const replays = !this.untaken.has(this.promptUuid);
    if (this.untaken.size > 0 && replays && !this.interrupted) {
      if (resultText) this.earlier.push(resultText);
      return;
    }
    this.untaken.clear();
    if (!this.turnOpen) {
      this.setState('idle'); // work nobody prompted for (a message the CLI ran after an interrupt)
      return;
    }
    const models: Json = m.modelUsage ?? {};
    const mainModel = (this.lastModel && models[this.lastModel]) || Object.values(models)[0];
    const usage: TurnUsage = {
      inputTokens: this.turn.input,
      outputTokens: this.turn.output,
      cacheReadTokens: this.turn.cacheRead,
      costUsd: this.turn.cost,
      sessionCostUsd: this.costSoFar,
      contextTokens: this.lastContextTokens,
      contextWindow: num(mainModel?.contextWindow),
    };
    this.turnOpen = false;
    // Before turn_end, so the core knows the chat is at its limit when the turn ends.
    if (this.limitResetsAt !== undefined || this.turn.rejected429) {
      this.emit({ type: 'account_limit', resetsAt: this.limitResetsAt ?? null });
    }
    this.limitResetsAt = undefined;
    this.emit({ type: 'turn_end', resultText, ...(this.earlier.length ? { earlierText: this.earlier.join('\n\n') } : {}), ...(error ? { error } : {}), usage });
    if (!this.turnOpen) this.setState('idle'); // a listener may already have started the next prompt
  }

  private onExit(code: number | null, signal: NodeJS.Signals | null): void {
    if (this.exited) return;
    this.exited = true;
    if (this.child.pid) ownPids.delete(this.child.pid);
    for (const pending of this.controls.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error('The chat process has exited.'));
    }
    this.controls.clear();
    const error = this.stopping
      ? null
      : this.stderr.value || `claude exited unexpectedly (${signal ?? `code ${code}`})`;
    this.emit({ type: 'exit', code, error });
  }
}
