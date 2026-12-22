import { fstatSync, readdirSync, statSync } from 'node:fs';
import { expect, it } from 'vitest';
import { loadPty } from './pty-screen.js';

it.runIf(process.platform === 'darwin')('leaves no pseudo-terminal open once what ran in it has ended: the Mac has only 511 of them', async () => {
  const { spawn } = loadPty();
  const kind = (rdev: number) => rdev >>> 24;
  const is = kind(statSync('/dev/ptmx').rdev);
  const open = () =>
    readdirSync('/dev/fd').filter((n) => {
      try {
        return kind(fstatSync(Number(n)).rdev) === is;
      } catch {
        return false; // the one that read the list
      }
    }).length;
  const all = Array.from({ length: 5 }, () => spawn('/bin/sh', ['-c', 'read x'], {}));
  expect(open()).toBe(5);
  const ends = all.map((t) => new Promise((resolve) => t.onExit(resolve)));
  for (const t of all) t.write('\r');
  await Promise.all(ends);
  expect(open()).toBe(0);
});
