// Read-only views over the engine state that the window draws from.
import type {
  BranchLook,
  Account,
  AccountLimits,
  AppState,
  Chat,
  ChatState,
  Effort,
  Id,
  LimitHandoverMode,
  LimitHandoverRule,
  Message,
  ModelInfo,
  Project,
  Provider,
  RuleSet,
  Task,
  RequestAbout,
  TranscriptEvent,
  TranscriptItem,
  UserQuestion,
} from '../shared/protocol';
import { INTERRUPTED_HERE, INTERRUPTED_THERE, cutByQuit, cutOf, staysCutOff } from '../shared/cuts';
import { WAITS_FOR_USER, agentsAtWork, describeTool as describe, span } from '../shared/describe';
import { claudeModelKey, modelLimitLabel, modelResetsAt } from '../shared/models';
import { NO_PLACE_OF_AGENT, changesFile, folderIn, goesOn, howItRuns, isShell, isTold, leavesSandbox, readRequest, replacesFile } from '../shared/request';
import { failedSince, saidNothing } from '../shared/says';
import type { Verdict } from '../shared/verdict';
import { workingAgents } from './agents';

export { modelLimitLabel };
import { GIVE_WORK, GO_ON, MORE_AGENTS, NO_PLACE, RING_GO_ON, OUTSIDE_WORK, OWN_REQUESTS, accountProblem, usedAccount } from '../shared/protocol';
import { exchanges, type Exchange } from './exchanges';
import { preview } from './markdown';
import { BEHIND, FAILED, SILENT, canceledThere, failedFor, silentFor } from '../shared/says';
import { asSettings } from './settingsName';
import { NEXT } from './state/pages';
import { askedOf, present, type Past } from './state/transcript';

const MIN = 60_000;

// The names that the accounts file keeps for an account's colour, and what each shows as (COLOR_WORDS says it).
export const COLORS: Record<Account['look']['color'], string> = {
  blue: 'var(--acc-violet)',
  orange: 'var(--acc-pink)',
  green: 'var(--acc-teal)',
  teal: 'var(--acc-blue)',
  purple: 'var(--acc-copper)',
  gray: 'var(--acc-gray)',
};
export const COLOR_WORDS: Record<Account['look']['color'], string> = { blue: 'Violet', orange: 'Pink', green: 'Teal', teal: 'Blue', purple: 'Copper', gray: 'Gray' };

// How a chat shows, everywhere: its dot (a colour and a shape of its own, see .ui-sign in parts.css), one word on cards and in
// lists, and the words of its tooltip. Four groups (working, needs you, waits for another chat, done), and what went wrong
// or was stopped. problem: it ended, but not all of it went well (Model.outcome).
// cut: the quit of the app cut it off, and he has opened it since: nothing waits for him, and it never finished.
export type Sign = 'cut' | 'offline' | 'starting' | 'working' | 'you' | 'quiet' | 'chat' | 'trust' | 'unread' | 'done' | 'problem' | 'new' | 'limit' | 'crashed' | 'stopping' | 'stopped';
export type Shape = 'offline' | 'starting' | 'working' | 'waiting' | 'blocked' | 'unread' | 'done' | 'problem' | 'new' | 'limit' | 'crashed' | 'paused';
export const CUT_OFF = 'Cut off when the app quit';
export const SIGNS: Record<Sign, { dot: Shape; word: string; label: string }> = {
  offline: { dot: 'offline', word: 'Not known', label: 'State not known while disconnected' },
  starting: { dot: 'starting', word: 'Starting', label: 'Starting' },
  working: { dot: 'working', word: 'Working', label: 'Working' },
  you: { dot: 'waiting', word: 'Needs you', label: 'Needs you' },
  quiet: { dot: 'waiting', word: SILENT, label: SILENT },
  chat: { dot: 'blocked', word: 'Waits', label: 'Waits for another chat' },
  trust: { dot: 'blocked', word: 'Waits', label: BEHIND },
  unread: { dot: 'unread', word: 'Not read', label: 'Done, not read yet' },
  done: { dot: 'done', word: 'Done', label: 'Done' },
  problem: { dot: 'problem', word: 'Problem', label: 'Done, with a problem' },
  new: { dot: 'new', word: 'New', label: 'New: no message yet' },
  limit: { dot: 'limit', word: 'Limit', label: 'Used up' },
  crashed: { dot: 'crashed', word: FAILED, label: FAILED },
  stopping: { dot: 'paused', word: 'Stopping', label: 'Stopping' },
  stopped: { dot: 'paused', word: 'Stopped', label: 'Stopped' },
  cut: { dot: 'paused', word: 'Cut off', label: CUT_OFF },
};

// Nothing came from its CLI for minutes: shown like a chat that needs attention, though its master may have it in hand.
export const isQuiet = (c: Chat) => c.quietSince !== null;
// Its turn goes on only with the user's answer: a permission or a question.
export const awaitsAnswer = (c: Chat) => c.state === 'needs_permission' || c.state === 'asked_you';
// What it said it waits for the user to do: the newest, and how many more.
export const needOf = (c: Chat): string | null => {
  const n = c.needs?.length ?? 0;
  return n ? `Needs you: ${c.needs![n - 1]!.what}${n > 1 ? ` · and ${n - 1} more` : ''}` : null;
};
// Where a chat is open that the app only shows. "Its terminal" is something else: the tab of a chat of the app.
export const YOUR_TERMINAL = 'your terminal';
export const foundPlace = (c: Pick<Chat, 'found'>): string => (c.found === 'claude_app' ? 'the Claude app' : c.found === 'other_app' ? 'another app' : c.found === 'command' ? 'a command' : YOUR_TERMINAL);
// In place of an account, for a chat in the Claude app whose session file does not say which one it uses.
export const IN_CLAUDE_APP = { id: 'in-claude-app', name: 'In the Claude app', look: { color: 'gray', icon: 'circle' }, email: null, plan: null, orgName: null } satisfies Partial<Account>;
// The user waits in its panel to go on with it here: now, not yet, or it is no found chat of the map any more.
export const goesOnNow = (c: Chat | undefined): boolean | null => (c?.found ? !!c.closedAt : null);
// A chat that is open outside the app, found there or one the app had already, and asks the user something there.
export const asksThere = (c: Chat) => (!!c.found || c.openElsewhere) && c.step?.text === WAITS_FOR_USER;
// The engine's words for that name a terminal window, also when it is open in an app.
export const stepText = (c: Chat): string | undefined => (asksThere(c) ? `Waiting for your answer in ${foundPlace(c)}` : c.step?.text);
// Of one that is silent: what it did when it last gave a sign.
export const lastStep = (c: Chat): string => (c.step ? `Last: ${stepText(c)!.replace(/^Running (?!a )/, '')}` : '');
// That shows in place of a rest. A chat that works, or in which something went wrong, shows this first.
export const restsOnYou = (c: Chat) => asksThere(c) || (!!c.needs?.length && (rests(c) || c.state === 'waiting_for_chat'));
const rests = (c: Chat) => c.state === 'idle' || c.state === 'finished_unread';
// Its turn is over, but its agents go on.
const agentsGoOn = (c: Chat) => rests(c) && workingAgents(c).length > 0;
// At work now, also when only its agents are. One that waits for the user on its screen, such as at the question whether it
// may trust the folder or behind another one that asks this, is not; nor is a chat that asks something where it is open outside the app.
export const isWorking = (c: Chat) => (c.state === 'working' || agentsGoOn(c)) && !c.screenWaits && !c.asksTrust && !asksThere(c);
// Chats that would stop if the app quit now.
export const isRunning = (c: Chat) =>
  !c.openElsewhere && (c.state === 'starting' || c.state === 'working' || awaitsAnswer(c) || c.state === 'waiting_for_chat' || agentsGoOn(c));

// What went wrong with a chat and when, as a key the window keeps once the user has seen it. A turn the quit cut off needs
// none: the engine keeps that chat unread until it is opened.
const crashOf = (c: Chat) => `${c.id} crashed`;
export const troubleOf = (c: Chat): string | null => (c.state === 'crashed' ? `${crashOf(c)} ${c.words?.failed?.at ?? c.lastTurnAt ?? ''}` : isQuiet(c) ? `${c.id} ${c.quietSince}` : null);

// How many of their agents failed since the user looked.
export const failedAgents = (chats: readonly Chat[]): number => chats.reduce((n, c) => n + failedSince(c).length, 0);

// The troubles the user has seen: those still there, and those of the chat they look at. The same list when nothing changed.
// A chat that failed is not seen by a look: it stays until it runs again, is removed, or they press Seen (state/seen.ts). The
// earlier pages have no Seen, so there a look is enough.
export function seenNow(seen: readonly string[], chats: Chat[], lookingAt: Id | null, byLook = !NEXT): readonly string[] {
  const next = chats.flatMap((c) => {
    const trouble = troubleOf(c);
    // Versions before kept a crash without its time: that stands for the one that is there now.
    const old = c.state === 'crashed' && seen.includes(crashOf(c));
    return trouble && (old || (c.id === lookingAt && (byLook || c.state !== 'crashed')) || seen.includes(trouble)) ? [trouble] : [];
  });
  return next.length === seen.length && next.every((x) => seen.includes(x)) ? seen : next;
}

export const tok = (n: number) => {
  const k = n / 1000;
  return k >= 1000 ? (k / 1000).toFixed(1) + 'M' : Math.round(k) + 'k';
};
export const ago = (iso: string, now = Date.now()) => {
  const m = Math.round((now - Date.parse(iso)) / MIN);
  return m < 1 ? 'now' : m < 60 ? m + ' min' : m < 48 * 60 ? Math.round(m / 60) + ' h' : Math.round(m / 1440) + ' d';
};
// The locale that times are written in: the Mac's own way, told at the start, else the browser's. 04:00 or 4:00 AM.
let times: string | undefined;
let time: Intl.DateTimeFormatOptions;
const written = new Map<string, string>(); // the pages say the same times again at each event, and writing one is slow
export function tellTimesAs(locale?: string): void {
  times = locale;
  written.clear();
  const twelve = new Intl.DateTimeFormat(times, { hour: 'numeric' }).resolvedOptions().hour12;
  time = { hour: twelve ? 'numeric' : '2-digit', minute: '2-digit' };
}
tellTimesAs();
// When something was: the time today, with its weekday within the last 6 days, with its date before that.
export function clock(iso: string, now = Date.now()): string {
  const [at, today] = [new Date(iso), new Date(now)];
  const days = Math.round((new Date(today).setHours(0, 0, 0, 0) - new Date(at).setHours(0, 0, 0, 0)) / 86_400_000);
  const how = !days ? 'time' : days > 0 && days <= 6 ? 'weekday' : 'date'; // worked out anew each time: at midnight it changes
  const key = `${how} ${Math.floor(at.getTime() / MIN)} ${at.getTimezoneOffset()}`; // he may take the Mac to another time zone
  let says = written.get(key);
  if (says === undefined) {
    says = how === 'time' ? at.toLocaleTimeString(times, time) : at.toLocaleString(times, { ...(how === 'weekday' ? { weekday: 'short' } : { month: 'short', day: 'numeric' }), ...time });
    if (written.size >= 5000) written.clear();
    written.set(key, says);
  }
  return says;
}
// Formats a future limit reset time: "at 16:00" today, weekday + time within 6 days, month + day + time beyond that.
export function resetTime(iso: string, now = Date.now(), timeZone?: string): string {
  const tz = timeZone ? { timeZone } : {};
  const dayOf = (ms: number) => {
    const parts = new Intl.DateTimeFormat('en-CA', { ...tz, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(ms));
    const n = (k: string) => Number(parts.find((p) => p.type === k)?.value ?? 0);
    return Date.UTC(n('year'), n('month') - 1, n('day'));
  };
  const targetMs = Date.parse(iso);
  const diffDays = Math.round((dayOf(targetMs) - dayOf(now)) / 86_400_000);
  const date = new Date(targetMs);
  if (diffDays === 0) return `at ${date.toLocaleTimeString(times, { ...tz, ...time })}`;
  if (diffDays > 0 && diffDays <= 6) return date.toLocaleString(times, { ...tz, weekday: 'short', ...time });
  return date.toLocaleString(times, { ...tz, month: 'short', day: 'numeric', ...time });
}
export const until = (iso: string, now = Date.now()) => {
  const m = Math.max(0, Math.round((Date.parse(iso) - now) / MIN));
  return m < 60 ? `${m} min` : m < 48 * 60 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} d`;
};
export { span };
export const shortPath = (p: string) => p.replace(/^\/Users\/[^/]+/, '~');
export const jobsText = (n: number) => n + (n === 1 ? ' job' : ' jobs');

// The note of who ended the chat's last turn, a master or the user on its screen, or null.
const interruptedBy = (items: TranscriptItem[]): string | null => {
  const turn = items.slice(items.findLastIndex((i) => i.type === 'user_text') + 1);
  const note = turn.find((i) => i.type === 'note' && (i.text.includes('" interrupted this turn: ') || [INTERRUPTED_HERE, INTERRUPTED_THERE].includes(i.text)));
  return note?.type === 'note' ? note.text : null;
};
const CUT_OFF_SAYS = `${CUT_OFF}: your last message may not have been handled`;
// Whether the quit of the app cut off its last turn, and he has not opened it since. lines: the newest ones of its transcript.
export const isCutOff = (c: Pick<Chat, 'state'>, lines: readonly TranscriptEvent[] = []): boolean => c.state === 'finished_unread' && cutByQuit(lines);

export const describeTool = (name: string, input: unknown): string => describe(name, input, preview);

// In place of what is counted, while the first look at the open chats goes on (AppState.readsOpenChats).
export const STILL_READING = 'Still reading the chats on this Mac';

// howItRuns with a space before it, or nothing.
export const howOf = (tool: string, input: unknown): string => howItRuns(tool, input).replace(/^(?=.)/, ' ');
// What a permission request is for, after "wants to", and one that is no longer open. Without its input for the heading of a
// whole request, which has its own lines for that (asksToo).
export const wantsTo = (tool: string, input?: unknown): string => (isShell(tool) ? `run a command${howOf(tool, input)}` : tool === GIVE_WORK || tool === OUTSIDE_WORK ? 'give another chat work' : tool === GO_ON ? 'go on writing to another chat' : tool === RING_GO_ON ? 'go on writing to other chats' : tool === MORE_AGENTS ? 'start more agents' : `use ${tool}`);
// What the two buttons under it say.
export const answersTo = (tool: string): { yes: string; no: string } => (tool === GO_ON || tool === RING_GO_ON ? { yes: 'Go on', no: 'No more messages' } : tool === MORE_AGENTS ? { yes: 'Go on', no: 'No more agents' } : { yes: 'Allow', no: 'Deny' });
export const askedTo = (tool: string, input: unknown): string =>
  OWN_REQUESTS.includes(tool) ? `Asked you: ${inputText(tool, input)}` : `Asked to ${isShell(tool) ? `run${howOf(tool, input) && `${howOf(tool, input)}:`}` : `use ${tool}:`} ${inputText(tool, input)}`;

// The file that a request wants to change. Null also when the app does not know every field of it: then no name stands for it.
export const fileOf = (tool: string, input: unknown): string | null => readRequest(tool, input).file;

export const NOT_TOLD = 'The app does not know what this would do, so you cannot allow it here.'; // of a request without its input

// What a request is about: the question, the command or the file, else all that the tool gets.
export const inputText = (tool: string, input: unknown): string => (isTold(input) ? readRequest(tool, input).text : NOT_TOLD);

// What stands under the question of the app itself.
export function underIt(tool: string, input: unknown): string[] {
  const { more } = (input ?? {}) as { more?: unknown };
  return OWN_REQUESTS.includes(tool) && Array.isArray(more) ? more.filter((x): x is string => typeof x === 'string') : [];
}

// What else a request asks for that its command or its change does not show, in words. A field that the app does not know shows
// with all the others, as inputText gives them.
export function asksToo(tool: string, input: unknown): string[] {
  const i = (input ?? {}) as Record<string, unknown>;
  // Of both CLIs such a command can outlast the turn. How long, only they know.
  const runs = [...(leavesSandbox(tool, input) ? ['Runs outside the sandbox'] : []), ...(goesOn(tool, input) ? ['Can go on in the background after this turn'] : [])];
  if (runs.length) return runs;
  if (replacesFile(tool, input)) return ['Replaces the file if it is there'];
  const edits = Array.isArray(i.edits) ? (i.edits as (Record<string, unknown> | null)[]) : [];
  return changesFile(tool) && [i, ...edits].some((e) => e?.replace_all) ? ['Replaces every place where it finds the text'] : [];
}

export interface Pending {
  requestId: string;
  tool: string;
  input: unknown;
  about?: RequestAbout; // where, why, for whom, and what it does; the app's own requests have none
}

// Whether the app knows more of a request than its text tells: what it does, or that it runs elsewhere than the chat works.
// Where that has no room, nobody can allow it.
export const saysMore = ({ tool, input, about }: Pending, cwd: string): boolean =>
  about ? about.facts.length > 0 || about.folder !== cwd || [NO_PLACE, NO_PLACE_OF_AGENT].includes(about.place) : (folderIn(tool, input) ?? cwd) !== cwd;

export interface OpenQuestion {
  requestId: string;
  questions: UserQuestion[];
  raw: string | null; // the tool input, when it could not be read as questions
}

export interface ChatInfo {
  doing: string; // the card's activity line
  open: Pending[]; // permission requests waiting for an answer, oldest first
  asks: OpenQuestion[]; // questions to the user waiting for an answer, oldest first
  jobs: number;
}

type Level = RuleSet['scope']['level'];

// Effective rules for a new chat at a level, merged as the engine does (rules.ts): a lower level adds
// to a higher one and wins a clash, so a project may allow what the app does not.
export interface Effective {
  accounts: { ids: Id[]; level: Level } | null;
  providers: { ids: Provider[]; level: Level } | null;
  accountId: Id | null;
  model: string | null;
  effort: Effort | null;
  localFirst: boolean;
  askOutside: boolean;
  switches: boolean;
  maxChatAgeMinutes: number | null;
  handover: LimitHandoverRule | null;
}

export function effectiveRules(rules: RuleSet[], projectId: Id | null, taskId: Id | null): Effective {
  const chain = [
    rules.find((r) => r.scope.level === 'app'),
    projectId ? rules.find((r) => r.scope.level === 'project' && r.scope.projectId === projectId) : undefined,
    taskId ? rules.find((r) => r.scope.level === 'task' && r.scope.taskId === taskId) : undefined,
  ];
  const out: Effective = { accounts: null, providers: null, accountId: null, model: null, effort: null, localFirst: false, askOutside: false, switches: true, maxChatAgeMinutes: null, handover: null };
  for (const r of chain) {
    if (!r) continue;
    const level = r.scope.level;
    if (r.allowedAccounts) out.accounts = { ids: r.allowedAccounts, level };
    if (r.allowedProviders) out.providers = { ids: r.allowedProviders, level };
    out.accountId = r.defaults.accountId ?? out.accountId;
    out.model = r.defaults.model ?? out.model;
    out.effort = r.defaults.effort ?? out.effort;
    if (r.localFirst != null) out.localFirst = r.localFirst;
    if (r.askOutside != null) out.askOutside = r.askOutside;
    if (r.switches != null) out.switches = r.switches;
    out.maxChatAgeMinutes = r.maxChatAgeMinutes ?? out.maxChatAgeMinutes;
    if (r.handover != null) out.handover = r.handover;
  }
  return out;
}

// True when this account's whole-account limits or blockedUntil indicate it is currently full.
// Per-model limits (l.models) never mark the whole account full.
export function accountIsFull(l: AccountLimits | undefined, now: number): boolean {
  if (!l) return false;
  if (l.blockedUntil && Date.parse(l.blockedUntil) > now) return true;
  const full = (w: AccountLimits['fiveHour']) => !!w && w.usedPct >= 100 && (!w.resetsAt || Date.parse(w.resetsAt) > now);
  return full(l.fiveHour) || full(l.weekly);
}

// True when a specific model family (e.g. 'fable', 'opus') is known full or blocked on this account.
export function modelIsFull(l: AccountLimits | undefined, modelKey: string | null | undefined, now: number): boolean {
  if (!l || !modelKey) return false;
  const entry = l.models?.[modelKey];
  if (!entry) return false;
  if (entry.blockedUntil && Date.parse(entry.blockedUntil) > now) return true;
  return entry.usedPct != null && entry.usedPct >= 100 && (!entry.resetsAt || Date.parse(entry.resetsAt) > now);
}

// Best other non-full model on the SAME account to switch to with one click when a single model hits its limit.
export function alternateModel(model: Model, c: Chat): ModelInfo | null {
  if (!c.limitModel) return null;
  const acc = model.account(c.accountId);
  const lim = model.limits(c.accountId);
  if (accountIsFull(lim, model.now) || !acc.models.length) return null;
  const currentKey = claudeModelKey(c.model, acc.models);
  const eligible = acc.models.filter((m) => {
    if (m.id === c.model) return false;
    const fam = claudeModelKey(m.id, acc.models);
    if (fam && (fam === c.limitModel || fam === currentKey)) return false;
    if (fam && modelIsFull(lim, fam, model.now)) return false;
    return true;
  });
  return eligible.find((m) => m.id !== 'default') ?? eligible[0] ?? null;
}

// Best free allowed runnable account to move a chat at its limit to on a one-click Move; null when none is free.
// When only one model is full (c.limitModel), only considers accounts that can run the same model without it being full.
export function freeMoveAccount(model: Model, c: Chat): Account | null {
  const rules = effectiveRules(model.app.rules, c.projectId, c.taskId);
  const current = model.account(c.accountId);
  const wantedKey = c.limitModel ? (claudeModelKey(c.model, current.models) ?? c.limitModel) : null;
  const free = model.usableAccounts.filter((a) => {
    if (a.id === c.accountId || a.provider === 'local' || accountBlocked(rules, a)) return false;
    if (
      current.provider === 'gemini' &&
      a.provider === 'gemini' &&
      current.email &&
      a.email &&
      a.email.toLowerCase() === current.email.toLowerCase()
    ) {
      return false;
    }
    const lim = model.limits(a.id);
    if (accountIsFull(lim, model.now)) return false;
    if (c.limitModel) {
      if (a.provider !== current.provider) return false;
      if (modelIsFull(lim, c.limitModel, model.now)) return false;
      if (wantedKey && modelIsFull(lim, wantedKey, model.now)) return false;
      if (wantedKey && a.models.length && !a.models.some((m) => claudeModelKey(m.id, a.models) === wantedKey)) return false;
    }
    return true;
  });
  if (!free.length) return null;
  const staleMs = 6 * 60 * 60_000;
  const leftOf = (a: Account): number | null => {
    const l = model.limits(a.id);
    if (!l || l.reported === false || !l.weekly) return null;
    if (l.weekly.resetsAt && Date.parse(l.weekly.resetsAt) <= model.now) return 100;
    if (model.now - Date.parse(l.updatedAt) > staleMs) return null;
    return Math.max(0, 100 - l.weekly.usedPct);
  };
  const known = free.filter((a) => leftOf(a) !== null);
  if (known.length) {
    return known.sort((a, b) => leftOf(b)! - leftOf(a)! || Number(b.provider === current.provider) - Number(a.provider === current.provider))[0]!;
  }
  return free.find((a) => a.provider === current.provider) ?? free[0]!;
}

const WHERE: Record<Level, string> = { app: 'by your settings', project: 'in this project', task: 'in this task' };

// Why the rules keep an account out of a new chat here, in words for the New chat dialog; null when allowed.
export function accountBlocked(rules: Effective, account: Pick<Account, 'id' | 'name' | 'provider'>): string | null {
  if (rules.providers && !rules.providers.ids.includes(account.provider)) {
    const name = { claude: 'Claude', gemini: 'Gemini', local: 'Local', grok: 'Grok', codex: 'Codex' }[account.provider];
    return `${name} is not allowed ${WHERE[rules.providers.level]}`;
  }
  if (rules.accounts && !rules.accounts.ids.includes(account.id)) return `${account.name} is not allowed ${WHERE[rules.accounts.level]}`;
  return null;
}

// Transitions RuleSet.handover when the user picks a mode in Rules:
// coming from "Not set here" or "Stop", ticks the accounts that take over above this scope, else every account these rules
// allow in list order; switching between the two active modes keeps the current ticks (filtered to allowed accounts).
export function handoverForMode(
  current: LimitHandoverRule | null | undefined,
  mode: '' | LimitHandoverMode,
  allowedIds: readonly Id[],
  above?: LimitHandoverRule | null,
): LimitHandoverRule | null {
  if (mode === '') return null;
  if (mode === 'off') return { mode: 'off', accounts: [] };
  const from = [current, above].find((h) => h && h.mode !== 'off');
  const accounts = from ? from.accounts.filter((id) => allowedIds.includes(id)) : [...allowedIds];
  return { mode, accounts };
}

// The task header's button: Stop while a chat in it runs; otherwise what its chats are.
export function taskRun(chats: Chat[]): 'Stop' | 'Done' | 'Stopped' {
  if (chats.some(isRunning)) return 'Stop';
  return chats.length && chats.every((c) => c.state === 'stopped') ? 'Stopped' : 'Done';
}

// The chats the user is looking at that should not count as unread: the one open in the panel or the
// full view, while the window shows. A chat that finishes there is read.
export function readNow(chats: Chat[], openChatId: Id | null, visible: boolean): Id[] {
  if (!visible || !openChatId) return [];
  return chats.filter((c) => c.id === openChatId && (c.unread || c.state === 'finished_unread' || failedSince(c).length > 0)).map((c) => c.id);
}

export type DiffRow = { k: ' ' | '+' | '-'; t: string };

// Lines taken out and put in, with the lines both share: a plain LCS over lines, kept small.
export function lineDiff(a: string, b: string): DiffRow[] {
  const x = a.split('\n');
  const y = b.split('\n');
  let s = 0;
  while (s < x.length && s < y.length && x[s] === y[s]) s++;
  let e = 0;
  while (e < x.length - s && e < y.length - s && x[x.length - 1 - e] === y[y.length - 1 - e]) e++;
  const xs = x.slice(s, x.length - e);
  const ys = y.slice(s, y.length - e);
  const mid: DiffRow[] = [];
  if (xs.length * ys.length > 200_000) {
    mid.push(...xs.map((t) => ({ k: '-' as const, t })), ...ys.map((t) => ({ k: '+' as const, t })));
  } else {
    const n = xs.length;
    const m = ys.length;
    const L = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i]![j] = xs[i] === ys[j] ? L[i + 1]![j + 1]! + 1 : Math.max(L[i + 1]![j]!, L[i]![j + 1]!);
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && xs[i] === ys[j]) {
        mid.push({ k: ' ', t: xs[i]! });
        i++;
        j++;
      } else if (j < m && (i === n || L[i]![j + 1]! >= L[i + 1]![j]!)) {
        // removed lines first within a change, then added ones
        if (i < n && L[i + 1]![j]! === L[i]![j + 1]!) mid.push({ k: '-', t: xs[i++]! });
        else mid.push({ k: '+', t: ys[j++]! });
      } else mid.push({ k: '-', t: xs[i++]! });
    }
  }
  return [...x.slice(0, s).map((t) => ({ k: ' ' as const, t })), ...mid, ...x.slice(x.length - e).map((t) => ({ k: ' ' as const, t }))];
}

// What an ask-first Write or Edit would do to its file: a Write's first lines, an Edit's lines out and in.
export function writePreview(tool: string, input: unknown, first = 8): { path: string; edit: boolean; head: DiffRow[]; rest: DiffRow[]; total: number } | null {
  const { file: path, writes, changes } = readRequest(tool, input);
  if (path === null || (writes === null && !changes)) return null;
  const rows: DiffRow[] = changes ? changes.flatMap(({ was, now }) => lineDiff(was, now)) : writes!.split('\n').map((t) => ({ k: ' ', t }));
  return { path, edit: !!changes, head: rows.slice(0, first), rest: rows.slice(first), total: rows.length };
}

// A model as the account's CLI lists it. Chats read from disk name the full id ("claude-opus-5-5") where the CLI
// lists an alias ("opus", "Opus 5.5"): that id matches the listed model of the same family and version.
export function matchModel(id: string, models: ModelInfo[]): ModelInfo | undefined {
  const exact = models.find((m) => m.id === id);
  if (exact) return exact;
  const label = claudeLabel(id);
  if (!label) return undefined;
  const words = label.toLowerCase();
  return models.find((m) => m.label.toLowerCase().startsWith(words) || m.label.toLowerCase().includes(`${words} `) || m.label.toLowerCase().endsWith(words));
}

// "claude-opus-5-5" or "claude-haiku-5-5-20261001" -> "Opus 5.5"; null for other ids.
function claudeLabel(id: string): string | null {
  const m = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?(?:\[[^\]]*\])?$/.exec(id);
  if (!m) return null;
  return `${m[1]!.charAt(0).toUpperCase()}${m[1]!.slice(1)} ${m[2]}${m[3] ? '.' + m[3] : ''}`;
}

// A model's label for people: the listed label, else a readable form of the id.
export function modelLabelOf(id: string, models: ModelInfo[]): string {
  return matchModel(id, models)?.label ?? claudeLabel(id) ?? id;
}

// An account's limits for the status bar: the windows it reports, and when it last did. One that is over since then says
// nothing about the next one, so no page names it.
export function limitsText(_account: Account, l: AccountLimits | undefined, now: number): { parts: { label: string; left: number; resetsAt: string | null }[]; asOf: string | null; none: string | null } {
  const parts = [
    { label: '5h', w: l?.fiveHour },
    { label: 'week', w: l?.weekly },
  ].flatMap(({ label, w }) => (w && !(w.resetsAt && Date.parse(w.resetsAt) <= now) ? [{ label, left: Math.max(0, 100 - Math.round(w.usedPct)), resetsAt: w.resetsAt }] : []));
  // reported false: the account's CLI cannot report limits at all.
  if (l?.reported === false) return { parts: [], asOf: null, none: 'limits not reported' };
  // No reading yet: wait for the first answer. A reading without these windows: not reported.
  if (!l) return { parts, asOf: null, none: 'limit not known yet' };
  if (!parts.length) return { parts, asOf: null, none: l.fiveHour || l.weekly ? 'limit not known now' : 'limits not reported' };
  // The engine keeps the last reading across restarts, with its time: one not refreshed for a while
  // (often from an earlier run) says when it is from.
  const old = now - Date.parse(l.updatedAt) > 15 * MIN;
  return { parts, asOf: old ? l.updatedAt : null, none: null };
}

// Less than this much left of an account's week or its 5 hours, in percent, is little.
export const LOW_LEFT = 15;

// The state as it is once a project is removed: its chats only name old messages, and a chat of another project that
// one of them managed moves up.
export function withoutProject(app: AppState, projectId: Id): AppState {
  const gone = new Map(app.chats.filter((c) => c.projectId === projectId).map((c) => [c.id, c]));
  const master = (id: Id | null): Id | null => (id && gone.has(id) ? master(gone.get(id)!.parentId) : id);
  return {
    ...app,
    projects: app.projects.filter((p) => p.id !== projectId),
    tasks: app.tasks.filter((t) => t.projectId !== projectId),
    chats: app.chats.filter((c) => !gone.has(c.id)).map((c) => (c.parentId && gone.has(c.parentId) ? { ...c, parentId: master(c.parentId) } : c)),
    // As the engine has them then: its found chats only name old messages, and are not in the history.
    removedChats: [...app.removedChats, ...gone.values()].map((c) => (c.found && c.projectId === projectId ? { ...c, found: null } : c)),
  };
}

export class Model {
  readonly chats: Chat[];
  private readonly chatById = new Map<Id, Chat>();
  private readonly goneById = new Map<Id, Chat>(); // hidden or removed: only old messages still name them
  private readonly accountById = new Map<Id, Account>();
  private readonly kidsOf = new Map<Id, Chat[]>();
  private readonly info = new Map<Id, ChatInfo>();
  private readonly pairCount = new Map<string, number>();

  constructor(
    readonly app: AppState,
    readonly transcripts: Record<Id, TranscriptEvent[]>,
    private readonly hidden: ReadonlySet<Id> = new Set(),
    readonly now = Date.now(),
    private readonly answered: Record<Id, { requestId: string; seq: number }[]> = {},
    readonly offline = false, // not connected: nothing is shown as working or waiting
    private readonly seen: readonly string[] = [], // see troubleOf
    readonly past: Record<Id, Past> = {}, // of the lines that the window does not hold
  ) {
    for (const c of [...app.removedChats, ...app.chats.filter((x) => hidden.has(x.id))]) this.goneById.set(c.id, c);
    // The chats of a hidden one show under its own master meanwhile, where they go once it is removed.
    const master = (id: Id | null): Id | null => {
      const gone = id && hidden.has(id) ? this.goneById.get(id) : undefined;
      return gone ? master(gone.parentId) : id;
    };
    const shown = app.chats.filter((c) => !hidden.has(c.id)).map((c) => (c.parentId && hidden.has(c.parentId) ? { ...c, parentId: master(c.parentId) } : c));
    this.chats = offline ? shown.map((c) => ({ ...c, state: 'idle' as const, waitingFor: null, agents: undefined, step: null, quietSince: null })) : shown;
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
  private sorted: { projects?: Project[]; messages?: Message[] } = {};
  // The user's own first.
  get projects() {
    return (this.sorted.projects ??= [...this.ownProjects, ...this.app.projects.filter((p) => p.found)]);
  }
  // Those that take tasks and chats.
  get ownProjects() {
    return this.app.projects.filter((p) => !p.found);
  }
  get tasks() {
    return this.app.tasks;
  }
  // The found chats that are closed, on the map or gone from it, the last one first, by project. The project shown is on
  // top. One that left the app with its last chat is named after its folder.
  // started: the ones that commands of a chat started, by that chat.
  history(view: string): { key: string; name: string; folder: string; chats: Chat[]; started: { key: string; by: string; chats: Chat[] }[] }[] {
    const closed = [...this.app.chats, ...this.app.removedChats].filter((c) => c.found && !c.removedAt && (c.closedAt || c.leftAt) && !this.hidden.has(c.id));
    const at = (c: Chat) => c.closedAt ?? c.leftAt!;
    const groups = new Map<string, ReturnType<Model['history']>[number]>();
    for (const c of closed.sort((a, b) => at(b).localeCompare(at(a)))) {
      const p = this.project(c.projectId);
      const key = c.projectId;
      const group = groups.get(key) ?? { key, name: p?.name ?? c.cwd.split('/').at(-1)!, folder: p?.repoPath ?? c.cwd, chats: [], started: [] };
      if (c.found === 'command') {
        const by = c.parentId ?? '';
        let runs = group.started.find((x) => x.key === by);
        if (!runs) group.started.push((runs = { key: by, by: this.named(by)?.name ?? 'another chat', chats: [] }));
        runs.chats.push(c);
      } else group.chats.push(c);
      groups.set(key, group);
    }
    return [...groups.values()].sort((a, b) => Number(b.key === view) - Number(a.key === view));
  }
  // A found chat that is off the map, and in the history.
  leftChat(id: Id): Chat | undefined {
    return this.app.removedChats.find((c) => c.id === id && !!c.found && !c.removedAt && !this.hidden.has(id));
  }
  // Where a found chat is open, or was. A command has no window: the chat it ran for says more.
  whereFound(c: Chat): string {
    if (c.found === 'command') {
      const by = this.named(this.messages.findLast((m) => m.kind === 'ask' && m.to === c.id)?.from ?? c.parentId ?? '')?.name ?? 'another chat';
      return c.closedAt ? `Its run for ${by} ended at ${clock(c.closedAt)}` : `It runs now for ${by}`;
    }
    return c.closedAt ? `Closed in ${foundPlace(c)} at ${clock(c.closedAt)}` : `Open in ${foundPlace(c)}`;
  }
  // The chats it manages. One that the app only shows manages none, and nobody manages one: it started them, or was started.
  managed(id: Id): Chat[] {
    return this.chat(id)?.found ? [] : this.kids(id).filter((x) => this.live(x) && !x.found);
  }
  // By their time: what two found chats wrote each other before the app knew them comes in late.
  get messages() {
    return (this.sorted.messages ??= [...this.app.messages].sort((a, b) => Date.parse(a.at) - Date.parse(b.at)));
  }
  private paired: Exchange[] | null = null;
  get exchanges(): Exchange[] {
    return (this.paired ??= exchanges(this.messages));
  }
  // The exchange a message belongs to, by the question's or the answer's id.
  exchange(messageId: Id): Exchange | undefined {
    return this.exchanges.find((e) => e.ask?.id === messageId || e.answer?.id === messageId);
  }

  chat(id: Id | null | undefined): Chat | undefined {
    return id ? this.chatById.get(id) : undefined;
  }
  // The chat an old message names, also when it is no longer in the app.
  named(id: Id | null | undefined): Chat | undefined {
    return this.chat(id) ?? (id ? this.goneById.get(id) : undefined);
  }
  task(id: Id | null | undefined): Task | undefined {
    return id ? this.app.tasks.find((t) => t.id === id) : undefined;
  }
  // What was found about a pushed branch: of AppState.branchLooks.
  look(id: Id): BranchLook | undefined {
    return this.app.branchLooks?.find((l) => l.id === id);
  }
  project(id: Id | null | undefined): Project | undefined {
    return id ? this.app.projects.find((p) => p.id === id) : undefined;
  }
  account(id: Id): Account {
    const active = this.accountById.get(id);
    if (active) return active;
    const removed = this.app.removedAccounts?.find((a) => a.id === id);
    return {
      id,
      name: removed?.name ?? 'Unknown account',
      provider: removed?.provider ?? 'claude',
      configDir: removed?.configDir ?? null,
      look: removed?.look ?? { color: 'gray', icon: 'circle' },
      installed: null,
      signedIn: null,
      plan: null,
      email: null,
      orgName: null,
      loginExpiresAt: null,
      models: [],
      cliVersion: null,
      testedVersion: null,
    };
  }
  // The account that a chat uses, as every place names it. A chat in the Claude app may use one that nobody knows: then what
  // is known of it stands there instead, with an id that is no account's.
  accountOf(c: Chat): Account {
    const id = usedAccount(c);
    return id ? this.account(id) : { ...this.account(c.accountId), ...IN_CLAUDE_APP };
  }
  limits(accountId: Id): AccountLimits | undefined {
    return this.app.limits.find((l) => l.accountId === accountId);
  }
  // While disconnected the state is not known.
  sign(c: Chat): Sign {
    if (this.offline) return 'offline';
    if (isQuiet(c)) return 'quiet';
    if (this.waitsForYou(c)) return 'you';
    if (c.asksTrust) return 'trust';
    if (isWorking(c)) return 'working';
    if (canceledThere(c)) return 'stopped';
    switch (c.state) {
      case 'waiting_for_chat':
        return 'chat';
      case 'account_limit':
        return 'limit';
      case 'finished_unread':
        return NEXT && saidNothing(c) ? 'new' : 'unread';
      case 'stopped':
        return c.stopping ? 'stopping' : 'stopped';
      case 'starting':
      case 'crashed':
        return c.state;
      default:
        if (staysCutOff(c)) return 'cut';
        if (NEXT && saidNothing(c)) return 'new';
        return c.lastTurnAt || this.infoOf(c).jobs ? 'done' : 'new';
    }
  }
  dot(c: Chat): Shape {
    return SIGNS[this.sign(c)].dot;
  }
  word(c: Chat): string {
    return SIGNS[this.sign(c)].word;
  }
  label(c: Chat): string {
    const sign = this.sign(c);
    if (sign === 'chat') return this.waitsFor(c);
    if (sign === 'limit' && c.limitModel) return `${modelLimitLabel(c.limitModel)} limit`;
    return SIGNS[sign].label;
  }
  // What went wrong in the work of these chats (a task's, a project's, or one alone), as far as the app knows it for sure: of a task
  // what its verdict says, where there is one (verdicts); else the checks of it that failed and that nothing settled, elsewhere a last
  // command, and agents that failed since the user looked. '' when nothing did, and as long as one of them works or needs the user:
  // then that is what counts. What a chat writes about its work is never read. A check and a command stay also once the user has seen
  // them, until the chat gets its next message; what was merged is settled.
  problem(chats: readonly Chat[], verdicts: ReadonlyMap<Id, Verdict> = new Map()): string {
    if (chats.some((c) => isWorking(c) || this.needsYou(c))) return '';
    const held = [...new Set(chats.map((c) => c.taskId))].flatMap((id) => verdicts.get(id ?? '') ?? []).filter((v) => v.sign === 'cross');
    const over = chats.filter((c) => ['done', 'unread', 'new'].includes(this.sign(c)) && !this.task(c.taskId)?.merged && !verdicts.has(c.taskId ?? ''));
    const agents = failedAgents(over);
    const commands = [...new Set(over.flatMap((c) => (c.taskId ? null : c.failedCommand) ?? []))];
    const checks = [...new Set(over.flatMap((c) => (c.isCoder && c.taskId) || []))].reduce((n, id) => n + (this.task(id)?.checks?.failed ?? 0), 0);
    const [first] = commands;
    const ran = commands.length > 1 ? `${commands.length} commands` : first && (first.length > 32 ? `${first.slice(0, 31).trimEnd()}…` : first).replace(/\s+/g, ' ');
    const all = [agents && `${agents} ${agents === 1 ? 'agent' : 'agents'}`, checks && `${checks} ${checks === 1 ? 'check' : 'checks'}`, ran].filter(Boolean);
    const [one, ...more] = held;
    const tasks = one && (more.length ? `${held.length} tasks are not ready` : one.words.replace(/^./, (x) => x.toLowerCase()));
    return [tasks, all.length && `${all.join(' and ')} failed`].filter(Boolean).join(', ');
  }
  // How it shows with that told apart from work that ended well: the sign, its word and its words in full.
  outcome(c: Chat): { is: Shape; word: string; label: string } {
    const problem = this.problem([c]);
    return problem ? { is: SIGNS.problem.dot, word: SIGNS.problem.word, label: `Done, ${problem}` } : { is: this.dot(c), word: this.word(c), label: this.label(c) };
  }
  // What it does, for a place that shows the word already.
  does(c: Chat): string {
    const { doing } = this.infoOf(c);
    const said = [this.word(c), 'Account limit,'].find((w) => doing.startsWith(w) && /^([:,\s]|$)/.test(doing.slice(w.length)));
    return said ? doing.slice(said.length).replace(/^[:,]?\s*/, '') : doing;
  }
  // The chats with a message to them that is new or changed since `was`. It keeps no earlier model, only its messages.
  private readonly news = new Map<readonly Message[], Set<Id>>();
  private gotSince(was: readonly Message[]): Set<Id> {
    let to = this.news.get(was);
    if (!to) {
      const [now, then] = [new Set(this.app.messages), new Set(was)];
      this.news.set(was, (to = new Set([...this.app.messages.filter((m) => !then.has(m)), ...was.filter((m) => !now.has(m))].map((m) => m.to))));
    }
    return to;
  }
  // Whether a chat's card shows the same as with an earlier model: everything it reads besides the chat itself.
  showsSame(was: Model, c: Chat): boolean {
    const { app } = this;
    return (
      this.now - was.now < MIN / 4 &&
      this.offline === was.offline &&
      this.transcripts[c.id] === was.transcripts[c.id] &&
      this.past[c.id] === was.past[c.id] &&
      this.answered[c.id] === was.answered[c.id] &&
      this.failed(c) === was.failed(c) &&
      !this.gotSince(was.app.messages).has(c.id) &&
      app.accounts === was.app.accounts &&
      app.limits === was.app.limits &&
      app.rules === was.app.rules &&
      app.projects === was.app.projects &&
      this.chat(c.waitingFor)?.name === was.chat(c.waitingFor)?.name
    );
  }
  // The edge of its card or row: it waits for the user, or something went wrong.
  edge(c: Chat): 'waiting' | 'bad' | '' {
    const { dot } = SIGNS[this.sign(c)];
    return dot === 'waiting' ? 'waiting' : dot === 'crashed' || dot === 'limit' ? 'bad' : '';
  }
  private waitsFor(c: Chat): string {
    const w = this.chat(c.waitingFor);
    return w ? `Waits for ${w.name}${w.projectId !== c.projectId ? ` in ${this.project(w.projectId)?.name ?? 'another project'}` : ''}` : SIGNS.chat.label;
  }
  // It goes on only when the user does something: a permission, a question, its screen, what it said it needs, a turn the
  // quit cut off, or a limit nothing ends.
  waitsForYou(c: Chat): boolean {
    if (this.offline) return false;
    return awaitsAnswer(c) || !!c.screenWaits || restsOnYou(c) || this.cutOff(c) || (c.state === 'account_limit' && !this.limitEnds(c));
  }
  cutOff(c: Chat): boolean {
    return isCutOff(c, this.transcripts[c.id]);
  }
  // In Night mode the app goes on with what a limit cut or holds in this chat, on its own account (engine/limits.ts, goesOn).
  goesOnAtNight(c: Chat): boolean {
    return !!this.app.night?.since && !c.found && !c.openElsewhere && this.account(c.accountId).provider !== 'local';
  }
  // The limit resets at a known time, the rules let the app move the chat, or Night mode goes on with it.
  private limitEnds(c: Chat): boolean {
    const { handover } = effectiveRules(this.app.rules, c.projectId, c.taskId);
    return !!this.limitReset(c) || (!!handover && handover.mode !== 'off' && handover.accounts.length > 0) || this.goesOnAtNight(c);
  }
  // What the badges count: it waits for the user's answer, or something went wrong that they have not seen yet.
  needsYou(c: Chat): boolean {
    if (this.offline) return false;
    if (this.waitsForYou(c) || c.needs?.length) return true;
    const trouble = troubleOf(c);
    return !!trouble && !this.seen.includes(trouble);
  }
  // What every count of the chats at work counts: one that needs the user is counted there.
  atWork(c: Chat): boolean {
    return !this.offline && isWorking(c) && !this.needsYou(c);
  }
  // How many of its agents failed since the user looked.
  failed(c: Chat): number {
    return this.offline ? 0 : failedSince(c).length;
  }
  // What a working chat does and for how long, once that passes a minute, e.g. "Running node --test · 3 min".
  longStep(c: Chat): string | null {
    if (this.offline) return null;
    if (c.step?.text.startsWith('Waiting for ')) return stepText(c)!;
    const ms = c.step ? this.now - Date.parse(c.step.since) : 0;
    // Cut here, so that a long command never pushes the time off the card.
    const text = c.step && (c.step.text.length > 32 ? `${c.step.text.slice(0, 31).trimEnd()}…` : c.step.text);
    if (c.quietSince) return `${silentFor(span(this.now - Date.parse(c.quietSince)))}${text ? `: ${text}` : ''}`;
    if (!isWorking(c) || !text) return null;
    return ms >= MIN ? `${text} · ${span(ms)}` : text === agentsAtWork(workingAgents(c).length) ? text : null;
  }
  kids(id: Id): Chat[] {
    return this.kidsOf.get(id) ?? [];
  }
  // A chat counts on the map and in the tree unless its task is done.
  live(c: Chat): boolean {
    const t = this.task(c.taskId);
    return !t || t.status !== 'done';
  }
  // Where a chat stands, on Home as on the map: in its task, among those open in the user's own terminals, or with the shared
  // chats. One that a command started stands where the chat that ran the command does.
  private readonly stands = new Map<Id, Id | 'terminals' | 'shared'>();
  standsIn(c: Chat, path: readonly Id[] = []): Id | 'terminals' | 'shared' {
    const known = this.stands.get(c.id);
    if (known) return known;
    const by = c.found === 'command' && !path.includes(c.id) ? this.chat(c.parentId) : undefined;
    const task = this.task(c.taskId);
    const at =
      by && by.projectId === c.projectId && this.live(by)
        ? this.standsIn(by, [...path, c.id])
        : task?.status === 'open' || task?.status === 'suggested'
          ? task.id
          : c.found || c.openElsewhere
            ? 'terminals'
            : 'shared';
    this.stands.set(c.id, at);
    return at;
  }
  openTasks(projectId: Id): Task[] {
    return this.app.tasks.filter((t) => t.projectId === projectId && t.status === 'open');
  }
  roundTrips(x: Id, y: Id): number {
    return this.pairCount.get(x < y ? x + '|' + y : y + '|' + x) ?? 0;
  }
  modelInfo(c: Chat): ModelInfo | undefined {
    return matchModel(c.model, this.account(c.accountId).models);
  }
  modelLabel(c: Chat): string {
    return modelLabelOf(c.model, this.account(c.accountId).models);
  }
  // Accounts chats can be opened on now: not missing their CLI, not signed out or signing out.
  get usableAccounts(): Account[] {
    return this.accounts.filter((a) => !accountProblem(a) && a.auth?.kind !== 'signing_out');
  }
  ctxPct(c: Chat): number | null {
    return c.contextTokens != null && c.contextWindow ? Math.min(100, Math.round((c.contextTokens / c.contextWindow) * 100)) : null;
  }
  // How full its context is, or how much it holds while nobody knows how large that is.
  ctxText(c: Chat): string | null {
    const pct = this.ctxPct(c);
    return pct !== null ? `${pct}% context` : c.contextTokens ? `${tok(c.contextTokens)} in context` : null;
  }
  // warm: the prompt cache still holds, so the next message is cheap.
  heat(c: Chat): 'warm' | 'cold' | null {
    if (!c.warmUntil || this.account(c.accountId).provider !== 'claude') return null;
    return Date.parse(c.warmUntil) > this.now ? 'warm' : 'cold';
  }
  // When its limit resets, if anybody has said so.
  limitReset(c: Chat): string | null {
    if (c.limitResetsAt && !c.limitGuess) return c.limitResetsAt;
    const l = this.limits(this.accountOf(c).id);
    if (c.limitModel) return modelResetsAt(l?.models?.[c.limitModel], this.now);
    const full = [l?.fiveHour, l?.weekly].filter((w) => w && w.usedPct >= 100 && w.resetsAt);
    return full[0]?.resetsAt ?? null;
  }

  // The newest lines of a chat, with the older ones that still count.
  linesOf(id: Id): TranscriptEvent[] {
    return present(this.transcripts[id] ?? [], this.past[id]);
  }

  infoOf(c: Chat): ChatInfo {
    const hit = this.info.get(c.id);
    if (hit) return hit;
    const events = this.linesOf(c.id);
    const items = events.map((e) => e.item);
    // Permission requests of the current turn, and of agents from before it, minus the ones answered. Only a chat in
    // needs_permission has any: the engine keeps that state until the last one is answered,
    // and a chat that went idle without a turn_end (an engine restart) has none left.
    let open: Pending[] = [];
    let asks: OpenQuestion[] = [];
    let turnFrom = 0; // seq of the last turn boundary
    for (const e of events) {
      const it = e.item;
      if (it.type === 'permission_request') open = [...open.filter((p) => p.requestId !== it.requestId), { requestId: it.requestId, tool: it.tool, input: it.input, about: it.about }];
      else if (it.type === 'permission_about') open = open.map((p) => (p.requestId === it.requestId ? { ...p, about: it.about } : p));
      else if (it.type === 'permission_closed') open = open.filter((p) => p.requestId !== it.requestId);
      else if (it.type === 'question') asks.push({ requestId: it.requestId, questions: it.questions, raw: it.raw ?? null });
      else if (it.type === 'question_answered') asks = asks.filter((q) => q.requestId !== it.requestId);
      else if (it.type === 'user_text') turnFrom = e.seq; // what is open stays so: the engine records its answer
      else if (it.type === 'turn_end') {
        const stays = (id: string) => !!it.open?.includes(id); // of an agent that works on
        open = open.filter((p) => OWN_REQUESTS.includes(p.tool) || stays(p.requestId)); // the app's own outlives the turn too
        asks = asks.filter((q) => stays(q.requestId));
        turnFrom = e.seq;
      }
    }
    const answered = new Set((this.answered[c.id] ?? []).filter((a) => a.seq >= turnFrom).map((a) => a.requestId));
    open = this.offline || c.state !== 'needs_permission' ? [] : open.filter((p) => !answered.has(p.requestId) && (!OWN_REQUESTS.includes(p.tool) || c.openRequests?.some((o) => o.requestId === p.requestId)));
    asks = this.offline || (c.state !== 'asked_you' && c.state !== 'needs_permission') ? [] : asks.filter((q) => !answered.has(q.requestId));
    // Jobs it was given: messages in its transcript, or the log's messages when the transcript is not loaded.
    const sent = this.app.messages.filter((m) => m.to === c.id && (m.kind === 'ask' || m.kind === 'tell' || m.kind === 'open_chat' || m.kind === 'user')).length;
    const jobs = Math.max(sent, askedOf(this.transcripts[c.id] ?? [], this.past[c.id]));
    // What outlived a quit, a stop or a limit waits for its next turn, which nothing starts by itself.
    const waits = this.offline || isRunning(c) || c.openElsewhere ? 0 : this.app.messages.filter((m) => m.to === c.id && m.status === 'queued' && m.from !== 'app').length;
    const need = this.offline ? null : needOf(c);
    const does = need && restsOnYou(c) ? null : this.doing(c, items, open[0] ?? null, asks[0] ?? null);
    const doing = [does, need].filter(Boolean).join(' · ');
    const info: ChatInfo = { doing: waits ? `${waits} message${waits > 1 ? 's wait' : ' waits'} · ${doing}` : doing, open, asks, jobs };
    this.info.set(c.id, info);
    return info;
  }

  private doing(c: Chat, items: TranscriptItem[], pending: Pending | null, ask: OpenQuestion | null): string {
    if (this.offline) return 'Not known: not connected to the engine';
    if (c.screenWaits) return `Needs you: ${asSettings(c.screenWaits)}`;
    if (c.asksTrust) return BEHIND;
    if (pending) return `Needs you: wants to ${wantsTo(pending.tool, pending.input)}`;
    if (asksThere(c)) return `Needs you: answer it in ${foundPlace(c)}`;
    const long = this.longStep(c);
    if (long) return long;
    if (ask?.questions[0]) return `Asked you: ${preview(ask.questions[0].question)}`;
    if (agentsGoOn(c)) return agentsAtWork(workingAgents(c).length);
    const lastSaid = [...items].reverse().find((i) => i.type === 'assistant_text');
    switch (c.state) {
      case 'needs_permission':
        return 'Needs you: your permission';
      case 'asked_you': {
        const text = lastSaid?.type === 'assistant_text' ? lastSaid.text : '';
        const q = text.split(/(?<=[.?!])\s+/).reverse().find((s) => s.endsWith('?'));
        return 'Asked you: ' + (preview(q ?? text) || 'open the chat to answer');
      }
      case 'waiting_for_chat':
        return this.waitsFor(c);
      case 'account_limit': {
        const at = this.limitReset(c);
        if (c.limitModel) {
          const label = modelLimitLabel(c.limitModel);
          const accName = this.account(c.accountId).name;
          return at ? `${label} limit on ${accName}, resets ${resetTime(at, this.now)}` : `${label} limit on ${accName}`;
        }
        return at ? `Account limit, resets ${resetTime(at, this.now)}` : 'Account limit reached';
      }
      case 'crashed': {
        const err = [...items].reverse().find((i) => i.type === 'error');
        return err?.type === 'error' ? failedFor(asSettings(err.text)) : failedFor('open it to see what happened');
      }
      case 'stopped':
        return c.stopping ? 'Stopping' : 'Stopped: write to it to go on';
      case 'starting':
        return 'Starting';
      case 'finished_unread': {
        if (this.cutOff(c)) return CUT_OFF_SAYS;
        const note = interruptedBy(items);
        if (note) return note;
        return lastSaid?.type === 'assistant_text' ? 'Done: ' + preview(lastSaid.text) : 'Done';
      }
    }
    if (staysCutOff(c)) return CUT_OFF_SAYS;
    if (c.state !== 'working') {
      const note = interruptedBy(items);
      if (note) return note;
    }
    // As in the chat view's rows: a call with no result after a turn end, the app's note of a cut, or in a chat that does not run is stopped.
    let ended = c.state !== 'working';
    let quit = false;
    const results = new Set<string>();
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i]!;
      if (it.type === 'turn_end') ended = true;
      if (it.type === 'note' && cutOf(it.text)) {
        ended = true;
        if (cutOf(it.text) === 'quit') quit = true;
      }
      if (it.type === 'tool_result') results.add(it.callId);
      if (it.type === 'tool_call' && it.subagentOf) continue; // its agent's line says it
      if (it.type === 'tool_call' && ended && !results.has(it.callId)) return quit ? CUT_OFF_SAYS : 'Stopped';
      // Its result is in and nothing came since: it thinks, whatever tool came last, or the turn ended there.
      if (it.type === 'tool_call' && results.has(it.callId)) return c.state === 'working' ? (stepText(c) ?? 'Thinking') : 'Done';
      if (it.type === 'tool_call') return describeTool(it.name, it.input);
      if (it.type === 'assistant_text') return preview(it.text);
      if (it.type === 'user_text') return c.state === 'working' ? 'Reading a new message' : 'Done';
    }
    return c.state === 'working' ? (stepText(c) ?? 'Working') : c.lastTurnAt ? 'Done' : SIGNS.new.label;
  }

  // Jobs a master gave its chats: to a chat it had already (an ask or tell) or to a new one (open_chat).
  // Only chat-to-chat jobs from a chat that opened chats count; with the message's reason when it has one.
  handedOut(): { same: number; fresh: number } {
    const masters = new Set(this.app.chats.flatMap((c) => (c.parentId ? [c.parentId] : [])));
    for (const m of this.app.messages) if (m.kind === 'open_chat' && m.from !== 'user') masters.add(m.from);
    let same = 0;
    let fresh = 0;
    const parent = new Map(this.app.chats.map((c) => [c.id, c.parentId]));
    const firstJob = new Set<string>(); // open_chat carries no job: the next ask or tell to that chat is its first
    for (const m of this.app.messages) {
      if (m.from === 'user' || m.from === 'app' || m.to === 'user' || !masters.has(m.from)) continue;
      const pair = `${m.from}>${m.to}`;
      if (m.kind === 'open_chat') {
        fresh++;
        firstJob.add(pair);
      } else if ((m.kind === 'ask' || m.kind === 'tell') && parent.get(m.from) !== m.to) {
        if (firstJob.delete(pair)) continue;
        same++;
      }
    }
    return { same, fresh };
  }
}

// A card's "what it knows" as chips: a short list ("the parser, its tests") splits at its commas; anything else splits
// only between sentences, so no chip ends mid-sentence or inside brackets or quotes.
export function knowsParts(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+(?=[A-Z0-9"'(`])/) // "e.g. not" is no sentence end
    .map((s) => s.trim())
    .filter(Boolean)
    .flatMap((sentence) => {
      const parts = sentence.split(/,\s+/);
      const list = parts.length > 1 && !/[()[\]{}"'`:;]/.test(sentence) && parts.every((p) => p.length <= 40 && p.split(/\s+/).length <= 6);
      return list ? parts.map((p) => p.replace(/[.!?]$/, '')) : [sentence];
    });
}
