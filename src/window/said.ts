// Which words of the record he means, when he marks or points at words that the window draws. The window leaves the signs of Markdown
// out, shows a link by its name and of a folded line only the beginning. What is asked, and quoted in a correction, was said word for
// word: each letter that he sees is found at its own place in the record. Is one of them not there, there is no answer. Pure.
import { fileRef, inOneRow, parseMarkdown, plain, saysNoMore, type Block, type Inline } from './markdown';

export const withoutStop = (text: string): string => text.trim().replace(/(?<![.…])[.。]$/u, '');

// The sentence at a place of a text: from where to where, without the white space behind it.
export function sentenceAt(text: string, at: number): [from: number, to: number] {
  for (const { index, segment } of new Intl.Segmenter(undefined, { granularity: 'sentence' }).segment(text)) {
    if (at > index + segment.length || (at === index + segment.length && at < text.length)) continue;
    const from = index + segment.length - segment.trimStart().length;
    return [from, Math.max(from, index + segment.trimEnd().length)];
  }
  return [0, text.length];
}

// A mark that ends in the middle of a word goes on to the end of it, and one that begins there begins with the word: the search finds
// whole words only. Where a word ends the language knows: some write none between them.
export function wholeWord(text: string, at: number): [from: number, to: number] {
  for (const { index, segment, isWordLike } of new Intl.Segmenter(undefined, { granularity: 'word' }).segment(text)) if (isWordLike && index < at && at < index + segment.length) return [index, index + segment.length];
  return [at, at];
}

/* ---------- from what is drawn to the record ---------- */

const solid = (text: string): string => text.replace(/\s+/g, '');
const LETTER = /[\p{L}\p{N}]/u;

// All that is drawn of a record, without white space, and where each of it stands there.
interface Drawn {
  text: string;
  at: number[];
  links: { from: number; to: number; name: [from: number, to: number] }[]; // name: what shows of it
  begins: Set<number>; // where a line of the text begins
}
// What components/Markdown.tsx shows of a link to a file besides its name, or in place of it.
function fileOf(x: Extract<Inline, { t: 'link' }>): { alone: boolean; text: string } | null {
  const [file, label] = [fileRef(x.to), plain(x.c)];
  if (!file) return null;
  const alone = saysNoMore(label, file);
  return alone || !label.includes(file.name) ? { alone, text: file.name + file.at } : null;
}

const SIGN = /[\s*_~`\\]/; // what the parser takes out of a line, but for links
const LINK_ENDS = />?(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/y;

// null: they do not stand there as they are drawn, or this cannot be said for sure.
function drawnOf(record: string): Drawn | null {
  const out: Drawn = { text: '', at: [], links: [], begins: new Set() };
  let i = 0;
  let begins = true;
  let quoted = false;
  let silent = false; // it stands there, and is not drawn
  class Lost extends Error {}

  const put = (c: string, at: number) => {
    if (silent) return;
    if (begins) out.begins.add(out.at.length);
    begins = false;
    out.text += c;
    out.at.push(at);
  };
  const skip = (what: RegExp): boolean => {
    what.lastIndex = i;
    const m = what.exec(record);
    if (m) i += m[0].length;
    return !!m;
  };
  const space = () => void skip(quoted ? /\s*(?:(?<=(?:^|\n)[ \t>]*)>\s*)*/y : /\s*/y);
  // The next letter that is drawn, behind signs that are not.
  const letters = (text: string, signs: RegExp) => {
    for (let n = 0; n < text.length; n++) {
      const c = text[n]!;
      if (/\s/.test(c)) {
        if (c === '\n') begins = true;
        continue;
      }
      for (;;) {
        if (record[i] === c) break;
        const was = i;
        space();
        if (i === was && i < record.length && signs.test(record[i]!)) i++;
        if (i === was) throw new Lost();
      }
      put(c, i++);
    }
  };
  const link = (x: Extract<Inline, { t: 'link' }>, signs: RegExp) => {
    for (space(); i < record.length && signs.test(record[i]!); space()) i++;
    const from = i;
    const file = fileOf(x);
    const named = skip(/!?\[/y);
    const angle = !named && skip(/</y);
    const first = i;
    const was = silent;
    silent ||= !!file?.alone;
    if (named && record[i] === ']') for (const c of solid(x.to)) put(c, from);
    else if (named) inline(x.c, signs);
    else letters(x.to, /$^/);
    silent = was;
    const last = i;
    // Behind its name stands the address, which nobody sees.
    if (named) {
      if (!skip(/[\s*_~`]*\]\(\s*<?/y) || !record.startsWith(x.to, i)) throw new Lost();
      i += x.to.length;
      if (!skip(LINK_ENDS)) throw new Lost();
    } else if (angle) skip(/>/y);
    if (file) for (const c of solid(file.text)) put(c, file.alone ? from : i - 1);
    out.links.push({ from, to: i, name: file?.alone ? [from, from] : [first, last] });
  };
  const inline = (all: Inline[], signs = SIGN): void => {
    for (const x of all) {
      if (typeof x === 'string') letters(x, signs);
      else if (x.t === 'code') letters(x.s, signs);
      else if (x.t === 'link') link(x, signs);
      else inline(x.c, signs);
    }
  };
  // A line of its own: with the signs that close it.
  const line = (all: Inline[], signs?: RegExp) => {
    begins = true;
    inline(all, signs);
    skip(/[ \t*_~`\\|]*/y);
  };
  const block = (b: Block): void => {
    space();
    switch (b.t) {
      case 'p':
        return line(b.c);
      case 'h':
        skip(/#+/y);
        line(b.c);
        return void skip(/[#*_~`]*/y);
      case 'hr':
        return void skip(/[-*_ \t]+/y);
      case 'code': {
        const fence = /`{3,}|~{3,}/y;
        fence.lastIndex = i;
        const mark = fence.exec(record)?.[0];
        if (!mark) throw new Lost();
        i += mark.length;
        if (b.lang) i = record.indexOf(b.lang, i) + b.lang.length;
        begins = true;
        letters(b.s, /$^/);
        space();
        return void skip(new RegExp(`${mark[0]}{${mark.length},}`, 'y'));
      }
      case 'quote': {
        const was = quoted;
        quoted = true;
        space();
        b.c.forEach(block);
        quoted = was;
        return;
      }
      case 'list':
        for (const item of b.items) {
          space();
          if (!skip(/[-*+]|\d{1,9}[.)]/y)) throw new Lost();
          if (item.task !== null) skip(/[ \t]*\[[ xX]\]/y);
          item.c.forEach(block);
        }
        return;
      case 'table': {
        const cell = /[\s*_~`\\|]/;
        b.head.forEach((c) => line(c, cell));
        skip(/[^\n]*\n[^\n]*/y); // and the line of signs below it
        b.rows.forEach((row) => row.forEach((c) => line(c, cell)));
      }
    }
  };
  try {
    parseMarkdown(record).forEach(block);
    return out;
  } catch (e) {
    if (e instanceof Lost) return null;
    throw e;
  }
}

// Where the window has this text from: a place in the record for each letter of it, without white space.
function placesOf(record: string, shown: string): Pick<Drawn, 'at' | 'links'> | null {
  const text = solid(shown);
  if (!text) return null;
  // All of it, or all behind its first lines: there stands who wrote it, or what he wrote for the user.
  for (let from = 0, n = 0; n < 6 && from <= record.length; n++) {
    const part = record.slice(from);
    if (solid(part) === text) return { at: [...part.matchAll(/\S/g)].map((m) => from + m.index), links: [] };
    const all = drawnOf(part);
    if (all?.text === text) return { at: all.at.map((i) => from + i), links: all.links.map((l) => ({ from: from + l.from, to: from + l.to, name: [from + l.name[0], from + l.name[1]] })) };
    const next = record.indexOf('\n', from);
    if (next < 0) break;
    from = next + 1;
  }
  // Only the beginning of one of its lines, and in a list with a number that number too.
  const all = drawnOf(record);
  const number = /^\d{1,9}[.)]/.exec(text)?.[0] ?? '';
  for (const n of all?.begins ?? []) {
    const { text: drawn, at, links } = all!;
    const its = drawn.startsWith(text, n) ? '' : number;
    const [rest, before] = [text.slice(its.length), record.slice(0, at[n]).replace(/[\s*_~`[]+$/, '')];
    if (!rest || !drawn.startsWith(rest, n) || !before.endsWith(its) || (its && /\d$/.test(before.slice(0, -its.length)))) continue;
    const last = at[n + rest.length - 1]!;
    if (LETTER.test(record[last]!) && LETTER.test(record[last + 1] ?? '')) continue;
    return { at: [...[...its].map((_, i) => before.length - its.length + i), ...at.slice(n, n + rest.length)], links };
  }
  return null;
}

// What stands in the record from here to there in what is shown of it, with its signs. null: this cannot be found for sure, so
// nothing is asked with it.
export function askedIn(record: string, shown: string, from: number, to: number): string | null {
  const [before, n] = [solid(shown.slice(0, from)).length, solid(shown.slice(from, to)).length];
  const places = n ? placesOf(record, shown) : null;
  if (!places) return null;
  let [a, b] = [places.at[before]!, places.at[before + n - 1]! + 1];
  // A part of its name is words like any other; a link that is marked beyond that is taken as it was written.
  for (const l of places.links) if (a < l.to && b > l.from && !(a >= l.name[0] && b <= l.name[1])) [a, b] = [Math.min(a, l.from), Math.max(b, l.to)];
  return withoutStop(record.slice(a, b));
}

/* ---------- from the record to what is drawn ---------- */

// Without regard to case, white space and the signs of Markdown, as they are searched; at: where each letter stood.
function flat(text: string): { text: string; at: number[] } {
  const at: number[] = [];
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const c = /\s/.test(text[i]!) ? ' ' : text[i]!;
    if (c === '*' || c === '`' || (c === ' ' && (!out || out.endsWith(' ')))) continue;
    const low = c.toLowerCase();
    out += low.length === 1 ? low : c;
    at.push(i);
  }
  return { text: out, at };
}
// Where words stand in what is shown; not inside of another word or number. null: they do not show.
export function shownAt(shown: string, words: string): [from: number, to: number] | null {
  const [all, some] = [flat(shown), flat(inOneRow(words)).text.trim()];
  if (!some) return null;
  for (let i = all.text.indexOf(some); i >= 0; i = all.text.indexOf(some, i + 1)) {
    const [before, after] = [all.text.slice(0, i), all.text.slice(i + some.length)];
    if (LETTER.test(some[0]!) && LETTER.test(before.at(-1) ?? '')) continue;
    if (LETTER.test(some.at(-1)!) && LETTER.test(after[0] ?? '')) continue;
    if (/^\d/.test(some) && /\d[.,]$/.test(before)) continue;
    if (/\d$/.test(some) && /^[.,]\d/.test(after)) continue;
    return [all.at[i]!, all.at[i + some.length - 1]! + 1];
  }
  return null;
}
