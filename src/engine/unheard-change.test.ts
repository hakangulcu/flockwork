import { afterEach, beforeEach, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readChange } from './unheard-change.js';

let repo: string;
const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=a', '-c', 'user.email=a@b', ...args], { cwd: repo, encoding: 'utf8' }).trim();
const put = (file: string, text: string | Buffer) => writeFileSync(path.join(repo, file), text);
const commit = () => (git('add', '-A'), git('commit', '-qm', 'x'), git('rev-parse', 'HEAD'));
const rows = (n: number, of = (i: number) => `row ${i} of the shop`) => Array.from({ length: n }, (_, i) => `${of(i + 1)}\n`).join('');

beforeEach(() => {
  repo = mkdtempSync(path.join(os.tmpdir(), 'change-'));
  git('init', '-qb', 'main');
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

it('gives each line of the change its place, and says of what is no text only its name', async () => {
  put('pay.js', rows(20));
  put('old name.js', rows(30, (i) => `line ${i}`));
  put('gone.js', 'const fee = 3;\n');
  put('photo.bin', Buffer.from([0, 1]));
  put('kind', 'a file\n');
  const base = commit();
  put('pay.js', rows(20).replace('row 12 of', 'line 12 of').replace('row 1 of the shop\n', ''));
  git('mv', 'old name.js', 'new “ü”.js');
  put('new “ü”.js', rows(30, (i) => `line ${i}`).replace('line 9\n', 'line nine\n'));
  rmSync(path.join(repo, 'gone.js'));
  put('photo.bin', Buffer.from([0, 2]));
  rmSync(path.join(repo, 'kind'));
  symlinkSync('pay.js', path.join(repo, 'kind'));
  put('z.js', 'the last one\n');
  const head = commit();
  // What came into the base since the branch began is none of its work.
  git('checkout', '-qb', 'later', base);
  put('other.js', 'not his\n');
  const main = commit();
  const { text, lines, read, of } = (await readChange(repo, main, head, new Set()))!;
  const at = (t: string) => lines.filter((l) => l.text === t).map(({ place, changed }) => ({ ...place, changed }));
  expect(at('row 12 of the shop')).toEqual([{ file: 'pay.js', line: 12, gone: true, changed: true }]);
  expect(at('line 12 of the shop')).toEqual([{ file: 'pay.js', line: 11, gone: false, changed: true }]);
  expect(at('row 10 of the shop')).toEqual([{ file: 'pay.js', line: 9, gone: false, changed: false }]);
  expect(at('line 9')).toEqual([{ file: 'old name.js', line: 9, gone: true, changed: true }]);
  expect(at('line nine')).toMatchObject([{ file: 'new “ü”.js', line: 9 }]);
  expect(at('const fee = 3;')).toMatchObject([{ file: 'gone.js', line: 1, gone: true }]);
  expect(at('the last one')).toMatchObject([{ file: 'z.js' }]); // behind one with two patches
  for (const name of ['--- FILE photo.bin (not text)', '--- FILE gone.js (+0 -1) DELETED', '--- FILE new “ü”.js (+1 -1) RENAMED from old name.js']) expect(text).toContain(name);
  expect(text).not.toContain('not his');
  expect(read).toBe(of);
});

it('cuts a big change so that every file keeps its name, and what went comes first', async () => {
  put('small.js', 'a = 1\n');
  put('big.js', rows(4_000));
  put('data.csv', rows(500));
  const base = commit();
  put('small.js', 'a = 2\n');
  put('big.js', rows(2_000, (i) => `new ${i} of the code`) + rows(4_000).replace('row 3990 of the shop\n', ''));
  put('data.csv', rows(500, (i) => `other ${i}`));
  put('huge.sql', 'x'.repeat(5 * 1024 * 1024));
  const { text, lines, read, of } = (await readChange(repo, base, commit(), new Set(), undefined, 12_000))!;
  expect(text.length).toBeLessThan(13_000);
  for (const part of ['+a = 2', '-row 3990 of the shop', '+new 1 of the code', 'lines of this file not shown', '--- FILE data.csv (+500 -500)', '--- FILE huge.sql (+1 -0, too long to be shown) NEW']) expect(text).toContain(part);
  expect(lines.find((l) => l.text === 'row 3990 of the shop')!.place).toMatchObject({ line: 3990, gone: true });
  expect(lines.find((l) => l.text === 'other 500')!.place).toEqual({ file: 'data.csv', line: 500, gone: false }); // behind what was left out
  expect([read < 13_000, of > 5_000_000]).toEqual([true, true]);
});

it('shows data whole when it is short or when there is room, and never fills all the room with it', async () => {
  put('a.txt', 'x\n');
  const base = commit();
  put('labels.json', rows(74, (i) => `cake ${i}: free`)); // 74 lines, about 1,200 letters
  put('middle.csv', rows(400));
  put('long.csv', rows(9_000, (i) => `order ${i}`));
  const open = (await readChange(repo, base, commit(), new Set()))!;
  for (const line of ['cake 1: free', 'cake 40: free', 'row 200 of the shop', 'order 1', 'order 9000']) expect(open.lines.map((l) => l.text), line).toContain(line);
  expect(open.lines.map((l) => l.text)).not.toContain('order 5000');
  expect(open.text.length).toBeLessThan(20_000);
  // No room is left: the short one is whole all the same.
  put('code.js', rows(9_000, (i) => `const code${i} = 1;`));
  const full = (await readChange(repo, base, commit(), new Set()))!;
  expect(['cake 40: free', 'row 200 of the shop'].map((t) => full.lines.some((l) => l.text === t))).toEqual([true, false]);
});

it('fills the room also when there are too many files for each to show something: first those where something went', async () => {
  const test = "it('keeps the notes', () => check(notes));\n";
  put('part200.js', rows(200, (i) => `const old${i} = 1;`) + test + rows(100));
  const base = commit();
  for (let i = 0; i < 400; i++) put(`part${i}.js`, rows(200 + i, (n) => `const value${n} = ${i};`));
  put('part200.js', rows(200, (i) => `const old${i} = 1;`) + rows(100) + rows(300, (n) => `const value${n} = 200;`));
  const { text, read } = (await readChange(repo, base, commit(), new Set()))!;
  expect(text.length).toBeGreaterThan(50_000);
  expect(text.length).toBeLessThan(62_000);
  expect(read).toBeGreaterThan(25_000);
  expect(text).toContain(`-${test}`);
  for (let i = 0; i < 400; i++) expect(text).toContain(`--- FILE part${i}.js (+`);
});

it('hides keys and environment values, and every line keeps its place', async () => {
  put('a.txt', 'x\n');
  const base = commit();
  const token = `ghp_${'a1B2c3D4e5'.repeat(4)}`;
  put('.env', `RATE_KEY=${token}\n-----BEGIN PRIVATE KEY-----\n${'QUJD'.repeat(16)}\n${'REVG'.repeat(16)}\n-----END PRIVATE KEY-----\nlast line\n`);
  put('own.js', 'call("my-very-own-word")\n');
  const { text, lines } = (await readChange(repo, base, commit(), new Set(['my-very-own-word'])))!;
  for (const secret of [token, 'QUJD', 'REVG', 'my-very-own-word']) expect(text).not.toContain(secret);
  expect(lines.find((l) => l.text === 'last line')!.place).toMatchObject({ file: '.env', line: 6 });
});

it('reads a very big change in parts, and says when it is too much', async () => {
  put('a.txt', 'x\n');
  const base = commit();
  for (let i = 0; i < 12; i++) put(`part${i}.js`, rows(60_000, (n) => `const value${n} = ${i};`));
  const head = commit();
  const change = (await readChange(repo, base, head, new Set()))!;
  expect(change.of).toBeGreaterThan(15_000_000);
  expect(change.text.length).toBeLessThan(70_000);
  for (let i = 0; i < 2_001; i++) put(`f${i}`, `${i}\n`);
  expect(await readChange(repo, base, commit(), new Set())).toBeNull();
});
