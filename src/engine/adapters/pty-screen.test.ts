import { fstatSync, readdirSync, statSync } from 'node:fs';
import type { IPty } from 'node-pty';
import { expect, it } from 'vitest';
import { Drawn, loadPty, PtyScreen } from './pty-screen.js';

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

it('a CLI that is made to draw all again keeps the size it was given last, also when that comes meanwhile', async () => {
  let draw = (_: string) => {};
  const pty = { cols: 120, rows: 36, onData: (l: typeof draw) => (draw = l), resize: (cols: number, rows: number) => Object.assign(pty, { cols, rows }) };
  const screen = new PtyScreen(pty as unknown as IPty, () => {});
  draw('x'.repeat(1_300_000));
  const after = async () => (await new Promise((r) => setTimeout(r, 100)), [pty.cols, pty.rows]);
  screen.repaint();
  expect([[pty.cols, pty.rows], screen.size]).toEqual([[120, 35], { cols: 120, rows: 36 }]);
  screen.resize(71, 54);
  expect(await after()).toEqual([71, 54]);
  screen.repaint();
  screen.repaint(); // a second view opened
  expect(await after()).toEqual([71, 54]);
});

it('gives back what was drawn letter by letter, also with a sign cut in two, and without its oldest part from the first whole sequence on', () => {
  const keep = 200_000;
  const drawn = new Drawn(keep);
  let all = `${'x'.repeat(100_000)}😀`; // the same, kept as one string
  drawn.push(all.slice(0, -1));
  drawn.push(all.slice(-1));
  let cut = false;
  const frame = '\x1b[?2026h\x1b[38;5;174m✻\x1b[39m Thinking… 日本 😀👩‍💻 é\x1b[2K\r\n\x1b[?2026l';
  for (let i = 0, at = 0; i < 40_000; at += 1 + (i % 23), i++) {
    const piece = (frame + frame).slice(at % frame.length, (at % frame.length) + 1 + (i % 23)); // ends anywhere, also in a sign or a sequence
    drawn.push(piece);
    all += piece;
    if (all.length > keep * 1.25) {
      all = all.slice(-keep);
      all = all.slice(all.indexOf('\x1b'));
      cut = true;
    }
    if (i % 997 && all.length > 3_000) continue;
    const { text } = drawn;
    expect(drawn.whole).toBe(!cut);
    expect(text.endsWith(all) && text.slice(0, -all.length)).toBe(cut ? '\x1bc' : '');
  }
  expect(cut).toBe(true);
});
