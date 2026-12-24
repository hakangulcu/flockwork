// "Who heard this?": what the window decides by itself. With which words he asks, the order of the rows, who is ticked, and the words
// of a card, a row and the button. It says two things only, "has it" and "may have it", and never more than the engine knows. Pure.
import type { Heard, HeardAgent, HeardChat, HeardCode, HeardOf, HeardTold, HeardWay, HeardWork, Id, IsoTime, WhoHeard } from '../shared/protocol';
import { clockOf, whenOf } from './calm/parts';
import { literal } from './literal';

/* ---------- with which words ---------- */

const LETTERS = /[\p{L}\p{N}]/gu;
const withoutStop = (text: string): string => text.trim().replace(/(?<![.…])[.。]$/u, '');

// The sentence at a place of a text: from where to where, without the white space behind it.
export function sentenceAt(text: string, at: number): [from: number, to: number] {
  for (const { index, segment } of new Intl.Segmenter(undefined, { granularity: 'sentence' }).segment(text)) {
    if (at > index + segment.length || (at === index + segment.length && at < text.length)) continue;
    const from = index + segment.length - segment.trimStart().length;
    return [from, Math.max(from, index + segment.trimEnd().length)];
  }
  return [0, text.length];
}

// Where words stand in a text, by their letters alone: from the first one to behind the last one.
export function placeOf(text: string, words: string): [from: number, to: number] | null {
  const [all, some] = [text, words].map((s) => [...s.matchAll(LETTERS)]) as [RegExpExecArray[], RegExpExecArray[]];
  const i = some.length ? all.map((m) => m[0]).join('').indexOf(some.map((m) => m[0]).join('')) : -1;
  if (i < 0) return null;
  // A letter of two units counts once in the list and twice in the text.
  let n = 0;
  const first = all.findIndex((m) => (n += m[0].length) > i);
  const last = all[first + some.length - 1]!;
  return [all[first]!.index, last.index + last[0].length];
}

// The words as they stand in the record, where the window draws them without the signs of Markdown. Not found there: as he sees them.
export function asWritten(record: string, seen: string): string {
  const at = placeOf(record, seen);
  if (!at) return seen.trim();
  const [from, to] = at;
  // What he marked in front of the first letter and behind the last one stands there too, if it does so in the record.
  const letters = [...seen.matchAll(LETTERS)];
  const [head, tail] = [seen.slice(0, letters[0]!.index).trim(), seen.slice(letters.at(-1)!.index + letters.at(-1)![0].length).trim()];
  return `${record.slice(0, from).endsWith(head) ? head : ''}${record.slice(from, to)}${record.slice(to).startsWith(tail) ? tail : ''}`;
}

// marked: what he marked in this line; else the sentence that he points at, or all of the line.
export const askedWith = (record: string, { marked, sentence }: { marked?: string; sentence?: string }): string => {
  const seen = marked?.trim() || sentence?.trim();
  return withoutStop(seen ? asWritten(record, seen) : record);
};

/* ---------- the answer ---------- */

// While it is open no row changes its place: new ones come behind the others, and so does one that has it now and only may have had it
// before.
export function settled(was: readonly HeardChat[], now: readonly HeardChat[]): HeardChat[] {
  const place = new Map(was.map((h, i) => [h.chatId, { i, heard: h.heard }]));
  const at = (h: HeardChat, i: number) => {
    const had = place.get(h.chatId);
    return had?.heard === h.heard ? had.i : was.length + i;
  };
  const all = now.map((h, i) => ({ h, at: at(h, i) })).sort((a, b) => a.at - b.at);
  return (['has', 'may'] as const).flatMap((is) => all.filter(({ h }) => h.heard === is).map(({ h }) => h));
}

// soon: the words are in a message that still waits, so nothing in its record has them yet.
export const isSoon = (h: HeardChat): boolean => h.heard === 'has' && !!h.waits;
export function sumOf(w: WhoHeard): { has: number; soon: number; may: number; work: number } {
  const n = (of: (h: HeardChat) => boolean) => w.chats.filter(of).length;
  return { has: n((h) => h.heard === 'has' && !h.waits), soon: n(isSoon), may: n((h) => h.heard === 'may'), work: w.work.filter((x) => x.holds).length };
}

/* ---------- who gets the correction ---------- */

// all: whether those of a group are ticked at first; one: what he said of one chat. wakes: those that rest and start a turn for it.
export interface Ticks {
  all: { has: boolean; may: boolean };
  one: ReadonlyMap<Id, boolean>;
  wakes: ReadonlySet<Id>;
}
// Those that have it get it, those that may have it do not, until he says something else.
export const FIRST: Ticks = { all: { has: true, may: false }, one: new Map(), wakes: new Set() };

export const canTell = (h: HeardChat): boolean => h.tell.how !== 'not';
export const isTicked = (t: Ticks, h: HeardChat): boolean => canTell(h) && (t.one.get(h.chatId) ?? t.all[h.heard]);
export const isWoken = (t: Ticks, h: HeardChat): boolean => !!h.tell.rests && t.wakes.has(h.chatId) && isTicked(t, h);

export function ticked(t: Ticks, h: HeardChat, on: boolean): Ticks {
  return { ...t, one: new Map(t.one).set(h.chatId, on), wakes: on ? t.wakes : new Set([...t.wakes].filter((id) => id !== h.chatId)) };
}
export function tickedAll(t: Ticks, of: readonly HeardChat[], on: boolean): Ticks {
  const ids = new Set(of.map((h) => h.chatId));
  return { all: { ...t.all, ...(of[0] && { [of[0].heard]: on }) }, one: new Map([...t.one].filter(([id]) => !ids.has(id))), wakes: on ? t.wakes : new Set([...t.wakes].filter((id) => !ids.has(id))) };
}
export function woken(t: Ticks, h: HeardChat, on: boolean): Ticks {
  const wakes = new Set([...t.wakes].filter((id) => id !== h.chatId));
  return on ? { ...ticked(t, h, true), wakes: wakes.add(h.chatId) } : { ...t, wakes };
}

export interface Plan {
  to: { chatId: Id; start?: true }[];
  now: number;
  wake: number;
  next: number;
  key: string; // what the button does: another key is another button, and a press on the one before does not count
}
export function planOf(t: Ticks, chats: readonly HeardChat[]): Plan {
  const all = chats.filter((h) => isTicked(t, h)).map((h) => ({ h, is: isWoken(t, h) ? ('wake' as const) : h.tell.how === 'now' ? ('now' as const) : ('next' as const) }));
  const n = (is: string) => all.filter((x) => x.is === is).length;
  return { to: all.map(({ h, is }) => ({ chatId: h.chatId, ...(is === 'wake' && { start: true as const }) })), now: n('now'), wake: n('wake'), next: n('next'), key: all.map(({ h, is }) => `${h.chatId}:${is}`).join(' ') };
}

const MOST = 44; // letters that fit on the button
// name: of the only one that gets it.
export function buttonWords({ now, wake, next, to }: Plan, name: string): string {
  if (!to.length) return 'Tell nobody';
  if (to.length === 1) {
    const words = (who: string) => (now ? `Tell ${who} now` : wake ? `Wake ${who} and tell it` : `Tell ${who} with its next turn`);
    return words(name).length > MOST ? words('1') : words(name);
  }
  const later = `${next} with ${next === 1 ? 'its' : 'their'} next turn`;
  if (now) return `Tell ${[`${now} now`, wake && `wake ${wake}`, next && later].filter(Boolean).join(', ')}`;
  return wake ? (next ? `Wake ${wake}, tell ${later}` : `Wake ${wake} and tell them`) : `Tell ${later}`;
}

// Who may have it and is not ticked: he has to know it before he presses.
export function leftOut(t: Ticks, chats: readonly HeardChat[]): string {
  const n = chats.filter((h) => h.heard === 'may' && canTell(h) && !isTicked(t, h)).length;
  return n ? `${n} that may have it ${n === 1 ? 'is' : 'are'} not ticked.` : '';
}

/* ---------- what became of it ---------- */

export interface Told extends HeardTold {
  text: string; // what he wrote
  sent: IsoTime; // when he pressed
  at: IsoTime; // when the engine had done it
}
type Did = HeardTold['chats'][number]['did'];
export interface Of extends Pick<HeardTold['chats'][number], 'why' | 'code'> {
  did: Did | 'read'; // read: it waited for its next turn, and that has begun since
  at: IsoTime;
  now: boolean; // it is what came of this press, and not of an earlier one
}
// What the app knows of the correction to one chat: of the last press, else of what he sent before. null: none went there.
export function toldOf(told: Told | null, h: HeardChat): Of | null {
  const d = told?.chats.find((x) => x.chatId === h.chatId);
  if (!d) return h.told ? { did: h.told.read ? 'now' : 'next', at: h.told.at, now: false } : null;
  const { did, why, code } = d;
  return { did: did === 'next' && h.told?.read && h.told.at >= told!.sent ? 'read' : did, why, code, at: told!.at, now: true };
}
export const DID: Record<Of['did'], string> = { now: 'told', started: 'started', read: 'told', next: 'next turn', before: 'told before', not: 'not told' };

export function toldWords(told: Told, chats: readonly HeardChat[]): string {
  const all = told.chats.map((d) => toldOf(told, chats.find((h) => h.chatId === d.chatId) ?? ({ chatId: d.chatId } as HeardChat))!.did);
  const n = (...of: Of['did'][]) => all.filter((d) => of.includes(d)).length;
  const its = (k: number) => (k === 1 ? 'its' : 'their');
  const [now, next, read, before, not] = [n('now', 'started'), n('next'), n('read'), n('before'), n('not')];
  return [
    now && `${now} told at ${clockOf(told.at)}`,
    next && `${next} ${next === 1 ? 'gets' : 'get'} it with ${its(next)} next turn`,
    read && `${read} got it with ${its(read)} next turn`,
    before && `${before} had been told before`,
    not && `${not} not told`,
  ].filter(Boolean).map((s) => `${s}.`).join(' ');
}

/* ---------- the word on a card of the map ---------- */

export interface Word {
  text: string;
  short: string; // without the time, where a card says more than its name
  strong: boolean;
}
const wordOf = (short: string, strong: boolean, at?: IsoTime): Word => ({ short, strong, text: at ? `${short}, ${whenOf(at)}` : short });
export function mapWord(h: HeardChat, told: Told | null): Word {
  const t = toldOf(told, h);
  if (t?.did === 'now' || t?.did === 'read') return wordOf('told', true, t.at);
  if (t?.did === 'started') return wordOf('told and started', true, t.at);
  if (t?.did === 'next') return wordOf('gets it next turn', false);
  if (t?.did === 'before') return wordOf('told before', true);
  if (t?.did === 'not') return wordOf('not told', false);
  if (h.waits) return wordOf(`${h.heard === 'has' ? 'gets' : 'may get'} it next turn`, false);
  const has = h.heard === 'has';
  const { n, more } = h.onlyAgents ? agentsOf(h, h.heard) : { n: 0, more: false };
  const who = n === 1 && !more ? 'an agent ' : n ? `${n}${more ? '+' : ''} agents ` : '';
  return wordOf(`${who}${has ? (n > 1 ? 'have' : 'has') : 'may have'} it`, has, h.at);
}
// Its agents that have it, or may have it. The list begins with those that have it: when it is cut before the first that only may, the
// app does not know what the others do. more: there are more than so many.
export function agentsOf(h: HeardChat, is: Heard): { n: number; more: boolean; list: HeardAgent[] } {
  const list = (h.agents ?? []).filter((a) => a.heard === is);
  const cut = h.agentsMore ?? 0;
  const mays = (h.agents ?? []).some((a) => a.heard === 'may');
  return { n: list.length + (is === 'may' && mays ? cut : 0), more: cut > 0 && !mays && is === 'has', list };
}

// The answer as the map shows it.
export interface OnMap {
  chats: ReadonlyMap<Id, HeardChat>;
  words: ReadonlyMap<Id, Word>;
  first: Id; // to whom it was said, or who said it
  keeps: ReadonlySet<Id>; // they stand on the map however old they are: those that have it
}
export function onMapOf({ said, chats }: Pick<WhoHeard, 'said' | 'chats'>, told: Told | null, of: HeardOf): OnMap {
  // The engine names no way to the chat where it was said, when that was no message of the app. Who said it is known, so the way is too.
  const { from, at } = said;
  const way: HeardWay | undefined = from !== of.chatId && (from === 'user' || chats.some((h) => h.chatId === from)) ? { from, kind: from === 'user' ? 'user' : 'tell', at, text: of.text, holds: true } : undefined;
  return {
    first: of.chatId,
    chats: new Map(chats.map((h) => [h.chatId, way && h.chatId === of.chatId && !h.way ? { ...h, way } : h])),
    words: new Map(chats.map((h) => [h.chatId, mapWord(h, told)])),
    keeps: new Set(chats.filter((h) => h.heard === 'has').map((h) => h.chatId)),
  };
}

/* ---------- words at the side ---------- */

const WHY: Partial<Record<HeardCode, string>> = {
  removed: 'It is no longer in the app',
  left: 'It was closed outside the app',
  shown: 'It runs outside the app: write to it there',
  elsewhere: 'It is open outside the app now, and gets it when it comes back',
  task_done: 'Its task is finished',
  task_ends: 'Its task is being finished',
};
export const whyWords = ({ why, code }: { why?: string; code?: HeardCode }): string => (code && WHY[code]) || literal(why ?? '');

// Where a press on a chat of the answer leads: to its words, else to the message by which it may have come.
export function lineOf(h: HeardChat): { seq?: number; words?: string } {
  const seq = h.place?.seq ?? h.way?.seq;
  const [, words] = h.place ? around(h.place.text, h.place.marks) : ['', ''];
  return { ...(seq !== undefined && { seq }), ...(words && { words }) };
}

// The words around those that were looked for, in one line: they stand at its beginning, or not far from it.
export function around(text: string, marks: readonly [number, number][]): [before: string, words: string, after: string] {
  const [a, b] = marks[0] ?? [0, 0];
  const from = a > 26 ? text.lastIndexOf(' ', a - 14) + 1 : 0;
  return [`${from > 0 ? '…' : ''}${literal(text.slice(from, a))}`, literal(text.slice(a, b)), literal(text.slice(b))];
}

export const filesOf = (x: HeardWork): { how: string; files: HeardWork['files']; more: number; after: string } => {
  const out = x.files.length > 0 && x.files.every((f) => f.out);
  return { how: out ? 'Had it in' : 'Has it in', files: x.files.slice(0, 2), more: Math.max(0, x.files.length - 2), after: out ? `, and a later edit took it out there` : '' };
};
