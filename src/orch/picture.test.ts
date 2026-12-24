// What the user's terminal shows, drawn into a terminal model in place of the window.
import { createRequire } from 'node:module';
import { expect, it } from 'vitest';
import { Picture, type Size } from './picture.js';

const { Terminal } = createRequire(import.meta.url)('@xterm/xterm') as typeof import('@xterm/xterm');

function terminal(size: Size) {
  const term = new Terminal({ ...size, allowProposedApi: true });
  const picture = new Picture((d) => term.write(d), size);
  let over = false;
  const settled = async () => {
    if (!over) await new Promise<void>((r) => picture.drawn(r));
    if (!over) await new Promise((r) => setTimeout(r, 60)); // the next picture of a copy
    await new Promise<void>((r) => term.write('', r));
  };
  const end = async (after: string) => {
    over = true;
    term.write(picture.end() + after);
    await settled();
  };
  const lines = () => Array.from({ length: term.rows }, (_, y) => term.buffer.active.getLine(term.buffer.active.baseY + y)!.translateToString(true).trimEnd());
  return { term, picture, settled, lines, end };
}

it('shows what the CLI draws as it is at the same size, and leaves it in the scrollback with what was there before', async () => {
  const { term, picture, settled, lines, end } = terminal({ cols: 30, rows: 6 });
  term.write('$ flockwork claude\r\n');
  picture.start('hello \x1b[31mred', { cols: 30, rows: 6 });
  picture.draw('\r\nsecond');
  await settled();
  expect(lines().slice(0, 3)).toEqual(['hello red', 'second', '']);
  expect(term.buffer.active.getLine(0)!.translateToString(true)).toBe('$ flockwork claude');
  await end('bye');
  expect(lines().slice(0, 3)).toEqual(['hello red', 'second', 'bye']);
});

it('shows the picture of a larger view cut, with a hint, and as it is again once the sizes match', async () => {
  const { term, picture, settled, lines } = terminal({ cols: 60, rows: 6 });
  const wide = `${'a'.repeat(59)}漢 end`;
  picture.start(`\x1b[?1049h\x1b[H${wide}\x1b[4;1H\x1b[1;42mfour\x1b[9;1Hnine`, { cols: 100, rows: 10 });
  await settled();
  expect(lines()[0]).toBe('a'.repeat(59)); // half a sign does not fit
  expect(lines()[3]).toBe('four');
  expect(term.buffer.active.getLine(3)!.getCell(0)!.getBgColor()).toBe(2);
  expect(lines()[5]).toContain("The app's window has this chat at 100x10.");
  picture.draw('\x1b[4;1Hfive');
  await settled();
  expect(lines()[3]).toBe('five');
  picture.resize({ cols: 60, rows: 6 });
  picture.draw('\x1b[2J\x1b[2;3Hall of it');
  await settled();
  expect(lines()).toEqual(['', '  all of it', '', '', '', '']);
  expect([term.buffer.active.cursorX, term.buffer.active.cursorY]).toEqual([11, 1]);
});

it.each([
  ['at the same size', { cols: 40, rows: 8 }],
  ['cut', { cols: 80, rows: 20 }],
])('gives the terminal back %s: every mode off, the cursor shown, the main screen back', async (_, size) => {
  const { term, picture, settled, lines, end } = terminal({ cols: 40, rows: 8 });
  term.write('$ before\r\n');
  picture.start('\x1b[?1049h\x1b[?1000h\x1b[?1002h\x1b[?1006h\x1b[?2004h\x1b[?1h\x1b[?2026h\x1b[?25l\x1b[?7l\x1b[3;6r\x1b[41mfull', size);
  await settled();
  await end('');
  expect(term.buffer.active.type).toBe('normal');
  expect(term.modes).toMatchObject({
    mouseTrackingMode: 'none',
    bracketedPasteMode: false,
    sendFocusMode: false,
    applicationCursorKeysMode: false,
    synchronizedOutputMode: false,
    wraparoundMode: true,
  });
  term.write(`after${'\r\nline'.repeat(9)}`); // the whole screen scrolls
  await settled();
  expect(lines()).toEqual(Array(8).fill('line'));
  expect(term.buffer.active.getLine(term.buffer.active.baseY)!.getCell(0)!.isBgDefault()).toBe(true);
});
