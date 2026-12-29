// What a message is about: its text from the first sentence that is its own. A chat puts the same rules before each question to
// another one; what this sender also put at the beginning of other messages says nothing. Always words of the text, never a
// summary. Pure.
import type { Message } from './protocol.js';
import { sentencesIn } from './sentence.js';

const READ = 4_000; // of a long text: its beginning
const MOST = 40; // sentences
const NEAR = 3; // so many places apart it is still the same place: one of them can have a rule more
const LITTLE = 3; // fewer words say nothing alone, and are no beginning that repeats: "Yes."
const SLASH = /^\s*\/[a-z][\w:-]*(?=\s)\s*/i;
const HEADING = /^\s{0,3}#{1,6}\s|^\s*(\*\*|__)[^*_]+\1:?\s*$/;
const ITEM = /^\s*(?:[-*+•]|\d{1,3}[.)])\s/;
const SIGNS = String.raw`[\s*_#>]*`;
// What only names the thing behind it, on a line of its own or before the words.
const LABEL = new RegExp(String.raw`^${SIGNS}(?:(?:my|the|your) )?(?:task|question|goal|job|order|request|topic|subject|problem|görev|soru|amaç|hedef|konu|iş)(?: \d{1,3})?${SIGNS}[:：]${SIGNS}`, 'iu');
const BARE = /^[^.!?…]{1,40}[:：][\s*_]*$/u;

interface Unit {
  from: number;
  key: string; // its words
  words: number;
  leads: boolean; // to what stands below it
}

const wordsIn = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

// Its sentences in order. A line that a sentence goes over does not end it; a heading, a point of a list and a label do.
function unitsOf(text: string, from: number): Unit[] {
  const parts: { from: number; to: number; title: boolean }[] = [];
  let before = '';
  for (const m of text.slice(from, from + READ).matchAll(/[^\n]+|\n(?=\n)/g)) {
    const line = m[0].trimEnd();
    const [at, title] = [from + m.index, HEADING.test(line)];
    const last = parts.at(-1);
    const goesOn = last && before && !last.title && !title && !ITEM.test(line) && !LABEL.test(line) && !BARE.test(before) && !BARE.test(line) && !(before.length < 60 && /^\s*\p{Lu}/u.test(line));
    if (goesOn) last.to = at + line.length;
    else if (line.trim()) parts.push({ from: at, to: at + line.length, title });
    before = line.trim() && line;
  }
  const units: Unit[] = [];
  for (const { from: start, to, title } of parts) {
    let at = start;
    const raw = text.slice(start, to);
    for (const sentence of title ? [raw] : sentencesIn(raw)) {
      const words = wordsIn(sentence);
      const begins = text.indexOf(sentence, at);
      at = begins + sentence.length;
      if (words.length) units.push({ from: begins, key: words.join(' '), words: words.length, leads: title ? !/[.!?…][\s*_]*$/u.test(raw) : BARE.test(sentence) && words.length <= 4 });
      if (units.length >= MOST) return units;
    }
  }
  return units;
}

// The texts of one sender: what stands at the beginning of which of them.
export class Beginnings {
  private readonly texts = new Set<string>(); // one that was sent again is no other
  private readonly at = new Map<string, number[]>(); // a sentence -> at which place in how many texts

  constructor(texts: Iterable<string> = []) {
    for (const text of texts) this.add(text);
  }

  add(text: string, { units } = splitOf(text)): void {
    if (this.texts.has(text)) return;
    this.texts.add(text);
    for (const [key, i] of placesIn(units)) {
      const places = this.at.get(key) ?? [];
      places[i] = (places[i] ?? 0) + 1;
      this.at.set(key, places);
    }
  }

  // All of the text where nothing of its own is left, or only a word or two.
  ownWords(text: string, { from, units } = splitOf(text)): string {
    const own = this.texts.has(text) ? placesIn(units) : new Map<string, number>();
    const others = (key: string, i: number): boolean => {
      const places = this.at.get(key);
      if (!places) return false;
      let n = Math.abs((own.get(key) ?? Infinity) - i) <= NEAR ? -1 : 0;
      for (let k = Math.max(0, i - NEAR); k <= i + NEAR; k++) n += places[k] ?? 0;
      return n > 0;
    };
    const first = (shared: (u: Unit, i: number) => boolean): { unit?: Unit; words: number } => {
      let title: Unit | undefined;
      let words = 0;
      for (const [i, u] of units.entries()) {
        if (shared(u, i)) words += u.words;
        else if (u.leads) title ??= u;
        else return { unit: u, words };
      }
      return { unit: title, words };
    };
    let found = first((u, i) => others(u.key, i));
    if (found.words < LITTLE) found = first(() => false);
    if (!found.unit) return text;
    const start = found.unit === units[0] ? from : found.unit.from;
    const rest = text.slice(start).replace(LABEL, '');
    return wordsIn(rest.slice(0, 1_000)).length < LITTLE ? text : rest.trimStart();
  }
}

const placesIn = (units: readonly Unit[]): Map<string, number> => {
  const out = new Map<string, number>();
  units.forEach((u, i) => out.has(u.key) || out.set(u.key, i));
  return out;
};
const splitOf = (text: string): { from: number; units: Unit[] } => {
  const from = SLASH.exec(text)?.[0].length ?? 0;
  return { from, units: unitsOf(text, from) };
};

const senderOf = (m: Message): string => (m.byApp ? 'app' : m.from);

// A list of messages is read once, when something of it is asked for the first time: a message that comes or changes makes
// another list. The sentences of a message are found once.
const splits = new WeakMap<Message, ReturnType<typeof splitOf>>();
const split = (m: Message) => {
  let its = splits.get(m);
  if (!its) splits.set(m, (its = splitOf(m.text)));
  return its;
};
const read = new WeakMap<readonly Message[], { by: Map<string, Beginnings>; own: Map<Message, string> }>();

// all: the messages that the window has. An answer stays as it is: what it begins with is the answer.
export function ownWordsOf(m: Message, all: readonly Message[]): string {
  if (m.kind === 'answer') return m.text;
  let list = read.get(all);
  if (!list) {
    read.set(all, (list = { by: new Map(), own: new Map() }));
    for (const x of all) {
      if (x.kind === 'answer') continue;
      const by = list.by.get(senderOf(x)) ?? new Beginnings();
      list.by.set(senderOf(x), by);
      by.add(x.text, split(x));
    }
  }
  let own = list.own.get(m);
  if (own === undefined) list.own.set(m, (own = (list.by.get(senderOf(m)) ?? new Beginnings()).ownWords(m.text, split(m))));
  return own;
}
