// A made-up world for random runs of what happens at a limit (limits-random.test.ts): fake CLIs on accounts that fill up and
// get room again, a clock that only the run moves, and a record of all that the user and the CLIs would see. The same seed
// plays the same run on any checkout of the engine, so two of them can be compared.
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { vi } from 'vitest';
import type { Account, Chat, EngineEvent, Id, LimitHandoverRule, Project, Provider, RuleSet, Task, WindowCommandBody } from '../../src/shared/protocol.js';
import type { AccountProbe, Adapter, ChatProcess, ChatProcessEvent, LimitsRead, StartOptions } from '../../src/engine/adapters/types.js';
import { normalizedAccountKey, type AccountEntry } from '../../src/engine/accounts.js';
import type { Engine, Runtime } from '../../src/engine/engine.js';
import type { HeldTurn, LimitState } from '../../src/engine/limit-state.js';
import type { Store } from '../../src/engine/store.js';
import { GO_ON, Promises } from './limits-promises.js';

export interface Code {
  Engine: typeof Engine;
  Store: typeof Store;
}

export interface Played {
  seen: string[]; // all that came out, in order
  log: string[]; // the lines of the engine's log
  // The most starts of a chat within any limitRetryMs of the last part of the run, in which nobody writes and every account
  // refuses each turn after some work, though its readings say it has room.
  alone: { chat: string; starts: number; names: boolean }[]; // names: the refusals name a reset, which has soon passed
  // From this line on an engine with the faults that `differs` names shows something else. Null: they did not come up.
  apart: number | null;
  forgotten: string[]; // asks that are open at the end, and that nobody has any more
  broken: string[]; // promises of limits-promises.ts
}

const START = Date.parse('2026-12-20T12:00:00Z');
const DAY = 24 * 60 * 60_000;
const realImmediate = setImmediate;
const LOOK = (color: string, icon: string) => ({ color, icon }) as Account['look'];
export const ACCOUNTS: AccountEntry[] = [
  { name: 'Work', provider: 'claude', configDir: null, look: LOOK('blue', 'briefcase') },
  { name: 'Personal', provider: 'claude', configDir: '~/.claude-personal', look: LOOK('orange', 'person') },
  { name: 'Spare', provider: 'claude', configDir: '~/.claude-spare', look: LOOK('purple', 'star') },
  { name: 'Gem', provider: 'gemini', configDir: null, look: LOOK('green', 'star') },
  { name: 'Mac', provider: 'local', configDir: '~/.claude-local', look: LOOK('teal', 'server'), local: { kind: 'ollama', baseUrl: 'http://127.0.0.1:11434', contextWindow: 65_536, maxConcurrent: 1, defaultModel: 'qwen' } },
];
const MODELS: Record<Provider, string[]> = { claude: ['sonnet', 'haiku'], gemini: ['gemini-neon'], local: ['qwen'], grok: ['grok'], codex: ['gpt'] };
const CHATS: Record<string, string> = { A: 'Work', B: 'Work', C: 'Personal', D: 'Gem', K: 'Work' }; // K answers for the code of a task
const NAMES = Object.keys(CHATS);

type Luck = (() => number) & { ms(max: number): number; pick<T>(list: readonly T[]): T; chance(p: number): boolean };

// Numbers from the seed and what they are for, so that two checkouts draw the same ones also where one does more in between.
function luckOf(seed: number, ...what: (string | number)[]): Luck {
  let h = seed >>> 0;
  for (const c of what.join('|')) h = Math.imul(h ^ c.charCodeAt(0), 0x01000193) >>> 0;
  const next = () => {
    h = (h + 0x6d2b79f5) >>> 0;
    let t = Math.imul(h ^ (h >>> 15), 1 | h);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  return Object.assign(next, {
    ms: (max: number) => Math.floor(next() * max),
    pick: <T>(list: readonly T[]) => list[Math.floor(next() * list.length)]!,
    chance: (p: number) => next() < p,
  });
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const settle = () => new Promise<void>((r) => realImmediate(r)); // all that is ready runs before this
const iso = (at: number) => new Date(at).toISOString();

// Moves the clock on, timer by timer, and lets each finish what it starts.
async function pass(ms: number): Promise<void> {
  let there = false;
  setTimeout(() => (there = true), ms);
  await settle();
  while (!there) {
    vi.advanceTimersToNextTimer();
    await settle();
  }
}

async function outcome(what: Promise<unknown>): Promise<void> {
  let over = false;
  void what.catch(() => {}).then(() => (over = true));
  await settle();
  for (let i = 0; !over; i++) {
    if (i > 20_000) throw new Error('it never ends');
    vi.advanceTimersToNextTimer();
    await settle();
  }
}

// What an account says when it is full, until when, and for which model (null: all).
interface Full {
  until: number;
  says: 'when' | 'nothing' | 'past';
  model: string | null;
}

// One start of the engine, with its CLIs.
class Life {
  over = false;
  readonly clis: Cli[] = [];
  readonly turns = new Map<string, number>();
  readonly outside = new Set<string>(); // sessions open in a terminal
  readonly asks: { chat: string; requestId: string; question: boolean }[] = []; // that wait for the user
  readonly signedOut = new Set<string>();
  reads = 0;
  engine!: Engine;

  constructor(readonly world: World) {}

  say(line: string): void {
    if (!this.over) this.world.say(line);
  }

  count(name: string): number {
    const n = (this.turns.get(name) ?? 0) + 1;
    this.turns.set(name, n);
    return n;
  }

  adapter(provider: Provider): Adapter {
    const { world } = this;
    return {
      provider,
      probe: async (account) => this.probe(account),
      listExisting: async () => [],
      openElsewhereIds: async (_a, ids) => new Set(ids.filter((id) => this.outside.has(id))),
      readLimits: provider === 'local' ? undefined : (account, opts) => this.read(account, opts?.signal),
      signOut: async (account: Account) => {
        await sleep(500);
        this.signedOut.add(account.name);
      },
      start: async (options: StartOptions) => {
        const name = /^You are "([^"]+)"/.exec(options.instructions)?.[1] ?? '?';
        const luck = luckOf(world.seed, 'start', name, this.clis.length);
        await sleep(luck.ms(800));
        this.say(`start ${name} on ${options.account.name} ${options.model}${options.resumeSessionId ? ` resumes ${options.resumeSessionId}` : ''}${options.forkSession ? ' as a copy' : ''}`);
        if (luck.chance(0.02)) throw new Error('spawn failed');
        const cli = new Cli(this, name, options);
        this.clis.push(cli);
        return cli;
      },
    } as Adapter;
  }

  private probe(account: Account): AccountProbe {
    return {
      installed: true,
      signedIn: !this.signedOut.has(account.name),
      plan: 'max',
      email: `${account.name.toLowerCase()}@example.com`,
      orgName: null,
      loginExpiresAt: null,
      models: MODELS[account.provider].map((id) => ({ id, label: id, efforts: ['low', 'high'], contextWindow: 1000 })),
      cliVersion: '1.0.0',
      testedVersion: true,
      ...(account.provider === 'local' ? { localStatus: { reachable: true, loadedModels: [], error: null } } : {}),
    } as AccountProbe;
  }

  private async read(account: Account, signal?: AbortSignal): Promise<LimitsRead> {
    const luck = luckOf(this.world.seed, 'read', account.name, ++this.reads);
    await sleep(luck.ms(luck.chance(0.3) ? 9_000 : 1_500));
    const { lies } = this.world;
    if (!lies && luck.chance(0.06)) return new Promise((resolve) => signal?.addEventListener('abort', () => resolve(null)));
    if (!lies && luck.chance(0.06)) throw new Error('usage failed');
    if (!lies && luck.chance(0.06)) return null;
    const full = lies || luck.chance(0.08) ? null : this.world.fullness(account.name);
    const names = full?.says === 'when' || luck.chance(0.5);
    const window = (usedPct: number) => ({ usedPct, resetsAt: full && !names ? null : iso(full?.until ?? Date.now() + DAY) });
    return {
      fiveHour: full && !full.model ? window(100) : { usedPct: luck.ms(90), resetsAt: iso(Date.now() + DAY) },
      weekly: { usedPct: luck.ms(90), resetsAt: iso(Date.now() + 3 * DAY) },
      ...(account.provider === 'claude' && luck.chance(0.7) ? { models: { [full?.model ?? 'sonnet']: full?.model ? window(100) : { usedPct: luck.ms(90), resetsAt: iso(Date.now() + DAY) } } } : {}),
    };
  }
}

class Cli implements ChatProcess {
  readonly provider: Provider;
  readonly pid = null;
  readonly sessionOpened = true;
  private readonly listeners = new Set<(e: ChatProcessEvent) => void>();
  private turnNo = 0;
  private inTurn = false;
  private prompted = ''; // its last prompt
  private ended = false;
  private sent: string[] = [];
  private session: string | null = null;
  private answer: (() => void) | null = null;

  constructor(
    private readonly life: Life,
    readonly name: string,
    private readonly options: StartOptions,
  ) {
    this.provider = options.account.provider;
  }

  // Does the engine still use it?
  get used(): boolean {
    return !this.ended && this.listeners.size > 1;
  }

  get busy(): boolean {
    return this.inTurn;
  }

  on(listener: (e: ChatProcessEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  emit(e: ChatProcessEvent): void {
    if (this.life.over) return;
    if (this.used) {
      const { world, engine } = this.life;
      const { r, cut, look, hit } = atLimit(engine, chatNamed(world, this.name)?.id ?? null);
      if (e.type === 'account_limit') world.promises.limit(this.name, !r?.given);
      const switched = r?.given && this.prompted.includes('so the user switched you to');
      if (((e.type === 'turn_end' || e.type === 'exit') && (cut || look) && hit) || (e.type === 'account_limit' && (r?.interrupting || switched))) world.differs();
    }
    if (e.type === 'exit') {
      this.ended = true;
      this.inTurn = false;
    }
    const { world, engine } = this.life;
    const line = world.seen.length;
    for (const l of [...this.listeners]) l(e);
    // Where the chat stays, what waited on it was told "null".
    if (e.type === 'account_limit' && e.resetsAt && Date.parse(e.resetsAt) <= Date.now() && !atLimit(engine, chatNamed(world, this.name)?.id ?? null).hit) world.differs(line);
  }

  prompt(text: string): void {
    this.prompted = text;
    this.life.say(`prompt ${this.name} on ${this.options.account.name}: ${text}`);
    if (this.inTurn) this.life.say(`BUG: prompt() during a turn of ${this.name}`);
    this.life.world.prompted(this.name);
    this.life.world.promises.turn(this.name, text);
    this.begin();
  }

  // The user types on its screen, or (null) it goes on by itself.
  typed(text: string | null): void {
    if (!this.used) return;
    const free = !this.inTurn;
    if (!free && text === null) return;
    if (!this.session) this.open();
    this.emit({ type: 'typed', text });
    if (text !== null) this.life.world.promises.taken(this.name);
    if (free) {
      this.life.world.promises.turn(this.name, null);
      this.begin();
    }
  }

  private open(): void {
    const { resumeSessionId, forkSession, account, cwd } = this.options;
    this.session = forkSession || !resumeSessionId ? `s-${this.name}-${this.life.world.sessions++}` : resumeSessionId;
    this.emit({ type: 'session', sessionId: this.session });
    if (account.provider === 'claude') this.life.world.writeSession(account, cwd, this.session);
  }

  private begin(): void {
    const { life } = this;
    const { world } = life;
    const account = this.options.account.name;
    const luck = luckOf(world.seed, 'turn', this.name, life.count(this.name));
    const no = ++this.turnNo;
    this.inTurn = true;
    this.sent = [];
    const live = () => this.inTurn && no === this.turnNo && !this.ended && !life.over;
    const limit = () => (world.lies && !life.signedOut.has(account) ? world.lie() : world.fullness(account, life.engine.snapshot().chats.find((c) => c.name === this.name)?.model));
    if (!this.session) this.open();
    this.emit({ type: 'state', state: 'working' });
    const atOnce = !!limit() && luck.chance(0.4); // refused before a look for an account can end
    void (async () => {
      await sleep(luck.ms(atOnce ? 100 : 1_500));
      if (!live()) return;
      if (!limit() || luck.chance(0.4)) this.emit({ type: 'works' });
      if (luck.chance(0.2)) this.emit({ type: 'limits', fiveHour: { usedPct: luck.ms(99), resetsAt: iso(Date.now() + DAY) }, weekly: null });
      for (let calls = world.lies ? 0 : limit() ? Number(luck.chance(0.2)) : luck.ms(3); calls > 0; calls--) {
        const others = NAMES.filter((n) => n !== this.name);
        await this.call(luck, luck.pick(others), luck.pick(others));
        if (!live()) return;
      }
      if (!world.lies && luck.chance(0.06)) {
        const question = luck.chance(0.5);
        const requestId = `${this.name}-${world.sessions++}`;
        life.asks.push({ chat: this.name, requestId, question });
        const answered = new Promise<void>((r) => (this.answer = r));
        this.emit({ type: 'item', item: question ? { type: 'question', requestId, questions: [{ question: 'Which?', header: 'Q', multiSelect: false, options: [] }] as never } : { type: 'permission_request', requestId, tool: 'Bash', input: {} } });
        await answered;
        if (!live()) return;
      }
      await sleep(luck.ms(atOnce ? 100 : 4_000));
      if (!live()) return;
      const full = limit();
      if (full) {
        const event: ChatProcessEvent = { type: 'account_limit', resetsAt: full.says === 'when' ? iso(full.until) : full.says === 'past' ? iso(Date.now() - 60_000) : null, ...(full.model ? { model: full.model } : {}) };
        this.emit(event);
        world.spring('limit', this.name);
        if (!world.lies) {
          if (luck.chance(0.1)) return this.emit({ type: 'exit', code: 1, error: 'gone' });
          if (luck.chance(0.04)) return; // its turn never ends
          if (luck.chance(0.08)) this.emit(event);
          if (luck.chance(0.3)) await sleep(luck.ms(2_000));
        }
        return live() ? this.end('', undefined, true) : undefined;
      }
      if (luck.chance(0.04)) return this.emit({ type: 'exit', code: 1, error: 'boom' });
      if (luck.chance(0.05)) this.end('', 'API Error');
      else this.end(luck.chance(0.1) ? '' : `answer ${world.sessions++} of ${this.name}`);
    })();
  }

  private async call(luck: Luck, to: string, other: string): Promise<void> {
    const { engine, world } = this.life;
    const me = engine.snapshot().chats.find((c) => c.name === this.name);
    if (!me) return;
    this.emit({ type: 'works' });
    if (luck.chance(0.08)) this.life.say(`${this.name} starts an agent: ${this.options.nudge?.('Look into it', 'the job and the note about it') ?? 'yes'}`);
    if (luck.chance(0.04)) {
      try {
        this.life.say(`${this.name} opens a chat: ${engine.toolOpenChat(me.id, { name: `N${world.sessions++}`, purpose: 'helps', reason: 'r' }).text}`);
      } catch (err) {
        this.life.say(`${this.name} opens no chat: ${(err as Error).message}`);
      }
    }
    const what = luck.pick(['toolAsk', 'toolTell', 'toolAskMany'] as const);
    const ask = (chat: string) => ({ chat, message: `m${world.sessions++} from ${this.name}`, reason: 'r' });
    const one = ask(to);
    const said = what === 'toolAskMany' ? engine.toolAskMany(me.id, { asks: [one, ...(other === to ? [] : [ask(other)])] }) : engine[what](me.id, one);
    await said.then((r) => (this.life.say(`${what} of ${this.name} returns: ${r.text}`), world.told(to, one.message, r.text)), (e: Error) => this.life.say(`${what} of ${this.name} fails: ${e.message}`));
  }

  private end(resultText: string, error?: string, limited = false): void {
    if (!limited) this.life.world.promises.worked(this.name);
    this.emit({
      type: 'turn_end',
      resultText,
      ...(error ? { error } : {}),
      usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, costUsd: 0, contextTokens: 10, contextWindow: 1000 },
    });
    this.inTurn = false;
  }

  sendNow(text: string): void {
    this.sent.push(text);
    this.life.say(`sendNow ${this.name}: ${text}`);
    this.life.world.promises.taken(this.name);
  }

  answerPermission(): void {
    this.answer?.();
  }

  answerQuestion(): void {
    this.answer?.();
  }

  async setModel(): Promise<void | 'restart'> {
    return this.provider === 'claude' ? undefined : 'restart';
  }

  async setEffort(): Promise<void> {}
  async setPermissionMode(): Promise<void> {}

  async interrupt(): Promise<string[]> {
    const luck = luckOf(this.life.world.seed, 'interrupt', this.name, this.turnNo);
    if (luck.chance(0.25)) return new Promise(() => {});
    await sleep(luck.ms(300));
    if (this.inTurn && !this.ended) {
      this.turnNo++;
      this.end('');
    }
    return luck.chance(0.5) ? this.sent : [];
  }

  async stop(): Promise<void> {
    if (this.ended) return;
    const luck = luckOf(this.life.world.seed, 'stop', this.name, this.turnNo);
    this.turnNo++;
    this.life.world.spring('end', this.name);
    if (luck.chance(0.05)) return new Promise(() => {});
    await sleep(luck.ms(1_200));
    this.emit({ type: 'exit', code: 0, error: null });
  }

  async kill(): Promise<void> {
    this.ended = true;
  }
}

class World {
  readonly seen: string[] = [];
  readonly log: string[] = [];
  readonly starts = new Map<string, number[]>();
  readonly full = new Map<string, Full>();
  readonly dirs: string[] = [];
  readonly traps: { at: 'limit' | 'end'; run: (name: string) => void }[] = [];
  lies = false; // every account refuses each turn, and its readings say it has room
  private quits = false;
  apart: number | null = null;
  sessions = 0;
  life!: Life;
  store!: Store;
  readonly promises = new Promises(() => ({
    chat: (name) => chatNamed(this, name),
    message: (id) => this.store.getMessage(id),
    inApp: (id) => this.life.engine.snapshot().chats.some((c) => c.id === id),
    queued: (id) => this.store.queuedTo(id),
    given: (id) => atLimit(this.life.engine, id).r?.given ?? [],
    looks: (id) => atLimit(this.life.engine, id).look || !!atLimit(this.life.engine, id).cut,
    holdsCut: (id) => {
      const { r, cut, cutWaits } = atLimit(this.life.engine, id);
      return !!cut || cutWaits || !!r?.queue.some((d) => GO_ON.test(d.text));
    },
    heard: (id) => {
      const m = this.store.getMessage(id)!;
      return (['queued', 'delivered'] as const).some((status) => this.store.messagesTo(m.from, 'note', status).some((n) => n.replyTo === id));
    },
  }));
  private readonly ids = new Map<string, string>();
  private readonly began = Date.now();

  constructor(
    readonly code: Code,
    readonly seed: number,
    readonly retryMs: number,
  ) {}

  // Ids are random in each run: they are named in the order they come. So are folders.
  plain(text: string): string {
    for (const d of this.dirs) text = text.replaceAll(d, '<dir>').replaceAll(d.replace(/[^a-zA-Z0-9]/g, '-'), '<dir>');
    return text
      .replace(/(ends at the line with|End of output) [0-9a-f]{6}/g, '$1 <mark>')
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (id) => {
        const known = this.ids.get(id) ?? `#${this.ids.size}`;
        this.ids.set(id, known);
        this.ids.set(id.slice(0, 8), known);
        return known;
      })
      .replace(/\b[0-9a-f]{8}\b/g, (id) => this.ids.get(id) ?? id);
  }

  say(line: string): void {
    this.seen.push(`${((Date.now() - this.began) / 1000).toFixed(3)} ${this.plain(line)}`);
  }

  // What a tell of this text to this chat returned.
  told(name: string, text: string, said: string): void {
    const id = said.includes('Your message waits there') && this.store.queuedTo(chatNamed(this, name)?.id ?? 'gone').find((m) => m.text === text)?.id;
    if (id) this.promises.waits(name, id);
  }

  // In the last part: no reset time, or, in every other run, one that has soon passed.
  lie(): Full {
    return this.seed % 2 ? { until: Date.now() + DAY, says: 'nothing', model: null } : { until: Date.now() + 2_000, says: 'when', model: null };
  }

  // What a step left for the next time a turn hits a limit, or a CLI is told to end (as at each move). Not at a quit: all
  // CLIs end side by side then, and which one is told first counts for nobody.
  spring(at: 'limit' | 'end', name: string): void {
    const i = this.traps.findIndex((t) => t.at === at);
    if (i >= 0 && !this.lies && !this.quits) this.traps.splice(i, 1)[0]!.run(name);
  }

  // Older checkouts went wrong here: the user moved a chat (or gave it a new session) while the app looked for an account for
  // it; a turn began during a look (the user typed, say) and was cut; a turn was interrupted around its limit; what was stopped or
  // interrupted was in a chat when it hit a limit; a cut turn that the user had go on with another model was refused; or the
  // reset time that a limit named had passed already.
  differs(line = this.seen.length): void {
    this.apart = Math.min(this.apart ?? line, line);
  }

  prompted(name: string): void {
    this.starts.set(name, [...(this.starts.get(name) ?? []), Date.now()]);
  }

  fullness(account: string, model?: string): Full | null {
    const f = this.full.get(account);
    if (!f || f.until <= Date.now()) return null;
    return f.model && model && f.model !== model ? null : f;
  }

  writeSession(account: Pick<Account, 'configDir'>, cwd: string, session: string): void {
    const root = account.configDir ? account.configDir.replace(/^~/, this.dirs.at(-1)!) : path.join(this.dirs.at(-1)!, '.claude');
    const dir = path.join(root, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, `${session}.jsonl`), '{"type":"user","message":{"role":"user","content":"hi"}}\n');
  }

  async boot(dir: string): Promise<void> {
    const life = new Life(this);
    this.life = life;
    if (!this.dirs.includes(dir)) this.dirs.push(dir);
    this.store = new this.code.Store(dir);
    if (!this.store.listProjects().length) this.found(dir);
    const engine = new this.code.Engine({
      store: this.store,
      adapters: { claude: life.adapter('claude'), gemini: life.adapter('gemini'), local: life.adapter('local') },
      accounts: ACCOUNTS.map((a) => ({ ...a })),
      home: dir,
      worktreesDir: path.join(dir, 'worktrees'),
      now: () => Date.now(),
      limitRetryMs: this.retryMs,
      limitsPoll: { intervalMs: 2 * 60_000, afterTurnMs: 5_000, timeoutMs: 6_000 },
      stopTimeoutMs: 2_000,
      interruptMs: 1_000,
      askWaitMs: 20_000,
      geminiAskWaitMs: 10_000,
      quietMs: 90_000,
      quietCheckMs: 30_000,
      openElsewhereCheckMs: 20 * DAY,
      followPollMs: 20 * DAY,
      mergeLook: { firstMs: 20 * DAY, waitingMs: 20 * DAY, usualMs: 20 * DAY },
      processes: async () => [],
      log: (line) => void (life.over || this.log.push(this.plain(line))),
    });
    life.engine = engine;
    // Git runs outside the made-up clock.
    Object.assign(engine, { checkCode: async () => {}, lookAtMerge: async () => null });
    engine.setMcpBase('http://x');
    engine.onEvent((e: EngineEvent) => {
      if (e.type === 'chat' && e.chat.state === 'account_limit' && !life.over && this.promises.holdsEnded(e.chat.name)) this.differs();
      life.say(e.type === 'pair' ? 'a round trip' : JSON.stringify(e)); // the pair is sorted by its random ids
      if (!life.over) this.promises.event(e);
    });
    // Who hears first that a chat gives no sign goes by the order in which the engine came to its chats at the start: here by name.
    const { runtimes } = engine as unknown as Inside;
    for (const c of engine.snapshot().chats.toSorted((x, y) => (x.name < y.name ? -1 : 1))) {
      const r = runtimes.get(c.id);
      if (r && runtimes.delete(c.id)) runtimes.set(c.id, r);
    }
    this.promises.starts();
    await outcome(engine.probeAccounts());
  }

  private found(dir: string): void {
    const repo = path.join(dir, 'repo');
    const wt = path.join(dir, 'wt');
    for (const d of [repo, wt]) mkdirSync(d, { recursive: true });
    this.store.putProject({ id: 'project', name: 'Demo', repoPath: repo, baseBranch: 'main', setupCommand: null, copyFiles: [], removedAt: null } as Project);
    this.store.putTask({ id: 'task', projectId: 'project', name: 'fix', status: 'open', baseBranch: 'main', worktreePath: wt, branch: 'task/fix', codeBranch: 'task/fix', codeWorktreePath: wt, coderChatId: null, suggestedBy: null, reason: null, log: [], createdAt: iso(Date.now()) } as Task);
  }

  // The app ends, by a quit or because it dies, and starts again.
  async again(dies: boolean): Promise<void> {
    this.promises.quits();
    if (dies) {
      const copy = mkdtempSync(path.join(os.tmpdir(), 'orchestrator-test-'));
      cpSync(this.dirs.at(-1)!, copy, { recursive: true });
      this.life.over = true;
      const now = Date.now();
      vi.clearAllTimers(); // sets the clock back too
      vi.setSystemTime(now);
      this.store.close();
      return this.boot(copy);
    }
    this.quits = true;
    await outcome(this.life.engine.shutdown());
    this.quits = false;
    this.life.over = true;
    this.store.close();
    return this.boot(this.dirs.at(-1)!);
  }

  // A command of the window: what comes back is part of the record.
  cmd(body: WindowCommandBody): Promise<void> {
    const [line, at] = [this.seen.length, Date.now()];
    this.say(`> ${JSON.stringify(body)}`);
    const { life } = this;
    const name = 'chatId' in body ? life.engine.snapshot().chats.find((c) => c.id === body.chatId)?.name : undefined;
    if (name && body.type === 'restart_chat') this.promises.startedAgain(name);
    const { cut, look } = atLimit(life.engine, 'chatId' in body ? body.chatId : null);
    const takes = !cut && name && (['move_chat_account', 'start_fresh_chat'].includes(body.type) || (body.type === 'set_model' && !body.resume));
    const moves = (cut || look) && (body.type === 'move_chat_account' || body.type === 'start_fresh_chat');
    return life.engine.handleCommand({ id: 'x', ...body } as never).then(
      () => {
        if (moves) this.differs(line);
        if (takes) this.promises.taken(name);
        life.say(`< ${body.type}`);
      },
      (e: Error) => {
        if (moves && Date.now() > at) this.differs(line); // else it was refused, and moved nothing
        life.say(`< ${body.type} fails: ${e.message}`);
      },
    );
  }
}

const accountId = (w: World, name: string): Id => w.life.engine.snapshot().accounts.find((a) => a.name === name)?.id ?? 'gone';
const chatNamed = (w: World, name: string): Chat | undefined => w.life.engine.snapshot().chats.find((c) => c.name === name);

// What the engine holds of a chat at a limit: a cut turn, a look for an account, and the limit that its running turn hit.
interface Inside {
  runtimes: Map<Id, Runtime & { heldHandover?: HeldTurn | null; lazyMove?: unknown; hitLimit?: unknown }>;
  atLimit?: { all: Map<Id, { state: LimitState; hit: unknown; cutWaits: boolean }> }; // older checkouts have it in the runtime
}
function atLimit(engine: Engine, chatId: Id | null): { r: Runtime | undefined; cut: HeldTurn | null; look: boolean; hit: boolean; cutWaits: boolean } {
  const { runtimes, atLimit: now } = engine as unknown as Inside;
  const r = runtimes.get(chatId!);
  const c = now?.all.get(chatId!);
  const errand = c && 'errand' in c.state ? c.state.errand : null;
  return { r, cut: errand?.cut ?? r?.heldHandover ?? null, look: !!(errand?.look ?? r?.lazyMove), hit: !!(c?.hit ?? r?.hitLimit), cutWaits: !!c?.cutWaits };
}

function forgotten({ life: { engine } }: World): string[] {
  const { runtimes } = engine as unknown as Inside;
  const { messages } = engine.snapshot();
  return [...runtimes.values()].flatMap((asker) => asker.outgoing).filter((rec) => {
    const { r, cut } = atLimit(engine, rec.to);
    const jobs = [...(r?.jobs ?? []), ...(cut?.activeJobs ?? [])];
    const has = [r, cut].flatMap((x) => (x ? [...x.turnWaiters, ...x.questions, ...x.during.map((d) => d.rec)] : []));
    const waits = messages.find((m) => m.id === rec.messageId)?.status === 'queued';
    return !rec.done && !waits && ![...has, ...jobs.flatMap((j) => j.askers), ...(r?.queue ?? []).map((d) => d.waiter)].includes(rec);
  }).map((rec) => `${rec.from} -> ${rec.to}: ${messages.find((m) => m.id === rec.messageId)?.text}`);
}

const theTask = (w: World): Task => (w.life.engine as unknown as { tasks: Map<Id, Task> }).tasks.get('task')!;

// The app asks this account's CLI for its limits, as it does on its timer. (In older checkouts the engine itself did.)
function readNow(w: World, account: Account): void {
  type Readings = { refreshLimits(a: Account): Promise<void> };
  const engine = w.life.engine as unknown as Readings & { readings?: Readings };
  void (engine.readings ?? engine).refreshLimits(account);
}

const rules = (scope: RuleSet['scope'], handover: LimitHandoverRule | null, allowedAccounts: Id[] | null = null): RuleSet => ({
  scope,
  allowedAccounts,
  allowedProviders: null,
  defaults: { accountId: null, model: null, effort: null },
  mayPublish: null,
  localFirst: null,
  maxChatAgeMinutes: null,
  handover,
  text: '',
});

function someRule(w: World, luck: Luck): RuleSet {
  const accounts = ACCOUNTS.filter((a) => luck.chance(a.provider === 'local' ? 0.15 : 0.65)).map((a) => accountId(w, a.name)).filter((id) => id !== 'gone');
  const mode = luck.pick(['order', 'order', 'most_weekly', 'most_weekly', 'off'] as const);
  const scope: RuleSet['scope'] = luck.chance(0.85) ? { level: 'app' } : { level: 'project', projectId: 'project' };
  const allowed = luck.chance(0.12) ? ACCOUNTS.filter(() => luck.chance(0.7)).map((a) => accountId(w, a.name)) : null;
  return rules(scope, luck.chance(0.05) ? null : { mode, accounts }, allowed);
}

// What can happen, each as often as its number says. Steps that the engine must refuse are part of it.
const STEPS: [number, string, (w: World, luck: Luck, name: string, n: number) => Promise<unknown> | void][] = [
  [20, 'send', (w, luck, name, n) => void w.cmd({ type: 'send', chatId: chatNamed(w, name)?.id ?? 'gone', text: `${luck.chance(0.05) ? '/compact ' : ''}job ${n}` })],
  [6, 'typed', (w, luck, name, n) => w.life.clis.findLast((c) => c.name === name)?.typed(luck.chance(0.8) ? `typed ${n}` : null)],
  [10, 'by a chat', (w, luck, name, n) => {
    const from = chatNamed(w, luck.pick(NAMES.filter((x) => x !== name)));
    const tool = luck.pick(['toolAsk', 'toolTell'] as const);
    if (!from) return;
    const { life } = w;
    void life.engine[tool](from.id, { chat: name, message: `note ${n}`, reason: 'r' }).then((r) => (life.say(`${tool} ${n} returns: ${r.text}`), life.over || w.told(name, `note ${n}`, r.text)), (e: Error) => life.say(`${tool} ${n} fails: ${e.message}`));
  }],
  [18, 'fill', (w, luck) => {
    const account = luck.pick(['Work', 'Work', 'Personal', 'Spare', 'Gem']);
    const model = account !== 'Gem' && luck.chance(0.5) ? luck.pick(['sonnet', 'haiku']) : null;
    w.full.set(account, { until: Date.now() + luck.pick([5_000, 30_000, 120_000, 600_000, DAY]), says: luck.pick(['when', 'when', 'nothing', 'past'] as const), model });
  }],
  [6, 'free', (w, luck) => void w.full.delete(luck.pick(ACCOUNTS).name)],
  [5, 'stop', (w, _l, name) => void w.cmd({ type: 'stop_chat', chatId: chatNamed(w, name)?.id ?? 'gone' })],
  [4, 'restart', (w, _l, name) => void w.cmd({ type: 'restart_chat', chatId: chatNamed(w, name)?.id ?? 'gone' })],
  [6, 'move', (w, luck, name) => void w.cmd({ type: 'move_chat_account', chatId: chatNamed(w, name)?.id ?? 'gone', accountId: accountId(w, luck.pick(ACCOUNTS).name) })],
  [2, 'fresh', (w, _l, name) => void w.cmd({ type: 'start_fresh_chat', chatId: chatNamed(w, name)?.id ?? 'gone' })],
  [6, 'model', (w, luck, name) => {
    const full = w.life.engine.snapshot().chats.find((c) => c.limitModel); // as its card offers
    void w.cmd({ type: 'set_model', chatId: (full ?? chatNamed(w, name))?.id ?? 'gone', model: full ? 'haiku' : luck.pick(['haiku', 'sonnet', 'sonnet']), resume: luck.chance(0.6) });
  }],
  [9, 'rules', (w, luck) => void w.cmd({ type: 'set_rules', rules: someRule(w, luck) })],
  [5, 'read', (w, luck) => {
    const account = w.life.engine.snapshot().accounts.find((a) => a.name === luck.pick(ACCOUNTS).name);
    if (account) readNow(w, account);
  }],
  [3, 'interrupt', (w, _l, name) => {
    const [from, target] = [chatNamed(w, name === 'A' ? 'B' : 'A'), chatNamed(w, name)];
    if (!from || !target) return;
    const { life } = w;
    (life.engine as unknown as { chats: Map<Id, Chat> }).chats.get(target.id)!.parentId = from.id;
    const line = w.seen.length;
    const { r, hit } = atLimit(life.engine, target.id);
    const was = r?.interrupting;
    const at = hit || target.state === 'account_limit';
    queueMicrotask(() => at && !was && r?.interrupting && w.differs(line));
    const interrupts = life.engine.toolInterrupt(from.id, { chat: name, reason: 'enough' });
    if (!was && r?.interrupting) w.promises.interrupted(name);
    void interrupts.then((r) => life.say(`interrupt returns: ${r.text}`), (e: Error) => life.say(`interrupt fails: ${e.message}`));
  }],
  [4, 'merge', (w, luck) => {
    // As a merge or push of the task does, with git left out.
    const engine = w.life.engine as unknown as { land(task: Task, what: 'merge', run: () => Promise<string | null>): Promise<unknown> };
    const ms = luck.pick([500, 5_000, 60_000, 200_000]);
    const { life } = w;
    void engine.land(theTask(w), 'merge', async () => (await sleep(ms), null)).then(() => life.say('merge over'), (e: Error) => life.say(`merge fails: ${e.message}`));
  }],
  [3, 'wall', (w, luck) => void w.cmd({ type: 'apply_sharing', plans: [], chatsCrossAccount: luck.chance(0.6) })],
  [9, 'separate', (w, luck) => {
    // As "Keep separate" in Setup does, with the account's files left out.
    type Consent = { separate: boolean; group: string };
    const engine = w.life.engine as unknown as { home: string; accounts: Map<Id, Account>; sharingConsent: { accounts: Record<string, Consent> }; closeWalledAsks(why: string): void };
    const name = luck.pick(ACCOUNTS).name;
    const account = [...engine.accounts.values()].find((a) => a.name === name);
    if (!account) return;
    const { accounts } = engine.sharingConsent;
    const key = normalizedAccountKey(account, engine.home);
    const separate = !accounts[key]?.separate;
    accounts[key] = { ...(accounts[key] ?? { accountId: account.id, choices: {} }), separate, group: separate ? `separate:${account.id}` : 'default' };
    w.say(`${name} is ${separate ? 'kept separate' : 'separate no more'}`);
    if (separate) engine.closeWalledAsks('One of the accounts is now kept separate.');
  }],
  [5, 'task rules', (w, luck) => void w.cmd({ type: 'set_rules', rules: { ...someRule(w, luck), scope: { level: 'task', taskId: 'task' } } })],
  [5, 'night', (w) => {
    // Night mode goes on or off, as in the window: older checkouts have no such thing, or start nothing for it.
    const { engine } = w.life;
    const on = !engine.snapshot().night?.since;
    w.differs();
    w.say(`Night mode goes ${on ? 'on' : 'off'}`);
    void engine.handleCommand({ id: 'x', type: 'set_night_mode', on }, {} as never).catch((e: Error) => w.say(`Night mode fails: ${e.message}`));
  }],
  [2, 'finish', (w) => {
    // As the end of a task does, with git left out.
    const task = theTask(w);
    if (task.status === 'done') return;
    task.status = 'done';
    void w.cmd({ type: 'stop_task', taskId: 'task' });
  }],
  [4, 'reopen', (w) => {
    if (theTask(w).status === 'done') theTask(w).status = 'open';
  }],
  [3, 'team', (w, luck, name) => {
    const [boss, kid] = [chatNamed(w, luck.pick(NAMES)), chatNamed(w, name)];
    if (boss && kid && boss.id !== kid.id && !boss.parentId) (w.life.engine as unknown as { chats: Map<Id, Chat> }).chats.get(kid.id)!.parentId = boss.id;
  }],
  [3, 'hand over', (w, luck, name) => void w.cmd({ type: 'hand_over_master', fromChatId: chatNamed(w, name)?.id ?? 'gone', toChatId: chatNamed(w, luck.pick(NAMES))?.id ?? 'gone' })],
  [6, 'answer', (w, luck) => {
    const open = w.life.asks.shift();
    const chatId = open && chatNamed(w, open.chat)?.id;
    if (!open || !chatId) return;
    if (open.question) void w.cmd({ type: 'answer_question', chatId, requestId: open.requestId, answers: luck.chance(0.7) ? { 'Which?': 'this' } : null });
    else void w.cmd({ type: 'answer_permission', chatId, requestId: open.requestId, allow: luck.chance(0.7) });
  }],
  [3, 'sign out', (w, luck) => void w.cmd({ type: 'sign_out_account', accountId: accountId(w, luck.pick(ACCOUNTS.slice(1)).name), stopRunning: luck.chance(0.7) })],
  [5, 'sign in', (w) => {
    w.life.signedOut.clear();
    void w.life.engine.probeAccounts();
  }],
  [2, 'remove account', (w, luck) => void w.cmd({ type: 'remove_account', accountId: accountId(w, luck.pick(['Spare', 'Gem', 'Mac'])) })],
  [2, 'restore account', (w) => {
    const gone = w.life.engine.snapshot().removedAccounts?.[0];
    if (gone) void w.cmd({ type: 'restore_account', accountId: gone.id });
  }],
  [3, 'terminal', (w, _l, name) => {
    // Its session is open in a terminal, or closed there again.
    const session = chatNamed(w, name)?.sessionId;
    if (!session) return;
    if (!w.life.outside.delete(session)) w.life.outside.add(session);
    void (w.life.engine.outside as unknown as { look(): Promise<void> }).look();
  }],
  [1, 'remove', (w, _l, name) => void w.cmd({ type: 'remove_chat', chatId: chatNamed(w, name)?.id ?? 'gone' })],
  [3, 'quit', (w) => w.again(false)],
  [2, 'die', (w) => w.again(true)],
  [5, 'quit at a limit', async (w, luck, name, n) => {
    // The app ends soon after chats hit a limit that does not say its end.
    for (const { name: account } of ACCOUNTS) w.full.set(account, { until: Date.now() + luck.pick([20_000, 600_000]), says: 'nothing', model: null });
    for (const x of new Set([name, luck.pick(NAMES), luck.pick(NAMES)])) void w.cmd({ type: 'send', chatId: chatNamed(w, x)?.id ?? 'gone', text: `job ${n}` });
    await pass(luck.ms(9_000) + 1);
    await w.again(luck.chance(0.3));
  }],
  [26, 'soon', (w, luck, _name, n) => {
    // Another step, just when a chat hits a limit or its CLI is told to end: while the app looks for an account, or moves it.
    const [, what, run] = luck.pick(STEPS.filter(([, x]) => ['send', 'typed', 'by a chat', 'stop', 'restart', 'move', 'fresh', 'model', 'rules', 'merge', 'wall', 'sign out', 'remove', 'interrupt', 'fill', 'terminal', 'separate', 'task rules', 'night', 'finish', 'team', 'hand over', 'remove account', 'read'].includes(x)));
    const ms = luck.pick([0, 1, 200, 1_200]);
    w.traps.push({
      at: luck.pick(['limit', 'limit', 'end'] as const),
      run: (name) => void setTimeout(() => {
        w.say(`--- ${what} ${name}`);
        void run(w, luckOf(w.seed, 'soon', n), luck.chance(0.85) ? name : 'A', n);
      }, luck.ms(ms)),
    });
  }],
  [14, 'by hand', (w, luck, _name, n) => {
    // The user or its master acts on a chat that has just hit a limit.
    const [, what, run] = luck.pick(STEPS.filter(([, x]) => ['typed', 'move', 'interrupt', 'sign out'].includes(x)));
    const ms = luck.pick([0, 100, 1_000]);
    w.traps.push({
      at: 'limit',
      run: (name) => void setTimeout(() => {
        w.say(`--- ${what} ${name}`);
        void run(w, luckOf(w.seed, 'by hand', n), name, n);
      }, luck.ms(ms)),
    });
  }],
];
const ALL = STEPS.reduce((n, [often]) => n + often, 0);

export async function play(code: Code, seed: number, steps = 30): Promise<Played> {
  vi.useFakeTimers({ now: START, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'setImmediate', 'clearImmediate', 'Date'] });
  const luck = luckOf(seed, 'steps');
  const w = new World(code, seed, luck.pick([20_000, 60_000, 300_000]));
  try {
    await w.boot(mkdtempSync(path.join(os.tmpdir(), 'orchestrator-test-')));
    if (luck.chance(0.8)) await w.cmd({ type: 'set_rules', rules: rules({ level: 'app' }, { mode: luck.pick(['order', 'most_weekly'] as const), accounts: ACCOUNTS.filter((a) => a.provider !== 'local' && luck.chance(0.8)).map((a) => accountId(w, a.name)) }) });
    for (const [name, account] of Object.entries(CHATS)) {
      await w.cmd({
        type: 'open_chat',
        projectId: 'project',
        taskId: name === 'K' ? 'task' : null,
        parentId: null,
        name,
        accountId: accountId(w, account),
        model: luck.pick(['sonnet', 'sonnet', 'haiku']),
        effort: null,
        permissionMode: 'auto',
        firstMessage: null,
        ...(name === 'K' ? { coder: true } : {}),
      });
    }
    await pass(luck.ms(2_000));
    for (let n = 1; n <= steps; n++) {
      let at = luck() * ALL;
      const [, what, run] = STEPS.find(([often]) => (at -= often) < 0)!;
      const name = luck.chance(0.45) ? 'A' : luck.pick(NAMES);
      w.say(`--- ${n}: ${what} ${name}`);
      await run(w, luck, name, n);
      await settle();
      const wait = luck.pick([0, 0, 10, 300, 1_500, 4_000, 4_000, 15_000, 65_000, 310_000]);
      if (wait) await pass(luck.ms(wait) + 1);
    }

    // Nobody writes any more, every turn is refused after some work, and the accounts say they have room.
    w.say('--- alone');
    w.lies = true;
    for (const { chat, requestId, question } of w.life.asks.splice(0)) {
      const chatId = chatNamed(w, chat)?.id;
      if (chatId) await w.cmd(question ? { type: 'answer_question', chatId, requestId, answers: null } : { type: 'answer_permission', chatId, requestId, allow: false });
    }
    await pass(3 * w.retryMs); // what is on its way comes to its end
    w.starts.clear();
    for (let i = 0; i < 30; i++) {
      for (const a of w.life.engine.snapshot().accounts) readNow(w, a);
      await pass(w.retryMs / 5);
    }
    const { chats, messages, limits } = w.life.engine.snapshot();
    w.say(JSON.stringify({ chats, messages: messages.map((m) => [m.id, m.status, m.statusReason]), limits }));
    const { apart } = w;
    w.promises.end();
    const lost = forgotten(w).map((x) => w.plain(x));
    const alone = [...w.starts].map(([chat, at]) => ({ chat, names: w.lie().says === 'when', starts: Math.max(...at.map((t) => at.filter((x) => x >= t && x < t + w.retryMs).length)) }));
    await outcome(w.life.engine.shutdown());
    w.life.over = true;
    w.store.close();
    return { seen: w.seen, log: w.log, alone, apart, forgotten: lost, broken: w.promises.broken };
  } finally {
    vi.useRealTimers();
    for (const d of w.dirs) rmSync(d, { recursive: true, force: true });
  }
}
