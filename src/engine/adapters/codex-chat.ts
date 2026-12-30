// One chat with Codex, through its own server (codex-client.ts). What is easy to get wrong here, and is handled below:
// - Who answers a request is a setting of the thread, and Codex may choose its own reviewer model where none is given. So the
//   app always names one, at the start and with every turn, and does not start a chat on another than it named.
// - An interrupt ends the turn, but not a command that runs in it: the app asks for those and ends them.
// - Its sandbox lets commands read the whole disk. What the chat may not see (StartOptions.closed) is closed by name.
// - It keeps a repository's .git closed for writing, also for a coder: each commit is a request to leave the sandbox.
// - The server asks in the middle of a turn, also for the agents of the chat: a request that nobody answers holds it for ever.

import { randomBytes } from 'node:crypto';
import type { ChildProcess } from 'node:child_process';
import type { Effort, LimitWindow, PermissionMode, TranscriptItem, UserQuestion } from '../../shared/protocol.js';
import { CodexAgents } from './codex-agents.js';
import type { CodexClient, CodexServer } from './codex-client.js';
import { agentName, thoughtsOf, toolCalls, toolResults, wordsOf } from './codex-items.js';
import { EventHub, capText, killTree, sanitizeValue, stopProcess, type StderrTail } from './common.js';
import { SessionLoadError, TOOL_TIMEOUT_MS, type ChatProcess, type ChatProcessEvent, type PromptImage, type StartOptions, type TurnUsage } from './types.js';
import { CODEX_ITEMS, CODEX_NOTES, NOT_JSON, TurnLines, failedOn, type UnreadableLine } from './unreadable.js';

type Json = Record<string, any>;

// The permission profiles that the app gives each thread: Codex's own two, and what is closed on top.
export const READS = 'orchestrator-read';
export const WRITES = 'orchestrator-write';

interface Policy {
  approvalPolicy: 'on-request' | 'never';
  approvalsReviewer: 'user' | 'auto_review';
  permissions: string;
}

// Only "auto", where the user chose not to be asked, lets OpenAI's reviewer model answer. A chat that only reads has no
// reviewer there, as that one could let it change files: what its sandbox does not allow fails.
export function policyOf(mode: PermissionMode, readOnly: boolean): Policy {
  const auto = mode === 'auto';
  if (readOnly) return { approvalPolicy: auto ? 'never' : 'on-request', approvalsReviewer: 'user', permissions: READS };
  return { approvalPolicy: 'on-request', approvalsReviewer: auto ? 'auto_review' : 'user', permissions: mode === 'manual' ? READS : WRITES };
}

// Settings for this thread alone, on top of the account's config.toml. By dotted name: the user's own MCP servers stay.
export function threadConfig(o: Pick<StartOptions, 'mcp' | 'closed'>): Json {
  const closed = o.closed?.length ? { filesystem: Object.fromEntries(o.closed.map((dir) => [dir, 'deny'])) } : {};
  return {
    [`mcp_servers.${o.mcp.name}`]: {
      url: o.mcp.url,
      http_headers: o.mcp.headers,
      required: true, // else the chat would start without the app's tools when they are slow to answer
      tool_timeout_sec: TOOL_TIMEOUT_MS / 1000,
      default_tools_approval_mode: 'approve',
    },
    [`permissions.${READS}`]: { extends: ':read-only', ...closed },
    [`permissions.${WRITES}`]: { extends: ':workspace', ...closed },
    project_doc_fallback_filenames: ['CLAUDE.md'], // where a project has no AGENTS.md
  };
}

const FIVE_HOURS = 300;
const WEEK = 10_080;

// The two windows, by their length: which of them comes first differs between plans. Null: neither is there.
export function limitsOf(snapshot: unknown): { fiveHour: LimitWindow | null; weekly: LimitWindow | null } | null {
  const s = (snapshot ?? {}) as Json;
  const window = (minutes: number): LimitWindow | null => {
    const w = [s.primary, s.secondary].find((x) => x?.windowDurationMins === minutes);
    if (typeof w?.usedPercent !== 'number') return null;
    return { usedPct: Math.min(100, Math.max(0, Math.round(w.usedPercent))), resetsAt: typeof w.resetsAt === 'number' ? new Date(w.resetsAt * 1000).toISOString() : null };
  };
  const fiveHour = window(FIVE_HOURS);
  const weekly = window(WEEK);
  return fiveHour || weekly ? { fiveHour, weekly } : null;
}

interface Sent {
  id: string; // comes back with the message once the model gets it
  text: string;
  images: PromptImage[];
}

interface Asked {
  rpcId: string | number;
  answer(allow: boolean): Json;
  cancel: Json;
}

interface AskedUser {
  rpcId: string | number;
  ids: Map<string, string>; // question text -> its id
}

const NO_USAGE = { input: 0, output: 0, cached: 0 };
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export class CodexChat implements ChatProcess {
  readonly provider = 'codex' as const;
  readonly sessionOpened = true; // start() resolves only once the thread is open
  readonly address: string;
  private readonly hub = new EventHub();
  private readonly child: ChildProcess;
  private readonly client: CodexClient;
  private readonly stderr: StderrTail;
  private readonly prefix = randomBytes(4).toString('hex'); // the server numbers its requests from 0 in every process
  private counter = 0;
  private threadId = '';
  private model: string | null;
  private effort: Effort | null;
  private mode: PermissionMode;
  private state: 'working' | 'needs_permission' | 'idle' = 'idle';

  private inTurn = false;
  private turnId: string | null = null; // Codex's turn: one of the app's can take several
  private overId: string | null = null; // the last one that ended
  private turns = 0;
  private starting: Promise<void> | null = null; // turn/start without an answer
  private steering: Promise<void> | null = null;
  private queued: Sent[] = []; // for the running turn, not given to Codex yet
  private unread: Sent[] = []; // given to it, not before the model yet
  private readonly ours = new Set<string>();
  private byOther = false; // a turn that the app did not start, and has not told of yet
  private canceled = false;
  private error: string | null = null;
  private sentDuring = false;
  private finals: string[] = []; // its answers: a message that came during the turn can make it give another
  private answer = ''; // its last words, but for those it called a comment: an answer if nothing follows
  private last = ''; // its last words, whatever it called them
  private readonly partial = new Map<string, string>(); // item id -> its text so far
  private readonly calls = new Set<string>();
  private readonly commands = new Map<string, { threadId: string; command: string; turn: number }>(); // those that run
  private readonly changes = new Map<string, Json>(); // item id -> a change of files that is not made yet

  private readonly agents = new CodexAgents((item) => this.item(item));
  private readonly permissions = new Map<string, Asked>();
  private readonly questions = new Map<string, AskedUser>();
  private readonly lines = new TurnLines(CODEX_NOTES);
  private usage = { ...NO_USAGE }; // of the thread, as last said
  private usageBefore: typeof NO_USAGE | null = null; // null: nothing is known of it before this turn
  private context: { used: number | null; size: number | null } = { used: null, size: null };
  private limits: Json = {};
  private stopping = false;
  private exited = false;

  constructor(
    server: CodexServer,
    private readonly options: StartOptions,
    private readonly stopGraceMs: number,
  ) {
    ({ child: this.child, client: this.client, stderr: this.stderr, address: this.address } = server);
    this.model = options.model && options.model !== 'default' ? options.model : null;
    this.effort = options.effort;
    this.mode = options.permissionMode;
    this.child.once('exit', (code, signal) => this.onExit(code, signal));
    this.client.listen({
      notification: (method, params) => {
        this.hub.emit({ type: 'alive' });
        try {
          this.onNotification(method, params);
        } catch (error) {
          this.unreadable(failedOn(method, error)); // never reaches the engine as an exception
        }
      },
      request: (id, method, params) => {
        try {
          this.onRequest(id, method, params);
        } catch (error) {
          this.client.refuse(id, 'The app could not read this request.');
          this.unreadable(failedOn(method, error));
        }
      },
      unreadable: () => this.unreadable(NOT_JSON),
      closed: () => {
        if (!this.stopping && !this.exited) void killTree(this.child); // it does not talk any more: its end is told once
      },
    });
    if (this.child.exitCode !== null || this.child.signalCode !== null) this.onExit(this.child.exitCode, this.child.signalCode);
  }

  get pid(): number | null {
    return this.child.pid ?? null;
  }

  on(listener: (event: ChatProcessEvent) => void): () => void {
    return this.hub.on(listener);
  }

  async open(): Promise<void> {
    const { resumeSessionId: from, forkSession, cwd, instructions } = this.options;
    const policy = this.policy();
    const params = { cwd, ...(this.model ? { model: this.model } : {}), ...policy, config: threadConfig(this.options), ...(instructions.trim() ? { developerInstructions: instructions } : {}) };
    let opened: Json;
    if (from) {
      try {
        opened = await this.client.request(forkSession ? 'thread/fork' : 'thread/resume', { threadId: from, excludeTurns: true, ...params });
      } catch (error) {
        throw /active writer/i.test(errorText(error)) ? new Error('it is open in another Codex on this Mac: close it there first') : new SessionLoadError(errorText(error));
      }
    } else {
      opened = await this.client.request('thread/start', params);
    }
    const profile = opened.activePermissionProfile?.id;
    if (opened.approvalsReviewer !== policy.approvalsReviewer || profile !== policy.permissions) {
      throw new Error(`Codex did not take the permissions that the app asked for (it answers with the reviewer "${opened.approvalsReviewer}" and the profile "${profile ?? 'none'}")`);
    }
    this.threadId = String(opened.thread.id);
    this.hub.emit({ type: 'session', sessionId: this.threadId });
    this.hub.emit({ type: 'image_input', supported: true });
    if (!this.model && opened.model) this.hub.emit({ type: 'settings', model: { id: String(opened.model), label: null } });
    void this.client.request('account/rateLimits/read').then((r) => this.onLimits(codexBucket(r)), () => {}); // an API key has none
  }

  /* ---------- the user and the engine ---------- */

  prompt(text: string, images: PromptImage[] = []): void {
    if (this.inTurn) return this.sendNow(text, images);
    this.begin();
    this.setState('working');
    this.startTurn([this.sent(text, images)]);
  }

  sendNow(text: string, images: PromptImage[] = []): void {
    if (!this.inTurn) return this.prompt(text, images);
    this.queued.push(this.sent(text, images));
    this.steer();
  }

  answerPermission(requestId: string, allow: boolean): void {
    const asked = this.permissions.get(requestId);
    if (!asked) return;
    this.permissions.delete(requestId);
    this.client.reply(asked.rpcId, asked.answer(allow));
    this.goOn();
  }

  // Codex takes answers only to its own questions: with a note alone, the words go in as a message to the running turn.
  answerQuestion(requestId: string, answers: Record<string, string> | null, note?: string): void {
    const asked = this.questions.get(requestId);
    if (!asked) return;
    this.questions.delete(requestId);
    const given = Object.entries(answers ?? {}).flatMap(([question, answer]) => (asked.ids.has(question) ? [[asked.ids.get(question)!, { answers: [answer] }]] : []));
    this.client.reply(asked.rpcId, { answers: Object.fromEntries(given) });
    if (!given.length && note) this.sendNow(note);
    this.goOn();
  }

  // Each turn is started with all of these; a turn that runs takes what it can.
  async setModel(model: string): Promise<void> {
    this.model = model === 'default' ? null : model;
    if (this.model) await this.settings({ model: this.model }).catch(() => {});
  }

  async setEffort(effort: Effort): Promise<void> {
    this.effort = effort;
    await this.settings({ effort }).catch(() => {});
  }

  // A running turn keeps its sandbox, and can only get another reviewer: the chat says what holds from its next turn on.
  // Requests that wait stay with the user: nobody else has looked at them.
  async setPermissionMode(mode: PermissionMode): Promise<void> {
    const before = this.policy();
    this.mode = mode;
    const { approvalsReviewer, approvalPolicy, permissions } = this.policy();
    let keeps = permissions !== before.permissions || approvalPolicy !== before.approvalPolicy ? 'This turn keeps what it may do without asking' : '';
    if (approvalsReviewer !== before.approvalsReviewer) await this.settings({ approvalsReviewer }).catch(() => (keeps = 'Codex did not change who answers its requests in this turn'));
    if (keeps && this.inTurn) this.item({ type: 'error', text: `${keeps}: the new permissions hold from its next turn on. To have them now, interrupt the chat.` });
  }

  private async settings(change: Json): Promise<void> {
    await this.starting; // before that the turn has no id
    if (this.turnId) await this.client.request('turn/settings/update', { threadId: this.threadId, turnId: this.turnId, ...change });
  }

  // Ends its agents' turns too: they would go on, on the user's limits, with nobody left to tell.
  async interrupt(): Promise<string[]> {
    if (!this.inTurn) return [];
    this.canceled = true;
    const unread = [...this.unread, ...this.queued].map((s) => s.text);
    this.unread = [];
    this.queued = [];
    this.dropRequests();
    await this.starting;
    const running = [...(this.turnId ? [{ threadId: this.threadId, turnId: this.turnId }] : []), ...this.agents.running()];
    await Promise.all(running.map((t) => this.client.request('turn/interrupt', t).catch(() => {}))); // it may have ended by itself just now
    await this.endCommands();
    return unread;
  }

  // An interrupt leaves a command running (measured by others, codex issue tracker): ends those of this turn. One that an
  // earlier turn left running, a dev server for example, goes on.
  private async endCommands(): Promise<void> {
    const mine = [...this.commands].filter(([, c]) => c.turn === this.turns);
    const left: string[] = [];
    for (const threadId of new Set(mine.map(([, c]) => c.threadId))) {
      try {
        const { data } = await this.client.request<{ data: Json[] }>('thread/backgroundTerminals/list', { threadId });
        for (const t of data) {
          if (!mine.some(([id]) => id === t.itemId)) continue;
          const { terminated } = await this.client.request('thread/backgroundTerminals/terminate', { threadId, processId: t.processId });
          if (!terminated) left.push(str(t.command));
        }
      } catch {
        if (!this.exited) left.push(...mine.filter(([id, c]) => c.threadId === threadId && this.commands.has(id)).map(([, c]) => c.command));
      }
    }
    if (left.length) this.item({ type: 'error', text: `The turn is ended, but Codex did not say that this has ended too: ${left.map((c) => `"${c.slice(0, 200)}"`).join(', ')}. Stop the chat to end it.` });
  }

  async stop(): Promise<void> {
    this.stopping = true;
    await stopProcess(this.child, this.stopGraceMs, async () => {
      if (!this.exited) await this.interrupt().catch(() => []);
      this.child.kill('SIGTERM'); // a server does not end when its last client leaves
    });
  }

  async kill(): Promise<void> {
    this.stopping = true;
    await killTree(this.child);
  }

  /* ---------- turns ---------- */

  private policy(): Policy {
    return policyOf(this.mode, this.options.readOnly);
  }

  private sent(text: string, images: PromptImage[]): Sent {
    return { id: `${this.prefix}-${++this.counter}`, text, images };
  }

  private begin(): void {
    this.inTurn = true;
    this.turns++;
    this.canceled = false;
    this.error = null;
    this.sentDuring = false;
    this.finals = [];
    this.answer = this.last = '';
    this.lines.begins();
    this.usageBefore = this.context.used === null ? null : { ...this.usage };
  }

  private startTurn(messages: Sent[]): void {
    for (const m of messages) this.ours.add(m.id);
    const params = {
      threadId: this.threadId,
      input: messages.flatMap(inputOf),
      clientUserMessageId: messages[0]!.id,
      ...(this.model ? { model: this.model } : {}),
      ...(this.effort ? { effort: this.effort } : {}),
      ...this.policy(),
    };
    this.starting = this.client
      .request('turn/start', params)
      .then(
        ({ turn }) => this.turnBegins(String(turn?.id)),
        (error) => this.turnEnds({ id: null, status: 'failed', error: { message: errorText(error) } }),
      )
      .finally(() => (this.starting = null));
  }

  private turnBegins(id: string): void {
    if (id === this.overId || id === this.turnId) return;
    this.turnId = id;
    if (!this.inTurn) {
      this.begin(); // somebody else's: on the Codex screen that is open on this chat, or Codex went on by itself
      this.byOther = true;
    }
    this.steer();
  }

  // Tells of a turn that the app did not start, once it is known what it began with.
  private byOthers(text: string | null): void {
    if (!this.byOther) return;
    this.byOther = false;
    this.hub.emit({ type: 'typed', text });
    this.setState('working');
  }

  // Gives the running turn what waits for it, one after the other. What it does not take goes as the next turn.
  private steer(): void {
    if (this.steering || !this.turnId || !this.queued.length) return;
    const give = async () => {
      while (this.queued.length && this.turnId && !this.canceled) {
        const message = this.queued.shift()!;
        this.ours.add(message.id);
        this.unread.push(message);
        try {
          await this.client.request('turn/steer', { threadId: this.threadId, expectedTurnId: this.turnId, input: inputOf(message), clientUserMessageId: message.id });
          this.sentDuring = true;
        } catch {
          const i = this.unread.indexOf(message);
          if (i < 0) return; // interrupted meanwhile: it was given back
          this.unread.splice(i, 1);
          this.queued.unshift(message);
          return;
        }
      }
    };
    this.steering = give().finally(() => (this.steering = null));
  }

  private async turnEnds(turn: { id: string | null; status: string; error?: Json | null }): Promise<void> {
    if (turn.id && turn.id === this.overId) return;
    if (turn.id) this.overId = turn.id;
    this.turnId = null;
    await this.steering;
    if (this.exited || !this.inTurn) return;
    this.byOthers(null);
    const left = [...this.unread, ...this.queued];
    this.unread = [];
    this.queued = [];
    if (turn.status === 'failed') this.error = [turn.error?.message, turn.error?.additionalDetails].filter(Boolean).join(' ') || 'Codex could not finish the turn.';
    else if (left.length && turn.status === 'completed' && !this.stopping) {
      this.sentDuring = true;
      this.keepAnswer();
      return this.startTurn(left); // each goes this way once: a message that starts a turn is not looked for again
    } else if (left.length) this.error = 'It was interrupted before it read all that was sent to it.';
    if (this.error && !this.canceled) this.item({ type: 'error', text: this.error });
    this.endTurn(turn.error?.codexErrorInfo === 'usageLimitExceeded');
  }

  private keepAnswer(): void {
    if (this.answer) this.finals.push(this.answer);
    this.answer = '';
  }

  private endTurn(limitHit: boolean): void {
    this.inTurn = false;
    const odd = this.lines.ends();
    if (!this.error && !this.canceled) this.unreadable(...odd);
    // account_limit first, so the core knows the chat is at its limit when the turn ends.
    if (limitHit) this.hub.emit({ type: 'account_limit', resetsAt: this.limitEnds() });
    const before = this.usageBefore ?? this.usage;
    const cached = this.usage.cached - before.cached;
    const usage: TurnUsage = {
      inputTokens: this.usage.input - before.input - cached, // Codex counts what it read from its cache in
      outputTokens: this.usage.output - before.output,
      cacheReadTokens: cached,
      costUsd: null, // Codex reports tokens, not money
      contextTokens: this.context.used,
      contextWindow: this.context.size,
    };
    this.keepAnswer();
    const earlier = this.sentDuring ? this.finals.slice(0, -1).join('\n\n') : '';
    this.hub.emit({ type: 'turn_end', resultText: this.finals.at(-1) ?? this.last, ...(earlier ? { earlierText: earlier } : {}), ...(this.error ? { error: this.error } : {}), usage });
    if (!this.inTurn) this.setState('idle'); // a listener may already have started the next prompt
  }

  /* ---------- what the server tells ---------- */

  private onNotification(method: string, p: Json): void {
    const main = p.threadId === this.threadId;
    switch (method) {
      case 'turn/started':
        return main ? this.turnBegins(String(p.turn.id)) : this.agents.turnBegins(p.threadId, String(p.turn.id));
      case 'turn/completed':
        if (main) return void this.turnEnds(p.turn);
        return this.agents.ends(p.threadId, p.turn.status === 'completed', str(p.turn.error?.message));
      case 'thread/started': {
        const { id, parentThreadId, agentNickname, agentRole } = p.thread;
        if (parentThreadId && this.isMine(parentThreadId)) this.agents.begins(id, parentThreadId, { name: str(agentNickname), kind: str(agentRole) });
        return;
      }
      case 'item/started':
      case 'item/completed':
        if (this.isMine(p.threadId)) this.onItem(p.item, p.threadId, method === 'item/completed');
        return;
      case 'item/agentMessage/delta':
        if (main) this.grows('assistant_text', p.itemId, str(p.delta));
        return;
      case 'item/reasoning/summaryPartAdded':
        if (main && p.summaryIndex > 0) this.grows('thinking', p.itemId, '\n\n');
        return;
      case 'item/reasoning/summaryTextDelta':
        if (main) this.grows('thinking', p.itemId, str(p.delta));
        return;
      case 'thread/tokenUsage/updated': {
        if (!main) return;
        const { total, last, modelContextWindow } = p.tokenUsage;
        this.usage = { input: num(total.inputTokens), output: num(total.outputTokens), cached: num(total.cachedInputTokens) };
        this.usageBefore ??= { input: this.usage.input - num(last.inputTokens), output: this.usage.output - num(last.outputTokens), cached: this.usage.cached - num(last.cachedInputTokens) };
        this.context = { used: num(last.totalTokens), size: modelContextWindow ?? null };
        return;
      }
      case 'account/rateLimits/updated':
        return this.onLimits(p.rateLimits);
      case 'serverRequest/resolved':
        return this.onResolved(p.requestId);
      case 'thread/settings/updated': {
        // Only another client can change them behind the app: the real Codex screen on this chat.
        if (!main) return;
        const { model, effort } = p.threadSettings;
        if (model && this.model && model !== this.model) this.hub.emit({ type: 'settings', model: { id: (this.model = String(model)), label: null } });
        if (effort && this.effort && effort !== this.effort) this.hub.emit({ type: 'settings', effort: (this.effort = effort as Effort) });
        return;
      }
      case 'model/rerouted':
        if (main) this.item({ type: 'note', text: `Codex answers with ${p.toModel} in place of ${p.fromModel}.` });
        return;
      default:
        this.lines.got({ type: method });
    }
  }

  private isMine(threadId: string): boolean {
    return threadId === this.threadId || this.agents.callOf(threadId) !== null;
  }

  private onItem(item: Json, threadId: string, done: boolean): void {
    const main = threadId === this.threadId;
    if (item.type === 'userMessage') {
      if (main && done) this.onUserMessage(item);
      return;
    }
    if (main) this.byOthers(null);
    if (done) this.partial.delete(item.id);
    switch (item.type) {
      case 'agentMessage':
      case 'plan': {
        const text = str(item.text);
        if (!done || !text.trim()) return;
        if (!main) return this.agents.says(threadId, text);
        this.last = text;
        if (item.phase !== 'commentary') this.answer = text;
        if (item.phase === 'final_answer') this.keepAnswer();
        this.said();
        return this.item({ type: 'assistant_text', text });
      }
      case 'reasoning': {
        const text = thoughtsOf(item);
        if (!main || !done || !text) return;
        this.said();
        return this.item({ type: 'thinking', text });
      }
      case 'subAgentActivity':
        if (item.kind === 'started' && !this.calls.has(item.id)) {
          this.call(threadId, item.id, 'Agent', { description: agentName(item.agentPath) });
          this.agents.activity(item, threadId);
          this.item({ type: 'tool_result', callId: item.id, ok: true, text: '' });
        } else if (item.kind !== 'started') this.agents.activity(item, threadId);
        return;
      case 'contextCompaction':
        if (main && done) this.hub.emit({ type: 'compacted' });
        return;
    }
    const calls = toolCalls(item, this.options.cwd);
    for (const c of calls) this.call(threadId, c.callId, c.name, c.input);
    if (item.type === 'commandExecution' && !done) this.commands.set(item.id, { threadId, command: str(item.command), turn: this.turns });
    if (item.type === 'fileChange') this.changes.set(item.id, item);
    if (item.type === 'collabAgentToolCall') this.onCollab(item, threadId, done);
    if (!done) return;
    this.commands.delete(item.id);
    this.changes.delete(item.id);
    for (const result of toolResults(item, this.options.cwd, this.options.saveImage)) {
      if (this.calls.delete(result.callId)) this.item(result);
    }
    if (!calls.length && !CODEX_ITEMS.has(item.type)) this.lines.got({ type: item.type });
  }

  private call(threadId: string, callId: string, name: string, input: Json): void {
    if (this.calls.has(callId)) return;
    this.calls.add(callId);
    if (threadId === this.threadId) this.said();
    this.item({ type: 'tool_call', callId, name, input, subagentOf: this.agents.callOf(threadId) });
  }

  private onCollab(item: Json, by: string, done: boolean): void {
    if (item.tool === 'spawnAgent') {
      if (!done) this.agents.calling(item.id, by);
      for (const id of (item.receiverThreadIds ?? []) as string[]) this.agents.begins(id, by, { callId: item.id });
    }
    if (done) this.agents.states(item);
  }

  // Codex puts a message before the model, and says so: from here on it is read.
  private onUserMessage(item: Json): void {
    const id = str(item.clientId);
    const text = wordsOf(item.content);
    const i = this.unread.findIndex((s) => s.id === id || (!id && s.text === text));
    if (i >= 0) {
      this.unread.splice(i, 1);
      this.keepAnswer();
    }
    if (i >= 0 || this.ours.has(id)) return;
    if (this.byOther) return this.byOthers(text);
    if (id) this.hub.emit({ type: 'typed', text }); // written into the app's turn, on the Codex screen of this chat
  }

  private grows(kind: 'assistant_text' | 'thinking', itemId: string, delta: string): void {
    const text = (this.partial.get(itemId) ?? '') + delta;
    this.partial.set(itemId, text);
    if (text.trim()) this.hub.emit({ type: 'partial', kind, text });
  }

  // An update holds only what changed.
  private onLimits(snapshot: unknown): void {
    const s = (snapshot ?? {}) as Json;
    if (s.limitId && s.limitId !== 'codex') return; // of one model, or of another product
    for (const [key, value] of Object.entries(s)) if (value !== null && value !== undefined) this.limits[key] = value;
    const limits = limitsOf(this.limits);
    if (limits) this.hub.emit({ type: 'limits', ...limits });
  }

  // When the window that is used up starts again: the later one where both are.
  private limitEnds(): string | null {
    const l = limitsOf(this.limits);
    const full = [l?.fiveHour, l?.weekly].filter((w) => w && w.usedPct >= 100 && w.resetsAt).map((w) => w!.resetsAt!);
    return full.sort().at(-1) ?? null;
  }

  /* ---------- what the server asks ---------- */

  private onRequest(id: string | number, method: string, p: Json): void {
    const agent = this.agents.callOf(p.threadId) ? { agent: this.agents.nameOf(p.threadId) } : {};
    const decision = (allow: boolean) => ({ decision: allow ? 'accept' : 'decline' });
    switch (method) {
      case 'item/commandExecution/requestApproval': {
        const net = p.networkApprovalContext;
        const why = [str(p.reason), net ? `It wants to reach ${net.host} (${net.protocol}).` : ''].filter(Boolean).join(' ');
        const input = { command: str(p.command), ...(p.cwd && p.cwd !== this.options.cwd ? { cwd: p.cwd } : {}), ...(why ? { description: why } : {}), ...agent };
        return this.askUser('Bash', input, { rpcId: id, answer: decision, cancel: { decision: 'cancel' } });
      }
      case 'item/fileChange/requestApproval': {
        if (this.options.readOnly) {
          this.client.reply(id, decision(false));
          return this.item({ type: 'error', text: "Refused a change of files: this chat reads only. The branch's implementer changes the code." });
        }
        const files = toolCalls(this.changes.get(p.itemId) ?? {}, this.options.cwd).map((c) => c.input.file_path as string);
        const input = { file_path: files[0] ?? str(p.grantRoot), ...(files.length > 1 ? { files } : {}), ...(p.reason ? { description: p.reason } : {}), ...agent };
        return this.askUser('Edit', input, { rpcId: id, answer: decision, cancel: { decision: 'cancel' } });
      }
      case 'item/permissions/requestApproval': {
        const none = { permissions: {}, scope: 'turn' };
        const wants = Object.fromEntries(Object.entries((p.permissions ?? {}) as Json).filter(([, v]) => v !== null));
        if (this.options.readOnly && wants.fileSystem) return this.client.reply(id, none);
        const input = { ...(p.reason ? { description: p.reason } : {}), permissions: sanitizeValue(wants), ...agent };
        return this.askUser('more permissions', input, { rpcId: id, answer: (allow) => (allow ? { permissions: wants, scope: 'turn' } : none), cancel: none });
      }
      case 'item/tool/requestUserInput':
        return this.onQuestions(id, p);
      case 'mcpServer/elicitation/request':
        // A yes or no, e.g. to a tool of a server of the user's own, is a request like the others.
        if (p.requestedSchema && !Object.keys(p.requestedSchema.properties ?? {}).length) {
          const answer = (allow: boolean) => ({ action: allow ? 'accept' : 'decline', content: allow ? {} : null, _meta: null });
          return this.askUser(`the MCP server ${p.serverName}`, { description: capText(str(p.message), 2_000), ...agent }, { rpcId: id, answer, cancel: { action: 'cancel', content: null, _meta: null } });
        }
        this.client.reply(id, { action: 'decline', content: null, _meta: null });
        return this.item({ type: 'error', text: `The MCP server "${p.serverName}" asked something that the app cannot show, and got a no: ${capText(str(p.message) || str(p.title), 500)}` });
    }
    this.client.refuse(id, `Flockwork does not answer ${method}.`);
    this.unreadable({ ...failedOn(method, null), why: 'a request that the app does not know' });
  }

  private onQuestions(rpcId: string | number, p: Json): void {
    const asked = p.questions as Json[];
    if (asked.some((q) => q.isSecret)) {
      // The transcript keeps answers, and passwords do not belong there.
      this.client.reply(rpcId, { answers: {} });
      return this.item({ type: 'error', text: 'Codex asked for something secret. The app takes no secrets, so it got no answer.' });
    }
    const questions: UserQuestion[] = asked.map((q) => ({
      question: str(q.question),
      header: str(q.header),
      options: ((q.options ?? []) as Json[]).map((o) => ({ label: str(o.label), description: str(o.description) })),
      multiSelect: false,
    }));
    const requestId = this.requestId();
    this.questions.set(requestId, { rpcId, ids: new Map(asked.map((q) => [str(q.question), String(q.id)])) });
    this.setState('needs_permission');
    this.item({ type: 'question', requestId, questions });
  }

  private askUser(tool: string, input: Json, asked: Asked): void {
    const requestId = this.requestId();
    this.permissions.set(requestId, asked);
    this.setState('needs_permission'); // first: a listener that answers at once must find the chat waiting
    this.item({ type: 'permission_request', requestId, tool, input });
  }

  private requestId(): string {
    return `cx-${this.prefix}-${++this.counter}`;
  }

  // Answered on the Codex screen of this chat, or taken back: the turn it belongs to is over.
  private onResolved(rpcId: string | number): void {
    for (const open of [this.permissions, this.questions]) {
      for (const [requestId, asked] of open) {
        if (asked.rpcId !== rpcId) continue;
        open.delete(requestId);
        this.hub.emit({ type: 'request_closed', requestId });
        this.goOn();
      }
    }
  }

  private dropRequests(): void {
    for (const a of this.permissions.values()) this.client.reply(a.rpcId, a.cancel);
    for (const q of this.questions.values()) this.client.reply(q.rpcId, { answers: {} });
    this.permissions.clear();
    this.questions.clear();
  }

  private goOn(): void {
    if (!this.permissions.size && !this.questions.size && this.state === 'needs_permission') this.setState(this.inTurn ? 'working' : 'idle');
  }

  /* ---------- to the engine ---------- */

  private said(): void {
    this.lines.said();
    this.hub.emit({ type: 'works' });
  }

  private item(item: TranscriptItem): void {
    if (!this.exited) this.hub.emit({ type: 'item', item });
  }

  private setState(state: typeof this.state): void {
    if (this.state === state) return;
    this.state = state;
    this.hub.emit({ type: 'state', state });
  }

  private unreadable(...lines: UnreadableLine[]): void {
    if (lines.length) this.hub.emit({ type: 'unreadable', lines });
  }

  private onExit(code: number | null, signal: NodeJS.Signals | null): void {
    if (this.exited) return;
    this.exited = true;
    this.client.close();
    this.permissions.clear();
    this.questions.clear();
    const error = this.stopping ? null : this.stderr.value || `Codex ended unexpectedly (${signal ?? `code ${code}`})`;
    this.hub.emit({ type: 'exit', code, ...(signal ? { signal } : {}), error });
  }
}

// The user's limits: the bucket of the account, not that of one model.
export function codexBucket(answer: Json): unknown {
  return answer.rateLimitsByLimitId?.codex ?? answer.rateLimits;
}

function inputOf({ text, images }: Sent): Json[] {
  return [...images.map((i) => ({ type: 'image', url: `data:${i.mimeType};base64,${i.data}` })), { type: 'text', text, text_elements: [] }];
}
