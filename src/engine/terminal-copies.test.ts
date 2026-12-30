import { expect, it } from 'vitest';
import { TerminalCopy } from './terminal-copies.js';

const bytes = (text: string) => Buffer.from(text).toString('base64');

it('keeps about a million characters, from a whole sequence on, and how the terminal was switched before', () => {
  const copy = new TerminalCopy(900);
  copy.hear({ type: 'size', cols: 80, rows: 24 });
  copy.hear({ type: 'data', data: bytes('\x1b[?1049h\x1b[?25lfirst') });
  for (let i = 0; i < 30; i++) copy.hear({ type: 'data', data: bytes(`\x1b[1m${'x'.repeat(50_000)}`) });
  expect(copy.text.length).toBeGreaterThan(900_000);
  expect(copy.text.length).toBeLessThan(1_300_000);
  expect(copy.text.slice(0, 20)).toBe('\x1bc\x1b[?1049h\x1b[?25l\x1b[1m'.slice(0, 20));
  copy.hear({ type: 'gap', cols: 90, rows: 30 }); // the companion had to leave out a part too
  copy.hear({ type: 'data', data: bytes('last') });
  expect(copy.parts).toEqual([{ size: { cols: 90, rows: 30 }, data: '\x1bc\x1b[?1049h\x1b[?25llast' }]);
});
