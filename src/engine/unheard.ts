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
//   So do words of another chat of the task to him, whoever leads it: he sent a finding back, and the one that mended it answers him.
// - Nothing by itself about what was written before the app looked for this the first time: an update must not spend anything.
// - Beside it a second question, by the same rules and in the same moment: was something done that nobody told him (unheard-done.ts)? It gets
//   the change and the commands, also when nobody reported anything. It is asked once for each last commit of the task, and again when he
//   was told more while a finding of it stands there, as seldom as above. When it found something one more question says which of it
//   stands beside the merge and which only in the task; never a third. All together count as one look of the day.
// - Beside the first one goes a third, about the points with which the agents closed their reports (unheard-points.ts): which of them was he told?
//   It is asked when the first one is and never by itself, and of what he was told or knows not again.
// - On the account whose chat leads the task: that chat got the same reports. One that this account may not see stays out.
// - No text goes out as it stands. Known forms of secrets are hidden (hide.ts), and a value that has its name in any part of the task's
//   material is hidden in all of it. One that stands only in plain words, with no such name, is not known as one.
// - What others wrote is material. Only words that stand in a report are shown, taken from the report.
// - No chat hears of it. That he was not told is a guess of the model: nothing here says it as a fact.
import { createHash, randomUUID } from 'node:crypto';
import {
  UNHEARD_MOST,
  usedAccount,
  type Account,
  type Chat,
  type DoneAnswer,
  type DoneFinding,
  type EngineEvent,
  type Id,
  type IsoTime,
  type OutsideText,
  type Provider,
  type Task,
  type MergeCommits,
  type Unheard,
  type UnheardAnswer,
  type UnheardDone,
  type UnheardDoneWhy,
  type UnheardFinding,
  type UnheardSetting,
  type UnheardWhy,
} from '../shared/protocol.js';
import { appError } from '../shared/clean.js';
import { WAITS_FOR_USER } from '../shared/describe.js';
import { chatsWords } from '../shared/others.js';
import type { AgentOf } from '../shared/sayings.js';
import { flat, holdsQuote, sameQuote, sentQuote } from '../shared/quote.js';
import { cutTo, whole } from '../shared/text.js';
import type { LoneAnswer, LoneQuestion, LoneUsage } from './adapters/types.js';
import { hide, listed, ownSecrets, secretsIn } from './hide.js';
import { sinceTheUser } from './provenance.js';
import { isMap, isNumber, isText, listOf, saved } from './saved.js';
import { collect, newReports, pauses, reportsChanged, reportsOf, type Said, saysMore, sayings, SayingsIn } from './sayings.js';
import type { Store } from './store.js';
import { timesIn } from './trail.js';
import { TaskNames } from './unheard-about.js';
import type { Change } from './unheard-change.js';
import { byRoom, checkText, type Command, commandsIn, doneIn, doneText, type DoneMaterial, DOUBT, inside, type Parts, partsOf, quietIn, ranOf, ROOM, sameDone, sameIn, type Unplaced, type Whose } from './unheard-done.js';
import { type PointsMaterial, pointsMaterial, pointsOf } from './unheard-points.js';
import { DONE_SYSTEM, doneCheck, doneQuestion, POINTS_QUESTION, QUESTIONS, SYSTEM, type Way, WAYS } from './unheard-ways.js';

const SETTLE_MS = 3_000; // after the last chat came to rest
const LEAD_LETTERS = 40_000; // of what the user was told: one that is cut makes the model say that he was not told
const NEWEST_LETTERS = 4_000; // of these for the lead's newest words, before all else
const FIRST_WORDS = 3; // of the lead after each report
const BLOCK_LETTERS = 1_500; // of a block between ``` marks, such as a text to paste into another chat, when his words do not fit whole
const PULL_LETTERS = 20_000;
const MOST_LETTERS = 120_000; // of one question: about 46,000 tokens
const QUOTE = { min: 10, max: 1_500 };
const EARLIER = 20;
const ASKS = 50; // the lead's last ones, of which one may be open
const TELLS_MS = 10 * 60_000; // that a lead outside the task has to get what its work came to, and to tell him
const AGAIN_MS = 10 * 60_000; // from one question to the next that only words of a lead outside the task lead to
const AGAIN_MOST = 2; // of these, until something is reported again
const [ON, MOST, ASKED, SINCE] = ['unheard', 'unheardMost', 'unheardAsked', 'unheardSince']; // settings
const OPEN = 'unheardAsking'; // setting: the questions that a model reads now, for the start after an end of the app that cuts them
const WIDER = 'unheardWider'; // since when the agents of a lead outside the task count, its words, and who gives the work as the lead
const DONE_SINCE = 'unheardDoneSince'; // since when the app asks what was done
const TRIED = 'unheardDone '; // and the id of a task: Tried
const GONE = 'unheardGone '; // and the id of a task: the findings that went unanswered. A setting, as the window must not get them
const AGAIN = 'unheardAgain '; // the same: when it was asked about last, and how often since the newest report by words alone
const LIMIT_MS = 3_600_000; // that a limit counts whose reset nobody knows
const LATER: ReadonlySet<UnheardDoneWhy | UnheardWhy | undefined> = new Set(['walls', 'before', 'none', 'off', 'rules', 'provider', 'account', 'night', 'limit', 'cap']);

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
  unplaced?: Unplaced; // of a branch
}
export interface ToldWords {
  chatId: Id;
  name: string | null; // null: the lead
  at: IsoTime;
  text: string;
  place: UnheardFinding['place'];
  about?: boolean; // it speaks of this task. Only of a lead that is not in it, which has others too
  whole?: string; // all of it, where toldIn cut a block of `text`
}
export interface Material {
  title: string;
  reports: readonly HeardReport[]; // oldest first
  told: readonly ToldWords[]; // whole, oldest first
  pull: string | null;
}

const clock = (at: IsoTime): string => new Date(at).toTimeString().slice(0, 5);
const name = (text: string): string => inside(cutTo(text.replace(/\s+/g, ' '), 80));

// From a line that opens a block to the one that closes it, or to the end when none does. Lists and quotes can hold one.
const BLOCK = /^(?:[ \t]|>|(?:[-*+]|\d{1,3}[.)])[ \t])*(`{3,})[^`\n]*\n[\s\S]*?(^[ \t>]*\1`*[ \t]*$|(?![\s\S]))/gm;
// The beginning of each long block, how much is left out, and the line that closes it.
const shortBlocks = (text: string): string =>
  text.replace(BLOCK, (block: string, _marks, end: string) => {
    if (block.length <= BLOCK_LETTERS) return block;
    const all = block.slice(0, block.length - end.length).replace(/\n$/, '');
    const sign = (n: number) => `\n[… ${n.toLocaleString('en')} more letters of this block are not shown here]${end && `\n${end}`}`;
    const shown = cutTo(all, BLOCK_LETTERS - sign(all.length).length);
    return shown + sign(all.length - shown.length);
  });

// All of it, when there is room. Of a long talk long blocks are cut, so that a text to paste pushes out nothing that he was told. When that
// is still too long: the lead's newest words, as they can be what led to the question; what speaks of this task; the lead's first words
// after each report; and of the rest the newest. The words come here without the secrets: half a key is not known as one.
export function toldIn({ reports, told: all }: Pick<Material, 'reports' | 'told'>, most = LEAD_LETTERS): ToldWords[] {
  const fits = (list: readonly ToldWords[]) => list.reduce((n, w) => n + w.text.length, 0) <= most;
  if (fits(all)) return [...all];
  const told = all.map((w): ToldWords => {
    const text = shortBlocks(w.text);
    return text === w.text ? w : { ...w, text, whole: w.text };
  });
  if (fits(told)) return told;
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
// since is then not asked about. told: all of it, for what comes after the answer.
export function materialOf(m: Material): { text: string; reports: readonly HeardReport[]; told: readonly ToldWords[] } | null {
  const told = toldIn(m);
  const pull = m.pull && cutTo(m.pull, PULL_LETTERS);
  let left = MOST_LETTERS - told.reduce((n, w) => n + w.text.length, 0) - (pull?.length ?? 0);
  const first = byRoom(m.reports);
  const fits = first.findIndex((r) => (left -= r.text.length) < 0);
  const kept = new Set(fits < 0 ? first : first.slice(0, fits));
  const reports = m.reports.filter((r) => kept.has(r));
  if (!reports.length) return null;
  const text = [
    `TASK: ${name(m.title)}\n`,
    ...reports.map((r, i) => `===== AGENT REPORT ${i + 1} of ${reports.length} (${name(r.name)}, ${clock(r.at)}${r.unplaced === 'doubt' ? DOUBT : ''}) =====\n${inside(r.text)}\n`),
    '===== WHAT THE LEAD TOLD THE USER =====',
    told.map((w) => `[${clock(w.at)}] ${w.name === null ? '' : `${name(w.name)}: `}${inside(w.text)}`).join('\n\n') || '(nothing)',
    '\n===== PULL REQUEST TEXT (the user was not told this) =====',
    (pull && inside(pull)) || '(no pull request)',
    '\n===== END =====',
  ].join('\n');
  return { text, reports, told: m.told };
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

// A name in backticks, a file, a pull request, or a number with its unit.
const OWN = /`[^`\s]{2,}`|[\w-]{2,}\.[a-z]\w{0,4}\b|#\d+|\b(?:PR|[Pp]ull(?: request|\/)) ?\d+|[$€] ?\d|\d ?(?:[%€$]|(?:[kKMGT]i?B|ms|s|sec|seconds?|min|minutes?|h|hours?|days?|EUR|USD)\b)/;
const SURE = 60; // letters that are about one matter only
const SHORT = 25;

// Did the lead tell him this warning word for word, in one piece, and surely of the same thing? Agents of two branches can report the same
// sentence, so not in words that are about other work, as far as the app knows. "Not tested." it can have said of any part: such a short one
// counts only when it names something of its own. In doubt the warning stays.
function saidAgain(w: ToldWords, warning: string): boolean {
  const words = flat(warning).text.trim();
  if (w.about === false || (words.length < SURE && !OWN.test(warning))) return false;
  const { text } = flat(w.text);
  const inWord = (c: string | undefined) => !!c && /[\p{L}\p{N}]/u.test(c);
  for (let i = text.indexOf(words); i >= 0; i = text.indexOf(words, i + 1)) if (!inWord(text[i - 1]) && !inWord(text[i + words.length])) return true;
  return false;
}

// What of the model's answer counts: at most two, and only words of a report. told: all that he was told, also what the model did not get.
// alreadyTold: how many of the two the lead told him word for word since the report. unplaced: how many have another kind, or words that stand
// in no report. Null: it cannot be read.
export function findingsIn(answer: string, reports: readonly HeardReport[], told: readonly ToldWords[]): { findings: UnheardFinding[]; alreadyTold: number; unplaced: number } | null {
  let list: unknown;
  try {
    list = (JSON.parse(answer.slice(answer.indexOf('{'), answer.lastIndexOf('}') + 1)) as { unheard?: unknown }).unheard;
  } catch {
    return null;
  }
  if (!Array.isArray(list)) return null;
  const out: UnheardFinding[] = [];
  let [alreadyTold, unplaced] = [0, 0];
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
    if (!said) {
      unplaced++;
      continue;
    }
    const { by, at, place: where } = said.from;
    if (out.some((f) => sameQuote(f.text, said.text))) continue;
    if (told.some((w) => w.at >= at && saidAgain(w, said.text))) {
      alreadyTold++;
      continue;
    }
    const more = place(told, (x as Record<string, unknown>).chat_words);
    out.push({
      ...{ id: randomUUID(), kind, by, at, text: said.text, place: where },
      told: more && { chatId: more.from.chatId, at: more.from.at, text: more.text, place: more.from.place },
    });
  }
  return { findings: out, alreadyTold, unplaced };
}

/* ---------- in the engine ---------- */

export type Asks = 'reports compared' | 'change looked at'; // as it stands in what was used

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
  ready(task: Task): Promise<MergeCommits | null>; // to merge or to push, as the app says it to the user
  // What it brings; null: too much. Throws when git fails. known: values to hide; those that it names itself come to them.
  change(task: Task, at: MergeCommits, known: Set<string>, signal: AbortSignal): Promise<Change | null>;
  night(): boolean;
  forbidden(): string | null; // the company's rules switch it off
  refuses(task: Task, account: Account, model: string): string | null; // the rules, for this account and model there
  cannotRun(account: Account): string | null;
  full(accountId: Id, model: string): { full: boolean; resetsAt: string | null };
  pullWords(taskId: Id): Promise<{ title: string; text: string } | null>; // when the app has them
  ask(account: Account, question: LoneQuestion, signal: AbortSignal): Promise<LoneAnswer>;
  outsideAt(line: { chatId: Id; seq: number; at: IsoTime }, agent: string): Promise<OutsideText | null>; // what that chat, or an agent of its, had from outside then
  used(what: Asks, task: Task | null, accountId: Id, usage: LoneUsage | null): void; // no task: for a branch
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
  // For the question about what was done: also what was said before anybody was given work.
  words: ToldWords[]; // to the user
  said: Said[]; // in the task
  talk: Talk['said']; // of a lead that is not in it, with the agents of its that worked for this task
  mine: Set<string>;
}
interface Seen {
  report: IsoTime | null; // the newest of the reports
  got: IsoTime | null; // the newest of those that the lead outside the task got
  agents: ReadonlySet<string>; // TaskRecord.agents
  word: IsoTime | null; // of the lead's words
  other: IsoTime | null; // of those of another chat of the task that he heard: he wrote to it himself, or it asked him
  about: IsoTime | null; // of those of its words that speak of this task, when it is not in it
  apart: number;
  spoke: IsoTime | null; // the lead's newest word, also from before anybody was given work
  last: IsoTime | null; // of all that was said to the user, and the reports
}
// The last time that it was asked what was done in a task: of which commit, and of which change (the letters of it, as a hash).
interface Tried {
  commit: string;
  sum: string;
  last: IsoTime; // Seen.last then
  at: number;
  n: number; // how often only words led to it since that commit
  got: 'answer' | UnheardDoneWhy; // what came of it
}
const isTried = (x: unknown): x is Tried => isMap(x) && [x.commit, x.sum, x.last, x.got].every(isText) && isNumber(x.at) && isNumber(x.n);
export interface Not<Why = UnheardDoneWhy | UnheardWhy> {
  why: Why;
  until?: IsoTime;
  says?: string;
}
// What a lead outside a task said and got, with the tasks that its words and orders name, and its agents.
interface Talk {
  said: (Said & { named: Set<Id> })[];
  agents: ReadonlyMap<string, AgentOf> | undefined;
}
// What the question about the change gets, or why it gets nothing.
interface Look {
  at: MergeCommits;
  why?: UnheardDoneWhy;
  material?: DoneMaterial;
  parts?: Parts;
}
// What the question about the reports gets, without the secrets, and before anything is cut.
export type Compared = Pick<Material, 'title'> & Pick<TaskRecord, 'reports' | 'told'> & { pull: { title: string; text: string } | null };
type Gone = Pick<UnheardFinding, 'text' | 'outside'>;
type Lead = { chat: Chat; from: IsoTime | null; accountId: Id | null };

export const dayOf = (ms: number): string => {
  const d = new Date(ms);
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].join('-');
};
const newest = (all: readonly { at: IsoTime }[]): IsoTime | null => all.reduce<IsoTime | null>((n, x) => (n && n > x.at ? n : x.at), null);
const seenIn = ({ reports, told, apart, agents, words: all }: Pick<TaskRecord, 'reports' | 'told' | 'apart' | 'agents' | 'words'>): Seen => {
  const words = told.filter((w) => w.name === null);
  return { report: newest(reports), got: newest(reports.filter((r) => r.got)), agents, word: newest(words), other: newest(told.filter((w) => w.name !== null)), about: newest(words.filter((w) => w.about)), apart, spoke: newest(all.filter((w) => w.name === null)), last: newest([...reports, ...all]) };
};
// Is there something left of the last answer that he may not have heard?
const isOpen = (u: Unheard | undefined): boolean => !!u?.answer?.findings.some((f) => !f.did) || !!u?.points?.list.some((p) => p.stop && !p.did);
const emptyDone = (u: UnheardDone | undefined): UnheardDone => {
  const { why: _, until: _until, says: _says, ...rest } = u ?? { state: 'not', at: '', toldSince: null, answer: null, earlier: [] };
  return rest;
};
// A reason stands only where there is one to give.
const withWhy = <T extends { state: string; why?: string; until?: string; says?: string }>({ why, until, says, ...rest }: T) =>
  ({ ...rest, ...(rest.state === 'not' ? { why, ...(until ? { until } : {}), ...(says ? { says } : {}) } : {}) }) as unknown as T;
const isDoneOpen = (u: Unheard | undefined): boolean => !!u?.done?.answer?.findings.some((f) => !f.did && !f.quiet);
// How the app marks a message of the user's that holds the sentence of such a finding.
export const MODEL_READ: OutsideText = { what: 'the words of a model that read the change' };
// The newest report, or word of the lead, when the answer that is there does not know it. was: what it said until now.
const newerThan = (u: Unheard | undefined, was: IsoTime | null | undefined, at: IsoTime | null): IsoTime | null => {
  if (!u?.answer) return null;
  if (!at) return was ?? null; // behind a wall now
  return was || (u.asked && at > u.asked) ? at : null;
};
export const TURNS: Chat['state'][] = ['starting', 'working', 'waiting_for_chat'];
// Its turn goes on, also while it waits in the middle of it for an answer of the user, here or in its terminal.
export const inTurn = (c: Chat): boolean => TURNS.includes(c.state) || asksIn(c);
export const asksIn = (c: Chat): boolean => c.state === 'needs_permission' || c.state === 'asked_you' || !!c.screenWaits || ((!!c.found || c.openElsewhere) && c.step?.text === WAITS_FOR_USER);
export const RESTS: Chat['state'][] = ['idle', 'finished_unread', 'stopped', 'crashed', 'account_limit'];

// What both questions are made of, without the secrets. The model gets no text as it stands: a secret that has its name in any part of it is
// hidden in all parts, also for the question about the reports alone. change: null: too much of it; undefined: it could not be read.
export async function cleaned(
  store: Store,
  m: Compared & Pick<DoneMaterial, 'asked' | 'orders'> & { words: readonly ToldWords[]; whose: readonly Whose[] },
  read: (known: Set<string>) => Promise<Change | null | undefined>,
): Promise<{ secrets: string[]; compared: Compared; words: ToldWords[]; change: Change | null | undefined; commands: Command[] }> {
  const pause = pauses();
  const known = new Set(ownSecrets());
  const { title, pull, reports, words, told, asked, orders } = m;
  for (const text of [title, pull?.title ?? '', pull?.text ?? '', ...[...reports, ...words, ...told, ...asked, ...orders].map((x) => x.text)]) await secretsIn(text, known, pause);
  const commands = await commandsIn(store, m.whose, known);
  const change = await read(known);
  const secrets = listed(known);
  const clean = new Map<object, object>(); // `words` has `told` too
  const hidden = async <T extends { name: string | null; text: string }>(all: readonly T[]): Promise<T[]> => {
    for (const x of all) {
      if (clean.has(x)) continue;
      clean.set(x, { ...x, name: x.name && hide(x.name, secrets), text: hide(x.text, secrets) });
      await pause();
    }
    return all.map((x) => clean.get(x) as T);
  };
  const compared: Compared = {
    title: hide(title, secrets),
    pull: pull && { title: hide(pull.title, secrets), text: hide(pull.text, secrets) },
    reports: await hidden(reports),
    told: await hidden(told),
  };
  return { secrets, compared, words: await hidden(words), change, commands };
}

// What was done: the question, and the one that follows when something was found. Null: the app closes. warned: of a branch the loud findings
// of the other question, of which one can be the same matter.
export async function askDone(ask: (question: string, text: string) => Promise<LoneAnswer>, way: Way, material: DoneMaterial, parts: Parts, now: () => IsoTime, closing: () => boolean, warned: () => Promise<readonly UnheardFinding[]> = async () => []): Promise<{ not: Not<UnheardDoneWhy> } | { findings: DoneFinding[]; unplaced: number } | null> {
  const got = await ask(doneQuestion(way.done.question, !!parts.beside), doneText(parts));
  if (closing()) return null;
  if ('why' in got) return { not: { why: got.why, ...(got.resetsAt ? { until: got.resetsAt } : {}) } };
  const read = doneIn(got.text, material, now());
  if (!read) return { not: { why: 'unreadable' } };
  const { found, unplaced } = read;
  if (found.length) {
    // Without an answer that can be read each of them is loud: in doubt he hears of it.
    const warnings = await warned();
    if (closing()) return null;
    const check = await ask(doneCheck(way.done.check, !!parts.beside, !!warnings.length), checkText(parts, found, material, warnings));
    if (closing()) return null;
    const quiet = 'why' in check ? null : quietIn(check.text, found.length, parts);
    for (const [i, q] of quiet?.entries() ?? []) if (q) found[i]!.finding.quiet = q;
    // One row for both, unless the finding is quiet: the warning is not.
    for (const [i, w] of 'why' in check ? [] : sameIn(check.text, found.length, warnings).entries()) if (w && !found[i]!.finding.quiet && !found.some((f) => f.finding.warned === w)) found[i]!.finding.warned = w;
  }
  return { findings: found.map(({ finding }): DoneFinding => ({ id: randomUUID(), ...finding })), unplaced };
}

export const withDid = <T extends { did?: UnheardFinding['did'] }>({ did: _, ...f }: T, did: UnheardFinding['did']): T => ({ ...f, ...(did ? { did } : {}) }) as T;
// Did he send these words on? A point can be so short ("30 s") that a message of his own has it too: then only with the quote marks that the window sets.
export const sentWords = (text: string, words: string): boolean => sentQuote(text, words.length < SHORT ? `“${words}”` : words);
// Sets the mark of text from outside on what stands in a report whose writer had some. Each report is looked up once.
export async function marked(findings: readonly UnheardFinding[], reports: readonly HeardReport[], outsideOf: (r: HeardReport) => Promise<OutsideText | null> | OutsideText | null): Promise<void> {
  const known = new Map<HeardReport, OutsideText | null>();
  for (const f of findings) {
    const r = reports.find((x) => x.place.chatId === f.place.chatId && x.place.seq === f.place.seq && x.at === f.at);
    if (!r) continue;
    if (!known.has(r)) known.set(r, await outsideOf(r));
    const outside = known.get(r);
    if (outside) f.outside = outside;
  }
}

export class UnheardLook {
  private readonly source: SayingsIn;
  private readonly seen = new Map<Id, Seen & { mark: string; of: string; seq: number }>(); // by task, as it was read last
  private readonly due = new Set<Id>();
  private readonly later = new Set<Id>(); // words of a lead outside the task came too soon after the last question, or it may be about to say some
  private readonly heads = new Map<Id, string>(); // the last commit of a task that is ready, as it was seen last
  private readonly checked = new Map<Id, IsoTime | null>(); // Seen.last when git was asked for it last
  private readonly opens = new Set<Id>(); // he opened it after such words
  private talk: { chatId: Id; from: IsoTime; mark: string; projectId: Id; got: Talk } | null = null; // of the lead outside that was read last: many tasks can have it
  private readonly stop = new AbortController();
  private timer: NodeJS.Timeout | null = null;
  private busy: Promise<void> | null = null; // one task after the other
  private told = '';
  private readonly asking = new Map<string, object>(); // the questions that a model reads now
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
    const unset = [SINCE, WIDER, DONE_SINCE].filter((key) => !store.setting(key));
    if (unset.length) {
      // Of each chat the last line: the clock can have been moved back since.
      const last = store.db.prepare('SELECT MAX((SELECT at FROM transcript WHERE chat_id = chats.id ORDER BY seq DESC LIMIT 1)) AS at FROM chats').get()?.at;
      for (const key of unset) store.putSetting(key, isText(last) && last > this.iso() ? last : this.iso());
    }
    for (const t of this.deps.tasks()) {
      this.wasCut(t);
      if ((t.unheard?.toldSince && isOpen(t.unheard)) || (t.unheard?.done?.toldSince && isDoneOpen(t.unheard))) this.later.add(t.id);
    }
  }

  // The questions that the end of the app cut: the account paid for them, and nobody knows how much. Once the use is counted.
  countCut(): void {
    const { store } = this.deps;
    for (const q of listOf(saved(store, OPEN), isMap)) if (isText(q.accountId) && (q.what === 'reports compared' || q.what === 'change looked at')) this.deps.used(q.what, isText(q.taskId) ? (this.deps.task(q.taskId) ?? null) : null, q.accountId, null);
    if (store.setting(OPEN)) store.dropSetting(OPEN);
  }

  // On the disk while the model reads.
  private open(id: string, q: object | null): void {
    if (q) this.asking.set(id, q);
    else this.asking.delete(id);
    this.deps.store.putSetting(OPEN, JSON.stringify([...this.asking.values()]));
  }

  private wasCut(task: Task): void {
    const { unheard: u } = task;
    const cut = { state: 'not', why: 'failed', at: this.iso() } as const;
    if (u?.state === 'asking' || u?.done?.state === 'asking') this.put(task, { ...u, ...(u.state === 'asking' ? cut : {}), ...(u.done?.state === 'asking' ? { done: { ...u.done, ...cut } } : {}) });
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
    return this.spent('n');
  }
  // ends: those at work without a push among them.
  private spent(of: 'n' | 'ends'): number {
    const was = saved(this.deps.store, ASKED);
    return isMap(was) && was.day === dayOf(this.deps.now()) && isNumber(was[of]) ? was[of] : 0;
  }
  // Has work without a push had its half of today? The other one stays for tasks and branches.
  get endsFull(): boolean {
    return (this.spent('ends') + 1) * 2 > this.setting.most;
  }

  // One more look of today. In the same transaction as what keeps it from being asked again; `tell` comes behind that.
  spend(end = false): void {
    this.deps.store.putSetting(ASKED, JSON.stringify({ day: dayOf(this.deps.now()), n: this.today + 1, ends: this.spent('ends') + Number(end) }));
  }

  tell(): void {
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
    const waits = (x: Unheard | UnheardDone | undefined) => x?.state === 'asking' || (x?.state === 'not' && LATER.has(x.why));
    for (const t of this.deps.tasks()) if (waits(t.unheard) || waits(t.unheard?.done) || this.later.has(t.id)) this.soon(t.id);
  }

  // head: its last commit, where git was just asked.
  soon(taskId: Id, head?: string): void {
    if (this.deps.task(taskId)?.status !== 'open') return;
    if (head) this.heads.set(taskId, head);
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
      const { word, spoke, apart } = await this.timesOf(its, leads);
      const u = its.unheard!;
      const toldSince = newerThan(u, u.toldSince, word);
      const last = this.tried(id)?.last;
      const since = u.done?.answer && last && spoke && spoke > last ? spoke : null; // null too when a wall stands in front of its words now
      if (u.toldSince !== toldSince || (u.apart ?? 0) !== apart || (u.done && u.done.toldSince !== since)) this.put(its, { ...u, toldSince, apart, ...(u.done ? { done: { ...u.done, toldSince: since } } : {}) });
    }
    const found = this.resting(id);
    if (!found) return;
    const { task, lead } = found;
    const seen = await this.timesOf(task, lead);
    const was = task.unheard;
    this.later.delete(id);
    const newest = this.newestOf(task, lead, seen);
    const compared = !!newest && !!was?.asked && newest <= was.asked;
    if (compared && was.why === 'none') {
      // That was asked. A wall that stood in front of it is gone: does the answer know all of it, or had the last question none?
      const { asked, answer, newer, toldSince } = was;
      this.put(task, answer && !newer && !(toldSince && toldSince <= asked!) ? { ...was, state: 'answered' } : { ...was, why: 'failed' });
    }
    const not = compared ? null : this.whyNot(task, lead, newest);
    const newer = newerThan(was, was?.newer, seen.report);
    const same = () => {
      const u = task.unheard;
      return !!not && u?.state === 'not' && u.why === not.why && u.until === not.until && u.says === not.says && u.newer === newer && u.leadId === lead.chat.id;
    };
    // Was all that was done looked at? Git is asked only when something was said since it was, or when another commit was seen.
    const tried = this.tried(id);
    const head = this.heads.get(id);
    const fresh = !tried || (!!head && head !== tried.commit) || !this.checked.has(id) || this.checked.get(id) !== seen.last;
    let again = this.saidOf(task, lead, seen, tried);
    const looks = fresh || again;
    const notDone = looks ? this.whyNotDone(task, lead, seen, tried) : null;
    if (again && notDone) {
      // This change was looked at, and that holds: only his later words wait.
      again = false;
      this.later.add(id);
    }
    const sameDoneNot = () => {
      const d = task.unheard?.done;
      return !!notDone && d?.state === 'not' && d.why === notDone.why && d.until === notDone.until && d.says === notDone.says;
    };
    // Its lead may be about to tell him: then both questions wait.
    const asks = (!compared && (!not || not.why === 'none')) || ((fresh || again) && !notDone);
    if (asks && this.mayTell(task, lead, seen)) return void this.later.add(id);
    if ((compared || same()) && (!(fresh || again) || sameDoneNot())) return;
    const at = await this.deps.ready(task);
    if (!at || this.stop.signal.aborted) return;
    this.checked.set(id, seen.last);
    const changed = !tried || again || at.head !== tried.commit;
    if (not && !same()) this.put(task, { ...this.kept(task), ...(not as Not<UnheardWhy>), state: 'not', at: this.iso(), leadId: lead.chat.id, newer, apart: seen.apart });
    const { done } = task.unheard ?? {};
    if (changed && notDone && !sameDoneNot()) this.putDone(task, { ...notDone, state: 'not', at: this.iso() });
    else if (!changed && tried?.got === 'answer' && done?.state === 'not' && done.answer) this.putDone(task, { state: 'looked', at: this.iso() }); // back at the commit that it knows
    const two = changed && !notDone;
    const beside = two && compared ? this.newestOf(task, lead, seen, true) : null;
    const one = compared ? !!beside && beside > task.unheard!.asked! && !this.whyNot(task, lead, beside) : !not;
    if (one || two) await this.ask(id, one, two, at);
  }

  private tried(id: Id): Tried | null {
    const was = saved(this.deps.store, TRIED + id);
    return isTried(was) ? { ...was, at: Math.min(was.at, this.deps.now()) } : null;
  }

  // Was he told something that could take a finding about what was done away? As seldom as newestOf has it for a lead outside the task.
  private saidOf(task: Task, lead: Lead, seen: Seen, tried: Tried | null): boolean {
    const opened = this.opens.has(task.id);
    const said = lead.from && !opened ? seen.about : seen.spoke;
    if (!tried || !isDoneOpen(task.unheard) || !said || said <= tried.last || (tried.n >= AGAIN_MOST && !opened)) return false;
    if (this.deps.now() >= tried.at + AGAIN_MS) return true;
    this.later.add(task.id);
    return false;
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
  // beside: the change is asked about anyway, so that words that would wait are compared in the same look.
  private newestOf(task: Task, lead: Lead, seen: Seen, beside = false): IsoTime | null {
    const { report, word, other } = seen;
    if (!report) return null;
    const { asked, newer, leadId } = task.unheard ?? {};
    // Only this version counts what was there before it: that is nothing new.
    const old = (at: IsoTime) => at <= (this.deps.store.setting(WIDER) ?? '') && !newer && !this.opens.has(task.id);
    if (!lead.from) {
      const last = word && word > report ? word : report;
      if (!asked || (last > asked && !(leadId !== lead.chat.id && old(last)))) return last;
    } else if (!asked || (report > asked && !old(report))) return report;
    if (!isOpen(task.unheard)) return asked;
    const opened = this.opens.has(task.id);
    // The lead's own words were looked at above when it is in the task.
    // Those of others count since the app asks what was done.
    const heard = other && (opened || other > (this.deps.store.setting(DONE_SINCE) ?? '')) ? other : null;
    const said = [heard, lead.from ? (opened ? word : seen.about) : null].reduce((a, b) => (a && b && a > b ? a : (b ?? a)));
    const { at, n } = this.again(task.id, report);
    if (!said || said <= asked || old(said)) return asked;
    if (beside) return said;
    if (n >= AGAIN_MOST && !opened) return asked;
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

  private kept(task: Task): Pick<Unheard, 'asked' | 'newer' | 'toldSince' | 'answer' | 'earlier' | 'apart' | 'done' | 'points'> {
    const { asked = null, newer = null, toldSince = null, answer = null, earlier = [], apart = 0, done, points } = task.unheard ?? {};
    return { asked, newer, toldSince, answer, earlier, apart, ...(done ? { done } : {}), ...(points ? { points } : {}) };
  }

  private whyNot(task: Task, lead: Lead, newest: IsoTime | null): Not | null {
    if (!newest) return { why: 'none' };
    const { asked, why } = task.unheard ?? {};
    const since = this.deps.store.setting(why && ['before', 'none', 'provider'].includes(why) ? WIDER : SINCE) ?? '';
    return this.cannot(task, lead, !task.unheardOpened && !asked && newest <= since);
  }

  private whyNotDone(task: Task, lead: Lead, seen: Seen, tried: Tried | null): Not<UnheardDoneWhy> | null {
    // Nobody said a word there that may be read here: then the last turn counts.
    const last = seen.last ?? newest([...this.deps.chats()].flatMap((c) => (c.taskId === task.id && c.lastTurnAt ? [{ at: c.lastTurnAt }] : [])));
    const old = !tried && !task.unheardOpened && (last ?? '') <= (this.deps.store.setting(DONE_SINCE) ?? '');
    const not = this.cannot(task, lead, old) as Not<UnheardDoneWhy> | null;
    // Before what passes by itself, or by his own hand: he is not to wait for a question that never comes.
    return (!not || ['before', 'night', 'limit', 'cap'].includes(not.why)) && !this.isOpenTo(task.id, lead) ? { why: 'walls' } : not;
  }

  // Nobody knows which of the task's chats wrote what: it may see all of them, or the work stays out.
  private isOpenTo(id: Id, lead: Lead): boolean {
    const { deps } = this;
    return [...deps.chats()].every((c) => !timesIn(c, deps.task).some((t) => t.id === id) || (lead.accountId && deps.sees(lead.accountId, c)));
  }

  // What holds both questions. old: it is about work from before the app asked it.
  private cannot(task: Task, lead: Lead, old: boolean): Not | null {
    return this.gate(lead, old, (account, model) => this.deps.refuses(task, account, model));
  }

  // What holds every look, whoever leads.
  shut(): Not | null {
    const { on, most, today, fixed } = this.setting;
    return fixed ? { why: 'rules', says: fixed } : !on ? { why: 'off' } : this.deps.night() ? { why: 'night' } : today >= most ? { why: 'cap' } : null;
  }

  // The same for a pushed branch (unheard-branches.ts), whose looks count among those of the day too.
  gate(lead: Pick<Lead, 'chat' | 'accountId'>, old: boolean, refuses: (account: Account, model: string) => string | null): Not | null {
    const { deps } = this;
    const fixed = deps.forbidden();
    if (fixed) return { why: 'rules', says: fixed };
    const { on, most, today } = this.setting;
    if (!on) return { why: 'off' };
    const account = deps.account(lead.accountId);
    if (!account && old) return { why: 'before' };
    if (!account) return { why: 'account', says: `It is not known on which account "${lead.chat.name}" works.` };
    const way = WAYS[account.provider];
    if (!way) return { why: 'provider' };
    const refused = refuses(account, way.model);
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
    const { since, reports: all, told: words, said: inTask, mark } = await reportsOf(store, known, task.id);
    const nameOf = (id: Id) => deps.chat(id)?.name ?? 'A chat';
    let reports = all.map(
      ({ by, at, text, place, messageId }): HeardReport => ({
        ...{ by: { chatId: by.chatId, ...(by.agent ? { agent: by.agent.name } : {}) }, name: by.agent?.name ?? nameOf(by.chatId), at, text, place },
        ...(by.agent ? { agent: by.agent.callId } : { messageId }),
      }),
    );
    let told = words.map((w): ToldWords => ({ chatId: w.chatId, name: null, at: w.at, text: w.text, place: { chatId: w.chatId, seq: w.seq } }));
    let apart = 0;
    // What was said before anybody was given work. Of a task with a lead outside it all of that is in `told` when nobody was given any.
    const early = inTask.flatMap((s): ToldWords[] => {
      if (s.kind !== 'words' || typeof s.from === 'string' || s.from.agent || (since ? s.at >= since : from)) return [];
      return [{ chatId: s.from.chatId, name: null, at: s.at, text: s.text, place: { chatId: s.from.chatId, seq: s.seq! } }];
    });
    let talk: Talk['said'] = [];
    const mine = new Set<string>();
    const theirs = new Set<string>();
    if (from) {
      // The record of the task has nothing of a lead that is not in it, and nothing that its chats said before they had an agent.
      const its = (id: Id, at: IsoTime) => timesIn(deps.chat(id)!, known.task).some((t) => t.id === task.id && at >= t.from && (!t.to || at <= t.to));
      const unasked = since ? [] : (await sayings(store, known, { of: { taskId: task.id }, from })).filter((s) => s.kind === 'words');
      for (const s of unasked) if (typeof s.from !== 'string' && !s.from.agent) told.push({ chatId: s.from.chatId, name: null, at: s.at, text: s.text, place: { chatId: s.from.chatId, seq: s.seq! } });
      const { said, agents } = await this.talkOf(lead.id, from, task.projectId);
      talk = said;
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
      for (const [agent, of] of orders) if (of.size === 1 && of.has(task.id)) mine.add(agent);
      for (const [agent, of] of orders) if (of.has(task.id)) theirs.add(agent);
    }
    const sees = ({ chatId }: { chatId: Id }) => {
      const c = deps.chat(chatId);
      return !!c && !!accountId && deps.sees(accountId, c);
    };
    const count = reports.length;
    reports = reports.filter((r) => sees(r.by)).sort((a, b) => a.at.localeCompare(b.at));
    // The lead speaks to the user, also in a turn that another chat began: what goes to that one goes by a message. Another chat works for the
    // lead: what it remarks meanwhile stands where he does not read, and would let its warnings pass for told. So its words count only where he
    // wrote to it himself, and not when they are its answer to a chat too, which is that report. What it asked him or showed him counts always.
    const answers = reports.filter((r) => !r.by.agent).map((r) => ({ chatId: r.by.chatId, text: r.text }));
    const heard = (all: ToldWords[]) => all
      .filter((w) => sees(w) && (w.chatId === lead.id || this.source.line(w.chatId, w.place.seq)?.item.type !== 'assistant_text' || (this.source.worksFor(w.chatId, w.place.seq) === 'user' && !answers.some((a) => a.chatId === w.chatId && holdsQuote(a.text, w.text)))))
      .map((w) => (w.chatId === lead.id ? w : { ...w, name: nameOf(w.chatId) }))
      .sort((a, b) => a.at.localeCompare(b.at));
    told = heard(told);
    return { reports, told, leftOut: count - reports.length, apart, words: [...heard(early), ...told], said: inTask.filter((s) => typeof s.from === 'string' || sees(s.from)), talk, mine, agents: theirs, mark };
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

  // one: were the user told what the reports say? two: was something done that nobody told him, up to these commits?
  private async ask(id: Id, one: boolean, two: boolean, commits: MergeCommits): Promise<void> {
    const { deps } = this;
    const before = this.resting(id);
    if (!before) return;
    const words = one ? await deps.pullWords(id) : null;
    const record = await this.read(before.task, before.lead);
    const { look, compared } = await this.lookAt(before.task, before.lead, record, commits, two, words);
    const pull = this.isOpenTo(id, before.lead) ? words : null;
    // Reading took a moment: once more, right before it costs something.
    const found = this.resting(id);
    const seen = seenIn(record);
    if (!found || this.stop.signal.aborted) return;
    const { task, lead } = found;
    const newestNow = this.newestOf(task, lead, seen, two);
    const tried = this.tried(id);
    const again = this.saidOf(task, lead, seen, tried);
    const other =
      lead.chat.id !== before.lead.chat.id ||
      this.mayTell(task, lead, seen) ||
      (one && (!!this.whyNot(task, lead, newestNow) || (task.unheard?.asked ?? '') >= newestNow!)) ||
      (look && (!!this.whyNotDone(task, lead, seen, tried) || (this.heads.get(id) ?? look.at.head) !== look.at.head));
    if (other) {
      this.seen.delete(id); // it says something else than what is in memory
      this.due.add(id);
      return;
    }
    const { reports: all, told } = record;
    const way = WAYS[deps.account(lead.accountId)!.provider]!;
    const asked = newest([...all, ...told]);
    const u = task.unheard;
    const base = { ...this.kept(task), leadId: lead.chat.id, asked, newer: newerThan(u, u?.newer, seen.report), toldSince: newerThan(u, u?.toldSince, seen.word), apart: record.apart };
    const material = one ? materialOf({ title: pull ? compared.pull!.title : compared.title, reports: compared.reports, told: compared.told, pull: pull ? compared.pull!.text : null }) : null;
    const points = material && pointsMaterial({ title: compared.title, reports: compared.reports, told: compared.told }, u?.points?.list);
    // Nothing is spent on these, and only something newer can change them.
    if (one && !material) this.put(task, { ...base, state: 'not', why: 'big', at: this.iso() });
    const did = look && this.whatWas(task, look, seen, tried, again);
    if (!material && !did) return;
    this.opens.delete(id);
    // How often only words led to it. A new commit is more than words, and so are those of a lead in the task.
    const onlyWords = !!u?.asked && u.asked >= seen.report! && !did && (!!lead.from || !(seen.word && seen.word > u.asked));
    const n = this.again(id, seen.report).n + (onlyWords ? 1 : 0);
    const at = this.iso();
    const was = task.unheard?.done;
    const done: UnheardDone | undefined = did ? { ...emptyDone(was), state: 'asking', at } : was;
    const now: Unheard = { ...(material ? { ...base, state: 'asking' as const, at } : task.unheard!), ...(done ? { done } : {}) };
    deps.store.atomic(() => {
      this.put(task, now);
      if (material) deps.store.putSetting(AGAIN + id, JSON.stringify({ at: deps.now(), n, report: seen.report }));
      if (did) this.keepTried(id, { ...did.tried, got: 'failed' }); // until there is an answer
      this.spend();
    });
    this.tell();
    await Promise.all([material && this.compare(task, lead, way, { ...record, ...compared }, material, points, base), did && this.lookOver(task, lead, way, did)]);
  }

  // One question to the model. Its `@path` and the like would be taken for a wish of the user's.
  async askModel(what: Asks, task: Task | null, lead: Pick<Lead, 'accountId'>, way: Way, system: string, question: string, material: string): Promise<LoneAnswer> {
    const { deps } = this;
    const account = deps.account(lead.accountId)!;
    const id = randomUUID();
    this.open(id, { what, taskId: task?.id ?? null, accountId: account.id });
    const got = await deps.ask(account, { model: way.model, effort: way.effort, system, text: whole(`${question}\n\n${chatsWords(material)}`) }, this.stop.signal).catch((): LoneAnswer => ({ why: 'failed' }));
    if (this.stop.signal.aborted) return got; // the next start of the app says that it failed, and counts it
    this.open(id, null);
    const { usage } = got;
    if (usage || !('why' in got) || got.why === 'failed') deps.used(what, task, account.id, usage ?? null);
    if ('why' in got && got.why === 'limit') this.limits.set(account.id, Date.parse(got.resetsAt ?? '') || deps.now() + LIMIT_MS);
    return got;
  }
  private isGone(task: Task): boolean {
    return this.deps.task(task.id) !== task || this.stop.signal.aborted;
  }

  private async compare(task: Task, lead: Lead, way: Way, { reports: all, leftOut, apart }: TaskRecord, material: NonNullable<ReturnType<typeof materialOf>>, asks: PointsMaterial | null, base: Omit<Unheard, 'state' | 'at'>): Promise<void> {
    const { deps } = this;
    const { id } = task;
    const ask = (question: string, text: string) => this.askModel('reports compared', task, lead, way, SYSTEM, question, text);
    const [got, told] = await Promise.all([ask(QUESTIONS[way.questions[0]!], material.text), asks?.text ? ask(POINTS_QUESTION, asks.text) : null]);
    if (this.stop.signal.aborted) return;
    const more = 'why' in got ? 0 : moreIn(got.text);
    const read = 'why' in got ? null : findingsIn(got.text, material.reports, material.told);
    const { findings, alreadyTold, unplaced } = read ?? {};
    const at = this.iso();
    const points = asks && pointsOf(asks, told, at, way.name);
    await marked([...(findings ?? []), ...(points?.list ?? [])], all, (r) => this.outsideOf(r));
    if (this.isGone(task)) return;
    const { earlier, answer: last, done, points: before } = this.kept(task); // he may have said meanwhile what he knows
    const now = points ? { ...points, list: points.list.map((p) => ((was) => (was ? withDid(p, was.did) : p))(before?.list.find((x) => x.id === p.id))) } : before;
    const its = now ? { points: now } : {};
    const none = (not: Not<UnheardWhy>) => this.put(task, { ...base, answer: last, earlier, ...(done ? { done } : {}), ...its, ...not, state: 'not', at });
    if ('why' in got) return none({ why: got.why, ...(got.resetsAt ? { until: got.resetsAt } : {}) });
    if (!findings) return none({ why: 'unreadable' });
    const kept = this.keptOf(id, findings, last?.findings, earlier, (a, b) => sameQuote(a.text, b.text), (f) => ({ text: f.text, ...(f.outside ? { outside: f.outside } : {}) }));
    this.put(task, {
      ...{ state: 'answered', at, leadId: lead.chat.id, asked: base.asked, newer: null, toldSince: null, apart },
      answer: { at, model: way.name, reports: material.reports.length, leftOut: leftOut + all.length - material.reports.length, findings, ...(more ? { more } : {}), ...(alreadyTold ? { alreadyTold } : {}), ...(unplaced ? { unplaced } : {}) },
      earlier: kept,
      ...(done ? { done } : {}),
      ...its,
    });
  }

  // What he did with a finding goes on to the one that says the same; of the others what he did nothing with is kept for a message of his
  // that may still hold its words. Returns the earlier ones.
  private keptOf<T extends { did?: UnheardFinding['did'] }>(id: Id, findings: T[], last: readonly T[] | undefined, earlier: readonly T[], same: (a: T, b: T) => boolean, words: (f: T) => Gone): T[] {
    const acted = [...(last ?? []), ...earlier].filter((f) => f.did);
    for (const f of findings) {
      const did = acted.find((x) => same(x, f))?.did;
      if (did) f.did = did;
    }
    const gone = (last ?? []).filter((f) => !f.did && !findings.some((x) => same(x, f)));
    if (gone.length) this.deps.store.putSetting(GONE + id, JSON.stringify([...gone.map(words), ...this.gone(id)].slice(0, EARLIER)));
    return acted.filter((x) => !findings.some((f) => same(x, f))).slice(0, EARLIER);
  }

  /* ---------- what was done ---------- */

  // What the questions get: read before anything is spent. A look that could not be made says why.
  private async lookAt(task: Task, lead: Lead, record: TaskRecord, at: MergeCommits, two: boolean, pull: { title: string; text: string } | null): Promise<{ look: Look | null; compared: Compared }> {
    const { deps } = this;
    const whose: Whose[] = [...deps.chats()].flatMap((c) => {
      const times = timesIn(c, deps.task).filter((t) => t.id === task.id);
      return times.length ? [{ chatId: c.id, times }] : [];
    });
    if (lead.from && record.mine.size) whose.push({ chatId: lead.chat.id, times: [{ from: lead.from }], agents: record.mine });
    const { said, talk, reports, words } = record;
    const his = [...said, ...talk.filter((s) => s.named.has(task.id) || !s.named.size)].filter((s) => s.from === 'user' && s.kind === 'order' && s.tool !== 'shell');
    const first = lead.from ? this.source.orderBefore(lead.chat.id, lead.from) : null; // the one that led to this task
    const asked = [...(first ? [first] : []), ...his].sort((a, b) => a.at.localeCompare(b.at));
    const nameOf = (chatId: Id) => deps.chat(chatId)?.name ?? 'A chat';
    const gave = [...said, ...talk.filter((s) => !!s.to && typeof s.to !== 'string' && !!s.to.agent && record.mine.has(s.to.agent))];
    const orders = gave
      .flatMap((s) => {
        const to = s.to && typeof s.to !== 'string' ? s.to : null;
        return to && typeof s.from !== 'string' && ((s.kind === 'order' && to.agent) || ((s.kind === 'ask' || s.kind === 'tell') && whose.some((w) => w.chatId === to.chatId))) ? [{ at: s.at, to: to.agent ? 'an agent' : nameOf(to.chatId), text: s.text }] : [];
      })
      .sort((a, b) => a.at.localeCompare(b.at));
    const { secrets, compared, words: heard, change, commands } = await cleaned(
      deps.store,
      { title: task.name, pull, reports, words, told: record.told, asked, orders, whose },
      (known) =>
        deps.change(task, at, known, this.stop.signal).catch((err: unknown) => {
          if (!this.stop.signal.aborted) deps.log(`reading what task ${task.id.slice(0, 8)} changed failed: ${appError(err)}`);
          return undefined;
        }),
    );
    if (!two) return { look: null, compared };
    if (!change) return { look: { at, why: change === null ? 'big' : 'failed' }, compared };
    const ran = await ranOf(deps.store, commands, secrets);
    const material: DoneMaterial = { title: task.name, asked, orders, reports, told: toldIn({ reports, told: heard }, ROOM.told), change, ran };
    return { look: { at, material, parts: partsOf(material, secrets) }, compared };
  }

  // Is there something to ask? Not when only the last commit is another one, or when it cannot be asked: then its state says so.
  private whatWas(task: Task, look: Look, seen: Seen, tried: Tried | null, again: boolean): { material: DoneMaterial; parts: Parts; tried: Omit<Tried, 'got'> } | null {
    const { at, why, material, parts } = look;
    const done = emptyDone(task.unheard?.done);
    const now = { commit: at.head, last: seen.last ?? '', at: this.deps.now() };
    const n = again && tried?.commit === at.head ? tried.n + 1 : 0;
    if (!material || !parts) {
      this.keepTried(task.id, { ...now, sum: '', n, got: why! });
      this.putDone(task, { ...done, why: why!, state: 'not', at: this.iso() });
      return null;
    }
    const sum = createHash('sha256').update(material.change.text).digest('hex');
    if (tried?.sum === sum && !again) {
      this.keepTried(task.id, { ...tried, commit: at.head });
      if (tried.got === 'answer' && done.answer) this.putDone(task, { ...done, state: 'looked', at: this.iso(), answer: { ...done.answer, commit: at.head } });
      else this.putDone(task, { ...done, state: 'not', why: tried.got === 'answer' ? 'failed' : tried.got, at: this.iso() });
      return null;
    }
    return { material, parts, tried: { ...now, sum, n } };
  }

  private async lookOver(task: Task, lead: Lead, way: Way, { material, parts, tried }: { material: DoneMaterial; parts: Parts; tried: Omit<Tried, 'got'> }): Promise<void> {
    const ask = (question: string, text: string) => this.askModel('change looked at', task, lead, way, DONE_SYSTEM, question, text);
    const ends = (got: Tried['got'], done: (was: UnheardDone) => UnheardDone) => {
      if (this.isGone(task)) return;
      this.deps.store.atomic(() => {
        this.keepTried(task.id, { ...tried, got });
        this.putDone(task, done(emptyDone(task.unheard?.done))); // he may have said meanwhile what he knows
      });
    };
    const none = (not: Not<UnheardDoneWhy>) => ends(not.why, (was) => ({ ...was, ...not, state: 'not', at: this.iso() }));
    const got = await askDone(ask, way, material, parts, () => this.iso(), () => this.stop.signal.aborted);
    if (!got) return;
    if ('not' in got) return none(got.not);
    const { findings, unplaced } = got;
    ends('answer', (was) => {
      const at = this.iso();
      const earlier = this.keptOf(task.id, findings, was.answer?.findings, was.earlier, sameDone, (f) => ({ text: f.what, outside: MODEL_READ }));
      const { change, ran } = material;
      const answer = { at, model: way.name, commit: tried.commit, letters: { read: change.read, of: change.of }, commands: { read: ran.read, of: ran.of }, findings, ...(unplaced ? { unplaced } : {}) };
      return { state: 'looked', at, toldSince: null, answer, earlier };
    });
  }

  private keepTried(id: Id, tried: Tried): void {
    this.deps.store.putSetting(TRIED + id, JSON.stringify(tried));
  }
  private putDone(task: Task, done: Partial<UnheardDone> & Pick<UnheardDone, 'state' | 'at'>): void {
    if (task.unheard) this.put(task, { ...task.unheard, done: { ...emptyDone(task.unheard.done), ...done } });
  }

  // What its writer had from outside when it wrote it.
  private outsideOf({ by, at, place, agent, messageId }: HeardReport): Promise<OutsideText | null> | OutsideText | null {
    if (agent) return this.deps.outsideAt({ ...place, at }, agent);
    const m = messageId && this.deps.store.getMessage(messageId);
    return (m ? (m.readOutside ?? m.heardOutside) : sinceTheUser(this.deps.chat(by.chatId))) ?? null;
  }

  private put(task: Task, { apart, done, ...unheard }: Unheard): void {
    task.unheard = { ...withWhy(unheard), ...(apart ? { apart } : {}), ...(done ? { done: withWhy(done) } : {}) };
    this.deps.save(task);
  }

  private iso(): IsoTime {
    return new Date(this.deps.now()).toISOString();
  }

  /* ---------- what the user did with it ---------- */

  opened(task: Task): void {
    if (task.status !== 'open') return;
    const { unheard: u } = task;
    if ((u?.toldSince && isOpen(u)) || (u?.done?.toldSince && isDoneOpen(u))) {
      this.opens.add(task.id);
      this.soon(task.id);
    }
    if (task.unheardOpened || (u?.asked && u.done && u.done.why !== 'before')) return;
    task.unheardOpened = true;
    this.deps.save(task);
    this.soon(task.id);
  }

  know(task: Task, ids: readonly Id[], on: boolean): void {
    this.change(task, (f) => {
      if (!ids.includes(f.id) || (on ? f.did?.what === 'known' : f.did?.what !== 'known')) return f;
      const { did: _, ...rest } = f;
      return (on ? { ...rest, did: { what: 'known', at: this.iso() } } : rest) as typeof f;
    });
  }

  // Findings of the task that a later answer did not have, the last ones.
  private gone(id: Id): Gone[] {
    return listOf(saved(this.deps.store, GONE + id), (f): f is UnheardFinding => isMap(f) && isText(f.text));
  }

  // Do the words of findings stand in this text of the user's? He can have them in a field since an answer before the last one. outside:
  // one of them had some.
  quoted(text: string): { outside?: OutsideText } | null {
    const all = [...this.deps.tasks()]
      .flatMap(({ id, unheard: u }): Gone[] => {
        const done = u?.done ? [...(u.done.answer?.findings ?? []), ...u.done.earlier] : [];
        return u?.answer || u?.done?.answer || u?.points ? [...done.map((f) => ({ text: f.what, outside: MODEL_READ })), ...(u.answer?.findings ?? []), ...(u.points?.list ?? []), ...u.earlier, ...this.gone(id)] : [];
      })
      .filter((f) => sentWords(text, f.text));
    const outside = all.find((f) => f.outside)?.outside;
    return all.length ? (outside ? { outside } : {}) : null;
  }

  // Did he send the words of a finding to a chat?
  private sent(chatId: Id, text: string, at: IsoTime): void {
    for (const t of this.deps.tasks()) {
      const { answer, done, points } = t.unheard ?? {};
      if (![answer, done?.answer].some((a) => a?.findings.length && at >= a.at) && !(points?.list.length && at >= points.at)) continue;
      this.change(t, (f) => (sentWords(text, 'what' in f ? f.what : f.text) && !(f.did && f.did.at >= at) ? { ...f, did: { what: chatId === t.coderChatId ? 'back' : 'asked', at, chatId } } : f));
    }
  }

  private change(task: Task, of: <T extends UnheardFinding | DoneFinding>(f: T) => T): void {
    const u = task.unheard;
    if (!u) return;
    let other = false;
    const all = <T extends UnheardFinding | DoneFinding>(list: T[], keep = false): T[] => {
      const now = list.map((f) => of(f)).filter((f) => !keep || f.did);
      other ||= now.length !== list.length || now.some((f, i) => f !== list[i]);
      return now;
    };
    const both = <T extends UnheardFinding | DoneFinding, A extends { findings: T[] }>(x: { answer: A | null; earlier: T[] }) => ({ answer: x.answer && { ...x.answer, findings: all(x.answer.findings) }, earlier: all(x.earlier, true) });
    const now = { ...u, ...both<UnheardFinding, UnheardAnswer>(u), ...(u.done ? { done: { ...u.done, ...both<DoneFinding, DoneAnswer>(u.done) } } : {}), ...(u.points ? { points: { ...u.points, list: all(u.points.list) } } : {}) };
    if (other) this.put(task, now);
  }
}
