import { expect, test } from 'vitest';
import { InputLine } from './claude-line.js';

const after = (...keys: string[]) => {
  const line = new InputLine(() => null, () => 80);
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
  expect(after('one', '\x13', 'two\r')).toBe('text'); // the CLI brings it back after a prompt
});

test('a line it cannot prove empty is unknown, until Ctrl+C or a sign that the CLI took it', () => {
  // A suggestion taken, an image, an undo, what was cut pasted back, and keys nobody has looked at.
  for (const keys of [['\t'], ['\x1b[C'], ['\x16'], ['\x1b[200~\x1b[201~'], ['\x1f'], ['short', '\x15', '\x19'], ['\x1b[97;9u'], ['\x1bp']]) expect([keys, after(...keys)]).toEqual([keys, 'unknown']);
  // Deleted from the middle, or more or less at once than was followed; an Enter that only picks a file or a command.
  for (const keys of [['ab', '\x1b[D', '\x7f', '\x7f'], ['foo-bar', '\x17'], ['\x1b[200~a\tb\x1b[201~', '\x7f', '\x7f', '\x7f'], ['one\ntwo', '\x15'], ['see @sr', '\r'], ['/mod', '\r']]) expect([keys, after(...keys)]).toEqual([keys, 'unknown']);
  expect(after('\t', '\x03')).toBe('empty');
  // Moving in an empty line, scrolling, the mode and Esc leave it as it is.
  expect(after('\x1b[D', '\x01', '\x1b[5~', '\x1b[6~', '\x1b[Z', '\x1b')).toBe('empty');
  expect(after('words', '\x1b[D', '\x1b[5~')).toBe('text');
});

test('knows the keys as newer terminals send them, also with Caps Lock or a key let go', () => {
  expect(after('\x1b[27u', '\x1b[27;1:3u')).toBe('empty');
  for (const ctrlC of ['\x1b[99;5u', '\x1b[99;69u', '\x1b[99;5:1u', '\x1b[1089::99;5u', '\x1b[27;5;99~']) expect([ctrlC, after('words', '\x1b[A', ctrlC)]).toEqual([ctrlC, 'empty']);
  expect(after('one', '\x1b[13;2u', 'two')).toBe('text');
  expect(after('ab', '\x1b[127u', '\x1b[127;1:2u', '\x1b[127;1:3u')).toBe('empty');
  expect(after('sent', '\x1b[13u')).toBe('empty');
  expect(after('short', '\x1b[117;5u')).toBe('empty');
  expect(after('words', '\x1b[1;1:3A')).toBe('text'); // let go: it did nothing
});

test('knows what a Ctrl+C, a menu and an Enter did', () => {
  let mode: 'menu' | 'busy' | null = 'busy';
  let now = 0;
  const line = new InputLine(() => mode, () => 80, () => now);
  line.push('draft\x03');
  expect(line.state).toBe('text'); // it ended the turn, not the draft
  mode = null;
  line.push('\x03/cost\r');
  mode = 'menu';
  line.push('\x1b');
  expect(line.state).toBe('empty');
  mode = null;
  line.push('/rewind\r');
  mode = 'menu';
  line.push('\r\r');
  expect(line.state).toBe('unknown'); // an earlier prompt may stand there
  // An Enter on a command speaks for no other prompt. Any other speaks for one, and only for a while.
  expect([line.entered('words'), line.entered('/cost'), line.entered('/cost')]).toEqual([false, true, false]);
  mode = null;
  line.push('\x03late\r');
  now = 20_000;
  expect(line.entered('late')).toBe(false);
});

test('two Esc count as one double press only where the CLI takes them as one', () => {
  let mode: 'menu' | 'busy' | null = null;
  let now = 0;
  let line = new InputLine(() => mode, () => 80, () => now);
  const esc = (as: typeof mode, gap: number) => ((mode = as), (now += gap), line.push('\x1b'));
  const enter = () => ((mode = 'menu'), line.push('\r'), (mode = null), line.state);
  const fresh = () => ((now += 60_000), (line = new InputLine(() => mode, () => 80, () => now)));

  // Each ended a turn or closed a menu, however close together: nothing stands in the line.
  for (const as of ['busy', 'menu'] as const) {
    fresh();
    esc(as, 0);
    esc(null, 200);
    expect([line.state, enter()]).toEqual(['empty', 'empty']);
  }
  // The rewind menu: closed, it leaves nothing. Only an Enter in it brings a prompt back, also after three Esc in a turn.
  for (const presses of [[null, null], ['busy', 'busy', null], ['busy', null, null]] as const) {
    fresh();
    for (const as of presses) esc(as, 200);
    expect(line.state).toBe('empty');
    esc('menu', 900);
    expect([line.state, enter()]).toEqual(['empty', 'empty']);
    fresh();
    for (const as of presses) esc(as, 200);
    expect(enter()).toBe('unknown');
  }
  // A draft goes with a double press. Near the CLI's limit it cannot be known.
  for (const [gap, state] of [[200, 'empty'], [900, 'unknown'], [2_000, 'text']] as const) {
    fresh();
    mode = null;
    line.push('draft');
    esc(null, 0);
    esc(null, gap);
    expect([gap, line.state]).toEqual([gap, state]);
  }
});

test('the mouse, the terminal and keys for an open menu are no typing', () => {
  let menu = false;
  const line = new InputLine(() => (menu ? 'menu' : null), () => 80, () => 5);
  line.push('\x1b[<64;10;5M\x1b[I\x1b[?1;2c\x1b[12;1R\x1b]11;rgb:0000/0000/0000\x07');
  expect([line.state, line.lastKey]).toEqual(['empty', 0]);
  menu = true;
  line.push('\x1b[B2\r');
  expect([line.state, line.lastKey]).toEqual(['empty', 5]);
});
