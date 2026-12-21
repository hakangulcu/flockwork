import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { addLines, linesFor, lookAtLines, removeLines, type ShellPlace } from './shell-lines.js';

let home: string;
let place: ShellPlace;
let file: string;
beforeEach(() => {
  home = mkdtempSync(path.join(os.tmpdir(), 'orch-shell-'));
  place = { home, shell: '/bin/zsh', env: { PATH: '/usr/bin:/bin', HOME: home, ZDOTDIR: home }, orch: path.join(home, "it's", 'orch') };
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
  expect(await lookAtLines(place, true)).toMatchObject({ file, state: 'none', problem: null, lines: linesFor(place.orch) });
  expect(await add()).toMatchObject({ state: 'added' });
  const added = readFileSync(file);
  expect(added.subarray(0, before.length)).toEqual(Buffer.from(before));
  expect(added.toString()).toContain(linesFor(place.orch));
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

it('keeps what was written around the lines, renews old ones in their place, and leaves broken ones alone', async () => {
  writeFileSync(file, 'a=1');
  await add();
  writeFileSync(file, `${readFileSync(file, 'utf8')}b=2\n`);
  place.orch = path.join(home, 'orch');
  expect((await lookAtLines(place)).state).toBe('outdated');
  expect((await add()).state).toBe('added');
  expect(readFileSync(file, 'utf8')).toBe(`a=1\n${linesFor(place.orch)}b=2\n`);
  await removeLines(place);
  expect(readFileSync(file, 'utf8')).toBe('a=1\nb=2\n');
  const broken = linesFor(place.orch).split('\n').slice(0, -3).join('\n');
  writeFileSync(file, broken);
  expect((await add()).problem).toContain('by hand');
  await removeLines(place);
  expect(readFileSync(file, 'utf8')).toBe(broken);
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
