import { createRequire } from 'node:module';
import { expect, it } from 'vitest';
import { setWidths } from './widths.js';

const { Terminal } = createRequire(import.meta.url)('@xterm/xterm') as typeof import('@xterm/xterm');

it.each([
  ['a', 1], ['ş', 1], ['e\u0301', 1], ['漢', 2], ['한', 2], ['🚀', 2], ['✅', 2], ['✔', 1], ['⚠️', 2], ['❤️', 2], ['👍🏽', 2], ['👩‍💻', 2], ['👨‍👩‍👧‍👦', 2], ['🇹🇷', 2], ['©', 1], ['©️', 2], ['1️⃣', 2], ['12', 2], ['1🏽', 3], ['🇹🇷🇧🇪', 4], ['\u200d', 0], ['─', 1], ['●', 1],
])('gives %s the columns a Mac terminal gives it', async (sign, columns) => {
  const term = new Terminal({ cols: 20, rows: 2, allowProposedApi: true });
  setWidths(term);
  await new Promise<void>((done) => term.write(`x${sign}|`, done));
  expect(term.buffer.active.cursorX).toBe(columns + 2);
  expect(term.buffer.active.getLine(0)!.translateToString(true)).toBe(`x${sign}|`);
});
