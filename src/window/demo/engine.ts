// A stand-in for the engine in demo mode: plays the recorded events and answers commands
// with the effects a real engine would report, so every control in the window can be tried.
import type { Account, AccountSharingState, ApplySharingResult, BranchFinding, BranchList, Chat, EngineEvent, ExistingChat, FinishResult, Id, MergeState, Message, MixState, PairCount, Project, PullState, RemovedAccount, RepoEntry, SetupState, SharingPlan, SharingPlanOp, SharingPlanTarget, TakenOver, Task, Trail, TranscriptItem, WindowCommandBody, ImportChatFailure, ImportChatItem, ImportChatsResult } from '../../shared/protocol';
import { arrange, comeBack, leaveMap, makeGroup, removeGroup, renameGroup, tidy, type ItsChats } from '../../shared/arranged';
import { OTHER_CHATS_RULE_BLOCK } from '../../shared/other-chats-rule';
import { wordsKey } from '../../shared/pull-words';
import { CANCELLED } from '../../shared/mix-words';
import { heard } from '../../shared/says';
import { startsOnScreen } from '../../shared/screen';
import { Findings, lineOf, wordsOf } from '../../shared/search';
import { checksNow } from '../../shared/verdict';
import { claudeAccountSlug, geminiAccountSlug, localAccountSlug } from '../../shared/slug';
import type { Connection, ConnectionStatus } from '../state/client';
import { initialState, reduce, type ClientState } from '../state/reducer';
import { isRunning, withoutProject } from '../model';
import { withCrowd } from './crowd';
import { withDay, type Day } from './days';
import { makeDemo, type DemoData } from './data';
import { withMapDay } from './map-day';
import { withQuietDay } from './quiet-day';
import { withSideDay } from './side-day';
import { demoSorts } from './sorts';
import { demoGoesBoth } from './both-day';
import { demoChanges, demoDiff } from './merge';
import { demoMix, demoMixSteps, demoOutput } from './mix';
import { toldOf } from './meanwhile-day';
import { doneWith, sentWith } from './unheard-day';
import { withSwarm } from './swarm';
import { demoTrail } from './trail';
import { demoHeard, demoTell } from './who-heard';
import { demoDay } from './work-day';

const HOLD: Chat['state'][] = ['stopped', 'needs_permission', 'asked_you', 'crashed', 'account_limit'];

export class DemoEngine implements Connection {
  private state: ClientState = initialState;
  private readonly listeners = new Set<(event: EngineEvent) => void>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private step = 0;
  private loop = 0;
  private olderGiven = false;
  private readonly data: DemoData;
  private readonly merges = new Map<Id, MergeState>(); // where each task's branch stands
  private readonly removed: { project: Project; tasks: Task[]; chats: Chat[] }[] = [];
  private readonly authTimers = new Map<Id, ReturnType<typeof setTimeout>>();

  // `empty`: start with the accounts only, as on a first run, to try adding a project.
  // `crowd`: add busy projects, to try the map with many chats ('task': fifteen of them in a task); 'swarm': about 50 chats at
  // full work instead, with their agents, on a heavy day or the one named (days.ts); a number: a day for the map with at least
  // that many chats, 'few': one with little on it (map-day.ts); 'quiet': one on which hardly anything goes on (quiet-day.ts);
  // 'side': what opens at the right (side-day.ts); or the day itself.
  constructor(
    private readonly stepMs = 3600,
    private readonly empty = false,
    crowd: false | 'shared' | 'task' | 'swarm' | 'few' | 'quiet' | 'side' | 'side-long' | number | DemoData = false,
    day: Day = 'heavy',
  ) {
    this.data =
      typeof crowd === 'object' ? crowd : crowd === 'side' || crowd === 'side-long' ? withSideDay(makeDemo(), crowd === 'side-long') : crowd === 'quiet' ? withQuietDay(makeDemo()) : typeof crowd === 'number' || crowd === 'few' ? withMapDay(makeDemo(), Date.now(), crowd) : crowd === 'swarm' ? withDay(withSwarm(makeDemo()), day) : crowd ? withCrowd(makeDemo(), Date.now(), crowd === 'task') : makeDemo();
    for (const event of this.data.events) this.state = reduce(this.state, event);
    // What each chat said last, as the engine keeps it, for the days that do not write it themselves.
    if (this.state.app) {
      const chats = this.state.app.chats.map((c) => (c.words ? c : { ...c, words: (this.state.transcripts[c.id] ?? []).reduce<Chat['words']>((w, e) => heard(w, e.item, e.at, e.seq), undefined) }));
      // He has trusted its projects, but for those that ask it in the day.
      const projects = this.state.app.projects.map((p) => (p.found || p.trusted || chats.some((c) => c.projectId === p.id && c.asksTrust) ? p : { ...p, trusted: { at: '2026-12-01T09:00:00.000Z', folder: p.repoPath } }));
      this.state = { ...this.state, app: { ...this.state.app, projects, chats } };
      // How the checks of each task stand, as the engine reads it once its chats rest.
      const tasks = this.state.app!.tasks.map((t) => (t.status === 'open' && !t.checks ? { ...t, checks: checksNow((demoTrail(this.state, { taskId: t.id }, { brief: true }) as Trail).summary) } : t));
      this.state = { ...this.state, app: { ...this.state.app!, tasks } };
    }
    if (empty) {
      const app = this.state.app!;
      this.state = { ...initialState, app: { ...app, projects: [], tasks: [], chats: [], removedChats: [], messages: [], messagesHidden: 0, pairs: [] } };
    }
  }

  get lookedAt(): string | undefined {
    return this.data.lookedAt;
  }

  subscribe(listener: (event: EngineEvent) => void): () => void {
    this.listeners.add(listener);
    queueMicrotask(() => {
      listener({ type: 'snapshot', state: this.state.app! });
      for (const list of Object.values(this.state.transcripts)) for (const event of list) listener({ type: 'transcript', event });
    });
    const { stream } = this.data;
    if (!this.timer && this.stepMs > 0) this.timer = setInterval(() => (stream ? this.emit(stream.next(this.app, this.step++)) : this.play()), stream?.everyMs ?? this.stepMs);
    return () => {
      this.listeners.delete(listener);
      if (!this.listeners.size && this.timer) {
        clearInterval(this.timer);
        this.timer = null;
      }
    };
  }

  onStatus(listener: (status: ConnectionStatus) => void): () => void {
    listener('open');
    return () => {};
  }

  close(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const t of this.authTimers.values()) clearTimeout(t);
    this.authTimers.clear();
    this.listeners.clear();
  }

  private emit(event: EngineEvent): void {
    this.state = reduce(this.state, event);
    for (const listener of this.listeners) listener(event);
  }

  private get app() {
    return this.state.app!;
  }
  // Changes how the user arranged a project's map, as the engine does.
  private arrange<T>(projectId: Id, change: (project: Project, tasks: Task[]) => T): T {
    const found = this.app.projects.find((p) => p.id === projectId);
    if (!found) throw new Error('No such project.');
    const project = { ...found };
    const were = this.app.tasks.filter((t) => t.projectId === projectId && (t.status === 'open' || t.status === 'suggested'));
    const tasks = were.map((t) => ({ ...t }));
    const out = change(project, tasks);
    tasks.forEach((task, i) => task.groupId !== were[i]!.groupId && this.emit({ type: 'task', task }));
    this.emit({ type: 'project', project });
    return out;
  }
  private async goBoth(body: Extract<WindowCommandBody, { type: 'go_both' }>): Promise<Task> {
    const chat = this.chat(body.chatId);
    const task = this.app.tasks.find((t) => t.id === chat?.taskId);
    const asked = this.state.transcripts[body.chatId]?.findLast((e) => e.item.type === 'question' && e.item.requestId === body.requestId)?.item;
    if (!chat?.both?.can || !task || asked?.type !== 'question') throw new Error(chat?.both?.says ?? 'This question is not open any more.');
    const since = new Date().toISOString();
    for (const step of ['task', 'files', 'chat', 'answer'] as const) {
      this.updateChat(chat.id, { both: { requestId: body.requestId, can: true, making: { since, step } } });
      await new Promise((done) => setTimeout(done, this.stepMs / 4));
      if (this.chat(chat.id)?.state !== 'asked_you') throw new Error('You answered it, so no second branch was made.');
    }
    const made = demoGoesBoth(chat, task, asked.questions[0]!, body.here, body.there, new Date().toISOString());
    this.addTranscript(chat.id, { type: 'question_answered', requestId: body.requestId, text: body.here });
    this.updateChat(chat.id, { state: 'working', openRequests: undefined, both: undefined });
    for (const t of made.tasks) this.emit({ type: 'task', task: t });
    this.emit({ type: 'chat', chat: made.chat });
    this.addTranscript(made.chat.id, { type: 'user_text', text: made.told, from: 'app' });
    return made.tasks[1];
  }

  private async keepOne(body: Extract<WindowCommandBody, { type: 'keep_one' }>): Promise<FinishResult> {
    const kept = this.app.tasks.find((t) => t.id === body.taskId);
    if (!kept?.pair) throw new Error('This branch is not one of two.');
    const out = (await this.send({ ...body, type: 'finish_task', taskId: kept.pair.other })) as FinishResult;
    if (out.task.status !== 'done') return out;
    const { pair: _, ...alone } = this.app.tasks.find((t) => t.id === kept.id)!;
    const { pair: _other, ...other } = out.task;
    for (const t of [alone, other]) this.emit({ type: 'task', task: t });
    return { ...out, task: other };
  }

  private itsChats(task: Task): ItsChats {
    const its = this.app.chats.filter((c) => c.taskId === task.id);
    return { lead: its.find((c) => !its.some((x) => x.id === c.parentId))?.id ?? null, all: its.map((c) => c.id) };
  }
  private taskLeft(task: Task): Task {
    this.arrange(task.projectId, (p, tasks) => leaveMap(p, tasks.filter((t) => t.id !== task.id), task, this.itsChats(task)));
    this.emit({ type: 'task', task });
    return task;
  }
  // Web app merges locally; Docs pushes to origin; Cut token cost conflicts first.
  private merge(taskId: Id): MergeState {
    const t = this.app.tasks.find((k) => k.id === taskId);
    if (!t?.branch) throw new Error('No such branch.');
    const shared = { branch: t.branch, at: { head: 'a1', base: 'b2' }, commits: demoChanges(t.branch).commitCount, behind: false, conflicts: [], unfinished: false, blocker: null, link: null, running: null, waitsFor: [], looked: [] };
    const first: MergeState =
      t.projectId === 'p-docs'
        ? { ...shared, way: 'push', base: 'origin/main', step: 'ready' }
        : t.id === 't-tokens'
          ? { ...shared, way: 'merge', base: 'main', step: 'conflict', behind: true, conflicts: ['src/agent/prompt.ts'] }
          : { ...shared, way: 'merge', base: 'main', step: t.merged ? 'landed' : this.data.ready?.includes(t.id) === false ? 'empty' : 'ready', behind: !t.merged };
    return this.merges.get(taskId) ?? { ...first, ...this.data.merges?.[taskId] };
  }
  private pull(taskId: Id): PullState {
    const t = this.app.tasks.find((k) => k.id === taskId)!;
    const m = this.merge(taskId);
    const words = { title: t.name, text: demoChanges(m.branch).commits.toReversed().map((c) => `- ${c}`).join('\n') };
    return { pull: t.pull ?? null, sure: true, plan: t.pull || !m.link ? null : { repo: 'demo/app', branch: m.branch, base: t.baseBranch, head: m.at.head, account: 'demo', public: true, ...words }, why: null, said: (t.pull && this.data.pulls?.[taskId]) ?? null, late: null };
  }
  private merged(taskId: Id, patch: Partial<MergeState>, text: string): MergeState {
    const next = { ...this.merge(taskId), ...patch };
    this.merges.set(taskId, next);
    const t = this.app.tasks.find((k) => k.id === taskId)!;
    this.emit({ type: 'task', task: { ...t, log: [...t.log, { at: new Date().toISOString(), level: 'info', text }] } });
    return next;
  }
  private chat(id: Id): Chat | undefined {
    return this.app.chats.find((c) => c.id === id);
  }
  private updateChat(id: Id, patch: Partial<Chat>): void {
    const c = this.chat(id);
    if (c) this.emit({ type: 'chat', chat: { ...c, ...patch } });
  }
  private addTranscript(chatId: Id, item: TranscriptItem): void {
    const list = this.state.transcripts[chatId] ?? [];
    const seq = (list[list.length - 1]?.seq ?? 0) + 1;
    const at = new Date().toISOString();
    this.emit({ type: 'transcript', event: { chatId, seq, at, item } });
    const { words } = this.chat(chatId) ?? {};
    this.updateChat(chatId, { words: heard(words && { ...words }, item, at, seq) });
  }

  // A chat's text as it is written: a few words at a time, then the finished text.
  private write(chatId: Id, text: string): void {
    const words = text.split(/(?<=\s)/);
    let n = 0;
    const next = () => {
      if (!this.listeners.size) return;
      if ((n += 2) >= words.length) return this.addTranscript(chatId, { type: 'assistant_text', text });
      this.emit({ type: 'live', live: { chatId, kind: 'assistant_text', text: words.slice(0, n).join('') } });
      setTimeout(next, 100);
    };
    next();
  }

  // A shell command of the user: some output, then its end. Nothing runs.
  private shell(c: Chat, command: string): void {
    const id = `sh-${Date.now()}`;
    const lines = ['This is the demo: no command runs here.', ...Array.from({ length: 30 }, (_, i) => `ok ${i + 1} - a line of output`)];
    this.addTranscript(c.id, { type: 'shell', id, command });
    this.updateChat(c.id, { shell: { id, command, since: new Date().toISOString() } });
    let n = 0;
    const next = () => {
      if (this.chat(c.id)?.shell?.id !== id) return; // ended by the user
      if ((n += 2) >= lines.length) return this.shellOver(c.id, lines.join('\n'), null);
      this.emit({ type: 'live', live: { chatId: c.id, kind: 'shell', text: lines.slice(0, n).join('\n') } });
      setTimeout(next, 200);
    };
    next();
  }
  private shellOver(chatId: Id, text: string, ended: string | null): void {
    const id = this.chat(chatId)?.shell?.id;
    if (!id) return;
    this.updateChat(chatId, { shell: null });
    this.addTranscript(chatId, { type: 'shell_end', id, exitCode: ended ? null : 0, ended, text });
  }

  private cancelled = false; // the merge of what is on
  // The folder of Switches: each state for its while. The last one is the answer.
  private async steps(all: ReturnType<typeof demoMixSteps>): Promise<unknown> {
    this.cancelled = false;
    for (const { mix, ms } of all) {
      if (ms) await new Promise((r) => setTimeout(r, ms));
      if (this.cancelled) {
        const was = this.app.mixes!.find((m) => m.projectId === mix.projectId)!;
        const done = was.merged?.done ?? [];
        const over: MixState = { ...was, doing: null, tasks: was.tasks.filter((t) => !done.includes(t.taskId)), merged: { at: new Date().toISOString(), way: was.way, done, stopped: { taskId: was.tasks.find((t) => t.on && !done.includes(t.taskId))!.taskId, why: CANCELLED } } };
        this.emit({ type: 'mix', mix: over });
        return over;
      }
      this.emit({ type: 'mix', mix });
    }
    return all.at(-1)!.mix;
  }

  // One live step: messages get fresh ids and times, chats keep what the user changed.
  private play(): void {
    if (document.hidden || this.empty) return;
    const events = this.data.live[this.step % this.data.live.length]!;
    if (++this.step % this.data.live.length === 0) this.loop++;
    const now = new Date().toISOString();
    for (const chat of this.data.tick?.(this.app.chats, this.step) ?? []) this.emit({ type: 'chat', chat });
    for (const event of events) {
      if (event.type === 'message') {
        const m: Message = { ...event.message, id: `${event.message.id}-${this.loop}`, at: now };
        const task = (id: Id | 'user') => (id === 'user' ? null : this.chat(id)?.taskId);
        const stopped = [m.from, m.to].some((id) => id !== 'user' && (this.chat(id)?.state ?? 'stopped') === 'stopped'); // or removed
        if (stopped || [task(m.from), task(m.to)].some((t) => t && this.app.tasks.find((k) => k.id === t)?.status === 'done')) continue;
        // An answer belongs to the ask of this round, or to one from the snapshot (later rounds answer that one no more).
        const ask = m.replyTo && this.app.messages.find((x) => x.id === `${m.replyTo}-${this.loop}` || x.id === m.replyTo);
        if (m.replyTo) m.replyTo = ask && ask.status !== 'answered' ? ask.id : null;
        if (m.replyTo && ask) this.emit({ type: 'message', message: { ...ask, status: 'answered' } });
        else if (m.kind === 'answer') m.kind = 'tell';
        this.emit({ type: 'message', message: m });
        if (m.kind === 'answer' && m.from !== 'user' && m.to !== 'user') this.countRoundTrip(m.from, m.to);
      } else if (event.type === 'chat') {
        const c = this.chat(event.chat.id);
        if (!c || HOLD.includes(c.state)) continue;
        this.updateChat(c.id, { state: event.chat.state, lastTurnAt: now, waitingFor: null });
      } else if (event.type === 'transcript') {
        const { chatId, item } = event.event;
        if (this.chat(chatId)) item.type === 'assistant_text' ? this.write(chatId, item.text) : this.addTranscript(chatId, item);
      } else this.emit(event);
    }
  }

  private countRoundTrip(x: Id, y: Id): void {
    const [a, b] = x < y ? [x, y] : [y, x];
    const old = this.app.pairs.find((p) => p.a === a && p.b === b);
    const pair: PairCount = { a, b, roundTrips: (old?.roundTrips ?? 0) + 1 };
    this.emit({ type: 'pair', pair });
  }

  private restoreDemoAccount(r: RemovedAccount, name: string, signIn: boolean): Account {
    const models = this.app.accounts.find((a) => a.provider === r.provider && a.models.length > 0)?.models ?? [];
    const account: Account = {
      id: r.id,
      name,
      provider: r.provider,
      configDir: r.configDir,
      look: r.look,
      installed: true,
      signedIn: true,
      plan: r.provider === 'gemini' ? 'Antigravity' : 'Pro plan',
      email: `${(r.provider === 'gemini' ? geminiAccountSlug(name) : claudeAccountSlug(name))}@demo.example`,
      orgName: null,
      loginExpiresAt: null,
      auth: null,
      models,
      cliVersion: r.provider === 'gemini' ? '1.6.1' : '2.1.353',
      testedVersion: true,
    };
    this.emit({ type: 'account', account });
    if (signIn) return this.startDemoSignIn(account, models);
    return account;
  }

  private startDemoSignIn(account: Account, models: Account['models']): Account {
    const signing: Account = { ...account, auth: { kind: 'signing_in', startedAt: new Date().toISOString() } };
    this.emit({ type: 'account', account: signing });
    if (account.provider === 'gemini') {
      queueMicrotask(() =>
        this.emit({ type: 'auth_url', accountId: account.id, url: 'https://accounts.google.com/o/oauth2/v2/auth?demo=1' }),
      );
    }
    const timer = setTimeout(() => {
      this.authTimers.delete(account.id);
      const cur = this.app.accounts.find((x) => x.id === account.id);
      if (!cur || cur.auth?.kind !== 'signing_in') return;
      const slug = cur.provider === 'gemini' ? geminiAccountSlug(cur.name) : claudeAccountSlug(cur.name);
      const email = cur.email ?? `${slug}@demo.example`;
      const done: Account = {
        ...cur,
        installed: true,
        signedIn: true,
        plan: cur.plan ?? (cur.provider === 'gemini' ? 'Antigravity' : 'Pro plan'),
        email,
        models: cur.models.length ? cur.models : models,
        auth: null,
      };
      this.emit({ type: 'account', account: done });
      this.emit({ type: 'account_auth_done', accountId: cur.id, kind: 'sign_in', ok: true, message: `Signed in to ${cur.name} as ${email}.` });
    }, 2000);
    this.authTimers.set(account.id, timer);
    return signing;
  }

  send(body: WindowCommandBody): Promise<unknown> {
    try {
      return Promise.resolve(this.handle(body));
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
  }

  private handle(body: WindowCommandBody): unknown {
    const now = new Date().toISOString();
    switch (body.type) {
      case 'hello':
        queueMicrotask(() => this.emit({ type: 'snapshot', state: this.app }));
        return null;
      case 'answer_permission': {
        this.addTranscript(body.chatId, { type: 'tool_result', callId: body.requestId, ok: body.allow, text: body.allow ? 'Allowed' : 'Denied' });
        this.addTranscript(body.chatId, { type: 'assistant_text', text: body.allow ? 'Thanks. Running the tests now.' : 'Understood. I will look for another way.' });
        this.updateChat(body.chatId, { state: body.allow ? 'working' : 'idle' });
        return null;
      }
      case 'send': {
        const c = this.chat(body.chatId);
        if (!c) throw new Error('No such chat.');
        if (c.openElsewhere) throw new Error('This chat is open elsewhere and read only here.');
        this.addTranscript(c.id, { type: 'user_text', text: body.text, from: 'user' });
        for (const t of this.app.tasks) {
          const next = sentWith(t, c.id, body.text, new Date().toISOString());
          if (JSON.stringify(next) !== JSON.stringify(t)) this.emit({ type: 'task', task: next });
        }
        this.updateChat(c.id, { needs: [] });
        if (!HOLD.includes(c.state) || c.state === 'asked_you') this.updateChat(c.id, { state: 'working', unread: false });
        setTimeout(() => {
          this.write(c.id, 'Got it. I am changing course and will report back here.');
        }, 1700);
        return null;
      }
      case 'run_shell': {
        const c = this.chat(body.chatId);
        if (!c) throw new Error('No such chat.');
        if (c.shell) throw new Error(`"${c.shell.command}" still runs here: end it with Esc first.`);
        this.shell(c, body.command.trim());
        return null;
      }
      case 'stop_shell':
        this.shellOver(body.chatId, 'This is the demo: no command runs here.', 'You ended it');
        return null;
      case 'stop_chat':
        this.updateChat(body.chatId, { state: 'stopped', waitingFor: null, needs: [] });
        return null;
      case 'ignore_called':
        this.updateChat(body.chatId, { called: this.chat(body.chatId)?.called?.filter((x) => x.sessionId !== body.sessionId) });
        return null;
      case 'close_need': {
        const { needs, words } = this.chat(body.chatId) ?? {};
        this.updateChat(body.chatId, { needs: needs?.filter((n) => n.id !== body.needId), ...(words?.ends?.id === body.needId ? { words: { ...words, ends: undefined } } : {}) });
        return null;
      }
      case 'remove_chat': {
        const c = this.chat(body.chatId) ?? this.app.removedChats.find((x) => x.id === body.chatId);
        if (!c) throw new Error('No such chat.');
        for (const k of this.app.chats.filter((x) => x.parentId === c.id)) this.updateChat(k.id, { parentId: c.parentId });
        for (const t of this.app.tasks.filter((x) => x.coderChatId === c.id)) this.emit({ type: 'task', task: { ...t, coderChatId: null } });
        this.emit({ type: 'chat', chat: { ...c, state: 'stopped', waitingFor: null, unread: false, needs: [], removedAt: now } });
        return null;
      }
      case 'restart_chat': {
        const c = this.chat(body.chatId);
        if (!c) throw new Error('No such chat.');
        const provider = this.app.accounts.find((a) => a.id === c.accountId)?.provider ?? 'claude';
        const screen = startsOnScreen(this.app.ownScreen, provider, c, this.app.projects.find((p) => p.id === c.projectId));
        this.updateChat(c.id, { state: 'idle', waitingFor: null, runs: screen ? 'screen' : 'plain' });
        return this.chat(body.chatId);
      }
      case 'rescan_accounts':
        return this.app.accounts;
      case 'stop_task':
        for (const c of this.app.chats.filter((c) => c.taskId === body.taskId)) this.updateChat(c.id, { state: 'stopped', waitingFor: null });
        return null;
      case 'set_model':
        this.updateChat(body.chatId, { model: body.model });
        return null;
      case 'set_effort':
        this.updateChat(body.chatId, { effort: body.effort });
        return null;
      case 'set_permission_mode':
        this.updateChat(body.chatId, { permissionMode: body.mode });
        return null;
      case 'move_chat_account': {
        const c = this.chat(body.chatId);
        const to = this.app.accounts.find((a) => a.id === body.accountId);
        if (!c || !to) throw new Error('No such chat or account.');
        const from = this.app.accounts.find((a) => a.id === c.accountId);
        const sameProvider = from?.provider === to.provider;
        const model = to.models.find((m) => m.id === c.model)?.id ?? to.models[0]?.id ?? c.model;
        const mode = sameProvider ? 'fork' : 'brief';
        this.updateChat(c.id, {
          accountId: to.id,
          model,
          moved: { fromAccountId: c.accountId, at: now, why: 'user', mode },
          ...(c.state === 'account_limit' ? { state: 'idle', limitResetsAt: null, limitModel: null } : {}),
        });
        const pickedModel = to.models.find((m) => m.id === model);
        const nowOn = `Now on ${pickedModel?.label ?? model}${c.effort ? `, ${c.effort}` : ''}.`;
        const text = `Moved from ${from?.name ?? 'another account'} to ${to.name}. Moved by you. ${mode === 'fork' ? 'Session copied.' : 'Started fresh with a summary.'} ${nowOn}`;
        this.addTranscript(c.id, { type: 'note', text });
        this.emit({
          type: 'message',
          message: { id: `m-${Date.now()}`, from: 'app', to: c.id, kind: 'note', text, replyTo: null, status: 'delivered', reason: 'Moved by you', at: now },
        });
        return this.chat(c.id);
      }
      case 'mark_read': {
        const c = this.chat(body.chatId);
        if (c?.unread) this.updateChat(c.id, { unread: false, state: c.state === 'finished_unread' ? 'idle' : c.state });
        return null;
      }
      case 'hand_over_master': {
        const from = this.chat(body.fromChatId);
        const to = this.chat(body.toChatId);
        if (!from || !to) throw new Error('No such chat.');
        for (const k of this.app.chats.filter((c) => c.parentId === from.id && c.id !== to.id)) this.updateChat(k.id, { parentId: to.id });
        this.updateChat(to.id, { parentId: from.parentId });
        this.updateChat(from.id, { parentId: to.id });
        return null;
      }
      case 'finish_task': {
        const t = this.app.tasks.find((k) => k.id === body.taskId);
        if (!t) throw new Error('No such branch.');
        // The demo's branches count as pushed: only files git ignores keep the worktree, until the user deletes them.
        const ignored = ['dist/', 'notes.local'];
        const remove = !!body.deleteIgnored && ignored.every((f) => body.deleteIgnored!.entries.includes(f));
        if (remove || body.anyway) for (const c of this.app.chats.filter((c) => c.taskId === t.id)) this.updateChat(c.id, { state: 'stopped', waitingFor: null });
        if (body.anyway) {
          const text = `Finished anyway. The worktree at ${t.worktreePath} and its branch ${t.branch} stay; nothing was deleted.`;
          const next: Task = { ...t, status: 'done', log: [...t.log, { at: now, level: 'info', text }] };
          this.taskLeft(next);
          return { task: next, removed: false, text, blockers: [], ignored: [], checkedAt: now };
        }
        if (remove) {
          const text = `Removed the worktree at ${t.worktreePath}; nothing in it was unsaved. The branch ${t.branch} stays. Deleted as you asked: ${ignored.join(', ')}. Also removed: node_modules.`;
          const next: Task = { ...t, status: 'done', worktreePath: null, codeWorktreePath: null, log: [...t.log, { at: now, level: 'info', text }] };
          this.taskLeft(next);
          return { task: next, removed: true, text, blockers: [], ignored: [], checkedAt: now };
        }
        const lost = this.data.keeps?.[t.id];
        if (lost) return { task: t, removed: false, text: `Kept the worktree at ${t.worktreePath}: ${lost.text}.`, blockers: [lost], ignored: [], checkedAt: now };
        const text = `Kept the worktree at ${t.worktreePath}: the worktree has files git ignores that removing it would delete: ${ignored.join(', ')}. Nothing was deleted. The branch stays open. Its chats go on.`;
        const next: Task = { ...t, log: [...t.log, { at: now, level: 'warning', text }] };
        this.emit({ type: 'task', task: next });
        const blockers = [{ text: 'the worktree has files git ignores that removing it would delete', items: ignored, fix: 'Move away what you want to keep.' }];
        return { task: next, removed: false, text, blockers, ignored, checkedAt: now };
      }
      case 'reopen_task': {
        const t = this.app.tasks.find((k) => k.id === body.taskId);
        if (!t?.worktreePath) throw new Error('No such branch, or its worktree is gone.');
        const next: Task = { ...t, status: 'open' };
        this.arrange(t.projectId, (p, tasks) => comeBack(p, [...tasks, next], next, this.itsChats(t)));
        this.emit({ type: 'task', task: next });
        return next;
      }
      case 'get_merge': {
        const t = this.app.tasks.find((k) => k.id === body.taskId);
        const p = this.app.projects.find((x) => x.id === t?.projectId);
        if (t && t.status !== 'open') throw new Error(`Branch "${t.name}" is not open.`); // as the engine does
        if (p && !p.trusted) throw new Error(`The project "${p.name}" is not trusted yet, so git may not work in it.`);
        return this.merge(body.taskId);
      }
      case 'get_merge_changes':
        return demoChanges(this.merge(body.taskId).branch);
      case 'get_merge_diff':
        return demoDiff(this.merge(body.taskId).branch, body.path);
      case 'open_in':
        throw new Error('This is the demo: nothing opens from here.');
      case 'get_link': {
        const t = this.app.tasks.find((t) => t.id === body.taskId);
        return t?.pull ? `https://github.com/${t.pull.repo}/pull/${t.pull.number}` : t?.branch ? this.merge(body.taskId).link : null;
      }
      case 'look_at_jobs':
        return null;
      case 'get_pull':
        return this.pull(body.taskId);
      case 'give_pull':
        this.emit({ type: 'task', task: { ...this.app.tasks.find((k) => k.id === body.taskId)!, pullGiven: Object.fromEntries(body.comments.map((key) => [wordsKey(key), new Date().toISOString()])) } });
        return null;
      case 'get_meanwhile':
        return this.app.tasks.find((k) => k.id === body.taskId)?.meanwhile ?? null;
      case 'tell_meanwhile': {
        const t = this.app.tasks.find((k) => k.id === body.taskId)!;
        this.emit({ type: 'task', task: { ...t, meanwhile: t.meanwhile && toldOf(t.meanwhile, body.key, body.chatId, new Date().toISOString()) } });
        return null;
      }
      case 'unheard_known': {
        const t = this.app.tasks.find((k) => k.id === body.taskId)!;
        this.emit({ type: 'task', task: doneWith(t, (f) => (![body.finding].flat().includes(f.id) ? f.did : body.on ? { what: 'known', at: new Date().toISOString() } : undefined)) });
        return null;
      }
      case 'branch_look_known': {
        const at = new Date().toISOString();
        const set = <T extends { id: string; did?: unknown }>({ did, ...f }: T): T => (![body.finding].flat().includes(f.id) ? { ...f, ...(did ? { did } : {}) } : { ...f, ...(body.on ? { did: { what: 'known', at } } : {}) }) as T;
        const list = (this.app.branchLooks ?? []).map((l) => (l.id !== body.look ? l : { ...l, findings: l.findings.map(set), ...(l.points ? { points: { ...l.points, list: l.points.list.map(set) } } : {}) }));
        this.emit({ type: 'branch_looks', list });
        return null;
      }
      case 'set_watches':
        this.emit({ type: 'watches', on: body.on });
        return null;
      case 'watched_known': {
        const c = this.app.chats.find((k) => k.id === body.chatId)!;
        this.emit({ type: 'chat', chat: { ...c, watched: c.watched?.filter((w) => w.id !== body.finding) } });
        return null;
      }
      case 'unheard_open': {
        const t = this.app.tasks.find((k) => k.id === body.taskId)!;
        if (t.unheard?.why !== 'before') return null;
        const { why: _, ...was } = t.unheard;
        this.emit({ type: 'task', task: { ...t, unheard: { ...was, state: 'asking', at: new Date().toISOString() } } });
        return null;
      }
      case 'set_unheard':
        this.emit({ type: 'unheard', unheard: { ...this.app.unheard!, ...(body.on === undefined ? {} : { on: body.on }), ...(body.most ? { most: body.most } : {}) } });
        return null;
      case 'open_pull': {
        const m = this.merge(body.taskId);
        const t = this.app.tasks.find((k) => k.id === body.taskId)!;
        const pull = t.pull ?? { repo: body.plan.repo, number: 128 };
        this.emit({ type: 'task', task: { ...t, pull } });
        this.merged(body.taskId, m, `Opened pull request #${pull.number}.`);
        return { ...this.pull(body.taskId), mine: true };
      }
      case 'get_mix':
      case 'switch_mix':
      case 'update_mix':
      case 'put_back_mix':
      case 'merge_mix':
      case 'set_mix_command':
      case 'start_mix':
      case 'stop_mix':
      case 'remove_mix': {
        return this.steps(demoMixSteps(this.app.mixes?.find((m) => m.projectId === body.projectId) ?? demoMix(body.projectId, this.app.tasks, now), body, now));
      }
      case 'get_mix_output': {
        const run = this.app.mixes?.find((m) => m.projectId === body.projectId)?.run;
        if (run?.is === 'ended') return { text: run.last };
        return { text: demoOutput(this.app.projects.find((p) => p.id === body.projectId)?.name ?? '') };
      }
      case 'merge_task':
      case 'push_task': {
        const m = this.merge(body.taskId);
        const push = m.way === 'push';
        const link = `https://github.com/demo/app/compare/${m.base.replace('origin/', '')}...${m.branch}?expand=1`;
        return this.merged(body.taskId, push ? { step: 'pushed', commits: 0, link } : { step: 'landed', commits: 0 }, push ? `Pushed ${m.branch}.` : `Merged ${m.branch} into ${m.base}.`);
      }
      case 'cancel_merge':
        if (this.app.mixes?.some((m) => m.doing === 'merge' && m.tasks.some((t) => t.taskId === body.taskId))) return void (this.cancelled = true);
        return this.merged(body.taskId, { step: 'conflict', unfinished: false }, 'Cancelled the merge that waited in the worktree.');
      case 'ask_coder':
        // The demo's coder is done at once.
        return this.merged(body.taskId, { step: 'ready', conflicts: [], unfinished: false, blocker: null, behind: false }, 'The implementer did what you asked.');
      case 'start_suggested_task': {
        const t = this.app.tasks.find((k) => k.id === body.taskId);
        if (!t) throw new Error('No such branch.');
        const slug = t.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
        const where = `/Users/demo/.orchestrator/worktrees/${slug}`;
        const next: Task = { ...t, status: 'open', branch: `task/${slug}`, codeBranch: `task/${slug}`, worktreePath: where, codeWorktreePath: where };
        this.emit({ type: 'task', task: next });
        return next;
      }
      case 'dismiss_task': {
        const t = this.app.tasks.find((k) => k.id === body.taskId);
        if (!t) throw new Error('No such branch.');
        return this.taskLeft({ ...t, status: 'dismissed' });
      }
      case 'create_task': {
        const slug = body.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
        const project = this.app.projects.find((p) => p.id === body.projectId);
        const base = body.baseBranch ?? project?.baseBranch ?? 'main';
        const where = `/Users/demo/.orchestrator/worktrees/${slug}`;
        const task: Task = {
          id: `t-${Date.now()}`,
          projectId: body.projectId,
          name: body.name,
          status: 'open',
          baseBranch: base,
          worktreePath: where,
          branch: `task/${slug}`,
          codeBranch: `task/${slug}`,
          codeWorktreePath: where,
          coderChatId: null,
          suggestedBy: null,
          reason: null,
          log: [{ at: now, level: 'info', text: `Fetched origin; started from origin/${base}.` }],
          createdAt: now,
        };
        this.emit({ type: 'task', task });
        return task;
      }
      case 'list_repos': {
        const { projects, chats } = this.app;
        const last = (p: Project) => chats.flatMap((c) => (c.projectId === p.id && c.lastTurnAt) || []).sort().at(-1) ?? null;
        const own = projects.map((p): RepoEntry => ({ path: p.repoPath, name: p.repoPath.split('/').pop()!, lastUsedAt: last(p), projectId: p.id, before: null }));
        const gone = this.removed.map(({ project: p, chats: c }): RepoEntry => ({ path: p.repoPath, name: p.repoPath.split('/').pop()!, lastUsedAt: c.flatMap((x) => x.lastTurnAt ?? []).sort().at(-1) ?? null, projectId: null, before: { name: p.name, baseBranch: p.baseBranch } }));
        const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
        const others = ([['code/api-server', 2], ['Desktop/landing-page', 30], ['code/eval-bench', 200], ['code/dotfiles', 0], ['code/weather-cli', 0], ['Desktop/notes-app', 0]] as const)
          .map(([dir, hours]): RepoEntry => ({ path: `/Users/demo/${dir}`, name: dir.split('/').pop()!, lastUsedAt: hours ? ago(hours) : null, projectId: null, before: null }))
          .filter((r) => !projects.some((p) => p.repoPath === r.path) && !gone.some((g) => g.path === r.path));
        return [...own, ...gone, ...others].sort((a, b) => (b.lastUsedAt ?? '').localeCompare(a.lastUsedAt ?? ''));
      }
      case 'list_branches': {
        const { from } = body;
        const base = ('projectId' in from && this.app.projects.find((p) => p.id === from.projectId)?.baseBranch) || 'main';
        const names = [base, 'main', 'staging', 'develop', 'release/2.4', 'fix/login-flake', 'feature/dark-mode', 'spike/token-cache', ...(body.remote ? ['release/2.3'] : [])];
        const tasks = this.app.tasks.flatMap((t) => ('projectId' in from && t.projectId === from.projectId && t.branch) || []);
        return { branches: [...new Set([...names, ...tasks])], base, problem: null } satisfies BranchList;
      }
      case 'update_project': {
        const p = this.app.projects.find((x) => x.id === body.projectId);
        if (!p) throw new Error('No such project.');
        const project: Project = { ...p, baseBranch: body.baseBranch, setupCommand: body.setupCommand, copyFiles: body.copyFiles };
        this.emit({ type: 'project', project });
        return project;
      }
      case 'trust_project': {
        const p = this.app.projects.find((x) => x.id === body.projectId);
        if (!p) throw new Error('No such project.');
        this.emit({ type: 'project', project: { ...p, trusted: body.on ? { at: now, folder: p.repoPath } : undefined } });
        const asked = body.on ? this.app.chats.filter((c) => c.projectId === p.id && c.asksTrust) : [];
        for (const c of asked) this.updateChat(c.id, { asksTrust: undefined, screenWaits: null, step: { text: 'Starting', since: now } });
        setTimeout(() => asked.forEach((c) => this.updateChat(c.id, { step: { text: 'Thinking', since: new Date().toISOString() } })), 5000);
        return null;
      }
      case 'arrange_map':
        this.arrange(body.projectId, (p, tasks) => arrange(p, tasks, body));
        return null;
      case 'make_group':
        return this.arrange(body.projectId, (p) => makeGroup(p, `g-${Date.now()}`, body.name, body.place));
      case 'rename_group':
        this.arrange(body.projectId, (p) => renameGroup(p, body.groupId, body.name));
        return null;
      case 'remove_group':
        this.arrange(body.projectId, (p, tasks) => removeGroup(p, tasks, body.groupId));
        return null;
      case 'tidy_map':
        this.arrange(body.projectId, (p) => tidy(p, body.free));
        return null;
      case 'can_sort':
        return demoSorts(this.app, body.projectId).sorting;
      case 'sort_chats': {
        const { sorting, propose } = demoSorts(this.app, body.projectId);
        if (!sorting.can) throw new Error(sorting.says);
        return new Promise((done) => setTimeout(done, this.stepMs / 2)).then(propose);
      }
      case 'answer_question': {
        this.addTranscript(body.chatId, { type: 'question_answered', requestId: body.requestId, text: body.answers ? Object.values(body.answers).join('; ') : 'Skipped.' });
        this.addTranscript(body.chatId, { type: 'assistant_text', text: body.answers ? 'Thanks, going on with that.' : 'Going on without it.' });
        this.updateChat(body.chatId, { state: 'working', both: undefined });
        return null;
      }
      case 'go_both':
        return this.goBoth(body);
      case 'keep_one':
        return this.keepOne(body);
      case 'open_chat': {
        const account = this.app.accounts.find((a) => a.id === body.accountId);
        const model = account?.models.find((m) => m.id === body.model);
        const task = this.app.tasks.find((t) => t.id === body.taskId);
        const chat: Chat = {
          id: `c-${Date.now()}`,
          name: body.name,
          accountId: body.accountId,
          projectId: body.projectId,
          taskId: body.taskId,
          parentId: body.parentId,
          isCoder: !!body.coder,
          model: body.model,
          effort: body.effort,
          permissionMode: body.permissionMode,
          cwd: task?.worktreePath ?? this.app.projects.find((p) => p.id === body.projectId)?.repoPath ?? '',
          sessionId: null,
          state: body.firstMessage ? 'working' : 'idle',
          waitingFor: null,
          step: null,
          quietSince: null,
          card: { knows: 'nothing yet', sendMe: 'One clear question or job per message.', asksUserFirst: 'Pushing, deleting files.' },
          contextTokens: 2000,
          contextWindow: model?.contextWindow ?? null,
          lastTurnAt: body.firstMessage ? now : null,
          warmUntil: null,
          openElsewhere: false,
          limitResetsAt: null,
          unread: false,
          openReason: null,
          commands: [],
          imageInput: this.app.accounts.find((a) => a.id === body.accountId)?.provider === 'claude' ? true : null,
          createdAt: now,
          removedAt: null,
        };
        this.emit({ type: 'chat', chat });
        if (body.coder && task) this.emit({ type: 'task', task: { ...task, coderChatId: chat.id } });
        if (body.firstMessage) this.addTranscript(chat.id, { type: 'user_text', text: body.firstMessage, from: 'user' });
        return chat;
      }
      case 'continue_chat': {
        return this.demoImportOne(body.projectId, body.taskId, { accountId: body.accountId, sessionId: body.sessionId }, now);
      }
      case 'take_over_chat': {
        const c = this.chat(body.chatId) ?? this.app.removedChats.find((x) => x.id === body.chatId);
        if (!c?.found) throw new Error('No such chat, or it is one of the app already.');
        if (c.openElsewhere && !body.copy) throw new Error(`"${c.name}" is still open in a terminal window: close it there first, or go on in a copy.`);
        const own = this.app.projects.find((p) => p.id === c.projectId) ?? { ...this.app.projects[0]!, id: c.projectId, name: c.cwd.split('/').at(-1)!, repoPath: c.cwd, found: true };
        const chat: Chat = { ...c, found: null, closedAt: null, leftAt: null, openElsewhere: false, state: 'idle', step: null };
        if (own.found) this.emit({ type: 'project', project: { ...own, found: false } });
        this.emit({ type: 'chat', chat });
        return { chat, said: own.found ? `${own.name} is a project of yours now.` : null } satisfies TakenOver;
      }
      case 'import_chats': {
        const imported: Chat[] = [];
        const failed: ImportChatFailure[] = [];
        for (const item of body.items) {
          try {
            imported.push(this.demoImportOne(body.projectId, body.taskId, item, now));
          } catch (err) {
            failed.push({
              accountId: item.accountId,
              sessionId: item.sessionId,
              title: item.name?.trim() || item.sessionId,
              error: err instanceof Error ? err.message : String(err),
            });
          }
        }
        return { imported, failed } satisfies ImportChatsResult;
      }
      case 'set_own_screen':
        this.emit({ type: 'own_screen', provider: body.provider, on: body.on });
        return null;
      case 'set_night_mode':
        this.emit({ type: 'night_mode', night: { since: body.on ? now : null, asks: 0, let: this.app.night?.let ?? [] } });
        for (const c of body.on ? this.app.chats : []) {
          const held = (c.openRequests ?? []).filter((r) => /^pair-(?:go-on|agents)-/.test(r.requestId));
          if (!held.length) continue;
          for (const { requestId } of held) this.addTranscript(c.id, { type: 'permission_closed', requestId, by: 'night' });
          this.emit({ type: 'chat', chat: { ...c, state: 'working', openRequests: c.openRequests!.filter((r) => !held.includes(r)) } });
        }
        return null;
      case 'set_loop_brake':
        this.emit({ type: 'loop_brake', on: body.on });
        return null;
      case 'set_open_with':
        this.emit({ type: 'open_with', openWith: { ...this.app.openWith!, [body.kind]: body.program } });
        return null;
      case 'set_show_open_chats':
        this.emit({ type: 'show_open_chats', on: body.on });
        return null;
      case 'open_screen':
        queueMicrotask(() => this.emit({ type: 'screen', chatId: body.chatId, data: this.data.screens?.[body.chatId]?.(80, 24) ?? 'This is the demo: no CLI runs here.', start: { cols: 80, rows: 24 } }));
        return null;
      case 'close_screen':
      case 'type_screen':
        return null;
      case 'resize_screen': {
        const drawn = this.data.screens?.[body.chatId]?.(body.cols, body.rows);
        if (drawn) {
          queueMicrotask(() => {
            this.emit({ type: 'screen', chatId: body.chatId, data: '', size: { cols: body.cols, rows: body.rows } });
            this.emit({ type: 'screen', chatId: body.chatId, data: drawn });
          });
        }
        return null;
      }
      case 'set_rules':
        this.emit({ type: 'rules', rules: body.rules });
        return null;
      case 'rename_account': {
        const a = this.app.accounts.find((x) => x.id === body.accountId);
        if (!a) throw new Error(`No account ${body.accountId}`);
        const account = {
          ...a,
          name: body.name.trim(),
          look: body.look,
          ...(a.provider === 'gemini' && a.configDir && typeof body.shareSettings === 'boolean' ? { shareSettings: body.shareSettings } : {}),
          ...(a.provider === 'local' && body.local ? { local: body.local } : {}),
        };
        this.emit({ type: 'account', account });
        return account;
      }
      case 'probe_local_url':
        return {
          reachable: true,
          models: [
            { id: 'qwen3.5:4b', label: 'qwen3.5:4b', efforts: [], contextWindow: 65_536, sizeBytes: 2_800_000_000 },
            { id: 'lfm3:1.7b', label: 'lfm3:1.7b', efforts: [], contextWindow: 65_536, sizeBytes: 1_100_000_000 },
          ],
          loadedModels: [{ name: 'qwen3.5:4b', contextLength: 65_536 }],
          error: null,
        };
      case 'start_fresh_chat': {
        const c = this.app.chats.find((x) => x.id === body.chatId);
        if (!c) throw new Error(`No chat ${body.chatId}`);
        const chat = { ...c, contextTokens: null };
        this.emit({ type: 'chat', chat });
        return chat;
      }
      case 'add_account': {
        const name = body.name.trim();
        if (!name || name.length > 60) throw new Error('An account needs a name of 1 to 60 characters.');
        if (this.app.accounts.some((a) => a.name.toLowerCase() === name.toLowerCase())) {
          throw new Error(`Another account is already called "${name}".`);
        }
        if (body.provider === 'local') {
          const dir = `/Users/demo/.claude-local-${localAccountSlug(name)}`;
          const account: Account = {
            id: `acc-${Date.now()}`,
            name,
            provider: 'local',
            configDir: dir,
            look: { color: 'teal', icon: 'server' },
            installed: true,
            signedIn: null,
            plan: body.local?.kind === 'server' ? 'Server' : 'Ollama',
            email: null,
            orgName: null,
            loginExpiresAt: null,
            local: body.local ?? null,
            localStatus: { reachable: true, loadedModels: [], activeTurns: 0, queuedTurns: 0 },
            models: [{ id: body.local?.defaultModel || 'qwen3.5:4b', label: body.local?.defaultModel || 'qwen3.5:4b', efforts: [], contextWindow: body.local?.contextWindow ?? 65_536 }],
            cliVersion: '2.1.353',
            testedVersion: true,
          };
          this.emit({ type: 'account', account });
          return account;
        }
        const removed = this.app.removedAccounts ?? [];
        const isGemini = body.provider === 'gemini';
        const defaultWord = isGemini ? 'gemini' : 'claude';
        const removedDefault = removed.find(
          (r) => r.provider === body.provider && r.configDir === null && (name.toLowerCase() === defaultWord || r.name.toLowerCase() === name.toLowerCase()),
        );
        if (removedDefault) return this.restoreDemoAccount(removedDefault, name, body.signIn);
        const folderSlug = isGemini ? geminiAccountSlug(name) : claudeAccountSlug(name);
        const prefix = isGemini ? '.gemini-' : '.claude-';
        const dir = `/Users/demo/${prefix}${folderSlug}`;
        if (this.app.accounts.some((a) => a.provider === body.provider && a.configDir === dir)) {
          throw new Error(`Another account already uses ~/${prefix}${folderSlug}.`);
        }
        const removedSame = removed.find(
          (r) => r.provider === body.provider && r.configDir?.replace(/^~(?=\/)/, '/Users/demo').toLowerCase() === dir.toLowerCase(),
        );
        if (removedSame) return this.restoreDemoAccount(removedSame, name, body.signIn);
        const templateModels = this.app.accounts.find((a) => a.provider === body.provider)?.models ?? [];
        const usedColors = new Set(this.app.accounts.map((a) => a.look.color));
        const palette: Account['look']['color'][] = isGemini
          ? ['teal', 'purple', 'orange', 'blue', 'green', 'gray']
          : ['purple', 'teal', 'orange', 'blue', 'green', 'gray'];
        const color = palette.find((c) => !usedColors.has(c)) ?? (isGemini ? 'teal' : 'purple');
        const account: Account = {
          id: `acc-${Date.now()}`,
          name,
          provider: body.provider,
          configDir: dir,
          look: { color, icon: isGemini ? 'diamond' : 'circle' },
          installed: true,
          signedIn: false,
          plan: null,
          email: null,
          orgName: null,
          loginExpiresAt: null,
          auth: null,
          ...(isGemini ? { shareSettings: body.shareSettings } : {}),
          models: [],
          cliVersion: isGemini ? '1.6.1' : '2.1.353',
          testedVersion: true,
        };
        this.emit({ type: 'account', account });
        if (body.signIn) return this.startDemoSignIn(account, templateModels);
        return account;
      }
      case 'restore_account': {
        const r = (this.app.removedAccounts ?? []).find((x) => x.id === body.accountId);
        if (!r) throw new Error(`No removed account ${body.accountId}`);
        return this.restoreDemoAccount(r, r.name, false);
      }
      case 'sign_in_account': {
        const a = this.app.accounts.find((x) => x.id === body.accountId);
        if (!a) throw new Error(`No account ${body.accountId}`);
        if (a.auth) throw new Error(`${a.name} is already ${a.auth.kind === 'signing_in' ? 'signing in' : 'signing out'}.`);
        const template = this.app.accounts.find((x) => x.provider === a.provider && x.models.length > 0)?.models ?? a.models;
        return this.startDemoSignIn(a, template);
      }
      case 'cancel_account_auth': {
        const t = this.authTimers.get(body.accountId);
        if (t) {
          clearTimeout(t);
          this.authTimers.delete(body.accountId);
        }
        const a = this.app.accounts.find((x) => x.id === body.accountId);
        if (a?.auth?.kind === 'signing_in') {
          this.emit({ type: 'account', account: { ...a, auth: null } });
          this.emit({ type: 'account_auth_done', accountId: a.id, kind: 'sign_in', ok: false, message: 'Sign-in cancelled.' });
        }
        return null;
      }
      case 'sign_out_account': {
        const a = this.app.accounts.find((x) => x.id === body.accountId);
        if (!a) throw new Error(`No account ${body.accountId}`);
        if (a.auth) throw new Error(`${a.name} is already ${a.auth.kind === 'signing_in' ? 'signing in' : 'signing out'}.`);
        const running = this.app.chats.filter((c) => c.accountId === a.id && (isRunning(c) || !!c.runs));
        if (running.length && !body.stopRunning) {
          throw new Error(`Cannot sign out of ${a.name} while chats are running: ${running.map((c) => c.name).join(', ')}.`);
        }
        for (const c of running) this.updateChat(c.id, { state: 'stopped', waitingFor: null, runs: null });
        const out: Account = { ...a, signedIn: false, plan: null, email: null, orgName: null, loginExpiresAt: null, auth: null, models: [] };
        this.emit({ type: 'account', account: out });
        this.emit({ type: 'account_auth_done', accountId: a.id, kind: 'sign_out', ok: true, message: `Signed out of ${a.name}.` });
        return out;
      }
      case 'remove_account': {
        const a = this.app.accounts.find((x) => x.id === body.accountId);
        if (!a) throw new Error(`No account ${body.accountId}`);
        if (a.auth) throw new Error(`${a.name} is signing in: cancel it first.`);
        const live = this.app.chats.filter((c) => {
          if (c.accountId !== a.id) return false;
          const t = c.taskId ? this.app.tasks.find((x) => x.id === c.taskId) : undefined;
          return !t || t.status !== 'done';
        });
        if (live.length) throw new Error(`Stop and remove its ${live.length} ${live.length === 1 ? 'chat' : 'chats'} first, or sign out instead.`);
        const removed: RemovedAccount = { id: a.id, name: a.name, provider: a.provider, configDir: a.configDir, look: a.look, removedAt: now };
        this.emit({ type: 'account_removed', accountId: a.id, account: removed });
        return null;
      }
      case 'open_auth_screen': {
        const a = this.app.accounts.find((x) => x.id === body.accountId);
        const line = a?.provider === 'gemini' ? 'Opening your browser to sign in with Google...\r\n' : 'Opening browser to sign in…\r\n';
        queueMicrotask(() =>
          this.emit({
            type: 'auth_screen',
            accountId: body.accountId,
            data: `This is the demo: no CLI runs here.\r\n${line}`,
            start: { cols: 80, rows: 16 },
          }),
        );
        return null;
      }
      case 'close_auth_screen':
      case 'type_auth_screen':
      case 'resize_auth_screen':
        return null;
      case 'get_transcript':
        return (this.state.transcripts[body.chatId] ?? []).filter((e) => e.seq > body.afterSeq);
      case 'get_transcript_part': // the window has all of it from the start
        return { events: this.state.transcripts[body.chatId] ?? [], lead: [], asked: 0 };
      case 'get_trail':
        return demoTrail(this.state, body.of, body);
      case 'get_day':
        return demoDay(this.state.app!, body.projectId, body.since);
      case 'write_record':
        if (body.folder !== null && !body.look) throw new Error('This is the demo: it writes no files.');
        return { files: [], orders: 0, apart: [], synced: null };
      case 'search_chats': {
        const words = wordsOf(body.text);
        const found = new Findings();
        if (!words.some((w) => w.length > 2)) return { chats: [], more: false, unread: 0 };
        for (const e of Object.values(this.state.transcripts).flat()) {
          const line = lineOf(e.item);
          if (line) found.add(e.chatId, e.seq, e.at, line, words);
        }
        return { ...found.list(), unread: 0 };
      }
      case 'who_heard': {
        const all = demoHeard(this.state, body.of);
        const { looksMs } = this.data;
        if (!looksMs) return all;
        if (body.whole) return new Promise((r) => setTimeout(() => r(all), looksMs));
        return { ...all, chats: all.chats.slice(0, 3), work: [], looked: { chats: 9, lines: 2_100, left: 32 }, whole: false };
      }
      case 'tell_heard': {
        const { told, send } = demoTell(this.state, body.of, body.text, body.to);
        for (const { chatId, message, started } of send) {
          this.emit({ type: 'message', message });
          if (message.status === 'queued') continue;
          this.addTranscript(chatId, { type: 'user_text', text: message.text, from: 'user', messageId: message.id });
          if (started) this.updateChat(chatId, { state: 'working', unread: false });
        }
        return told;
      }
      case 'get_messages': {
        if (this.olderGiven) return [];
        this.olderGiven = true;
        return this.data.older.slice(-body.limit);
      }
      case 'list_existing_chats': {
        const accountIds = body.accountId ? [body.accountId] : this.app.accounts.map((a) => a.id);
        const projectOf = (cwd: string) => this.app.projects.find((p) => cwd === p.repoPath || cwd.startsWith(p.repoPath + '/'))?.id ?? null;
        const rows: ExistingChat[] = [];
        for (const aid of accountIds) {
          for (const c of this.app.removedChats.filter((x) => x.accountId === aid && x.sessionId)) {
            rows.push({
              accountId: c.accountId,
              sessionId: c.sessionId!,
              cwd: c.cwd,
              title: c.name,
              model: c.model,
              lastUsedAt: c.lastTurnAt ?? c.createdAt,
              openElsewhere: false,
              inAppChat: null,
              removedProject: c.removedAt ? null : (this.removed.find((r) => r.project.id === c.projectId)?.project.name ?? null),
              removedChat: c.removedAt ? c.name : null,
              projectId: projectOf(c.cwd),
            });
          }
          for (const e of this.data.existing[aid] ?? []) {
            const holder = this.app.chats.find((c) => c.accountId === aid && c.sessionId === e.sessionId);
            rows.push({ ...e, inAppChat: holder?.name ?? null, removedProject: null, removedChat: null, projectId: e.projectId ?? projectOf(e.cwd) });
          }
        }
        return rows.sort((a, b) => b.lastUsedAt.localeCompare(a.lastUsedAt));
      }
      case 'remove_project': {
        const { app } = this;
        const project = app.projects.find((p) => p.id === body.projectId);
        if (!project) throw new Error('No such project.');
        const own = <T extends { projectId: Id }>(list: T[]) => list.filter((x) => x.projectId === project.id);
        this.removed.push({ project, tasks: own(app.tasks), chats: own(app.chats).map((c) => ({ ...c, state: 'stopped', waitingFor: null })) });
        this.emit({ type: 'snapshot', state: withoutProject(app, project.id) });
        return null;
      }
      case 'create_project': {
        const at = this.removed.findIndex((r) => r.project.repoPath === body.repoPath);
        const [back] = at < 0 ? [] : this.removed.splice(at, 1);
        if (back) {
          const { app } = this;
          const project = { ...back.project, name: body.name.trim(), baseBranch: body.baseBranch };
          const ids = new Set(back.chats.map((c) => c.id));
          this.emit({
            type: 'snapshot',
            state: {
              ...app,
              projects: [...app.projects, project],
              tasks: [...app.tasks, ...back.tasks],
              chats: [...app.chats, ...back.chats],
              removedChats: app.removedChats.filter((c) => !ids.has(c.id)),
            },
          });
          return project;
        }
        const project: Project = {
          id: `p-${Date.now()}`,
          name: body.name.trim(),
          repoPath: body.repoPath,
          baseBranch: body.baseBranch,
          setupCommand: null,
          copyFiles: [],
        };
        this.emit({ type: 'project', project });
        return project;
      }
      case 'mark_setup_opened': {
        const cur = this.demoSetup();
        const setup: SetupState = { ...cur, openedAt: cur.openedAt ?? now };
        this.emit({ type: 'setup', setup });
        return setup;
      }
      case 'complete_setup': {
        const cur = this.demoSetup();
        const setup: SetupState = { ...cur, completedAt: now, openedAt: cur.openedAt ?? now };
        this.emit({ type: 'setup', setup });
        return setup;
      }
      case 'set_chats_cross_account': {
        const cur = this.demoSetup();
        const setup: SetupState = { ...cur, chatsCrossAccount: body.on };
        this.emit({ type: 'setup', setup });
        return setup;
      }
      case 'plan_sharing':
        return this.demoPlanSharing(body.targets, body.chatsCrossAccount);
      case 'apply_sharing':
        return this.demoApplySharing(body.plans, body.chatsCrossAccount, body.completeSetup, now);
      default: {
        const type = String((body as { type?: unknown }).type ?? '');
        throw new Error(`Unknown command "${type}".`);
      }
    }
  }

  private demoImportOne(projectId: Id, taskId: Id | null, item: ImportChatItem, now: string): Chat {
    const back = this.app.removedChats.find((c) => c.removedAt && c.accountId === item.accountId && c.sessionId === item.sessionId);
    if (back) {
      const chat: Chat = { ...back, projectId, taskId, parentId: null, isCoder: false, openReason: null, state: 'idle', removedAt: null };
      this.emit({ type: 'chat', chat });
      return chat;
    }
    const ex = this.data.existing[item.accountId]?.find((e) => e.sessionId === item.sessionId);
    if (!ex) throw new Error('That chat is no longer on this Mac.');
    const account = this.app.accounts.find((a) => a.id === item.accountId);
    const model = account?.models.find((m) => m.id === ex.model) ?? account?.models[0];
    const task = taskId ? this.app.tasks.find((t) => t.id === taskId) : undefined;
    const isCoder = !!(item.coder && task && !task.coderChatId);
    const targetCwd = task?.worktreePath ?? ex.cwd;
    const relocated = !!task?.worktreePath && task.worktreePath !== ex.cwd;
    const copied = relocated || (account?.provider === 'claude' && ex.openElsewhere && !!item.forkOpen);
    const chat: Chat = {
      id: `c-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: item.name?.trim() || (ex.title.length > 32 ? `${ex.title.slice(0, 31)}…` : ex.title),
      accountId: item.accountId,
      projectId,
      taskId,
      parentId: null,
      isCoder,
      model: model?.id ?? '',
      effort: model?.efforts.includes('high') ? 'high' : null,
      permissionMode: 'auto',
      cwd: targetCwd,
      sessionId: copied ? null : ex.sessionId,
      ...(copied ? { importedFrom: { accountId: item.accountId, sessionId: ex.sessionId } } : {}),
      state: 'idle',
      waitingFor: null,
      step: null,
      quietSince: null,
      card: { knows: item.knows?.trim() || `An earlier chat: ${ex.title}`, sendMe: '', asksUserFirst: '' },
      contextTokens: 64_000,
      contextWindow: model?.contextWindow ?? null,
      lastTurnAt: ex.lastUsedAt,
      warmUntil: null,
      openElsewhere: copied ? false : ex.openElsewhere,
      limitResetsAt: null,
      unread: false,
      openReason: null,
      commands: [],
      imageInput: account?.provider === 'claude' ? true : null,
      createdAt: now,
      removedAt: null,
    };
    this.emit({ type: 'chat', chat });
    if (isCoder && task) this.emit({ type: 'task', task: { ...task, coderChatId: chat.id } });
    this.addTranscript(chat.id, { type: 'user_text', text: ex.title, from: 'user' });
    this.addTranscript(chat.id, { type: 'assistant_text', text: `Imported earlier notes from "${ex.title}".` });
    return chat;
  }

  private demoSetup(): SetupState {
    const cur = this.app.setup;
    const accounts: Record<Id, AccountSharingState> = { ...(cur?.accounts ?? {}) };
    for (const a of this.app.accounts) {
      if (!accounts[a.id]) {
        const isLocal = a.provider === 'local';
        const isSecondary = !isLocal && a.configDir !== null;
        accounts[a.id] = {
          accountId: a.id,
          isSecondary,
          folder: a.configDir ?? (isLocal ? '~/.claude-local' : a.provider === 'claude' ? '~/.claude' : '~/.gemini'),
          primaryFolder: isLocal ? '' : a.provider === 'claude' ? '~/.claude' : '~/.gemini',
          settings: { on: false, linkedAlready: false },
          tools: { on: false, linkedAlready: false },
          sessions: { on: false, linkedAlready: false },
          separate: false,
          group: 'default',
          decidedAt: null,
          unansweredCapabilities: [],
          needsReview: false,
          hasPreShare: false,
        };
      }
    }
    return {
      completedAt: cur?.completedAt ?? null,
      openedAt: cur?.openedAt ?? null,
      chatsCrossAccount: cur?.chatsCrossAccount ?? true,
      accounts,
    };
  }

  private demoPlanSharing(targets: SharingPlanTarget[], chatsCrossAccount?: boolean): SharingPlan[] {
    const setup = this.demoSetup();
    const cross = chatsCrossAccount ?? setup.chatsCrossAccount;
    return targets.map((t) => {
      const existing = t.accountId ? this.app.accounts.find((a) => a.id === t.accountId) ?? null : null;
      const provider = existing ? existing.provider : t.newAccount!.provider;
      const name = existing ? existing.name : t.newAccount!.name.trim();
      const isNew = !existing;
      const folder = existing
        ? (setup.accounts[existing.id]?.folder ?? existing.configDir ?? (provider === 'claude' ? '~/.claude' : '~/.gemini'))
        : provider === 'gemini'
          ? `~/.gemini-${geminiAccountSlug(name)}`
          : `~/.claude-${claudeAccountSlug(name)}`;
      const isSecondary = provider !== 'local' && (isNew || existing!.configDir !== null);
      const prev = existing ? setup.accounts[existing.id] : undefined;
      const separate = t.choices.separate === true;
      const settings = !separate && provider !== 'local' && t.choices.settings;
      const tools = !separate && provider !== 'local' && t.choices.tools;
      const sessions = !separate && provider === 'claude' && t.choices.sessions;
      const ops: SharingPlanOp[] = [];
      const primary = provider === 'claude' ? '~/.claude' : '~/.gemini';

      if (isNew) ops.push({ kind: 'create_dir', path: folder, label: `Create folder ${folder}` });
      if (isSecondary && provider === 'claude') {
        if (settings && !prev?.settings.on) {
          if (!isNew) {
            ops.push({ kind: 'set_aside', from: `${folder}/settings.json`, to: `${folder}/settings.json.pre-share`, item: 'settings.json', capability: 'settings', label: `Set aside ${folder}/settings.json to ${folder}/settings.json.pre-share` });
          }
          ops.push({ kind: 'link', path: `${folder}/settings.json`, target: `${primary}/settings.json`, item: 'settings.json', capability: 'settings', label: `Link ${folder}/settings.json to ${primary}/settings.json` });
          ops.push({ kind: 'link', path: `${folder}/CLAUDE.md`, target: `${primary}/CLAUDE.md`, item: 'CLAUDE.md', capability: 'settings', label: `Link ${folder}/CLAUDE.md to ${primary}/CLAUDE.md` });
        } else if (!settings && prev?.settings.on) {
          ops.push({ kind: 'unlink', path: `${folder}/settings.json`, target: `${primary}/settings.json`, item: 'settings.json', capability: 'settings', unclaimed: prev.settings.linkedAlready, label: prev.settings.linkedAlready ? `Remove link ${folder}/settings.json (linked already)` : `Remove link ${folder}/settings.json` });
          if (prev.hasPreShare) {
            ops.push({ kind: 'restore', from: `${folder}/settings.json.pre-share`, to: `${folder}/settings.json`, item: 'settings.json', capability: 'settings', label: `Restore ${folder}/settings.json.pre-share to ${folder}/settings.json` });
          }
        }
        if (tools && !prev?.tools.on) {
          ops.push({ kind: 'link', path: `${folder}/skills`, target: `${primary}/skills`, item: 'skills', capability: 'tools', label: `Link ${folder}/skills to ${primary}/skills` });
          ops.push({ kind: 'link', path: `${folder}/plugins`, target: `${primary}/plugins`, item: 'plugins', capability: 'tools', label: `Link ${folder}/plugins to ${primary}/plugins` });
        } else if (!tools && prev?.tools.on) {
          ops.push({ kind: 'unlink', path: `${folder}/skills`, target: `${primary}/skills`, item: 'skills', capability: 'tools', unclaimed: prev.tools.linkedAlready, label: `Remove link ${folder}/skills` });
        }
        if (sessions && !prev?.sessions.on) {
          ops.push({ kind: 'link', path: `${folder}/sessions`, target: `${primary}/sessions`, item: 'sessions', capability: 'sessions', label: `Link ${folder}/sessions to ${primary}/sessions` });
        } else if (!sessions && prev?.sessions.on) {
          ops.push({ kind: 'unlink', path: `${folder}/sessions`, target: `${primary}/sessions`, item: 'sessions', capability: 'sessions', unclaimed: prev.sessions.linkedAlready, label: prev.sessions.linkedAlready ? `Remove link ${folder}/sessions (linked already)` : `Remove link ${folder}/sessions` });
        }
      }
      const rule = prev?.otherChats;
      if (provider === 'claude' && rule?.status === 'own' && t.choices.otherChats !== undefined && t.choices.otherChats !== rule.on) {
        const on = t.choices.otherChats;
        ops.push({
          kind: 'rule_block',
          path: rule.file,
          on,
          capability: 'otherChats',
          text: OTHER_CHATS_RULE_BLOCK,
          label: on ? `Add the "My other chats" rule to ${rule.file}` : `Remove the "My other chats" rule from ${rule.file} (only its marked lines)`,
        });
      }
      if (isSecondary && provider === 'gemini') {
        if (isNew) {
          ops.push({ kind: 'write', path: `${folder}/.zshenv`, key: '.zshenv', capability: 'always', label: `Write ${folder}/.zshenv` });
        }
        if (settings && !prev?.settings.on) {
          ops.push({ kind: 'sync_settings', path: `${folder}/.gemini/antigravity-cli/settings.json`, capability: 'settings', label: `Sync rules (including allow rules) in ${folder}/.gemini/antigravity-cli/settings.json` });
          ops.push({ kind: 'write', path: `${folder}/.gemini/config/AGENTS.md`, key: 'AGENTS.md', capability: 'settings', label: `Write ${folder}/.gemini/config/AGENTS.md from ${primary}/config/AGENTS.md` });
        } else if (!settings && prev?.settings.on) {
          ops.push({ kind: 'sync_settings', path: `${folder}/.gemini/antigravity-cli/settings.json`, capability: 'settings', label: `Remove shared allow rules from ${folder}/.gemini/antigravity-cli/settings.json` });
          ops.push({ kind: 'remove', path: `${folder}/.gemini/config/AGENTS.md`, key: 'AGENTS.md', capability: 'settings', label: `Remove managed ${folder}/.gemini/config/AGENTS.md` });
        }
        if (tools && !prev?.tools.on) {
          ops.push({ kind: 'write', path: `${folder}/.gemini/config/mcp_config.json`, key: 'mcp_config.json', capability: 'tools', label: `Write ${folder}/.gemini/config/mcp_config.json from ${primary}/config/mcp_config.json` });
          ops.push({ kind: 'link', path: `${folder}/.gemini/config/skills`, target: `${primary}/config/skills`, item: 'config/skills', capability: 'tools', label: `Link ${folder}/.gemini/config/skills to ${primary}/config/skills` });
        } else if (!tools && prev?.tools.on) {
          ops.push({ kind: 'remove', path: `${folder}/.gemini/config/mcp_config.json`, key: 'mcp_config.json', capability: 'tools', label: `Remove managed ${folder}/.gemini/config/mcp_config.json` });
          ops.push({ kind: 'unlink', path: `${folder}/.gemini/config/skills`, target: `${primary}/config/skills`, item: 'config/skills', capability: 'tools', unclaimed: prev.tools.linkedAlready, label: `Remove link ${folder}/.gemini/config/skills` });
        }
      }

      const prevSeparate = prev?.separate === true;
      const appHandover = this.app.rules.find((r) => r.scope.level === 'app')?.handover;
      const prevHandover = !!existing && !!appHandover && appHandover.mode !== 'off' && appHandover.accounts.includes(existing.id);
      const ruleNotes: string[] = [];
      if (separate !== prevSeparate) {
        ruleNotes.push(
          separate
            ? provider === 'local'
              ? 'Keep separate: messages, opening chats, moving chats and the small-jobs rule are walled off from other accounts.'
              : 'Keep separate: files, messages, opening chats and handover are walled off from other accounts.'
            : 'Keep separate: off (account can talk to other non-separate accounts).',
        );
      }
      if (chatsCrossAccount !== undefined && cross !== setup.chatsCrossAccount) {
        ruleNotes.push(cross ? 'Chats talking across accounts: on for the whole app.' : 'Chats talking across accounts: off for the whole app.');
      }
      if (provider !== 'local' && t.choices.handover !== undefined) {
        const nextHandover = separate ? false : t.choices.handover;
        if (nextHandover !== prevHandover) {
          if (nextHandover) ruleNotes.push('Move chats at a limit: included in automatic handover.');
          else if (!separate) ruleNotes.push('Move chats at a limit: excluded from automatic handover.');
        }
      }
      if (isSecondary && provider === 'gemini') {
        ruleNotes.push('Before each chat the safety rules, hooks, .zshenv and .gitconfig are brought up to date from ~/.gemini.');
      }

      return {
        accountId: existing?.id ?? null,
        accountName: name,
        provider,
        configDir: isSecondary ? folder : null,
        folder,
        isNew,
        choices: {
          settings,
          tools,
          sessions,
          separate,
          handover: separate ? false : t.choices.handover,
          ...(t.choices.otherChats !== undefined ? { otherChats: t.choices.otherChats } : {}),
        },
        fingerprint: `demo-${existing?.id ?? name}-${ops.length}`,
        ops,
        warnings: [],
        ruleNotes,
      };
    });
  }

  private demoApplySharing(
    plans: { target: SharingPlanTarget; fingerprint: string }[],
    chatsCrossAccount: boolean | undefined,
    completeSetup: boolean | undefined,
    now: string,
  ): ApplySharingResult {
    const fresh = this.demoPlanSharing(plans.map((p) => p.target), chatsCrossAccount);
    const cur = this.demoSetup();
    const accounts: Record<Id, AccountSharingState> = { ...cur.accounts };
    for (let i = 0; i < plans.length; i++) {
      const target = plans[i]!.target;
      const plan = fresh[i]!;
      let id = target.accountId;
      if (!id && target.newAccount) {
        id = `acc-${Date.now()}-${i}`;
        const acc: Account = {
          id,
          name: target.newAccount.name.trim(),
          provider: target.newAccount.provider,
          configDir: plan.folder,
          look: target.newAccount.provider === 'gemini' ? { color: 'teal', icon: 'diamond' } : { color: 'purple', icon: 'circle' },
          installed: true,
          signedIn: false,
          plan: null,
          email: null,
          orgName: null,
          loginExpiresAt: null,
          models: [],
          cliVersion: null,
          testedVersion: null,
        };
        this.emit({ type: 'account', account: acc });
      }
      if (!id) continue;
      const prev = accounts[id];
      const separate = plan.choices.separate;
      accounts[id] = {
        accountId: id,
        isSecondary: plan.configDir !== null,
        folder: plan.folder,
        primaryFolder: plan.provider === 'claude' ? '~/.claude' : '~/.gemini',
        settings: { on: !separate && plan.choices.settings, linkedAlready: false },
        tools: { on: !separate && plan.choices.tools, linkedAlready: false },
        sessions: { on: !separate && plan.provider === 'claude' && plan.choices.sessions, linkedAlready: false },
        ...(prev?.otherChats
          ? { otherChats: { ...prev.otherChats, on: prev.otherChats.status === 'own' ? plan.choices.otherChats ?? prev.otherChats.on : prev.otherChats.on } }
          : {}),
        separate,
        group: separate ? `separate:${id}` : 'default',
        decidedAt: now,
        unansweredCapabilities: [],
        needsReview: false,
        hasPreShare: plan.ops.some((o) => o.kind === 'set_aside') || (prev?.hasPreShare === true && !plan.ops.some((o) => o.kind === 'restore')),
      };
    }
    const setup: SetupState = {
      completedAt: completeSetup ? now : cur.completedAt,
      openedAt: cur.openedAt ?? now,
      chatsCrossAccount: chatsCrossAccount ?? cur.chatsCrossAccount,
      accounts,
    };
    this.emit({ type: 'setup', setup });
    return { ok: true, plans: fresh, accounts: this.app.accounts, setup };
  }
}
