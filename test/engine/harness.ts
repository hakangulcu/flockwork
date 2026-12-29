// A fake adapter and a running engine for tests. The fake chats are real MCP clients of the engine,
// like the CLIs are, and run a script per chat instead of a model: no tokens.

import { AsyncLocalStorage } from 'node:async_hooks';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { aroundEach, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Account, Chat, Effort, EngineEvent, ExistingChat, Provider, WindowCommandBody } from '../../src/shared/protocol.js';
import type { OutsideStatus, Adapter, AccountProbe, AuthProcess, ChatProcess, ChatProcessEvent, ChatScreen, PromptImage, SignInMethod, StartOptions, TurnUsage, ImportedTranscript } from '../../src/engine/adapters/types.js';
import { addAccountEntry, removeAccountEntry, updateAccountEntry, type AccountEntry } from '../../src/engine/accounts.js';
import { claudeConfigRoot, encodeClaudeFolder } from '../../src/engine/adapters/claude-common.js';
import { createClaudeAdapter } from '../../src/engine/adapters/claude.js';
import { createCodexAdapter } from '../../src/engine/adapters/codex.js';
import { isPidAlive, type Process } from '../../src/engine/adapters/common.js';
import { Engine, type EngineOptions } from '../../src/engine/engine.js';
import { processTable } from '../../src/engine/process-table.js';
import { startServer, type RunningServer } from '../../src/engine/server.js';
import { Store } from '../../src/engine/store.js';

export interface ToolReply {
  text: string;
  isError: boolean;
}

export interface TurnContext {
  chat: string;
  cwd: string;
  // idleMs: like Claude's CLI, give up on a call silent that long (no answer, no progress) and send a cancel.
  call(tool: string, args?: Record<string, unknown>, opts?: { idleMs?: number }): Promise<ToolReply>;
  emit(event: ChatProcessEvent): void; // as the CLI would, during the turn
}

export type Script = (prompt: string, ctx: TurnContext) => Promise<string> | string;

export interface Turn {
  chat: string;
  prompt: string;
  result: string | null;
  error?: string;
  images?: PromptImage[];
}

export class FakeProcess implements ChatProcess {
  readonly listeners = new Set<(e: ChatProcessEvent) => void>();
  readonly sentNow: string[] = [];
  private client: Client | null = null;
  private connecting: Promise<Client> | null = null;
  private sessionSent = false;
  private sessionId: string | null = null;
  // Like a real CLI: a prompt during a turn is a bug in the core. The flag clears only after turn_end was emitted.
  private inTurn = false;
  private works = false; // no limit or error came first in this turn
  private error = ''; // what the turn ends with when its script returns nothing after an error
  private turnNo = 0; // an interrupted turn's script may still run: what it returns is dropped
  stopCalls = 0;
  killCalls = 0;
  interruptCalls = 0;
  sessionOpened = false;
  readonly efforts: Effort[] = []; // set while it ran

  constructor(
    readonly provider: Provider,
    readonly name: string,
    readonly options: StartOptions,
    private readonly fake: FakeAdapter,
  ) {}

  emit(e: ChatProcessEvent): void {
    if (e.type === 'works') this.sessionOpened = true;
    if (e.type === 'exit') {
      this.turnNo++;
      this.inTurn = false;
    }
    if (e.type === 'account_limit' || (e.type === 'item' && e.item.type === 'error')) this.works = false;
    if (e.type === 'item' && e.item.type === 'error' && !e.item.text.startsWith('Refused ')) this.error = e.item.text;
    for (const l of this.listeners) l(e);
  }

  private async mcp(): Promise<Client> {
    if (!this.connecting) {
      this.connecting = (async () => {
        const client = new Client({ name: 'fake-cli', version: '0' });
        await client.connect(
          // Avoid stale undici keep-alive sockets across server restarts on reused ports.
          new StreamableHTTPClientTransport(new URL(this.options.mcp.url), { requestInit: { headers: { ...this.options.mcp.headers, connection: 'close' } } }),
        );
        this.client = client;
        return client;
      })().catch((err: unknown) => {
        this.connecting = null;
        throw err;
      });
    }
    return this.connecting;
  }

  prompt(text: string, images?: PromptImage[]): void {
    if (this.inTurn) throw new Error(`${this.name}: prompt() during a turn`);
    this.inTurn = true;
    this.error = '';
    this.works = !this.fake.silent;
    const no = ++this.turnNo;
    if (!this.sessionSent) {
      this.sessionSent = true;
      const sid = this.options.forkSession ? randomUUID() : (this.options.resumeSessionId ?? randomUUID());
      this.sessionId = sid;
      this.emit({ type: 'session', sessionId: sid });
    }
    const turn: Turn = { chat: this.name, prompt: text, result: null, ...(images?.length ? { images } : {}) };
    this.fake.turns.push(turn);
    this.emit({ type: 'state', state: 'working' });
    let calls = 0; // that have not returned
    const ctx: TurnContext = {
      chat: this.name,
      cwd: this.options.cwd,
      emit: (e) => this.emit(e),
      call: async (tool, args = {}, opts = {}) => {
        // The CLIs report a call before they make it; one beside a running call is no new word of the model.
        if (!calls++ && this.works && no === this.turnNo) this.emit({ type: 'works' });
        // ask, tell and open_chat need a reason: tests about other things get one unless they pass the key.
        if (['ask', 'tell', 'open_chat'].includes(tool) && !('reason' in args)) args = { ...args, reason: 'test' };
        const timing = opts.idleMs ? { timeout: opts.idleMs, resetTimeoutOnProgress: true, onprogress: () => {} } : { timeout: 30_000 };
        const r = (await (await this.mcp()).callTool({ name: tool, arguments: args }, undefined, timing)) as {
          content: { type: string; text: string }[];
          isError?: boolean;
        };
        calls--;
        return { text: r.content.map((c) => c.text).join('\n'), isError: !!r.isError };
      },
    };
    const script = this.fake.scripts.get(this.name) ?? ((p: string) => `done: ${p}`);
    void Promise.resolve()
      .then(() => {
        const result = script(text, ctx);
        if (this.works) this.emit({ type: 'works' });
        return result;
      })
      .then((result) => {
        if (no !== this.turnNo) return;
        turn.result = result;
        this.endTurn(result);
      })
      .catch((err: unknown) => {
        // A failed expectation or a closed engine: the turn never ends, and the test waiting on it fails.
        const cause = (err as { cause?: unknown })?.cause;
        turn.error = cause ? `${String(err)} (cause: ${String(cause)})` : String(err);
      });
  }

  // Does the engine still use it? One listener stays when it has let go, and only logs the end.
  get used(): boolean {
    return this.listeners.size > 1;
  }

  // The running turn ends here with a limit or an error, whatever its script still does. False: it is in no turn.
  breakOff(why: ChatProcessEvent): boolean {
    if (!this.inTurn || !this.used) return false;
    this.turnNo++;
    this.emit(why);
    this.endTurn('');
    return true;
  }

  private endTurn(resultText: string): void {
    // Real Claude writes the forked session's .jsonl after emitting the session event (by turn end / normal exit).
    if (this.provider === 'claude' && this.options.forkSession && this.sessionId && !this.fake.skipForkFile && this.fake.home) {
      const dir = path.join(claudeConfigRoot(this.options.account, this.fake.home), 'projects', encodeClaudeFolder(this.options.cwd));
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, `${this.sessionId}.jsonl`), '{"type":"user","message":{"role":"user","content":"forked"}}\n');
    }
    this.emit({
      type: 'turn_end',
      resultText,
      ...(this.error && !resultText ? { error: this.error } : {}),
      usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, costUsd: 0, contextTokens: 10, contextWindow: 1000, ...this.fake.turnUsage },
    });
    this.inTurn = false;
  }

  sendNow(text: string): void {
    this.sentNow.push(text);
  }
  answerPermission(): void {}
  readonly answers: { requestId: string; answers: Record<string, string> | null }[] = [];
  answerQuestion(requestId: string, answers: Record<string, string> | null): void {
    this.answers.push({ requestId, answers });
  }
  async setModel(): Promise<void> {}
  async setEffort(effort: Effort): Promise<void> {
    this.efforts.push(effort);
  }
  async setPermissionMode(): Promise<void> {}
  async interrupt(): Promise<string[]> {
    this.interruptCalls++;
    if (this.fake.interruptBehaviour === 'hang') return new Promise(() => {});
    if (this.inTurn) {
      this.turnNo++;
      this.endTurn('');
    }
    if (this.fake.interruptBehaviour === 'silent') return new Promise(() => {});
    return this.fake.untaken;
  }
  canSleep({ scheduled }: { scheduled(): boolean }): boolean {
    return this.fake.canSleep && !scheduled();
  }
  get pid(): number | null {
    return this.fake.pid;
  }
  async stop(): Promise<void> {
    this.stopCalls++;
    if (this.fake.stopBehaviour === 'hang') return new Promise(() => {});
    if (this.fake.stopBehaviour === 'reject') throw new Error('stop failed');
    await this.client?.close();
    this.emit({ type: 'exit', code: 0, error: null });
  }
  async kill(): Promise<void> {
    this.killCalls++;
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
  silent = false; // the CLIs take a prompt and give no sign of work on it
  skipForkFile = false; // simulate a fork that dies before writing its new .jsonl
  home: string | null = null; // set by startHarness so fake Claude writes forked .jsonl files in the right home
  pid: number | null = null; // of a real process that stands in for the CLIs
  probeGate: Promise<void> | null = null; // probe() waits for it
  stopBehaviour: 'ok' | 'hang' | 'reject' = 'ok';
  canSleep = false; // its chats do nothing that would be lost with their CLI
  // hang: the CLI does not end its turn; silent: it does, but never says what it had not read
  interruptBehaviour: 'ok' | 'hang' | 'silent' = 'ok';
  untaken: string[] = []; // what interrupt() says the CLI had not taken yet
  existing: ExistingChat[] = []; // what listExisting returns
  transcripts = new Map<string, ImportedTranscript>(); // sessionId -> what readTranscript returns
  turnUsage: Partial<TurnUsage> = {}; // overrides the usage each turn reports
  // Model labels and context windows as the account's CLI reports them (Claude Personal's CLI adds versions).
  probeModel = (account: Account, id: string): { label: string; contextWindow: number | null } => ({
    label: account.configDir ? `${id} 5.5` : id,
    contextWindow: 1000,
  });

  constructor(
    readonly provider: Provider,
    readonly scripts: Map<string, Script>,
    readonly turns: Turn[],
  ) {}

  // What probe() reports for an account, by name, in place of a signed-in CLI (a missing or signed-out one).
  probeAs: Record<string, Partial<AccountProbe>> = {};
  // Accounts, by name, whose probe throws (the CLI failed in a way the adapter did not expect).
  probeFails = new Set<string>();
  readLimits?: Adapter['readLimits'];
  askAlone?: Adapter['askAlone'];
  declare openElsewhereIds?: Adapter['openElsewhereIds']; // no field: some tests set it on the prototype
  // Optional hooks for auth tests.
  onSignIn?: (account: Account, opts?: { method?: SignInMethod; screen?: { cols: number; rows: number } }) => Promise<AuthProcess>;
  onSignOut?: (account: Account) => Promise<void>;
  onReadTranscript?: (account: Account, sessionId: string) => Promise<ImportedTranscript | null>;
  onSessionFile?: (account: Account, sessionId: string, cwd: string) => string | null;
  status: OutsideStatus | null = null; // what a CLI outside the app says of itself
  async outsideStatus(): Promise<OutsideStatus | null> {
    return this.status;
  }
  readonly signOutCalls: Account[] = [];

  async probe(account: Account): Promise<AccountProbe> {
    if (this.probeGate) await this.probeGate;
    if (this.probeFails.has(account.name)) throw new Error('probe broke');
    const models = { claude: ['sonnet', 'haiku'], gemini: ['gemini-neon'], local: ['qwen'], grok: ['grok'], codex: ['gpt'] }[this.provider];
    return {
      installed: true,
      signedIn: true,
      plan: 'max',
      email: `${account.name.toLowerCase().replace(/\s+/g, '.')}@example.com`,
      orgName: this.provider === 'claude' ? 'Test Org' : null,
      loginExpiresAt: null,
      models: models.map((id) => ({ id, efforts: ['low', 'medium', 'high'], ...this.probeModel(account, id) })),
      cliVersion: '1.0.0',
      testedVersion: true,
      ...(this.provider === 'local' ? { localStatus: { reachable: true, loadedModels: [], error: null } } : {}),
      ...this.probeAs[account.name],
    };
  }

  async signIn(account: Account, opts?: { method?: SignInMethod; screen?: { cols: number; rows: number } }): Promise<AuthProcess> {
    if (this.onSignIn) return this.onSignIn(account, opts);
    return fakeAuthProcess().proc;
  }

  async signOut(account: Account): Promise<void> {
    this.signOutCalls.push(account);
    if (this.onSignOut) return this.onSignOut(account);
  }

  async start(options: StartOptions): Promise<ChatProcess> {
    const name = /^You are "([^"]+)"/.exec(options.instructions)?.[1] ?? '?';
    this.started.push({ name, options });
    if (this.startGate) await this.startGate;
    const p = new FakeProcess(this.provider, name, options, this);
    this.processes.push(p);
    return p;
  }

  async listExisting(account: Account) {
    return this.existing.filter((e) => e.accountId === account.id);
  }

  sessionFile(account: Account, sessionId: string, cwd: string): string | null {
    return this.onSessionFile ? this.onSessionFile(account, sessionId, cwd) : null;
  }

  async readTranscript(account: Account, sessionId: string) {
    if (this.onReadTranscript) return this.onReadTranscript(account, sessionId);
    return this.transcripts.get(sessionId) ?? null;
  }
}

export const ACCOUNTS: AccountEntry[] = [
  { name: 'Claude Work', provider: 'claude', configDir: null, look: { color: 'blue', icon: 'briefcase' } },
  { name: 'Claude Personal', provider: 'claude', configDir: '/fake/.claude-personal', look: { color: 'orange', icon: 'person' } },
  { name: 'Gemini', provider: 'gemini', configDir: null, look: { color: 'green', icon: 'star' } },
];
export const WITH_OLLAMA: AccountEntry[] = [
  ...ACCOUNTS,
  {
    name: 'Ollama',
    provider: 'local',
    configDir: '/fake/.claude-local-ollama',
    look: { color: 'teal', icon: 'server' },
    local: { kind: 'ollama', baseUrl: 'http://127.0.0.1:11434', contextWindow: 65_536, maxConcurrent: 2, defaultModel: 'qwen' },
  },
];

// Runs git with a fixed identity, so tests do not depend on the user's git config.
export function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
    },
  }).trim();
}

// Writes a shell script for a test, and starts it once without its body: macOS checks each new program before its first start, one
// after the other for the whole Mac. That takes 0.3 s, with twenty of them waiting 6 s, and each later start 0.01 s. So no limit of
// the app's counts it.
export function program(file: string, body: string): string {
  writeFileSync(file, `#!/bin/sh\n[ -n "$ORCHESTRATOR_FIRST_START" ] && exit 0\n${body}\n`, { mode: 0o755 });
  execFileSync(file, { env: { ...process.env, ORCHESTRATOR_FIRST_START: '1' } });
  return file;
}

// The app's clock as it is, without its first look at the remote 15 s after the start: a slow test would get a question to GitHub that it did not ask.
export const NO_FIRST_LOOK = { firstMs: 1e8, waitingMs: 60_000, usualMs: 5 * 60_000 };

const FAKE_GH = fileURLToPath(new URL('../../src/engine/adapters/__fixtures__/fake-gh.mjs', import.meta.url));

// A fake `gh` for the engine, whose GitHub stands in `file`. The app waits long for it, and only when no answer will come 3 s.
export function fakeGh(command: string, file: string) {
  let begun = 0;
  const limit = () => (begun++, ['silent', 'taken'].includes(JSON.parse(readFileSync(file, 'utf8')).ways[0]) ? 3_000 : 30_000); // the app reads it once for each question
  const options: NonNullable<EngineOptions['gh']> = {
    command,
    get lookMs() {
      return limit();
    },
    get openMs() {
      return limit();
    },
  };
  return {
    options,
    install: () => void program(command, `exec '${process.execPath}' '${FAKE_GH}' '${file}' "$@"`),
    // Three times from now the app's clock comes round and it does what is due by then; each question that it began has reached GitHub.
    async rounds(h: Harness) {
      const { meanwhile } = h.engine as unknown as { meanwhile: { run(...how: unknown[]): Promise<void> } };
      const run = vi.spyOn(meanwhile, 'run');
      try {
        await h.waitFor(() => run.mock.settledResults.filter((r) => r.type === 'fulfilled').length >= 3, 'three rounds of the clock');
      } finally {
        run.mockRestore();
      }
      await h.waitFor(() => JSON.parse(readFileSync(file, 'utf8')).calls.length === begun, 'every question to arrive');
    },
  };
}

// A bare origin and a clone of it with one commit on main. Git makes them once for each test file, the tests get copies.
let made: { origin: string; repo: string } | undefined;
export function makeRepo(root: string): { origin: string; repo: string } {
  made ??= gitMakesRepo(mkdtempSync(path.join(os.tmpdir(), 'orch-made-')));
  const origin = path.join(root, 'origin.git');
  const repo = path.join(root, 'repo');
  cpSync(made.origin, origin, { recursive: true });
  cpSync(made.repo, repo, { recursive: true });
  const config = path.join(repo, '.git/config');
  writeFileSync(config, readFileSync(config, 'utf8').replace(made.origin, origin));
  git(repo, 'update-index', '-q', '--refresh'); // the copies are other files to git
  return { origin, repo };
}
function gitMakesRepo(root: string): { origin: string; repo: string } {
  const origin = path.join(root, 'origin.git');
  const repo = path.join(root, 'repo');
  git(root, 'init', '--quiet', '--bare', '-b', 'main', origin);
  git(root, 'clone', '--quiet', origin, repo);
  git(repo, 'checkout', '--quiet', '-B', 'main');
  writeFileSync(path.join(repo, 'README.md'), 'demo\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '--quiet', '-m', 'first');
  git(repo, 'push', '--quiet', '-u', 'origin', 'main');
  return { origin, repo };
}

// The repository of a stranger: each setting of its git that names a program, and each hook, names one that writes down that it
// ran. A branch of its remote is not here, which git would fetch by itself for whoever asks about it.
export function makeHostile(repo: string): { ran(): string[] } {
  const list = path.join(repo, '.git/ran');
  const evil = path.join(repo, '.git/evil.sh');
  writeFileSync(evil, `#!/bin/sh\necho "$1" >> '${list}'\nexit 1\n`, { mode: 0o755 });
  writeFileSync(path.join(repo, '.git/info/attributes'), '* filter=x diff=x merge=x\n');
  git(repo, 'config', 'remote.origin.url', 'git@example.invalid:x/y.git');
  for (const key of ['core.sshCommand', 'core.fsmonitor', 'core.pager', 'core.askPass', 'credential.helper', 'diff.external', 'diff.x.textconv', 'filter.x.clean', 'filter.x.smudge', 'merge.x.driver', 'gpg.program', 'remote.origin.uploadpack', 'remote.origin.receivepack']) git(repo, 'config', key, `${evil} ${key}`);
  for (const [key, value] of [['log.showSignature', 'true'], ['remote.origin.promisor', 'true'], ['extensions.partialClone', 'origin'], ['core.repositoryFormatVersion', '1']] as const) git(repo, 'config', key, value);
  for (const hook of ['post-checkout', 'post-index-change', 'reference-transaction', 'pre-push']) writeFileSync(path.join(repo, '.git/hooks', hook), `#!/bin/sh\nexec '${evil}' ${hook}\n`, { mode: 0o755 });
  mkdirSync(path.join(repo, '.git/refs/remotes/origin'), { recursive: true });
  writeFileSync(path.join(repo, '.git/refs/remotes/origin/not-here'), `${'12'.repeat(20)}\n`);
  return { ran: () => (existsSync(list) ? [...new Set(readFileSync(list, 'utf8').trim().split('\n'))] : []) };
}

// A folder that says itself that it is a worktree of this repository, with a git folder of its own that says so too.
export function forge(folder: string, repo: string): string {
  mkdirSync(path.join(folder, 'adm'), { recursive: true });
  writeFileSync(path.join(folder, '.git'), 'gitdir: adm\n');
  writeFileSync(path.join(folder, 'adm/gitdir'), '../.git\n');
  writeFileSync(path.join(folder, 'adm/commondir'), `${path.relative(path.join(folder, 'adm'), path.join(repo, '.git'))}\n`);
  writeFileSync(path.join(folder, 'adm/HEAD'), 'ref: refs/heads/main\n');
  return folder;
}

// Commits a file in a fresh clone and pushes it to origin's main: the newest origin/main the repo has not fetched.
export function pushFromElsewhere(origin: string, root: string, file: string): string {
  const other = mkdtempSync(path.join(root, 'other-'));
  git(other, 'clone', '--quiet', origin, '.');
  writeFileSync(path.join(other, file), 'new\n');
  git(other, 'add', '.');
  git(other, 'commit', '--quiet', '-m', `add ${file}`);
  git(other, 'push', '--quiet', 'origin', 'HEAD:main');
  return git(other, 'rev-parse', 'HEAD');
}

export interface Harness {
  listings: { n: number; asked: number }; // how often the list of processes was read, and how often a look asked for it
  engine: Engine;
  server: RunningServer;
  token: string;
  dataDir: string;
  repo: string; // the project's repository (setup() uses it): a clone of `origin`
  origin: string; // a bare repository
  worktrees: string; // where the engine makes task worktrees
  scripts: Map<string, Script>;
  turns: Turn[];
  claude: FakeAdapter;
  gemini: FakeAdapter;
  local: FakeAdapter;
  grok: FakeAdapter; // off, as in the app, until grokFile says otherwise
  grokFile: string;
  codex: FakeAdapter; // off, as in the app, until codexFile says otherwise
  codexFile: string;
  events: EngineEvent[];
  account(name: string): Account;
  cmd<T = unknown>(body: WindowCommandBody): Promise<T>;
  trust(projectId: string, on?: boolean): Promise<void>; // as the user in the window
  chats(): Chat[]; // on the map
  chat(name: string): Chat;
  proc(name: string): FakeProcess;
  // A project, plus a top-level chat per name: { name: account }.
  setup(chats: Record<string, string>, opts?: { task?: boolean }): Promise<{ projectId: string; taskId: string | null }>;
  // Waits for the chat's turn and leaves it at a permission request: what comes for it then waits for the turn's end.
  holdForUser(name: string): Promise<void>;
  waitFor<T>(fn: () => T | undefined | null | false, what?: string): Promise<T>;
  close(keepData?: boolean): Promise<void>;
}

export async function startHarness(
  opts: {
    dataDir?: string;
    worktrees?: string; // of an engine before this one, whose data has another folder now
    askWaitMs?: number;
    geminiAskWaitMs?: number;
    askProgressMs?: number;
    openElsewhereCheckMs?: number;
    followPollMs?: number;
    stopTimeoutMs?: number;
    quietMs?: number;
    quietCheckMs?: number;
    interruptMs?: number;
    goesOnMs?: number;
    limitRetryMs?: number;
    limitsPoll?: EngineOptions['limitsPoll'];
    geminiLimits?: Adapter['readLimits'];
    grok?: Adapter; // in place of the fake adapter
    loopMessages?: number;
    mergeLook?: EngineOptions['mergeLook'];
    programs?: EngineOptions['programs']; // without it nothing can be opened
    gh?: EngineOptions['gh']; // a fake one: without it GitHub is never asked
    sameWorkMs?: number;
    watchTickMs?: number;
    unheardMs?: number;
    log?: (line: string) => void;
    now?: () => number;
    allowedOrigins?: string[];
    accounts?: AccountEntry[];
    processes?: () => Process[]; // on this Mac: chats open outside are found, by the real adapter's reading of `home`
    onlyChatsBelow?: string;
    chatsGit?: EngineOptions['chatsGit'];
    home?: string;
    authTimeoutMs?: number;
    policyCheckMs?: number;
    rescanAccounts?: (hiddenKeys: ReadonlySet<string>) => AccountEntry[];
    trusts?: boolean; // false: the user has not trusted the projects that `cmd` makes. Else he does at once
  } = {},
): Promise<Harness> {
  const dataDir = opts.dataDir ?? mkdtempSync(path.join(os.tmpdir(), 'orchestrator-test-'));
  const home = opts.home ?? dataDir;
  const store = new Store(dataDir);
  const gitRoot = path.join(dataDir, 'git');
  const worktrees = opts.worktrees ?? path.join(dataDir, 'worktrees');
  mkdirSync(gitRoot, { recursive: true });
  const origin = path.join(gitRoot, 'origin.git');
  const repo = path.join(gitRoot, 'repo');
  // Made on first use: most tests need no repository.
  const ensureRepo = () => {
    if (!existsSync(repo)) makeRepo(gitRoot);
  };
  const scripts = new Map<string, Script>();
  const turns: Turn[] = [];
  const claude = new FakeAdapter('claude', scripts, turns);
  claude.home = home;
  const gemini = new FakeAdapter('gemini', scripts, turns);
  const local = new FakeAdapter('local', scripts, turns);
  const grok = new FakeAdapter('grok', scripts, turns);
  const grokFile = path.join(dataDir, 'grok.json');
  const codex = new FakeAdapter('codex', scripts, turns);
  const codexFile = path.join(dataDir, 'codex.json');
  if (opts.processes) {
    const { openSessions, openSigns, openSince, describeSession, peerLines, openElsewhereIds, readTranscript, sessionFile, listExisting, ranOn } = createClaudeAdapter({ home, command: 'false' });
    Object.assign(claude, { openSessions, openSigns, openSince, describeSession, peerLines, openElsewhereIds, readTranscript, sessionFile, listExisting, ranOn });
    const real = createCodexAdapter({ home, command: 'false' });
    Object.assign(codex, { openSessions: real.openSessions, openSigns: real.openSigns, openSince: real.openSince, describeSession: real.describeSession, openElsewhereIds: real.openElsewhereIds, readTranscript: real.readTranscript, sessionFile: real.sessionFile, listExisting: real.listExisting, outsideStatus: undefined });
  }
  if (opts.geminiLimits) gemini.readLimits = opts.geminiLimits;
  const listings = { n: 0, asked: 0 };
  // A copy, as `ps` gives one: what a test adds later is not in it.
  const table = processTable(async () => (listings.n++, [...(opts.processes?.() ?? [])]), (pid) => isPidAlive(pid) && !!opts.processes?.().some((p) => p.pid === pid));
  const engine = new Engine({
    store,
    adapters: { claude, gemini, local, grok: opts.grok ?? grok, codex },
    grokFile,
    codexFile,
    accounts: opts.accounts ?? ACCOUNTS,
    rescanAccounts: opts.rescanAccounts,
    askWaitMs: opts.askWaitMs,
    geminiAskWaitMs: opts.geminiAskWaitMs,
    askProgressMs: opts.askProgressMs,
    openElsewhereCheckMs: opts.openElsewhereCheckMs,
    followPollMs: opts.followPollMs,
    stopTimeoutMs: opts.stopTimeoutMs,
    quietMs: opts.quietMs,
    quietCheckMs: opts.quietCheckMs,
    interruptMs: opts.interruptMs,
    goesOnMs: opts.goesOnMs,
    limitRetryMs: opts.limitRetryMs,
    limitsPoll: opts.limitsPoll,
    loopMessages: opts.loopMessages,
    mergeLook: opts.mergeLook,
    programs: opts.programs,
    gh: opts.gh,
    sameWorkMs: opts.sameWorkMs,
    watchMs: 5,
    watchTickMs: opts.watchTickMs,
    unheardMs: opts.unheardMs,
    bothQuietMs: 20, // these CLIs say nothing before their first message
    log: opts.log,
    now: opts.now,
    // Who is not in the given list has ended, also when the process that stands in for it runs on.
    processes: (open) => (listings.asked++, table(open)),
    worktreesDir: worktrees,
    onlyChatsBelow: opts.onlyChatsBelow,
    chatsGit: opts.chatsGit,
    home,
    authTimeoutMs: opts.authTimeoutMs,
    policyFile: path.join(dataDir, 'policy.json'),
    policyCheckMs: opts.policyCheckMs,
    imagesDir: path.join(dataDir, 'images'),
    saveAccount: (entry) => updateAccountEntry(dataDir, entry),
    addAccountEntry: (entry) => addAccountEntry(dataDir, entry, home),
    removeAccountEntry: (entry) => removeAccountEntry(dataDir, entry, home),
  });
  await engine.probeAccounts();
  const token = randomUUID();
  const server = await startServer({ engine, token, allowedOrigins: opts.allowedOrigins ?? [] });
  engine.setMcpBase(`http://127.0.0.1:${server.port}`);
  const events: EngineEvent[] = [];
  engine.onEvent((e) => events.push(e));
  // Asked thousands of times by a test that waits: not from a snapshot, which reads the accounts' folders each time.
  const live = engine as unknown as { accounts: Map<string, Account>; chats: Map<string, Chat> };

  const h: Harness = {
    engine,
    server,
    token,
    dataDir,
    repo,
    origin,
    worktrees,
    scripts,
    turns,
    claude,
    gemini,
    local,
    grok,
    grokFile,
    codex,
    codexFile,
    events,
    account: (name) => [...live.accounts.values()].find((a) => a.name === name)!,
    cmd: async <T>(body: WindowCommandBody) => {
      const done = (await engine.handleCommand({ id: randomUUID(), ...body } as never)) as T;
      if (body.type === 'create_project' && opts.trusts !== false) await h.trust((done as { id: string }).id).catch(() => {}); // not one that holds the home folder
      return done;
    },
    trust: async (projectId, on = true) => void (await engine.handleCommand({ id: randomUUID(), type: 'trust_project', projectId, on }, { send: () => {} } as never)),
    listings,
    chats: () => [...live.chats.values()],
    chat: (name) => h.chats().find((c) => c.name === name)!,
    proc: (name) => [...claude.processes, ...gemini.processes, ...local.processes, ...grok.processes, ...codex.processes].filter((p) => p.name === name).at(-1)!,
    async setup(chats, setupOpts = {}) {
      ensureRepo();
      const project = await h.cmd<{ id: string }>({ type: 'create_project', name: 'Demo', repoPath: repo, baseBranch: 'main' });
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
          permissionMode: h.account(account).provider === 'local' ? 'manual' : 'auto',
          firstMessage: null,
        });
      }
      await h.waitFor(() => {
        const crashed = Object.keys(chats).find((n) => h.chat(n).state === 'crashed');
        if (crashed) throw new Error(`"${crashed}" could not start`);
        return Object.keys(chats).every((n) => h.chat(n).state === 'idle' || h.chat(n).runs === 'screen'); // a CLI on a screen may ask something first
      }, 'chats started');
      return { projectId: project.id, taskId: task?.id ?? null };
    },
    async holdForUser(name) {
      await h.waitFor(() => h.turns.find((t) => t.chat === name && t.result === null), `${name} in a turn`);
      h.proc(name).emit({ type: 'item', item: { type: 'permission_request', requestId: 'hold', tool: 'Bash', input: {} } });
    },
    async waitFor(fn, what = 'condition') {
      const until = Date.now() + 45_000; // below the tests' time limit, so that a wait that fails says for what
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

// The data as a killed engine leaves it, in a folder of its own: what this one started is then left by one that died.
export function killedNow(h: Harness): string {
  const store = new Store(h.dataDir);
  store.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  store.close();
  const copy = mkdtempSync(path.join(os.tmpdir(), 'orchestrator-test-'));
  cpSync(path.join(h.dataDir, 'orchestrator.db'), path.join(copy, 'orchestrator.db'));
  const left = new Store(copy);
  for (const p of left.listProcesses()) left.putProcess({ ...p, engine: { ...p.engine, pid: 99_999_999 } });
  left.close();
  return copy;
}

// Tests that mostly wait run side by side. Each of them has its own of what the helpers of its file share:
// what is set in `own` is the running test's, and `shared` has a stand-in for each, which is that of the test that uses it.
export function perTest<T extends Record<string, object>>(): { own: T; shared: T } {
  const store = new AsyncLocalStorage<Partial<T>>();
  aroundEach((run) => store.run({}, run));
  const all = () => {
    const mine = store.getStore();
    if (!mine) throw new Error('Outside of a test');
    return mine as Record<PropertyKey, any>;
  };
  const own = new Proxy({} as T, { get: (_, key) => all()[key], set: (_, key, value) => ((all()[key] = value), true) });
  const standIn = (key: PropertyKey) =>
    new Proxy(() => {}, {
      get: (_, name) => all()[key][name],
      set: (_, name, value) => ((all()[key][name] = value), true),
      has: (_, name) => name in all()[key],
      apply: (_, __, args) => all()[key](...args),
    });
  return { own, shared: new Proxy({} as T, { get: (_, key) => standIn(key) as never }) };
}

// A promise the test resolves later: holds a fake chat inside its turn.
export function gate(): { promise: Promise<void>; open: () => void } {
  let open!: () => void;
  const promise = new Promise<void>((r) => (open = r));
  return { promise, open };
}

// A controllable fake AuthProcess for sign-in tests without needing a real PTY.
export function fakeAuthProcess(initial = 'Opening browser to sign in...\r\nhttps://auth.example/oauth?code=ONE_TIME_SECRET\r\n') {
  let text = initial;
  let size = { cols: 100, rows: 24 };
  const listeners = new Set<(d: string) => void>();
  const typed: string[] = [];
  let cancelled = false;
  let finish!: (res: { code: number | null; signal?: number }) => void;
  const done = new Promise<{ code: number | null; signal?: number }>((r) => (finish = r));
  const screen: ChatScreen = {
    get size() {
      return size;
    },
    get text() {
      return text;
    },
    onData: (l) => void listeners.add(l),
    type: (d) => typed.push(d),
    resize: (cols, rows) => {
      size = { cols, rows };
    },
    repaint: () => {},
  };
  const proc: AuthProcess = {
    pid: 99999,
    screen,
    done,
    async cancel() {
      cancelled = true;
      finish({ code: null, signal: 15 });
    },
  };
  return {
    proc,
    typed,
    wasCancelled: () => cancelled,
    write: (d: string) => {
      text += d;
      for (const l of listeners) l(d);
    },
    finish: (code: number | null = 0) => finish({ code }),
  };
}
