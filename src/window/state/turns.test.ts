import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { AppState, Chat, EngineEvent } from '../../shared/protocol';
import { canWait, turns } from './turns';

const chat = (x: Partial<Chat>) => ({ id: 'c', name: 'Search page', state: 'working', step: { text: 'Thinking', since: '1' }, card: { files: 1 }, ...x }) as unknown as Chat;
const app = { chats: [chat({})] } as AppState;
const line = (chatId: string, seq: number): EngineEvent => ({ type: 'transcript', event: { chatId, seq, at: '1', item: { type: 'note', text: '' } } });
const news = (x: Partial<Chat>): EngineEvent => ({ type: 'chat', chat: chat(x) });

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

test('what nobody waits for comes together; what he sees or must answer comes at once, after what came before it', () => {
  const got: EngineEvent[][] = [];
  let round: EngineEvent[] | null = null;
  const t = turns((e) => {
    if (!round) {
      got.push((round = []));
      queueMicrotask(() => (round = null));
    }
    round.push(e);
  });
  const take = (e: EngineEvent, open: string | null = null) => t.take(e, canWait(e, app, open));
  const quiet = [line('c', 1), news({ step: { text: 'Reading a.ts', since: '2' } }), line('c', 2)];
  quiet.forEach((e) => take(e));
  expect(got).toEqual([]);
  vi.advanceTimersByTime(300);
  expect(got).toEqual([quiet]);

  got.length = 0;
  round = null;
  const asks = news({ state: 'asked_you' });
  take(line('c', 3));
  take(asks);
  expect(got).toEqual([[line('c', 3), asks]]);

  round = null;
  take(line('c', 4), 'c'); // the chat is open
  expect(got[1]).toEqual([line('c', 4)]);
  t.stop();
});
