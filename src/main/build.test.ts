import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { fingerprint, readyBuild } from './build.js';

let dist: string;
let clock: number; // the files' dates, in seconds: each write is later than the one before
const write = (file: string, content: string) => {
  const full = path.join(dist, file);
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, content);
  utimesSync(full, ++clock, clock);
};
// The two steps of `npm run build`.
const buildMain = (code: string) => {
  write('main/main.js', code);
  write('main/main.js.map', `map ${clock}`);
  write('engine/main.js', 'engine');
};
const emptyWindow = () => rmSync(path.join(dist, 'window'), { recursive: true, force: true });
const buildWindow = (text: string) => {
  emptyWindow();
  write(`window/assets/index-${text}.js`, text);
  write('window/index.html', `<script type="module" src="./assets/index-${text}.js"></script>`);
};

describe('readyBuild', () => {
  let running: string;
  beforeEach(() => {
    dist = mkdtempSync(path.join(tmpdir(), 'orch-dist-'));
    clock = 1_700_000_000;
    buildMain('one');
    buildWindow('one');
    running = fingerprint(dist);
  });

  it('is the running build after a rebuild with the same content, and another one after a change', async () => {
    buildMain('one');
    buildWindow('one');
    expect(await readyBuild(dist, [running], 20)).toBe(running);
    buildWindow('two');
    const next = await readyBuild(dist, [running], 20);
    expect(next).toBe(fingerprint(dist));
    expect(next).not.toBe(running);
  });

  it('reports nothing at any step of a build before its end', async () => {
    buildMain('two'); // the window is still the old one
    expect(await readyBuild(dist, [running], 20)).toBeNull();
    emptyWindow();
    expect(await readyBuild(dist, [running], 20)).toBeNull();
    write('window/index.html', '<script type="module" src="./assets/index-two.js"></script>'); // its script is not written yet
    expect(await readyBuild(dist, [running], 20)).toBeNull();
    buildWindow('two');
    expect(await readyBuild(dist, [running], 20)).toBe(fingerprint(dist));
  });

  it('reports nothing while the files still change', async () => {
    buildWindow('two');
    const ready = readyBuild(dist, [running], 100);
    buildWindow('three');
    expect(await ready).toBeNull();
  });
});
