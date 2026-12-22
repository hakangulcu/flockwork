import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { WAITS_FOR_USER } from '../../shared/describe';
import type { AppState, Chat, EngineEvent, TranscriptItem } from '../../shared/protocol';
import { turns } from './turns';

// As the engine sends it: without `commands`, which the snapshot has.
const chat = (x: Partial<Chat> = {}) => ({ id: 'c', name: 'Search page', state: 'working', step: { text: 'Thinking', since: '1' }, card: { files: 1 }, ...x }) as unknown as Chat;
const news = (x: Partial<Chat>): EngineEvent => ({ type: 'chat', chat: chat(x) });
const line = (seq: number, item: TranscriptItem = { type: 'note', text: '' }): EngineEvent => ({ type: 'transcript', event: { chatId: 'c', seq, at: '1', item } });
const step = (text: string): Partial<Chat> => ({ step: { text, since: '2' } });

let got: EngineEvent[] = [];
let t: ReturnType<typeof turns>;
const start = (x: Partial<Chat> = {}) => {
  t = turns((e) => got.push(e));
  t.take({ type: 'snapshot', state: { chats: [{ ...chat(x), commands: [] }] } as unknown as AppState }, null);
  got = [];
};
const take = (...all: EngineEvent[]) => all.forEach((e) => t.take(e, null));
beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  t.stop();
  vi.useRealTimers();
});

test('the steps and lines of a chat that is not open come together, after a moment; those of the open one at once', () => {
  start();
  const quiet = [line(1), news(step('Reading a.ts')), line(2)];
  take(...quiet);
  expect(got).toEqual([]);
  vi.advanceTimersByTime(300);
  expect(got).toEqual(quiet);
  t.take(line(3), 'c');
  expect(got.at(-1)).toEqual(line(3));
});

test('a request comes at once, with all that came before it, also when the state came first', () => {
  start();
  const asks = { state: 'needs_permission' } as const;
  const request = line(2, { type: 'permission_request', requestId: 'r', tool: 'Bash', input: {} });
  const words = news({ ...asks, words: { seq: 2, asks: { id: 'r', text: 'Run rm x?', at: '1' } } });
  for (const all of [[line(1), news(asks)], [request], [words]]) {
    got = [];
    take(...all);
    expect(got).toEqual(all);
  }
});

test('a chat outside the app that begins to wait for him comes at once, and so does what it waits with', () => {
  start({ found: 'terminal' });
  const waits = news({ found: 'terminal', ...step(WAITS_FOR_USER) });
  const what = news({ found: 'terminal', ...step(WAITS_FOR_USER), words: { seq: 1, calls: [{ id: '1', text: 'npm publish' }] } });
  take(waits, what);
  expect(got).toEqual([waits, what]);
});

test('a state that comes back before the window was drawn does not wait', () => {
  start({ state: 'asked_you' });
  const all = [news({ state: 'working' }), news({ state: 'asked_you' })];
  take(...all);
  expect(got).toEqual(all);
});
