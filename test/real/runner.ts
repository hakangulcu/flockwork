// Gives the orders, one case after the other or side by side, and does to the chats what the cases ask for. It answers no
// question of a CLI: what waits for the user is named, and the run goes on once the user has answered in the window.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { loadPty } from '../../src/engine/adapters/pty-screen.js';
import type { Account, AppState, Chat, Id, Project, RuleSet, Task, TranscriptEvent } from '../../src/shared/protocol.js';
import type { Seen, TestApp, WindowLink } from './app.js';
import { BrakeHit, type Brake } from './brake.js';
import type { Fault, Sent } from './check.js';
import { claudeRoot } from './files.js';
import { CASES, CHATS, type CaseId, type Order, type RepoKey, type Slot } from './plan.js';
import type { Repo } from './repos.js';

const RESTS: Chat['state'][] = ['idle', 'finished_unread', 'crashed', 'stopped', 'account_limit'];
const ORDER_MS = 10 * 60_000; // an order that takes longer is given up
const STOPPED = 'the run was stopped';
const SHOWS_MS = 45_000; // what the app must have shown by then
// What a terminal drew, without colors and moves.
const plain = (text: string) => text.replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)|\x1b\[[0-9;?<>=]*[a-zA-Z]|\x1b./g, ' ').replace(/\s+/g, ' ').trim();
const nap = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export interface RunnerDeps {
  app: TestApp;
  link: WindowLink;
  seen: Seen;
  brake: Brake;
  orders: Order[];
  accounts: Record<Slot, Account>;
  models: Record<'claude' | 'gemini', { id: string; effort: 'low' | null }>;
  repos: Record<RepoKey, Repo>;
  env: NodeJS.ProcessEnv; // of a terminal of the user's
  home: string;
  say(line: string): void;
}

export class Runner {
  readonly sent: Sent[] = [];
  readonly times = new Map<CaseId, { from: number; to: number }>();
  readonly faults: Fault[] = []; // what the check cannot see afterwards
  readonly failed = new Map<CaseId, string>(); // why a case did not come to its end
  halted: string | null = null; // the brake, or the user
  private readonly ids = new Map<string, Id>(); // of the chats, by name
  private readonly terminals = new Set<{ kill(): void }>();
  private told = new Set<string>(); // what waits for the user, and was said

  constructor(private readonly deps: RunnerDeps) {
    deps.link.on(() => {
      const why = this.halted ? null : deps.brake.over();
      if (why) void this.halt(`The brake: ${why}`);
      this.nameWaiting();
    });
  }

  // Everything, up to the last answer. Nothing of it is done twice.
  async run(): Promise<void> {
    try {
      await this.openChats();
    } catch (err) {
      for (const id of Object.keys(CASES) as CaseId[]) this.failed.set(id, messageOf(err));
      return;
    }
    const start = this.deps.orders.filter((o) => o.by === 'user' && ['start', 'levels', 'limit'].includes(o.case));
    await Promise.all(start.map((o) => this.part(o.case, () => this.give(o.id))));
    await Promise.all([
      this.part('accounts', () => this.give('P1')).then(() => this.part('many', () => this.give('M1'))),
      this.part('circle', () => this.give('C1')).then(() => this.part('gemini', () => this.whileFinding(() => this.give('G1')))),
      this.part('killed', () => this.kill()),
      this.part('terminal', () => this.whileFinding(() => this.terminal())),
    ]);
    await this.part('restart', () => this.restart());
    await this.part('here', () => this.here());
    this.closeTerminals();
  }

  // Ends its chats and terminals, and gives no more orders.
  async halt(why: string): Promise<void> {
    if (this.halted) return;
    this.halted = why;
    this.deps.say(`\n${why}. All chats are being stopped.`);
    await this.stopAll();
  }

  // The engine ended by itself: that is a fault of the app, and the end of the run.
  async lost(log: string): Promise<void> {
    this.faults.push({ kind: 'wrong state', what: 'the engine', chat: 'all', at: new Date().toISOString(), order: null, proof: `it ended, and nobody told it to: ${log}` });
    await this.halt('The engine has ended by itself');
  }

  // The terminals that a case that failed left open are closed too.
  closeTerminals(): void {
    for (const t of this.terminals) t.kill();
  }

  private async stopAll(): Promise<void> {
    this.closeTerminals();
    await Promise.all([...this.deps.seen.chats.values()].filter((c) => !c.found && c.runs).map((c) => this.deps.link.send({ type: 'stop_chat', chatId: c.id }).catch(() => {})));
  }

  /* ---------- the cases ---------- */

  private async part(id: CaseId, work: () => Promise<void>): Promise<void> {
    if (this.failed.has(id)) return;
    const time = this.times.get(id) ?? { from: Date.now(), to: 0 };
    this.times.set(id, time);
    try {
      if (this.halted) throw new BrakeHit(STOPPED);
      await work();
    } catch (err) {
      this.failed.set(id, messageOf(err));
      if (!this.halted) this.deps.say(`  ${CASES[id]}: ${messageOf(err)}`);
      if (err instanceof BrakeHit) await this.halt(`The brake: ${err.message}`);
    }
    time.to = Date.now();
  }

  private async openChats(): Promise<void> {
    const { link, accounts, repos, models, say } = this.deps;
    const projects = {} as Record<RepoKey, Project>;
    for (const key of Object.keys(repos) as RepoKey[]) projects[key] = await link.send<Project>({ type: 'create_project', name: repos[key].name, repoPath: repos[key].path, baseBranch: 'main' });
    // All chats of the library work in one worktree: a folder more for each would be a question more for each.
    const task = await link.send<Task>({ type: 'create_task', projectId: projects.lib.id, name: 'One more function' });
    const rules: RuleSet = {
      scope: { level: 'project', projectId: projects.texts.id },
      allowedAccounts: null,
      allowedProviders: null,
      defaults: { accountId: null, model: null, effort: null },
      mayPublish: null,
      maxChatAgeMinutes: null,
      handover: { mode: 'order', accounts: [accounts.claude1.id] },
      text: '',
    };
    await link.send({ type: 'set_rules', rules });
    const first = CHATS.filter((c, i) => CHATS.findIndex((x) => x.slot === c.slot && x.repo === c.repo) === i);
    for (const [n, group] of [first, CHATS.filter((c) => !first.includes(c))].entries()) {
      await Promise.all(
        group.map(async (c) => {
          const model = models[accounts[c.slot].provider as 'claude' | 'gemini'];
          const chat = await link.send<Chat>({ type: 'open_chat', projectId: projects[c.repo].id, taskId: c.repo === 'lib' ? task.id : null, parentId: null, name: c.name, accountId: accounts[c.slot].id, model: model.id, effort: model.effort, permissionMode: 'auto', firstMessage: null, ...(c.coder ? { coder: true } : {}) });
          this.ids.set(c.name, chat.id);
        }),
      );
      if (!n) say(`${group.length} chats are open. Each CLI may ask whether you trust its folder: answer in the window, at ${this.deps.app.url}`);
      await this.until(
        () => {
          const lost = group.find((c) => this.chat(c.name).state === 'crashed');
          if (lost) throw new Error(`"${lost.name}" could not start: look at it in the window, or in ${this.deps.app.dataDir}/logs`);
          return group.every((c) => this.chat(c.name).state === 'idle' && this.chat(c.name).runs);
        },
        ORDER_MS,
        'the chats to start',
      );
    }
    say('All ten chats are ready.\n');
  }

  private async kill(): Promise<void> {
    await this.send('K1');
    await this.commandRuns('K1');
    const chat = this.chat('Texts lead');
    const pid = this.pidOf(chat);
    if (!pid) throw new Error('no process of its own was found for this chat, so none was ended');
    process.kill(pid, 'SIGKILL');
    await this.expects('killed', chat.name, 'the map says that it crashed', () => this.chat(chat.name).state === 'crashed', () => `its process ${pid} was ended, and its card says "${this.chat(chat.name).state}"`);
    await this.give('K2');
  }

  private async terminal(): Promise<void> {
    const { accounts, models, repos, env, brake, say, link } = this.deps;
    const order = this.order('O1');
    brake.take(order);
    const { configDir } = accounts.claude1;
    const model = models.claude;
    const args = ['--model', model.id, ...(model.effort ? ['--effort', model.effort] : []), '--allowedTools', 'Bash(claude -p:*)', '--', order.text];
    const at = new Date().toISOString();
    const pty = loadPty().spawn('claude', args, { cwd: repos.texts.path, cols: 120, rows: 36, env: { ...env, TERM: 'xterm-256color', ...(configDir ? { CLAUDE_CONFIG_DIR: configDir } : {}) } as Record<string, string> });
    this.terminals.add(pty);
    let drawn = '';
    pty.onData((data) => (drawn = (drawn + data).slice(-4_000)));
    const closed = new Promise<void>((resolve) => pty.onExit(() => (this.terminals.delete(pty), resolve())));
    say('  A chat in a terminal of its own has started.');
    const found = await this.until(() => [...this.deps.seen.chats.values()].find((c) => c.found === 'terminal' && c.cwd === repos.texts.path), SHOWS_MS, 'the app to show the chat in the terminal').catch((err: unknown) => {
      if (err instanceof BrakeHit) throw err;
      throw new Error(`${messageOf(err)}. The terminal shows: ${plain(drawn).slice(-300)}`);
    });
    this.ids.set('O1', found.id);
    this.sent.push({ order, chatId: found.id, at });
    this.deps.seen.has(found.id, await link.send<TranscriptEvent[]>({ type: 'get_transcript', chatId: found.id, afterSeq: 0 })); // what it wrote before the app found it
    await this.ends(order);
    await this.until(() => [...this.deps.seen.chats.values()].some((c) => c.found === 'command' && c.parentId === found.id && c.closedAt), SHOWS_MS, 'the app to show the chat that its command started, and its end');
    const refused = await link.send({ type: 'take_over_chat', chatId: found.id }).then(() => false, () => true);
    if (!refused) this.fault('terminal', 'O1', 'wrong state', '"Continue here" went through while the chat was still open in its terminal');
    pty.write('/exit');
    await nap(500);
    pty.write('\r');
    if (!(await Promise.race([closed.then(() => true), nap(8_000)]))) pty.kill('SIGKILL');
    await closed;
    await this.expects('terminal', 'O1', 'the map says that it is closed', () => !!this.deps.seen.chats.get(found.id)?.closedAt, () => 'its terminal has ended, and its card says that it is open');
  }

  private async restart(): Promise<void> {
    const { app, link, say } = this.deps;
    await this.send('R1');
    await this.commandRuns('R1');
    say('  The engine ends and starts again.');
    link.close();
    await app.stopEngine();
    await app.startEngine();
    const state: AppState = await link.connect();
    const { name, id } = this.chat('Lib tests');
    const after = state.chats.find((c) => c.id === id);
    const rows = await link.send<{ item: { type: string; text?: string } }[]>({ type: 'get_transcript', chatId: id, afterSeq: 0 });
    const last = rows.at(-1)?.item;
    if (after?.state !== 'finished_unread') this.fault('restart', name, 'wrong state', `its turn was cut by the end of the engine, and its card says "${after?.state ?? 'nothing: it is gone'}"`);
    if (last?.type !== 'note') this.fault('restart', name, 'missing', `no note in the chat says that its turn was cut: the last line is ${last?.type}`);
    if (state.chats.some((c) => !c.found && c.runs)) this.fault('restart', name, 'wrong state', 'a chat runs again, and nobody told it to');
    await this.give('R2');
  }

  private async here(): Promise<void> {
    const id = this.ids.get('O1');
    if (!id) throw new Error('there is no outside chat to go on with');
    const before = this.deps.seen.chats.get(id)?.sessionId;
    const { chat } = await this.deps.link.send<{ chat: Chat }>({ type: 'take_over_chat', chatId: id });
    if (chat.id !== id || chat.sessionId !== before || chat.found) this.fault('here', 'O1', 'wrong state', `after "Continue here" it is chat ${chat.id} with session ${chat.sessionId}, found: ${chat.found}; before, it was ${id} with ${before}`);
    await this.give('H1');
  }

  // The chats of this Mac that are open outside the app show only while a case needs it.
  private async whileFinding(work: () => Promise<void>): Promise<void> {
    if (!this.deps.seen.finding) await this.deps.link.send({ type: 'set_show_open_chats', on: true });
    await work();
  }

  /* ---------- orders ---------- */

  private order(id: string): Order {
    return this.deps.orders.find((o) => o.id === id)!;
  }

  private chat(name: string): Chat {
    return this.deps.seen.chats.get(this.ids.get(name)!)!;
  }

  private async give(id: string): Promise<void> {
    await this.send(id);
    await this.ends(this.order(id));
  }

  private async send(id: string): Promise<void> {
    const order = this.order(id);
    if (this.halted) throw new BrakeHit(STOPPED);
    this.deps.brake.take(order);
    const chatId = this.ids.get(order.to)!;
    this.sent.push({ order, chatId, at: new Date().toISOString() });
    await this.deps.link.send({ type: 'send', chatId, text: order.text });
  }

  // What its transcript got since this order; null: the order is not in it.
  private rowsAfter(chatId: Id, order: Order) {
    const rows = this.deps.seen.rows.get(chatId) ?? [];
    const at = rows.findIndex(({ item }) => item.type === 'user_text' && item.text.includes(`Order ${order.id}.`));
    return at < 0 ? null : rows.slice(at + 1);
  }

  // The turn of an order is over, and nothing follows it.
  private async ends(order: Order): Promise<void> {
    const over = () => {
      const chat = this.chat(order.to);
      const moves = chat.state === 'account_limit' && order.id === 'L1';
      return RESTS.includes(chat.state) && !moves && this.rowsAfter(chat.id, order)?.some(({ item }) => item.type === 'turn_end' || item.type === 'assistant_text');
    };
    do {
      await this.until(over, ORDER_MS, `the end of order ${order.id} ("${order.to}")`);
      await nap(1_500);
    } while (!over());
    this.deps.say(`  ${order.id} is done by "${order.to}".`);
  }

  private async commandRuns(id: string): Promise<void> {
    const order = this.order(id);
    await this.until(() => this.rowsAfter(this.ids.get(order.to)!, order)?.some(({ item }) => item.type === 'tool_call' && JSON.stringify(item.input).includes('wait.mjs')), ORDER_MS, `"${order.to}" to run its command`);
    await nap(1_500);
    if (this.halted) throw new BrakeHit(STOPPED);
  }

  /* ---------- waiting ---------- */

  private async until<T>(look: () => T | null | undefined | false, ms: number, what: string): Promise<T> {
    let left = ms;
    for (;;) {
      if (this.halted) throw new BrakeHit(STOPPED);
      const got = look();
      if (got) return got;
      if (left <= 0) throw new Error(`waited ${Math.round(ms / 1000)} s for ${what}`);
      await nap(100);
      if (!this.waiting().length) left -= 100; // while the user is asked something, no time runs
    }
  }

  private waiting(): string[] {
    const own = new Set(this.ids.values());
    return [...this.deps.seen.chats.values()].filter((c) => own.has(c.id) && (c.screenWaits || c.state === 'needs_permission' || c.state === 'asked_you')).map((c) => `"${c.name}": ${c.screenWaits ?? 'it asks you something'}`);
  }

  private nameWaiting(): void {
    const now = new Set(this.waiting());
    for (const line of now) if (!this.told.has(line)) this.deps.say(`  Waits for you: ${line}`);
    this.told = now;
  }

  // Something that the app must show soon. If it does not: a fault, and the case goes on.
  private async expects(id: CaseId, chat: string, what: string, look: () => boolean, proof: () => string): Promise<void> {
    await this.until(look, SHOWS_MS, what).catch((err: unknown) => {
      if (err instanceof BrakeHit) throw err;
      this.fault(id, chat, 'wrong state', proof());
    });
  }

  private fault(id: CaseId, chat: string, kind: Fault['kind'], proof: string): void {
    this.faults.push({ kind, what: CASES[id], chat, at: new Date().toISOString(), order: this.deps.orders.find((o) => o.case === id)!.id, proof });
  }

  // The process of a chat, as its CLI says, if this run's engine started it.
  private pidOf(chat: Chat): number | null {
    const account = Object.values(this.deps.accounts).find((a) => a.id === chat.accountId)!;
    const dir = path.join(claudeRoot(account.configDir, this.deps.home), 'sessions');
    const above = new Map(execFileSync('ps', ['-Ao', 'pid=,ppid='], { encoding: 'utf8' }).trim().split('\n').map((l) => l.trim().split(/\s+/).map(Number) as [number, number]));
    for (const f of fs.readdirSync(dir)) {
      const text = fs.readFileSync(path.join(dir, f), 'utf8');
      if (!text.includes(`"${chat.sessionId}"`)) continue;
      const r = JSON.parse(text) as { pid: number };
      for (let p: number | undefined = r.pid; p && p > 1; p = above.get(p)) if (p === this.deps.app.engine?.pid) return r.pid;
    }
    return null;
  }
}

export const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));
