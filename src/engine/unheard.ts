// Did an agent of a task warn of something that matters to the user, and did nobody tell him? When a task is ready to merge or to push,
// one question goes to a model without tools (unheard-ways.ts): the agents' reports, and what he was told by the lead, or by another chat
// where he wrote to it himself.
// - It spends the user's limits, so: once for each state of a task's record, also when it fails and over a restart; only what is newer
//   than the last question, a report or a word of the lead, leads to another one. The answer writes neither, so it cannot loop. At
//   most so many a day as Settings say, and none while Night mode is on.
// - A lead that is not in the task has others too, and talks all day. Its words lead to a question only while a finding stands there that
//   they could take away, only when they speak of this task, ten minutes after the last question at the soonest, and twice until something
//   is reported again. When the work ends, that lead may still have to get the report, or be in the turn that got it, about to tell him:
//   nothing is asked until that turn ends, or for ten minutes. When the user opens the task himself, any words of it do, but no sooner either.
// - Nothing by itself about what was written before the app looked for this the first time: an update must not spend anything.
// - On the account whose chat leads the task: that chat got the same reports. One that this account may not see stays out.
// - What others wrote is material. Only words that stand in a report are shown, taken from the report.
// - No chat hears of it. That he was not told is a guess of the model: nothing here says it as a fact.
import { randomUUID } from 'node:crypto';
import {
  UNHEARD_MOST,
  usedAccount,
  type Account,
  type Chat,
  type EngineEvent,
  type Id,
  type IsoTime,
  type OutsideText,
  type Provider,
  type Task,
  type Unheard,
  type UnheardFinding,
  type UnheardSetting,
  type UnheardWhy,
} from '../shared/protocol.js';
import { appError } from '../shared/clean.js';
import { chatsWords } from '../shared/others.js';
import type { AgentOf } from '../shared/sayings.js';
import { flat, holdsQuote, sameQuote, sentQuote } from '../shared/quote.js';
import { cutTo, whole } from '../shared/text.js';
import type { LoneAnswer, LoneQuestion, LoneUsage } from './adapters/types.js';
import { sinceTheUser } from './provenance.js';
import { isMap, isNumber, isText, listOf, saved } from './saved.js';
import { collect, newReports, pauses, reportsChanged, reportsOf, type Said, saysMore, sayings, SayingsIn } from './sayings.js';
import type { Store } from './store.js';
import { timesIn } from './trail.js';
import { TaskNames } from './unheard-about.js';
import { QUESTIONS, SYSTEM, WAYS } from './unheard-ways.js';

const SETTLE_MS = 3_000; // after the last chat came to rest
const LEAD_LETTERS = 40_000; // of what the user was told: one that is cut makes the model say that he was not told
const NEWEST_LETTERS = 4_000; // of these for the lead's newest words, before all else
const FIRST_WORDS = 3; // of the lead after each report
const PULL_LETTERS = 20_000;
const MOST_LETTERS = 120_000; // of one question: about 46,000 tokens
const QUOTE = { min: 10, max: 1_500 };
const EARLIER = 20;
const ASKS = 50; // the lead's last ones, of which one may be open
const TELLS_MS = 10 * 60_000; // that a lead outside the task has to get what its work came to, and to tell him
const AGAIN_MS = 10 * 60_000; // from one question to the next that only words of a lead outside the task lead to
const AGAIN_MOST = 2; // of these, until something is reported again
const [ON, MOST, ASKED, SINCE] = ['unheard', 'unheardMost', 'unheardAsked', 'unheardSince']; // settings
const WIDER = 'unheardWider'; // since when the agents of a lead outside the task count, its words, and who gives the work as the lead
const GONE = 'unheardGone '; // and the id of a task: the findings that went unanswered. A setting, as the window must not get them
const AGAIN = 'unheardAgain '; // the same: when it was asked about last, and how often since the newest report by words alone
const LIMIT_MS = 3_600_000; // that a limit counts whose reset nobody knows
const LATER: ReadonlySet<UnheardWhy | undefined> = new Set(['before', 'none', 'off', 'rules', 'provider', 'account', 'night', 'limit', 'cap']);

/* ---------- the material ---------- */

export interface HeardReport {
  by: UnheardFinding['by'];
  name: string; // of the agent, or of the chat that was asked
  at: IsoTime;
  text: string;
  place: UnheardFinding['place'];
  agent?: string; // the call that started it
  messageId?: Id; // of a chat's answer
  got?: boolean; // by a lead that is not in the task
}
export interface ToldWords {
  chatId: Id;
  name: string | null; // null: the lead
  at: IsoTime;
  text: string;
  place: UnheardFinding['place'];
  about?: boolean; // it speaks of this task. Only of a lead that is not in it, which has others too
}
export interface Material {
  title: string;
  reports: readonly HeardReport[]; // oldest first
  told: readonly ToldWords[]; // oldest first
  pull: string | null;
}

const clock = (at: IsoTime): string => new Date(at).toTimeString().slice(0, 5);
// No text can end its part and begin another one.
const inside = (text: string): string => text.trim().replace(/^([^\S\n]*)={5}/gm, '$1= ===');
const name = (text: string): string => inside(cutTo(text.replace(/\s+/g, ' '), 80));

// All of it, when there is room. Of a long talk: the lead's newest words, as they can be what led to the question; what speaks of this
// task; the lead's first words after each report; and of the rest the newest.
export function toldIn({ reports, told }: Pick<Material, 'reports' | 'told'>, most = LEAD_LETTERS): ToldWords[] {
  if (told.reduce((n, w) => n + w.text.length, 0) <= most) return [...told];
  const keep = new Set<ToldWords>();
  let left = most;
  const take = (w: ToldWords) => void (!keep.has(w) && (left -= w.text.length, keep.add(w)));
  const lead = told.filter((w) => w.name === null);
  let room = NEWEST_LETTERS;
  for (const w of lead.toReversed()) {
    room -= w.text.length;
    if (keep.size && room < 0) break;
    take(w);
  }
  const after = reports.toReversed().flatMap((r) => lead.filter((x) => x.at > r.at).slice(0, FIRST_WORDS));
  for (const w of [...told.filter((x) => x.about).reverse(), ...after, ...told.toReversed()]) if (w.text.length <= left) take(w);
  return told.filter((w) => keep.has(w));
}

// Null: what the lead told leaves no room for the newest report. Reports go in whole; of too many the oldest stay out: what was settled
// since is then not asked about.
export function materialOf(m: Material): { text: string; reports: readonly HeardReport[] } | null {
  const told = toldIn(m);
  const pull = m.pull && cutTo(m.pull, PULL_LETTERS);
  let left = MOST_LETTERS - told.reduce((n, w) => n + w.text.length, 0) - (pull?.length ?? 0);
  const fits = m.reports.toReversed().findIndex((r) => (left -= r.text.length) < 0);
  const reports = fits < 0 ? m.reports : m.reports.slice(m.reports.length - fits);
  if (!reports.length) return null;
  const text = [
    `TASK: ${name(m.title)}\n`,
    ...reports.map((r, i) => `===== AGENT REPORT ${i + 1} of ${reports.length} (${name(r.name)}, ${clock(r.at)}) =====\n${inside(r.text)}\n`),
    '===== WHAT THE LEAD TOLD THE USER =====',
    told.map((w) => `[${clock(w.at)}] ${w.name === null ? '' : `${name(w.name)}: `}${inside(w.text)}`).join('\n\n') || '(nothing)',
    '\n===== PULL REQUEST TEXT (the user was not told this) =====',
    (pull && inside(pull)) || '(no pull request)',
    '\n===== END =====',
  ].join('\n');
  return { text, reports };
}

/* ---------- the answer ---------- */

function sentences(text: string): string[] {
  const out: string[] = [];
  for (const s of text.split(/(?<=[.!?…])\s+/)) {
    if (out.length && (out.at(-1)!.length < QUOTE.min || s.length < QUOTE.min)) out.push(`${out.pop()!} ${s}`);
    else out.push(s);
  }
  return out;
}

// These words as they stand in the text, sentence by sentence. Null: one of them does not.
export function wordsIn(text: string, quote: unknown): string | null {
  const wanted = isText(quote) ? flat(quote).text.trim() : '';
  if (wanted.length < QUOTE.min || wanted.length > QUOTE.max) return null;
  const all = flat(text);
  const parts: [from: number, to: number][] = [];
  for (const s of all.text.includes(wanted) ? [wanted] : sentences(wanted)) {
    const i = all.text.indexOf(s);
    if (i < 0) return null;
    let [from, to] = [all.at[i]!, all.at[i + s.length - 1]! + 1];
    while (from > 0 && '*`'.includes(text[from - 1]!)) from--;
    while (to < text.length && '*`'.includes(text[to]!)) to++;
    parts.push([from, to]);
  }
  const shown: [number, number][] = [];
  for (const [from, to] of parts.sort((a, b) => a[0] - b[0])) {
    const last = shown.at(-1);
    if (last && (from <= last[1] || /^[\s>•\d.)-]*$/.test(text.slice(last[1], from)))) last[1] = Math.max(last[1], to);
    else shown.push([from, to]);
  }
  return shown.map(([from, to]) => text.slice(from, to)).join(' … ');
}

// How many more warnings the model counted beside the two that it may give.
export function moreIn(answer: string): number {
  try {
    const { unheard, more } = JSON.parse(answer.slice(answer.indexOf('{'), answer.lastIndexOf('}') + 1)) as { unheard?: unknown; more?: unknown };
    if (!Array.isArray(unheard) || unheard.length < 2) return 0;
    return unheard.length - 2 + (Number.isInteger(more) && (more as number) > 0 && (more as number) < 100 ? (more as number) : 0);
  } catch {
    return 0;
  }
}

const KINDS: readonly UnheardFinding['kind'][] = ['open', 'never real', 'decision'];

// What of the model's answer counts: at most two, and only words of a report. Null: it cannot be read.
export function findingsIn(answer: string, reports: readonly HeardReport[], told: readonly ToldWords[]): UnheardFinding[] | null {
  let list: unknown;
  try {
    list = (JSON.parse(answer.slice(answer.indexOf('{'), answer.lastIndexOf('}') + 1)) as { unheard?: unknown }).unheard;
  } catch {
    return null;
  }
  if (!Array.isArray(list)) return null;
  const out: UnheardFinding[] = [];
  for (const x of list.slice(0, 2)) {
    const kind = isMap(x) && KINDS.find((k) => k === x.kind);
    const place = <T extends { text: string }>(all: readonly T[], quote: unknown) => {
      for (const from of all.toReversed()) {
        const text = wordsIn(from.text, quote);
        if (text) return { from, text };
      }
      return null;
    };
    const said = kind && place(reports, x.agent_words);
    if (!said || out.some((f) => sameQuote(f.text, said.text))) continue;
    const { by, at, place: where } = said.from;
    const more = place(told, (x as Record<string, unknown>).chat_words);
    out.push({
      ...{ id: randomUUID(), kind, by, at, text: said.text, place: where },
      told: more && { chatId: more.from.chatId, at: more.from.at, text: more.text, place: more.from.place },
    });
  }
  return out;
}

/* ---------- in the engine ---------- */

export interface UnheardDeps {
  store: Store;
  now(): number;
  task(id: Id): Task | undefined;
  tasks(): Iterable<Task>;
  chat(id: Id): Chat | undefined; // also one that was removed
  chats(): Iterable<Chat>; // with those
  // Who leads it. from: that chat is outside the task, and led it since then.
  lead(task: Task): { chat: Chat; from: IsoTime | null } | null;
  account(id: Id | null): Account | undefined;
  sees(accountId: Id, chat: Chat): boolean;
  rests(task: Task): boolean; // nobody is at it, as far as the engine knows without git
  ready(task: Task): Promise<boolean>; // to merge or to push, as the app says it to the user
  night(): boolean;
  forbidden(): string | null; // the company's rules switch it off
  refuses(task: Task, account: Account, model: string): string | null; // the rules, for this account and model there
  cannotRun(account: Account): string | null;
  full(accountId: Id, model: string): { full: boolean; resetsAt: string | null };
  pullWords(taskId: Id): Promise<{ title: string; text: string } | null>; // when the app has them
  ask(account: Account, question: LoneQuestion, signal: AbortSignal): Promise<LoneAnswer>;
  outsideAt(line: { chatId: Id; seq: number; at: IsoTime }, agent: string): Promise<OutsideText | null>; // what that chat, or an agent of its, had from outside then
  used(task: Task, accountId: Id, usage: LoneUsage | null): void;
  save(task: Task): void;
  emit(event: EngineEvent): void;
  log(line: string): void;
}

// The record of a task as it is now.
interface TaskRecord {
  reports: HeardReport[];
  told: ToldWords[];
  leftOut: number;
  apart: number; // Unheard.apart
  agents: ReadonlySet<string>; // of a lead that is not in it: those whose order names this task
}
interface Seen {
  report: IsoTime | null; // the newest of the reports
  got: IsoTime | null; // the newest of those that the lead outside the task got
  agents: ReadonlySet<string>; // TaskRecord.agents
  word: IsoTime | null; // of the lead's words
  about: IsoTime | null; // of those of its words that speak of this task, when it is not in it
  apart: number;
}
interface Not {
  why: UnheardWhy;
  until?: IsoTime;
  says?: string;
}
// What a lead outside a task said and got, with the tasks that its words and orders name, and its agents.
interface Talk {
  said: (Said & { named: Set<Id> })[];
  agents: ReadonlyMap<string, AgentOf> | undefined;
}
type Lead = { chat: Chat; from: IsoTime | null; accountId: Id | null };

const dayOf = (ms: number): string => {
  const d = new Date(ms);
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].join('-');
};
const newest = (all: readonly { at: IsoTime }[]): IsoTime | null => all.reduce<IsoTime | null>((n, x) => (n && n > x.at ? n : x.at), null);
const seenIn = ({ reports, told, apart, agents }: Pick<TaskRecord, 'reports' | 'told' | 'apart' | 'agents'>): Seen => {
  const words = told.filter((w) => w.name === null);
  return { report: newest(reports), got: newest(reports.filter((r) => r.got)), agents, word: newest(words), about: newest(words.filter((w) => w.about)), apart };
};
// Is there something left of the last answer that he may not have heard?
const isOpen = (u: Unheard | undefined): boolean => !!u?.answer?.findings.some((f) => !f.did);
// The newest report, or word of the lead, when the answer that is there does not know it. was: what it said until now.
const newerThan = (u: Unheard | undefined, was: IsoTime | null | undefined, at: IsoTime | null): IsoTime | null => {
  if (!u?.answer) return null;
  if (!at) return was ?? null; // behind a wall now
  return was || (u.asked && at > u.asked) ? at : null;
};
const TURNS: Chat['state'][] = ['starting', 'working', 'waiting_for_chat'];
const RESTS: Chat['state'][] = ['idle', 'finished_unread', 'stopped', 'crashed', 'account_limit'];

export class UnheardLook {
  private readonly source: SayingsIn;
  private readonly seen = new Map<Id, Seen & { mark: string; of: string; seq: number }>(); // by task, as it was read last
  private readonly due = new Set<Id>();
  private readonly later = new Set<Id>(); // words of a lead outside the task came too soon after the last question
  private readonly opens = new Set<Id>(); // he opened it after such words
  private talk: { chatId: Id; from: IsoTime; mark: string; projectId: Id; got: Talk } | null = null; // of the lead outside that was read last: many tasks can have it
  private readonly stop = new AbortController();
  private timer: NodeJS.Timeout | null = null;
  private busy: Promise<void> | null = null; // one task after the other
  private told = '';
  private readonly limits = new Map<Id, number>(); // by account: a question met one that the app did not know, until then

  constructor(
    private readonly deps: UnheardDeps,
    private readonly settleMs = SETTLE_MS,
  ) {
    this.source = new SayingsIn(deps.store);
    this.told = JSON.stringify(this.setting);
  }

  // Once the tasks are there. The app ended while the model read: that question counts as asked.
  start(): void {
    const { store } = this.deps;
    const unset = [SINCE, WIDER].filter((key) => !store.setting(key));
    if (unset.length) {
      // Of each chat the last line: the clock can have been moved back since.
      const last = store.db.prepare('SELECT MAX((SELECT at FROM transcript WHERE chat_id = chats.id ORDER BY seq DESC LIMIT 1)) AS at FROM chats').get()?.at;
      for (const key of unset) store.putSetting(key, isText(last) && last > this.iso() ? last : this.iso());
    }
    for (const t of this.deps.tasks()) {
      this.wasCut(t);
      if (t.unheard?.toldSince && isOpen(t.unheard)) this.later.add(t.id);
    }
  }

  private wasCut(task: Task): void {
    if (task.unheard?.state === 'asking') this.put(task, { ...task.unheard, state: 'not', why: 'failed', at: this.iso() });
  }

  async shutdown(): Promise<void> {
    this.stop.abort(new Error('The app is closing.'));
    if (this.timer) clearTimeout(this.timer);
    await this.busy;
  }

  /* ---------- the setting ---------- */

  get setting(): UnheardSetting {
    const { store } = this.deps;
    const most = UNHEARD_MOST.find((n) => String(n) === store.setting(MOST)) ?? 20;
    const ways = Object.entries(WAYS).map(([provider, w]) => ({ provider: provider as Provider, model: w.name, effort: w.effort }));
    return { on: store.setting(ON) !== 'off', most, today: this.today, ways, fixed: this.deps.forbidden() };
  }

  set({ on, most }: { on?: unknown; most?: unknown }): void {
    if (most !== undefined && !UNHEARD_MOST.some((n) => n === most)) throw new Error(`It can be ${UNHEARD_MOST.join(', ')} a day.`);
    if (most !== undefined) this.deps.store.putSetting(MOST, String(most));
    if (typeof on === 'boolean') this.deps.store.putSetting(ON, on ? 'on' : 'off');
    this.turn();
  }

  private get today(): number {
    const was = saved(this.deps.store, ASKED);
    return isMap(was) && was.day === dayOf(this.deps.now()) && isNumber(was.n) ? was.n : 0;
  }

  private tell(): void {
    const now = JSON.stringify(this.setting);
    if (now === this.told) return;
    this.told = now;
    this.deps.emit({ type: 'unheard', unheard: this.setting });
  }

  /* ---------- when to look ---------- */

  // Every event of the engine comes by here: no disk, and no git.
  saw(event: EngineEvent): void {
    if (event.type === 'task') this.soon(event.task.id);
    else if (event.type === 'chat') {
      const { id, taskId, state } = event.chat;
      if (!RESTS.includes(state)) return;
      if (taskId) this.soon(taskId);
      for (const c of this.deps.chats()) if (c.parentId === id && c.taskId && c.taskId !== taskId) this.soon(c.taskId);
    } else if (event.type === 'message') {
      const m = event.message;
      if (m.from === 'user' && m.kind === 'user' && !m.byApp && m.status !== 'failed' && m.status !== 'dropped') this.sent(m.to, m.text, m.at);
    } else if (event.type === 'transcript') {
      const { chatId, at, item } = event.event;
      if (item.type === 'user_text' && item.from === 'user' && !item.messageId) this.sent(chatId, item.text, at); // typed on the chat's own screen
    }
  }

  // Night mode, a limit, a rule or the day can have changed: what waits for that is looked at again.
  turn(): void {
    this.tell();
    for (const t of this.deps.tasks()) if (t.unheard?.state === 'asking' || (t.unheard?.state === 'not' && LATER.has(t.unheard.why)) || this.later.has(t.id)) this.soon(t.id);
  }

  soon(taskId: Id): void {
    if (this.deps.task(taskId)?.status !== 'open') return;
    this.due.add(taskId);
    this.wait();
  }

  private wait(): void {
    if (this.timer || this.busy || !this.due.size || this.stop.signal.aborted) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.busy = this.run().finally(() => {
        this.busy = null;
        this.talk = null;
        this.wait();
      });
    }, this.settleMs);
    this.timer.unref();
  }

  private async run(): Promise<void> {
    for (const id of [...this.due]) {
      this.due.delete(id);
      if (this.stop.signal.aborted) return;
      try {
        await this.look(id);
      } catch (err) {
        if (!this.stop.signal.aborted) this.deps.log(`looking for what the user may not have heard failed: ${appError(err)}`);
      }
    }
  }

  // The task, when nobody is at it, and who leads it.
  private resting(id: Id): { task: Task; lead: Lead } | null {
    const task = this.deps.task(id);
    const lead = task && !task.merged && this.deps.rests(task) && this.leadOf(task);
    return lead ? { task, lead } : null;
  }

  private leadOf(task: Task): Lead | null {
    const lead = task.status === 'open' ? this.deps.lead(task) : null;
    return lead && { ...lead, accountId: usedAccount(lead.chat) };
  }

  private async look(id: Id): Promise<void> {
    const its = this.deps.task(id);
    if (!its) return;
    this.wasCut(its); // none is asked about now, as one follows the other: its project came back into the app like this
    // Also while somebody is at work: that the lead told him is news at once, and leads to no question then.
    const leads = its.unheard && this.leadOf(its);
    if (leads) {
      const { word, apart } = await this.timesOf(its, leads);
      const u = its.unheard!;
      const toldSince = newerThan(u, u.toldSince, word);
      if (u.toldSince !== toldSince || (u.apart ?? 0) !== apart) this.put(its, { ...u, toldSince, apart });
    }
    const found = this.resting(id);
    if (!found) return;
    const { task, lead } = found;
    const seen = await this.timesOf(task, lead);
    const was = task.unheard;
    const newest = this.newestOf(task, lead, seen);
    if (newest && was?.asked && newest <= was.asked) {
      // That was asked. A wall that stood in front of it is gone: does the answer know all of it, or had the last question none?
      const { asked, answer, newer, toldSince } = was;
      if (was.why === 'none') this.put(task, answer && !newer && !(toldSince && toldSince <= asked) ? { ...was, state: 'answered' } : { ...was, why: 'failed' });
      return;
    }
    const not = this.whyNot(task, lead, newest);
    const newer = newerThan(was, was?.newer, seen.report);
    const same = () => {
      const u = task.unheard;
      return !!not && u?.state === 'not' && u.why === not.why && u.until === not.until && u.says === not.says && u.newer === newer && u.leadId === lead.chat.id;
    };
    if ((!not || not.why === 'none') && this.mayTell(task, lead, seen)) return void this.later.add(id);
    if (same() || !(await this.deps.ready(task)) || this.stop.signal.aborted) return;
    if (not) return void (same() || this.put(task, { ...this.kept(task), ...not, state: 'not', at: this.iso(), leadId: lead.chat.id, newer, apart: seen.apart }));
    await this.ask(id);
  }

  // The work of the task has ended, and its lead outside it still has to get the report, or is in the turn that got it and may be writing it
  // to him just now. One that is at something else holds nothing: its last turn, which got the report, is over. Nor does one that waits for him.
  private mayTell(task: Task, { chat, from }: Lead, { got, agents }: Seen): boolean {
    if (!from || ![...TURNS, 'idle', 'finished_unread'].includes(chat.state)) return false;
    const { store } = this.deps;
    const its = [...this.deps.chats()].filter((c) => c.taskId === task.id);
    const isIts = (id: Id) => its.some((c) => c.id === id);
    const onWay = store.messagesTo(chat.id, 'answer', 'queued').filter((m) => isIts(m.from));
    const ended = [got, ...its.map((c) => c.lastTurnAt), ...onWay.map((m) => m.at)].reduce<IsoTime>((a, b) => (b && b > a ? b : a), '');
    if (!ended || this.deps.now() >= Date.parse(ended) + TELLS_MS) return false;
    if (chat.agents?.some((a) => a.state === 'working' && agents.has(a.callId))) return true;
    if (!TURNS.includes(chat.state)) return false;
    // A report that came between two turns is for the one that began then.
    if (got && got > (chat.lastTurnAt ?? '')) return true;
    return onWay.length > 0 || store.asksOf(chat.id, from, null, ASKS).some((m) => ['queued', 'delivered'].includes(m.status) && isIts(m.to));
  }

  // The newest of what leads to a question. Null: there is no report.
  private newestOf(task: Task, lead: Lead, seen: Seen): IsoTime | null {
    const { report, word } = seen;
    if (!report) return null;
    this.later.delete(task.id);
    const { asked, newer, leadId } = task.unheard ?? {};
    // Only this version counts what was there before it: that is nothing new.
    const old = (at: IsoTime) => at <= (this.deps.store.setting(WIDER) ?? '') && !newer && !this.opens.has(task.id);
    if (!lead.from) {
      const last = word && word > report ? word : report;
      return asked && last > asked && leadId !== lead.chat.id && old(last) ? asked : last;
    }
    if (!asked || (report > asked && !old(report))) return report;
    if (!isOpen(task.unheard)) return asked;
    const opened = this.opens.has(task.id);
    const said = opened ? word : seen.about;
    const { at, n } = this.again(task.id, report);
    if (!said || said <= asked || old(said) || (n >= AGAIN_MOST && !opened)) return asked;
    if (this.deps.now() < at + AGAIN_MS) {
      this.later.add(task.id);
      return asked;
    }
    return said;
  }

  // When the last question about it was, and how often only words led to one since this report.
  private again(id: Id, report: IsoTime | null): { at: number; n: number } {
    const was = saved(this.deps.store, AGAIN + id);
    if (!isMap(was) || !isNumber(was.at)) return { at: 0, n: 0 };
    return { at: Math.min(was.at, this.deps.now()), n: was.report === report && isNumber(was.n) ? was.n : 0 };
  }

  private kept(task: Task): Pick<Unheard, 'asked' | 'newer' | 'toldSince' | 'answer' | 'earlier' | 'apart'> {
    const { asked = null, newer = null, toldSince = null, answer = null, earlier = [], apart = 0 } = task.unheard ?? {};
    return { asked, newer, toldSince, answer, earlier, apart };
  }

  private whyNot(task: Task, lead: Lead, newest: IsoTime | null): Not | null {
    const { deps } = this;
    if (!newest) return { why: 'none' };
    const fixed = deps.forbidden();
    if (fixed) return { why: 'rules', says: fixed };
    const { on, most, today } = this.setting;
    if (!on) return { why: 'off' };
    const account = deps.account(lead.accountId);
    const { asked, why } = task.unheard ?? {};
    const since = deps.store.setting(why && ['before', 'none', 'provider'].includes(why) ? WIDER : SINCE) ?? '';
    const old = !task.unheardOpened && !asked && newest <= since;
    if (!account && old) return { why: 'before' };
    if (!account) return { why: 'account', says: `It is not known on which account "${lead.chat.name}" works.` };
    const way = WAYS[account.provider];
    if (!way) return { why: 'provider' };
    const refused = deps.refuses(task, account, way.model);
    if (refused) return { why: 'rules', says: refused };
    if (old) return { why: 'before' };
    const cannot = deps.cannotRun(account);
    if (cannot) return { why: 'account', says: cannot };
    if (deps.night()) return { why: 'night' };
    const { full, resetsAt } = deps.full(account.id, way.model);
    if (full) return { why: 'limit', ...(resetsAt ? { until: resetsAt } : {}) };
    const met = this.limits.get(account.id);
    if (met && met > deps.now()) return { why: 'limit', until: new Date(met).toISOString() };
    return today >= most ? { why: 'cap' } : null;
  }

  /* ---------- the record ---------- */

  private readonly known = { chat: (id: Id) => this.deps.chat(id), task: (id: Id) => this.deps.task(id), chats: () => this.deps.chats() };

  // Only the times, and from memory while nothing was written.
  private async timesOf(task: Task, lead: Lead): Promise<Seen> {
    const was = this.seen.get(task.id);
    // What the reports of others need: a wall can go up or down. And what a lead says and gets that is not in the task, and what this one is called.
    const unseen = [...this.deps.chats()].filter((c) => lead.accountId && !this.deps.sees(lead.accountId, c)).map((c) => c.id);
    const outside = lead.from ? [this.source.answersTo(lead.chat.id), task.name, task.branch, task.worktreePath, task.pull?.number] : [];
    const of = [lead.chat.id, lead.accountId, ...outside, ...unseen].join(' ');
    const seq = lead.from ? this.deps.store.lastSeq(lead.chat.id) : 0;
    if (was?.of === of && (seq === was.seq || !(await saysMore(this.deps.store, lead.chat.id, was.seq)))) {
      was.seq = seq;
      const { changed, mark } = await reportsChanged(this.deps.store, this.known, task.id, was.mark);
      was.mark = mark;
      if (!changed) return was;
    }
    const { mark, ...r } = await this.read(task, lead);
    const seen = { mark, of, seq, ...seenIn(r) };
    this.seen.set(task.id, seen);
    return seen;
  }

  private async read(task: Task, { chat: lead, from, accountId }: Lead): Promise<TaskRecord & { mark: string }> {
    const { deps, known } = this;
    const { store } = deps;
    const { since, reports: all, told: words, mark } = await reportsOf(store, known, task.id);
    const nameOf = (id: Id) => deps.chat(id)?.name ?? 'A chat';
    let reports = all.map(
      ({ by, at, text, place, messageId }): HeardReport => ({
        ...{ by: { chatId: by.chatId, ...(by.agent ? { agent: by.agent.name } : {}) }, name: by.agent?.name ?? nameOf(by.chatId), at, text, place },
        ...(by.agent ? { agent: by.agent.callId } : { messageId }),
      }),
    );
    let told = words.map((w): ToldWords => ({ chatId: w.chatId, name: null, at: w.at, text: w.text, place: { chatId: w.chatId, seq: w.seq } }));
    let apart = 0;
    const theirs = new Set<string>();
    if (from) {
      // The record of the task has nothing of a lead that is not in it, and nothing that its chats said before they had an agent.
      const its = (id: Id, at: IsoTime) => timesIn(deps.chat(id)!, known.task).some((t) => t.id === task.id && at >= t.from && (!t.to || at <= t.to));
      const unasked = since ? [] : (await sayings(store, known, { of: { taskId: task.id }, from })).filter((s) => s.kind === 'words');
      for (const s of unasked) if (typeof s.from !== 'string' && !s.from.agent) told.push({ chatId: s.from.chatId, name: null, at: s.at, text: s.text, place: { chatId: s.from.chatId, seq: s.seq! } });
      const { said, agents } = await this.talkOf(lead.id, from, task.projectId);
      const isNew = newReports();
      const orders = new Map<string, Set<Id>>(); // of its own agents: the tasks that they name
      const strangers = new Set<string>();
      let speaks = false; // of this task: what it heard or gave out last was about it
      for (const s of said) {
        const reported = isNew(s);
        const to = s.to && typeof s.to !== 'string' ? s.to : null;
        if (s.from === 'user' && s.kind === 'order') speaks = s.named.has(task.id);
        if (typeof s.from === 'string') continue;
        const { chatId, agent } = s.from;
        if (s.kind === 'order' && to?.agent) {
          // One without a name for it works for the one that started it.
          orders.set(to.agent, new Set([...(orders.get(to.agent) ?? (agent && orders.get(agent)) ?? []), ...s.named]));
          speaks = s.named.has(task.id);
        } else if (s.kind === 'words' && !agent) {
          told.push({ chatId, name: null, at: s.at, text: s.text, place: { chatId, seq: s.seq! }, about: s.named.size ? s.named.has(task.id) : speaks });
        } else if (reported && agent) {
          const of = orders.get(agent);
          speaks = !!of?.has(task.id);
          const name = agents?.get(agent)?.name ?? 'Subagent';
          if (of?.size === 1 && speaks) reports.push({ by: { chatId, agent: name }, name, at: s.at, text: s.text, place: { chatId, seq: s.seq! }, agent, got: true });
          else if (of?.size !== 1) strangers.add(agent);
        } else if (['ask', 'tell', 'answer', 'note'].includes(s.kind)) {
          const other = chatId === lead.id ? to?.chatId : chatId;
          speaks = !!other && !!deps.chat(other) && its(other, s.at);
          if (s.kind === 'answer' && chatId !== lead.id && to?.chatId === lead.id && speaks) {
            reports.push({ by: { chatId }, name: nameOf(chatId), at: s.at, text: s.text, place: { chatId, seq: this.source.lastUpTo(chatId, s.at) || 1 }, messageId: s.messageId, got: true });
          }
        }
      }
      apart = strangers.size;
      for (const [agent, of] of orders) if (of.has(task.id)) theirs.add(agent);
    }
    const sees = ({ chatId }: { chatId: Id }) => {
      const c = deps.chat(chatId);
      return !!c && !!accountId && deps.sees(accountId, c);
    };
    const count = reports.length;
    reports = reports.filter((r) => sees(r.by)).sort((a, b) => a.at.localeCompare(b.at));
    // The lead speaks to the user. Another chat works for the lead: what it remarks meanwhile stands where he does not read, and would let its
    // warnings pass for told. So its words count only where he wrote to it himself, and not when they are its answer to a chat too, which
    // is that report. What it asked him or showed him counts always.
    const answers = reports.filter((r) => !r.by.agent).map((r) => ({ chatId: r.by.chatId, text: r.text }));
    told = told
      .filter((w) => sees(w) && (w.chatId === lead.id || this.source.line(w.chatId, w.place.seq)?.item.type !== 'assistant_text' || (this.source.worksFor(w.chatId, w.place.seq) === 'user' && !answers.some((a) => a.chatId === w.chatId && holdsQuote(a.text, w.text)))))
      .map((w) => (w.chatId === lead.id ? w : { ...w, name: nameOf(w.chatId) }))
      .sort((a, b) => a.at.localeCompare(b.at));
    return { reports, told, leftOut: count - reports.length, apart, agents: theirs, mark };
  }

  // Read once for all its tasks, as they are looked at one after the other.
  private async talkOf(chatId: Id, from: IsoTime, projectId: Id): Promise<Talk> {
    const { store, tasks, chats } = this.deps;
    const mark = `${store.lastSeq(chatId)} ${this.source.answersTo(chatId)}`;
    const was = this.talk;
    if (was?.chatId !== chatId || was.mark !== mark || was.projectId !== projectId || was.from > from) {
      const { said: all, agents } = await collect(store, this.known, { of: { chatId }, from });
      const names = new TaskNames([...tasks()].filter((t) => t.projectId === projectId), chats());
      const pause = pauses();
      const said: Talk['said'] = [];
      for (const s of all) {
        said.push({ ...s, named: s.kind === 'words' || s.kind === 'order' ? names.in(s.text) : new Set() });
        await pause();
      }
      this.talk = { chatId, from, mark, projectId, got: { said, agents: agents.get(chatId) } };
    }
    const { got } = this.talk!;
    return { ...got, said: got.said.filter((s) => s.at >= from) };
  }

  /* ---------- the question ---------- */

  private async ask(id: Id): Promise<void> {
    const { deps } = this;
    const before = this.resting(id);
    if (!before) return;
    const words = await deps.pullWords(id);
    const record = await this.read(before.task, before.lead);
    const { reports: all, told, leftOut, apart } = record;
    // Nobody knows which of the task's chats wrote it: behind a wall it stays out.
    const open = [...deps.chats()].every((c) => !timesIn(c, deps.task).some((t) => t.id === id) || (before.lead.accountId && deps.sees(before.lead.accountId, c)));
    const pull = open ? words : null;
    // Reading took a moment: once more, right before it costs something.
    const found = this.resting(id);
    const seen = seenIn(record);
    if (!found || this.stop.signal.aborted) return;
    const { task, lead } = found;
    const newestNow = this.newestOf(task, lead, seen);
    if (lead.chat.id !== before.lead.chat.id || this.whyNot(task, lead, newestNow) || this.mayTell(task, lead, seen) || (task.unheard?.asked ?? '') >= newestNow!) {
      this.seen.delete(id); // it says something else than what is in memory
      this.due.add(id);
      return;
    }
    const asked = newest([...all, ...told.filter((w) => w.name === null)]);
    const u = task.unheard;
    const base = { ...this.kept(task), leadId: lead.chat.id, asked, newer: newerThan(u, u?.newer, seen.report), toldSince: newerThan(u, u?.toldSince, seen.word), apart };
    const material = materialOf({ title: pull?.title || task.name, reports: all, told, pull: pull?.text ?? null });
    if (!material) return this.put(task, { ...base, state: 'not', why: 'big', at: this.iso() }); // nothing was spent, and only something newer can change it
    const account = deps.account(lead.accountId)!;
    const way = WAYS[account.provider]!;
    const n = this.again(id, seen.report).n + (u?.asked && u.asked >= seen.report! ? 1 : 0);
    this.opens.delete(id);
    deps.store.atomic(() => {
      if (lead.from) deps.store.putSetting(AGAIN + id, JSON.stringify({ at: deps.now(), n, report: seen.report }));
      deps.store.putSetting(ASKED, JSON.stringify({ day: dayOf(deps.now()), n: this.today + 1 }));
      this.put(task, { ...base, state: 'asking', at: this.iso() });
    });
    this.tell();
    // Its `@path` and the like would be taken for a wish of the user's.
    const text = whole(`${QUESTIONS[way.questions[0]!]}\n\n${chatsWords(material.text)}`);
    const got = await deps.ask(account, { model: way.model, effort: way.effort, system: SYSTEM, text }, this.stop.signal).catch((): LoneAnswer => ({ why: 'failed' }));
    if (this.stop.signal.aborted) return; // the next start of the app says that it failed
    const { usage } = got;
    if (usage || !('why' in got) || got.why === 'failed') deps.used(task, account.id, usage ?? null);
    if ('why' in got && got.why === 'limit') this.limits.set(account.id, Date.parse(got.resetsAt ?? '') || deps.now() + LIMIT_MS);
    const more = 'why' in got ? 0 : moreIn(got.text);
    const findings = 'why' in got ? null : findingsIn(got.text, material.reports, toldIn({ reports: material.reports, told }));
    for (const f of findings ?? []) {
      const outside = await this.outsideOf(material.reports.find((r) => r.place.chatId === f.place.chatId && r.place.seq === f.place.seq && r.at === f.at)!);
      if (outside) f.outside = outside;
    }
    if (deps.task(id) !== task || this.stop.signal.aborted) return;
    const { earlier, answer: last } = this.kept(task); // he may have said meanwhile what he knows
    const at = this.iso();
    const none = (not: Not) => this.put(task, { ...base, answer: last, earlier, ...not, state: 'not', at });
    if ('why' in got) return none({ why: got.why, ...(got.resetsAt ? { until: got.resetsAt } : {}) });
    if (!findings) return none({ why: 'unreadable' });
    const acted = [...(last?.findings ?? []), ...earlier].filter((f) => f.did);
    for (const f of findings) {
      const did = acted.find((x) => sameQuote(x.text, f.text))?.did;
      if (did) f.did = did;
    }
    const gone = (last?.findings ?? []).filter((f) => !f.did && !findings.some((x) => sameQuote(x.text, f.text)));
    if (gone.length) deps.store.putSetting(GONE + id, JSON.stringify([...gone, ...this.gone(id)].slice(0, EARLIER)));
    this.put(task, {
      ...{ state: 'answered', at, leadId: lead.chat.id, asked, newer: null, toldSince: null, apart },
      answer: { at, model: way.name, reports: material.reports.length, leftOut: leftOut + all.length - material.reports.length, findings, ...(more ? { more } : {}) },
      earlier: acted.filter((x) => !findings.some((f) => sameQuote(x.text, f.text))).slice(0, EARLIER),
    });
  }

  // What its writer had from outside when it wrote it.
  private outsideOf({ by, at, place, agent, messageId }: HeardReport): Promise<OutsideText | null> | OutsideText | null {
    if (agent) return this.deps.outsideAt({ ...place, at }, agent);
    const m = messageId && this.deps.store.getMessage(messageId);
    return (m ? (m.readOutside ?? m.heardOutside) : sinceTheUser(this.deps.chat(by.chatId))) ?? null;
  }

  private put(task: Task, unheard: Unheard): void {
    const { why, until, says, apart, ...rest } = unheard;
    task.unheard = { ...rest, ...(apart ? { apart } : {}), ...(rest.state === 'not' ? { why, ...(until ? { until } : {}), ...(says ? { says } : {}) } : {}) };
    this.deps.save(task);
  }

  private iso(): IsoTime {
    return new Date(this.deps.now()).toISOString();
  }

  /* ---------- what the user did with it ---------- */

  opened(task: Task): void {
    if (task.status !== 'open') return;
    if (task.unheard?.toldSince && isOpen(task.unheard)) {
      this.opens.add(task.id);
      return this.soon(task.id);
    }
    if (task.unheardOpened || task.unheard?.asked) return;
    task.unheardOpened = true;
    this.deps.save(task);
    this.soon(task.id);
  }

  know(task: Task, id: Id, on: boolean): void {
    const of = (f: UnheardFinding): UnheardFinding => {
      if (f.id !== id || (on ? f.did?.what === 'known' : f.did?.what !== 'known')) return f;
      const { did: _, ...rest } = f;
      return on ? { ...rest, did: { what: 'known', at: this.iso() } } : rest;
    };
    this.change(task, of);
  }

  // Findings of the task that a later answer did not have, the last ones.
  private gone(id: Id): Pick<UnheardFinding, 'text' | 'outside'>[] {
    return listOf(saved(this.deps.store, GONE + id), (f): f is UnheardFinding => isMap(f) && isText(f.text));
  }

  // Do the words of findings stand in this text of the user's? He can have them in a field since an answer before the last one. outside:
  // one of them had some.
  quoted(text: string): { outside?: OutsideText } | null {
    const all = [...this.deps.tasks()].flatMap(({ id, unheard: u }) => (u?.answer ? [...u.answer.findings, ...u.earlier, ...this.gone(id)] : [])).filter((f) => sentQuote(text, f.text));
    const outside = all.find((f) => f.outside)?.outside;
    return all.length ? (outside ? { outside } : {}) : null;
  }

  // Did he send the words of a finding to a chat?
  private sent(chatId: Id, text: string, at: IsoTime): void {
    for (const t of this.deps.tasks()) {
      const { answer } = t.unheard ?? {};
      if (!answer?.findings.length || at < answer.at) continue;
      this.change(t, (f) => (sentQuote(text, f.text) && !(f.did && f.did.at >= at) ? { ...f, did: { what: chatId === t.coderChatId ? 'back' : 'asked', at, chatId } } : f));
    }
  }

  private change(task: Task, of: (f: UnheardFinding) => UnheardFinding): void {
    const u = task.unheard;
    if (!u) return;
    const [findings, earlier] = [u.answer?.findings.map(of), u.earlier.map(of).filter((f) => f.did)];
    if (findings?.every((f, i) => f === u.answer!.findings[i]) !== false && earlier.length === u.earlier.length && earlier.every((f, i) => f === u.earlier[i])) return;
    this.put(task, { ...u, answer: u.answer && { ...u.answer, findings: findings! }, earlier });
  }
}
