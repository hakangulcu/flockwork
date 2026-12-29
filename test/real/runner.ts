// Gives the orders, one case after the other or side by side, and does to the chats what the cases ask for. It answers no
// question of a CLI: what waits for the user is named, and the run goes on once the user has answered in the window.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { loadPty } from '../../src/engine/adapters/pty-screen.js';
import { describeTool } from '../../src/shared/describe.js';
import type { Account, AppState, Chat, Id, Project, RuleSet, Task, TranscriptEvent } from '../../src/shared/protocol.js';
import { AGAIN, TRUST_MS, trustOf, type Seen, type TestApp, type WindowLink } from './app.js';
import { BrakeHit, type Brake } from './brake.js';
import { interruptsOf, turnEndAfter, type Fault, type Sent } from './check.js';
import { claudeRoot, orderIn } from './files.js';
import { CASES, CHATS, LEAST_AGENTS, providerOf, rootsOf, type CaseId, type Order, type RepoKey, type Slot } from './plan.js';
import type { Processes } from './processes.js';
import type { Repo } from './repos.js';

const SHARED: CaseId[] = ['agents', 'opens']; // many chats have a part in these: one that fails keeps no other from its own
const RESTS: Chat['state'][] = ['idle', 'finished_unread', 'crashed', 'stopped', 'account_limit'];
const ORDER_MS = 10 * 60_000; // an order that takes longer is given up
export const ANSWER_MS = 30 * 60_000; // so long the run waits for the user's answer to any question
const STOPPED = 'the run was stopped';
const STOP_MS = 20_000; // so long the app may take to stop all chats
const SHOWS_MS = 45_000; // what the app must have shown by then
const ENDS_MS = 15_000; // a turn that a master ends is over by then, also if the app has to end its CLI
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
  processes: Processes;
  agentsOf(order: Order): number; // the subagents that its chat started itself for it, as the CLIs' files have them
  orderMs?: number;
  answerMs?: number;
  trustMs?: typeof TRUST_MS;
  stopMs?: number;
  say(line: string): void;
}

// Of chats that did not start in time: what the user was asked.
export const stillWaits = (waiting: string[]): string => (waiting.length ? `, and ${waiting.join(', ')} still waits for you. ${AGAIN}` : '');

// What a chat waits for from the user, a line for each question. None: it does not wait for him.
export function questionsOf(c: Chat, rows: readonly Pick<TranscriptEvent, 'item'>[] = []): string[] {
  if (c.screenWaits) return [`"${c.name}": ${c.screenWaits}`];
  if (c.state !== 'needs_permission' && c.state !== 'asked_you') return [];
  const open = new Map<string, string>();
  for (const { item } of rows) {
    if (item.type === 'permission_request') open.set(item.requestId, `your yes or no to "${describeTool(item.tool, item.input)}"`);
    else if (item.type === 'question') open.set(item.requestId, `your answer to "${item.questions.map((q) => q.question).join(' ')}"`);
    else if (item.type === 'permission_closed' || item.type === 'question_answered') open.delete(item.requestId);
    else if (item.type === 'turn_end') for (const id of open.keys()) if (!item.open?.includes(id)) open.delete(id);
  }
  return (open.size ? [...new Set(open.values())] : ['it asks you something']).map((what) => `"${c.name}": ${what}`);
}

// Ends the wait for a user who is away. The time runs from the first question, and anew each time that one of them is gone.
export class Unanswered {
  private open: string[] = [];
  private since = 0;
  constructor(private readonly ms = ANSWER_MS) {}

  // Why the run ends now; null: it goes on.
  over(waiting: string[]): string | null {
    if (!this.open.length || this.open.some((line) => !waiting.includes(line))) this.since = Date.now();
    this.open = waiting;
    if (!waiting.length || Date.now() - this.since < this.ms) return null;
    return `Nobody answered a question for ${Math.round(this.ms / 60_000)} minutes. ${waiting.map((line) => line.replace('": ', '" still waits for you: ')).join('; ')}`;
  }
}

export class Runner {
  readonly sent: Sent[] = [];
  readonly times = new Map<CaseId, { from: number; to: number }>();
  readonly faults: Fault[] = []; // what the check cannot see afterwards
  readonly failed = new Map<CaseId, string>(); // why a case did not come to its end
  readonly cut = new Set<string>(); // the orders that the script gave up
  readonly notStopped: string[] = []; // chats that still worked after a stop, and what the app said
  halted: string | null = null; // the brake, or the user
  haltedAt: string | null = null;
  private readonly ids = new Map<string, Id>(); // of the chats, by name
  private readonly terminals = new Set<{ pid: number; kill(): void }>();
  private opening = 0; // chats that the app was asked for and has not given yet
  readonly forced: string[] = []; // what only a signal ended
  private told = new Set<string>(); // what waits for the user, and was said
  private readonly unanswered: Unanswered;
  readonly refused = new Map<Id, string>(); // chats that a chat opened and nobody planned so: why each was stopped
  private readonly stops = new Set<Id>(); // of these, on their way
  private ready = false; // the chats that the script opens have started, so the user has trusted all projects
  private readonly asked = new Set<Id>(); // chats that ask for his trust after that

  constructor(private readonly deps: RunnerDeps) {
    this.unanswered = new Unanswered(deps.answerMs);
    deps.link.on(() => {
      this.watch();
      this.meetOpened();
      this.nameWaiting();
    });
  }

  // Also when the app says nothing: that can be what is wrong.
  private watch(): void {
    if (this.halted) return;
    const why = this.deps.brake.over();
    if (why) return void this.halt(`The brake: ${why}`);
    const away = this.unanswered.over(this.waiting());
    if (away) void this.halt(away);
  }

  // Everything, up to the last answer. Nothing of it is done twice.
  async run(): Promise<void> {
    const timer = setInterval(() => (this.deps.processes.look(), this.watch()), 1_000);
    try {
      await this.cases();
      await this.stopping;
    } finally {
      clearInterval(timer);
    }
  }

  private async cases(): Promise<void> {
    try {
      await this.openChats();
    } catch (err) {
      for (const id of Object.keys(CASES) as CaseId[]) this.failed.set(id, STOPPED);
      await this.halt(messageOf(err)); // it gave no order yet
      return;
    }
    const by = (ids: CaseId[]) => this.deps.orders.filter((o) => o.by === 'user' && !o.again && ids.includes(o.case));
    const opens = async (order: Order) => {
      await this.part('opens', () => this.opens(order));
      await this.part('agents', async () => void (await Promise.all(this.givenOn(order).map((o) => this.agents(o)))));
    };
    const first = by(['start', 'levels', 'behind', 'limit']).map((o) => [o, this.part(o.case, () => this.give(o.id)).then(() => this.part('agents', () => this.agents(o)))] as const);
    // Then each project goes on for itself, one case after the other: while one of them has work, none lies still for long.
    const inOrder = async (repo: RepoKey, ...then: (() => Promise<void>)[]) => {
      const here = (o: Order) => CHATS.find((c) => c.name === o.to)!.repo === repo;
      await Promise.all(first.flatMap(([o, done]) => (here(o) ? [done] : [])));
      for (const o of by(['opens']).filter(here)) await opens(o);
      for (const work of then) await work();
    };
    await Promise.all([
      inOrder('lib', () => this.part('accounts', () => this.give('P1')), () => this.part('many', () => this.give('M1')), () => this.part('circle', () => this.give('C1')), () => this.part('stopped', () => this.stopTurn())),
      inOrder('texts', () => this.part('killed', () => this.kill()), () => this.part('terminal', () => this.whileFinding(() => this.terminal()))),
      inOrder('tool', () => this.part('gemini', () => this.whileFinding(() => this.command()))),
    ]);
    // The end of the engine cuts whatever works, so it comes last.
    await this.part('restart', () => this.restart());
    await this.part('here', () => this.here());
    this.closeTerminals();
  }

  // Ends its chats and terminals, and gives no more orders.
  halt(why: string): Promise<void> {
    if (!this.halted) {
      this.halted = why;
      this.haltedAt = new Date().toISOString();
      this.deps.say(`\n${why}. All chats are being stopped.`);
      this.stopping = this.stopAll();
    }
    return this.stopping;
  }
  private stopping: Promise<void> = Promise.resolve();
  private engineGone = false;

  // The engine ended by itself: that is a fault of the app, and the end of the run.
  async lost(log: string): Promise<void> {
    this.faults.push({ kind: 'wrong state', what: 'the engine', chat: 'all', at: new Date().toISOString(), order: null, proof: `it ended, and nobody told it to: ${log}` });
    this.engineGone = true;
    await this.halt('The engine has ended by itself');
  }

  // The terminals that a case that failed left open are closed too. What does not end with its terminal, `processes` ends.
  closeTerminals(): void {
    for (const t of this.terminals) {
      try {
        t.kill();
      } catch (err) {
        this.notStopped.push(`the terminal of process ${t.pid}: ${messageOf(err)}`);
      }
    }
  }
  get terminalPids(): number[] {
    return [...this.terminals].map((t) => t.pid);
  }

  private async stopAll(): Promise<void> {
    this.closeTerminals();
    const { notStopped, forced } = await stopChats(this.deps, () => this.opening, () => this.engineGone);
    this.notStopped.push(...notStopped);
    this.forced.push(...forced);
  }

  /* ---------- the cases ---------- */

  private async part(id: CaseId, work: () => Promise<void>): Promise<void> {
    if (this.failed.has(id) && !SHARED.includes(id)) return;
    const time = this.times.get(id) ?? { from: Date.now(), to: 0 };
    this.times.set(id, time);
    try {
      if (this.halted) throw new BrakeHit(STOPPED);
      await work();
    } catch (err) {
      this.failed.set(id, [...new Set([...(this.failed.get(id)?.split('; ') ?? []), messageOf(err)])].join('; '));
      if (!this.halted) this.deps.say(`  ${CASES[id]}: ${messageOf(err)}`);
      if (err instanceof BrakeHit) await this.halt(`The brake: ${err.message}`);
    }
    time.to = Date.now();
  }

  private async openChats(): Promise<void> {
    const { link, accounts, repos, models, say } = this.deps;
    const projects = {} as Record<RepoKey, Project>;
    for (const key of Object.keys(repos) as RepoKey[]) projects[key] = await link.send<Project>({ type: 'create_project', name: repos[key].name, repoPath: repos[key].path, baseBranch: 'main' });
    await trustOf(link, this.deps.seen, projects.lib, accounts.claude1.id, models.claude, () => this.halted, () => say(`Press Trust for "${projects.lib.name}" in the window at ${this.deps.app.url}: its task needs it.`), this.deps.trustMs);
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
    // The masters first: each asks whether its project is trusted, and that answer is for all that open in it later.
    const own = CHATS.filter((c) => !c.opened);
    for (const [n, group] of [own.filter((c) => !c.master), own.filter((c) => c.master)].entries()) {
      await Promise.all(
        group.map(async (c) => {
          if (this.halted) throw new BrakeHit(STOPPED);
          const model = models[providerOf(c.slot)];
          this.opening++;
          const chat = await link.send<Chat>({ type: 'open_chat', projectId: projects[c.repo].id, taskId: c.repo === 'lib' ? task.id : null, parentId: c.master ? this.ids.get(c.master)! : null, name: c.name, accountId: accounts[c.slot].id, model: model.id, effort: model.effort, permissionMode: 'auto', firstMessage: null, ...(c.coder ? { coder: true } : {}) }).finally(() => this.opening--);
          this.ids.set(c.name, chat.id);
        }),
      );
      if (!n) say(`${group.length} chats are open. Press Trust once for each project, in the window at ${this.deps.app.url}`);
      await this.until(
        () => {
          const lost = group.find((c) => this.chat(c.name).state === 'crashed');
          if (lost) throw new Error(`"${lost.name}" could not start: look at it in the window, or in ${this.deps.app.dataDir}/logs`);
          return group.every((c) => this.chat(c.name).state === 'idle' && this.chat(c.name).runs);
        },
        this.deps.orderMs ?? ORDER_MS,
        'the chats to start',
        true,
      );
    }
    this.ready = true;
    say(`All ${own.length} chats are ready.\n`);
  }

  // Did the chat of this order start subagents? If not, it gets that part of the order once more.
  private async agents(order: Order): Promise<void> {
    if (this.cut.has(order.id) || !this.ids.has(order.to)) return;
    const n = this.deps.agentsOf(order);
    if (n < LEAST_AGENTS) await this.again(order, `started ${n || 'no'} subagent${n === 1 ? '' : 's'}`);
  }

  private async again(order: Order, why: string): Promise<void> {
    this.deps.say(`  "${order.to}" ${why}: it gets its order once more.`);
    await this.give(this.deps.orders.find((o) => o.again === order.id)!.id);
  }

  // A master opens chats, and gives each its first job.
  private async opens(order: Order): Promise<void> {
    await this.give(order.id);
    const id = this.ids.get(order.to)!;
    if (![...this.deps.seen.chats.values()].some((c) => c.openReason && c.parentId === id)) await this.again(order, 'opened no chat');
    await Promise.all(this.givenOn(order).map(async (o) => this.ids.has(o.to) && this.rowsAfter(this.ids.get(o.to)!, o) && (await this.ends(o))));
  }

  private givenOn(order: Order): Order[] {
    const roots = rootsOf(this.deps.orders);
    return this.deps.orders.filter((o) => o.by === 'chat' && roots.get(o.id) === order.id);
  }

  // What the masters opened: a chat of the plan gets its place in it. Any other, and one on another model, is stopped before it
  // spends more, and again until it rests. After that no chat can give it work.
  private meetOpened(): void {
    const { seen, link, models, say } = this.deps;
    for (const c of seen.chats.values()) {
      if (c.found) continue;
      if (this.ready && (c.asksTrust || (c.openReason && c.screenWaits)) && !this.asked.has(c.id)) {
        this.asked.add(c.id);
        this.fault('opens', c.name, 'wrong state', `the user has trusted its project, and it asks him again: ${c.screenWaits ?? 'whether he trusts it'}`);
      }
      if (!c.openReason || this.ids.get(c.name) === c.id) continue;
      const plan = CHATS.find((p) => p.opened && p.name === c.name && this.ids.get(p.master!) === c.parentId);
      const model = plan && models[providerOf(plan.slot)].id;
      if (plan && c.model === model) this.ids.set(c.name, c.id);
      else if (!this.refused.has(c.id)) {
        this.refused.set(c.id, plan ? `it was opened on the model ${c.model}, and ${model} was planned` : 'a chat opened it, and nobody had asked for it');
        say(`  "${c.name}" is stopped: ${this.refused.get(c.id)}.`);
      }
      if (!this.refused.has(c.id) || this.stops.has(c.id) || (!c.runs && ['stopped', 'crashed'].includes(c.state))) continue;
      this.stops.add(c.id);
      void link
        .send({ type: 'stop_chat', chatId: c.id })
        .catch((err: unknown) => {
          const line = `"${c.name}", which should not be there: ${messageOf(err)}`;
          if (!this.notStopped.includes(line)) this.notStopped.push(line);
        })
        .finally(() => setTimeout(() => (this.stops.delete(c.id), this.meetOpened()), 300));
    }
  }

  private async kill(): Promise<void> {
    await this.send('K1');
    await this.commandRuns('K1');
    const chat = this.chat('Texts lead');
    const pid = this.pidOf(chat);
    if (!pid) throw new Error('no process of its own was found for this chat, so none was ended');
    process.kill(pid, 'SIGKILL');
    await this.expects('killed', chat.name, 'the map says that it crashed', () => this.chat(chat.name).state === 'crashed', () => `its process ${pid} was ended, and its card says "${this.chat(chat.name).state}"`);
    // A CLI that is killed cannot end its command, and the app finds one only below a CLI that lives: what the script did, it clears up.
    const command = this.commandOf('K1');
    for (const p of this.deps.processes.look().filter((x) => x.command.includes(command))) {
      try {
        process.kill(p.pid, 'SIGTERM');
      } catch {
        // it ended with its shell
      }
    }
    await this.give('K2');
  }

  // While a command runs in a chat, the user writes to it, and then its master ends the turn: that message is the next one.
  private async stopTurn(): Promise<void> {
    const { seen, processes, say } = this.deps;
    await this.send('X1');
    await this.commandRuns('X1');
    const { id, name } = this.chat(this.order('X1').to);
    await this.send('X2');
    await nap(2_000); // its CLI takes it
    if (RESTS.includes(this.chat(name).state)) throw new Error(`"${name}" did not wait for its command, so there was no turn to stop`);
    await this.send('X3');
    const stop = () => interruptsOf(seen.messages.values(), id)[0];
    await this.inTime(this.order('X1'), () => stop() || this.isOver(this.order('X3')), `"${this.order('X3').to}" to stop "${name}"`).catch((err: unknown) => {
      this.cut.add('X2'); // it waited behind the order that was given up
      throw err;
    });
    const { at } = stop() ?? {};
    if (at) {
      const end = () => turnEndAfter(seen.rows.get(id) ?? [], at);
      await this.expects('stopped', name, 'the end of the turn', () => !!end(), () => `its master ended its turn at ${at}, and ${ENDS_MS / 1000} s later the window shows no end of it: its card says "${this.chat(name).state}"`, ENDS_MS);
      const command = this.commandOf('X1');
      const runs = () => processes.look().find((p) => p.command.includes(command));
      if (end()) await this.expects('stopped', name, 'the end of its command', () => !runs(), () => `the window shows the end of its turn at ${end()!.at}, and process ${runs()?.pid}, the command of that turn, still runs 5 s later`, 5_000);
      say(`  The turn of "${name}" was stopped.`);
    }
    await Promise.all([this.ends(this.order('X2')), this.ends(this.order('X3'))]);
  }

  private async terminal(): Promise<void> {
    const { accounts, models, repos, env, brake, say } = this.deps;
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
    try {
      await this.inTerminal(order, at, () => drawn);
    } catch (err) {
      this.cut.add('O1').add('O2');
      pty.kill();
      throw err;
    }
    pty.write('/exit');
    await nap(500);
    pty.write('\r');
    if (!(await Promise.race([closed.then(() => true), nap(8_000)]))) pty.kill('SIGKILL');
    await closed;
    const id = this.ids.get('O1')!;
    await this.expects('terminal', 'O1', 'the map says that it is closed', () => !!this.deps.seen.chats.get(id)?.closedAt, () => 'its terminal has ended, and its card says that it is open');
  }

  // What the case has to see while the chat is open in its terminal.
  private async inTerminal(order: Order, at: string, drawn: () => string): Promise<void> {
    const { repos, link } = this.deps;
    const found = await this.until(() => [...this.deps.seen.chats.values()].find((c) => c.found === 'terminal' && c.cwd === repos.texts.path), SHOWS_MS, 'the app to show the chat in the terminal').catch((err: unknown) => {
      if (err instanceof BrakeHit) throw err;
      throw new Error(`${messageOf(err)}. The terminal shows: ${plain(drawn()).slice(-300)}`);
    });
    this.ids.set('O1', found.id);
    this.sent.push({ order, chatId: found.id, at });
    this.deps.seen.has(found.id, await link.send<TranscriptEvent[]>({ type: 'get_transcript', chatId: found.id, afterSeq: 0 })); // what it wrote before the app found it
    await this.ends(order);
    await this.until(() => [...this.deps.seen.chats.values()].some((c) => c.found === 'command' && c.parentId === found.id && c.closedAt), SHOWS_MS, 'the app to show the chat that its command started, and its end');
    const refused = await link.send({ type: 'take_over_chat', chatId: found.id }).then(() => false, () => true);
    if (!refused) this.fault('terminal', 'O1', 'wrong state', '"Continue here" went through while the chat was still open in its terminal');
  }

  private async command(): Promise<void> {
    await this.give('G1');
    const by = this.ids.get(this.order('G1').to);
    // The check names it if it never comes.
    await this.until(() => [...this.deps.seen.chats.values()].some((c) => c.found === 'command' && c.parentId === by && c.closedAt), SHOWS_MS, 'the app to show the chat that a command started, and its end');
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
    if (this.halted) throw new BrakeHit(STOPPED);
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
    const { link } = this.deps;
    try {
      // By the count, not by what the window heard: the "off" of the case before can still be on its way.
      if (!this.finding++) await link.send({ type: 'set_show_open_chats', on: true });
      await work();
    } finally {
      if (!--this.finding) await link.send({ type: 'set_show_open_chats', on: false }).catch((err: unknown) => this.deps.say(`  The app still looks for open chats: ${messageOf(err)}`));
    }
  }
  private finding = 0; // the cases that need it now

  /* ---------- orders ---------- */

  private order(id: string): Order {
    return this.deps.orders.find((o) => o.id === id)!;
  }

  private commandOf(id: string): string {
    return this.order(id).does.flatMap((step) => ('run' in step ? [step.run] : []))[0]!;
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

  private isOver(order: Order): boolean {
    const chat = this.chat(order.to);
    if (chat.state === 'crashed') throw new Error(`"${order.to}" ended by itself in order ${order.id}`);
    const moves = chat.state === 'account_limit' && order.id === 'L1';
    return RESTS.includes(chat.state) && !moves && !!this.rowsAfter(chat.id, order)?.some(({ item }) => item.type === 'turn_end' || item.type === 'assistant_text');
  }

  // The turn of an order is over, and nothing follows it.
  private async ends(order: Order): Promise<void> {
    const over = () => this.isOver(order);
    do {
      await this.inTime(order, over, `the end of order ${order.id} ("${order.to}")`);
      await nap(1_500);
    } while (!over());
    this.deps.say(`  ${order.id} is done by "${order.to}".`);
  }

  private async commandRuns(id: string): Promise<void> {
    const order = this.order(id);
    await this.inTime(order, () => this.rowsAfter(this.ids.get(order.to)!, order)?.some(({ item }) => item.type === 'tool_call' && JSON.stringify(item.input).includes('wait.mjs')), `"${order.to}" to run its command`);
    await nap(1_500);
    if (this.halted) throw new BrakeHit(STOPPED);
  }

  // An order that takes too long is given up, and must not go on spending: its chat is stopped, with those that work on what
  // it gave on.
  private async inTime(order: Order, look: () => unknown, what: string): Promise<void> {
    try {
      await this.until(look, this.deps.orderMs ?? ORDER_MS, what);
    } catch (err) {
      if (err instanceof BrakeHit) throw err;
      const own = [order, ...this.givenOn(order.again ? this.order(order.again) : order)];
      for (const o of own) this.cut.add(o.id);
      const latest = (id: Id) => this.deps.seen.rows.get(id)?.findLast(({ item }) => item.type === 'user_text' && orderIn(item.text))?.item;
      const at = own.flatMap((o) => {
        const id = this.ids.get(o.to);
        const last = id && latest(id);
        if (!id || this.chat(o.to).found) return []; // its terminal is closed, or it ends with the chat whose command it is
        return o === order || (last && last.type === 'user_text' && orderIn(last.text) === o.id && !RESTS.includes(this.chat(o.to).state)) ? [o.to] : [];
      });
      this.deps.say(`  ${order.id} is given up: ${messageOf(err)}. Stopped: ${at.map((n) => `"${n}"`).join(', ') || 'its terminal'}.`);
      const results = await Promise.allSettled(at.map((name) => Promise.race([this.deps.link.send({ type: 'stop_chat', chatId: this.ids.get(name)! }), nap(this.deps.stopMs ?? STOP_MS).then(() => Promise.reject(new Error('the app did not answer')))])));
      const bad = results.flatMap((r, i) => (r.status === 'rejected' ? [`"${at[i]}" could not be stopped: ${messageOf(r.reason)}`] : []));
      if (bad.length) await this.halt(bad.join('; '));
      throw err;
    }
  }

  /* ---------- waiting ---------- */

  // While the user is asked something, no time runs, but at the beginning: a Trust may never come. How long that lasts, watch() sees to.
  private async until<T>(look: () => T | null | undefined | false, ms: number, what: string, runsOn = false): Promise<T> {
    let left = ms;
    for (;;) {
      if (this.halted) throw new BrakeHit(STOPPED);
      const got = look();
      if (got) return got;
      if (left <= 0) throw new Error(`waited ${Math.round(ms / 1000)} s for ${what}${runsOn ? stillWaits(this.waiting()) : ''}`);
      await nap(100);
      if (runsOn || !this.waiting().length) left -= 100;
    }
  }

  private waiting(): string[] {
    const own = new Set(this.ids.values());
    return [...this.deps.seen.chats.values()].flatMap((c) => (own.has(c.id) ? questionsOf(c, this.deps.seen.rows.get(c.id)) : []));
  }

  private nameWaiting(): void {
    const now = new Set(this.waiting());
    for (const line of now) if (!this.told.has(line)) this.deps.say(`  Waits for you: ${line}`);
    this.told = now;
  }

  // Something that the app must show soon. If it does not: a fault, and the case goes on.
  private async expects(id: CaseId, chat: string, what: string, look: () => boolean, proof: () => string, ms = SHOWS_MS): Promise<void> {
    await this.until(look, ms, what).catch((err: unknown) => {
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

// Every chat of the run, also one whose CLI is still starting, and again until none works. What the app cannot stop, a
// signal ends. opening: chats that the app was asked for and has not given yet.
export async function stopChats({ seen, link, processes, app, stopMs = STOP_MS }: Pick<RunnerDeps, 'seen' | 'link' | 'processes' | 'app' | 'stopMs'>, opening: () => number, engineGone: () => boolean): Promise<{ notStopped: string[]; forced: string[] }> {
  const own = () => [...seen.chats.values()].filter((c) => !c.found);
  const errors = new Map<Id, string>();
  const stop = (c: Chat) =>
    Promise.race([
      link.send({ type: 'stop_chat', chatId: c.id }).then(
        () => void errors.delete(c.id),
        (err: unknown) => void errors.set(c.id, messageOf(err)),
      ),
      nap(5_000),
    ]);
  const works = () => own().filter((c) => c.runs || c.stopping || !['stopped', 'crashed'].includes(c.state));
  let left = own();
  for (const until = Date.now() + stopMs; (left.length || opening()) && Date.now() < until && !engineGone(); left = works()) {
    await Promise.all(left.map(stop));
    await nap(300);
  }
  const notStopped = engineGone() ? [] : left.map((c) => `"${c.name}" (${c.state}): ${errors.get(c.id) ?? 'the app did not say why'}`);
  const { forced } = await processes.end(left.length ? 0 : 8_000, app.engine?.pid);
  return { notStopped, forced };
}

export const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));
