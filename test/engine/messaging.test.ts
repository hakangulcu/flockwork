import { afterEach, describe, expect, it } from 'vitest';
import { gate, startHarness, type Harness } from './harness.js';

let h: Harness;
afterEach(async () => {
  await h?.close();
});

const resultOf = (name: string, n = 0) => () => h.turns.filter((t) => t.chat === name)[n]?.result;
const noneWaiting = () => h.engine.snapshot().chats.every((c) => c.state !== 'waiting_for_chat' && c.waitingFor === null);

describe('asks between chats', () => {
  it('a circle of two does not lock: the worker asks its waiting master', async () => {
    h = await startHarness();
    await h.setup({ Lead: 'Claude Work', Worker: 'Claude Personal' });
    h.scripts.set('Lead', async (_p, ctx) => {
      const first = await ctx.call('ask', { chat: 'Worker', message: 'How many rows were lost?' });
      expect(first.text).toContain('It needs this from you first');
      const final = await ctx.call('ask', { chat: 'Worker', message: 'channel became optional on 3 March' });
      return `Lead: ${final.text}`;
    });
    h.scripts.set('Worker', async (_p, ctx) => {
      const answer = await ctx.call('ask', { chat: 'Lead', message: 'Since when may channel be empty?' });
      return `37 rows; ${answer.text}`;
    });

    await h.cmd({ type: 'send', chatId: h.chat('Lead').id, text: 'go' });

    expect(await h.waitFor(resultOf('Lead'), 'Lead result')).toBe('Lead: 37 rows; channel became optional on 3 March');
    await h.waitFor(noneWaiting, 'no chat waiting');
    // The master's first ask became a ticket, but its answer already came back in the second call: no extra wake.
    await new Promise((r) => setTimeout(r, 50));
    expect(h.turns.filter((t) => t.chat === 'Lead')).toHaveLength(1);
    // Lead asks and Worker answers; Worker asks back and Lead answers: two round trips, one answer each.
    const state = h.engine.snapshot();
    expect(state.pairs.map((p) => p.roundTrips)).toEqual([2]);
    expect(state.messages.filter((m) => m.kind === 'answer').map((m) => m.text)).toEqual([
      'channel became optional on 3 March',
      '37 rows; channel became optional on 3 March',
    ]);
  });

  it('a circle is found when the asked chat has two asks open at once', async () => {
    h = await startHarness({ askWaitMs: 2_000 });
    await h.setup({ Lead: 'Claude Work', W1: 'Claude Personal', W2: 'Gemini' });
    const w2 = gate();
    h.scripts.set('Lead', async (_p, ctx) => {
      const p1 = ctx.call('ask', { chat: 'W1', message: 'part one' });
      const p2 = ctx.call('ask', { chat: 'W2', message: 'part two' });
      const first = await p1;
      expect(first.text).toContain('It needs this from you first');
      const one = await ctx.call('ask', { chat: 'W1', message: 'use 3 March' });
      return `${one.text} + ${(await p2).text}`;
    });
    h.scripts.set('W1', async (_p, ctx) => {
      const answer = await ctx.call('ask', { chat: 'Lead', message: 'which date?' });
      w2.open();
      return `W1 with ${answer.text}`;
    });
    h.scripts.set('W2', async () => {
      await w2.promise;
      return 'W2 done';
    });

    await h.cmd({ type: 'send', chatId: h.chat('Lead').id, text: 'go' });
    expect(await h.waitFor(resultOf('Lead'), 'Lead result')).toBe('W1 with use 3 March + W2 done');
  });

  it('a permission request shows while the chat waits on an ask, until it is answered', async () => {
    h = await startHarness();
    await h.setup({ Asker: 'Claude Work', Slow: 'Claude Personal' });
    const slow = gate();
    const asker = gate();
    h.scripts.set('Slow', async () => {
      await slow.promise;
      return 'slow answer';
    });
    h.scripts.set('Asker', async (_p, ctx) => {
      const answer = await ctx.call('ask', { chat: 'Slow', message: 'q' });
      await asker.promise;
      return answer.text;
    });
    await h.cmd({ type: 'send', chatId: h.chat('Asker').id, text: 'go' });
    await h.waitFor(() => h.chat('Asker').state === 'waiting_for_chat', 'Asker waiting');

    h.proc('Asker').emit({ type: 'state', state: 'needs_permission' });
    expect(h.chat('Asker').state).toBe('needs_permission');
    expect(h.events.some((e) => e.type === 'notify' && e.chatId === h.chat('Asker').id)).toBe(true);
    slow.open();
    await h.waitFor(() => h.chat('Slow').state === 'finished_unread', 'Slow answered');
    expect(h.chat('Asker').state).toBe('needs_permission');

    await h.cmd({ type: 'answer_permission', chatId: h.chat('Asker').id, requestId: 'r1', allow: true });
    expect(h.chat('Asker').state).toBe('working');
    asker.open();
  });

  it('a circle of three does not lock, and the ticket wakes the first asker later', async () => {
    h = await startHarness();
    await h.setup({ A: 'Claude Work', B: 'Claude Personal', C: 'Gemini' });
    h.scripts.set('A', async (p, ctx) => {
      if (p.startsWith('[Answer to your ask')) return 'A read the late answer';
      const first = await ctx.call('ask', { chat: 'B', message: 'q1' });
      expect(first.text).toContain('"C" has not finished');
      const final = await ctx.call('ask', { chat: 'C', message: 'the number is 42' });
      return `A: ${final.text}`;
    });
    h.scripts.set('B', async (_p, ctx) => `B: ${(await ctx.call('ask', { chat: 'C', message: 'q2' })).text}`);
    h.scripts.set('C', async (_p, ctx) => `C: ${(await ctx.call('ask', { chat: 'A', message: 'which number?' })).text}`);

    await h.cmd({ type: 'send', chatId: h.chat('A').id, text: 'go' });

    expect(await h.waitFor(resultOf('A'), 'A result')).toBe('A: C: the number is 42');
    expect(await h.waitFor(resultOf('B'), 'B result')).toBe('B: C: the number is 42');
    const late = await h.waitFor(() => h.turns.filter((t) => t.chat === 'A')[1], 'A woken by the ticket');
    expect(late.prompt).toContain('B: C: the number is 42');
    await h.waitFor(noneWaiting, 'no chat waiting');
    expect(h.engine.snapshot().pairs.map((p) => p.roundTrips)).toEqual([1, 1, 1]);
  });

  it('an ask to a busy chat waits for its turn to end, then returns its answer', async () => {
    h = await startHarness();
    await h.setup({ Asker: 'Claude Work', Busy: 'Claude Personal' });
    const hold = gate();
    h.scripts.set('Busy', async (p) => {
      if (p === 'long job') {
        await hold.promise;
        return 'long job done';
      }
      return `answer to: ${p.split('\n')[1]}`;
    });
    h.scripts.set('Asker', async (_p, ctx) => (await ctx.call('ask', { chat: 'Busy', message: 'what is the status?' })).text);

    await h.cmd({ type: 'send', chatId: h.chat('Busy').id, text: 'long job' });
    await h.cmd({ type: 'send', chatId: h.chat('Asker').id, text: 'go' });
    const ask = await h.waitFor(() => h.engine.snapshot().messages.find((m) => m.kind === 'ask'), 'ask message');
    expect(ask.status).toBe('queued');
    expect(h.chat('Asker').state).toBe('waiting_for_chat');

    hold.open();
    expect(await h.waitFor(resultOf('Asker'), 'Asker result')).toBe('answer to: what is the status?');
    expect(h.turns.filter((t) => t.chat === 'Busy').map((t) => t.prompt)).toEqual([
      'long job',
      '[From chat "Asker", project Demo, account Claude Work]\nwhat is the status?',
    ]);
    // The first turn's end is written before the queued ask starts the next turn.
    const items = await h.cmd<{ item: { type: string } }[]>({ type: 'get_transcript', chatId: h.chat('Busy').id, afterSeq: 0 });
    expect(items.map((e) => e.item.type)).toEqual(['user_text', 'turn_end', 'user_text', 'turn_end']);
  });

  it("the user's message during a turn goes in at once, not queued", async () => {
    h = await startHarness();
    await h.setup({ Busy: 'Claude Work' });
    const hold = gate();
    h.scripts.set('Busy', async () => {
      await hold.promise;
      return 'done';
    });
    await h.cmd({ type: 'send', chatId: h.chat('Busy').id, text: 'long job' });
    await h.waitFor(() => h.turns.length === 1, 'turn started');
    await h.cmd({ type: 'send', chatId: h.chat('Busy').id, text: 'also check the logs' });
    expect(h.proc('Busy').sentNow).toEqual(['also check the logs']);
    hold.open();
    await h.waitFor(resultOf('Busy'), 'Busy result');
    await new Promise((r) => setTimeout(r, 20));
    expect(h.turns).toHaveLength(1);
  });

  it('after the wait an ask returns a ticket and the answer wakes the asker once', async () => {
    h = await startHarness({ askWaitMs: 50 });
    await h.setup({ Asker: 'Claude Work', Slow: 'Claude Personal' });
    const hold = gate();
    h.scripts.set('Slow', async () => {
      await hold.promise;
      return 'the slow answer';
    });
    h.scripts.set('Asker', async (p, ctx) => {
      if (p !== 'go') return 'read it';
      return (await ctx.call('ask', { chat: 'Slow', message: 'take your time' })).text;
    });

    await h.cmd({ type: 'send', chatId: h.chat('Asker').id, text: 'go' });
    expect(await h.waitFor(resultOf('Asker'), 'ticket')).toMatch(/Ticket \w+/);
    expect(h.chat('Asker').waitingFor).toBeNull();

    hold.open();
    const wake = await h.waitFor(() => h.turns.filter((t) => t.chat === 'Asker')[1], 'wake');
    expect(wake.prompt).toContain('the slow answer');
    await new Promise((r) => setTimeout(r, 50));
    expect(h.turns.filter((t) => t.chat === 'Asker')).toHaveLength(2);
  });
});
