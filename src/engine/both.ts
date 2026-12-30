// Both answers of a question: the chat that asked builds the one, and a copy of it builds the other in a second task beside it, from
// the very same point. Later the user keeps one. Only his press in the window begins it (go_both).
// The order is what keeps it safe: the second folder, the files in it and the copy of the chat are made while the question is open,
// where only this file knows of them (`hides`), and then both get their answer in one stroke. Whatever fails or comes in between, an
// answer of his too, takes back all that was made. What there is to take back is written down before it is made (Making), so that the
// next start does it when the app dies on the way.
import { randomUUID } from 'node:crypto';
import { existsSync, rmSync } from 'node:fs';
import path from 'node:path';
import { answerName, toldFirst, toldTwin, KEEP_FIRST } from '../shared/both.js';
import { permissionRank } from '../shared/local.js';
import type { Account, BothWhy, Chat, ChatBoth, EngineEvent, Id, IsoTime, Message, PermissionMode, Project, RuleSet, Task, TaskPair, TranscriptItem, UserQuestion } from '../shared/protocol.js';
import { appError } from '../shared/clean.js';
import { claudeConfigRoot, encodeClaudeFolder, hasTranscript, prepareFork } from './adapters/claude-common.js';
import { CannotCopy, changedSince, headOf, sameFiles, type SameFiles } from './both-files.js';
import { plainName } from './letters.js';
import type { ForkHandoff, Store } from './store.js';
import { trusts } from './trust.js';
import { copyIntoWorktree, inside, makeWorktree, real, runSetup, unmakeWorktree } from './worktrees.js';

const START_MS = 60_000; // for the copy's CLI to begin
const QUIET_MS = 5_000;
const LOOK_MS = 50;
const GLANCE_MS = 10_000; // between two counts for a window that looks
const TWICE = ' is built twice: ';
const NAME = 40; // letters of an answer in the name of the second task
export const OF_BOTH = 'both:'; // in front of the new task's id, where the store keeps whose process a setup command is
const MAKING = 'both-making:'; // setting: what is being made (Making), by the id of the new task
const PAIR = 'both-pair:'; // setting: a pair that was made (Made), by the same id
export const CLOSED = 'Closed: the chat waits for no answer any more.'; // what stands as the answer of a question that nobody answered
export const CLOSED_THERE = 'Closed on its screen.';
export const ANSWERED = 'You answered it, so no second branch was made.';

type Step = NonNullable<ChatBoth['making']>['step'];

// Written before each thing is made, so all of it can be there or not.
interface Making {
  taskId: Id; // the new one
  copyId: Id;
  projectId: Id;
  repoPath: string;
  firstTask: Id;
  firstChat: Id;
  requestId: string;
  place?: { path: string; branch: string; start: string };
  // The copy of the session file, in the folder where the CLI keeps the sessions of the new worktree. Was: each was there before.
  // forked: the session that the CLI made of it.
  session?: { staged: string; stagedWas: boolean; dir: string; dirWas: boolean; forked?: string };
  answering?: true; // all of it is kept, and the first chat gets its answer now
  told?: true; // the user has read that it could not be taken back
}

interface Made {
  start: string; // the commit of all files at the question (both-files.ts)
  tasks: [Id, Id];
}

interface Job {
  chatId: Id;
  projectId: Id; // kept here, as the chat can be removed before all is taken back
  requestId: string;
  here: string;
  there: string;
  since: IsoTime;
  step: Step;
  copyId: Id | null;
  stop: AbortController;
  over: boolean; // both have their answer
  done: Promise<Task>;
}

// A question that is open, with what is read from the disk once when it comes.
interface Asking {
  requestId: string;
  session: boolean;
  trusted: boolean;
  folder: string; // the real path of the task's worktree
}

// What the engine says of a chat out of its memory.
export interface Around {
  account: Account | undefined;
  agents: string | null; // why its own work is not at rest
  busy: string | null; // who else is at work in the task
  cannot: { says: string; until?: string | null } | null; // its account
  refused: string | null; // the rules
}

export interface BothDeps {
  store: Store;
  home: string;
  root: string; // where the worktrees lie
  signal: AbortSignal; // the app closes
  startMs?: number;
  quietMs?: number;
  now(): IsoTime;
  log(line: string): void;
  chat(id: Id): Chat | undefined;
  task(id: Id): Task | undefined;
  known(id: Id): Task | undefined; // also one whose project left the app
  tasks(): Iterable<Task>;
  project(id: Id): Project | undefined;
  asks(chatId: Id): { requestId: string; questions: UserQuestion[] } | null; // what it asks the user first
  around(chat: Chat, task: Task | undefined): Around;
  closing(): boolean;
  trusted<T>(project: Project, run: () => Promise<T>): Promise<T>;
  inRepo<T>(project: Project, run: () => Promise<T>): Promise<T>; // with no other look of git in the repository meanwhile
  remember(id: string, pid: number | undefined, runs: () => boolean): void;
  forget(pid: number | undefined): void;
  newTask(project: Project, name: string, like: Task): Task;
  // Puts both where the chat can run, and starts its CLI without a word to it.
  startCopy(first: Chat, task: Task, copyId: Id, name: string, fork: ForkHandoff): void;
  begun(chatId: Id): boolean | 'quiet' | { failed: string };
  dropCopy(chatId: Id, taskId: Id): Promise<void>; // resolves when its CLI has ended
  sameRules(from: Id, to: Id): RuleSet | null; // gives the second task the rules that the user set for the first one alone
  setMode(copy: Chat, mode: PermissionMode): Promise<void>;
  freeName(chat: Chat, wanted: string): string;
  clock(at: IsoTime): string;
  answer(chat: Chat, requestId: string, answers: Record<string, string>, text: string): void; // as answer_question
  tell(chat: Chat, message: Message, text: string): void; // starts its turn
  arrived(chat: Chat): void; // its lines are there
  taskLog(task: Task, level: 'info' | 'warning', text: string): void;
  saveTask(task: Task): void;
  saveChat(chat: Chat): void;
  saveMessage(message: Message): void;
  emit(event: EngineEvent): void;
}

const WHY = {
  provider: 'Only a chat of Claude can be copied.',
  coder: 'This chat does not write the code of a branch.',
  parts: 'It asks more than one thing.',
  options: 'There are no two answers to choose from.',
  pair: 'This branch is one of two already.',
  trust: 'You have not trusted this project yet.',
  session: 'This chat has no session yet that could be copied.',
} as const satisfies Partial<Record<BothWhy, string>>;

const say = (err: unknown): string => {
  const [line = ''] = (err instanceof Error ? err.message : String(err)).split('\n');
  const text = line.length > 160 ? `${line.slice(0, 159)}…` : line;
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}${/[.!?…]$/.test(text) ? '' : '.'}`;
};
const breath = (): Promise<void> => new Promise((r) => setImmediate(r));

export class Both {
  private readonly asking = new Map<Id, Asking>();
  private readonly jobs = new Map<Id, Job>();
  private readonly failed = new Map<Id, { requestId: string; at: IsoTime; says: string }>();
  private readonly hidden = new Set<Id>(); // chats and tasks that are being made
  private readonly counts = new Map<Id, { run: Promise<void>; again: boolean }>();
  private readonly countedAt = new Map<Id, number>();
  private readonly closing = new Map<Id, { kept: Task; closed: Task }>(); // by each of the two
  private readonly undoing = new Set<Id>(); // what a dead engine left, on its way out
  private left: Promise<unknown> = Promise.resolve(); // the processes of that engine
  private soon = false;
  private room: NodeJS.Timeout | null = null;

  constructor(private readonly deps: BothDeps) {}

  /* ---------- when the app starts ---------- */

  // Before the engine reads its tasks and chats: what was being made when the last engine died is not among them.
  // Gives the chats that were not there yet: a process of theirs can still run.
  static forget(store: Store): Set<Id> {
    const gone = new Set<Id>();
    for (const { key, value } of store.settingsFrom(MAKING)) {
      const m = read<Making>(value);
      if (!m) continue;
      store.atomic(() => {
        if (m.answering && isAnswered(store, m.firstChat, m.requestId)) return store.dropSetting(key); // both have it: the pair is whole
        store.dropSetting(PAIR + m.taskId);
        const forked = store.handoff(m.copyId)?.fork?.forkedSessionId;
        if (forked && m.session) store.putSetting(key, JSON.stringify({ ...m, session: { ...m.session, forked } }));
        gone.add(m.copyId);
        store.forgetMade(m.copyId, m.taskId);
        for (const t of store.listTasks()) if (t.pair?.other === m.taskId) store.putTask({ ...t, pair: undefined, log: t.log.filter((l) => !l.text.includes(TWICE)) });
      });
    }
    return gone;
  }

  // left: the processes that the dead engine left are ending. No folder goes before.
  start(left: Promise<unknown>): void {
    this.left = left;
    for (const { key, value } of this.deps.store.settingsFrom(PAIR)) {
      const made = read<Made>(value);
      const [a, b] = (made?.tasks ?? []).map((id) => this.deps.known(id));
      if (made && a && b && a.pair?.other === b.id && b.pair?.other === a.id) for (const t of [a, b]) this.count(t.id);
      else this.deps.store.dropSetting(key);
    }
    for (const t of this.deps.tasks()) if (t.pair && !this.deps.store.setting(PAIR + (t.pair.made ? t.id : t.pair.other))) this.alone(t);
    this.undoLeft();
  }

  // Again when a project is trusted: before that git takes nothing back.
  private undoLeft(): void {
    for (const { key, value } of this.deps.store.settingsFrom(MAKING)) {
      const m = read<Making>(value);
      if (!m) this.deps.store.dropSetting(key);
      const project = m && this.deps.project(m.projectId);
      if (!project || !trusts(project) || this.hidden.has(m.taskId) || this.undoing.has(m.taskId)) continue;
      this.undoing.add(m.taskId);
      void this.left
        .then(() => this.deps.trusted(project, () => this.takeBack(m)))
        .catch((err: unknown) => this.deps.log(`taking back what an engine that died had begun failed: ${appError(err)}`))
        .finally(() => this.undoing.delete(m.taskId));
    }
  }

  /* ---------- can it be done ---------- */

  // Nobody outside this file hears of these: a window, another chat, the map.
  hides(id: Id | null | undefined): boolean {
    return !!id && this.hidden.has(id);
  }

  // The folder of the chat that asked, for its copy: it knows the paths of that one, and its edit tools do not write there.
  notIts({ taskId }: Chat): string[] {
    const task = taskId ? this.deps.task(taskId) : undefined;
    const first = [...this.jobs.values()].find((j) => j.copyId === task?.coderChatId && j.copyId)?.chatId;
    const folder = first ? this.deps.chat(first)?.cwd : task?.pair?.made ? this.deps.task(task.pair.other)?.worktreePath : null;
    return folder ? [...new Set([folder, real(folder)])] : [];
  }

  // All that the engine tells. While no question is open this costs a look at a map.
  hears(event: EngineEvent): void {
    if (event.type === 'live' || event.type === 'notify') return;
    if (event.type === 'transcript') {
      const { chatId, item } = event.event;
      if (item.type === 'question') setImmediate(() => this.asked(chatId)); // it is told before it is open
      else if (item.type === 'question_answered') this.closed(chatId, item);
      else if (item.type === 'turn_end') this.count(this.deps.chat(chatId)?.taskId);
      return;
    }
    if (event.type === 'project') {
      for (const [id, a] of this.asking) if (this.deps.chat(id)?.projectId === event.project.id) a.trusted = trusts(event.project);
      if (event.project.trusted) this.undoLeft();
      else for (const job of this.jobs.values()) if (job.projectId === event.project.id) job.stop.abort(new Error('The project is not trusted any more.'));
    }
    if (this.asking.size) this.lookSoon();
  }

  private asked(chatId: Id): void {
    const open = this.deps.closing() ? null : this.deps.asks(chatId);
    if (!open || this.asking.get(chatId)?.requestId === open.requestId) return;
    this.read(chatId, open.requestId);
    this.lookSoon();
  }

  // The only place that reads the disk for it: when the question comes, and at the press.
  private read(chatId: Id, requestId: string): void {
    const chat = this.deps.chat(chatId);
    const project = chat && this.deps.project(chat.projectId);
    const account = chat && this.deps.around(chat, undefined).account;
    const session = !!chat?.sessionId && account?.provider === 'claude' && hasTranscript(claudeConfigRoot(account, this.deps.home), chat.sessionId);
    this.asking.set(chatId, { requestId, session, trusted: !!project && trusts(project), folder: real(chat?.cwd ?? '') });
  }

  private closed(chatId: Id, item: Extract<TranscriptItem, { type: 'question_answered' }>): void {
    const job = this.jobs.get(chatId);
    if (job?.requestId === item.requestId && !job.over) job.stop.abort(new Error(item.text === CLOSED || item.text === CLOSED_THERE ? 'The question was closed, so no second branch was made.' : ANSWERED));
    if (this.asking.get(chatId)?.requestId !== item.requestId) return;
    this.asking.delete(chatId);
    this.failed.delete(chatId);
    const chat = this.deps.chat(chatId);
    if (chat?.both) {
      delete chat.both;
      this.show(chat);
    }
    this.asked(chatId); // another one can be open beside it
  }

  private show(chat: Chat): void {
    this.deps.emit({ type: 'chat', chat: { ...chat } });
  }

  // Not within what the engine tells now, and once however much that is.
  private lookSoon(): void {
    if (this.soon || this.deps.closing()) return;
    this.soon = true;
    setImmediate(() => {
      this.soon = false;
      if (!this.deps.closing()) this.look();
    });
  }

  private look(): void {
    let until = Infinity;
    for (const [id, a] of this.asking) {
      const chat = this.deps.chat(id);
      if (!chat) {
        this.asking.delete(id);
        continue;
      }
      const { both, room } = this.of(chat, a);
      if (room) until = Math.min(until, Date.parse(room));
      if (JSON.stringify(both) === JSON.stringify(chat.both)) continue;
      chat.both = both;
      this.show(chat);
    }
    clearTimeout(this.room ?? undefined);
    this.room = Number.isFinite(until) ? setTimeout(() => this.lookSoon(), Math.min(Math.max(until - Date.parse(this.deps.now()), 0) + 1_000, 2 ** 31 - 1)) : null;
    this.room?.unref();
  }

  private of(chat: Chat, a: Asking): { both: ChatBoth; room?: string | null } {
    const { requestId } = a;
    const job = this.jobs.get(chat.id);
    if (job) return { both: { requestId, can: true, making: { since: job.since, step: job.step } } };
    const failed = this.failed.get(chat.id);
    const after = failed?.requestId === requestId ? { failed: { at: failed.at, says: failed.says } } : {};
    const no = this.whyNot(chat, a);
    return no ? { both: { requestId, can: false, why: no.why, says: no.says, ...after }, room: no.until } : { both: { requestId, can: true, ...after } };
  }

  private whyNot(chat: Chat, a: Asking): { why: BothWhy; says: string; until?: string | null } | null {
    const plain = (why: keyof typeof WHY) => ({ why, says: WHY[why] });
    const task = chat.taskId ? this.deps.task(chat.taskId) : undefined;
    const { account, agents, busy, cannot, refused } = this.deps.around(chat, task);
    if (account?.provider !== 'claude') return plain('provider');
    if (!task || task.status !== 'open' || !chat.isCoder || task.coderChatId !== chat.id || !task.worktreePath || !task.branch) return plain('coder');
    if (chat.cwd !== task.worktreePath || (task.codeWorktreePath && task.codeWorktreePath !== task.worktreePath && task.codeWorktreePath !== a.folder)) return { why: 'coder', says: "Its code lies in another folder than the branch's." };
    const questions = this.deps.asks(chat.id)?.questions ?? [];
    if (questions.length !== 1 || questions[0]!.multiSelect) return questions.length === 1 ? { why: 'parts', says: 'More than one of its answers can be chosen.' } : plain('parts');
    if (new Set(questions[0]!.options.map((o) => o.label)).size < 2) return plain('options');
    if (task.pair) return plain('pair');
    if (!a.trusted) return plain('trust');
    if (!a.session) return plain('session');
    if (refused) return { why: 'rules', says: say(refused) };
    if (cannot) return { why: 'account', says: say(cannot.says), until: cannot.until };
    if (agents) return { why: 'agents', says: agents };
    return busy ? { why: 'busy', says: busy } : null;
  }

  /* ---------- the press ---------- */

  go(chatId: Id, requestId: string, here: string, there: string): Promise<Task> {
    const chat = this.deps.chat(chatId);
    const running = this.jobs.get(chatId);
    if (running?.requestId === requestId && running.here === here && running.there === there) return running.done; // pressed twice
    if (running) throw new Error('Both are being made already, with what you chose before.');
    const open = this.deps.asks(chatId);
    if (!chat || open?.requestId !== requestId) throw new Error('That question is not open any more.');
    this.read(chatId, requestId);
    const no = this.whyNot(chat, this.asking.get(chatId)!);
    this.lookSoon();
    if (no) throw new Error(no.says);
    if (chat.taskId && this.closing.has(chat.taskId)) throw new Error('This branch is being finished.');
    const [mine, other] = [here, there].map((label) => open.questions[0]!.options.find((o) => o.label === label));
    if (!mine || !other || mine.label === other.label) throw new Error('Choose two different answers of the question.');
    const job: Job = { chatId, projectId: chat.projectId, requestId, here, there, since: this.deps.now(), step: 'task', copyId: null, stop: new AbortController(), over: false, done: undefined as never };
    this.jobs.set(chatId, job);
    this.failed.delete(chatId);
    const project = this.deps.project(chat.projectId)!;
    // All of it under the trust that he has given now: what has begun is also taken back when he takes that one back meanwhile.
    job.done = this.deps
      .trusted(project, () => this.make(job, chat, project, open.questions[0]!))
      .finally(() => {
        this.jobs.delete(chatId);
        if (this.asking.has(chatId)) this.lookSoon();
      });
    return job.done;
  }

  private async make(job: Job, chat: Chat, project: Project, q: UserQuestion): Promise<Task> {
    const first = this.deps.task(chat.taskId!)!;
    const [mine, other] = [job.here, job.there].map((label) => q.options.find((o) => o.label === label)!) as [UserQuestion['options'][number], UserQuestion['options'][number]];
    const answer = plainName(answerName(other.label));
    const task = this.deps.newTask(project, `${first.name}: ${answer.length > NAME ? `${answer.slice(0, NAME - 1).trimEnd()}…` : answer || 'the other answer'}`, first);
    const m: Making = { taskId: task.id, copyId: '', projectId: project.id, repoPath: project.repoPath, firstTask: first.id, firstChat: chat.id, requestId: job.requestId };
    this.hidden.add(task.id);
    const { signal } = job.stop;
    let output = '';
    try {
      const head = await headOf(first.worktreePath!, signal);
      signal.throwIfAborted();
      const made = await this.deps.inRepo(project, () =>
        makeWorktree({
          repoPath: project.repoPath, projectName: project.name, taskName: task.name, baseBranch: first.baseBranch, root: this.deps.root, signal,
          start: { commit: head, name: `${first.branch} at ${head.slice(0, 7)}` },
          chose: (place) => this.write(Object.assign(m, { place: { ...place, start: head } })),
        }),
      );
      Object.assign(task, { status: 'open', worktreePath: made.path, branch: made.branch, codeBranch: made.branch, codeWorktreePath: real(made.path) });
      this.deps.taskLog(task, 'info', `Made ${made.branch} from ${made.startPoint} in ${made.path}.`);
      for (const n of await copyIntoWorktree(project.repoPath, made.path, project.copyFiles, signal)) this.deps.taskLog(task, n.level, n.text);
      output = await this.setUp(project, task, signal);
      this.steps(job, 'files');
      const at = this.deps.now();
      const files = await sameFiles(first.worktreePath!, made.path, head, project.repoPath, signal);
      this.steps(job, 'chat');
      await this.copyChat(job, m, chat, task, signal);
      await this.asStrict(chat, m.copyId, signal);
      this.steps(job, 'answer');
      return this.answerBoth(job, m, chat, first, task, q, { mine, other, files, at });
    } catch (err) {
      const why = signal.aborted ? (signal.reason as Error) : err;
      const says = say(why);
      const back = await this.takeBack(m);
      if (!signal.aborted) {
        this.deps.log(`building both answers of chat ${chat.id.slice(0, 8)} failed: ${appError(err)}`);
        this.failed.set(chat.id, { requestId: job.requestId, at: this.deps.now(), says });
        if (this.deps.task(first.id) === first && err instanceof SetupFailed) {
          this.deps.taskLog(first, 'warning', `No second branch was made for "${answer}": ${output || err.output}`);
          this.deps.saveTask(first);
        }
      }
      if (back && m.place) throw new Error(`${says} ${back}`);
      throw new Error(signal.aborted ? says : `Not made, and nothing was answered: ${says}`);
    } finally {
      this.hidden.delete(task.id);
      this.hidden.delete(m.copyId);
    }
  }

  private steps(job: Job, step: Step): void {
    job.stop.signal.throwIfAborted();
    job.step = step;
    this.lookSoon();
  }

  private write(m: Making): void {
    this.deps.store.putSetting(MAKING + m.taskId, JSON.stringify(m));
    this.deps.store.keep(); // it says how to take back what is about to be made
  }

  private async setUp(project: Project, task: Task, signal: AbortSignal): Promise<string> {
    const command = project.setupCommand?.trim();
    if (!command) return '';
    signal.throwIfAborted();
    const run = runSetup(command, task.worktreePath!);
    let runs = true;
    this.deps.remember(OF_BOTH + task.id, run.pid, () => runs);
    const end = () => void run.end('Stopped');
    signal.addEventListener('abort', end, { once: true });
    const { ok, text, how } = await run.done;
    signal.removeEventListener('abort', end);
    if (!ok || signal.aborted) await run.end('Stopped'); // with what it left running: the folder goes
    void run.gone.finally(() => {
      runs = false;
      this.deps.forget(run.pid);
    });
    signal.throwIfAborted();
    if (!ok) throw new SetupFailed(`${command.length > 24 ? `${command.slice(0, 23)}…` : command} ${how} in its folder.`, text);
    this.deps.taskLog(task, 'info', text);
    return text;
  }

  private async copyChat(job: Job, m: Making, first: Chat, task: Task, signal: AbortSignal): Promise<void> {
    const { account } = this.deps.around(first, undefined);
    const root = claudeConfigRoot(account!, this.deps.home);
    const session = first.sessionId!;
    const dir = path.join(root, 'projects', encodeClaudeFolder(real(task.worktreePath!)));
    // Its lines go with it, as it knows them too. They are written before it is there, and are nobody's when the app dies.
    const lines: { at: string; item: TranscriptItem }[] = [];
    for (let after = 0; ; await breath()) {
      signal.throwIfAborted();
      const some = this.deps.store.transcriptAfter(first.id, after, 500);
      if (!some.length) break;
      lines.push(...some.map(({ at, item }) => ({ at, item })));
      after = some.at(-1)!.seq;
    }
    m.copyId = await this.deps.store.linesAhead(lines);
    this.hidden.add(m.copyId);
    signal.throwIfAborted();
    const staged = path.join(dir, `${session}.jsonl`);
    this.write(Object.assign(m, { session: { staged, stagedWas: existsSync(staged), dir, dirWas: existsSync(dir) } }));
    const fork = prepareFork({ srcConfigRoot: root, dstConfigRoot: root, sessionId: session, srcCwd: first.cwd, dstCwd: task.worktreePath! });
    if (!fork?.stagedPath) throw new CannotCopy('Its session file could not be copied.');
    this.deps.sameRules(first.taskId!, task.id); // before its CLI starts, as they say what that one may do
    task.coderChatId = job.copyId = m.copyId;
    this.deps.startCopy(first, task, m.copyId, first.name, { sourceAccountId: account!.id, sourceSessionId: session, sourcePath: fork.sourcePath, stagedPath: fork.stagedPath });
    const until = Date.now() + (this.deps.startMs ?? START_MS);
    let quiet: number | null = null; // since when it runs and says nothing
    for (;;) {
      signal.throwIfAborted();
      const begun = this.deps.begun(m.copyId);
      if (begun === true) return;
      if (typeof begun === 'object') throw new CannotCopy(`The copy of the chat did not start: ${begun.failed}`);
      if (begun) quiet ??= Date.now();
      if (quiet !== null && Date.now() - quiet >= (this.deps.quietMs ?? QUIET_MS)) return;
      if (Date.now() > until) throw new CannotCopy('The copy of the chat did not start in time.');
      await new Promise((r) => setTimeout(r, LOOK_MS));
    }
  }

  // The copy started in the mode that the first chat had then. When the user chose a stricter one since, that one counts.
  private async asStrict(first: Chat, copyId: Id, signal: AbortSignal): Promise<void> {
    for (let copy = this.deps.chat(copyId); copy && permissionRank(copy.permissionMode) > permissionRank(first.permissionMode); copy = this.deps.chat(copyId)) {
      await this.deps.setMode(copy, first.permissionMode);
      signal.throwIfAborted();
    }
  }

  // In one stroke, with nothing awaited: here nobody can answer, stop or quit in between.
  private answerBoth(job: Job, m: Making, chat: Chat, first: Task, task: Task, q: UserQuestion, x: { mine: UserQuestion['options'][number]; other: UserQuestion['options'][number]; files: SameFiles; at: IsoTime }): Task {
    const { store } = this.deps;
    job.stop.signal.throwIfAborted();
    const copy = this.deps.chat(m.copyId);
    if (!copy || this.deps.task(first.id) !== first || first.status !== 'open' || first.pair || this.deps.asks(chat.id)?.requestId !== job.requestId) throw new Error('The question is not open any more.');
    const no = this.whyNot(chat, this.asking.get(chat.id)!); // somebody may have begun to work there meanwhile
    if (no) throw new CannotCopy(no.says);
    if (permissionRank(copy.permissionMode) > permissionRank(chat.permissionMode)) throw new CannotCopy('Its permission mode changed meanwhile.');
    this.deps.sameRules(first.id, task.id); // as they are now
    copy.name = this.deps.freeName(copy, copy.name); // another chat can have taken it, as this one was not to be seen
    const since = this.deps.now();
    const same = { question: q.question, since, changed: { files: [] } };
    const [here, there] = [x.mine, x.other];
    const { start, ...left } = x.files;
    const options = q.options.map((o) => o.label);
    const at = this.deps.clock(x.at);
    const pairs: [TaskPair, TaskPair] = [
      { ...same, other: task.id, here: here.label, there: there.label, about: { here: here.description, there: there.description }, made: false },
      { ...same, other: first.id, here: there.label, there: here.label, about: { here: there.description, there: here.description }, made: true, ...left },
    ];
    const told = toldTwin({ question: q.question, options, here: options.indexOf(there.label), there: options.indexOf(here.label), folder: task.worktreePath!, branch: task.branch!, first: first.worktreePath!, at });
    const message: Message = { id: randomUUID(), from: 'user', to: copy.id, kind: 'user', text: told, replyTo: null, reason: null, status: 'queued', byApp: true, at: since };
    // Its marks as they are now: it may have read something since the copy was made.
    for (const mark of ['readOutside', 'heardOutside'] as const) if (chat[mark]) copy[mark] = chat[mark];
    const { log } = first;
    [first.pair, task.pair] = pairs;
    this.deps.taskLog(first, 'info', `The question "${cut(q.question)}"${TWICE}"${here.label}" here, "${there.label}" in "${task.name}".`);
    this.deps.taskLog(task, 'info', `Began with the files of ${first.worktreePath}, as they were at ${at}, for the question "${cut(q.question)}": "${there.label}" is built here.`);
    try {
      store.atomic(() => {
        store.appendTranscript(copy.id, since, { type: 'question_answered', requestId: job.requestId, text: there.label });
        store.appendTranscript(copy.id, since, { type: 'note', text: `This chat is a copy of "${chat.name}" from here on. It knows all that stands above.` });
        store.putSetting(PAIR + task.id, JSON.stringify({ start, tasks: [first.id, task.id] } satisfies Made));
        store.putMessage(message);
        for (const t of [first, task]) store.putTask({ ...t, pair: { ...t.pair!, changed: undefined } });
        store.putChat(copy);
        store.arrived(copy.id);
        this.write({ ...m, answering: true });
      }, true);
      job.over = true;
      this.deps.answer(chat, job.requestId, { [q.question]: `${here.label}\n\n${toldFirst(options.indexOf(there.label))}` }, here.label);
    } catch (err) {
      // On a full disk its CLI can have the answer all the same: then it is done.
      if (!job.over || this.deps.asks(chat.id)?.requestId === job.requestId) {
        job.over = false;
        delete first.pair;
        first.log = log;
        this.deps.saveTask(first);
        throw err;
      }
      this.deps.log(`keeping the answer of a question failed: ${appError(err)}`);
    }
    // From here on it is done, and nothing takes it back.
    this.hidden.delete(task.id);
    this.hidden.delete(copy.id);
    try {
      store.dropSetting(MAKING + task.id);
      const rules = store.listRules().find((r) => r.scope.level === 'task' && r.scope.taskId === task.id);
      if (rules) this.deps.emit({ type: 'rules', rules });
      this.deps.saveTask(task);
      this.deps.saveTask(first);
      this.deps.arrived(copy);
      this.deps.saveChat(copy);
      this.deps.saveMessage(message);
      this.deps.tell(copy, message, `[From the app] ${told}`);
    } catch (err) {
      this.deps.log(`giving the copy of a chat its answer failed: ${appError(err)}`); // its message is kept, and goes with the next one
    }
    return { ...task };
  }

  // Undoes it, or names what stays: to the user once, with its path. The next start tries again.
  private async takeBack(m: Making): Promise<string | null> {
    try {
      await this.undo(m);
      return null;
    } catch (err) {
      this.deps.log(`taking back a second task failed: ${appError(err)}`);
      const says = `The folder ${m.place?.path ?? 'of the second branch'} could not be taken back (${say(err).replace(/\.$/, '')}). The app tries again when it starts.`;
      const first = this.deps.known(m.firstTask);
      if (!m.told && m.place && first) {
        this.write(Object.assign(m, { told: true }));
        this.deps.taskLog(first, 'warning', says);
        this.deps.saveTask(first);
      }
      return says;
    }
  }

  // The project leaves the app: what is being made in it is taken back first. Null: nothing is.
  stopIn(projectId: Id): Promise<unknown> | null {
    const jobs = [...this.jobs.values()].filter((j) => j.projectId === projectId);
    for (const j of jobs) j.stop.abort(new Error('The project was removed from the app.'));
    return jobs.length ? Promise.all(jobs.map((j) => j.done.catch(() => {}))) : null;
  }

  // Takes back all that was made, in the order in which nothing writes any more where something goes.
  private async undo(m: Making): Promise<void> {
    const made = this.deps.chat(m.copyId)?.sessionId;
    if (m.copyId) await this.deps.dropCopy(m.copyId, m.taskId);
    if (m.session) {
      const { staged, stagedWas, dir, dirWas, forked = made } = m.session;
      if (!stagedWas) rmSync(staged, { force: true });
      if (forked) rmSync(path.join(dir, `${forked}.jsonl`), { force: true });
      if (!dirWas) rmSync(dir, { recursive: true, force: true }); // of a folder that was never there before
    }
    if (m.place) await unmakeWorktree(m.repoPath, m.place);
    this.deps.store.dropSetting(PAIR + m.taskId);
    this.deps.store.dropSetting(MAKING + m.taskId);
  }

  /* ---------- the pair ---------- */

  // The one gate of all that brings one of two into the base or to the remote.
  assertAlone(task: Task): void {
    if (task.pair) throw new Error(KEEP_FIRST);
  }

  // Until he has kept one, nobody brings either of them out, whatever the rules allow. The new one from its first moment.
  oneOfTwo(taskId: Id): boolean {
    return this.hides(taskId) || !!this.deps.task(taskId)?.pair;
  }

  // One lock for the two: while one of them closes, neither can be closed.
  assertNoneCloses(task: Task): void {
    const closing = this.closing.get(task.id);
    if (closing) throw new Error(`"${closing.kept.name}" is being kept, and "${closing.closed.name}" is being closed: wait until that is done.`);
  }

  // Ends with what it gives back.
  closes(task: Task): () => void {
    const kept = task.pair && this.deps.task(task.pair.other);
    if (!kept) return () => {};
    for (const t of [task, kept]) this.closing.set(t.id, { kept, closed: task });
    return () => {
      for (const t of [task, kept]) this.closing.delete(t.id);
    };
  }

  // Again right before something of the other one goes: a merge outside the app, for one, can have ended the pair meanwhile.
  assertKept(kept: Task, closed: Task): void {
    if (kept.pair?.other !== closed.id || this.deps.task(kept.id) !== kept || kept.status !== 'open') throw new Error(`"${kept.name}" is not one of two any more, so "${closed.name}" was not closed.`);
  }

  other(task: Task): Task {
    const other = task.pair && this.deps.task(task.pair.other);
    if (!other) throw new Error('This branch is not one of two.');
    return other;
  }

  // One of the two is finished, merged or gone: the other one is a task like any.
  ends(task: Task): void {
    const { pair } = task;
    if (!pair) return;
    const other = this.deps.task(pair.other);
    this.deps.store.atomic(() => {
      this.deps.store.dropSetting(PAIR + (pair.made ? task.id : pair.other));
      this.alone(task);
      if (other?.pair?.other === task.id) this.alone(other);
    });
  }

  private alone(task: Task): void {
    delete task.pair;
    this.deps.saveTask(task);
  }

  // The same for a window that asks where the task stands, which it does often.
  glance(taskId: Id): void {
    if (Date.now() - (this.countedAt.get(taskId) ?? 0) >= GLANCE_MS) this.count(taskId);
  }

  // Counts what a task of a pair changed since the question, one count at a time for each.
  count(taskId: Id | null | undefined): void {
    const task = taskId ? this.deps.task(taskId) : undefined;
    if (!task?.pair || this.deps.closing()) return;
    const running = this.counts.get(task.id);
    if (running) return void (running.again = true);
    const entry = { run: Promise.resolve(), again: false };
    this.counts.set(task.id, entry);
    this.countedAt.set(task.id, Date.now());
    entry.run = this.countNow(task)
      .catch((err: unknown) => {
        this.deps.log(`counting what one of two tasks changed failed: ${appError(err)}`);
        if (!task.pair?.changed || this.deps.closing()) return;
        delete task.pair.changed; // it is of before
        this.deps.emit({ type: 'task', task: { ...task } });
      })
      .finally(() => {
        this.counts.delete(task.id);
        if (entry.again) this.count(task.id);
      });
  }

  private async countNow(task: Task): Promise<void> {
    const { pair, worktreePath } = task;
    const project = this.deps.project(task.projectId);
    const made = read<Made>(this.deps.store.setting(PAIR + (pair!.made ? task.id : pair!.other)) ?? '');
    if (!made || !worktreePath || !project || !trusts(project)) return;
    const changed = await this.deps.trusted(project, () => changedSince(worktreePath, made.start, project.repoPath, this.deps.signal));
    if (this.deps.closing() || task.pair !== pair || this.deps.task(task.id) !== task || JSON.stringify(changed ?? undefined) === JSON.stringify(pair!.changed)) return;
    if (changed) pair!.changed = changed;
    else delete pair!.changed;
    this.deps.emit({ type: 'task', task: { ...task } });
  }

  // The app closes: what is being made is taken back now, as far as there is time. The next start does the rest.
  async shutdown(): Promise<void> {
    clearTimeout(this.room ?? undefined);
    for (const job of this.jobs.values()) job.stop.abort(new Error('The app is closing.'));
    await Promise.all([...[...this.jobs.values()].map((j) => j.done.catch(() => {})), ...[...this.counts.values()].map((c) => c.run)]);
  }
}

class SetupFailed extends CannotCopy {
  constructor(says: string, readonly output: string) {
    super(says);
  }
}

const cut = (text: string): string => {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > 120 ? `${line.slice(0, 119)}…` : line;
};

function read<T extends object>(json: string): T | null {
  try {
    const v: unknown = JSON.parse(json);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as T) : null;
  } catch {
    return null;
  }
}

const isAnswered = (store: Store, chatId: Id, requestId: string): boolean => {
  const last = store.lastTranscriptItem(chatId, 'question_answered');
  return last?.requestId === requestId;
};
