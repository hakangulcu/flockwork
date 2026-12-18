// Read-only views over the engine state that the window draws from.
import type {
  Account,
  AccountLimits,
  AppState,
  Chat,
  ChatState,
  Effort,
  Id,
  Message,
  ModelInfo,
  Project,
  Provider,
  RuleSet,
  Task,
  TranscriptEvent,
  TranscriptItem,
  UserQuestion,
} from '../shared/protocol';

const MIN = 60_000;

export const COLORS: Record<Account['look']['color'], string> = {
  blue: 'var(--work)',
  orange: 'var(--personal)',
  green: 'var(--gemini)',
  purple: 'var(--purple)',
  gray: 'var(--gray)',
};

export const STATE_LABEL: Record<ChatState, string> = {
  starting: 'Starting',
  working: 'Working',
  needs_permission: 'Needs permission',
  asked_you: 'Asked you',
  finished_unread: 'Finished, unread',
  waiting_for_chat: 'Waiting for another chat',
  account_limit: 'Account limit reached',
  crashed: 'Crashed',
  idle: 'Idle',
  stopped: 'Stopped',
};

// The dot class for each state: green working, yellow needs you, blue finished, red trouble.
export const STATE_DOT: Record<ChatState, string> = {
  starting: 'starting',
  working: 'working',
  needs_permission: 'waiting',
  asked_you: 'waiting',
  finished_unread: 'unread',
  waiting_for_chat: 'blocked',
  account_limit: 'limit',
  crashed: 'crashed',
  idle: '',
  stopped: 'paused',
};

export const needsYou = (c: Chat) => c.state === 'needs_permission' || c.state === 'asked_you';
// Chats that would stop if the app quit now.
export const isRunning = (c: Chat) =>
  c.state === 'starting' || c.state === 'working' || c.state === 'needs_permission' || c.state === 'waiting_for_chat';

export const tok = (n: number) => {
  const k = n / 1000;
  return k >= 1000 ? (k / 1000).toFixed(1) + 'M' : Math.round(k) + 'k';
};
export const ago = (iso: string, now = Date.now()) => {
  const m = Math.round((now - Date.parse(iso)) / MIN);
  return m < 1 ? 'now' : m < 60 ? m + ' min' : m < 48 * 60 ? Math.round(m / 60) + ' h' : Math.round(m / 1440) + ' d';
};
export const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
export const until = (iso: string, now = Date.now()) => {
  const m = Math.max(0, Math.round((Date.parse(iso) - now) / MIN));
  return m < 60 ? `${m} min` : m < 48 * 60 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} d`;
};
export const shortPath = (p: string) => p.replace(/^\/Users\/[^/]+/, '~');
export const jobsText = (n: number) => n + (n === 1 ? ' job' : ' jobs');

// The first sentence of a text, for one-line summaries.
export const firstSentence = (text: string) => {
  const line = text.trim().split('\n')[0] ?? '';
  const m = /^(.+?[.?!])(\s|$)/.exec(line);
  return (m ? m[1]! : line).replace(/[.]$/, '');
};
// The rest after the first sentence, for the log's detail line.
export const restAfterFirst = (text: string) => {
  const t = text.trim();
  const m = /^(.+?[.?!])(\s+)([\s\S]*)$/.exec(t);
  return m ? m[3]! : '';
};

function basename(p: unknown): string {
  return typeof p === 'string' ? (p.split('/').pop() ?? p) : 'a file';
}

export function describeTool(name: string, input: unknown): string {
  const i = (input ?? {}) as Record<string, unknown>;
  if (name === 'Bash') return typeof i.command === 'string' ? `Running ${i.command}` : 'Running a command';
  if (name === 'Read') return `Reading ${basename(i.file_path)}`;
  if (name === 'Edit' || name === 'Write' || name === 'MultiEdit') return `Editing ${basename(i.file_path)}`;
  if (name === 'Grep' || name === 'Glob') return 'Searching the code';
  if (name === 'Task' || name === 'Agent') return 'Running a subagent';
  if (name.endsWith('__ask')) return 'Asking another chat';
  if (name.endsWith('__tell')) return 'Writing to another chat';
  if (name.endsWith('__open_chat')) return 'Opening a chat';
  if (name.startsWith('mcp__')) return `Using ${name.split('__')[1] ?? name}`;
  return `Using ${name}`;
}

export function inputText(input: unknown): string {
  const i = (input ?? {}) as Record<string, unknown>;
  if (typeof i.command === 'string') return i.command;
  if (typeof i.file_path === 'string') return i.file_path;
  try {
    return JSON.stringify(input);
  } catch {
    return String(input);
  }
}

export interface Sub {
  callId: string;
  name: string;
  on: boolean;
}

export interface Pending {
  requestId: string;
  tool: string;
  input: unknown;
}

export interface OpenQuestion {
  requestId: string;
  questions: UserQuestion[];
  raw: string | null; // the tool input, when it could not be read as questions
}

export interface ChatInfo {
  doing: string; // the card's activity line
  subs: Sub[];
  open: Pending[]; // permission requests waiting for an answer, oldest first
  asks: OpenQuestion[]; // questions to the user waiting for an answer, oldest first
  jobs: number;
}

// Effective rules for a new chat at a level: lower levels add to higher ones and win a clash.
export interface Effective {
  accounts: Id[] | null;
  providers: Provider[] | null;
  accountId: Id | null;
  model: string | null;
  effort: Effort | null;
  maxChatAgeMinutes: number | null;
}

export function effectiveRules(rules: RuleSet[], projectId: Id | null, taskId: Id | null): Effective {
  const chain = [
    rules.find((r) => r.scope.level === 'app'),
    projectId ? rules.find((r) => r.scope.level === 'project' && r.scope.projectId === projectId) : undefined,
    taskId ? rules.find((r) => r.scope.level === 'task' && r.scope.taskId === taskId) : undefined,
  ];
  const out: Effective = { accounts: null, providers: null, accountId: null, model: null, effort: null, maxChatAgeMinutes: null };
  for (const r of chain) {
    if (!r) continue;
    if (r.allowedAccounts) out.accounts = out.accounts ? out.accounts.filter((a) => r.allowedAccounts!.includes(a)) : r.allowedAccounts;
    if (r.allowedProviders) out.providers = out.providers ? out.providers.filter((p) => r.allowedProviders!.includes(p)) : r.allowedProviders;
    out.accountId = r.defaults.accountId ?? out.accountId;
    out.model = r.defaults.model ?? out.model;
    out.effort = r.defaults.effort ?? out.effort;
    out.maxChatAgeMinutes = r.maxChatAgeMinutes ?? out.maxChatAgeMinutes;
  }
  return out;
}

export class Model {
  readonly chats: Chat[];
  private readonly chatById = new Map<Id, Chat>();
  private readonly accountById = new Map<Id, Account>();
  private readonly kidsOf = new Map<Id, Chat[]>();
  private readonly info = new Map<Id, ChatInfo>();
  private readonly pairCount = new Map<string, number>();

  constructor(
    readonly app: AppState,
    readonly transcripts: Record<Id, TranscriptEvent[]>,
    hidden: ReadonlySet<Id> = new Set(),
    readonly now = Date.now(),
    private readonly answered: Record<Id, { requestId: string; seq: number }[]> = {},
    readonly offline = false, // not connected: nothing is shown as working or waiting
  ) {
    const shown = app.chats.filter((c) => !hidden.has(c.id));
    this.chats = offline ? shown.map((c) => ({ ...c, state: 'idle' as const, waitingFor: null })) : shown;
    for (const a of app.accounts) this.accountById.set(a.id, a);
    for (const c of this.chats) this.chatById.set(c.id, c);
    for (const c of this.chats) {
      if (!c.parentId || !this.chatById.has(c.parentId)) continue;
      const list = this.kidsOf.get(c.parentId) ?? [];
      list.push(c);
      this.kidsOf.set(c.parentId, list);
    }
    for (const p of app.pairs) this.pairCount.set(p.a + '|' + p.b, p.roundTrips);
  }

  get accounts() {
    return this.app.accounts;
  }
  get projects() {
    return this.app.projects;
  }
  get tasks() {
    return this.app.tasks;
  }
  get messages() {
    return this.app.messages;
  }

  chat(id: Id | null | undefined): Chat | undefined {
    return id ? this.chatById.get(id) : undefined;
  }
  task(id: Id | null | undefined): Task | undefined {
    return id ? this.app.tasks.find((t) => t.id === id) : undefined;
  }
  project(id: Id | null | undefined): Project | undefined {
    return id ? this.app.projects.find((p) => p.id === id) : undefined;
  }
  account(id: Id): Account {
    return (
      this.accountById.get(id) ?? {
        id,
        name: 'Unknown account',
        provider: 'claude',
        configDir: null,
        look: { color: 'gray', icon: 'circle' },
        signedIn: null,
        plan: null,
        models: [],
      }
    );
  }
  limits(accountId: Id): AccountLimits | undefined {
    return this.app.limits.find((l) => l.accountId === accountId);
  }
  // The dot and the words for a chat's state; while disconnected the state is not known.
  dot(c: Chat): string {
    return this.offline ? 'offline' : STATE_DOT[c.state];
  }
  label(c: Chat): string {
    return this.offline ? 'State not known while disconnected' : STATE_LABEL[c.state];
  }
  kids(id: Id): Chat[] {
    return this.kidsOf.get(id) ?? [];
  }
  // A chat counts on the map and in the tree unless its task is done.
  live(c: Chat): boolean {
    const t = this.task(c.taskId);
    return !t || t.status !== 'done';
  }
  openTasks(projectId: Id): Task[] {
    return this.app.tasks.filter((t) => t.projectId === projectId && t.status === 'open');
  }
  roundTrips(x: Id, y: Id): number {
    return this.pairCount.get(x < y ? x + '|' + y : y + '|' + x) ?? 0;
  }
  modelInfo(c: Chat): ModelInfo | undefined {
    return this.account(c.accountId).models.find((m) => m.id === c.model);
  }
  modelLabel(c: Chat): string {
    return this.modelInfo(c)?.label ?? c.model;
  }
  ctxPct(c: Chat): number | null {
    return c.contextTokens != null && c.contextWindow ? Math.min(100, Math.round((c.contextTokens / c.contextWindow) * 100)) : null;
  }
  // warm: the prompt cache still holds, so the next message is cheap.
  heat(c: Chat): 'warm' | 'cold' | null {
    if (!c.warmUntil) return null;
    return Date.parse(c.warmUntil) > this.now ? 'warm' : 'cold';
  }
  limitReset(c: Chat): string | null {
    if (c.limitResetsAt) return c.limitResetsAt;
    const l = this.limits(c.accountId);
    const full = [l?.fiveHour, l?.weekly].filter((w) => w && w.usedPct >= 100 && w.resetsAt);
    return full[0]?.resetsAt ?? null;
  }

  infoOf(c: Chat): ChatInfo {
    const hit = this.info.get(c.id);
    if (hit) return hit;
    const events = this.transcripts[c.id] ?? [];
    const items = events.map((e) => e.item);
    const subsMap = new Map<string, Sub>();
    // Permission requests of the current turn minus the ones answered in it. Only a chat in
    // needs_permission has any: the engine keeps that state until the last one is answered,
    // and a chat that went idle without a turn_end (an engine restart) has none left.
    let open: Pending[] = [];
    let asks: OpenQuestion[] = [];
    let turnFrom = 0; // seq of the last turn boundary
    for (const e of events) {
      const it = e.item;
      if (it.type === 'subagent') subsMap.set(it.callId, { callId: it.callId, name: it.description, on: it.status !== 'done' });
      else if (it.type === 'permission_request') open.push({ requestId: it.requestId, tool: it.tool, input: it.input });
      else if (it.type === 'question') asks.push({ requestId: it.requestId, questions: it.questions, raw: it.raw ?? null });
      else if (it.type === 'question_answered') asks = asks.filter((q) => q.requestId !== it.requestId);
      else if (it.type === 'turn_end' || it.type === 'user_text') {
        open = [];
        // A question stays open through text the user sends meanwhile: the engine records its answer.
        if (it.type === 'turn_end') asks = [];
        turnFrom = e.seq;
      }
    }
    const answered = new Set((this.answered[c.id] ?? []).filter((a) => a.seq >= turnFrom).map((a) => a.requestId));
    open = this.offline || c.state !== 'needs_permission' ? [] : open.filter((p) => !answered.has(p.requestId));
    asks = this.offline || (c.state !== 'asked_you' && c.state !== 'needs_permission') ? [] : asks.filter((q) => !answered.has(q.requestId));
    // Jobs it was given: messages in its transcript, or the log's messages when the transcript is not loaded.
    const sent = this.app.messages.filter((m) => m.to === c.id && (m.kind === 'ask' || m.kind === 'tell' || m.kind === 'open_chat' || m.kind === 'user')).length;
    const jobs = Math.max(sent, items.filter((i) => i.type === 'user_text').length);
    const info: ChatInfo = { doing: this.doing(c, items, open[0] ?? null, asks[0] ?? null), subs: [...subsMap.values()], open, asks, jobs };
    this.info.set(c.id, info);
    return info;
  }

  private doing(c: Chat, items: TranscriptItem[], pending: Pending | null, ask: OpenQuestion | null): string {
    if (this.offline) return 'Not known: not connected to the engine';
    if (pending) return `Needs you: wants to ${pending.tool === 'Bash' ? 'run a command' : 'use ' + pending.tool}`;
    if (ask?.questions[0]) return `Asked you: ${ask.questions[0].question}`;
    const lastSaid = [...items].reverse().find((i) => i.type === 'assistant_text');
    switch (c.state) {
      case 'needs_permission':
        return 'Needs your permission';
      case 'asked_you': {
        const text = lastSaid?.type === 'assistant_text' ? lastSaid.text : '';
        const q = text.split(/(?<=[.?!])\s+/).reverse().find((s) => s.endsWith('?'));
        return 'Asked you: ' + (q ?? (text ? firstSentence(text) : 'open the chat to answer'));
      }
      case 'waiting_for_chat': {
        const w = this.chat(c.waitingFor);
        return w ? `Waiting for ${w.name}${w.projectId !== c.projectId ? ` in ${this.project(w.projectId)?.name ?? 'another project'}` : ''}` : 'Waiting for another chat';
      }
      case 'account_limit': {
        const at = this.limitReset(c);
        return at ? `Account limit, resets at ${clock(at)}` : 'Account limit reached';
      }
      case 'crashed': {
        const err = [...items].reverse().find((i) => i.type === 'error');
        return err?.type === 'error' ? `Crashed: ${err.text}` : 'Crashed';
      }
      case 'stopped':
        return 'Stopped';
      case 'starting':
        return 'Starting';
      case 'finished_unread':
        return lastSaid?.type === 'assistant_text' ? 'Finished: ' + firstSentence(lastSaid.text) : 'Finished';
    }
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i]!;
      if (it.type === 'tool_call') return describeTool(it.name, it.input);
      if (it.type === 'assistant_text') return firstSentence(it.text);
      if (it.type === 'user_text') return c.state === 'working' ? 'Reading a new message' : 'Ready';
    }
    return c.state === 'working' ? 'Working' : 'Ready';
  }

  // How a job reached a chat, from its message: the reuse judgement the log explains.
  static how(m: Message): { k: 'same' | 'new'; why: string } | null {
    if (m.kind === 'open_chat') return { k: 'new', why: m.reason ?? '' };
    if ((m.kind === 'ask' || m.kind === 'tell') && m.reason) return { k: 'same', why: m.reason };
    return null;
  }
}
