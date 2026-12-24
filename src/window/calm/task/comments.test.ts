import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { FileDiff, MergeFile } from '../../../shared/protocol';
import { commentOn, fileOf, messageOf, picked, placeOf, rowsOf, type Comment } from './comments';

const at = { head: 'aaaaaaaaaabbbb', base: 'b1' };
const later = { head: 'cccccccccc', base: 'b1' };
const file: MergeFile = { path: 'src/split.ts', kind: 'changed', from: null, lines: { added: 1, removed: 1 } };
const rows = (text: string, oldStart = 1, newStart = 1) => rowsOf({ path: file.path, created: false, truncated: false, hunks: [{ oldStart, newStart, lines: text.split('\n') }] } satisfies FileDiff);
let ids = 0;
// He goes from the row that has these words to the other one.
const on = (all: ReturnType<typeof rows>, from: string | number, to = from, text = 'Why?', f = file): Comment => {
  const row = (x: string | number) => (typeof x === 'number' ? x : all.findIndex((r) => `${r.k}${r.text}`.includes(x)));
  return { ...commentOn(all, picked(all, row(from), row(to)), f, at), id: String(++ids), text };
};
// The numbers that its lines have now.
const now = (c: Comment, all: ReturnType<typeof rows>, commits = later) => {
  const p = placeOf(all, c, commits);
  return p && all.slice(p.from, p.to + 1).map((r) => (c.side === 'old' ? r.o : r.n));
};

const SPLIT = rows(' export function split(order) {\n-  const card = order.cards[0];\n-  return [card];\n+  const paid = order.cards.filter(isPaid);\n+  for (const card of paid) {\n+    give(card);\n+  }\n+  return paid;\n }', 10, 12);

it('sends his sentence, then each comment with its place, its code as a quote and his words', () => {
  const long = rows(Array.from({ length: 40 }, (_, i) => `+row ${i + 1};`).join('\n'), 0, 1);
  const renamed = { ...file, path: 'src/z.ts', from: 'src/old.ts' };
  const all = [on(long, 'row 3;', 'row 37;', 'Too many.', { ...file, path: 'test/rows.csv' }), on(SPLIT, 'give(card)', 'for (const', 'Give each its part.\nNot all of it.'), on(SPLIT, 'order.cards[0]', undefined, 'Was this right?'), on(SPLIT, 'return [card]', undefined, 'And this?', renamed)];
  expect(messageOf('Nearly there.', all)).toBe(`Nearly there.

My comments on the change at commit aaaaaaaaaa.

1. src/split.ts, line 11 before the change

>   const card = order.cards[0];

Was this right?

2. src/split.ts, lines 14 to 15

>   for (const card of paid) {
>     give(card);

Give each its part.
Not all of it.

3. src/old.ts (now src/z.ts), line 12 before the change

>   return [card];

And this?

4. test/rows.csv, lines 3 to 37

${Array.from({ length: 10 }, (_, i) => `> row ${i + 3};`).join('\n')}
> [… 25 more lines]

Too many.`);
  // Alone, without a sentence; and what was written before the change went on says so.
  const [one, two] = [{ ...all[2]!, at: later }, { ...all[1]!, at: later }];
  expect(messageOf('', [one, two, all[0]!])).toMatch(/^My comments on the change at commit cccccccccc\.[^]*3\. test\/rows\.csv, lines 3 to 37 \(written at commit aaaaaaaaaa\)/);
  // The base went on, so the numbers that he sees are not those of the one who reads this.
  expect(messageOf('', [{ ...one, into: 'main' }])).toContain('Line numbers are those after a merge with main:');
  // What a file holds is not his: only his own "@" names a file for the CLI.
  expect(messageOf('', [on(rows('+@Input() name;'), 'name', undefined, 'As in @docs/a.md.')])).toContain('\n\n> \\@Input() name;\n\nAs in @docs/a.md.');
});

it('takes lines of one side that stand together, whichever way he goes', () => {
  const sides = (from: string, to: string) => (({ side, line, code }) => [side, line, code.length])(on(SPLIT, from, to));
  expect(sides('order.cards[0]', 'const paid')).toEqual(['old', 11, 2]);
  expect(sides('const paid', 'order.cards[0]')).toEqual(['new', 13, 1]);
  expect(sides('export function', 'return [card]')).toEqual(['old', 10, 3]);
  const two = rowsOf({ path: '', created: false, truncated: false, hunks: [{ oldStart: 1, newStart: 1, lines: ['+a', '+b'] }, { oldStart: 90, newStart: 92, lines: ['+c'] }] });
  expect(picked(two, 0, 2)).toEqual({ side: 'new', from: 0, to: 1 });
});

it('keeps a comment at its lines when they moved, and shows it at none when they changed or that is not certain', () => {
  const c = on(SPLIT, 'for (const', 'give(card)');
  expect(now(c, SPLIT, at)).toEqual([14, 15]);
  const moved = rows(' import x;\n export function split(order) {\n+  check(order);\n+  const paid = order.cards.filter(isPaid);\n+  for (const card of paid) {\n+    give(card);\n+  }\n+  return paid;\n }', 9, 30);
  expect(now(c, moved)).toEqual([34, 35]);
  expect(now(c, rows(' export function split(order) {\n+  const paid = order.cards.filter(isPaid);\n+  for (const card of paid) {\n+    give(card, 1);\n+  }\n+  return paid;\n }'))).toBeNull();
  // The old side stands as long as the base does.
  expect(now(on(SPLIT, 'order.cards[0]'), rows(' x\n-  const card = order.cards[0];\n+  y', 10, 10))).toEqual([11]);

  // The same words at another place are not its lines: a brace, a line that stood twice, one whose surroundings are others.
  const guards = rows('+function one(a) {\n+  if (!a) {\n+    return null;\n+  }\n+  return first(a);\n+}\n+\n+function two(b) {\n+  if (!b) {\n+    return null;\n+  }\n+  return second(b);\n+}');
  const cut = rows('+function one(a) {\n+  return first(a);\n+}\n+\n+function two(b) {\n+  if (!b) {\n+    return null;\n+  }\n+  return second(b);\n+}');
  expect([on(guards, 3), on(guards, 2)].map((x) => now(x, cut))).toEqual([null, null]);
  expect(now(on(guards, 9), cut)).toEqual([7]);
  expect(now({ ...c, before: ['something else'], after: ['and more of it'] }, moved)).toBeNull();
});

it('belongs to a file also under its new name, and to none when that left the change', () => {
  const c = on(SPLIT, 'give(card)');
  const renamed = { ...file, path: 'src/parts.ts', from: 'src/split.ts' };
  expect(fileOf(c, [{ ...file, path: 'src/a.ts' }, renamed])).toBe(renamed);
  expect(fileOf(c, [{ ...file, path: 'src/a.ts' }])).toBeUndefined();
});

/* ---------- what is kept ---------- */

const disk = new Map<string, string>();
beforeEach(() => {
  disk.clear();
  vi.useFakeTimers({ now: Date.parse('2026-12-22T12:00:00Z') });
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => disk.get(k) ?? null,
    setItem: (k: string, v: string) => disk.set(k, v),
    removeItem: (k: string) => disk.delete(k),
    key: (i: number) => [...disk.keys()][i] ?? null,
    get length() {
      return disk.size;
    },
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
// The window as it opens after a quit.
async function open() {
  vi.resetModules();
  const { useComments } = await import('./useComments');
  return () => {
    let got!: ReturnType<typeof useComments>;
    renderToStaticMarkup(createElement(() => ((got = useComments('t')), null)));
    return got;
  };
}

it('keeps what he wrote over a restart, and has it back when the engine refuses it, beside what he wrote since', async () => {
  let task = await open();
  const [a, b, empty] = [on(SPLIT, 'give(card)', undefined, 'One'), on(SPLIT, 'return paid', undefined, 'Two'), on(SPLIT, 'const paid', undefined, ' ')];
  for (const c of [a, b, empty]) task().acts.put(c);
  vi.advanceTimersByTime(1000);
  task = await open();
  expect(task().all).toEqual([a, b]);

  const sent = task().acts.send(task().all);
  expect(task().all).toEqual([]);
  task().acts.put({ ...empty, text: 'Three' });
  sent.refused();
  expect(task().all.map((c) => c.text)).toEqual(['One', 'Two', 'Three']);
  task().acts.send(task().all).taken();
  vi.advanceTimersByTime(1000);
  expect((await open())().all).toEqual([]);

  disk.set('draft:task:comments:t', JSON.stringify({ at: Date.now(), value: [{ id: 'broken' }, null, a] }));
  expect((await open())().all).toEqual([a]);
});
