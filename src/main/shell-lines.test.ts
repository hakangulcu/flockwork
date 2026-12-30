import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { addLines, linesFor, lookAtLines, removeLines, type ShellPlace } from './shell-lines.js';

// A disk that is full once, in the middle of a write to a file that is there.
const disk = vi.hoisted(() => ({ full: false }));
vi.mock('node:fs', async (real) => {
  const fs = await real<typeof import('node:fs')>();
  const writeSync = (fd: number, bytes: Buffer, from: number, length: number, at: number) => {
    if (!disk.full) return fs.writeSync(fd, bytes, from, length, at);
    disk.full = false;
    fs.writeSync(fd, bytes, from, Math.floor(length / 2), at);
    throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
  };
  return { ...fs, writeSync };
});

let home: string;
let place: ShellPlace;
let file: string;
beforeEach(() => {
  home = mkdtempSync(path.join(os.tmpdir(), 'orch-shell-'));
  place = { home, shell: '/bin/zsh', env: { PATH: '/usr/bin:/bin', HOME: home, ZDOTDIR: home }, orch: path.join(home, "it's", 'flockwork') };
  file = path.join(home, '.zshrc');
});
afterEach(() => rmSync(home, { recursive: true, force: true }));
const add = async () => addLines(place, (await lookAtLines(place, true)).stamp);

it.each([
  ['a line break at the end', 'export A=1\n'],
  ['none at the end', 'export A=1'],
  ['only a line break', '\n'],
  ['nothing', ''],
  ['bytes that are no text, and other line breaks', Buffer.from([0x61, 0x3d, 0xff, 0xfe, 0x0d, 0x0a, 0x0a, 0x62])],
])('adds the lines it showed and takes out only them, from a file with %s', async (_, before) => {
  writeFileSync(file, before);
  chmodSync(file, 0o640);
  const { lines, ...shown } = await lookAtLines(place, true);
  expect(shown).toMatchObject({ file, state: 'none', problem: null });
  expect(await add()).toMatchObject({ state: 'added', lines });
  const added = readFileSync(file);
  expect(added.subarray(0, before.length)).toEqual(Buffer.from(before));
  expect(added.toString().endsWith(lines)).toBe(true);
  expect(await add()).toMatchObject({ state: 'added' }); // a second time changes nothing
  expect(readFileSync(file)).toEqual(added);
  expect(await removeLines(place)).toMatchObject({ state: 'none' });
  expect(readFileSync(file)).toEqual(Buffer.from(before));
  expect(statSync(file).mode & 0o777).toBe(0o640);
  await removeLines(place);
  expect(readFileSync(file)).toEqual(Buffer.from(before));
});

it('makes the file where there is none, and keeps a link a link', async () => {
  expect(await add()).toMatchObject({ state: 'added', after: 0 });
  rmSync(file);
  mkdirSync(path.join(home, 'dotfiles'));
  const target = path.join(home, 'dotfiles', 'zshrc');
  writeFileSync(target, 'a=1\n');
  symlinkSync('dotfiles/zshrc', file);
  await add();
  expect(readFileSync(target, 'utf8')).toContain('function claude');
  await removeLines(place);
  expect(lstatSync(file).isSymbolicLink()).toBe(true);
  expect(readFileSync(target, 'utf8')).toBe('a=1\n');
});

it('writes nothing to a file that changed since the preview, and shows the new one', async () => {
  writeFileSync(file, 'a=1\n');
  const { stamp, after } = await lookAtLines(place, true);
  expect(after).toBe(1);
  writeFileSync(file, "a=1\nalias claude='claude --x'\n");
  const next = await addLines(place, stamp);
  expect(next).toMatchObject({ state: 'none', changed: true, after: 2, problem: expect.stringContaining('alias claude') });
  expect(readFileSync(file, 'utf8')).toBe("a=1\nalias claude='claude --x'\n");
});

it('keeps what was written around the lines, and renews old ones in their place', async () => {
  writeFileSync(file, 'a=1');
  await add();
  writeFileSync(file, `${readFileSync(file, 'utf8')}b=2\n`);
  // From when the command was called orch.
  const text = readFileSync(file, 'utf8').replaceAll('flockwork', 'orch');
  const sum = createHash('sha256').update(text.slice(text.indexOf('# >>>'), text.indexOf('\n# <<<'))).digest('hex').slice(0, 12);
  writeFileSync(file, text.replace(/(# <<< Orchestrator )\w+/, `$1${sum}`));
  expect(await lookAtLines(place, true)).toMatchObject({ state: 'outdated', problem: null });
  expect((await add()).state).toBe('added');
  expect(readFileSync(file, 'utf8')).not.toContain('orch_');
  expect(readFileSync(file, 'utf8')).toMatch(/^a=1\n# >>> [\s\S]* <<<\nb=2\n$/);
  await removeLines(place);
  expect(readFileSync(file, 'utf8')).toBe('a=1\nb=2\n');
});

it('finds a name the shell has already, also in a file that its file reads', async () => {
  writeFileSync(path.join(home, 'more'), 'agy() { echo mine; }\n');
  writeFileSync(file, 'source $HOME/more\n');
  expect((await lookAtLines(place, true)).problem).toContain('its own function agy');
  expect((await add()).state).toBe('none');
  expect(readFileSync(file, 'utf8')).toBe('source $HOME/more\n');
});

it('takes the file bash reads in a new terminal window, and none for another shell', async () => {
  place.shell = '/bin/bash';
  expect((await lookAtLines(place)).file).toBe(path.join(home, '.bash_profile'));
  writeFileSync(path.join(home, '.profile'), 'a=1\n');
  expect((await add()).file).toBe(path.join(home, '.profile'));
  expect(existsSync(path.join(home, '.bash_profile'))).toBe(false);
  place.shell = '/opt/homebrew/bin/fish';
  expect(await lookAtLines(place, true)).toMatchObject({ file: null, problem: expect.stringContaining('fish') });
});

it('keeps the lines of the two settings apart, and says when an alias would go past those of the second', async () => {
  const second = { ...place, front: path.join(home, "it's", 'bin') };
  const show = async () => addLines(second, (await lookAtLines(second, true)).stamp);
  writeFileSync(file, 'a=1\n');
  await add();
  const one = readFileSync(file, 'utf8');
  expect(await show()).toMatchObject({ state: 'added', problem: null });
  const both = readFileSync(file, 'utf8');
  expect([(await lookAtLines(place, true)).state, both.startsWith(one)]).toEqual(['added', true]);
  await removeLines(place);
  expect(readFileSync(file, 'utf8')).toBe(both.replace(one, 'a=1\n'));
  await removeLines(second);
  expect(readFileSync(file, 'utf8')).toBe('a=1\n');

  writeFileSync(file, "alias agy='agy --x /y'\n");
  expect((await lookAtLines(second, true)).problem).toBeNull();
  writeFileSync(file, 'alias claude="$HOME/.claude/local/claude"\n');
  expect(await show()).toMatchObject({ state: 'none', problem: expect.stringContaining('alias for claude') });
});

const block = () => linesFor(place);
it.each<[string, () => string, string]>([
  ['commented out', () => block().replace(/^(?=.)/gm, '# '), 'between line 2 and'],
  ['edited', () => block().replace('-t 0', '-t 1'), 'between line 2 and'],
  ['doubled', () => block() + block(), 'between line 2 and'],
  ['without its end', () => block().split('\n').slice(0, -4).join('\n') + '\n', 'between line 2 and'],
  ['without its markers', () => block().split('\n').slice(1, -2).join('\n') + '\n', 'between line'],
  ['with Windows line breaks', () => block().replaceAll('\n', '\r\n'), 'between line 2 and'],
  ['whose end goes on with a command', () => block().trimEnd() + '; export B=2\n', 'between line 2 and'],
])('touches no block that is not as it wrote it: %s', async (_, text, where) => {
  const whole = `a=1\n${text()}c=3\n`;
  writeFileSync(file, whole);
  const now = await lookAtLines(place, true);
  expect(now).toMatchObject({ state: 'broken', problem: expect.stringContaining(where) });
  expect((await addLines(place, now.stamp)).state).toBe('broken');
  expect((await removeLines(place)).state).toBe('broken');
  expect(readFileSync(file, 'utf8')).toBe(whole);
});

it('takes a line of the user that only names a marker for what it is', async () => {
  const [start] = block().split('\n');
  writeFileSync(file, `a=1\n`);
  await add();
  const mine = `echo "${start}"; export B=2\n`;
  writeFileSync(file, mine + readFileSync(file, 'utf8') + mine);
  expect((await removeLines(place)).state).toBe('broken'); // there is still something of ours, for all the app knows
  expect(readFileSync(file, 'utf8')).toBe(`${mine}a=1\n${mine}`);
});

it("keeps the user's line break above the lines, whatever became of the file since", async () => {
  writeFileSync(file, 'a=1\n\n');
  await add();
  writeFileSync(file, readFileSync(file, 'utf8').replace('a=1\n\n', 'a=1\n'));
  await removeLines(place);
  expect(readFileSync(file, 'utf8')).toBe('a=1\n');
  writeFileSync(file, 'a=1');
  await add();
  writeFileSync(file, readFileSync(file, 'utf8').replace('a=1\n', 'a=1\nb=2\n'));
  await removeLines(place);
  expect(readFileSync(file, 'utf8')).toBe('a=1\nb=2\n');
});

it('keeps the file itself: its links, its attributes, its number', async () => {
  writeFileSync(file, 'a=1\n');
  const twin = path.join(home, 'twin');
  linkSync(file, twin);
  execFileSync('/usr/bin/xattr', ['-w', 'my.note', 'mine', file]);
  const { ino } = statSync(file);
  await add();
  expect(readFileSync(twin, 'utf8')).toContain('function claude');
  await removeLines(place);
  expect(readFileSync(twin, 'utf8')).toBe('a=1\n');
  expect(statSync(file).ino).toBe(ino);
  expect(execFileSync('/usr/bin/xattr', ['-p', 'my.note', file], { encoding: 'utf8' })).toBe('mine\n');
});

it('puts everything back when a write breaks off, and leaves nothing behind', async () => {
  writeFileSync(file, 'a=1\n');
  const { stamp } = await lookAtLines(place, true);
  disk.full = true;
  await expect(addLines(place, stamp)).rejects.toThrow(/could not .*as it was/);
  expect(readFileSync(file, 'utf8')).toBe('a=1\n');
  await add();
  const added = readFileSync(file, 'utf8');
  disk.full = true;
  await expect(removeLines(place)).rejects.toThrow(/could not .*as it was/);
  expect(readFileSync(file, 'utf8')).toBe(added);
  chmodSync(home, 0o500); // no room for the copy beside it
  await expect(removeLines(place)).rejects.toThrow(/could not .*as it was/);
  chmodSync(home, 0o700);
  expect(readdirSync(home).filter((f) => f.includes('orchestrator'))).toEqual([]);
  expect((await removeLines(place)).state).toBe('none');
  expect(readFileSync(file, 'utf8')).toBe('a=1\n');
});
