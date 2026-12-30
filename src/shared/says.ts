// What stands under the name of a chat or a task: one true sentence, and where it comes from. Here is the one place that decides
// which. The engine keeps the few words it needs of each chat (Chat.words, made by `heard` from the lines of its transcript),
// so that a page can show all chats without loading their transcripts. Pure.
import { span, toolArgs, WAITS_FOR_USER } from './describe.js';
import { cutByHim, cutOf, INTERRUPTED_THERE, OTHER_SESSION } from './cuts.js';
import { OWN_REQUESTS, type Chat, type ChatAgent, type ChatWords, type Id, type IsoTime, type Message, type TranscriptItem } from './protocol.js';
import { ownWords, withoutNote } from './own-words.js';
import { howItRuns, readRequest } from './request.js';
import { modelLimitLabel } from './models.js';
import { askedAtEnd, orderOf, plain, sentenceOf, short } from './sentence.js';

/* ---------- the sentence ---------- */

export interface Says {
  // asks: what it wants from the user. failed: what went wrong. said: the last sentence it wrote that tells something.
  // you-asked: what the user asked it for, as it has said nothing about that yet.
  kind: 'asks' | 'failed' | 'said' | 'you-asked';
  text: string; // whole sentences, one line, no Markdown
  at: IsoTime | null; // when that was written: show its age
  quoted: boolean; // the words of the chat (or, for you-asked, the user's); false: the app's words, no quotation marks
  chatId: Id; // whose sentence it is: of a task, one of its chats
  // It is from the middle of work that goes on or was cut: no result, and a page must not show it like one.
  goesOn?: true;
  // Its last answer, from before it got its newest order: put the time in front, so that nobody reads it as the state of that.
  old?: true;
  before?: true; // it answered after this, but with no more than "Understood." or a table: put the age behind it
  to?: string; // the text is only "No." or "Done.": this is what it answers
  over?: { chatId: Id; at: IsoTime }; // of a task: that chat only said that it is ready, so these are the words of the one who did it
  asks?: true; // said: its last message ended with this question, and nobody wrote to it since
  byChat?: true; // you-asked, to: not the user asked it, but a command of another chat
}

export interface Around {
  now?: number;
  account?: (id: Id) => string; // its name
  clock?: (at: IsoTime) => string; // a time as the page writes it: "11:37"
  until?: (at: IsoTime) => string; // one to come: "today at 20:07"
}

// An account, or a model on it, without room. Never "full": half of those who read "5h full" beside "58% left" took it for all
// of it left. The time stands in the same sentence, as "until 5:34 PM" alone is read both ways too. until: '' when nobody knows.
export const usedUp = (until: string): string => `used up${until ? ` until ${until}` : ''}`;
export const modelOn = (model: string | null | undefined, account: string): string => (model ? `${modelLimitLabel(model)} on ${account}` : account);

// A chat whose CLI ended with an error, on every page. Why stands behind it or in the sentence below.
export const FAILED = 'Failed';
export const failedFor = (why: string | null | undefined): string => (why ? `${FAILED}: ${why}` : `${FAILED}.`);
// Another chat of its project holds the question whether that is trusted (Chat.asksTrust): this one starts with the same answer.
export const BEHIND = 'Starts once you trust the project';
// One at work without a sign for long. Not "stuck": it may only be slow.
export const SILENT = 'Silent';
export const silentFor = (time: string): string => `${SILENT} for ${time}`;

type Ends = NonNullable<ChatWords['ends']>;
const rests = (c: Chat): boolean => c.state === 'idle' || c.state === 'finished_unread';
type Working = { state: Chat['state']; agents?: readonly { state: ChatAgent['state'] }[] };
const works = (c: Working): boolean => ['starting', 'working', 'waiting_for_chat', 'needs_permission', 'asked_you'].includes(c.state) || !!c.agents?.some((a) => a.state === 'working');
export const isBusy = works; // it or an agent of it: also one that waits for a chat, or for the user in the middle of its turn
const asksOutside = (c: Chat): boolean => (!!c.found || c.openElsewhere) && c.step?.text === WAITS_FOR_USER;

// The call that waits for his permission where the chat is open outside the app. Null: none does, or several are open, and nobody says which.
export function asksFor(c: Chat): { id: string; text: string } | null {
  const [call, ...others] = asksOutside(c) && !c.words?.asks ? (c.words?.calls ?? []) : [];
  return call?.text && !others.length ? { id: call.id, text: call.text } : null;
}

function asksNow(c: Chat): Omit<Says, 'chatId'> | null {
  const w = c.words;
  if (c.screenWaits) return { kind: 'asks', text: c.screenWaits, at: null, quoted: false };
  const there = asksOutside(c);
  if (there || c.state === 'asked_you' || c.state === 'needs_permission') {
    if (w?.asks) return { kind: 'asks', text: w.asks.text, at: w.asks.at, quoted: !w.asks.byApp };
    if (there) return { kind: 'asks', text: asksFor(c)?.text ?? 'It asks you something.', at: c.step!.since, quoted: false };
    // It asked in its text: the sentence with the question mark is in its last answer.
    if (c.state === 'asked_you' && w?.said) return { kind: 'asks', text: w.said.text, at: w.said.at, quoted: true };
    return { kind: 'asks', text: c.state === 'asked_you' ? 'It asks you something.' : 'It wants your permission.', at: null, quoted: false };
  }
  const need = c.needs?.at(-1);
  return need ? { kind: 'asks', text: short(plain(need.what)), at: need.at, quoted: true } : null;
}

// The last command of its work failed, and nobody wrote to it since. Of a task its verdict says it: a check that failed there, and that
// nothing settled (verdict.ts).
export const commandFailed = (c: Pick<Chat, 'failedCommand' | 'taskId'> & Working): boolean => !!c.failedCommand && !c.taskId && !works(c);
// Until when it is used up; null where nobody said so, and once that time is over.
export const limitUntil = (c: Pick<Chat, 'limitResetsAt' | 'limitGuess'>, now: number): IsoTime | null => (c.limitResetsAt && !c.limitGuess && Date.parse(c.limitResetsAt) > now ? c.limitResetsAt : null);

function failedNow(c: Chat, { now = Date.now(), account, until }: Around): Omit<Says, 'chatId'> | null {
  const why = c.words?.failed;
  if (c.quietSince) return { kind: 'failed', text: `${silentFor(span(now - Date.parse(c.quietSince)))}.`, at: c.quietSince, quoted: false };
  const ends = limitUntil(c, now);
  if (c.state === 'account_limit') return { kind: 'failed', text: `${modelOn(c.limitModel, account?.(c.accountId) ?? 'its account').replace(/^i/, 'I')} is ${usedUp(ends && until ? until(ends) : '')}.`, at: c.lastTurnAt, quoted: false };
  if (c.state === 'crashed' || (why && !works(c))) return { kind: 'failed', text: failedFor(why?.text), at: why?.at ?? c.lastTurnAt, quoted: false };
  if (commandFailed(c)) return { kind: 'failed', text: `The command “${short(plain(`\`${c.failedCommand!.split('\n')[0]!}\``), 80)}” failed.`, at: c.lastTurnAt, quoted: false };
  return null;
}

// The question to the user that a turn of it ended with, until he answers it or puts it away: also while the chat works on for
// another chat, or after that, however long. It keeps nothing standing still, so it is no 'asks'. Not once its terminal is closed:
// nobody can answer there. The Claude app keeps a chat whose CLI it has ended.
export function endedAsking(c: Chat): Ends | null {
  const { ends: last, failed, answeredAt = '', orderAt = '', orderBy, hisAt } = c.words ?? {};
  const stopped = (x: Ends) => !!c.stoppedAt && c.stoppedAt >= x.at;
  if (!last || stopped(last) || (c.closedAt && c.found !== 'claude_app') || c.found === 'command' || asksNow(c)) return null;
  // Nobody saw the end of its turn, or nobody knows that he ever wrote to a chat that another one started: then what anybody
  // writes to it takes the question away. A version that does not know of it keeps it while the chat goes on.
  const others = !!c.startedBy && !hisAt;
  if (others && orderBy === 'chat') return null;
  if ((others || !last.over) && last.at === answeredAt && last.at >= orderAt && !failed && rests(c) && !works(c) && !c.quietSince) return last;
  const ends = last.over ? last : last.before;
  return !ends || others || stopped(ends) || c.state === 'stopped' ? null : ends;
}

// Before `line`, the first start with a version that keeps it for as long, a question went after three days once the chat had gone on.
// One that had gone then does not come back. w: the words as they were at that moment, or at one before it.
export function withoutGone(w: ChatWords, line: IsoTime): ChatWords {
  const gone = (x: Ends) => ((w.answeredAt ?? '') > x.at || (w.orderAt ?? '') > x.at) && Date.parse(line) - Date.parse(x.at) >= NEWS_FOR;
  const { ends, ...rest } = w;
  if (ends?.over && gone(ends)) return rest;
  return ends?.before && gone(ends.before) ? { ...w, ends: { ...ends, before: undefined } } : w;
}

// The last thing that it said ends with that question. Else what it said after it is the news, and the question stands beside it.
export function endsAsking(c: Chat): Ends | null {
  const ends = works(c) ? null : endedAsking(c);
  return ends && ends.at === c.words?.answeredAt ? ends : null;
}

// When the user cancelled its last turn in its terminal, where nothing came after that. Null: he did not.
export function canceledThere(c: Pick<Chat, 'state' | 'words'>): IsoTime | null {
  const { canceledAt, orderAt = '', answeredAt = '' } = c.words ?? {};
  return c.state === 'idle' && canceledAt && canceledAt >= orderAt && canceledAt >= answeredAt ? canceledAt : null;
}

// Null: nobody has said anything yet, not even an order.
export function chatSays(c: Chat, around: Around = {}): Says | null {
  const first = asksNow(c) ?? failedNow(c, around);
  if (first) return { ...first, text: c.taskId && !first.quoted ? first.text.replace(/^It (?=wants |has |asks )/, () => `${c.name} `) : first.text, chatId: c.id }; // in a task one must know who
  const ends = endsAsking(c);
  if (ends) return { kind: 'said', text: ends.text, at: ends.at, quoted: true, chatId: c.id, asks: true };
  const { said, asked, orderAt = '', answeredAt = '', shortAt = '' } = c.words ?? {};
  const by = asked?.byChat ? { byChat: true as const } : {};
  const toThat = !!said && !!asked && asked.at === orderAt && said.at >= orderAt;
  if (!said || (asked && (said.weak || (said.word && toThat)))) return asked ? { kind: 'you-asked', text: asked.text, at: asked.at, quoted: true, chatId: c.id, ...by } : null;
  return {
    kind: 'said',
    text: said.text,
    at: said.at,
    quoted: true,
    chatId: c.id,
    ...(said.midWork || works(c) ? { goesOn: true as const } : {}),
    ...(said.at < shortAt ? { before: true as const } : said.at < orderAt ? { old: true as const } : said.at < answeredAt ? { before: true as const } : {}),
    ...(said.verdict && toThat ? { to: asked.text, ...by } : {}),
  };
}

// It rests, and nobody has said anything there: it is new, on every page, also when a turn has ended. One whose words the app does not
// know has only that turn to tell.
export const saidNothing = (c: Chat): boolean => rests(c) && !chatSays(c) && !(c.words ? c.words.answeredAt : c.lastTurnAt);

const AGED = 10 * 60_000; // what it said while it works is news for so long

// All of it as the line under a name, with the age where the sentence alone would mislead.
export function lineOf(s: Says, { now = Date.now(), clock }: Around = {}): string {
  if (s.kind === 'you-asked') return `${s.byChat ? 'It was asked' : 'You asked'}: ${s.text}`;
  if (s.kind !== 'said' || !s.at) return s.text;
  if (s.asks) return `Ended with a question: ${s.text}`;
  if (s.to) return `Its answer to “${s.to}”: ${s.text}`;
  if (s.old) return `Its last answer, ${clock?.(s.at) ?? `${span(now - Date.parse(s.at))} ago`}: ${s.text}`;
  return s.before || (s.goesOn && now - Date.parse(s.at) >= AGED) ? `${s.text} (${span(now - Date.parse(s.at))} ago)` : s.text;
}

// "It is ready for you.", "Done.", "Hazır.": the work has ended, and nothing of what came out. Only when that is all of it.
const ENDS = '(?:ready|done|finished|complete|completed)';
const ONLY_READY = [
  new RegExp(`^(?:(?:it|this|that|everything|all(?: of it)?|the (?:task|work|branch|change|code))(?:['’]s| is| are) (?:all |now )?|all )?${ENDS}(?: and ${ENDS})?(?: now| here)?(?: (?:for (?:you|your review|review|the merge)|to (?:be merged|merge|push|review)))?[.!]?$`, 'i'),
  /^(?:(?:hepsi|her şey|iş|görev|artık|şimdi|senin için) )*(?:hazır|bitti|tamamlandı|tamamdır|tamam)[.!]?$/iu,
];
export const onlyReady = (text: string): boolean => text.length < 160 && ONLY_READY.some((r) => r.test(plain(text).trim()));

// The same for a task or any other work of several chats: what waits or failed, else what its lead said last or the line for
// the user (Message.summary) in what its chats wrote each other since. When that is only "It is ready": what its coder said. messages: those of the app.
export function taskSays(chats: readonly Chat[], messages: readonly Message[] = [], around: Around = {}): Says | null {
  const all = chats.flatMap((c) => chatSays(c, around) ?? []);
  const oldest = (kind: Says['kind']) => all.filter((s) => s.kind === kind).sort((a, b) => (a.at ?? '').localeCompare(b.at ?? ''))[0];
  const ended = all.filter((s) => s.asks).sort((a, b) => a.at!.localeCompare(b.at!))[0];
  const first = oldest('asks') ?? oldest('failed') ?? ended;
  if (first) return first;
  const ids = new Set(chats.map((c) => c.id));
  const goesOn = chats.some(works);
  const newest = (list: Says[]) => list.sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''))[0];
  const leads = new Set(chats.filter((c) => !c.parentId || !ids.has(c.parentId)).map((c) => c.id));
  const said = all.filter((s) => s.kind === 'said');
  const line = messages.findLast((m) => !!m.summary?.trim() && m.status !== 'dropped' && m.status !== 'failed' && ids.has(m.from) && ids.has(m.to));
  const best =
    newest([
      ...said.filter((s) => leads.has(s.chatId)),
      ...(line ? [{ kind: 'said' as const, text: short(plain(line.summary!)), at: line.at, quoted: true, chatId: line.from }] : []),
    ]) ?? newest(said) ?? newest(all);
  if (!best) return null;
  if (best.kind === 'said' && best.at && !goesOn && onlyReady(best.text)) {
    const coders = new Set(chats.filter((c) => c.isCoder).map((c) => c.id));
    const later = new Set(chats.filter((c) => (c.words?.orderAt ?? '') > best.at!).map((c) => c.id)); // a newer order: "ready" was about the answer before it
    const did = said.flatMap(({ old, ...s }) => (s.chatId !== best.chatId && !s.goesOn && (!old || later.has(s.chatId)) && !onlyReady(s.text) ? [s] : []));
    const his = newest(did.filter((s) => coders.has(s.chatId))) ?? newest(did);
    if (his) return { ...his, over: { chatId: best.chatId, at: best.at } };
  }
  return best.kind === 'said' && goesOn ? { ...best, goesOn: true } : best;
}

// So many short questions of one chat to models of one provider stand together, on every page.
export const TOGETHER = 2;

/* ---------- how far it is ---------- */

export interface PlanNow {
  of: number; // steps
  done: number;
  step: { n: number; text: string; since: IsoTime } | null; // the first that runs; null: the chat named none
  next: string | null; // the first that is still open
  at: IsoTime; // when the chat last touched its plan. An order after that is not in it
}

const HANDED_MS = 10_000; // an order that came while the chat worked goes in within this after the end of its turn

// Did the chat and all its agents rest in this time between two turns of it? Agents that are not known any more did.
export function rested([from, to]: [IsoTime, IsoTime], agents: readonly Pick<ChatAgent, 'startedAt' | 'endedAt' | 'wokenAt'>[] = []): boolean {
  let at = Date.parse(from);
  const works = agents.map((a) => [Date.parse(a.wokenAt ?? a.startedAt), a.endedAt ? Date.parse(a.endedAt) : Infinity] as const).sort((a, b) => a[0] - b[0]);
  for (const [begins, ends] of works) {
    if (begins - at >= HANDED_MS) break;
    at = Math.max(at, ends);
  }
  return Date.parse(to) - at >= HANDED_MS;
}

// How far the chat's own plan is, while it or an agent of it works. Null: it rests, all steps are done, the app knows no plan, or
// all of them rested since the chat last touched it, and no chat worked for it meanwhile: what they do now is other work.
export function planNow(c: Chat): PlanNow | null {
  const { steps, at } = c.plan ?? { steps: [], at: '' };
  const done = steps.filter((s) => s.state === 'done').length;
  if (done === steps.length || !works(c) || c.plan?.pauses?.some((p) => rested(p, c.agents))) return null;
  const n = steps.findIndex((s) => s.state === 'now');
  const now = steps[n];
  return { of: steps.length, done, step: now ? { n: n + 1, text: now.text, since: now.since ?? at } : null, next: steps.find((s) => s.state === 'open')?.text ?? null, at };
}

// The same as one line without a time, so not once the user wrote to the chat after it: then nobody knows whether the plan still holds.
export function planSays(c: Chat): string | null {
  const plan = planNow(c);
  return plan?.step && plan.at >= (c.words?.userAt ?? '') ? `Step ${plan.step.n} of ${plan.of}: ${plan.step.text}` : null;
}

/* ---------- the name ---------- */

// What a chat is called on a page. Some chats have no name but the start of their first order, cut off: these show its whole
// first sentence. A name that the user or the CLI gave stays.
export const nameOf = (c: Pick<Chat, 'name' | 'words'>): string => (c.words?.name?.of === c.name ? c.words.name.text : c.name);

// Where several projects or tasks stand on one page: a chat of a task is only "Coder" or "Lead", so its task comes first.
export function nameIn(c: Pick<Chat, 'name' | 'words'>, task: { name: string } | null | undefined): string {
  const own = nameOf(c);
  return !task || own.startsWith(task.name) ? own : `${task.name} · ${own}`;
}

// A name before a colon is the name; the rest says what it is about.
export function nameParts(name: string): [name: string, about: string] {
  const m = /^(.{2,40}?): (.+)$/.exec(name);
  return m ? [m[1]!, m[2]![0]!.toLocaleUpperCase('en') + m[2]!.slice(1)] : [name, ''];
}

/* ---------- new for the user, or earlier ---------- */

const NEWS_FOR = 3 * 24 * 60 * 60_000;

// It rests, its last answer was for the user, and came after they last looked at it: pressed its line here (mark_read), or
// wrote to it, wherever that was. Not what they stopped themselves, not after three days, and not once its task is merged.
// chats: one, or all of a task. The engine keeps when they looked, so it holds over a restart.
export function isNew(chats: readonly Chat[], { now = Date.now(), merged = false }: { now?: number; merged?: boolean } = {}): boolean {
  return !merged && !chats.some(works) && chats.some((c) => newOf(c, now));
}
function newOf(c: Chat, now: number): boolean {
  const { answeredAt, userAt, orderBy } = c.words ?? {};
  if (!answeredAt || c.state === 'stopped' || c.found === 'command' || (orderBy === 'chat' && !c.unread) || now - Date.parse(answeredAt) >= NEWS_FOR) return false;
  return (!userAt || userAt <= answeredAt) && [c.lookedAt, c.stoppedAt].every((at) => !at || at < answeredAt);
}

/* ---------- its agents ---------- */

const STATES = [
  ['failed', 'failed'],
  ['working', 'at work'],
  ['done', 'done'],
  ['stopped', 'stopped'],
] as const;

// Those of the present work: at work, or ended since the chat's last message. The others stay in the list for the day.
export const isPresent = ({ agentsFrom = '' }: { agentsFrom?: IsoTime }, a: { endedAt: IsoTime | null }): boolean => !a.endedAt || a.endedAt > agentsFrom;
export const presentAgents = <A extends { endedAt: IsoTime | null }>(c: { agents?: readonly A[]; agentsFrom?: IsoTime }): A[] => (c.agents ?? []).filter((a) => isPresent(c, a));

// Those that failed since he last looked at their chat or wrote to it, whatever order they were for. The engine keeps when that was, so
// it holds over a restart, after which none is of the present work.
export function failedSince<A extends { state: string; endedAt: IsoTime | null }>(c: { agents?: readonly A[]; lookedAt?: IsoTime; words?: Pick<ChatWords, 'userAt'> }): A[] {
  const seen = Math.max(...[c.lookedAt, c.words?.userAt].map((at) => (at ? Date.parse(at) : 0)));
  return (c.agents ?? []).filter((a) => a.state === 'failed' && a.endedAt && Date.parse(a.endedAt) > seen);
}

// Those that failed since the user's last order to one of these chats, the chats of a task: that they are of an earlier work after a
// restart, that another chat wrote since, and that he looked, ran a command or stopped a turn there takes none of them away. One that ended in
// the very moment of the order is of the work before only if it began before it.
export function failedSinceOrder<A extends Pick<ChatAgent, 'state' | 'startedAt' | 'wokenAt' | 'endedAt'>>(chats: readonly { agents?: readonly A[]; words?: Pick<ChatWords, 'orderAt' | 'orderBy' | 'asked'> }[]): A[] {
  const orders = chats.flatMap(({ words: w }) => [w?.orderBy === 'user' && w.orderAt, !w?.asked?.byChat && w?.asked?.at]);
  const last = Math.max(0, ...orders.map((at) => (at ? Date.parse(at) : 0)));
  return chats.flatMap((c) => (c.agents ?? []).filter((a) => a.state === 'failed' && a.endedAt && (Date.parse(a.endedAt) > last || (Date.parse(a.endedAt) === last && Date.parse(a.wokenAt ?? a.startedAt) === last))));
}

// "41 agents: 1 failed, 38 at work, 2 done". '' for none, and when all of them ended before the chat's newest order.
export function agentsSay(c: { agents?: readonly { state: string; endedAt: IsoTime | null }[]; agentsFrom?: IsoTime; words?: Pick<ChatWords, 'orderAt'> }): string {
  const { words } = c;
  const agents = presentAgents(c);
  const n = agents.length;
  if (!n || agents.every((a) => a.endedAt && a.endedAt < (words?.orderAt ?? ''))) return '';
  const parts = STATES.flatMap(([state, word]) => {
    const of = agents.filter((a) => a.state === state).length;
    return of ? [{ of, word }] : [];
  });
  const all = `${n} ${n === 1 ? 'agent' : 'agents'}`;
  return parts.length === 1 && parts[0]!.of === n ? `${all} ${parts[0]!.word}` : `${all}: ${parts.map((p) => `${p.of} ${p.word}`).join(', ')}`;
}

/* ---------- what is kept of a chat ---------- */

// The engine closes a question in these words when nobody answered it here.
export const NO_ANSWER: readonly string[] = ['Skipped.', 'Closed on its screen.', 'Closed: the chat waits for no answer any more.'];
const QUESTIONS = new Set(['AskUserQuestion', 'ask_question']);
const AGENTS = new Set(['Task', 'Agent', 'invoke_subagent']);
export const FROM_CHAT = /^Message from (?:"[^\n]*?"|another Claude chat): /; // of another chat outside the app, as claude-history.ts writes it

export function wants(tool: string, input: unknown): string {
  const { whole, text, command, file } = readRequest(tool, input);
  if (OWN_REQUESTS.includes(tool)) return whole ? text : 'It wants to go on.';
  if (tool === 'ExitPlanMode') return 'It has a plan and wants your yes.';
  const how = howItRuns(tool, input);
  if (command !== null) return short(`It wants to run${how && ` ${how}`}: ${command.replace(/\s+/g, ' ').trim()}`);
  if (how) return `It wants to run a command ${how}.`;
  if (file !== null) return `It wants to change ${file.split('/').at(-1)}.`;
  const [, server, ...name] = tool.startsWith('mcp__') ? tool.split('__') : [];
  return server ? `It wants to use ${name.join('__').replace(/_/g, ' ')} of ${server.replace(/_/g, ' ')}.` : `It wants to use ${tool}.`;
}

// All that it asks, one after the other.
function questionIn(questions: unknown): string | null {
  const list = Array.isArray(questions) ? (questions as ({ question?: unknown } | null)[]).flatMap((q) => (typeof q?.question === 'string' && q.question.trim() ? [plain(q.question)] : [])) : [];
  return list.length ? short(list.join(' ')) : null;
}

// Its words after one more line of its transcript. The same object when nothing changed that a page shows (`calls` and `seq`
// change in place: they go out with the next step). byChat: a command of another chat runs it, so no prompt is the user's.
// forUser: whether its turn is for the user. Missing: nobody knows, so it is for who wrote to it last.
// outside: it runs outside the app. There each message says whether its turn goes on (goesOn), and only the user reads what it
// ends with: another chat gets its answer as a message.
export function heard(was: ChatWords | undefined, item: TranscriptItem, at: IsoTime, seq: number, byChat = false, forUser?: boolean, outside = false): ChatWords {
  const w = was ?? { seq };
  w.seq = seq;
  switch (item.type) {
    case 'user_text': {
      const words = item.from === 'user' ? ownWords(item.text) : item.text;
      if (!words && item.text) return byChat ? w : { ...w, userAt: at }; // a command of theirs in the shell: the order before it stays
      const rest = asked(item.from === 'user' && !byChat ? answered(w) : left(w));
      if (item.from === 'app') return rest;
      if (item.from !== 'user') return { ...rest, orderAt: at, orderBy: 'chat' };
      const order = orderOf(words);
      return { ...rest, orderAt: at, orderBy: byChat ? 'chat' : 'user', ...(byChat ? {} : { userAt: at, ...(w.userAt ? { hisAt: at } : {}) }), ...(order?.kind === 'tells' ? { asked: { text: order.text, at, ...(byChat ? { byChat: true as const } : {}) } } : {}) };
    }
    case 'assistant_text': {
      if (!item.text.trim()) return w;
      const text = withoutNote(item.text);
      const found = sentenceOf(text);
      const { failed: _failed, ...rest } = unasked(w);
      const next: ChatWords = { ...rest, answeredAt: at };
      const ends = item.goesOn || byChat || !(forUser ?? (w.orderBy !== 'chat' || (outside && !!w.userAt))) ? null : askedAtEnd(text);
      if (ends) next.ends = { id: `ends:${seq}`, text: ends, at, ...(outside && !item.unsure ? { over: true as const } : rest.ends ? { before: rest.ends } : {}) };
      const weak = !found || found.kind === 'heard' || found.kind === 'announces';
      if (weak && found?.kind !== 'announces') next.shortAt = at;
      if (found && (!weak || !w.said || w.said.weak)) next.said = { text: found.text, at, ...(item.goesOn ? { midWork: true as const } : {}), ...(weak ? { weak: true as const } : {}), ...(found.kind === 'verdict' ? { verdict: true as const } : found.kind === 'word' ? { word: true as const } : {}) };
      return next;
    }
    case 'tool_call': {
      const agents = item.subagentOf !== null || AGENTS.has(item.name);
      if (!w.calls?.some((c) => c.id === item.callId)) w.calls = [...(w.calls ?? []), { id: item.callId, ...(agents ? {} : { text: wants(item.name, item.input) }), ...(QUESTIONS.has(item.name) && !item.subagentOf ? { asks: true as const } : {}) }].slice(-50);
      if (item.subagentOf) return w;
      const question = QUESTIONS.has(item.name) ? questionIn((toolArgs(item.input) as { questions?: unknown }).questions) : null;
      const said = w.said && !w.said.midWork && w.said.at >= (w.orderAt ?? '') ? { said: { ...w.said, midWork: true as const } } : {};
      const on = unasked(w);
      return question ? { ...on, ...said, asks: { text: question, at, id: item.callId } } : 'said' in said ? { ...on, ...said } : on;
    }
    case 'tool_result': {
      const he = item.ok && w.calls?.some((c) => c.id === item.callId && c.asks); // answered its question
      if (w.calls) w.calls = w.calls.filter((c) => c.id !== item.callId);
      return closed(he ? answered(w) : w, item.callId);
    }
    case 'question': {
      const question = questionIn(item.questions);
      return { ...w, asks: { text: question ?? 'It asks you something.', at, id: item.requestId, ...(question ? {} : { byApp: true as const }) } };
    }
    case 'permission_request':
      if (w.asks && !w.asks.own) return w; // the oldest one first, as the page shows them
      return { ...w, asks: { text: wants(item.tool, item.input), at, id: item.requestId, byApp: true, ...(OWN_REQUESTS.includes(item.tool) ? { own: true as const } : {}) } };
    case 'question_answered':
      return closed(NO_ANSWER.includes(item.text) ? w : answered(w), item.requestId);
    case 'permission_closed':
      return closed(w, item.requestId);
    case 'turn_end': {
      ownCallsOver(w);
      const { asks, ...rest } = w;
      const next = offCut(asks && !asks.own ? rest : w);
      return !item.cut ? left(next) : item.cut === 'quit' ? { ...cut(next), cutAt: at } : cut(next);
    }
    case 'note': {
      if (item.text === INTERRUPTED_THERE) w.canceledAt = at;
      if (item.text === OTHER_SESSION) return { seq, ...(w.name ? { name: w.name } : {}), userAt: at }; // what is above is not its past any more
      if (FROM_CHAT.test(item.text)) return { ...asked(left(w)), orderAt: at, orderBy: 'chat' };
      const how = cutOf(item.text);
      if (!how) return w;
      ownCallsOver(w);
      const next = how === 'quit' ? { ...cut(w), cutAt: w.cutAt ?? at } : offCut(cut(w));
      return cutByHim(item.text) ? { ...next, userAt: at } : next;
    }
    case 'error':
      return { ...w, failed: { text: sentenceOf(item.text)?.text ?? short(plain(item.text)), at } };
    default:
      return w;
  }
}

// It was asked something new: what it asked and what failed before is over. The app's own request outlives the turn.
function asked(w: ChatWords): ChatWords {
  ownCallsOver(w);
  const { asks, failed: _failed, ...rest } = offCut(unasked(w));
  return asks?.own ? { ...rest, asks } : rest;
}
// Those of its agents go on after its turn.
function ownCallsOver(w: ChatWords): void {
  if (w.calls) w.calls = w.calls.filter((c) => c.id && c.text === undefined);
}
// Lines were left out before the next one: a call can be open that nobody sees here.
export const skipped = (w: ChatWords | undefined): void => {
  if (w && !w.calls?.some((c) => !c.id)) w.calls = [...(w.calls ?? []), { id: '' }];
};
const closed = (w: ChatWords, id: Id): ChatWords => {
  if (w.asks?.id !== id) return w;
  const { asks: _asks, ...rest } = w;
  return rest;
};
// The user wrote to it or answered a newer question: none to him is open.
function answered(w: ChatWords): ChatWords {
  if (!w.ends) return w;
  const { ends: _ends, ...rest } = w;
  return rest;
}
// The turn that ended with the question is over. What comes now is not of that turn: only the user takes the question away.
function left(w: ChatWords): ChatWords {
  if (!w.ends || w.ends.over) return w;
  const { before: _before, ...ends } = w.ends;
  return { ...w, ends: { ...ends, over: true } };
}
// It went on in the same turn: its message with the question was not the last one. The one from before that is still open.
function unasked(w: ChatWords): ChatWords {
  if (!w.ends || w.ends.over) return w;
  return w.ends.before ? { ...w, ends: w.ends.before } : answered(w);
}
const offCut = (w: ChatWords): ChatWords => {
  if (!w.cutAt) return w;
  const { cutAt: _cutAt, ...rest } = w;
  return rest;
};
// A turn that did not end by itself has no result.
const cut = (was: ChatWords): ChatWords => {
  const w = unasked(was);
  return w.said && !w.said.midWork && w.said.at >= (w.orderAt ?? '') ? { ...w, said: { ...w.said, midWork: true } } : w;
};
