import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { followApp, installOrch, lookAtOrch, removeOrch, type OrchPlace } from './orch-command.js';

let home: string;
let place: OrchPlace;
let file: string;
beforeEach(() => {
  home = mkdtempSync(path.join(os.tmpdir(), 'orch-home-'));
  const folder = path.join(home, "my app's");
  mkdirSync(path.join(folder, 'dist', 'orch'), { recursive: true });
  writeFileSync(path.join(folder, 'dist', 'orch', 'main.js'), '');
  const binary = path.join(folder, 'electron');
  writeFileSync(binary, '#!/bin/sh\necho "$ELECTRON_RUN_AS_NODE|$ORCHESTRATOR_DATA_DIR|$*"\n');
  chmodSync(binary, 0o755);
  place = { home, pathEnv: `/usr/bin:${home}/.cargo/bin:${home}/.local/bin`, binary, folder, dataDir: path.join(home, 'data') };
  file = path.join(home, '.local', 'bin', 'orch');
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

it('installs a command that starts the app as Node, and removes it', () => {
  expect(lookAtOrch(place)).toEqual({ file, state: 'none', problem: null });
  expect(installOrch(place)).toEqual({ file, state: 'installed', problem: null });
  expect(statSync(file).mode & 0o777).toBe(0o755);
  const { ORCHESTRATOR_DATA_DIR: _, ...env } = process.env;
  expect(execFileSync(file, ['claude', "it's  $HOME"], { encoding: 'utf8', env })).toBe(`1|${place.dataDir}|${place.folder}/dist/orch/main.js claude it's  $HOME\n`);
  expect(removeOrch(place)).toEqual({ file, state: 'none', problem: null });
  expect(existsSync(file)).toBe(false);
});

it('says what to do once the app was moved, and the moved app repairs it', () => {
  installOrch(place);
  rmSync(place.binary);
  expect(() => execFileSync(file, ['claude'], { stdio: 'pipe' })).toThrow('press Install in its Settings again');
  writeFileSync(file, readFileSync(file, 'utf8').replace('Its Settings make this file and remove it.', 'Its Setup makes this file and removes it.').replace('its Settings again', 'its Setup again'));
  expect(lookAtOrch(place).state).toBe('installed'); // from when the page had another name: nothing to do
  const moved = { ...place, folder: home };
  expect(lookAtOrch(moved).state).toBe('outdated');
  expect(installOrch(moved).state).toBe('installed');
});

it('an orch that starts the app under its earlier name starts the new one, and nothing else in it changes', () => {
  const old = path.join(home, 'Orchestrator.app');
  const was = { ...place, binary: path.join(old, 'electron') };
  installOrch(was);
  const before = readFileSync(file, 'utf8').replace('echo "Flockwork is not', 'echo "Orchestrator is not'); // as that version wrote it
  const edited = before.replace('ANTHROPIC_API_KEY', 'MINE');
  writeFileSync(file, before);
  expect(followApp({ ...place, dataDir: '/other' }, old)).toBe(false); // an app on other data
  expect(readFileSync(file, 'utf8')).toBe(before);
  expect(followApp(place, old)).toBe(true);
  expect(lookAtOrch(place).state).toBe('installed');
  const { ORCHESTRATOR_DATA_DIR: _, ...env } = process.env;
  expect(execFileSync(file, ['claude'], { encoding: 'utf8', env })).toBe(`1|${place.dataDir}|${place.folder}/dist/orch/main.js claude\n`);
  writeFileSync(file, edited); // more differs than the place: the old app stays for it, and Settings offers Install
  expect(followApp(place, old)).toBe(false);
  expect(readFileSync(file, 'utf8')).toBe(edited);
  writeFileSync(file, '#!/bin/sh\necho mine\n');
  expect(followApp(place, old)).toBe(true);
  expect(readFileSync(file, 'utf8')).toContain('echo mine');
});

it.each(['a script', 'a link'])('leaves an orch alone that is not its own: %s', (what) => {
  mkdirSync(path.dirname(file), { recursive: true });
  const other = path.join(home, 'other');
  writeFileSync(other, '#!/bin/sh\necho mine\n');
  if (what === 'a link') symlinkSync(other, file);
  else writeFileSync(file, readFileSync(other));
  expect(lookAtOrch(place)).toMatchObject({ state: 'none', problem: expect.stringContaining(`Another orch is at ${file}`) });
  expect(() => installOrch(place)).toThrow('Another orch');
  removeOrch(place);
  expect(readFileSync(file, 'utf8')).toContain('echo mine');
});

it('takes another folder of the user\'s on the PATH, never a tool\'s own, and else says what to add', () => {
  mkdirSync(path.join(home, 'scripts'));
  mkdirSync(path.join(home, '.cargo', 'bin'), { recursive: true });
  expect(lookAtOrch({ ...place, pathEnv: `${home}/.cargo/bin:${home}/scripts` }).file).toBe(path.join(home, 'scripts', 'orch'));
  expect(lookAtOrch({ ...place, pathEnv: `/usr/bin:${home}/.cargo/bin` })).toMatchObject({ file: null, problem: expect.stringContaining('.local/bin') });
});

it('says when the shell finds another orch first', () => {
  installOrch(place);
  const first = path.join(home, 'tools');
  mkdirSync(first);
  writeFileSync(path.join(first, 'orch'), '#!/bin/sh\n', { mode: 0o755 });
  const shadowed = { ...place, pathEnv: `${first}:${place.pathEnv}` };
  expect(lookAtOrch(shadowed)).toMatchObject({ file, state: 'installed', problem: expect.stringContaining(`Your shell runs ${path.join(first, 'orch')} first`) });
  expect(lookAtOrch(place).problem).toBeNull();
});
