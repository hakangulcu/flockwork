// A fake adapter and a running engine for tests. The fake chats are real MCP clients of the engine,
// like the CLIs are, and run a script per chat instead of a model: no tokens.

import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Account, Chat, EngineEvent, Provider, WindowCommandBody } from '../../src/shared/protocol.js';
import type { Adapter, AccountProbe, ChatProcess, ChatProcessEvent, StartOptions } from '../../src/engine/adapters/types.js';
import type { AccountEntry } from '../../src/engine/accounts.js';
import { Engine } from '../../src/engine/engine.js';
import { startServer, type RunningServer } from '../../src/engine/server.js';
import { Store } from '../../src/engine/store.js';

export interface ToolReply {
  text: string;
  isError: boolean;
}

export interface TurnContext {
  chat: string;
  call(tool: string, args?: Record<string, unknown>): Promise<ToolReply>;
}

export type Script = (prompt: string, ctx: TurnContext) => Promise<string> | string;

export interface Turn {
  chat: string;
  prompt: string;
  result: string | null;
  error?: string;
}

export class FakeProcess implements ChatProcess {
  readonly listeners = new Set<(e: ChatProcessEvent) => void>();
  readonly sentNow: string[] = [];
  private client: Client | null = null;
  private sessionSent = false;
  // Like a real CLI: a prompt during a turn is a bug in the core. The flag clears only after turn_end was emitted.
  private inTurn = false;
  stopCalls = 0;

  constructor(
    readonly provider: Provider,
    readonly name: string,
    readonly options: StartOptions,
    private readonly fake: FakeAdapter,
  ) {}

  emit(e: ChatProcessEvent): void {
    for (const l of this.listeners) l(e);
  }

  private async mcp(): Promise<Client> {
    if (!this.client) {
      const client = new Client({ name: 'fake-cli', version: '0' });
      await client.connect(
        new StreamableHTTPClientTransport(new URL(this.options.mcp.url), { requestInit: { headers: this.options.mcp.headers } }),
      );
      this.client = client;
    }
    return this.client;
  }

  prompt(text: string): void {
    if (this.inTurn) throw new Error(`${this.name}: prompt() during a turn`);
    this.inTurn = true;
    if (!this.sessionSent) {
      this.sessionSent = true;
      this.emit({ type: 'session', sessionId: this.options.resumeSessionId ?? randomUUID() });
    }
    const turn: Turn = { chat: this.name, prompt: text, result: null };
    this.fake.turns.push(turn);
    this.emit({ type: 'state', state: 'working' });
    const ctx: TurnContext = {
      chat: this.name,
      call: async (tool, args = {}) => {
        const r = (await (await this.mcp()).callTool({ name: tool, arguments: args }, undefined, { timeout: 30_000 })) as {
          content: { type: string; text: string }[];
          isError?: boolean;
        };
        return { text: r.content.map((c) => c.text).join('\n'), isError: !!r.isError };
      },
    };
    const script = this.fake.scripts.get(this.name) ?? ((p: string) => `done: ${p}`);
    void Promise.resolve()
      .then(() => script(text, ctx))
      .then((result) => {
        turn.result = result;
        this.emit({ type: 'turn_end', resultText: result, usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, costUsd: 0, contextTokens: 10, contextWindow: 1000 } });
        this.inTurn = false;
      })
      .catch((err: unknown) => {
        // A failed expectation or a closed engine: the turn never ends, and the test waiting on it fails.
        turn.error = String(err);
      });
  }

  sendNow(text: string): void {
    this.sentNow.push(text);
  }
  answerPermission(): void {}
  async setModel(): Promise<void> {}
  async setEffort(): Promise<void> {}
  async setPermissionMode(): Promise<void> {}
  async interrupt(): Promise<void> {}
  async stop(): Promise<void> {
    this.stopCalls++;
    if (this.fake.stopBehaviour === 'hang') return new Promise(() => {});
    if (this.fake.stopBehaviour === 'reject') throw new Error('stop failed');
    await this.client?.close();
    this.emit({ type: 'exit', code: 0, error: null });
  }
  on(listener: (e: ChatProcessEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

export class FakeAdapter implements Adapter {
  readonly started: { name: string; options: StartOptions }[] = [];
  readonly processes: FakeProcess[] = [];
  startGate: Promise<void> | null = null; // start() waits for it
  stopBehaviour: 'ok' | 'hang' | 'reject' = 'ok';

  constructor(
    readonly provider: Provider,
    readonly scripts: Map<string, Script>,
    readonly turns: Turn[],
  ) {}

  async probe(): Promise<AccountProbe> {
    const models = this.provider === 'claude' ? ['sonnet', 'haiku'] : ['gemini-neon'];
    return {
      signedIn: true,
      plan: 'max',
      models: models.map((id) => ({ id, label: id, efforts: ['low', 'medium', 'high'], contextWindow: 1000 })),
      cliVersion: '1.0.0',
      testedVersion: true,
    };
  }

  async start(options: StartOptions): Promise<ChatProcess> {
    const name = /^You are "([^"]+)"/.exec(options.instructions)?.[1] ?? '?';
    this.started.push({ name, options });
    if (this.startGate) await this.startGate;
    const p = new FakeProcess(this.provider, name, options, this);
    this.processes.push(p);
    return p;
  }

  async listExisting(_account: Account) {
    return [];
  }
}

export const ACCOUNTS: AccountEntry[] = [
  { name: 'Claude Work', provider: 'claude', configDir: null, look: { color: 'blue', icon: 'briefcase' } },
  { name: 'Claude Personal', provider: 'claude', configDir: '/fake/.claude-personal', look: { color: 'orange', icon: 'person' } },
  { name: 'Gemini', provider: 'gemini', configDir: null, look: { color: 'green', icon: 'star' } },
];

export interface Harness {
  engine: Engine;
  server: RunningServer;
  token: string;
  dataDir: string;
  scripts: Map<string, Script>;
  turns: Turn[];
  claude: FakeAdapter;
  gemini: FakeAdapter;
  events: EngineEvent[];
  account(name: string): Account;
  cmd<T = unknown>(body: WindowCommandBody): Promise<T>;
  chat(name: string): Chat;
  proc(name: string): FakeProcess;
  // A project, plus a top-level chat per name: { name: account }.
  setup(chats: Record<string, string>, opts?: { task?: boolean }): Promise<{ projectId: string; taskId: string | null }>;
  waitFor<T>(fn: () => T | undefined | null | false, what?: string): Promise<T>;
  close(keepData?: boolean): Promise<void>;
}

export async function startHarness(
  opts: { dataDir?: string; askWaitMs?: number; stopTimeoutMs?: number; now?: () => number; allowedOrigins?: string[] } = {},
): Promise<Harness> {
  const dataDir = opts.dataDir ?? mkdtempSync(path.join(os.tmpdir(), 'orchestrator-test-'));
  const store = new Store(dataDir);
  const scripts = new Map<string, Script>();
  const turns: Turn[] = [];
  const claude = new FakeAdapter('claude', scripts, turns);
  const gemini = new FakeAdapter('gemini', scripts, turns);
  const engine = new Engine({ store, adapters: { claude, gemini }, accounts: ACCOUNTS, askWaitMs: opts.askWaitMs, stopTimeoutMs: opts.stopTimeoutMs, now: opts.now });
  await engine.probeAccounts();
  const token = randomUUID();
  const server = await startServer({ engine, token, allowedOrigins: opts.allowedOrigins ?? [] });
  engine.setMcpBase(`http://127.0.0.1:${server.port}`);
  const events: EngineEvent[] = [];
  engine.onEvent((e) => events.push(e));

  const h: Harness = {
    engine,
    server,
    token,
    dataDir,
    scripts,
    turns,
    claude,
    gemini,
    events,
    account: (name) => engine.snapshot().accounts.find((a) => a.name === name)!,
    cmd: async <T>(body: WindowCommandBody) => (await engine.handleCommand({ id: randomUUID(), ...body } as never)) as T,
    chat: (name) => engine.snapshot().chats.find((c) => c.name === name)!,
    proc: (name) => [...claude.processes, ...gemini.processes].filter((p) => p.name === name).at(-1)!,
    async setup(chats, setupOpts = {}) {
      const project = await h.cmd<{ id: string }>({ type: 'create_project', name: 'Demo', repoPath: dataDir, baseBranch: 'main' });
      const task = setupOpts.task ? await h.cmd<{ id: string }>({ type: 'create_task', projectId: project.id, name: 'fix-import' }) : null;
      for (const [name, account] of Object.entries(chats)) {
        await h.cmd({
          type: 'open_chat',
          projectId: project.id,
          taskId: task?.id ?? null,
          parentId: null,
          name,
          accountId: h.account(account).id,
          model: 'sonnet',
          effort: null,
          permissionMode: 'auto',
          firstMessage: null,
        });
      }
      await h.waitFor(() => Object.keys(chats).every((n) => h.chat(n).state === 'idle'), 'chats started');
      return { projectId: project.id, taskId: task?.id ?? null };
    },
    async waitFor(fn, what = 'condition') {
      const until = Date.now() + 5_000;
      for (;;) {
        const v = fn();
        if (v) return v;
        if (Date.now() > until) throw new Error(`Timed out waiting for ${what}`);
        await new Promise((r) => setTimeout(r, 5));
      }
    },
    async close(keepData = false) {
      await engine.shutdown();
      await server.close();
      store.close();
      if (!keepData) rmSync(dataDir, { recursive: true, force: true });
    },
  };
  return h;
}

// A promise the test resolves later: holds a fake chat inside its turn.
export function gate(): { promise: Promise<void>; open: () => void } {
  let open!: () => void;
  const promise = new Promise<void>((r) => (open = r));
  return { promise, open };
}
