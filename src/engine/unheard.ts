// Did an agent of a task warn of something that matters to the user, and did nobody tell him? When a task is ready to merge or to push,
// one question goes to a model without tools (unheard-ways.ts): the agents' reports, and what the chats told him.
// - It spends the user's limits, so: once for each state of a task's record, also when it fails and over a restart; only what is newer
//   than the last question, a report or a word of the lead, leads to another one. The answer writes neither, so it cannot loop. At
//   most so many a day as Settings say, and none while Night mode is on.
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
import { flat, holdsQuote, sameQuote } from '../shared/quote.js';
import { cutTo, whole } from '../shared/text.js';
import type { LoneAnswer, LoneQuestion, LoneUsage } from './adapters/types.js';
import { sinceTheUser } from './provenance.js';
import { isMap, isNumber, isText, saved } from './saved.js';
import { reportsChanged, reportsOf, sayings, SayingsIn } from './sayings.js';
import type { Store } from './store.js';
import { timesIn } from './trail.js';
import { QUESTIONS, SYSTEM, WAYS } from './unheard-ways.js';

const SETTLE_MS = 3_000; // after the last chat came to rest
const LEAD_LETTERS = 14_000; // of what the lead told, but for the first words after each report
const FIRST_WORDS = 3; // of the lead after each report, of any length
const LONG_WORDS = 200;
const PULL_LETTERS = 20_000;
const MOST_LETTERS = 120_000; // of one question: about 46,000 tokens
const QUOTE = { min: 10, max: 1_500 };
const EARLIER = 20;
const [ON, MOST, ASKED] = ['unheard', 'unheardMost', 'unheardAsked']; // settings
const LATER: ReadonlySet<UnheardWhy | undefined> = new Set(['none', 'off', 'rules', 'provider', 'account', 'night', 'limit', 'cap']);

/* ---------- the material ---------- */

export interface HeardReport {
  by: UnheardFinding['by'];
  name: string; // of the agent, or of the chat that was asked
  at: IsoTime;
  text: string;
  place: UnheardFinding['place'];
  outside?: OutsideText;
}
export interface ToldWords {
  chatId: Id;
  name: string | null; // null: the lead
  at: IsoTime;
  text: string;
  place: UnheardFinding['place'];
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

// Of a long talk: the first words of the lead after each report, and of the rest the newest that are long enough to say something.
export function toldIn({ reports, told }: Pick<Material, 'reports' | 'told'>): ToldWords[] {
  const keep = new Set<ToldWords>();
  const lead = told.filter((w) => w.name === null);
  for (const r of reports) for (const w of lead.filter((x) => x.at > r.at).slice(0, FIRST_WORDS)) keep.add(w);
  let letters = [...keep].reduce((n, w) => n + w.text.length, 0);
  for (const w of [...told].reverse()) {
    if (keep.has(w) || w.text.length < LONG_WORDS) continue;
    if (letters + w.text.length > LEAD_LETTERS) break;
    keep.add(w);
    letters += w.text.length;
  }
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
    const { by, at, place: where, outside } = said.from;
    const more = place(told, (x as Record<string, unknown>).chat_words);
    out.push({
      ...{ id: randomUUID(), kind, by, at, text: said.text, place: where },
      told: more && { chatId: more.from.chatId, at: more.from.at, text: more.text, place: more.from.place },
      ...(outside ? { outside } : {}),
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
}
interface Seen {
  newest: IsoTime | null; // newestOf. Null: there is no report
  report: IsoTime | null; // of the reports
}
interface Not {
  why: UnheardWhy;
  until?: IsoTime;
  says?: string;
}
type Lead = { chat: Chat; from: IsoTime | null; accountId: Id | null };

const dayOf = (ms: number): string => {
  const d = new Date(ms);
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].join('-');
};
const newest = (all: readonly { at: IsoTime }[]): IsoTime | null => all.reduce<IsoTime | null>((n, x) => (n && n > x.at ? n : x.at), null);
// What another question needs. A lead that is not in the task speaks of others too: there only a report counts.
const newestOf = (lead: Lead, { reports, told }: Pick<TaskRecord, 'reports' | 'told'>): IsoTime | null =>
  reports.length ? newest([...reports, ...(lead.from ? [] : told.filter((w) => w.name === null))]) : null;
// The newest report, when the answer that is there does not know it.
const newerThan = (u: Unheard | undefined, report: IsoTime | null): IsoTime | null => (u?.answer && report && (u.newer || (u.asked && report > u.asked)) ? report : null);
const RESTS: Chat['state'][] = ['idle', 'finished_unread', 'stopped', 'crashed', 'account_limit'];

export class UnheardLook {
  private readonly source: SayingsIn;
  private readonly seen = new Map<Id, Seen & { mark: string; of: string }>(); // by task, as it was read last
  private readonly due = new Set<Id>();
  private readonly stop = new AbortController();
  private timer: NodeJS.Timeout | null = null;
  private busy: Promise<void> | null = null; // one task after the other
  private told = '';

  constructor(
    private readonly deps: UnheardDeps,
    private readonly settleMs = SETTLE_MS,
  ) {
    this.source = new SayingsIn(deps.store);
    this.told = JSON.stringify(this.setting);
  }

  // Once the tasks are there. The app ended while the model read: that question counts as asked.
  start(): void {
    for (const t of this.deps.tasks()) this.wasCut(t);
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
    for (const t of this.deps.tasks()) if (t.unheard?.state === 'not' && LATER.has(t.unheard.why)) this.soon(t.id);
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
    if (!task || task.status !== 'open' || task.merged || !this.deps.rests(task)) return null;
    const lead = this.deps.lead(task);
    if (!lead) return null;
    return { task, lead: { ...lead, accountId: usedAccount(lead.chat) } };
  }

  private async look(id: Id): Promise<void> {
    const found = this.resting(id);
    if (!found) return;
    const { task, lead } = found;
    this.wasCut(task); // none is asked about now, as one follows the other: its project came back into the app like this
    const seen = await this.timesOf(task, lead);
    const was = task.unheard;
    if (seen.newest && was?.asked && seen.newest <= was.asked) return; // that was asked
    const not = this.whyNot(task, lead, seen);
    const newer = newerThan(was, seen.report);
    const same = () => {
      const u = task.unheard;
      return !!not && u?.state === 'not' && u.why === not.why && u.until === not.until && u.says === not.says && u.newer === newer && u.leadId === lead.chat.id;
    };
    if (same() || !(await this.deps.ready(task)) || this.stop.signal.aborted) return;
    if (not) return void (same() || this.put(task, { ...this.kept(task), ...not, state: 'not', at: this.iso(), leadId: lead.chat.id, newer }));
    await this.ask(id);
  }

  private kept(task: Task): Pick<Unheard, 'asked' | 'newer' | 'toldSince' | 'answer' | 'earlier'> {
    const { asked = null, newer = null, toldSince = null, answer = null, earlier = [] } = task.unheard ?? {};
    return { asked, newer, toldSince, answer, earlier };
  }

  private whyNot(task: Task, lead: Lead, seen: Seen): Not | null {
    const { deps } = this;
    if (!seen.newest) return { why: 'none' };
    const fixed = deps.forbidden();
    if (fixed) return { why: 'rules', says: fixed };
    const { on, most, today } = this.setting;
    if (!on) return { why: 'off' };
    const account = deps.account(lead.accountId);
    if (!account) return { why: 'account', says: `It is not known on which account "${lead.chat.name}" works.` };
    const way = WAYS[account.provider];
    if (!way) return { why: 'provider' };
    const refused = deps.refuses(task, account, way.model);
    if (refused) return { why: 'rules', says: refused };
    const cannot = deps.cannotRun(account);
    if (cannot) return { why: 'account', says: cannot };
    if (deps.night()) return { why: 'night' };
    const { full, resetsAt } = deps.full(account.id, way.model);
    if (full) return { why: 'limit', ...(resetsAt ? { until: resetsAt } : {}) };
    return today >= most ? { why: 'cap' } : null;
  }

  /* ---------- the record ---------- */

  private readonly known = { chat: (id: Id) => this.deps.chat(id), task: (id: Id) => this.deps.task(id), chats: () => this.deps.chats() };

  // Only the times, and from memory while nothing was written.
  private async timesOf(task: Task, lead: Lead): Promise<Seen> {
    const was = this.seen.get(task.id);
    const of = `${lead.chat.id} ${lead.accountId} ${lead.from ? this.source.answersTo(lead.chat.id) : ''}`;
    if (was?.of === of) {
      const { changed, mark } = await reportsChanged(this.deps.store, this.known, task.id, was.mark);
      was.mark = mark;
      if (!changed) return was;
    }
    const { mark, ...r } = await this.read(task, lead);
    const seen = { mark, of, report: newest(r.reports), newest: newestOf(lead, r) };
    this.seen.set(task.id, seen);
    return seen;
  }

  private async read(task: Task, { chat: lead, from, accountId }: Lead): Promise<TaskRecord & { mark: string }> {
    const { deps, known } = this;
    const { store } = deps;
    const { since, reports: all, told: words, mark } = await reportsOf(store, known, task.id);
    const outside = (chatId: Id, messageId?: Id): Pick<HeardReport, 'outside'> => {
      const m = messageId ? store.getMessage(messageId) : undefined;
      const text = m?.readOutside ?? m?.heardOutside ?? sinceTheUser(deps.chat(chatId));
      return text ? { outside: text } : {};
    };
    const nameOf = (id: Id) => deps.chat(id)?.name ?? 'A chat';
    let reports = all.map(
      ({ by, at, text, place, messageId }): HeardReport => ({
        ...{ by: { chatId: by.chatId, ...(by.agent ? { agent: by.agent.name } : {}) }, name: by.agent?.name ?? nameOf(by.chatId), at, text, place },
        ...outside(by.chatId, messageId),
      }),
    );
    let told = words.map((w): ToldWords => ({ chatId: w.chatId, name: null, at: w.at, text: w.text, place: { chatId: w.chatId, seq: w.seq } }));
    if (from) {
      // The record of the task has nothing of a lead that is not in it, and nothing that its chats said before they had an agent.
      const its = (id: Id, at: IsoTime) => timesIn(deps.chat(id)!, known.task).some((t) => t.id === task.id && at >= t.from && (!t.to || at <= t.to));
      const unasked = since ? [] : (await sayings(store, known, { of: { taskId: task.id }, from })).filter((s) => s.kind === 'words');
      const said = [...(await sayings(store, known, { of: { chatId: lead.id }, from })), ...unasked];
      for (const s of said) {
        if (typeof s.from === 'string') continue;
        const { chatId, agent } = s.from;
        if (s.kind === 'words' && !agent) told.push({ chatId, name: null, at: s.at, text: s.text, place: { chatId, seq: s.seq! } });
        else if (s.kind === 'answer' && chatId !== lead.id && s.to && typeof s.to !== 'string' && s.to.chatId === lead.id && deps.chat(chatId) && its(chatId, s.at)) {
          reports.push({ by: { chatId }, name: nameOf(chatId), at: s.at, text: s.text, place: { chatId, seq: this.source.lastUpTo(chatId, s.at) || 1 }, ...outside(chatId, s.messageId) });
        }
      }
    }
    const sees = ({ chatId }: { chatId: Id }) => {
      const c = deps.chat(chatId);
      return !!c && !!accountId && deps.sees(accountId, c);
    };
    const count = reports.length;
    reports = reports.filter((r) => sees(r.by)).sort((a, b) => a.at.localeCompare(b.at));
    // What a chat wrote as its answer to another one is that report, and no word to the user.
    const answers = reports.filter((r) => !r.by.agent).map((r) => ({ chatId: r.by.chatId, text: r.text }));
    told = told
      .filter((w) => sees(w) && (w.chatId === lead.id || !answers.some((a) => a.chatId === w.chatId && holdsQuote(a.text, w.text))))
      .map((w) => (w.chatId === lead.id ? w : { ...w, name: nameOf(w.chatId) }))
      .sort((a, b) => a.at.localeCompare(b.at));
    return { reports, told, leftOut: count - reports.length, mark };
  }

  /* ---------- the question ---------- */

  private async ask(id: Id): Promise<void> {
    const { deps } = this;
    const before = this.resting(id);
    if (!before) return;
    const pull = await deps.pullWords(id);
    const { reports: all, told, leftOut } = await this.read(before.task, before.lead);
    // Reading took a moment: once more, right before it costs something.
    const found = this.resting(id);
    const asked = newestOf(before.lead, { reports: all, told });
    if (!found || this.stop.signal.aborted) return;
    const { task, lead } = found;
    if (lead.chat.id !== before.lead.chat.id || !all.length || this.whyNot(task, lead, { newest: asked, report: asked })) return void this.due.add(id);
    if ((task.unheard?.asked ?? '') >= asked!) return;
    const base = { ...this.kept(task), leadId: lead.chat.id, asked, newer: newerThan(task.unheard, newest(all)) };
    const material = materialOf({ title: pull?.title || task.name, reports: all, told, pull: pull?.text ?? null });
    if (!material) return this.put(task, { ...base, state: 'not', why: 'big', at: this.iso() }); // nothing was spent, and only something newer can change it
    const account = deps.account(lead.accountId)!;
    const way = WAYS[account.provider]!;
    deps.store.atomic(() => {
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
    if (deps.task(id) !== task) return;
    const { earlier, answer: last } = this.kept(task); // he may have said meanwhile what he knows
    const at = this.iso();
    const none = (not: Not) => this.put(task, { ...base, answer: last, earlier, ...not, state: 'not', at });
    if ('why' in got) return none({ why: got.why, ...(got.resetsAt ? { until: got.resetsAt } : {}) });
    const findings = findingsIn(got.text, material.reports, toldIn({ reports: material.reports, told }));
    if (!findings) return none({ why: 'unreadable' });
    const acted = [...(last?.findings ?? []), ...earlier].filter((f) => f.did);
    for (const f of findings) {
      const did = acted.find((x) => sameQuote(x.text, f.text))?.did;
      if (did) f.did = did;
    }
    this.put(task, {
      ...{ state: 'answered', at, leadId: lead.chat.id, asked, newer: null, toldSince: null },
      answer: { at, model: way.name, reports: material.reports.length, leftOut: leftOut + all.length - material.reports.length, findings },
      earlier: acted.filter((x) => !findings.some((f) => sameQuote(x.text, f.text))).slice(0, EARLIER),
    });
  }

  private put(task: Task, unheard: Unheard): void {
    const { why, until, says, ...rest } = unheard;
    task.unheard = { ...rest, ...(rest.state === 'not' ? { why, ...(until ? { until } : {}), ...(says ? { says } : {}) } : {}) };
    this.deps.save(task);
  }

  private iso(): IsoTime {
    return new Date(this.deps.now()).toISOString();
  }

  /* ---------- what the user did with it ---------- */

  opened(task: Task): void {
    if (task.unheardOpened) return;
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

  // A finding whose words stand in this text of the user's.
  quoted(text: string): { outside?: OutsideText } | null {
    for (const t of this.deps.tasks()) for (const f of t.unheard?.answer?.findings ?? []) if (holdsQuote(text, f.text)) return f.outside ? { outside: f.outside } : {};
    return null;
  }

  // Did he send the words of a finding to a chat?
  private sent(chatId: Id, text: string, at: IsoTime): void {
    for (const t of this.deps.tasks()) {
      const { answer } = t.unheard ?? {};
      if (!answer?.findings.length || at < answer.at) continue;
      this.change(t, (f) => (holdsQuote(text, f.text) && !(f.did && f.did.at >= at) ? { ...f, did: { what: chatId === t.coderChatId ? 'back' : 'asked', at, chatId } } : f));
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
