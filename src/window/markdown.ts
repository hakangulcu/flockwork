// Markdown as Claude and Gemini write it, parsed into plain data that components/Markdown.tsx turns into React nodes.
// The text comes from a model, so it is never HTML: a tag in it is text like any other. Anything broken or unfinished
// stays the text it was. Pure, and linear in the length of the input.

export type Inline =
  | string // line breaks are in the text
  | { t: 'b' | 'i' | 's'; c: Inline[] }
  | { t: 'code'; s: string }
  | { t: 'link'; c: Inline[]; to: string };

export interface Item {
  n: number | null; // its number in a numbered list
  task: boolean | null; // a task list's box: ticked or not
  c: Block[];
}

export type Align = 'left' | 'center' | 'right' | null;

export type Block =
  | { t: 'p'; c: Inline[] }
  | { t: 'h'; level: number; c: Inline[] }
  | { t: 'code'; lang: string; s: string }
  | { t: 'list'; ordered: boolean; loose: boolean; items: Item[] }
  | { t: 'table'; align: Align[]; head: Inline[][]; rows: Inline[][][] }
  | { t: 'quote'; c: Block[] }
  | { t: 'hr' };

const MAX_DEPTH = 10; // lists and quotes inside each other; anything deeper shows as text
const MAX_MARKS = 20; // emphasis open at once
const MAX_TARGET = 1000; // of a link

/* ---------- inside a line ---------- */

const isSpace = (c: string | undefined) => c === undefined || c === ' ' || c === '\n' || c === '\t' || c === '\u00a0';
const isWord = (c: string | undefined) => c !== undefined && /[\p{L}\p{N}_]/u.test(c);
const PUNCT = /[!-/:-@[-`{-~]/;
const DUNDER = /__[A-Za-z0-9]+(?:_[A-Za-z0-9]+)*__/y; // __init__ is a name, not bold
const URL = /(?:https?:\/\/|file:\/\/\/)[^\s<>"`|]+/y;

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
function target(s: string, from: number): { to: string; end: number } | null {
  let depth = 0;
  for (let i = from; i < s.length && i - from < MAX_TARGET; i++) {
    const c = s[i];
    if (c === '\n') return null;
    if (c === '(') depth++;
    else if (c === ')' && depth-- === 0) {
      let to = s.slice(from, i).trim();
      to = /^(\S+)\s+(?:"[^"]*"|'[^']*')$/.exec(to)?.[1] ?? to; // a title after the address
      if (to.startsWith('<') && to.endsWith('>')) to = to.slice(1, -1);
      // Only a path may hold spaces: "[x](see below)" is text.
      if (!to || (/\s/.test(to) && !/^(file:\/\/|\/|~\/)/.test(to))) return null;
      return { to, end: i + 1 };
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
  const add = (x: Inline, end: number) => {
    const top = stack[stack.length - 1]!;
    put(top.c, s.slice(from, i));
    put(top.c, x);
    i = from = end;
  };
  while (i < s.length) {
    const c = s[i]!;
    if (c === '\\' && i + 1 < s.length && PUNCT.test(s[i + 1]!)) {
      add(s[i + 1]!, i + 2);
    } else if (c === '`') {
      const span = code.get(i);
      if (span) {
        const text = s.slice(span.from, span.to).replaceAll('\n', ' ');
        add({ t: 'code', s: /^ .*[^ ].* $/.test(text) ? text.slice(1, -1) : text }, span.end);
      } else while (s[i] === '`') i++;
    } else if (c === '[' || (c === '!' && s[i + 1] === '[')) {
      const at = c === '!' ? i + 1 : i; // an image shows as a link: nothing is loaded
      const close = bracket.get(at);
      const t = links && close !== undefined && s[close + 1] === '(' && close < lastClose ? target(s, close + 2) : null;
      if (t) {
        const label = parseInline(s.slice(at + 1, close), false);
        add({ t: 'link', c: label.length ? label : [t.to], to: t.to }, t.end);
      } else i = at + 1;
    } else if (links && (c === 'h' || c === 'f' || c === '<') && !isWord(s[i - 1])) {
      const angle = c === '<';
      URL.lastIndex = angle ? i + 1 : i;
      const found = URL.exec(s)?.[0];
      const end = found === undefined ? 0 : URL.lastIndex;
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
      // Stricter than CommonMark where agents write code without backticks: "2*3*4", "src/*.ts", "some_name".
      const single = n === 1 && c === '*';
      const opens =
        !isSpace(after) &&
        !/[,;)\]}/]/.test(after!) &&
        (c === '_' ? !isWord(before) : !single || (!isWord(before) && !/[.:!?]/.test(after!)));
      const closes = !isSpace(before) && (c === '_' ? !isWord(after) : !single || !/[/(]/.test(before!));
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

const FENCE = /^ *(`{3,}|~{3,})([^`]*)$/;
const MARKER = /^( *)([-*+]|\d{1,9}[.)])(?:( +)(.*))?$/;
const indentOf = (line: string) => {
  let n = 0;
  while (line[n] === ' ') n++;
  return n;
};
const isRule = (line: string) => {
  const s = line.replaceAll(' ', '');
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
  if (FENCE.test(line) || isRule(line) || /^ {0,3}>/.test(line) || heading(line)) return true;
  const m = MARKER.exec(line);
  return (!!m && !!m[4] && (!/\d/.test(m[2]!) || parseInt(m[2]!, 10) === 1)) || !!tableAt(lines, i);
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
    const fence = FENCE.exec(line);
    if (fence) {
      // A fence nobody closed runs to the end: what it holds shows as it was written.
      const pad = indentOf(line);
      const body: string[] = [];
      for (i++; i < lines.length && !closesFence(lines[i]!, fence[1]!); i++) body.push(lines[i]!.slice(Math.min(pad, indentOf(lines[i]!))));
      i++;
      out.push({ t: 'code', lang: fence[2]!.trim().split(/\s/)[0]!, s: body.join('\n') });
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
    if (depth < MAX_DEPTH && MARKER.test(line)) {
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
        while (row.length < table.head.length) row.push('');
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
  const first = MARKER.exec(lines[start]!)!;
  const base = first[1]!.length;
  const ordered = /\d/.test(first[2]!);
  const items: Item[] = [];
  let loose = false;
  let last = 0;
  let i = start;
  while (i < lines.length) {
    const m = MARKER.exec(lines[i]!);
    if (!m || m[1]!.length > base + 1 || /\d/.test(m[2]!) !== ordered || isRule(lines[i]!)) break;
    // The item's own lines: everything indented further than its marker, however far models indent (2, 3 or 4).
    const content = m[1]!.length + m[2]!.length + Math.min(m[3]?.length ?? 1, 4);
    let text = m[4] ?? '';
    const box = /^\[([ xX])\](?: |$)/.exec(text);
    if (box) text = text.slice(4);
    const body = [text];
    let fence = FENCE.exec(text)?.[1] ?? null;
    let blank = 0;
    for (i++; i < lines.length; i++) {
      const l = lines[i]!;
      if (!l.trim()) {
        blank++;
        continue;
      }
      const pad = indentOf(l);
      const inside = fence !== null || pad > m[1]!.length + 1 || (!blank && !startsBlock(lines, i) && !MARKER.test(l));
      if (!inside) break;
      for (; blank > 0; blank--) body.push('');
      const own = l.slice(Math.min(pad, content));
      body.push(own);
      if (fence !== null) {
        if (closesFence(own, fence)) fence = null;
      } else fence = FENCE.exec(own)?.[1] ?? null;
    }
    const n = ordered ? Math.max(parseInt(m[2]!, 10), items.length ? last + 1 : 0) : null; // "1. 1. 1." counts up
    last = n ?? 0;
    items.push({ n, task: box ? box[1] !== ' ' : null, c: parseLines(body, depth + 1) });
    if (blank && i < lines.length) {
      const next = MARKER.exec(lines[i]!);
      if (next && next[1]!.length <= base + 1 && /\d/.test(next[2]!) === ordered) loose = true;
    }
  }
  return { block: { t: 'list', ordered, loose, items }, end: i };
}

export function parseMarkdown(text: string): Block[] {
  const lines = text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.replace(/^[ \t]+/, (pad) => pad.replaceAll('\t', '    ')));
  return parseLines(lines, 0);
}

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
  let code = false;
  let firstCode = '';
  let firstHeading = '';
  for (const raw of text.slice(0, 20_000).split('\n')) {
    if (/^\s*(```|~~~)/.test(raw)) code = !code;
    else if (code) firstCode ||= raw.trim();
    else if (!BARE.test(raw)) {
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
  lines: string; // "41-58", or ''
}

// The file a link points to, or null for an address on the web.
export function fileRef(to: string): FileRef | null {
  if (/^(?!file:)[a-z][a-z0-9+.-]+:/i.test(to) || to.startsWith('#')) return null;
  let path = to.replace(/^file:\/\/(?:localhost)?/i, '');
  const at = /(?:#L?(\d+)(?:C\d+)?(?:-L?(\d+)(?:C\d+)?)?|:(\d+)(?:[-:](\d+))?)$/.exec(path);
  let lines = '';
  if (at) {
    path = path.slice(0, at.index);
    const a = at[1] ?? at[3]!;
    const b = at[2] ?? at[4];
    lines = b && b !== a && Number(b) > Number(a) ? `${a}-${b}` : a;
  }
  try {
    path = decodeURIComponent(path);
  } catch {
    // a lone "%": the path as it is
  }
  return { path, name: path.replace(/\/+$/, '').split('/').pop() || path, lines };
}
