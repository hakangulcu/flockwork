import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { appOf, passOn, removeOldApp } from './old-app.js';

let folder: string;
let ran: string[][];
const run = (command: string, args: string[]): void => void ran.push([path.basename(command), ...args]);
const at = (...parts: string[]) => path.join(folder, 'out', ...parts);
const binary = (name: string) => at(name, 'Contents', 'MacOS', 'Electron');
beforeEach(() => {
  folder = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'old-app-')));
  ran = [];
  for (const name of ['Orchestrator.app', 'Flockwork.app']) {
    mkdirSync(path.dirname(binary(name)), { recursive: true });
    copyFileSync('/bin/sleep', binary(name));
    writeFileSync(at(`${name}.from`), '');
  }
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

it('knows the app under both names, and the stock Electron as neither', () => {
  expect(['Flockwork.app', 'Orchestrator.app', 'Electron.app'].map((name) => appOf(binary(name)))).toEqual(['new', 'old', null]);
});

it('a start of the old app opens the new one with the same arguments, once that is whole', () => {
  const start = (name: string, args: string[] = []) => passOn({ binary: binary(name), folder, args, run });
  expect(start('Flockwork.app')).toBe(false);
  expect(start('Orchestrator.app')).toBe(true);
  expect(start('Orchestrator.app', ['/x/main.js', '--demo'])).toBe(true);
  expect(ran).toEqual([['open', '-n', at('Flockwork.app')], ['open', '-n', at('Flockwork.app'), '--args', '/x/main.js', '--demo']]);
  rmSync(at('Flockwork.app.from')); // being made, or never made
  expect(start('Orchestrator.app')).toBe(false);
  writeFileSync(at('Flockwork.app.from'), '');
  expect(passOn({ binary: binary('Orchestrator.app'), folder, args: [], run: () => { throw new Error('no'); } })).toBe(false); // then the old one goes on
});

it('the old app goes away only once nothing runs from it, and macOS forgets it first', async () => {
  const child = spawn(binary('Orchestrator.app'), ['60']);
  const ended = new Promise((r) => child.once('exit', r));
  await new Promise((r) => child.once('spawn', r));
  expect(removeOldApp(folder, run)).toBe(false);
  expect(existsSync(binary('Orchestrator.app'))).toBe(true);
  child.kill();
  await ended;
  const there: boolean[] = [];
  expect(removeOldApp(folder, (command, args) => { there.push(existsSync(at('Orchestrator.app'))); run(command, args); })).toBe(true);
  expect(ran).toEqual([['lsregister', '-u', at('Orchestrator.app')]]);
  expect(there).toEqual([true]);
  expect(['Orchestrator.app', 'Orchestrator.app.from', 'Flockwork.app', 'Flockwork.app.from'].map((f) => existsSync(at(f)))).toEqual([false, false, true, true]);
  expect(removeOldApp(folder, run)).toBe(true);
  expect(ran).toHaveLength(1);
});
