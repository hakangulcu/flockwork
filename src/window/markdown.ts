// Markdown as Claude and Gemini write it, parsed into plain data that components/Markdown.tsx turns into React nodes.
// The text comes from a model, so it is never HTML: a tag in it is text like any other. Anything broken or unfinished
// stays the text it was: an ugly line is fine, a lost or changed word, number or code character is not.
// Pure, and linear in the length of the input.

export type Inline =
  | string // line breaks are in the text
  | { t: 'b' | 'i' | 's'; c: Inline[] }
  | { t: 'code'; s: string }
  | { t: 'link'; c: Inline[]; to: string; title?: string };

export interface Item {
  n: number | null; // its number in a numbered list, as written
  task: boolean | null; // a task list's box: ticked or not
  c: Block[];
}

export type Align = 'left' | 'center' | 'right' | null;

export type Block =
  | { t: 'p'; c: Inline[] }
  | { t: 'h'; level: number; c: Inline[] }
  | { t: 'code'; lang: string; s: string } // lang: what the fence says after its signs, e.g. 'ts title="a.ts"'
  | { t: 'list'; ordered: boolean; loose: boolean; items: Item[] }
  | { t: 'table'; align: Align[]; head: Inline[][]; rows: Inline[][][] } // a row can be shorter than the head
  | { t: 'quote'; c: Block[] }
  | { t: 'hr' };

const MAX_DEPTH = 10; // lists and quotes inside each other; anything deeper shows as text
const MAX_MARKS = 20; // emphasis open at once
const MAX_TARGET = 1000; // of a link

/* ---------- inside a line ---------- */

const isSpace = (c: string | undefined) => c === undefined || c === ' ' || c === '\n' || c === '\t' || c === '\u00a0';
const isWord = (c: string | undefined) => c !== undefined && /[\p{L}\p{N}_]/u.test(c);
const isDigit = (c: string | undefined) => c !== undefined && /\p{N}/u.test(c);
const PUNCT = /[!-/:-@[-`{-~]/;
const ESCAPED = /[*_~`#|<>]/; // "\*" is a star; before anything else the "\" stays: "\d+\.\d+", "\\server"
const DUNDER = /__[A-Za-z0-9]+(?:_[A-Za-z0-9]+)*__/y; // __init__ is a name, not bold
const ADDRESS = /(?:https?:\/\/|file:\/\/\/)[^\s<>"`|]+/y;

// Where code spans start and end, and which "]" closes which "[": one pass up front, so nothing is searched twice.
function scan(s: string): { code: Map<number, { from: number; to: number; end: number }>; bracket: Map<number, number> } {
  const runs = new Map<number, number[]>(); // run length -> where runs of that many backticks start
  for (const m of s.matchAll(/`+/g)) {
    const at = runs.get(m[0].length) ?? [];
    at.push(m.index);
    runs.set(m[0].length, at);
  }
  const next = new Map<number, number>(); // run length -> how many of its runs are behind us
  const code = new Map<number, { from: number; to: number; end: number }>();
  const bracket = new Map<number, number>();
  const open: number[] = [];
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\') i++;
    else if (c === '[') open.push(i);
    else if (c === ']') {
      const from = open.pop();
      if (from !== undefined) bracket.set(from, i);
    } else if (c === '`') {
      let n = 1;
      while (s[i + n] === '`') n++;
      const at = runs.get(n) ?? [];
      let k = next.get(n) ?? 0;
      while (k < at.length && at[k]! <= i) k++;
      next.set(n, k);
      const close = at[k];
      if (close !== undefined) {
        code.set(i, { from: i + n, to: close, end: close + n });
        i = close + n - 1;
      } else i += n - 1;
    }
  }
  return { code, bracket };
}

// The target after "](", and where it ends; null when this is no link.
function target(s: string, from: number): { to: string; title?: string; end: number } | null {
  let depth = 0;
  for (let i = from; i < s.length && i - from < MAX_TARGET; i++) {
    const c = s[i];
    if (c === '\n') return null;
    if (c === '(') depth++;
    else if (c === ')' && depth-- === 0) {
      let to = s.slice(from, i).trim();
      const titled = /^(\S+)\s+(?:"([^"]*)"|'([^']*)')$/.exec(to);
      const title = titled?.[2] ?? titled?.[3];
      if (titled) to = titled[1]!;
      if (to.startsWith('<') && to.endsWith('>')) to = to.slice(1, -1);
      // Only a path may hold spaces: "[x](see below)" is text.
      if (!to || (/\s/.test(to) && !/^(file:\/\/|\/|~\/)/.test(to))) return null;
      return { to, ...(title ? { title } : {}), end: i + 1 };
    }
  }
  return null;
}

// A bare address ends before the punctuation of the sentence around it.
function trimUrl(url: string): string {
  let end = url.length;
  let open = 0;
  for (const c of url) open += c === '(' ? 1 : c === ')' ? -1 : 0;
  while (end > 0 && /[.,;:!?)\]*_~']/.test(url[end - 1]!)) {
    if (url[end - 1] === ')') {
      if (open >= 0) break; // "…/page_(one)" keeps its bracket
      open++;
    }
    end--;
  }
  return url.slice(0, end);
}

interface Frame {
  mark: string; // '' for the text itself
  c: Inline[];
}

const put = (c: Inline[], x: Inline) => {
  if (x === '') return;
  const last = c.length - 1;
  if (typeof x === 'string' && typeof c[last] === 'string') c[last] += x;
  else c.push(x);
};
// A mark that was never closed is text.
const flatten = (into: Frame, f: Frame) => {
  put(into.c, f.mark);
  for (const x of f.c) put(into.c, x);
};

export function parseInline(s: string, links = true): Inline[] {
  const { code, bracket } = scan(s);
  const lastClose = s.lastIndexOf(')');
  const stack: Frame[] = [{ mark: '', c: [] }];
  let from = 0; // start of the text not put anywhere yet
  let i = 0;
  let pair = -1; // where the next "**" after `i` is, once looked for
  // Is the next "**" one that can only close? Then one between two words before it is no sign: "**x is 2**n here**".
  const closedLater = (after: number): boolean => {
    if (pair < after) pair = s.indexOf('**', after);
    if (pair < 0) pair = s.length;
    return pair < s.length && !isSpace(s[pair - 1]) && s[pair + 2] !== '*' && !isWord(s[pair + 2]);
  };
  const add = (x: Inline, end: number) => {
    const top = stack[stack.length - 1]!;
    put(top.c, s.slice(from, i));
    put(top.c, x);
    i = from = end;
  };
  while (i < s.length) {
    const c = s[i]!;
    if (c === '\\' && i + 1 < s.length && PUNCT.test(s[i + 1]!)) {
      if (ESCAPED.test(s[i + 1]!)) add(s[i + 1]!, i + 2);
      else i += 2;
    } else if (c === '`') {
      const span = code.get(i);
      if (span) {
        // A space that only keeps a "`" of the code away from the sign is no part of the code.
        const tick = s[span.from] === ' ' && s[span.to - 1] === ' ' && (s[span.from + 1] === '`' || s[span.to - 2] === '`');
        add({ t: 'code', s: tick ? s.slice(span.from + 1, span.to - 1) : s.slice(span.from, span.to) }, span.end);
      } else while (s[i] === '`') i++;
    } else if (c === '[' || (c === '!' && s[i + 1] === '[')) {
      const at = c === '!' ? i + 1 : i; // an image shows as a link: nothing is loaded
      const close = bracket.get(at);
      const t = links && close !== undefined && s[close + 1] === '(' && close < lastClose ? target(s, close + 2) : null;
      if (t) {
        const label = parseInline(s.slice(at + 1, close), false);
        add({ t: 'link', c: label.length ? label : [t.to], to: t.to, ...(t.title ? { title: t.title } : {}) }, t.end);
      } else i = at + 1;
    } else if (links && (c === 'h' || c === 'f' || c === '<') && !isWord(s[i - 1])) {
      const angle = c === '<';
      ADDRESS.lastIndex = angle ? i + 1 : i;
      const found = ADDRESS.exec(s)?.[0];
      const end = found === undefined ? 0 : ADDRESS.lastIndex;
      if (found === undefined || (angle && s[end] !== '>')) i++;
      else if (angle) add({ t: 'link', c: [found], to: found }, end + 1);
      else {
        const url = trimUrl(found);
        add({ t: 'link', c: [url], to: url }, i + url.length);
      }
    } else if (c === '*' || c === '_' || c === '~') {
      let n = 1;
      while (s[i + n] === c) n++;
      const before = s[i - 1];
      const after = s[i + n];
      DUNDER.lastIndex = i;
      if (c === '_' && n === 2 && !isWord(before) && DUNDER.test(s)) {
        i = DUNDER.lastIndex;
        continue;
      }
      if (n > 3 || (c === '~' && n !== 2)) {
        i += n;
        continue;
      }
      // Stricter than CommonMark where agents write code without backticks: "2*3*4", "2**10", "src/*.ts", "some_name".
      // A "**" right before a word closes all the same: Turkish suffixes are written so.
      const single = n === 1 && c === '*';
      const inWord = isWord(before) && isWord(after);
      const opens = !isSpace(after) && !/[,;)\]}/]/.test(after!) && !isWord(before) && !(single && /[.:!?]/.test(after!));
      const closes =
        !isSpace(before) &&
        (c === '_' ? !isWord(after) : single ? !inWord && !/[/(]/.test(before!) : !inWord || !((isDigit(before) && isDigit(after)) || (c === '*' && closedLater(i + n))));
      let left = n;
      while (closes && left > 0) {
        let k = stack.length - 1;
        while (k > 0 && !(stack[k]!.mark[0] === c && stack[k]!.mark.length <= left)) k--;
        if (k === 0) break;
        put(stack[stack.length - 1]!.c, s.slice(from, i));
        from = i;
        const f = stack[k]!;
        for (let j = k + 1; j < stack.length; j++) flatten(f, stack[j]!);
        stack.length = k;
        stack[k - 1]!.c.push({ t: c === '~' ? 's' : f.mark.length === 2 ? 'b' : 'i', c: f.c });
        left -= f.mark.length;
        i = from = i + f.mark.length;
      }
      if (opens && left > 0) {
        put(stack[stack.length - 1]!.c, s.slice(from, i));
        for (const size of left === 3 ? [2, 1] : [left]) {
          if (stack.length > MAX_MARKS) flatten(stack[0]!, stack.splice(1, 1)[0]!); // the oldest one is text by now
          stack.push({ mark: c.repeat(size), c: [] });
        }
        from = i + left;
      }
      i += left;
    } else i++;
  }
  put(stack[stack.length - 1]!.c, s.slice(from));
  for (let j = 1; j < stack.length; j++) flatten(stack[0]!, stack[j]!);
  return stack[0]!.c;
}

// The text without its Markdown signs: a link is its label.
export const plain = (c: Inline[]): string => c.map((x) => (typeof x === 'string' ? x : x.t === 'code' ? x.s : plain(x.c))).join('');

/* ---------- lines ---------- */

const TAB = 4;
const width = (c: string | undefined) => (c === ' ' ? 1 : c === '\t' ? TAB : 0);
const indentEnd = (line: string) => {
  let i = 0;
  while (width(line[i])) i++;
  return i;
};
const columns = (space: string) => {
  let n = 0;
  for (const c of space) n += width(c);
  return n;
};
// Takes up to `cols` columns of indentation away. A tab wider than what is left to take stays whole in code, which
// keeps its characters; elsewhere its rest becomes spaces.
function dedent(line: string, cols: number, code: boolean): string {
  let i = 0;
  let at = 0;
  for (; at < cols && width(line[i]); i++) {
    const w = width(line[i]);
    if (at + w > cols) return code ? line.slice(i) : ' '.repeat(at + w - cols) + line.slice(i + 1);
    at += w;
  }
  return line.slice(i);
}

// What a fence says after its signs when that is a language: one word, with attributes like title="a.ts" or {1,3}.
const LANGUAGE = /^\S+(?:\s+(?:\{[^{}]*\}|[\w:-]+=(?:"[^"]*"|'[^']*'|[^\s"']\S*)|showLineNumbers|linenos))*$/;

interface Fence {
  mark: string;
  space: string; // before it
  lang: string;
  text: string | null; // the rest of its line when that is no language: the first line of what it holds
}
function fenceAt(line: string): Fence | null {
  const at = indentEnd(line);
  const c = line[at];
  if (c !== '`' && c !== '~') return null;
  let end = at;
  while (line[end] === c) end++;
  const info = line.slice(end);
  if (end - at < 3 || info.includes(c)) return null;
  const lang = info.trim();
  const isLanguage = lang.length <= 200 && LANGUAGE.test(lang);
  return { mark: line.slice(at, end), space: line.slice(0, at), lang: isLanguage ? lang : '', text: lang && !isLanguage ? info : null };
}

interface Marker {
  pad: number; // columns before it
  content: number; // the column its text starts at
  n: number | null; // in a numbered list
  text: string;
}
function markerAt(line: string): Marker | null {
  const at = indentEnd(line);
  let end = at;
  let n: number | null = null;
  if (line[at] === '-' || line[at] === '*' || line[at] === '+') end++;
  else {
    while (end - at < 9 && line[end]! >= '0' && line[end]! <= '9') end++;
    const digits = line.slice(at, end);
    if (!digits || (digits[0] === '0' && digits.length > 1) || (line[end] !== '.' && line[end] !== ')')) return null; // "007." is text
    n = Number(digits);
    end++;
  }
  let from = end;
  while (width(line[from])) from++;
  if (from === end && end < line.length) return null;
  const pad = columns(line.slice(0, at));
  return { pad, content: pad + end - at + Math.min(columns(line.slice(end, from)) || 1, 4), n, text: line.slice(from) };
}
const isRule = (line: string) => {
  const s = line.replace(/[ \t]/g, '');
  return s.length >= 3 && (s[0] === '-' || s[0] === '*' || s[0] === '_') && s === s[0].repeat(s.length);
};
const closesFence = (line: string, mark: string) => {
  const s = line.trim();
  return s.length >= mark.length && s === mark[0]!.repeat(s.length);
};
const heading = (line: string): { level: number; text: string } | null => {
  const m = /^ {0,3}(#{1,6}) +/.exec(line);
  if (!m) return null;
  let text = line.slice(m[0].length).trim();
  let end = text.length;
  while (text[end - 1] === '#') end--;
  if (end === 0 || text[end - 1] === ' ') text = text.slice(0, end).trim(); // "## Title ##"
  return { level: m[1]!.length, text };
};

// A table row's cells. A "|" in a code span or after "\" belongs to its cell.
function cells(line: string): string[] {
  const s = line.trim();
  const out: string[] = [];
  const lastTick = s.lastIndexOf('`');
  let cell = '';
  let code = false;
  for (let i = s[0] === '|' ? 1 : 0; i < s.length; i++) {
    const c = s[i]!;
    if (c === '\\' && s[i + 1] === '|') {
      cell += '|';
      i++;
    } else if (c === '|' && !code) {
      out.push(cell.trim());
      cell = '';
    } else {
      if (c === '`') code = !code && i < lastTick;
      cell += c;
    }
  }
  if (cell.trim()) out.push(cell.trim());
  return out;
}

function tableAt(lines: string[], i: number): { head: string[]; align: Align[] } | null {
  const under = lines[i + 1];
  if (!under || !/^[\s|:-]*$/.test(under) || !under.includes('-') || !under.includes('|') || !lines[i]!.includes('|')) return null;
  const marks = cells(under);
  if (!marks.every((c) => /^:?-+:?$/.test(c))) return null;
  const head = cells(lines[i]!);
  if (head.length !== marks.length) return null;
  return { head, align: marks.map((c) => (c.endsWith(':') ? (c.startsWith(':') ? 'center' : 'right') : c.startsWith(':') ? 'left' : null)) };
}

// A line that ends the paragraph before it. Only a "1." starts a numbered list there: "in\n2026. Then" is prose.
const startsBlock = (lines: string[], i: number): boolean => {
  const line = lines[i]!;
  if (fenceAt(line) || isRule(line) || /^ {0,3}>/.test(line) || heading(line)) return true;
  const m = markerAt(line);
  return (!!m && !!m.text && (m.n === null || m.n === 1)) || !!tableAt(lines, i);
};

function parseLines(lines: string[], depth: number): Block[] {
  const out: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i++;
      continue;
    }
    const fence = fenceAt(line);
    if (fence) {
      // A fence nobody closed runs to the end: what it holds shows as it was written.
      const body: string[] = fence.text === null ? [] : [fence.text];
      const pad = columns(fence.space);
      for (i++; i < lines.length && !closesFence(lines[i]!, fence.mark); i++) {
        const l = lines[i]!;
        body.push(l.startsWith(fence.space) ? l.slice(fence.space.length) : dedent(l, pad, true));
      }
      i++;
      out.push({ t: 'code', lang: fence.lang, s: body.join('\n') });
      continue;
    }
    const h = heading(line);
    if (h) {
      out.push({ t: 'h', level: h.level, c: parseInline(h.text) });
      i++;
      continue;
    }
    if (isRule(line)) {
      out.push({ t: 'hr' });
      i++;
      continue;
    }
    if (depth < MAX_DEPTH && /^ {0,3}>/.test(line)) {
      const body: string[] = [];
      for (; i < lines.length; i++) {
        const l = lines[i]!;
        if (/^ {0,3}>/.test(l)) body.push(l.replace(/^ {0,3}> ?/, ''));
        else if (l.trim() && body.at(-1)?.trim() && !startsBlock(lines, i)) body.push(l); // a quote's text goes on without ">"
        else break;
      }
      out.push({ t: 'quote', c: parseLines(body, depth + 1) });
      continue;
    }
    if (depth < MAX_DEPTH && markerAt(line)) {
      const list = listAt(lines, i, depth);
      out.push(list.block);
      i = list.end;
      continue;
    }
    const table = tableAt(lines, i);
    if (table) {
      const rows: Inline[][][] = [];
      for (i += 2; i < lines.length && lines[i]!.includes('|'); i++) {
        const row = cells(lines[i]!);
        if (row.length > table.head.length) row.push(row.splice(table.head.length - 1).join(' | ')); // no text is dropped
        rows.push(row.map((c) => parseInline(c)));
      }
      out.push({ t: 'table', align: table.align, head: table.head.map((c) => parseInline(c)), rows });
      continue;
    }
    const start = i++;
    while (i < lines.length && lines[i]!.trim() && !startsBlock(lines, i)) i++;
    out.push({ t: 'p', c: parseInline(lines.slice(start, i).join('\n').trim()) });
  }
  return out;
}

function listAt(lines: string[], start: number, depth: number): { block: Block; end: number } {
  const first = markerAt(lines[start]!)!;
  const base = first.pad;
  const ordered = first.n !== null;
  const sameList = (m: Marker | null): m is Marker => !!m && m.pad <= base + 1 && (m.n !== null) === ordered;
  const items: Item[] = [];
  let loose = false;
  let written = -1; // the number of the item before, as written and as shown
  let shown = -1;
  let i = start;
  while (i < lines.length) {
    const m = markerAt(lines[i]!);
    if (!sameList(m) || isRule(lines[i]!)) break;
    // The item's own lines: everything indented further than its marker, however far models indent (2, 3 or 4).
    const box = /^\[([ xX])\](?: |$)/.exec(m.text);
    const text = box ? m.text.slice(4) : m.text;
    const body = [text];
    let fence = fenceAt(text);
    let blank = 0;
    for (i++; i < lines.length; i++) {
      const l = lines[i]!;
      if (fence) {
        const own = dedent(l, m.content, true);
        body.push(own);
        if (closesFence(own, fence.mark)) fence = null;
        continue;
      }
      if (!l.trim()) {
        blank++;
        continue;
      }
      const inside = columns(l.slice(0, indentEnd(l))) > m.pad + 1 || (!blank && !startsBlock(lines, i) && !markerAt(l));
      if (!inside) break;
      for (; blank > 0; blank--) body.push('');
      fence = fenceAt(l);
      body.push(dedent(l, m.content, !!fence)); // a fence keeps the same tabs as the code in it
    }
    if (m.n !== null) {
      shown = m.n === written ? shown + 1 : m.n; // "1. 1. 1." counts up
      written = m.n;
    }
    items.push({ n: m.n === null ? null : shown, task: box ? box[1] !== ' ' : null, c: parseLines(body, depth + 1) });
    if (blank && i < lines.length && sameList(markerAt(lines[i]!))) loose = true;
  }
  return { block: { t: 'list', ordered, loose, items }, end: i };
}

export const parseMarkdown = (text: string): Block[] => parseLines(text.replace(/\r\n/g, '\n').split('\n'), 0);

// All of it as words in one row, for a place that shows a few lines of a longer text.
const wordsOf = (b: Block): string => {
  switch (b.t) {
    case 'p':
    case 'h':
      return plain(b.c);
    case 'code':
      return b.s;
    case 'list':
      return b.items.map((x) => `${x.n === null ? '' : `${x.n}. `}${x.c.map(wordsOf).join(' ')}`).join(' ');
    case 'table':
      return [b.head, ...b.rows].map((row) => row.map(plain).join(' · ')).join(' ');
    case 'quote':
      return b.c.map(wordsOf).join(' ');
    case 'hr':
      return '';
  }
};
export const inOneRow = (text: string): string => parseMarkdown(text).map(wordsOf).join(' ').replace(/\s+/g, ' ').trim();

/* ---------- one line of it ---------- */

// Markdown that says nothing on its own line: rules, table borders, lone bullets.
const BARE = /^[\s\-*_=|:#>`~]*$/;

function oneLine(raw: string): string {
  let line = raw.trim();
  if (line.startsWith('|')) line = cells(line.slice(0, 2000)).filter(Boolean).join(' · ');
  line = line
    .replace(/^(?:> ?)+/, '')
    .replace(/^(?:#{1,6}|[-*+]) +/, '')
    .replace(/^\[[ xX]\] +/, '')
    .slice(0, 2000)
    .replace(/\[([^[\]]*)\]\([^()]*$/, '$1'); // a link cut off at the end is its label
  return plain(parseInline(line)).trim();
}

// The first line that says something: not blank, not bare Markdown, not inside a code block unless the text has
// nothing else. skipHeadings: a heading counts only when nothing follows it.
function firstLine(text: string, skipHeadings: boolean): string {
  let code: Fence | null = null;
  let firstCode = '';
  let firstHeading = '';
  for (const raw of text.slice(0, 20_000).split('\n')) {
    const fence: Fence | null = code ? null : fenceAt(raw);
    if (code) {
      if (closesFence(raw, code.mark)) code = null;
      else firstCode ||= raw.trim();
    } else if (fence) {
      code = fence;
      firstCode ||= fence.text?.trim() ?? '';
    } else if (!BARE.test(raw)) {
      const line = oneLine(raw);
      if (!line) continue;
      if (!skipHeadings || !heading(raw)) return line;
      firstHeading ||= line;
    }
  }
  return firstHeading || firstCode;
}

// A one-line preview of a reply or message, without its Markdown signs ("1. Add a test", not "1").
export const preview = (text: string): string => firstLine(text, false);

// What an answer says first: its first sentence, with the next one when it is as short as "Yes."
export function firstSentence(text: string): string {
  const parts = firstLine(text, true).split(/(?<=[.!?…])\s+(?=["'(“]?[\p{Lu}\p{N}])/u);
  let out = parts[0] ?? '';
  for (let i = 1; i < parts.length && out.length < 25; i++) out += ' ' + parts[i];
  return out;
}

/* ---------- link targets ---------- */

export interface FileRef {
  path: string; // the whole path, for the tooltip and to copy
  name: string; // its last part
  at: string; // the place in it, as it is written after a name: ":41-58", ":12:40" (line and column), or ''
}

const PLACE = /(?:#L(\d+)(?:-L?(\d+))?|#L\d+C\d+(?:-L?\d+(?:C\d+)?)?|:\d+-\d+|(?::\d+){1,2})$/;

// The file a link points to, or null for an address on the web.
export function fileRef(to: string): FileRef | null {
  if (/^(?!file:)[a-z][a-z0-9+.-]+:/i.test(to) && !/^[\w-]+\.\w+:\d/.test(to)) return null; // "App.tsx:12" is a file
  if (to.startsWith('#')) return null;
  let path = to.replace(/^file:\/\/(?:localhost)?/i, '');
  const place = PLACE.exec(path);
  let at = '';
  if (place) {
    path = path.slice(0, place.index);
    at = place[1] ? `:${place[1]}${place[2] ? `-${place[2]}` : ''}` : place[0];
  }
  try {
    path = decodeURIComponent(path);
  } catch {
    // a lone "%": the path as it is
  }
  return { path, name: path.replace(/\/+$/, '').split('/').pop() || path, at };
}

// Does a link's label say nothing more than its file's name and place? Then the short name can stand for it.
export function saysNoMore(label: string, file: FileRef): boolean {
  const l = fileRef(label);
  return !!l && (l.at === '' || l.at === file.at) && (file.path === l.path || file.path.endsWith('/' + l.path.replace(/^\.\//, '')));
}
