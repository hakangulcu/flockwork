import { expect, it } from 'vitest';
import type { TranscriptItem } from '../../shared/protocol';
import { beside, takeLive } from './live';

const live = (kind: 'assistant_text' | 'thinking' | 'shell', text: string) => takeLive({ type: 'live', live: { chatId: 'c', kind, text } });
const item = (i: TranscriptItem) => takeLive({ type: 'transcript', event: { chatId: 'c', seq: 1, at: '', item: i } });

it('holds the text that is being written until its finished text comes, and leaves the other kinds alone', () => {
  live('thinking', 'Hm');
  live('assistant_text', 'Hel');
  live('assistant_text', 'Hello');
  live('shell', 'ok 1');
  expect(beside('c').live).toEqual({ thinking: 'Hm', assistant_text: 'Hello', shell: 'ok 1' });
  item({ type: 'thinking', text: 'Hm.' });
  item({ type: 'assistant_text', text: 'Hello.' });
  expect(beside('c').live).toEqual({ thinking: '', assistant_text: '', shell: 'ok 1' });
  item({ type: 'shell_end', id: 'x', exitCode: 0, ended: null, text: 'ok 1' });
  expect(beside('c').live.shell).toBe('');
});

it('puts a text together from its pieces, and never shows a wrong or doubled letter when some are lost, late or come twice', () => {
  const piece = (nr: number, from: number, text: string) => takeLive({ type: 'live', live: { chatId: 'c', kind: 'assistant_text', nr, from, text } });
  const shown = () => beside('c').live.assistant_text;
  const texts = ['', 'abcdefghij', 'klmnopqrst', 'uvwxyz'];
  // By turns: whole at first, cut in twos, in an order of its own each time.
  const pieces = [1, 2, 3].flatMap((nr) => [0, 2, 4, 6, 8].map((from) => [nr, from, texts[nr]!.slice(from, from + 2)] as const)).filter(([, , t]) => t);
  let seed = 7;
  const dice = (n: number) => (seed = (seed * 48_271) % 2_147_483_647) % n;
  for (let round = 0; round < 300; round++) {
    takeLive({ type: 'snapshot', state: {} as never });
    const come = pieces.flatMap((p) => (dice(4) === 0 ? [] : dice(4) === 0 ? [p, p] : [p]));
    for (let i = 0; i < come.length; i++) if (dice(3) === 0) come.splice(dice(come.length), 0, ...come.splice(i, 1));
    let newest = 0;
    for (const [nr, from, text] of come) {
      piece(nr, from, text);
      newest = Math.max(newest, nr);
      expect(texts[newest]!.startsWith(shown() ?? '')).toBe(true);
    }
    piece(newest, 0, texts[newest]!); // all of it, as the engine sends it when asked
    expect(shown()).toBe(texts[newest]);
  }

  // It asks for the text once, and a piece that comes after the finished text shows nothing.
  takeLive({ type: 'snapshot', state: {} as never });
  expect([piece(4, 0, 'ab'), piece(4, 4, 'ef'), piece(4, 6, 'gh'), piece(4, 0, 'abcdefgh'), piece(4, 8, 'i')]).toEqual([null, 'c', null, null, null]);
  expect(shown()).toBe('abcdefghi');
  item({ type: 'assistant_text', text: 'abcdefghij' });
  piece(4, 9, 'j');
  expect(shown()).toBe('');
});
