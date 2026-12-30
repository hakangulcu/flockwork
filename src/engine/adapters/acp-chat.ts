// One chat of a program that speaks the Agent Client Protocol (ACP), without a screen. What differs from vendor to vendor is in
// its AcpProgram (acp.ts); nothing here may ask which program it is.

import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { Readable, Writable } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import * as acp from '@agentclientprotocol/sdk';
import { OWN_REQUESTS, type Effort, type FileDiff, type ImageRef, type PermissionMode, type Provider, type SlashCommand, type TranscriptItem } from '../../shared/protocol.js';
import type { AcpAside, AcpProgram } from './acp.js';
import { EventHub, StderrTail, imageNote, killTree, nearest, parseLine, slashName, stopProcess } from './common.js';
import { lineDiff } from './diff.js';
import { SessionLoadError, type ChatProcess, type ChatProcessEvent, type PromptImage, type StartOptions, type TurnUsage } from './types.js';
import { AGY_UPDATES as ACP_UPDATES, NOT_JSON, TurnLines, failedOn, type UnreadableLine } from './unreadable.js';

type Json = Record<string, any>;

// What a tool call's content holds so far; kept: each image seen in the call (by its bytes) to its file or note.
type ToolExtras = { diffs: FileDiff[]; images: ImageRef[]; notes: string[]; kept: Map<string, ImageRef | string> };

export function acpStream(child: ChildProcessWithoutNullStreams): acp.Stream {
  child.stdin.on('error', () => {}); // a write after exit; the exit event reports it
  return acp.ndJsonStream(
    Writable.toWeb(child.stdin) as WritableStream<Uint8Array>,
    Readable.toWeb(child.stdout) as unknown as ReadableStream<Uint8Array>,
  );
}

export function initializeParams(): acp.InitializeRequest {
  return { protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {}, clientInfo: { name: 'orchestrator', version: '0' } };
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

export function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

interface PendingPermission {
  callId: string;
  tool: string;
  options: acp.PermissionOption[];
  resolve: (response: acp.RequestPermissionResponse) => void;
}

interface Queued {
  text: string;
  images: PromptImage[];
  byApp?: boolean; // a word from this adapter to the running turn, not a message someone sent
  refused?: number; // so often the program did not take it, as something else held it (AcpProgram.notTaken)
}

// What the program did not take goes again after a pause, each one twice as long as the one before: seven of them, 6.35 s in all.
// Refused once more, it waits for the end of the prompt that runs, and is given up when it is not taken then either.
const AGAIN_MS = 50;
const MOST_PAUSES = 7;

export class AcpChat implements ChatProcess {
  readonly provider: Provider;
  readonly sessionOpened = true; // start() resolves only after initialize + session/new or session/load succeeded
  private readonly hub = new EventHub();
  private readonly stderr = new StderrTail();
  private readonly connection: acp.ClientConnection;
  private readonly permissions = new Map<string, PendingPermission>();
  private readonly unanswered = new Set<string>(); // calls whose question the program gave up
  private readonly toolCalls = new Set<string>();
  private readonly toolResults = new Set<string>();
  private readonly toolExtras = new Map<string, ToolExtras>(); // until the result
  private imageInput = false;
  private sessionId = '';
  private configOptions: acp.SessionConfigOption[] = [];
  private permissionMode: PermissionMode;
  private chosenMode: PermissionMode; // the last one asked for
  private ownMode: string; // the program's own, as it was last set
  private modeChange: Promise<unknown> = Promise.resolve();
  private instructionsPending: boolean;
  private replaying = false;
  private inTurn = false;
  private queued: Queued[] = []; // sent during the turn, not given to the program yet
  private unseen: string[] = []; // given to the program since the model's last word
  private steered: Queued[] = []; // the same, of what went by a steering call of the vendor's own
  private unsure: Queued[] = []; // given to it as a second prompt: taken once the first is answered, unless it is refused
  private goOn: (() => void) | null = null; // ends the pause before what was refused goes again
  private readonly kinds = new Map<string, string>(); // tool call id -> its kind
  private readonly names = new Map<string, string>(); // tool call id -> its tool's name
  private readonly inputs = new Map<string, unknown>(); // tool call id -> what it gets, until it ends
  private refusalSaid = false; // this turn's chat knows why a tool was refused
  private commandRuns = false; // a slash command's prompt is open
  private openPrompts = 0; // session/prompt requests without an answer; the turn ends with the last
  private sum = { input: null as number | null, output: null as number | null, cacheRead: null as number | null };
  private limitHit = false;
  private canceled = false; // the app stopped this turn
  private error: string | null = null; // of a prompt of this turn: what was sent into it may be unread
  private text = { kind: '' as '' | 'assistant_text' | 'thinking', id: '', value: '' };
  // The turn's last texts with no tool call between them (the app's tell aside).
  private lastTexts: string[] = [];
  private textOpen = false; // no tool call since the last text
  private sentDuring = false;
  // Every text since a message came during the turn, and the one being written then: the program ends the earlier prompt at
  // once and goes on under the new one, so any of them may be the final answer to what came before.
  private kept: string[] = [];
  private context: { used: number | null; size: number | null } = { used: null, size: null };
  private state: 'working' | 'needs_permission' | 'idle' = 'idle';
  private permissionCounter = 0;
  // ACP numbers nothing for us; ids start over in every process, so each process gets its own prefix.
  private readonly permissionPrefix = `perm-${randomBytes(4).toString('hex')}`;
  private arrived: string[] = []; // the updates that came, by type, until the SDK hands them on; ANSWER: a prompt was answered here
  private lost: string[] = []; // those of this turn that it never handed on
  private stopReason = ''; // of the last prompt that was answered
  private readonly turnLines = new TurnLines(ACP_UPDATES);
  private stopping = false;
  private exited = false;
  private exitSignal: NodeJS.Signals | null = null;
  private readonly aside: AcpAside | null;

  get killedBySignal(): boolean {
    return this.exitSignal !== null;
  }

  constructor(
    private readonly child: ChildProcessWithoutNullStreams,
    private readonly options: StartOptions,
    private readonly program: AcpProgram,
    private readonly stopGraceMs: number, // stop(): how long the program may take to end by itself
    private readonly folder: string | null, // outside the chat's own, for the program to let in
  ) {
    this.provider = program.provider;
    this.aside =
      program.aside?.({
        item: (item) => {
          if (item.type === 'question') this.flushText(); // it asks after what it wrote
          this.item(item);
        },
        unreadable: (line) => this.unreadable(line),
        alive: () => this.hub.emit({ type: 'alive' }),
        used: (by) => this.hub.emit({ type: 'used', by }),
        request: (method, params) => this.connection.agent.request(method, params),
        notify: (method, params) => this.connection.agent.notify(method, params),
      }) ?? null;
    this.permissionMode = this.chosenMode = options.permissionMode;
    this.ownMode = program.mode(options.permissionMode, options.readOnly);
    this.instructionsPending = !options.resumeSessionId && options.instructions.trim() !== '';
    child.stderr.on('data', (d) => this.stderr.push(d));
    child.once('exit', (code, signal) => this.onExit(code, signal));
    const app = acp
      .client()
      .onNotification('session/update', ({ params }) => {
        try {
          this.onUpdate(params);
        } catch (error) {
          // An update this adapter does not understand must never reach the engine as an exception.
          this.unreadable(failedOn((params.update as Json).sessionUpdate, error));
        }
      })
      .onRequest('session/request_permission', ({ params, signal }) => this.onPermission(params, signal));
    for (const [method, handle] of Object.entries(this.aside?.methods ?? {})) {
      const asIs = (params: unknown) => (params ?? {}) as Json;
      app.onRequest(method, asIs, ({ params }) => handle(params));
      app.onNotification(method, asIs, async ({ params }) => {
        try {
          await handle(params);
        } catch (error) {
          this.unreadable(failedOn(method, error));
        }
      });
    }
    this.connection = app.connect(acpStream(child));
    const decoder = new StringDecoder('utf8');
    let parts: string[] = [];
    child.stdout.on('data', (chunk: Buffer) => {
      const [end, ...more] = decoder.write(chunk).split('\n');
      parts.push(end!);
      if (!more.length) return;
      const lines = [parts.join(''), ...more];
      parts = [lines.pop()!];
      for (const line of lines) this.onLine(line);
    });
  }

  // The SDK drops a line that is not JSON, and an update in a form that it does not know, without a word to this adapter.
  private onLine(line: string): void {
    const m = parseLine(line);
    if (!m) return line.trim() ? this.unreadable(NOT_JSON) : undefined;
    // What comes right behind the answer that ends the turn is handed on after it.
    if (!m.method && (m.result?.stopReason || (m.error && this.openPrompts))) this.arrived.push(ANSWER);
    if (this.program.knownCalls && typeof m.method === 'string') this.onCall(m.method, 'id' in m);
    if (m.method !== 'session/update' || this.replaying || m.params?.sessionId !== this.sessionId) return;
    const type = m.params?.update?.sessionUpdate;
    if (ACP_UPDATES.has(type)) this.arrived.push(type);
    else this.turnLines.got({ type });
  }

  private onCall(method: string, asks: boolean): void {
    if (ACP_CALLS.has(method) || this.aside?.methods?.[method] || this.program.knownCalls!.has(method)) return;
    if (asks) this.unreadable({ ...failedOn(method, null), why: 'a request that the app does not know' });
    else this.turnLines.got({ type: method });
  }

  errorText(error: unknown): string {
    return this.program.errorText?.(error) ?? (error instanceof Error ? error.message : String(error));
  }

  private unreadable(...lines: UnreadableLine[]): void {
    if (lines.length) this.hub.emit({ type: 'unreadable', lines });
  }

  async open(): Promise<void> {
    const agent = this.connection.agent;
    const init = await agent.request('initialize', initializeParams());
    this.imageInput = init.agentCapabilities?.promptCapabilities?.image === true;
    if (this.program.signIn) await agent.request('authenticate', this.program.signIn((init.authMethods ?? []).map((m) => m.id)));
    const mcpServers: acp.McpServer[] = [
      {
        type: 'http',
        name: this.program.mcpName ?? this.options.mcp.name,
        url: this.options.mcp.url,
        headers: Object.entries(this.options.mcp.headers).map(([name, value]) => ({ name, value })),
      },
    ];
    const more = this.folder && init.agentCapabilities?.sessionCapabilities?.additionalDirectories ? { additionalDirectories: [this.folder] } : {};
    const _meta = this.program.meta && { _meta: this.program.meta };
    let opened: { configOptions?: acp.SessionConfigOption[] | null; _meta?: Json | null };
    if (this.options.resumeSessionId) {
      if (!init.agentCapabilities?.loadSession) throw new SessionLoadError(`This ${this.program.name} cannot continue a session (no session/load).`);
      this.sessionId = this.options.resumeSessionId;
      this.replaying = true;
      try {
        opened = await agent.request('session/load', { sessionId: this.sessionId, cwd: this.options.cwd, mcpServers, ...more, ..._meta });
      } catch (err) {
        throw new SessionLoadError(this.errorText(err));
      } finally {
        this.replaying = false;
      }
    } else {
      const created = await agent.request('session/new', { cwd: this.options.cwd, mcpServers, ...more, ..._meta });
      this.sessionId = created.sessionId;
      opened = created;
    }
    this.program.opened?.(opened);
    this.configOptions = opened.configOptions ?? [];
    this.aside?.opened(this.sessionId);
    this.hub.emit({ type: 'session', sessionId: this.sessionId });
    this.hub.emit({ type: 'image_input', supported: this.imageInput });

    const { optionIds } = this.program;
    if (this.options.model && this.options.model !== 'default') {
      await this.setOption(optionIds.model, this.options.model);
    } else {
      const current = this.configOptions.find((o) => o.id === optionIds.model)?.currentValue;
      if (typeof current === 'string' && current) {
        this.hub.emit({ type: 'settings', model: { id: current, label: null } });
      }
    }
    this.checkModel();
    if (this.options.effort) await this.setOption(optionIds.effort, this.level(this.options.effort));
    if (!this.program.startsInMode) await this.setMode(this.permissionMode);
  }

  // The model can change without the app: by a slash command, or by the program itself.
  private checkModel(): void {
    const current = this.configOptions.find((o) => o.id === this.program.optionIds.model)?.currentValue;
    this.program.checkModel?.(typeof current === 'string' && current ? current : null);
  }

  private async setMode(permissionMode: PermissionMode): Promise<void> {
    const mode = this.program.mode(permissionMode, this.options.readOnly);
    const option = this.program.optionIds.mode;
    if (option !== null) await this.setOption(option, mode);
    else await this.connection.agent.request('session/set_mode', { sessionId: this.sessionId, modeId: mode });
  }

  get pid(): number | null {
    return this.child.pid ?? null;
  }

  on(listener: (event: ChatProcessEvent) => void): () => void {
    return this.hub.on(listener);
  }

  // Why the program failed to open: the last lines it wrote to stderr (waits briefly for it to exit).
  async failureDetail(): Promise<string> {
    if (!this.exited) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 500);
        this.child.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    return this.stderr.value;
  }

  prompt(text: string, images: PromptImage[] = []): void {
    if (this.inTurn) return this.sendNow(text, images);
    this.inTurn = true;
    this.canceled = false;
    this.turnLines.begins();
    this.arrived = this.arrived.filter((type) => type !== ANSWER);
    this.lastTexts = [];
    this.textOpen = false;
    this.kept = [];
    this.sentDuring = false;
    this.refusalSaid = false;
    this.sum = { input: null, output: null, cacheRead: null };
    this.limitHit = false;
    this.error = null;
    this.stopReason = '';
    this.unseen = [];
    this.steered = [];
    this.setState('working');
    void this.send([{ text, images }]);
  }

  sendNow(text: string, images: PromptImage[] = []): void {
    if (!this.inTurn) return this.prompt(text, images);
    this.queued.push({ text, images });
    this.sendQueued();
  }

  // Gives the program the messages at the head of the queue, inside the running turn. A slash command waits for the turn's end,
  // and so does what came after it; nothing goes in while a permission request waits for the user, or while it is not known
  // whether the program took what went before it: so they stay in order.
  private sendQueued(): void {
    const { steer } = this.program;
    if (steer === 'wait' || !this.inTurn || !this.queued.length || this.permissions.size > 0 || slashName(this.queued[0]!.text) || this.commandRuns) return;
    if (steer !== 'prompt') return void this.steer(steer);
    if (!this.unsure.length && !this.goOn) void this.send(this.takeQueued());
  }

  // The same through a call of the vendor's own. The turn does not end before it is answered: what the program refused, because
  // its turn was over, goes as the next prompt.
  private async steer(call: Exclude<AcpProgram['steer'], string>): Promise<void> {
    this.openPrompts++;
    const taken = this.takeQueued();
    this.steered.push(...taken);
    const { text, images } = joined(taken);
    try {
      const { method, params } = call(this.sessionId, this.content(text, images));
      await this.connection.agent.request(method, params);
    } catch {
      this.takeLost();
      this.giveAgain(taken);
    }
    this.promptAnswered();
  }

  // For the next prompt.
  private giveAgain(given: Queued[]): void {
    this.steered = this.steered.filter((q) => !given.includes(q));
    if (this.canceled || this.error) return;
    this.unseen = this.unseen.filter((t) => !given.some((q) => q.text === t));
    this.queued.unshift(...given);
  }

  // ACP has no questions to the user: only an aside can have asked one.
  answerQuestion(requestId: string, answers: Record<string, string> | null, note?: string): void {
    this.aside?.answerQuestion?.(requestId, answers, note);
  }

  answerPermission(requestId: string, allow: boolean): void {
    const callId = this.permissions.get(requestId)?.callId;
    this.answer(requestId, allow);
    if (callId && !allow) this.aside?.denied?.(callId);
  }

  private answer(requestId: string, allow: boolean): void {
    const pending = this.permissions.get(requestId);
    if (!pending) return;
    this.permissions.delete(requestId);
    pending.resolve(this.choose(pending.options, allow));
    if (this.permissions.size === 0 && this.state === 'needs_permission') this.setState('working');
    setTimeout(() => this.sendQueued(), 0); // after the answer itself, which the program waits for
  }

  // The program goes on without the user's answer: a later one does nothing. It is told no all the same, should it still listen.
  private givenUp(requestId: string): void {
    const pending = this.permissions.get(requestId);
    if (!pending) return;
    this.flushText();
    this.item({ type: 'note', text: `${this.program.name} no longer waits for your answer to ${pending.tool}.` });
    this.unanswered.add(pending.callId);
    this.answer(requestId, false);
    this.hub.emit({ type: 'request_closed', requestId });
  }

  async setModel(model: string): Promise<void> {
    this.program.checkModel?.(model);
    await this.setOption(this.program.optionIds.model, model, true);
  }

  async setEffort(effort: Effort): Promise<void> {
    await this.setOption(this.program.optionIds.effort, this.level(effort), true);
  }

  // One change behind the other, so that the program gets the last one last. Asking more counts at once, also while an Auto is
  // on its way; asking less only when the program has taken it, and only for what it asks from then on: a request that waits
  // already is the user's to answer.
  async setPermissionMode(mode: PermissionMode): Promise<void | 'restart'> {
    this.program.checkMode?.(mode);
    this.chosenMode = mode;
    if (mode !== 'auto') this.permissionMode = mode;
    const done = this.modeChange.then(() => this.changeMode(mode));
    this.modeChange = done.catch(() => {});
    return done;
  }

  private async changeMode(mode: PermissionMode): Promise<void | 'restart'> {
    const own = this.program.mode(mode, this.options.readOnly);
    let done: void | 'restart' = undefined;
    if (!this.program.startsInMode) await this.setMode(mode);
    else if (own !== this.ownMode) done = await this.setMode(mode).catch(() => 'restart' as const);
    if (!done) this.ownMode = own;
    if (done || this.chosenMode !== mode) return done; // 'restart': an Auto counts from the next start
    this.permissionMode = mode;
    return done;
  }

  private unread(): string[] {
    return [...this.unseen, ...textsOf(this.queued)];
  }

  async interrupt(): Promise<string[]> {
    if (!this.inTurn) return [];
    this.canceled = true;
    const unread = this.unread();
    this.queued = [];
    this.goOn?.();
    // ACP: after session/cancel the client answers open permission requests with "cancelled".
    this.dropPermissions();
    this.aside?.interrupted?.();
    await this.connection.agent.notify('session/cancel', { sessionId: this.sessionId });
    return unread;
  }

  async stop(): Promise<void> {
    this.stopping = true;
    this.queued = [];
    await stopProcess(this.child, this.stopGraceMs, async () => {
      if (this.inTurn && !this.exited) await this.interrupt().catch(() => []);
      this.connection.close();
    });
  }

  async kill(): Promise<void> {
    this.stopping = true;
    await killTree(this.child);
  }

  // One session/prompt request. A turn has several open when messages came during it: it ends (one turn_end) when the
  // last is answered and nothing is queued.
  private async send(run: Queued[]): Promise<void> {
    if (this.openPrompts++) this.unsure = run;
    const next = joined(run);
    this.commandRuns = !!slashName(next.text);
    let body = next.text;
    // The app's instructions go with the first message that is not a slash command.
    const withInstructions = this.instructionsPending && !slashName(next.text);
    if (withInstructions) body = `${this.options.instructions.trim()}\n\n---\n\n${next.text}`;
    const prompt = this.content(body, next.images, run.some((q) => q.refused));
    try {
      this.checkModel();
      if (withInstructions) this.instructionsPending = false;
      const response = (await this.connection.agent.request('session/prompt', {
        sessionId: this.sessionId,
        prompt,
      })) as acp.PromptResponse & { usage?: Json };
      this.takeLost();
      this.stopReason = response.stopReason;
      if (this.program.limits && slashName(next.text) === this.program.limits.command) {
        this.flushText();
        const limits = this.program.limits.read(this.lastTexts.at(-1) ?? '');
        if (limits) this.hub.emit({ type: 'limits', ...limits });
      }
      const add = (a: number | null, b: unknown) => (num(b) === null ? a : (a ?? 0) + (b as number));
      this.sum.input = add(this.sum.input, response.usage?.inputTokens);
      this.sum.output = add(this.sum.output, response.usage?.outputTokens);
      this.sum.cacheRead = add(this.sum.cacheRead, response.usage?.cachedReadTokens);
    } catch (error) {
      this.takeLost();
      if (withInstructions) this.instructionsPending = true; // the program has not taken them
      const message = this.errorText(error);
      if (this.program.notTaken?.(message) && (await this.goesAgain(run))) return this.promptAnswered();
      this.flushText();
      this.error = message;
      this.limitHit = this.program.isLimit(message);
      if (!this.stopping && !this.exited) this.item({ type: 'error', text: message });
      this.queued = [];
    }
    this.promptAnswered();
  }

  // The program did not take these: they go back to where they waited, and after a pause this turn goes on with them. False: it
  // was tried often enough. The refused prompt counts as open until then, so the turn does not end under them.
  private async goesAgain(run: Queued[]): Promise<boolean> {
    this.unsure = [];
    if (this.canceled) return true; // interrupt() gave them back
    for (const q of run) q.refused = (q.refused ?? 0) + 1;
    const tries = Math.max(...run.map((q) => q.refused!));
    if (tries > MOST_PAUSES && this.openPrompts === 1) return false;
    this.giveAgain(run);
    await new Promise<void>((resolve) => {
      const timer = tries > MOST_PAUSES ? undefined : setTimeout(resolve, AGAIN_MS * 2 ** (tries - 1));
      this.goOn = () => {
        clearTimeout(timer);
        resolve();
      };
    });
    this.goOn = null;
    return true;
  }

  private content(text: string, images: PromptImage[], again = false): acp.ContentBlock[] {
    const prompt: acp.ContentBlock[] = [{ type: 'text', text }];
    if (images.length && this.imageInput) {
      prompt.unshift(...images.map((i): acp.ContentBlock => ({ type: 'image', mimeType: i.mimeType, data: i.data })));
    } else if (images.length && !again) {
      this.item({ type: 'error', text: `${this.program.name} does not take images in this chat: the message went without them.` });
    }
    return prompt;
  }

  private promptAnswered(): void {
    this.unsure = [];
    if (--this.openPrompts > 0) {
      // The turn goes on under the newest prompt, or with what was refused while this one ran.
      this.goOn?.();
      if (this.program.steer === 'prompt') this.sendQueued();
      return;
    }
    this.flushText();
    this.giveAgain(this.steered); // it took them, and ended without a word on them: once, as a prompt is no steering call
    this.commandRuns = false;
    // A cut or refused answer must not look like a whole one, also when a message goes on after it.
    const why = this.canceled || this.error || this.stopping || this.exited ? undefined : CUT[this.stopReason];
    const cut = why && `${this.program.name} ${why}`;
    this.stopReason = ''; // said once
    if (cut) this.item({ type: 'error', text: cut });
    if (this.queued.length && !this.stopping && !this.exited) return void this.send(this.takeQueued());
    if (cut) this.error = cut;
    this.endTurn();
  }

  // Up to the answer of a prompt the SDK has handed on all that it knows.
  private takeLost(): void {
    this.lost.push(...this.arrived.splice(0, this.arrived.indexOf(ANSWER) + 1).filter((type) => type !== ANSWER));
  }

  // Nobody answers these any more: the turn that asked is over.
  private dropPermissions(): void {
    for (const pending of this.permissions.values()) pending.resolve({ outcome: { outcome: 'cancelled' } });
    this.permissions.clear();
  }

  private endTurn(): void {
    this.inTurn = false;
    const odd = this.turnLines.ends();
    const lost = this.lost.splice(0);
    this.dropPermissions();
    if (this.exited) return;
    this.aside?.turnEnded?.();
    this.unreadable(...lost.map((type) => ({ type, why: 'an unknown form' })));
    if (!this.error && !this.canceled) this.unreadable(...odd);
    // account_limit first, so the core knows the chat is at its limit when the turn ends.
    if (this.limitHit) {
      const now = this.configOptions.find((o) => o.id === this.program.optionIds.model)?.currentValue;
      const model = this.program.limitModel?.(typeof now === 'string' ? now : this.options.model) ?? null;
      this.hub.emit({ type: 'account_limit', resetsAt: null, ...(model ? { model } : {}) });
    }
    const usage: TurnUsage = {
      inputTokens: this.sum.input,
      outputTokens: this.sum.output,
      cacheReadTokens: this.sum.cacheRead,
      costUsd: null, // read from no program yet
      contextTokens: this.context.used,
      contextWindow: this.context.size,
    };
    const texts = [...this.kept, ...this.lastTexts];
    const earlier = this.sentDuring ? texts.slice(0, -1).join('\n\n') : '';
    this.hub.emit({ type: 'turn_end', resultText: texts.at(-1) ?? '', ...(earlier ? { earlierText: earlier } : {}), ...(this.error ? { error: this.error } : {}), usage });
    if (!this.inTurn) this.setState('idle'); // a listener may already have started the next prompt
  }

  // The messages sent during the turn, for one follow-up prompt; a slash command goes alone.
  private takeQueued(): Queued[] {
    let n = 0;
    while (n < this.queued.length && !slashName(this.queued[n]!.text)) n++;
    const run = this.queued.splice(0, n || 1);
    this.sentDuring = true;
    this.unseen.push(...textsOf(run));
    return run;
  }

  private async setOption(configId: string, value: string, mustExist = false): Promise<void> {
    const option = this.configOptions.find((o) => o.id === configId);
    if (!option || option.type !== 'select') {
      if (mustExist) throw new Error(`This ${this.program.name} session has no "${configId}" option.`);
      return;
    }
    if (option.currentValue === value) return;
    if (!flatOptions(option).includes(value)) {
      throw new Error(`${this.program.name} does not offer ${configId} "${value}" (it offers: ${flatOptions(option).join(', ')}).`);
    }
    const response = await this.connection.agent.request('session/set_config_option', {
      sessionId: this.sessionId,
      configId,
      value,
    });
    this.configOptions = response.configOptions ?? this.configOptions;
  }

  // Effort to the program's thinking level: the same name, else the nearest level below it that the session offers.
  private level(effort: Effort): string {
    const option = this.configOptions.find((o) => o.id === this.program.optionIds.effort);
    const offered = option ? flatOptions(option) : [];
    return nearest(effort, offered) ?? offered[0] ?? effort;
  }

  private onPermission(params: acp.RequestPermissionRequest, signal: AbortSignal): Promise<acp.RequestPermissionResponse> | acp.RequestPermissionResponse {
    if (this.canceled) return { outcome: { outcome: 'cancelled' } }; // it crossed the cancel
    // The app's own tools never ask (as --allowedTools does for Claude); auto mode allows everything.
    // A title never counts for that: it can be the text of a command. Nor does a joined name: "orch__x" is another server than "orch".
    const appTool = this.mcpOf(params.toolCall)?.server === this.options.mcp.name;
    const kind = params.toolCall.kind ?? this.kinds.get(params.toolCall.toolCallId);
    if (this.options.readOnly && !appTool && !(READER_KINDS as readonly unknown[]).includes(kind)) {
      // The user reads "implementer"; the chat knows that one as the coder, and its own implementers are subagents.
      const text = (who: string) =>
        `Refused ${this.toolName(params.toolCall)}: this chat reads only, so the app lets it use only tools known to read, search, fetch, think or run a command ` +
        `(${this.program.name} calls this one "${kind ?? 'unknown'}"). ${who} changes the code.`;
      this.item({ type: 'error', text: text("The branch's implementer") });
      this.sayRefusal(text("The task's coder"));
      return this.choose(params.options, false);
    }
    const once = this.choose(params.options, true);
    if (once.outcome.outcome === 'cancelled') {
      // It is refused then: to ACP "cancelled" means that the whole turn is, and stays for a request that offers no way to refuse.
      this.flushText();
      this.item({ type: 'error', text: `Refused ${this.toolName(params.toolCall)}: ${this.program.name} offers no way to allow it only this once, so the app allows nothing.` });
      return this.choose(params.options, false);
    }
    if (this.permissionMode === 'auto' || appTool || this.program.unasked?.(this.permissionMode, { ...params.toolCall, kind: (kind ?? null) as acp.ToolKind | null })) return once;
    if (!this.inTurn) return { outcome: { outcome: 'cancelled' } }; // the user is asked only in a turn
    this.flushText();
    const requestId = `${this.permissionPrefix}-${++this.permissionCounter}`;
    const tool = params.toolCall;
    const name = this.toolName(tool);
    signal.addEventListener('abort', () => !this.connection.signal.aborted && this.givenUp(requestId)); // by $/cancel_request
    return new Promise((resolve) => {
      this.permissions.set(requestId, { callId: tool.toolCallId, tool: name, options: params.options, resolve });
      this.setState('needs_permission'); // first: a listener that answers at once must find the chat waiting
      const input = tool.rawInput ?? this.inputs.get(tool.toolCallId) ?? null;
      this.hub.emit({ type: 'item', item: { type: 'permission_request', requestId, tool: name, input }, call: { byAgent: this.byAgent(tool.toolCallId), waits: this.unread() } });
    });
  }

  private choose(options: acp.PermissionOption[], allow: boolean): acp.RequestPermissionResponse {
    const optionId = this.program.permissionOption ? this.program.permissionOption(options, allow) : byKind(options, allow);
    return optionId === undefined ? { outcome: { outcome: 'cancelled' } } : { outcome: { outcome: 'selected', optionId } };
  }

  // The model learns only that its tool was refused: the app says why, once in a turn, as a message into it. After the
  // refusal itself, which the program waits for.
  private sayRefusal(text: string): void {
    // The chat goes on after this: what it wrote so far is not its last text any more, and counts all the same.
    this.flushText();
    this.kept.push(...this.lastTexts.splice(0));
    this.sentDuring = true;
    if (this.refusalSaid) return;
    this.refusalSaid = true;
    // In the queue at once: a program that ends its turn at a no gets it as the next prompt. Else behind the answer itself.
    this.queued.push({ text: `[From the app] ${text} Go on without it, and say in your reply what you could not do.`, images: [], byApp: true });
    setTimeout(() => {
      if (!this.stopping && !this.exited) this.sendQueued();
    }, 0);
  }

  private onUpdate(params: acp.SessionNotification): void {
    if (params.sessionId !== this.sessionId) return;
    const u = params.update as Json;
    const i = this.arrived.indexOf(u.sessionUpdate);
    if (i >= 0) this.arrived.splice(i, 1);
    if (u.sessionUpdate === 'available_commands_update') return this.onCommands(u.availableCommands); // also while loading
    if (this.replaying) return;
    this.hub.emit({ type: 'alive' });
    // Not an update of a tool call: that is the program saying what the tool did. Nor a call of a subagent.
    if (/^agent_|^tool_call$/.test(u.sessionUpdate) && !this.byAgent(u.toolCallId)) {
      this.unseen = textsOf(this.unsure);
      this.steered = [];
      this.hub.emit({ type: 'works' });
    }
    if (typeof u.toolCallId === 'string' && typeof u.kind === 'string') this.kinds.set(u.toolCallId, u.kind);
    if (typeof u.toolCallId === 'string' && u.name && typeof u.name === 'string') this.names.set(u.toolCallId, u.name);
    if (typeof u.toolCallId === 'string' && u.rawInput != null) this.inputs.set(u.toolCallId, u.rawInput);
    switch (u.sessionUpdate) {
      case 'agent_message_chunk':
        return this.appendText('assistant_text', u.messageId ?? '', u.content);
      case 'agent_thought_chunk':
        return this.appendText('thinking', u.messageId ?? '', u.content);
      case 'tool_call':
        this.flushText();
        this.toolCall(u);
        this.toolContent(u);
        if (u.status === 'completed' || u.status === 'failed') this.toolResult(u);
        return;
      case 'tool_call_update':
        this.flushText();
        if (!this.toolCalls.has(u.toolCallId) && (u.name || u.title)) this.toolCall(u);
        this.toolContent(u);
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

  private byAgent(callId: unknown): boolean {
    return typeof callId === 'string' && !!this.program.byAgent?.(callId);
  }

  private appendText(kind: 'assistant_text' | 'thinking', id: string, content: Json | undefined): void {
    if (content?.type !== 'text' || typeof content.text !== 'string') return;
    if (this.text.kind !== kind || this.text.id !== id) this.flushText();
    this.text = { kind, id, value: this.text.value + content.text };
    this.hub.emit({ type: 'partial', kind, text: this.text.value });
  }

  private flushText(): void {
    const { kind, value } = this.text;
    this.text = { kind: '', id: '', value: '' };
    if (!kind || !value.trim()) return;
    this.item({ type: kind, text: value });
    if (kind !== 'assistant_text') return;
    this.turnLines.said();
    this.lastTexts = this.textOpen ? [...this.lastTexts, value] : [value];
    this.textOpen = true;
  }

  private toolCall(u: Json): void {
    if (this.toolCalls.has(u.toolCallId)) return;
    this.toolCalls.add(u.toolCallId);
    this.turnLines.said();
    const name = this.toolName(u);
    if (name !== `mcp__${this.options.mcp.name}__tell` && !this.byAgent(u.toolCallId)) {
      if (this.sentDuring && this.textOpen) this.kept.push(...this.lastTexts.splice(0));
      this.textOpen = false;
    }
    this.item({ type: 'tool_call', callId: u.toolCallId, name, input: u.rawInput ?? null, subagentOf: null });
    this.aside?.called(u.toolCallId, name, u.rawInput ?? null);
  }

  // MCP tools get the same name shape as in Claude (mcp__<server>__<tool>), so the app's tools read alike.
  private toolName(tool: Json): string {
    const mcp = this.mcpOf(tool);
    if (mcp) return `mcp__${mcp.server}__${mcp.tool}`;
    // A title can hold anything: it never passes for a request of the app itself.
    return this.nameOf(tool) ?? (OWN_REQUESTS.includes(tool.title) ? 'a tool without a name' : String(tool.title ?? 'tool'));
  }

  private mcpOf(tool: Json): { server: string; tool: string } | null {
    return tool.rawInput ? this.program.mcpTool(this.nameOf(tool), tool.rawInput) : null;
  }

  // A request may leave out what the call said before. Null: the program never named the tool.
  private nameOf(tool: Json): string | null {
    return (typeof tool.name === 'string' && tool.name) || (this.names.get(tool.toolCallId) ?? null);
  }

  private onCommands(list: unknown): void {
    if (!Array.isArray(list)) return;
    const commands: SlashCommand[] = list
      .filter((c): c is Json => !!c && typeof c === 'object' && typeof c.name === 'string' && c.name !== '')
      .map((c) => ({
        name: c.name.replace(/^\//, ''),
        description: typeof c.description === 'string' ? c.description : '',
        hint: typeof c.input?.hint === 'string' ? c.input.hint : '',
      }));
    this.hub.emit({ type: 'commands', commands });
  }

  // Diffs and images a tool call carries. ACP: an update's content replaces the content before it, so the last
  // update with content counts; an image seen before in the same call reuses its file instead of a new one.
  private toolContent(u: Json): void {
    if (!Array.isArray(u.content) || this.toolResults.has(u.toolCallId)) return;
    const before = this.toolExtras.get(u.toolCallId);
    const kept = before?.kept ?? new Map<string, ImageRef | string>();
    const extras: ToolExtras = { diffs: [], images: [], notes: [], kept };
    for (const c of u.content as Json[]) {
      if (c?.type === 'diff' && typeof c.path === 'string' && typeof c.newText === 'string') {
        const diff = lineDiff(c.path, typeof c.oldText === 'string' ? c.oldText : null, c.newText);
        extras.diffs = [...extras.diffs.filter((d) => d.path !== c.path), diff];
      } else if (c?.type === 'content' && c.content?.type === 'image' && typeof c.content.data === 'string') {
        const data: string = c.content.data;
        const key = createHash('sha256').update(data).digest('hex');
        let got = kept.get(key);
        if (got === undefined) {
          if (kept.size >= 8) continue;
          got = this.options.saveImage(String(c.content.mimeType ?? ''), data) ?? imageNote(data);
          kept.set(key, got);
        }
        if (typeof got === 'string') extras.notes.push(got);
        else if (!extras.images.some((i) => i.id === got.id)) extras.images.push(got);
      }
    }
    this.toolExtras.set(u.toolCallId, extras);
  }

  private toolResult(u: Json): void {
    // agy 1.6.4 gives up a subagent's question after 60 s and says so only here: the call has failed. It sends no $/cancel_request.
    for (const [id, pending] of this.permissions) if (pending.callId === u.toolCallId) this.givenUp(id);
    if (this.toolResults.has(u.toolCallId)) return;
    this.toolResults.add(u.toolCallId);
    this.inputs.delete(u.toolCallId);
    const extras = this.toolExtras.get(u.toolCallId);
    this.toolExtras.delete(u.toolCallId);
    let text = contentText(u.content) || (typeof u.rawOutput === 'string' ? u.rawOutput : u.rawOutput != null ? JSON.stringify(u.rawOutput) : '');
    const exitCode = this.program.exitCode?.(u, text);
    const ok = u.status === 'completed' && !exitCode;
    // It never got its yes. The program need not say so: agy gives such a call no word at all when another one of its step was denied.
    if (this.unanswered.delete(u.toolCallId) && u.status === 'failed') text = [`It did not run: ${this.program.name} no longer waited for your answer.`, text === '{"output":""}' ? '' : text].filter(Boolean).join('\n');
    if (extras?.notes.length) text = [text, ...extras.notes].filter(Boolean).join('\n');
    this.item({
      type: 'tool_result',
      callId: u.toolCallId,
      ok,
      text,
      ...(extras?.images.length ? { images: extras.images } : {}),
      ...(extras?.diffs.length ? { diffs: extras.diffs } : {}),
      ...(exitCode ? { exitCode } : {}),
    });
    this.aside?.answered(u.toolCallId, text, ok);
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
    this.exitSignal = signal;
    this.goOn?.();
    this.aside?.exited();
    this.dropPermissions();
    this.connection.close();
    const error = this.stopping ? null : this.stderr.value || `${this.program.name} exited unexpectedly (${signal ?? `code ${code}`})`;
    this.hub.emit({ type: 'exit', code, ...(signal ? { signal } : {}), error });
  }
}

const ANSWER = '(answer)'; // no type of an update

// The reasons ACP has for a turn that ended before its work was done.
const CUT: Record<string, string> = {
  max_tokens: 'stopped at the longest answer it may give: this one is cut.',
  max_turn_requests: 'stopped at the number of steps it may take in one turn: the work is not done.',
  refusal: 'refused to go on with this.',
};

// The kinds of tool a reading chat may use. The others ACP knows are edit, delete, move, switch_mode and other: "other",
// or no kind at all, can be anything, so it is refused too.
const READER_KINDS: readonly acp.ToolKind[] = ['read', 'search', 'fetch', 'think', 'execute'];

// What ACP itself has a program call the app for, and this chat answers.
const ACP_CALLS: ReadonlySet<string> = new Set(['session/update', 'session/request_permission']);

function flatOptions(option: acp.SessionConfigOption): string[] {
  if (option.type !== 'select') return [];
  return (option.options as Json[]).flatMap((o) => (Array.isArray(o.options) ? o.options.map((x: Json) => x.value) : [o.value]));
}

// What someone sent, without the app's own words.
const textsOf = (run: Queued[]): string[] => run.filter((q) => !q.byApp).map((q) => q.text);

function joined(run: Queued[]): Queued {
  return { text: run.map((q) => q.text).join('\n\n'), images: run.flatMap((q) => q.images) };
}

// A yes is for this one time: one that also allows what comes later is none.
function byKind(options: acp.PermissionOption[], allow: boolean): string | undefined {
  const kinds = allow ? ['allow_once'] : ['reject_once', 'reject_always'];
  return kinds.map((k) => options.find((o) => o.kind === k)).find(Boolean)?.optionId;
}
