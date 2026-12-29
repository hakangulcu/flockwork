// Runs the show: opens the chats, gives the orders, and then does what a user at the window would do. It follows no order of its
// own: it watches what the window hears, writes down what happened (scenes.ts), and reminds a chat once of each step that it left out.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { loadPty } from '../../src/engine/adapters/pty-screen.js';
import { Store } from '../../src/engine/store.js';
import type { Account, AppState, Chat, Id, MergeState, Project, RuleSet, Task, TranscriptItem } from '../../src/shared/protocol.js';
import { TRUST_MS, trustOf, type Seen, type TestApp, type WindowLink } from '../real/app.js';
import { BrakeHit, type Brake } from '../real/brake.js';
import type { Processes } from '../real/processes.js';
import type { Repo } from '../real/repos.js';
import { ANSWER_MS, messageOf, questionsOf, stillWaits, stopChats, Unanswered } from '../real/runner.js';
import type { Given } from './check.js';
import { Scenes, type SceneEvent } from './scenes.js';
import { chatIn, providerOf, type Facts, type PlannedChat, type Show, type Slot, type Step } from './show.js';

const nap = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const run = promisify(execFile);
const YOU = 'You';
const RESTS: Chat['state'][] = ['idle', 'finished_unread'];
const ENDED: Chat['state'][] = ['stopped', 'crashed'];
const TIMES = {
  trust: TRUST_MS,
  start: 10 * 60_000, // chats that have not started by then will not
  tick: 250,
  ahead: 20_000, // so long the others wait at the most until the first chat has its subagents
  rest: 3_000, // so long a chat has done nothing before it counts as done with its turn
  question: 12_000, // the question to the user stays open so long, so that it can be seen; with a peak, also until that is over
  terminal: 75_000, // the chat in the terminal starts now at the latest
  closes: 15_000, // from its answer until the user closes it
  tail: 20_000, // the window stays open after the last event
  still: 10 * 60_000, // when nothing happened for so long, nothing will
  answer: ANSWER_MS,
};
const line = (text: string): string => {
  const first = text.trim().split('\n').find((l) => l.trim()) ?? '';
  return first.length > 300 ? `${first.slice(0, 299)}…` : first;
};

export interface ConductorDeps {
  show: Show;
  dir: string; // of the run
  app: TestApp;
  link: WindowLink;
  seen: Seen;
  brake: Brake;
  processes: Processes;
  accounts: Partial<Record<Slot, Account>>; // those that the show uses
  models: Record<'claude' | 'gemini' | 'local', { id: string; effort: 'low' | null }>;
  repos: Record<string, Repo>;
  env: NodeJS.ProcessEnv; // of a terminal of the user's
  times?: Partial<typeof TIMES>;
  stopMs?: number;
  afterRestart?(): Promise<void>; // the engine has started again, and no chat runs yet
  say(line: string): void;
}

export class Conductor implements Facts {
  readonly scenes = new Scenes();
  halted: string | null = null; // the brake, or the user
  readonly reminded = new Set<string>(); // the ids of steps
  readonly refused = new Map<Id, string>(); // chats that nobody planned so, and why each was stopped
  readonly notMerged = new Map<string, string>();
  readonly notes: string[] = []; // what else went another way than planned
  readonly notStopped: string[] = [];
  readonly forced: string[] = []; // what only a signal ended
  readonly tasks = new Map<string, Task>();
  readonly given: Given[] = []; // what the script wrote to the chats
  haltedAt: string | null = null;
  readonly ids = new Map<string, Id>(); // of the chats, by name
  readonly heads = new Map<string, string>(); // where each branch began
  private readonly clean = new Set<string>(); // the tasks whose work is committed, all of it
  private readonly counts = new Map<string, number>(); // of commits
  private readonly done = new Set<string>(); // merged
  private readonly tried = new Set<string>(); // to merge
  private readonly spoken = new Map<string, number>(); // when the script last wrote to a chat
  private readonly restsSince = new Map<string, number>();
  private readonly told = new Set<string>();
  private readonly stops = new Set<Id>();
  private terminal: { pid: number; kill(signal?: string): void; write(data: string): void } | null = null;
  private terminalState: 'waits' | 'open' | 'closing' | 'closed' = 'waits';
  private answering = false;
  private looking = false; // at git
  private merging: Promise<void> = Promise.resolve();
  private mergesOpen = 0;
  private opening = 0;
  private started = 0; // when the orders went out
  private askedAt = 0; // when a chat still waited for the user: until then nothing had to happen
  private engineGone = false;
  private readonly peak = { most: 0, at: 0, since: null as number | null, over: false }; // at: when the count last grew
  private readonly times: typeof TIMES;
  private readonly unanswered: Unanswered;

  constructor(private readonly deps: ConductorDeps) {
    this.times = { ...TIMES, ...deps.times };
    this.unanswered = new Unanswered(this.times.answer);
    deps.link.on(() => this.look());
  }

  // ids: the chats of the plan by name, when they are open already.
  async run(ids?: ReadonlyMap<string, Id>): Promise<void> {
    const timer = setInterval(() => this.deps.processes.look(), 1_000);
    try {
      if (ids) for (const [name, id] of ids) this.ids.set(name, id);
      else await this.openChats();
      await this.giveOrders();
      for (;;) {
        await nap(this.times.tick);
        if (this.halted) break;
        this.tick();
        if (this.isOver()) {
          this.deps.say(`\nAll is done. The window stays open for ${this.times.tail / 1000} seconds.`);
          for (const until = Date.now() + this.times.tail; Date.now() < until && !this.halted; ) await nap(200);
          break;
        }
        if (this.waiting().length) this.askedAt = Date.now();
        if (Date.now() - Math.max(this.scenes.lastAt, this.askedAt) > this.times.still) {
          this.notes.push(`Nothing happened for ${this.times.still / 60_000} minutes, so the run was ended`);
          break;
        }
      }
    } catch (err) {
      if (!this.halted) await this.halt(err instanceof BrakeHit ? `The brake: ${err.message}` : messageOf(err));
    } finally {
      clearInterval(timer);
      this.closeTerminal();
      await this.merging;
      await this.stopping;
    }
  }

  // Ends its chats and the terminal.
  halt(why: string): Promise<void> {
    if (!this.halted) {
      this.halted = why;
      this.haltedAt = new Date().toISOString();
      this.deps.say(`\n${why}. All chats are being stopped.`);
      this.closeTerminal();
      this.stopping = stopChats(this.deps, () => this.opening, () => this.engineGone).then(({ notStopped, forced }) => {
        this.notStopped.push(...notStopped);
        this.forced.push(...forced);
      });
    }
    return this.stopping;
  }
  private stopping: Promise<void> = Promise.resolve();

  lost(log: string): Promise<void> {
    this.engineGone = true;
    return this.halt(`The engine has ended by itself: ${log}`);
  }

  get terminalPids(): number[] {
    return this.terminal ? [this.terminal.pid] : [];
  }

  /* ---------- the beginning ---------- */

  private async openChats(): Promise<void> {
    const { show, link, repos, models, say } = this.deps;
    const rules: RuleSet = {
      scope: { level: 'app' },
      allowedAccounts: null,
      allowedProviders: null,
      defaults: { accountId: null, model: models.claude.id, effort: models.claude.effort },
      mayPublish: false,
      maxChatAgeMinutes: null,
      handover: { mode: 'order', accounts: [this.account('claude2').id] },
      text: show.rules,
    };
    await link.send({ type: 'set_rules', rules });
    const projects: Record<string, Project> = {};
    for (const [key, name] of Object.entries(show.projects)) projects[key] = await link.send<Project>({ type: 'create_project', name, repoPath: repos[key]!.path, baseBranch: 'main' });
    for (const repo of new Set(Object.values(show.tasks).map((t) => t.repo))) await trustOf(link, this.deps.seen, projects[repo]!, this.account('claude1').id, models.claude, () => this.halted, () => say(`Press Trust for "${projects[repo]!.name}" in the window at ${this.deps.app.url}: its tasks need it.`), this.times.trust);
    for (const [key, { repo, name }] of Object.entries(show.tasks)) {
      const task = await link.send<Task>({ type: 'create_task', projectId: projects[repo]!.id, name });
      this.tasks.set(key, task);
      this.heads.set(key, (await run('git', ['rev-parse', 'HEAD'], { cwd: task.worktreePath! })).stdout.trim());
    }
    const shared = show.chats.filter((c) => c.card);
    await this.withCards(shared, projects);
    const own = show.chats.filter((c) => !c.opened && !c.terminal && c.slot !== 'local'); // that one starts with the orders
    for (const group of [own.filter((c) => !c.under), own.filter((c) => c.under)]) {
      await Promise.all(
        group.map(async (c) => {
          const model = models[providerOf(c.slot)];
          this.opening++;
          const opened = c.card
            ? link.send({ type: 'restart_chat', chatId: this.ids.get(c.name)! })
            : link
                .send<Chat>({ type: 'open_chat', projectId: projects[c.repo]!.id, taskId: c.task ? this.tasks.get(c.task)!.id : null, parentId: c.under ? this.ids.get(c.under)! : null, name: c.name, accountId: this.account(c.slot).id, model: model.id, effort: model.effort, permissionMode: 'auto', firstMessage: null, ...(c.coder ? { coder: true } : {}) })
                .then((chat) => void this.ids.set(c.name, chat.id));
          await opened.finally(() => this.opening--);
        }),
      );
      for (let left = this.times.start; ; left -= 100) {
        if (this.halted) throw new BrakeHit('the run was stopped');
        const lost = group.find((c) => this.chat(c.name)?.state === 'crashed');
        if (lost) throw new Error(`"${lost.name}" could not start: look at it in the window, or in ${this.deps.app.dataDir}/logs`);
        if (group.every((c) => this.chat(c.name)?.state === 'idle' && this.chat(c.name)!.runs)) break;
        if (left <= 0) throw new Error(`waited ${Math.round(this.times.start / 1000)} s for the chats to start${stillWaits(this.waiting())}`);
        this.nameWaiting();
        await nap(100);
      }
    }
    say(`${own.length} chats are ready.\n`);
  }

  // Only a chat can give another one its card, when it opens it: a user at the window cannot. So these are put into the app's
  // data while its engine is off, as they would stand there.
  private async withCards(shared: PlannedChat[], projects: Record<string, Project>): Promise<void> {
    const { app, link, models } = this.deps;
    link.close();
    await app.stopEngine();
    const store = new Store(app.dataDir);
    try {
      for (const c of shared) {
        const [account, provider] = [this.account(c.slot), providerOf(c.slot)];
        const id = `show-${c.name.toLowerCase().replaceAll(' ', '-')}`;
        const createdAt = new Date().toISOString();
        const chat: Chat = {
          id,
          name: c.name,
          accountId: account.id,
          projectId: projects[c.repo]!.id,
          taskId: null,
          parentId: null,
          isCoder: false,
          model: models[provider].id,
          effort: models[provider].effort,
          permissionMode: provider === 'local' ? 'manual' : 'auto', // the app has no Auto for a local model
          cwd: projects[c.repo]!.repoPath,
          sessionId: null,
          state: provider === 'local' ? 'stopped' : 'idle', // until giveOrders starts it
          waitingFor: null,
          step: null,
          quietSince: null,
          card: { ...c.card!, asksUserFirst: '' },
          contextTokens: null,
          contextWindow: account.models.find((m) => m.id === models[provider].id)?.contextWindow ?? null,
          lastTurnAt: null,
          warmUntil: null,
          openElsewhere: false,
          limitResetsAt: null,
          unread: false,
          openReason: null,
          commands: [],
          imageInput: null,
          createdAt,
          removedAt: null,
        };
        store.putChat(chat);
        this.ids.set(c.name, id);
      }
    } finally {
      store.close();
    }
    await app.startEngine();
    const state: AppState = await link.connect();
    for (const c of shared) if (!state.chats.some((x) => x.id === this.ids.get(c.name))) throw new Error(`the app does not have "${c.name}" after its start`);
    await this.deps.afterRestart?.();
  }

  // The first chat, "Code guide", goes a few seconds ahead: once another chat has a job or a card, the app answers the first call of
  // a subagent with that chat's name (Engine.nudge), and one of its own would start later than the others.
  private async giveOrders(): Promise<void> {
    this.started = Date.now();
    this.scenes.lastAt = Date.now();
    const { show } = this.deps;
    const first = show.first.chat;
    const give = (name: string) => this.give(name, name, this.orders[name]!.turns, this.orders[name]!.text);
    give(first);
    for (const until = Date.now() + this.times.ahead; Date.now() < until && !this.halted && this.agents(first) < show.first.agents; ) await nap(this.times.tick);
    if (this.halted) return;
    for (const { name } of show.chats.filter((c) => c.slot === 'local')) if (this.chat(name)?.state === 'stopped') await this.deps.link.send({ type: 'restart_chat', chatId: this.ids.get(name)! });
    for (const c of show.chats) if (this.orders[c.name] && !c.terminal && c.name !== first) this.later.push({ at: Date.now() + (c.after ?? 0) * 1000, give: () => give(c.name) });
    this.giveLater();
    this.ordered = Date.now();
  }
  private readonly later: { at: number; give(): void }[] = []; // the orders whose time has not come
  private ordered = 0; // when the first of them went out
  private giveLater(): void {
    while (this.later.some((o) => o.at <= Date.now())) this.later.splice(this.later.findIndex((o) => o.at <= Date.now()), 1)[0]!.give();
  }
  private get orders(): ReturnType<Show['ordersOf']> {
    const { show, accounts, models } = this.deps;
    return show.ordersOf({ accounts: Object.fromEntries(Object.entries(accounts).map(([slot, a]) => [slot, a.name])), models });
  }
  private account(slot: Slot): Account {
    return this.deps.accounts[slot]!;
  }

  private give(id: string, to: string, turns: number, text: string): void {
    this.deps.brake.take({ id, turns });
    this.spoken.set(to, Date.now());
    const chatId = this.ids.get(to)!;
    this.given.push({ chat: to, chatId, text, at: new Date().toISOString() });
    this.deps.link.send({ type: 'send', chatId, text }).catch((err: unknown) => {
      if (this.halted) return;
      this.notes.push(`"${to}" did not get its message: ${messageOf(err)}`);
      this.deps.say(`  ${this.notes.at(-1)}`);
    });
  }

  /* ---------- what happened ---------- */

  private chat(name: string): Chat | undefined {
    return this.deps.seen.chats.get(this.ids.get(name) ?? '');
  }
  private nameOf(id: string): string {
    return id === 'user' ? YOU : id === 'app' ? 'the app' : ([...this.ids].find(([, x]) => x === id)?.[0] ?? this.deps.seen.chats.get(id)?.name ?? 'a chat outside');
  }
  private rows(name: string): { at: string; item: TranscriptItem }[] {
    return this.deps.seen.rows.get(this.ids.get(name) ?? '') ?? [];
  }
  private asksOf(from: string, to: string) {
    const [a, b] = [this.ids.get(from), this.ids.get(to)];
    return !a || !b ? [] : [...this.deps.seen.messages.values()].filter((m) => (m.kind === 'ask' || m.kind === 'tell') && m.from === a && m.to === b && m.status !== 'failed' && m.status !== 'dropped');
  }

  opened = (name: string): boolean => !!this.chat(name);
  asked = (from: string, to: string, times = 1): boolean => this.asksOf(from, to).length >= times;
  answered = (from: string, to: string): boolean => this.asksOf(from, to).some((m) => m.status === 'answered' || [...this.deps.seen.messages.values()].some((x) => x.kind === 'answer' && x.replyTo === m.id));
  agents = (name: string): number => [...(this.deps.seen.agents.get(this.ids.get(name) ?? '')?.values() ?? [])].filter((a) => !a.last.parentId).length;
  question = (): ReturnType<Facts['question']> => {
    const rows = this.rows(this.deps.show.question.chat);
    if (!rows.some(({ item }) => item.type === 'question')) return 'none';
    const at = rows.findIndex(({ item }) => item.type === 'question_answered');
    if (at < 0) return 'asked';
    return rows.slice(at + 1).some(({ item }) => item.type === 'tool_call' || item.type === 'assistant_text') ? 'went on' : 'answered';
  };
  moved = (name: string): boolean => this.chat(name)?.moved?.why === 'limit';
  committed = (task: string): boolean => this.clean.has(task);
  commits = (task: string): number => this.counts.get(task) ?? 0;
  merged = (task: string): boolean => this.done.has(task);
  most = (): number => this.peak.most;

  // With every word of the engine, so that each event has its time.
  private look(): void {
    if (!this.started && !this.ids.size) return;
    this.meet();
    this.nameWaiting();
    const away = this.halted ? null : this.unanswered.over(this.waiting());
    if (away) return void this.halt(away);
    const { seen, show } = this.deps;
    for (const c of seen.chats.values()) {
      const name = this.nameOf(c.id);
      const project = this.projectOf(c);
      const add = (key: string, scene: string, what: SceneEvent['what'], from: string, to: string, text: string, at?: string) => this.scenes.add(`${what} ${c.id} ${key}`, { scene, project, what, from, to, text }, at);
      const plan = chatIn(show, name);
      const scene = plan ? show.sceneOf(plan) : 'teams';
      if (c.found) {
        if (this.ids.get(name) !== c.id) continue;
        add('', scene, 'outside chat found', YOU, name, c.name);
        if (c.closedAt) add('', scene, 'outside chat closed', YOU, name, '', c.closedAt);
      } else add('', scene, 'chat opened', c.parentId && c.openReason ? this.nameOf(c.parentId) : YOU, name, this.accountOf(c.accountId), c.createdAt);
      if (c.state === 'account_limit') add('', scene, 'limit hit', name, '', this.accountOf(c.accountId));
      if (c.moved?.why === 'limit') {
        add('', scene, 'limit hit', name, '', this.accountOf(c.moved.fromAccountId), c.moved.at);
        add('', scene, 'moved to account', name, this.accountOf(c.accountId), `from ${this.accountOf(c.moved.fromAccountId)}`, c.moved.at);
      }
      for (const { last } of seen.agents.get(c.id)?.values() ?? []) {
        add(last.id, scene, 'subagent started', name, '', last.name, last.startedAt);
        if (last.endedAt) add(last.id, scene, 'subagent ended', name, '', last.name, last.endedAt);
      }
      if (name === show.question.chat) {
        for (const { at, item } of this.rows(name)) {
          if (item.type === 'question') add(item.requestId, 'question', 'question asked', name, YOU, item.questions.map((q) => q.question).join(' '), at);
          if (item.type === 'question_answered') add(item.requestId, 'question', 'question answered', YOU, name, item.text, at);
        }
      }
    }
    for (const m of seen.messages.values()) {
      const [a, b] = [seen.chats.get(m.from), seen.chats.get(m.to)];
      if ((m.kind !== 'ask' && m.kind !== 'tell') || !a || !b) continue;
      const base = { scene: this.sceneOf(m.from, m.to), project: this.projectOf(a), from: this.nameOf(m.from), to: this.nameOf(m.to), text: m.summary || line(m.text) };
      this.scenes.add(`ask ${m.id}`, { ...base, what: 'ask sent' }, m.at);
      const answer = [...seen.messages.values()].find((x) => x.kind === 'answer' && x.replyTo === m.id);
      if (m.status === 'answered' || answer) this.scenes.add(`answer ${m.id}`, { ...base, what: 'ask answered', answer: line(answer?.text ?? '') }, answer?.at);
    }
  }

  private sceneOf(from: Id, to: Id): string {
    const { show } = this.deps;
    const [a, b] = [chatIn(show, this.nameOf(from)), chatIn(show, this.nameOf(to))];
    return a && b ? show.sceneOf(a, b) : 'teams';
  }
  private projectOf(c: Chat): string {
    const plan = chatIn(this.deps.show, this.nameOf(c.id));
    return plan ? this.deps.show.projects[plan.repo]! : '';
  }
  private accountOf(id: Id): string {
    return Object.values(this.deps.accounts).find((a) => a.id === id)?.name ?? 'another account';
  }

  // A chat of the plan that a chat opened gets its place in it. Any other, and one on another model, is stopped before it spends
  // more, and again until it rests.
  private meet(): void {
    const { show, seen, link, models, repos, say } = this.deps;
    const outside = show.chats.find((c) => c.terminal);
    for (const c of seen.chats.values()) {
      const known = [...this.ids.values()].includes(c.id);
      if (c.found) {
        if (known) continue;
        if (c.found === 'terminal' && this.terminal && outside && c.cwd === repos[outside.repo]!.path && !this.ids.has(outside.name)) this.ids.set(outside.name, c.id);
        else if (!this.refused.has(c.id)) {
          this.refused.set(c.id, 'it runs outside the app, and nobody had asked for it');
          say(`  "${c.name}" is not planned: ${this.refused.get(c.id)}. The script cannot stop it.`);
        }
        continue;
      }
      if (!known && !c.openReason) continue; // the script opened it, and the answer is on its way
      const plan = show.chats.find((p) => p.opened && p.name === c.name && this.ids.get(p.under!) === c.parentId);
      if (!known && plan && !this.ids.has(plan.name)) this.ids.set(plan.name, c.id);
      const mine = [...this.ids].find(([, id]) => id === c.id)?.[0];
      const model = mine ? models[providerOf(chatIn(show, mine)!.slot)].id : null;
      if (!this.refused.has(c.id)) {
        const why = !mine ? 'a chat opened it, and nobody had asked for it' : c.model !== model ? `it runs on the model ${c.model}, and ${model} was planned` : null;
        if (!why) continue;
        this.refused.set(c.id, why);
        say(`  "${c.name}" is stopped: ${why}.`);
      }
      if (this.stops.has(c.id) || (!c.runs && ENDED.includes(c.state))) continue;
      this.stops.add(c.id);
      void link
        .send({ type: 'stop_chat', chatId: c.id })
        .catch((err: unknown) => {
          const words = `"${c.name}", which should not be there: ${messageOf(err)}`;
          if (!this.notStopped.includes(words)) this.notStopped.push(words);
        })
        .finally(() => setTimeout(() => (this.stops.delete(c.id), this.meet()), 300));
    }
  }

  // The script presses no Trust and allows nothing: it says what waits for the user.
  private waiting(): string[] {
    const own = new Set(this.ids.values());
    const planned = (c: Chat) => c.id === this.ids.get(this.deps.show.question.chat) && this.question() !== 'went on'; // answer() does that
    return [...this.deps.seen.chats.values()].flatMap((c) => (own.has(c.id) && !c.found && !planned(c) ? questionsOf(c, this.deps.seen.rows.get(c.id)) : []));
  }
  private nameWaiting(): void {
    for (const w of this.waiting()) {
      if (this.told.has(w)) continue;
      this.told.add(w);
      this.deps.say(`  Waits for you, in the window at ${this.deps.app.url}: ${w}`);
    }
  }

  /* ---------- what the user does ---------- */

  private tick(): void {
    const why = this.deps.brake.over();
    if (why) return void this.halt(`The brake: ${why}`);
    this.giveLater();
    this.look();
    if (this.halted) return;
    this.watchPeak();
    this.answer();
    this.openTerminal();
    this.lookAtGit();
    this.remind();
    if (this.isEvening) for (const task of this.deps.show.merged) this.merge(task);
  }

  // While the subagents of the peak work, their commands wait for the evening (sim/clock.js in the repositories).
  private get isEvening(): boolean {
    return !this.deps.show.peak || this.peak.over;
  }
  private watchPeak(): void {
    const { show, seen, dir, say } = this.deps;
    const { peak } = this;
    if (!show.peak || peak.over || !this.ordered) return;
    const { repo, agents, seconds, still, latest } = show.peak;
    const now = Date.now();
    const ours = [...this.ids].filter(([name]) => chatIn(show, name)?.repo === repo).flatMap(([, id]) => seen.chats.get(id)?.agents ?? []);
    const n = ours.filter((a) => a.state === 'working').length;
    if (n > peak.most) Object.assign(peak, { most: n, at: now });
    const event = (what: SceneEvent['what'], text: string) => this.scenes.add(what, { scene: 'peak', project: show.projects[repo]!, what, from: YOU, to: '', text });
    if (n < agents) peak.since = null;
    else if (!peak.since) {
      peak.since = now;
      if (event('peak begins', `${n} subagents at work`)) say(`  ${n} subagents are at work in ${show.projects[repo]}.`);
    }
    const quiet = !this.later.length && peak.most > 0 && now - peak.at > still * 1000; // some chat did not start its own
    if (!(peak.since && now - peak.since > seconds * 1000) && !quiet && now - this.ordered < latest * 1000) return;
    peak.over = true;
    fs.writeFileSync(path.join(dir, 'evening'), '');
    event('evening', `${peak.most} subagents at the most`);
    say(`  Evening: ${peak.most} subagents worked at the same time at the most, ${n} now.`);
  }

  // The first question of the chat that the plan names has its answer there. Any other is for the user.
  private answer(): void {
    const { chat, option, like } = this.deps.show.question;
    if (this.answering || !this.isEvening) return;
    const row = this.rows(chat).find(({ item }) => item.type === 'question');
    if (row?.item.type !== 'question' || Date.now() - Date.parse(row.at) < this.times.question) return;
    this.answering = true;
    const { requestId, questions } = row.item;
    const pick = (q: (typeof questions)[number]) => (q.options.find((o) => o.label === option) ?? q.options.find((o) => like.test(o.label)) ?? q.options[0])?.label ?? option;
    this.deps.link
      .send({ type: 'answer_question', chatId: this.ids.get(chat)!, requestId, answers: Object.fromEntries(questions.map((q) => [q.question, pick(q)])) })
      .then(() => this.deps.say(`  You answered "${chat}": ${questions.map(pick).join(', ')}.`))
      .catch((err: unknown) => void this.notes.push(`The question of "${chat}" could not be answered: ${messageOf(err)}`));
  }

  private openTerminal(): void {
    const { show, brake, link, models, repos, env, say } = this.deps;
    const plan = show.chats.find((c) => c.terminal);
    if (!plan) return;
    const { name } = plan;
    if (this.terminalState === 'open') {
      const c = this.chat(name);
      const busy = !c || !RESTS.includes(c.state) || this.agentsWork(c) || !this.rows(name).some(({ item }) => item.type === 'assistant_text');
      if (this.restedFor(name, busy) > this.times.closes) this.closeTerminal('/exit');
      return;
    }
    const guide = this.isReady(show.first.chat);
    if (this.terminalState !== 'waits' || !(guide || Date.now() - this.started > this.times.terminal)) return;
    this.terminalState = 'open';
    const { text, turns } = this.orders[name]!;
    brake.take({ id: name, turns });
    const { claude } = models;
    // It only reads, and nobody sits at this terminal: a command could ask for a yes that nobody gives.
    const args = ['--name', name, '--model', claude.id, ...(claude.effort ? ['--effort', claude.effort] : []), '--disallowedTools', 'Bash,Edit,Write', '--', text];
    const { configDir } = this.account(plan.slot);
    void link
      .send({ type: 'set_show_open_chats', on: true })
      .then(() => {
        if (this.halted) return;
        const pty = loadPty().spawn('claude', args, { cwd: repos[plan.repo]!.path, cols: 120, rows: 36, env: { ...env, TERM: 'xterm-256color', ...(configDir ? { CLAUDE_CONFIG_DIR: configDir } : {}) } as Record<string, string> });
        this.terminal = pty;
        pty.onData(() => {}); // else it stops writing
        pty.onExit(() => {
          this.terminal = null;
          this.terminalState = 'closed';
        });
        say(`  "${name}" has started in a terminal of its own.`);
      })
      .catch((err: unknown) => {
        this.terminalState = 'closed';
        this.notes.push(`"${name}" could not start: ${messageOf(err)}`);
      });
  }

  private closeTerminal(words?: string): void {
    const { terminal } = this;
    if (!terminal) return;
    this.terminalState = 'closing';
    const end = (signal?: string) => {
      try {
        if (this.terminal === terminal) terminal.kill(signal);
      } catch (err) {
        this.notStopped.push(`the terminal of process ${terminal.pid}: ${messageOf(err)}`);
      }
    };
    if (!words) return end();
    terminal.write(words);
    setTimeout(() => this.terminal === terminal && terminal.write('\r'), 500);
    setTimeout(() => end('SIGKILL'), 8_000);
  }

  // Is the work of each task committed, all of it? Read once a second, one look at a time.
  private lookAtGit(): void {
    if (this.looking) return;
    this.looking = true;
    const all = [...this.tasks].map(async ([key, task]) => {
      const cwd = task.worktreePath!;
      const coder = this.deps.show.chats.find((c) => c.task === key && c.coder);
      if (!coder) return; // nobody writes in this task
      const commits = (await run('git', ['log', '--reverse', '--first-parent', '--format=%H%x09%cI%x09%s', `${this.heads.get(key)}..HEAD`], { cwd })).stdout.split('\n').filter(Boolean);
      for (const c of commits) {
        const [hash, at, subject] = c.split('\t') as [string, string, string];
        this.scenes.add(`commit ${hash}`, { scene: 'merge', project: this.deps.show.projects[coder.repo]!, what: 'commit', from: coder.name, to: task.branch ?? '', text: subject }, new Date(at).toISOString());
      }
      this.counts.set(key, commits.length);
      const open = (await run('git', ['status', '--porcelain'], { cwd })).stdout.trim();
      if (commits.length && !open) this.clean.add(key);
      else this.clean.delete(key);
    });
    void Promise.allSettled(all).then(async () => {
      await nap(1_000);
      this.looking = false;
    });
  }

  /* ---------- turns ---------- */

  private agentsWork(c: Chat): boolean {
    return (c.agents ?? []).some((a) => a.state === 'working');
  }

  // How long this has been so without a break.
  private restedFor(name: string, busy: boolean): number {
    if (busy) this.restsSince.delete(name);
    else if (!this.restsSince.has(name)) this.restsSince.set(name, Date.now());
    return busy ? -1 : Date.now() - this.restsSince.get(name)!;
  }

  // It has had a turn, that one is over, and nothing that it waits for or was sent is still to come.
  private isReady(name: string): boolean {
    const c = this.chat(name);
    if (!c) return false;
    const rows = this.rows(name);
    const last = (type: TranscriptItem['type']) => rows.findLast(({ item }) => item.type === type)?.at ?? '';
    const end = last('turn_end');
    const open = [...this.deps.seen.messages.values()].some((m) => ((m.kind === 'ask' && m.from === c.id && ['queued', 'delivered'].includes(m.status)) || (m.to === c.id && m.kind !== 'note' && m.status === 'queued')));
    const busy = !RESTS.includes(c.state) || this.agentsWork(c) || open || !end || end < last('user_text') || Date.parse(end) < (this.spoken.get(name) ?? 0);
    return this.restedFor(name, busy) >= this.times.rest;
  }

  // The first step of a chat that it left out, and was not reminded of.
  private skipped(name: string): Step | undefined {
    const without = (s: Step) => !!s.needs && !this.deps.show.steps.find((x) => x.id === s.needs)!.happened(this);
    return this.deps.show.steps.find((s) => s.chat === name && !s.happened(this) && !this.reminded.has(s.id) && !without(s));
  }

  private remind(): void {
    const { show } = this.deps;
    for (const { name, terminal, repo } of show.chats) {
      if (terminal || !this.isReady(name)) continue; // no message goes into a terminal
      const step = this.skipped(name);
      if (!step) continue;
      this.reminded.add(step.id);
      this.scenes.add(`reminder ${step.id}`, { scene: step.scene, project: show.projects[repo]!, what: 'reminder', from: YOU, to: name, text: step.reminder });
      this.deps.say(`  "${name}" left out a step (${step.what}): it is reminded once.`);
      this.give(`reminder ${step.id}`, name, 1, step.reminder);
    }
  }

  // Nothing more comes from this chat.
  private isDone(name: string): boolean {
    const c = this.chat(name);
    const unused = !!c && !this.spoken.has(name) && RESTS.includes(c.state) && !this.rows(name).some(({ item }) => item.type === 'user_text'); // nobody asked it anything yet
    return !c || ENDED.includes(c.state) || unused || (this.isReady(name) && !this.skipped(name));
  }

  // Lead and coder are done: the user would look at it now, and press "Merge into main".
  private merge(key: string): void {
    const own = this.deps.show.chats.filter((c) => c.task === key);
    if (this.tried.has(key) || !own.every((c) => this.isDone(c.name))) return;
    this.tried.add(key);
    this.mergesOpen++;
    this.merging = this.merging
      .then(() => this.halted ? undefined : this.testAndMerge(key))
      .catch((err: unknown) => void this.notMerged.set(key, messageOf(err)))
      .finally(() => {
        this.mergesOpen--;
        if (this.notMerged.has(key)) this.deps.say(`  "${this.deps.show.tasks[key]!.name}" is not merged: ${this.notMerged.get(key)}.`);
      });
  }

  private async testAndMerge(key: string): Promise<void> {
    const { show, link, env, say } = this.deps;
    const task = this.tasks.get(key)!;
    const base = { scene: 'merge' as const, project: show.projects[show.tasks[key]!.repo]!, from: YOU };
    if (!this.committed(key)) return void this.notMerged.set(key, 'its work was not committed');
    try {
      await run('npm', ['test'], { cwd: task.worktreePath!, env, timeout: 120_000, maxBuffer: 16 * 1024 * 1024 });
    } catch {
      this.scenes.add(`tests ${key}`, { ...base, what: 'tests red', to: task.branch ?? '', text: task.name });
      return void this.notMerged.set(key, 'its tests fail');
    }
    this.scenes.add(`tests ${key}`, { ...base, what: 'tests green', to: task.branch ?? '', text: task.name });
    const state = await link.send<MergeState>({ type: 'get_merge', taskId: task.id });
    if (state.step !== 'ready') return void this.notMerged.set(key, state.blocker?.text ?? `the app says "${state.step}"${state.conflicts.length ? `: ${state.conflicts.join(', ')}` : ''}`);
    await link.send({ type: 'merge_task', taskId: task.id, at: state.at });
    const after = await link.send<MergeState>({ type: 'get_merge', taskId: task.id });
    if (after.step !== 'landed') return void this.notMerged.set(key, `after the merge the app says "${after.step}"`);
    this.done.add(key);
    this.scenes.add(`merged ${key}`, { ...base, what: 'merged', to: state.base, text: task.name });
    say(`  "${task.name}" passed its tests and is merged.`);
  }

  private isOver(): boolean {
    const { chats, merged } = this.deps.show;
    if (this.later.length || !this.isEvening || this.mergesOpen) return false;
    return chats.every((c) => (c.terminal ? this.terminalState === 'closed' && !this.stillOpen(c.name) : this.isDone(c.name))) && merged.every((key) => this.tried.has(key));
  }
  private stillOpen(name: string): boolean {
    const c = this.chat(name);
    return !!c && !c.closedAt;
  }
}
