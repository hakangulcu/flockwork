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

it('never closes the terminal of a CLI that got the number of one that has just ended', async () => {
  const { spawn } = loadPty();
  const run = () => spawn('/bin/sh', ['-c', 'read x; echo got $x'], {});
  const [first, others] = [run(), [] as ReturnType<typeof run>[]];
  const over = new Promise((resolve) => first.onExit(resolve));
  // Its number is free from here on, and its exit is told later.
  (first as unknown as { _socket: NodeJS.EventEmitter })._socket.prependOnceListener('close', () => others.push(run()));
  first.write('\r');
  await over;
  const [second] = others;
  let said = '';
  second!.onData((d) => (said += d));
  others.push(run());
  second!.write('you\r');
  await expect.poll(() => said).toContain('got you');
  others[1]!.kill();
});
