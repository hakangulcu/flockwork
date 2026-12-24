// What the search in all chats finds a line of a transcript by, and how it shows it. The engine keeps an index in front of
// this (engine/search.ts).
import { toolArgs } from './describe.js';
import { ownWords } from './own-words.js';
import type { FoundPlace, Id, TranscriptItem } from './protocol.js';

const MOST = 50_000; // characters of one line that can be found
const SHOWN = 240; // characters of a place
const LOOKED = 50; // places of one word in one line

/* ---------- its words ---------- */

// Spaces as one, lines kept. A letter with its accent is one character, also in a file name from macOS.
const tidy = (text: string): string => text.normalize('NFC').replace(/[^\S\n]+|\0/g, ' ').replace(/ ?\n[\n ]*/g, '\n').trim();

// Turkish and English find each other: small letters, and all without their dots, tails and accents. Each character stays one,
// so a place in it is the same place in the text.
const FOLDS = new Map([['ı', 'i'], ['İ', 'i'], ['\n', ' '], ['’', "'"]]);
export const fold = (text: string): string =>
  text
    .replace(/[\n’\u0080-\u024f\u1e00-\u1eff]/g, (c) => {
      let f = FOLDS.get(c);
      if (!f) FOLDS.set(c, (f = c.normalize('NFD')[0]!));
      return f;
    })
    .toLowerCase();

const WORDS = 12;
const TYPED = 400; // characters: the beginning of a long text that was pasted

// What the user typed: each word, and what stands in quotes as one. Signs around a word do not count, those in a file name do.
export const wordsOf = (typed: string): string[] => allWords(typed).slice(0, WORDS);
// Whether there is a word to look for, and whether some do not count.
export const canFind = (words: readonly string[]): boolean => words.some((w) => [...w].length > 2);
export const someLeftOut = (typed: string): boolean => typed.trim().length > TYPED || allWords(typed).length > WORDS;

function allWords(typed: string): string[] {
  const words: string[] = [];
  for (const m of fold(tidy(typed.trim().slice(0, TYPED).replace(/[“”„«»]/g, '"'))).matchAll(/"([^"]*)"?|[^\s"]+/g)) {
    const word = m[1]?.trim() ?? m[0].replace(/^[([{<'`]+|[)\]}>'`.,;:!?]+$/g, '');
    if (word && !words.includes(word)) words.push(word);
  }
  return words;
}

export interface Line {
  from: FoundPlace['from'] | null; // null: the chat itself
  tool?: string;
  text: string;
}

// What the app and the CLIs put around a message of another chat.
const FRAMES = /^\[(?:[^\n]*From chat "|Output of the local model |End of output )[^\n]*(?:\n|$)/gm;
export const withoutFrame = (text: string): string => text.replace(FRAMES, '');
// What a file gets is not what was said or done, and it is long.
const CONTENT = /^(content|new_?string|old_?string|new_source|edits|todos|CodeContent|ReplacementContent|TargetContent|ReplacementChunks)$/i;

function texts(value: unknown, depth = 0): string[] {
  if (typeof value === 'string') return [value];
  if (!value || typeof value !== 'object' || depth > 4) return [];
  return Object.entries(value).flatMap(([key, v]) => (CONTENT.test(key) ? [] : texts(v, depth + 1)));
}

// What can be found of an item: orders, answers, messages, commands and names of files. Not what tools returned, nor thoughts.
export function lineOf(item: TranscriptItem): Line | null {
  const line = (from: Line['from'], text: string, tool?: string): Line | null => {
    const t = tidy(text.slice(0, MOST));
    return t ? { from, text: t, ...(tool ? { tool } : {}) } : null;
  };
  switch (item.type) {
    case 'user_text':
      return line(item.from, item.from === 'user' ? ownWords(item.text) : withoutFrame(item.text));
    case 'assistant_text':
      return line(null, item.text);
    case 'tool_call':
      return line(null, texts(typeof item.input === 'string' ? item.input : toolArgs(item.input)).join('\n'), item.name);
    case 'subagent': // its job is in the call that started it
      return line(null, item.text ?? '', 'Agent');
    case 'question':
      return line(null, item.questions.flatMap((q) => [q.question, ...q.options.map((o) => o.label)]).join('\n') || (item.raw ?? ''));
    case 'question_answered':
      return line('user', item.text);
    case 'shell':
      return line('user', item.command, 'shell');
    case 'error':
      return line('app', item.text);
    default:
      return null;
  }
}

/* ---------- the place ---------- */

const ENDS = '.!?…';
// The sentence that holds these characters, or the line without one.
function sentenceAt(text: string, from: number, to: number): [number, number] {
  let [start, end] = [from, to];
  while (start > 0 && text[start - 1] !== '\n' && !(text[start - 1] === ' ' && ENDS.includes(text[start - 2] ?? ' '))) start--;
  while (end < text.length && text[end] !== '\n' && !(text[end] === ' ' && ENDS.includes(text[end - 1]!))) end++;
  return [start, end];
}

export interface Shown {
  text: string;
  marks: [from: number, to: number][];
  grade: number; // 0: every word at the start of a word, in one sentence. 1: not in one sentence. 2: only inside of others
}

// The sentence of a line with the most of the words; null when one of them is not in the line.
export function placeIn(text: string, words: readonly string[]): Shown | null {
  const low = fold(text);
  const hits: [number, number][] = [];
  let starts = true;
  for (const w of words) {
    let begins = false;
    let n = 0;
    for (let i = low.indexOf(w); i >= 0 && n < LOOKED; i = low.indexOf(w, i + 1), n++) {
      hits.push([i, i + w.length]);
      begins ||= i === 0 || !/[\p{L}\p{N}]/u.test(low[i - 1]!) || !/[\p{L}\p{N}]/u.test(w[0]!);
    }
    if (!n) return null;
    starts &&= begins;
  }
  if (!hits.length) return null;
  hits.sort((a, b) => a[0] - b[0]);
  let best = { count: 0, start: 0, end: 0, at: 0 };
  for (const [from, to] of hits) {
    if (best.count === words.length) break;
    if (to <= best.end) continue;
    const [start, end] = sentenceAt(text, from, to);
    const count = words.filter((w) => low.slice(start, end).includes(w)).length;
    if (count > best.count) best = { count, start, end, at: from };
  }
  const { shown } = shownAt(text, best.at, best);
  return { text: shown, marks: marksIn(fold(shown), words), grade: !starts ? 2 : best.count < words.length ? 1 : 0 };
}

// The sentence of a text around these characters, or as much of a long one as is shown. from: where that begins in the text, and
// ahead: how many characters stand in front of it that are not in the text.
export function shownAt(text: string, at: number, sentence?: { start: number; end: number }): { shown: string; from: number; ahead: number } {
  const [first, last] = sentence ? [sentence.start, sentence.end] : sentenceAt(text, at, at);
  let [start, end] = [first, last];
  if (end - start > SHOWN) {
    // From one space to another.
    const from = Math.max(start, at - SHOWN / 3);
    const space = text.indexOf(' ', from);
    if (from > start) start = space >= 0 && space < at ? space + 1 : from;
    if (end > start + SHOWN) end = Math.max(text.lastIndexOf(' ', start + SHOWN), start + SHOWN / 2);
  }
  const ahead = start > first ? '… ' : '';
  return { shown: `${ahead}${text.slice(start, end)}${end < last ? ' …' : ''}`, from: start, ahead: ahead.length };
}

function marksIn(low: string, words: readonly string[]): [number, number][] {
  const all = words.flatMap((w) => {
    const found: [number, number][] = [];
    for (let i = low.indexOf(w); i >= 0; i = low.indexOf(w, i + w.length)) found.push([i, i + w.length]);
    return found;
  });
  const marks: [number, number][] = [];
  for (const [from, to] of all.sort((a, b) => a[0] - b[0])) {
    const last = marks.at(-1);
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else marks.push([from, to]);
  }
  return marks;
}

/* ---------- the best of them ---------- */

const CHATS = 20;
const PLACES = 3;

// The places found so far, by chat: the best ones, and the newest of those.
export class Findings {
  private readonly chats = new Map<Id, (FoundPlace & { grade: number })[]>();
  private cut = false;

  // Nothing further back can be better for this chat, or for any.
  full(chatId: Id): boolean {
    const have = this.chats.get(chatId);
    return have?.length === PLACES && have.every((p) => !p.grade);
  }
  get any(): boolean {
    return this.chats.size > 0;
  }
  get done(): boolean {
    return this.chats.size > CHATS && [...this.chats.values()].filter((x) => !x[0]!.grade).length > CHATS;
  }

  add(chatId: Id, seq: number, at: string, line: Line, words: readonly string[]): void {
    const found = placeIn(line.text, words);
    if (!found) return;
    const list = this.chats.get(chatId) ?? [];
    list.push({ seq, at, from: line.from ?? chatId, ...(line.tool ? { tool: line.tool } : {}), ...found });
    list.sort((a, b) => a.grade - b.grade || b.at.localeCompare(a.at) || b.seq - a.seq);
    this.cut ||= list.length > PLACES;
    this.chats.set(chatId, list.slice(0, PLACES));
  }

  list(): { chats: { chatId: Id; places: FoundPlace[] }[]; more: boolean } {
    const chats = [...this.chats].sort(([, [a]], [, [b]]) => a!.grade - b!.grade || b!.at.localeCompare(a!.at));
    return {
      chats: chats.slice(0, CHATS).map(([chatId, places]) => ({ chatId, places: places.map(({ grade: _, ...p }) => p) })),
      more: this.cut || chats.length > CHATS,
    };
  }
}
