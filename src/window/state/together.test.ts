import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { EngineEvent } from '../../shared/protocol';
import { EVERY_MS, together } from './together';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const said = (n: number): EngineEvent => ({ type: 'live', live: { chatId: 'c', kind: 'assistant_text', text: String(n) } });

it('takes a lone event at once, many of them together and in order, and all that came before a reply with it', () => {
  const taken: string[][] = [];
  const news = together((events) => taken.push(events.map((e) => (e.type === 'live' ? e.live.text : e.type))));
  news.got(said(1));
  vi.advanceTimersByTime(1);
  expect(taken).toEqual([['1']]);
  for (let n = 2; n < 100; n++) news.got(said(n));
  vi.advanceTimersByTime(EVERY_MS);
  expect(taken).toHaveLength(2);
  expect(taken[1]).toEqual(Array.from({ length: 98 }, (_, i) => String(i + 2)));
  news.got(said(100));
  news.got({ type: 'reply', id: 'w1', ok: true, data: null });
  expect(taken[2]).toEqual(['100', 'reply']);
  vi.advanceTimersByTime(EVERY_MS * 3);
  expect(taken).toHaveLength(3); // nothing more to take
});
