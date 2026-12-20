import { expect, it, vi } from 'vitest';
import { Keys } from './keys.js';

function reader() {
  const got: string[] = [];
  const keys = new Keys({ keys: (d) => got.push(d), focus: () => got.push('FOCUS'), leave: () => got.push('LEAVE') });
  return { got, keys, push: (s: string | Buffer) => keys.push(Buffer.from(s as string)) };
}

it('hands a paste and a sequence over whole, however the terminal cut them', () => {
  const { got, push } = reader();
  const sent = ['\x1b[200~one\r', 'two \x1c three\x1b[20', '1~x', '\x1b[', 'A'];
  for (const piece of sent) push(piece);
  const [half, rest] = [Buffer.from('ğ').subarray(0, 1), Buffer.from('ğ').subarray(1)];
  push(half);
  push(rest);
  expect(got).toEqual(['\x1b[200~one\rtwo \x1c three\x1b[201~x', '\x1b[A', 'ğ']);
});

it('passes a lone Esc on after a moment', () => {
  vi.useFakeTimers();
  const { got, push } = reader();
  push('\x1b');
  expect(got).toEqual([]);
  vi.advanceTimersByTime(50);
  expect(got).toEqual(['\x1b']);
  vi.useRealTimers();
});

it.each(['\x1c', '\x1b[92;5u', '\x1b[92;5:1u', '\x1b[27;5;92~'])('Ctrl+\\ as %j leaves, after what was typed before it', (key) => {
  const { got, push } = reader();
  push(`ab${key}`);
  expect(got).toEqual(['ab', 'LEAVE']);
});

it('tells the app about the focus, and the CLI only when it asked', () => {
  const { got, keys, push } = reader();
  push('\x1b[I\x1b[O');
  keys.wantsFocus = true;
  push('\x1b[O');
  expect(got).toEqual(['FOCUS', '\x1b[O']);
});
