// What the load test (docs/load-test.md) found, each in a run of its own.
import { afterEach, describe, expect, it } from 'vitest';
import { gate, startHarness, type Harness } from './harness.js';

let h: Harness;
afterEach(async () => {
  await h?.close();
});

describe('a chat that waits for a late answer', () => {
  it.each([false, true])('works while it does something else, and waits again after it (moved to another account first: %s)', async (moved) => {
    h = await startHarness({ askWaitMs: 50 });
    await h.setup({ Asker: 'Claude Work', Slow: 'Claude Personal' });
    const answer = gate();
    const work = gate();
    h.scripts.set('Slow', async () => (await answer.promise, 'the slow answer'));
    h.scripts.set('Asker', async (p, ctx) => {
      if (p === 'go') return (await ctx.call('ask', { chat: 'Slow', message: 'take your time' })).text;
      if (p.includes('now this')) await work.promise;
      return 'done';
    });
    const chatId = h.chat('Asker').id;
    await h.cmd({ type: 'send', chatId, text: 'go' });
    await h.waitFor(() => h.chat('Asker').state === 'waiting_for_chat' && h.turns.find((t) => t.chat === 'Asker')?.result, 'Asker waits');
    if (moved) await h.cmd({ type: 'move_chat_account', chatId, accountId: h.account('Claude Personal').id });
    await h.cmd({ type: 'send', chatId, text: 'now this' });
    await h.waitFor(() => h.turns.filter((t) => t.chat === 'Asker').length === 2, 'its second turn');
    await h.waitFor(() => h.chat('Asker').state === 'working', 'it works');
    expect(h.chat('Asker').waitingFor).toBeNull();

    work.open();
    await h.waitFor(() => h.chat('Asker').state === 'waiting_for_chat', 'it waits again');
    expect(h.chat('Asker').waitingFor).toBe(h.chat('Slow').id);
    answer.open();
    await h.waitFor(() => h.turns.filter((t) => t.chat === 'Asker').length === 3 && h.chat('Asker').state === 'finished_unread', 'it read the answer');
  });
});
