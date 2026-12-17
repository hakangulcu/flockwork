// The Gemini adapter: drives Antigravity (`agy acp`) through the Agent Client Protocol, one process per chat.
//
// How agy behaves (agy 1.6.0, checked live):
// - session/new connects the session's MCP servers before it answers: the app server saw
//   server/discover, initialize and tools/list, then session/new returned. start() resolves only
//   after session/new (or session/load) and the config options are done, so a first prompt always
//   finds the app's tools.
// - Model, thinking level and mode are session config options (model=gemini-4-neon, thought_level=high,
//   mode=default|accept-edits|auto|plan). `agy models` lists the models with no session and no tokens.
// - Each turn reports usage_update (context used/size) and the prompt response carries the turn's tokens.
// - session/load replays the old conversation as session/update notifications before it answers;
//   those are dropped, the core keeps its own transcript.
// - ACP has no input during a turn: sendNow() during a turn is sent as the next prompt when the turn ends.

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable, Writable } from 'node:stream';
import * as acp from '@agentclientprotocol/sdk';
import type { Account, Effort, ExistingChat, ModelInfo, PermissionMode, TranscriptItem } from '../../shared/protocol.js';
import { EventHub, StderrTail, parseVersion, runCommand, withEmptyDir } from './common.js';
import type { AccountProbe, Adapter, ChatProcess, ChatProcessEvent, StartOptions, TurnUsage } from './types.js';

export const TESTED_AGY_VERSIONS = ['1.6.0'];

const EFFORTS: readonly Effort[] = ['low', 'medium', 'high', 'xhigh', 'max'];

export interface GeminiAdapterOptions {
  command?: string; // default: `agy` on PATH, else ~/.local/bin/agy
  commandArgs?: string[]; // put before agy's own arguments (tests run a fake agent through node)
}

type Json = Record<string, any>;

let lastPlan: string | null = null; // the subscription tier agy reported on the last session/new

export function createGeminiAdapter(options: GeminiAdapterOptions = {}): Adapter {
  const commandArgs = options.commandArgs ?? [];
  const command = () => options.command ?? findAgy();

  return {
    provider: 'gemini',

    // `agy --version` and `agy models`, in an empty folder: no session, no tokens.
    async probe() {
      return withEmptyDir(async (dir) => {
        const cliVersion = await runCommand(command(), [...commandArgs, '--version'], { cwd: dir })
          .then(parseVersion)
          .catch(() => null);
        const models = await runCommand(command(), [...commandArgs, 'models'], { cwd: dir, timeoutMs: 60_000 })
          .then(parseModels)
          .catch(() => null);
        return {
          signedIn: !!models && models.length > 0,
          plan: lastPlan,
          models: models ?? [],
          cliVersion,
          testedVersion: cliVersion !== null && TESTED_AGY_VERSIONS.includes(cliVersion),
        } satisfies AccountProbe;
      });
    },

    async start(startOptions) {
      const child = spawn(command(), [...commandArgs, 'acp'], { cwd: startOptions.cwd, stdio: ['pipe', 'pipe', 'pipe'] });
      await new Promise<void>((resolve, reject) => {
        child.once('spawn', resolve);
        child.once('error', reject);
      });
      const chat = new GeminiChat(child, startOptions);
      try {
        await chat.open();
      } catch (error) {
        await chat.stop();
        throw error;
      }
      return chat;
    },

    // ACP session/list in an empty folder: no session is created.
    async listExisting(account) {
      return withEmptyDir(async (dir) => {
        const child = spawn(command(), [...commandArgs, 'acp'], { cwd: dir, stdio: ['pipe', 'pipe', 'pipe'] });
        const connection = acp.client().connect(acpStream(child));
        try {
          await connection.agent.request('initialize', initializeParams());
          const chats: ExistingChat[] = [];
          let cursor: string | null | undefined;
          do {
            const page = await connection.agent.request('session/list', cursor ? { cursor } : {});
            for (const s of page.sessions) {
              chats.push({
                accountId: account.id,
                sessionId: s.sessionId,
                cwd: s.cwd,
                title: s.title || 'Untitled chat',
                model: null, // not in the list; agy reports it when the session is loaded
                lastUsedAt: s.updatedAt ? new Date(s.updatedAt).toISOString() : new Date(0).toISOString(),
                openElsewhere: false, // agy does not say which sessions run elsewhere
              });
            }
            cursor = page.nextCursor;
          } while (cursor);
          return chats.sort((a, b) => b.lastUsedAt.localeCompare(a.lastUsedAt));
        } finally {
          connection.close();
          child.stdin.end();
          child.kill();
        }
      });
    },
  };
}

function findAgy(): string {
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, 'agy');
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      // keep looking
    }
  }
  return path.join(os.homedir(), '.local', 'bin', 'agy');
}

function acpStream(child: ChildProcessWithoutNullStreams): acp.Stream {
  child.stdin.on('error', () => {}); // a write after exit; the exit event reports it
  return acp.ndJsonStream(
    Writable.toWeb(child.stdin) as WritableStream<Uint8Array>,
    Readable.toWeb(child.stdout) as unknown as ReadableStream<Uint8Array>,
  );
}

function initializeParams(): acp.InitializeRequest {
  return { protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {}, clientInfo: { name: 'orchestrator', version: '0' } };
}

// `agy models` prints "<id>\t<name>" per line, one line per model and thinking level,
// e.g. "gemini-4-neon-high\tGemini 4 Neon (High)". The session's model option takes the base id.
export function parseModels(text: string): ModelInfo[] {
  const byId = new Map<string, ModelInfo>();
  for (const line of text.split('\n')) {
    const [rawId, rawName] = line.split('\t').map((s) => s?.trim());
    if (!rawId || !rawName) continue;
    const level = /^(.*)-(low|medium|high|xhigh)$/.exec(rawId);
    const id = level ? level[1]! : rawId;
    const label = level ? rawName.replace(/\s*\([^)]*\)\s*$/, '') : rawName;
    const model = byId.get(id) ?? { id, label, efforts: [], contextWindow: null };
    if (level) model.efforts.push(level[2] as Effort);
    byId.set(id, model);
  }
  for (const model of byId.values()) model.efforts.sort((a, b) => EFFORTS.indexOf(a) - EFFORTS.indexOf(b));
  return [...byId.values()];
}

function contentText(blocks: unknown): string {
  if (!Array.isArray(blocks)) return '';
  return blocks
    .map((b) => {
      const inner = b?.type === 'content' ? b.content : b;
      return inner?.type === 'text' && typeof inner.text === 'string' ? inner.text : '';
    })
    .filter(Boolean)
    .join('\n');
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

interface PendingPermission {
  options: acp.PermissionOption[];
  resolve: (response: acp.RequestPermissionResponse) => void;
}

class GeminiChat implements ChatProcess {
  readonly provider = 'gemini' as const;
  private readonly hub = new EventHub();
  private readonly stderr = new StderrTail();
  private readonly connection: acp.ClientConnection;
  private readonly permissions = new Map<string, PendingPermission>();
  private readonly toolCalls = new Set<string>();
  private readonly toolResults = new Set<string>();
  private sessionId = '';
  private configOptions: acp.SessionConfigOption[] = [];
  private permissionMode: PermissionMode;
  private instructionsPending: boolean;
  private replaying = false;
  private inTurn = false;
  private queued: string[] = [];
  private text = { kind: '' as '' | 'assistant_text' | 'thinking', id: '', value: '' };
  private turnLastText = '';
  private context: { used: number | null; size: number | null } = { used: null, size: null };
  private state: 'working' | 'needs_permission' | 'idle' = 'idle';
  private permissionCounter = 0;
  private stopping = false;
  private exited = false;

  constructor(
    private readonly child: ChildProcessWithoutNullStreams,
    private readonly options: StartOptions,
  ) {
    this.permissionMode = options.permissionMode;
    this.instructionsPending = !options.resumeSessionId && options.instructions.trim() !== '';
    child.stderr.on('data', (d) => this.stderr.push(d));
    child.once('exit', (code, signal) => this.onExit(code, signal));
    const app = acp
      .client()
      .onNotification('session/update', ({ params }) => this.onUpdate(params))
      .onRequest('session/request_permission', ({ params }) => this.onPermission(params));
    this.connection = app.connect(acpStream(child));
  }

  async open(): Promise<void> {
    const agent = this.connection.agent;
    const init = await agent.request('initialize', initializeParams());
    const mcpServers: acp.McpServer[] = [
      {
        type: 'http',
        name: this.options.mcp.name,
        url: this.options.mcp.url,
        headers: Object.entries(this.options.mcp.headers).map(([name, value]) => ({ name, value })),
      },
    ];
    let opened: { configOptions?: acp.SessionConfigOption[] | null; _meta?: Json | null };
    if (this.options.resumeSessionId) {
      if (!init.agentCapabilities?.loadSession) throw new Error('This agy cannot continue a session (no session/load).');
      this.sessionId = this.options.resumeSessionId;
      this.replaying = true;
      try {
        opened = await agent.request('session/load', { sessionId: this.sessionId, cwd: this.options.cwd, mcpServers });
      } finally {
        this.replaying = false;
      }
    } else {
      const created = await agent.request('session/new', { cwd: this.options.cwd, mcpServers });
      this.sessionId = created.sessionId;
      opened = created;
    }
    const tier = (opened._meta as Json | undefined)?.antigravity?.tier?.name;
    if (typeof tier === 'string') lastPlan = tier;
    this.configOptions = opened.configOptions ?? [];
    this.hub.emit({ type: 'session', sessionId: this.sessionId });

    await this.setOption('model', this.options.model);
    if (this.options.effort) await this.setOption('thought_level', this.thoughtLevel(this.options.effort));
    await this.setOption('mode', agyMode(this.permissionMode));
  }

  on(listener: (event: ChatProcessEvent) => void): () => void {
    return this.hub.on(listener);
  }

  prompt(text: string): void {
    if (this.inTurn) {
      this.queued.push(text);
      return;
    }
    void this.runTurn(text);
  }

  sendNow(text: string): void {
    this.prompt(text); // during a turn it waits for the turn to end: ACP has no mid-turn input
  }

  answerPermission(requestId: string, allow: boolean): void {
    const pending = this.permissions.get(requestId);
    if (!pending) return;
    this.permissions.delete(requestId);
    pending.resolve(choose(pending.options, allow));
    if (this.permissions.size === 0 && this.state === 'needs_permission') this.setState('working');
  }

  async setModel(model: string): Promise<void> {
    await this.setOption('model', model, true);
  }

  async setEffort(effort: Effort): Promise<void> {
    await this.setOption('thought_level', this.thoughtLevel(effort), true);
  }

  async setPermissionMode(mode: PermissionMode): Promise<void> {
    this.permissionMode = mode;
    await this.setOption('mode', agyMode(mode));
    if (mode === 'auto') {
      for (const id of [...this.permissions.keys()]) this.answerPermission(id, true);
    }
  }

  async interrupt(): Promise<void> {
    if (!this.inTurn) return;
    this.queued = [];
    // ACP: after session/cancel the client answers open permission requests with "cancelled".
    for (const pending of this.permissions.values()) pending.resolve({ outcome: { outcome: 'cancelled' } });
    this.permissions.clear();
    await this.connection.agent.notify('session/cancel', { sessionId: this.sessionId });
  }

  async stop(): Promise<void> {
    if (this.exited) return;
    this.stopping = true;
    this.queued = [];
    const exited = new Promise<void>((resolve) => this.child.once('exit', () => resolve()));
    if (this.inTurn) await this.interrupt().catch(() => {});
    this.connection.close();
    this.child.stdin.end();
    const term = setTimeout(() => this.child.kill('SIGTERM'), 3_000);
    const kill = setTimeout(() => this.child.kill('SIGKILL'), 6_000);
    await exited;
    clearTimeout(term);
    clearTimeout(kill);
  }

  private async runTurn(text: string): Promise<void> {
    this.inTurn = true;
    this.turnLastText = '';
    this.setState('working');
    let body = text;
    if (this.instructionsPending) {
      this.instructionsPending = false;
      body = `${this.options.instructions.trim()}\n\n---\n\n${text}`;
    }
    let resultText = '';
    let usage: TurnUsage = this.usage(null);
    let limitHit = false;
    try {
      const response = (await this.connection.agent.request('session/prompt', {
        sessionId: this.sessionId,
        prompt: [{ type: 'text', text: body }],
      })) as acp.PromptResponse & { usage?: Json };
      this.flushText();
      resultText = this.turnLastText;
      usage = this.usage(response.usage ?? null);
    } catch (error) {
      this.flushText();
      const message = error instanceof Error ? error.message : String(error);
      limitHit = /quota|rate.?limit|resource.?exhausted|429|limit remaining/i.test(message);
      if (!this.stopping) this.item({ type: 'error', text: message });
    }
    this.inTurn = false;
    if (this.exited) return;
    this.hub.emit({ type: 'turn_end', resultText, usage });
    this.setState('idle');
    if (limitHit) this.hub.emit({ type: 'account_limit', resetsAt: null }); // after turn_end, as for Claude
    const next = this.queued.splice(0);
    if (next.length && !this.stopping) void this.runTurn(next.join('\n\n'));
  }

  private usage(turn: Json | null): TurnUsage {
    return {
      inputTokens: num(turn?.inputTokens),
      outputTokens: num(turn?.outputTokens),
      cacheReadTokens: num(turn?.cachedReadTokens),
      costUsd: null, // agy reports tokens, not money
      contextTokens: this.context.used,
      contextWindow: this.context.size,
    };
  }

  private async setOption(configId: string, value: string, mustExist = false): Promise<void> {
    const option = this.configOptions.find((o) => o.id === configId);
    if (!option || option.type !== 'select') {
      if (mustExist) throw new Error(`This agy session has no "${configId}" option.`);
      return;
    }
    if (option.currentValue === value) return;
    if (!flatOptions(option).includes(value)) {
      throw new Error(`agy does not offer ${configId} "${value}" (it offers: ${flatOptions(option).join(', ')}).`);
    }
    const response = await this.connection.agent.request('session/set_config_option', {
      sessionId: this.sessionId,
      configId,
      value,
    });
    this.configOptions = response.configOptions ?? this.configOptions;
  }

  // Effort to agy's thinking level: the same name, else the nearest level below it that the session offers.
  private thoughtLevel(effort: Effort): string {
    const option = this.configOptions.find((o) => o.id === 'thought_level');
    const offered = option ? flatOptions(option) : [];
    for (let i = EFFORTS.indexOf(effort); i >= 0; i--) {
      if (offered.includes(EFFORTS[i]!)) return EFFORTS[i]!;
    }
    return offered[0] ?? effort;
  }

  private onPermission(params: acp.RequestPermissionRequest): Promise<acp.RequestPermissionResponse> | acp.RequestPermissionResponse {
    if (this.permissionMode === 'auto') return choose(params.options, true);
    this.flushText();
    const requestId = `perm-${++this.permissionCounter}`;
    const tool = params.toolCall;
    return new Promise((resolve) => {
      this.permissions.set(requestId, { options: params.options, resolve });
      this.setState('needs_permission'); // first: a listener that answers at once must find the chat waiting
      this.item({ type: 'permission_request', requestId, tool: toolName(tool), input: tool.rawInput ?? null });
    });
  }

  private onUpdate(params: acp.SessionNotification): void {
    if (this.replaying || params.sessionId !== this.sessionId) return;
    const u = params.update as Json;
    switch (u.sessionUpdate) {
      case 'agent_message_chunk':
        return this.appendText('assistant_text', u.messageId ?? '', u.content);
      case 'agent_thought_chunk':
        return this.appendText('thinking', u.messageId ?? '', u.content);
      case 'tool_call':
        this.flushText();
        this.toolCall(u);
        if (u.status === 'completed' || u.status === 'failed') this.toolResult(u);
        return;
      case 'tool_call_update':
        this.flushText();
        if (!this.toolCalls.has(u.toolCallId) && (u.name || u.title)) this.toolCall(u);
        if (u.status === 'completed' || u.status === 'failed') this.toolResult(u);
        return;
      case 'usage_update':
        this.context = { used: num(u.used), size: num(u.size) };
        return;
      case 'config_option_update':
        if (Array.isArray(u.configOptions)) this.configOptions = u.configOptions;
        return;
    }
  }

  private appendText(kind: 'assistant_text' | 'thinking', id: string, content: Json | undefined): void {
    if (content?.type !== 'text' || typeof content.text !== 'string') return;
    if (this.text.kind !== kind || this.text.id !== id) this.flushText();
    this.text = { kind, id, value: this.text.value + content.text };
  }

  private flushText(): void {
    const { kind, value } = this.text;
    this.text = { kind: '', id: '', value: '' };
    if (!kind || !value.trim()) return;
    this.item({ type: kind, text: value });
    if (kind === 'assistant_text') this.turnLastText = value;
  }

  private toolCall(u: Json): void {
    if (this.toolCalls.has(u.toolCallId)) return;
    this.toolCalls.add(u.toolCallId);
    this.item({ type: 'tool_call', callId: u.toolCallId, name: toolName(u), input: u.rawInput ?? null, subagentOf: null });
  }

  private toolResult(u: Json): void {
    if (this.toolResults.has(u.toolCallId)) return;
    this.toolResults.add(u.toolCallId);
    const text = contentText(u.content) || (typeof u.rawOutput === 'string' ? u.rawOutput : u.rawOutput != null ? JSON.stringify(u.rawOutput) : '');
    this.item({ type: 'tool_result', callId: u.toolCallId, ok: u.status === 'completed', text });
  }

  private item(item: TranscriptItem): void {
    this.hub.emit({ type: 'item', item });
  }

  private setState(state: 'working' | 'needs_permission' | 'idle'): void {
    if (this.state === state) return;
    this.state = state;
    this.hub.emit({ type: 'state', state });
  }

  private onExit(code: number | null, signal: NodeJS.Signals | null): void {
    if (this.exited) return;
    this.exited = true;
    for (const pending of this.permissions.values()) pending.resolve({ outcome: { outcome: 'cancelled' } });
    this.permissions.clear();
    this.connection.close();
    const error = this.stopping ? null : this.stderr.value || `agy exited unexpectedly (${signal ?? `code ${code}`})`;
    this.hub.emit({ type: 'exit', code, error });
  }
}

function agyMode(mode: PermissionMode): string {
  return mode === 'auto' ? 'auto' : 'default';
}

// MCP tools get the same name shape as in Claude (mcp__<server>__<tool>), so the app's tools read alike.
function toolName(tool: Json): string {
  const input = tool.rawInput as Json | undefined;
  if (input && typeof input.ServerName === 'string' && typeof input.ToolName === 'string') {
    return `mcp__${input.ServerName}__${input.ToolName}`;
  }
  return String(tool.name ?? tool.title ?? 'tool');
}

function flatOptions(option: acp.SessionConfigOption): string[] {
  if (option.type !== 'select') return [];
  return (option.options as Json[]).flatMap((o) => (Array.isArray(o.options) ? o.options.map((x: Json) => x.value) : [o.value]));
}

function choose(options: acp.PermissionOption[], allow: boolean): acp.RequestPermissionResponse {
  const kinds = allow ? ['allow_once', 'allow_always'] : ['reject_once', 'reject_always'];
  const option = kinds.map((k) => options.find((o) => o.kind === k)).find(Boolean);
  return option ? { outcome: { outcome: 'selected', optionId: option.optionId } } : { outcome: { outcome: 'cancelled' } };
}
