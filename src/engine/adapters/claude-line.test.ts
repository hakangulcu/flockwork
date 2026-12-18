import { expect, test } from 'vitest';
import { InputLine } from './claude-line.js';

const after = (...keys: string[]) => {
  const line = new InputLine(() => false);
  for (const k of keys) line.push(k);
  return line.state;
};

test('follows what is half typed on the screen, and says when it cannot', () => {
  expect(after('half')).toBe('text');
  expect(after('hı🚀', '\x7f', '\x7f', '\x7f')).toBe('empty');
  expect(after('sent\r')).toBe('empty');
  expect(after('two\\\r', 'lines')).toBe('text');
  expect(after('\x1b[200~pasted\nlines\x1b[201~')).toBe('text');
  expect(after('/mod')).toBe('command');
  expect(after('!ls')).toBe('command');
  expect(after('!', '\x7f')).toBe('empty');
  expect(after('words', '\x03')).toBe('empty');
  // An earlier prompt, a search and the transcript view: not followed until Ctrl+C or the next prompt.
  for (const key of ['\x1b[A', '\x12', '\x0f']) {
    expect(after(key)).toBe('unknown');
    expect(after(key, '\x03')).toBe('empty');
  }
  expect(after('\x0f', '\x0f')).toBe('empty');
  // A draft put away, and a second one: the CLI keeps only one.
  expect(after('one', '\x13')).toBe('empty');
  expect(after('one', '\x13', 'two')).toBe('unknown');
  expect(after('one', '\x13', '\x13')).toBe('text');
});

test('the mouse, the terminal and keys for an open menu are no typing', () => {
  let menu = false;
  const line = new InputLine(() => menu, () => 5);
  line.push('\x1b[<64;10;5M\x1b[I\x1b[?1;2c\x1b[12;1R\x1b]11;rgb:0000/0000/0000\x07');
  expect([line.state, line.lastKey]).toEqual(['empty', 0]);
  menu = true;
  line.push('\x1b[B2\r');
  expect([line.state, line.lastKey]).toEqual(['empty', 5]);
});
