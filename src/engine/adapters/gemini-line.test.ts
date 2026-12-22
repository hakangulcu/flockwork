import { expect, test } from 'vitest';
import { AgyLine } from './gemini-line.js';

let mode: 'question' | 'menu' | 'busy' | null = null;
let now = 0;
const typed = (...keys: string[]) => {
  now = 0;
  const line = new AgyLine(() => mode, () => now);
  for (const k of keys) {
    line.push(k);
    now += 2_000; // no two Esc are a double press
  }
  return line;
};
const after = (...keys: string[]) => typed(...keys).state;

test('knows when the line is empty, and never takes a line for empty that may not be', () => {
  expect(after('half')).toBe('text');
  expect(after('half', '\x1b', '\x03')).toBe('text'); // neither clears it
  expect(after('hı🚀', '\x7f', '\x7f', '\x7f')).toBe('empty');
  expect(after('half', '\x15')).toBe('empty');
  expect(after('half', '\x1b[D', '\x15')).toBe('text'); // the last sign is still there
  expect(after('half', '\x1b[D', '\x05', '\x15')).toBe('empty');
  expect(after('\x1b[200~two\nrows\x1b[201~', '\x15')).toBe('text');
  expect(after('\x1b[200~two\nrows\x1b[201~', '\x15\x15\x15')).toBe('empty');
  expect(after('sent\r')).toBe('empty');
  expect(after('two\\\r', 'rows')).toBe('text');
  expect(after('!ls\r')).toBe('empty');
  expect(after('!', '\x1b')).toBe('empty');
  // An earlier prompt, a search: until the user sends it or holds Ctrl+U.
  for (const key of ['\x1b[A', '\x12']) {
    expect(after(key)).toBe('unknown');
    expect(after(key, '\x15\x15\x15')).toBe('unknown');
    expect(after(key, '\x15'.repeat(21))).toBe('empty');
  }
  expect(after('\x1b[A', '\x1b[27u', '\x1b[1;129F', '\x1b[117;5u'.repeat(21))).toBe('empty'); // as newer terminals send them, here with Num Lock
  expect(after('\x1b[I\x1b[12;40R\x1b[<0;3;4M')).toBe('empty'); // the terminal itself
});

test('a command may have opened a menu: Esc closes it, and two Esc at once open another', () => {
  expect(after('/usage\r')).toBe('menu');
  expect(after('/usage\r', '\x1b')).toBe('empty');
  expect(after('/usage\r', '\x1b\x1b')).toBe('menu');
  expect(after('/usage\r', '\x1b\x1b', '\x1b')).toBe('empty');
  expect(after('\x1b\x1b')).toBe('menu');
  expect(after('\x1b\x1b', '\r')).toBe('unknown'); // an earlier prompt stands in the line now
  expect(after('/resume\r', 'name', '\r', '\x1b')).toBe('unknown');
  const model = typed('/model\r', '\x1b[B', '\r');
  model.ran();
  expect(model.state).toBe('empty');
});

test('an Enter of the user counts once as the user\'s word: at once, or when the turn that it waits for has ended', () => {
  const line = typed('one\r');
  expect([line.entered('words'), line.entered('words')]).toEqual([true, false]);
  line.push('\r'); // nothing in it
  expect(line.entered('words')).toBe(false);
  line.push('late\r');
  now += 11_000;
  expect(line.entered('words')).toBe(false);
  line.push('/usage\r\x1b'); // it sends no prompt, as some others do
  expect([line.entered('words'), line.entered('/usage')]).toEqual([false, true]);

  mode = 'busy';
  line.push('queued\r');
  now += 60_000;
  line.turnEnded(false);
  expect([line.entered('words'), line.state]).toEqual([true, 'empty']);
  line.push('queued\r');
  line.turnEnded(true); // agy puts it back into the line
  expect([line.entered('words'), line.state]).toEqual([false, 'unknown']);
  mode = null;

  const recalled = typed('\x1b[A', '\r', 'next');
  expect([recalled.state, recalled.entered('words'), recalled.state]).toEqual(['unknown', true, 'text']);
});

test('what answers a question of agy\'s goes to it; a question that a command only printed hides no text', () => {
  mode = 'question';
  expect(after('my own words\r')).toBe('empty');
  mode = 'menu';
  const line = typed('\x1b[B', '1', '\r');
  expect([line.state, line.entered('words')]).toEqual(['empty', false]);
  expect(after('half a text')).toBe('unknown');
  mode = null;
});
