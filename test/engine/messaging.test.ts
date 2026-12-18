import { afterEach, describe, expect, it } from 'vitest';
import http from 'node:http';
import { Store } from '../../src/engine/store.js';
import type { TranscriptItem } from '../../src/shared/protocol.js';
import { gate, startHarness, type Harness, type TurnContext } from './harness.js';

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
      expect(first.text).toContain('needs this from you before it can answer your ask');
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
      expect(first.text).toContain('needs this from you before it can answer your ask');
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
    await h.waitFor(() => h.engine.snapshot().messages.find((m) => m.kind === 'answer'), 'Slow answered');
    expect(h.chat('Asker').state).toBe('needs_permission');

    await h.cmd({ type: 'answer_permission', chatId: h.chat('Asker').id, requestId: 'r1', allow: true });
    expect(h.chat('Asker').state).toBe('working');
    asker.open();
  });

  it('a circle of three does not lock, and the first asker gets its own answer back, not the middle step', async () => {
    h = await startHarness();
    await h.setup({ A: 'Claude Work', B: 'Claude Personal', C: 'Gemini' });
    h.scripts.set('A', async (p, ctx) => {
      if (p.startsWith('[Answer to your ask')) return 'A read the late answer';
      const first = await ctx.call('ask', { chat: 'B', message: 'q1' });
      // C (not B, whom A asked) needs it; A's answering ask brings back the answer to A's own ask.
      expect(first.text).toMatch(/^"C" needs this from you before your ask to "B" can be answered:\nwhich number\?\n/);
      expect(first.text).toContain('Answer with ask(chat: "C", message: ...): that call then returns the answer to your ask to "B".');
      const final = await ctx.call('ask', { chat: 'C', message: 'the number is 42' });
      return `A: ${final.text}`;
    });
    h.scripts.set('B', async (_p, ctx) => `B: ${(await ctx.call('ask', { chat: 'C', message: 'q2' })).text}`);
    h.scripts.set('C', async (_p, ctx) => `C: ${(await ctx.call('ask', { chat: 'A', message: 'which number?' })).text}`);

    await h.cmd({ type: 'send', chatId: h.chat('A').id, text: 'go' });

    // A's answering call waits again on its own ask to B: it returns B's answer, so A ends one turn with the real answer.
    expect(await h.waitFor(resultOf('A'), 'A result')).toBe('A: B: C: the number is 42');
    expect(await h.waitFor(resultOf('B'), 'B result')).toBe('B: C: the number is 42');
    await h.waitFor(noneWaiting, 'no chat waiting');
    await new Promise((r) => setTimeout(r, 50));
    expect(h.turns.filter((t) => t.chat === 'A')).toHaveLength(1);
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
    // A command waits for the turn's end and runs as its own turn: it shows queued, never delivered first. Its output
    // is no news worth a Mac notification.
    await h.cmd({ type: 'send', chatId: h.chat('Busy').id, text: '/context' });
    hold.open();
    await h.waitFor(resultOf('Busy'), 'Busy result');
    await h.waitFor(resultOf('Busy', 1), 'command turn');
    await new Promise((r) => setTimeout(r, 20));
    expect(h.turns.map((t) => t.prompt)).toEqual(['long job', '/context']);
    const statuses = h.events.flatMap((e) => (e.type === 'message' && e.message.text === '/context' ? [e.message.status] : []));
    expect(statuses).toEqual(['queued', 'delivered']);
    expect(h.events.filter((e) => e.type === 'notify').map((e) => e.type === 'notify' && e.body)).toEqual(['done']);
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
    // Its turn ended on the ticket: it waits for Slow, it has not finished, and the user hears nothing yet.
    await h.waitFor(() => h.chat('Asker').state === 'waiting_for_chat', 'Asker waits after its turn');
    expect(h.chat('Asker').waitingFor).toBe(h.chat('Slow').id);
    const finished = () => h.events.filter((e) => e.type === 'notify' && e.title === 'Asker finished');
    expect(finished()).toEqual([]);

    hold.open();
    const wake = await h.waitFor(() => h.turns.filter((t) => t.chat === 'Asker')[1], 'wake');
    expect(wake.prompt).toContain('the slow answer');
    await h.waitFor(() => h.chat('Asker').state === 'finished_unread', 'Asker finished');
    await new Promise((r) => setTimeout(r, 50));
    expect(h.turns.filter((t) => t.chat === 'Asker')).toHaveLength(2);
    expect(finished()).toHaveLength(1);
  });
  it("a Gemini chat's ask returns its ticket before agy's 3-minute tool limit; a Claude chat's ask waits on", async () => {
    h = await startHarness({ askWaitMs: 5_000, geminiAskWaitMs: 50 });
    await h.setup({ Gem: 'Gemini', Work: 'Claude Work', Slow: 'Claude Personal' });
    const hold = gate();
    h.scripts.set('Slow', async (p) => {
      await hold.promise;
      return `answer to ${p.split('\n').at(-1)}`;
    });
    for (const name of ['Gem', 'Work']) {
      h.scripts.set(name, async (p, ctx) => (p === 'go' ? (await ctx.call('ask', { chat: 'Slow', message: name })).text : 'read it'));
      await h.cmd({ type: 'send', chatId: h.chat(name).id, text: 'go' });
    }
    expect(await h.waitFor(resultOf('Gem'), 'Gemini ticket')).toMatch(/Ticket \w+/);
    expect(h.chat('Work').waitingFor).toBe(h.chat('Slow').id);
    hold.open();
    expect(await h.waitFor(resultOf('Work'), 'Work answered')).toBe('answer to Work');
  });

  it('a tell to the asker from the turn that answers its ask is dropped: no extra turn for the asker', async () => {
    h = await startHarness();
    await h.setup({ Asker: 'Claude Work', Helper: 'Claude Personal' });
    let told = '';
    h.scripts.set('Helper', async (_p, ctx) => {
      told = (await ctx.call('tell', { chat: 'Asker', message: 'the answer is 42' })).text;
      return 'the answer is 42';
    });
    h.scripts.set('Asker', async (p, ctx) => (p === 'go' ? (await ctx.call('ask', { chat: 'Helper', message: 'what is it?' })).text : 'read it'));

    await h.cmd({ type: 'send', chatId: h.chat('Asker').id, text: 'go' });
    expect(await h.waitFor(resultOf('Asker'), 'Asker answered')).toBe('the answer is 42');
    expect(told).toMatch(/^Not sent: "Asker" asked you/);
    await new Promise((r) => setTimeout(r, 50));
    expect(h.turns.filter((t) => t.chat === 'Asker')).toHaveLength(1);
    expect(h.engine.snapshot().messages.find((m) => m.kind === 'tell')).toMatchObject({ status: 'failed', reason: 'test', statusReason: expect.stringMatching(/^Not delivered/) });
  });

  it('a dropped tell is delivered after all when the turn that should answer the ask crashes', async () => {
    h = await startHarness();
    await h.setup({ Asker: 'Claude Work', Helper: 'Claude Personal' });
    h.scripts.set('Helper', async (_p, ctx) => {
      await ctx.call('tell', { chat: 'Asker', message: 'the answer is 42' });
      ctx.emit({ type: 'exit', code: 1, error: 'boom' });
      return new Promise<string>(() => {});
    });
    h.scripts.set('Asker', async (p, ctx) => (p === 'go' ? (await ctx.call('ask', { chat: 'Helper', message: 'what is it?' })).text : p));

    await h.cmd({ type: 'send', chatId: h.chat('Asker').id, text: 'go' });
    const told = await h.waitFor(() => h.turns.find((t) => t.chat === 'Asker' && t.prompt.includes('the answer is 42')), 'the tell reached Asker');
    expect(told.prompt).toContain('the answer is 42');
    expect(h.engine.snapshot().messages.find((m) => m.kind === 'tell')).toMatchObject({ status: 'delivered' });
  });

  it("a Claude chat's waiting ask reports progress, so a CLI that ends silent calls gets the answer in the call", async () => {
    h = await startHarness({ askProgressMs: 30 });
    await h.setup({ Asker: 'Claude Work', Slow: 'Claude Personal' });
    h.scripts.set('Slow', async () => {
      await new Promise((r) => setTimeout(r, 700));
      return 'the slow answer';
    });
    h.scripts.set('Asker', async (_p, ctx) => (await ctx.call('ask', { chat: 'Slow', message: 'take your time' }, { idleMs: 250 })).text);

    await h.cmd({ type: 'send', chatId: h.chat('Asker').id, text: 'go' });
    const turn = await h.waitFor(() => h.turns.find((t) => t.chat === 'Asker' && (t.result !== null || t.error)), "the asker's turn");
    expect(turn.result).toBe('the slow answer');
  });

  // The CLI gives up on a call (it sends a cancel and keeps the connection), or the connection closes: either way the
  // engine marks the call gone while the asker's turn goes on, and the answer wakes the asker as a message, once.
  it.each(['cancel', 'closed connection'])('an ask whose call is gone (%s) answers the asker as a message, once', async (how) => {
    h = await startHarness();
    await h.setup({ Asker: 'Claude Work', Slow: 'Claude Personal' });
    const hold = gate();
    h.scripts.set('Slow', async () => {
      await hold.promise;
      return 'the slow answer';
    });
    h.scripts.set('Asker', async (p, ctx) => {
      if (p !== 'go') return 'read it';
      if (how === 'cancel') {
        const gone = await ctx.call('ask', { chat: 'Slow', message: 'take your time' }, { idleMs: 100 }).catch((e: unknown) => String(e));
        expect(gone).toMatch(/timed out/);
      } else {
        // A raw tools/call whose socket closes before the answer.
        const { url, headers } = h.proc('Asker').options.mcp;
        const req = http.request(url, { method: 'POST', headers: { ...headers, 'content-type': 'application/json', accept: 'application/json, text/event-stream' } });
        req.on('error', () => {});
        req.end(JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'ask', arguments: { chat: 'Slow', message: 'take your time', reason: 'test' } } }));
        await h.waitFor(() => h.chat('Asker').waitingFor, 'Asker waiting');
        req.destroy();
      }
      await h.waitFor(() => h.chat('Asker').waitingFor === null, 'the call is gone, in the turn');
      return 'went on without it';
    });

    await h.cmd({ type: 'send', chatId: h.chat('Asker').id, text: 'go' });
    expect(await h.waitFor(resultOf('Asker'), 'Asker went on')).toBe('went on without it');
    hold.open();
    const wake = await h.waitFor(() => h.turns.filter((t) => t.chat === 'Asker')[1], 'wake');
    expect(wake.prompt).toContain('the slow answer');
    await new Promise((r) => setTimeout(r, 50));
    expect(h.turns.filter((t) => t.chat === 'Asker')).toHaveLength(2);
  });
});

describe('hand over master', () => {
  it('tells the new master its team, the old master to stop directing it, and the child its new master; answers follow', async () => {
    h = await startHarness();
    const { projectId } = await h.setup({ Old: 'Claude Work', Heir: 'Claude Personal' });
    const hold = gate();
    h.scripts.set('Kid', async () => {
      await hold.promise;
      return 'kid result';
    });
    const job = 'Step 1: Kid adds the docstring. Step 2, after step 1: Kid documents timer.py.';
    const next = 'Next: Kid also adds a test.';
    h.scripts.set('Old', async (p, ctx) => {
      // The job's own turn forms the team; the user's next message puts it to work.
      if (p === job) return (await ctx.call('open_chat', { name: 'Kid', account: 'Claude Work', purpose: 'does the steps', reason: 'the job' })).text;
      if (p !== next) return 'read it';
      ctx.emit({ type: 'item', item: { type: 'assistant_text', text: 'Step 1 goes to Kid first.' } });
      return (await ctx.call('ask', { chat: 'Kid', message: 'do the job' })).text;
    });
    for (const [n, text] of ['earlier small talk', job].entries()) {
      await h.cmd({ type: 'send', chatId: h.chat('Old').id, text });
      await h.waitFor(resultOf('Old', n), `Old's turn ${n}`);
    }
    await h.cmd({ type: 'send', chatId: h.chat('Old').id, text: next });
    await h.waitFor(() => h.chat('Old').waitingFor === h.chat('Kid').id, 'Old waits on Kid');

    // Only chats in the same place can take over: here, shared chats.
    const { id: taskId } = await h.cmd<{ id: string }>({ type: 'create_task', projectId, name: 'elsewhere' });
    await h.cmd({ type: 'open_chat', projectId, taskId, parentId: null, name: 'InTask', accountId: h.account('Claude Work').id, model: 'sonnet', effort: null, permissionMode: 'auto', firstMessage: null });
    await expect(h.cmd({ type: 'hand_over_master', fromChatId: h.chat('Old').id, toChatId: h.chat('InTask').id })).rejects.toThrow(/same place/);
    // Nor a chat that does not run: a stopped heir would read nothing.
    await h.cmd({ type: 'open_chat', projectId, taskId: null, parentId: null, name: 'Gone', accountId: h.account('Claude Work').id, model: 'sonnet', effort: null, permissionMode: 'auto', firstMessage: null });
    await h.cmd({ type: 'stop_chat', chatId: h.chat('Gone').id });
    await expect(h.cmd({ type: 'hand_over_master', fromChatId: h.chat('Old').id, toChatId: h.chat('Gone').id })).rejects.toThrow(/is stopped/);

    await h.cmd({ type: 'hand_over_master', fromChatId: h.chat('Old').id, toChatId: h.chat('Heir').id });
    expect(h.chat('Kid').parentId).toBe(h.chat('Heir').id);
    // The old master, mid-turn, reads it at once; its waiting ask ends and its answer goes to the new master.
    expect(h.proc('Old').sentNow.join()).toContain('You no longer manage "Kid"');
    expect(await h.waitFor(resultOf('Old', 2), 'Old call ended')).toContain('the answer of "Kid" goes to "Heir"');
    const notes = h.engine.snapshot().messages.filter((m) => m.kind === 'note');
    // Kid is mid-turn too: it reads its new master at once, so its report goes to the heir, not the old master.
    expect(notes.find((m) => m.to === h.chat('Kid').id)).toMatchObject({ status: 'delivered', text: expect.stringContaining('"Heir" manages you now') });
    expect(h.proc('Kid').sentNow.join()).toContain('"Heir" manages you now');

    hold.open();
    const wake = await h.waitFor(() => h.turns.find((t) => t.chat === 'Heir'), 'Heir woken by the answer');
    expect(wake.prompt).toMatch(/You now manage these chats.*\n- "Kid" \(Claude Work, shared, .*last asked: "do the job"; open ask "do the job"/);
    // The job itself moves too: what the user asked the old master, its last words, and where to go on from.
    expect(wake.prompt).toContain(`The user asked "Old":\n- ${JSON.stringify(job)}\n- ${JSON.stringify(next)}\n`);
    expect(wake.prompt).not.toContain('earlier small talk');
    expect(wake.prompt).toContain('Its last report: "Step 1 goes to Kid first."');
    expect(wake.prompt).toContain('Continue the job from here.');
    expect(wake.prompt).toContain('kid result');
    await new Promise((r) => setTimeout(r, 50));
    expect(h.turns.filter((t) => t.chat === 'Old')).toHaveLength(3);
  });
});

describe('permission requests', () => {
  it('a chat with two open requests needs permission until the last one is answered', async () => {
    h = await startHarness();
    await h.setup({ Chat: 'Claude Work' });
    const hold = gate();
    h.scripts.set('Chat', async () => {
      await hold.promise;
      return 'done';
    });
    await h.cmd({ type: 'send', chatId: h.chat('Chat').id, text: 'go' });
    for (const requestId of ['r1', 'r2']) {
      h.proc('Chat').emit({ type: 'item', item: { type: 'permission_request', requestId, tool: 'Bash', input: {} } });
      h.proc('Chat').emit({ type: 'state', state: 'needs_permission' });
    }
    await h.cmd({ type: 'answer_permission', chatId: h.chat('Chat').id, requestId: 'r1', allow: true });
    expect(h.chat('Chat').state).toBe('needs_permission');
    await h.cmd({ type: 'answer_permission', chatId: h.chat('Chat').id, requestId: 'r2', allow: false });
    expect(h.chat('Chat').state).toBe('working');
    hold.open();
  });

  it('a question to the user shows as asked_you with a notification, and the answer goes back to the chat', async () => {
    h = await startHarness();
    await h.setup({ Chat: 'Claude Work' });
    const hold = gate();
    h.scripts.set('Chat', async () => {
      await hold.promise;
      return 'done';
    });
    await h.cmd({ type: 'send', chatId: h.chat('Chat').id, text: 'go' });
    const questions = [{ question: 'Which file first?', header: 'File', options: [{ label: 'a.ts', description: '' }, { label: 'b.ts', description: '' }], multiSelect: false }];
    h.proc('Chat').emit({ type: 'item', item: { type: 'question', requestId: 'q1', questions } });
    // The CLI goes on reporting work while it waits; the chat still waits for the user.
    h.proc('Chat').emit({ type: 'state', state: 'working' });
    expect(h.chat('Chat').state).toBe('asked_you');
    expect(h.events).toContainEqual({ type: 'notify', chatId: h.chat('Chat').id, title: 'Chat asked you', body: 'Which file first?' });

    await h.cmd({ type: 'answer_question', chatId: h.chat('Chat').id, requestId: 'q1', answers: { 'Which file first?': 'b.ts' } });
    expect(h.proc('Chat').answers).toEqual([{ requestId: 'q1', answers: { 'Which file first?': 'b.ts' } }]);
    expect(h.chat('Chat').state).toBe('working');
    await expect(h.cmd({ type: 'answer_question', chatId: h.chat('Chat').id, requestId: 'q1', answers: {} })).rejects.toThrow('not open');

    // A permission and a question at once: once the permission is answered, the chat still asks the user.
    h.proc('Chat').emit({ type: 'item', item: { type: 'permission_request', requestId: 'p2', tool: 'Bash', input: {} } });
    h.proc('Chat').emit({ type: 'item', item: { type: 'question', requestId: 'q2', questions } });
    expect(h.chat('Chat').state).toBe('needs_permission');
    await h.cmd({ type: 'answer_permission', chatId: h.chat('Chat').id, requestId: 'p2', allow: true });
    expect(h.chat('Chat').state).toBe('asked_you');
    // Text the user writes while a question is open answers it in their own words, instead of being a new message.
    await h.cmd({ type: 'send', chatId: h.chat('Chat').id, text: 'c.ts, then a.ts' });
    expect(h.proc('Chat').answers.at(-1)).toEqual({ requestId: 'q2', answers: { 'Which file first?': 'c.ts, then a.ts' } });
    expect(h.proc('Chat').sentNow).toEqual([]);
    expect(h.chat('Chat').state).toBe('working');
    // A question the adapter could not read can be skipped, so the CLI never waits forever.
    h.proc('Chat').emit({ type: 'item', item: { type: 'question', requestId: 'q3', questions: [], raw: '{"odd":true}' } });
    await h.cmd({ type: 'answer_question', chatId: h.chat('Chat').id, requestId: 'q3', answers: null });
    expect(h.proc('Chat').answers.at(-1)).toEqual({ requestId: 'q3', answers: null });
    const items = (await h.cmd<{ item: { type: string; text?: string } }[]>({ type: 'get_transcript', chatId: h.chat('Chat').id, afterSeq: 0 })).map((e) => e.item);
    expect(items.filter((i) => i.type === 'question_answered').map((i) => i.text)).toEqual(['b.ts', 'c.ts, then a.ts', 'Skipped.']);
    hold.open();
  });
});

describe('account limits', () => {
  const limitText = (resetsAt: string) => `Limited's account (Claude Personal) is at its limit until ${resetsAt}. Ask another chat.`;

  it('a chat at its limit stays limited after its turn, answers queued and new asks at once, and clears when the user writes', async () => {
    h = await startHarness();
    await h.setup({ Asker: 'Claude Work', Late: 'Gemini', Limited: 'Claude Personal' });
    const hold = gate();
    h.scripts.set('Limited', async (p) => {
      if (p === 'work') await hold.promise;
      return `did ${p}`;
    });
    h.scripts.set('Asker', async (_p, ctx) => (await ctx.call('ask', { chat: 'Limited', message: 'q1' })).text);
    h.scripts.set('Late', async (_p, ctx) => (await ctx.call('ask', { chat: 'Limited', message: 'q2' })).text);

    await h.cmd({ type: 'send', chatId: h.chat('Limited').id, text: 'work' });
    await h.cmd({ type: 'send', chatId: h.chat('Asker').id, text: 'go' });
    await h.waitFor(() => h.engine.snapshot().messages.find((m) => m.kind === 'ask'), 'ask queued');

    // The adapter reports the limit before the turn's end.
    h.proc('Limited').emit({ type: 'account_limit', resetsAt: '2026-12-18T15:00:00Z' });
    expect(await h.waitFor(resultOf('Asker'), 'Asker answered')).toBe(limitText('2026-12-18T15:00:00Z'));
    hold.open();
    await h.waitFor(resultOf('Limited'), 'Limited turn end');
    await new Promise((r) => setTimeout(r, 20));
    expect(h.chat('Limited').state).toBe('account_limit');

    await h.cmd({ type: 'send', chatId: h.chat('Late').id, text: 'go' });
    expect(await h.waitFor(resultOf('Late'), 'Late answered')).toBe(limitText('2026-12-18T15:00:00Z'));
    expect(h.engine.snapshot().messages.filter((m) => m.kind === 'ask').map((m) => m.status)).toEqual(['failed', 'failed']);
    expect(h.turns.filter((t) => t.chat === 'Limited')).toHaveLength(1);

    await h.cmd({ type: 'send', chatId: h.chat('Limited').id, text: 'try again' });
    expect(await h.waitFor(resultOf('Limited', 1), 'Limited second turn')).toBe('did try again');
    expect(h.chat('Limited').state).toBe('finished_unread');
  });

  it('the limit clears once its reset time has passed', async () => {
    let now = Date.parse('2026-12-17T10:00:00Z');
    h = await startHarness({ now: () => now });
    await h.setup({ Asker: 'Claude Work', Limited: 'Claude Personal' });
    h.scripts.set('Limited', () => 'fresh answer');
    h.scripts.set('Asker', async (p, ctx) => (await ctx.call('ask', { chat: 'Limited', message: p })).text);
    h.proc('Limited').emit({ type: 'account_limit', resetsAt: '2026-12-17T11:00:00.000Z' });
    expect(h.chat('Limited')).toMatchObject({ state: 'account_limit', limitResetsAt: '2026-12-17T11:00:00.000Z' });
    expect(h.events.some((e) => e.type === 'notify' && e.chatId === h.chat('Limited').id && /limit until/.test(e.body))).toBe(true);

    await h.cmd({ type: 'send', chatId: h.chat('Asker').id, text: 'before' });
    expect(await h.waitFor(resultOf('Asker'), 'refused')).toBe(limitText('2026-12-17T11:00:00.000Z'));
    now += 61 * 60_000;
    await h.cmd({ type: 'send', chatId: h.chat('Asker').id, text: 'after' });
    expect(await h.waitFor(resultOf('Asker', 1), 'answered')).toBe('fresh answer');
  });

  it('a turn_end the core did not ask for is dropped', async () => {
    h = await startHarness();
    await h.setup({ Quiet: 'Claude Work' });
    h.proc('Quiet').emit({
      type: 'turn_end',
      resultText: 'stray',
      usage: { inputTokens: null, outputTokens: null, cacheReadTokens: null, costUsd: null, contextTokens: null, contextWindow: null },
    });
    expect(h.chat('Quiet')).toMatchObject({ state: 'idle', unread: false, lastTurnAt: null });
    const items = await h.cmd<unknown[]>({ type: 'get_transcript', chatId: h.chat('Quiet').id, afterSeq: 0 });
    expect(items).toEqual([]);
  });
});

describe('what the user hears', () => {
  const notifies = (title: string) => h.events.filter((e) => e.type === 'notify' && e.title === title);

  it('a permission request notifies once', async () => {
    h = await startHarness();
    await h.setup({ Chat: 'Claude Work' });
    const hold = gate();
    h.scripts.set('Chat', async () => {
      await hold.promise;
      return 'done';
    });
    await h.cmd({ type: 'send', chatId: h.chat('Chat').id, text: 'go' });
    // As the Claude adapter reports it: the state first, then the request.
    h.proc('Chat').emit({ type: 'state', state: 'needs_permission' });
    h.proc('Chat').emit({ type: 'item', item: { type: 'permission_request', requestId: 'p1', tool: 'Bash', input: {} } });
    expect(notifies('Chat needs permission')).toHaveLength(1);
    hold.open();
  });

  it('a turn that ends without text answers the asker with a note from the app', async () => {
    h = await startHarness();
    await h.setup({ Asker: 'Claude Work', Quiet: 'Gemini' });
    h.scripts.set('Quiet', (_p, ctx) => {
      ctx.emit({ type: 'item', item: { type: 'tool_call', callId: 'e1', name: 'edit_file', input: {}, subagentOf: null } });
      ctx.emit({ type: 'item', item: { type: 'error', text: 'Refused edit_file: this chat reads only.' } });
      ctx.emit({ type: 'item', item: { type: 'tool_result', callId: 'e1', ok: false, text: 'user denied permission' } });
      return '';
    });
    h.scripts.set('Asker', async (_p, ctx) => (await ctx.call('ask', { chat: 'Quiet', message: 'add a line' })).text);
    await h.cmd({ type: 'send', chatId: h.chat('Asker').id, text: 'go' });
    expect(await h.waitFor(resultOf('Asker'), 'Asker result')).toBe('Quiet ended its turn without a reply (last step: edit_file was refused).');
  });

  it('only turns for the user or a top-level chat\'s own job mark a chat unread and notify, never answers to a chat', async () => {
    h = await startHarness();
    await h.setup({ Lead: 'Claude Work', Helper: 'Claude Personal' });
    h.scripts.set('Lead', async (_p, ctx) => {
      await ctx.call('open_chat', { name: 'Kid', account: 'Claude Personal', purpose: 'helps', reason: 'new job' });
      return (await ctx.call('ask', { chat: 'Helper', message: 'q' })).text;
    });
    await h.cmd({ type: 'send', chatId: h.chat('Lead').id, text: 'go' });
    await h.waitFor(resultOf('Lead'), 'Lead result');
    await h.waitFor(() => h.chat('Lead').state === 'finished_unread', 'Lead finished');
    // Helper answered a chat, not the user.
    expect(h.chat('Helper')).toMatchObject({ unread: false, state: 'idle' });
    expect(notifies('Helper finished')).toEqual([]);
    expect(notifies('Lead finished')).toHaveLength(1);
    // The user writes to the managed chat: its end notifies.
    await h.waitFor(() => h.chat('Kid')?.state === 'idle', 'Kid started');
    h.scripts.set('Kid', async (_p, ctx) => {
      await ctx.call('tell', { chat: 'Lead', message: 'all done' });
      return 'reported';
    });
    h.scripts.set('Lead', () => 'the job is done');
    await h.cmd({ type: 'send', chatId: h.chat('Kid').id, text: 'hello' });
    await h.waitFor(() => h.chat('Kid').state === 'finished_unread', 'Kid finished');
    expect(notifies('Kid finished')).toHaveLength(1);
    // A worker's tell (its report) wakes the top-level master: the end of that turn is news for the user.
    await h.waitFor(() => notifies('Lead finished').length === 2, 'Lead finished again');
    expect(notifies('Lead finished')[1]).toMatchObject({ body: 'the job is done' });
  });

  it('the user writing into a turn that answers a chat makes it a turn for the user', async () => {
    h = await startHarness();
    await h.setup({ Lead: 'Claude Work', Helper: 'Claude Personal' });
    const hold = gate();
    h.scripts.set('Helper', async () => {
      await hold.promise;
      return 'helped';
    });
    h.scripts.set('Lead', async (_p, ctx) => (await ctx.call('ask', { chat: 'Helper', message: 'q' })).text);
    await h.cmd({ type: 'send', chatId: h.chat('Lead').id, text: 'go' });
    await h.waitFor(() => h.chat('Helper').state === 'working', 'Helper working');
    await h.cmd({ type: 'send', chatId: h.chat('Helper').id, text: 'also tell me' });
    hold.open();
    await h.waitFor(() => h.chat('Helper').state === 'finished_unread', 'Helper finished for the user');
    expect(h.chat('Helper').unread).toBe(true);
    expect(notifies('Helper finished')).toHaveLength(1);
  });

  it('an empty turn never names a step from an earlier, crashed turn', async () => {
    h = await startHarness();
    await h.setup({ Asker: 'Claude Work', Quiet: 'Claude Personal' });
    h.scripts.set('Quiet', (_p, ctx) => {
      ctx.emit({ type: 'item', item: { type: 'tool_call', callId: 'b1', name: 'Bash', input: {}, subagentOf: null } });
      ctx.emit({ type: 'exit', code: 1, error: 'boom' });
      return new Promise<string>(() => {});
    });
    await h.cmd({ type: 'send', chatId: h.chat('Quiet').id, text: 'run it' });
    await h.waitFor(() => h.chat('Quiet').state === 'crashed', 'Quiet crashed');
    h.scripts.set('Quiet', () => '');
    h.scripts.set('Asker', async (_p, ctx) => (await ctx.call('ask', { chat: 'Quiet', message: 'anything?' })).text);
    await h.cmd({ type: 'send', chatId: h.chat('Asker').id, text: 'go' });
    expect(await h.waitFor(resultOf('Asker'), 'Asker result')).toBe('Quiet ended its turn without a reply.');
  });

  it('a message from the user to a chat that waits on another chat goes in at once', async () => {
    h = await startHarness({ askWaitMs: 10_000 });
    await h.setup({ Asker: 'Claude Work', Slow: 'Claude Personal' });
    const slow = gate();
    let answer: string | null = null;
    h.scripts.set('Slow', async () => {
      await slow.promise;
      return 'slow answer';
    });
    h.scripts.set('Asker', async (p, ctx) => {
      if (p.startsWith('[Answer to your ask')) return 'read it';
      answer = (await ctx.call('ask', { chat: 'Slow', message: 'q' })).text;
      return 'asked';
    });
    await h.cmd({ type: 'send', chatId: h.chat('Asker').id, text: 'go' });
    await h.waitFor(() => h.chat('Asker').state === 'waiting_for_chat', 'Asker waiting');
    await h.cmd({ type: 'send', chatId: h.chat('Asker').id, text: 'also check the README' });
    // Its waiting call becomes a ticket, so the CLI takes the message now.
    await h.waitFor(() => answer, 'the waiting call returned');
    expect(answer).toContain('Ticket');
    expect(h.proc('Asker').sentNow).toEqual(['also check the README']);
    slow.open();
    const late = await h.waitFor(() => h.turns.filter((t) => t.chat === 'Asker')[1], 'Asker woken by the answer');
    expect(late.prompt).toContain('slow answer');
  });

  it('a reason is required on ask, tell and open_chat, and kept on the message', async () => {
    h = await startHarness();
    await h.setup({ Lead: 'Claude Work', Helper: 'Claude Personal' });
    const replies: { text: string; isError: boolean }[] = [];
    h.scripts.set('Lead', async (_p, ctx) => {
      replies.push(await ctx.call('ask', { chat: 'Helper', message: 'q', reason: undefined }));
      replies.push(await ctx.call('tell', { chat: 'Helper', message: 'fyi', reason: undefined }));
      replies.push(await ctx.call('ask', { chat: 'Helper', message: 'q2', reason: 'it read the parser yesterday' }));
      replies.push(await ctx.call('tell', { chat: 'Helper', message: 'fyi2', reason: 'it owns the parser' }));
      return 'done';
    });
    await h.cmd({ type: 'send', chatId: h.chat('Lead').id, text: 'go' });
    await h.waitFor(resultOf('Lead'), 'Lead result');
    expect(replies.slice(0, 2).map((r) => r.isError)).toEqual([true, true]);
    expect(replies[0]!.text).toContain('reason');
    const sent = h.engine.snapshot().messages.filter((m) => m.kind === 'ask' || m.kind === 'tell');
    expect(sent.map((m) => [m.text, m.reason])).toEqual([
      ['q2', 'it read the parser yesterday'],
      ['fyi2', 'it owns the parser'],
    ]);
  });

  it('the line for the user is kept on the message and reaches the other chat; a call without one still works', async () => {
    h = await startHarness();
    await h.setup({ Lead: 'Claude Work', Helper: 'Claude Personal' });
    h.scripts.set('Helper', (p) => p);
    const replies: { text: string; isError: boolean }[] = [];
    h.scripts.set('Lead', async (_p, ctx) => {
      replies.push(await ctx.call('ask', { chat: 'Helper', message: 'q1', summary: ' Ayrıştırıcıyı\n kontrol et ' }));
      for (const odd of [{}, { summary: '' }, { summary: 7 }]) replies.push(await ctx.call('ask', { chat: 'Helper', message: 'q2', ...odd }));
      replies.push(await ctx.call('open_chat', { name: 'New', account: 'Claude Work', purpose: 'reads logs', summary: 'Günlükleri oku' }));
      return 'done';
    });
    await h.cmd({ type: 'send', chatId: h.chat('Lead').id, text: 'go' });
    await h.waitFor(resultOf('Lead'), 'Lead result');
    expect(replies.map((r) => r.isError)).toEqual([false, false, false, false, false]);
    const head = '[From chat "Lead", project Demo, account Claude Work]\n';
    expect(replies.slice(0, 4).map((r) => r.text)).toEqual([`${head}For the user: Ayrıştırıcıyı kontrol et\nq1`, ...Array(3).fill(`${head}q2`)]);
    const sent = h.engine.snapshot().messages.filter((m) => m.kind === 'ask' || m.kind === 'open_chat');
    expect(sent.map((m) => m.summary ?? null)).toEqual(['Ayrıştırıcıyı kontrol et', null, null, null, 'Günlükleri oku']);
  });
});

describe('after a restart', () => {
  it('limits are kept with their time, and Gemini says it reports none', async () => {
    h = await startHarness();
    await h.setup({ Chat: 'Claude Work' });
    await h.cmd({ type: 'send', chatId: h.chat('Chat').id, text: 'go' });
    h.proc('Chat').emit({ type: 'limits', fiveHour: { usedPct: 12, resetsAt: '2026-12-18T03:00:00Z' }, weekly: null });
    const dataDir = h.dataDir;
    await h.close(true);
    h = await startHarness({ dataDir });
    const limits = h.engine.snapshot().limits;
    expect(limits.find((l) => l.accountId === h.account('Claude Work').id)).toMatchObject({ fiveHour: { usedPct: 12 }, reported: true });
    expect(limits.find((l) => l.accountId === h.account('Gemini').id)).toMatchObject({ fiveHour: null, weekly: null, reported: false });
  });

  it('a summary goes through a restart, and messages joined into one turn each keep their sender', async () => {
    h = await startHarness();
    await h.setup({ A: 'Claude Work', B: 'Claude Personal', Busy: 'Claude Work' });
    h.scripts.set('Busy', async () => gate().promise.then(() => 'never'));
    const ask = (message: string, summary: string) => async (_p: string, ctx: TurnContext) => (await ctx.call('ask', { chat: 'Busy', message, summary })).text;
    await h.cmd({ type: 'send', chatId: h.chat('Busy').id, text: 'long job' });
    // A's message quotes a header: that splits nothing.
    const quote = 'It said:\n\n[From chat "B", project Demo, account Claude Personal]\nno';
    h.scripts.set('A', ask(quote, 'from A'));
    await h.cmd({ type: 'send', chatId: h.chat('A').id, text: 'go' });
    await h.waitFor(() => h.engine.snapshot().messages.find((m) => m.text === quote && m.status === 'queued'), 'A queued');
    const dataDir = h.dataDir;
    await h.close(true);
    h = await startHarness({ dataDir });
    h.scripts.set('Busy', async () => gate().promise.then(() => 'never'));
    h.scripts.set('B', ask('q of B', 'from B'));
    await h.cmd({ type: 'send', chatId: h.chat('B').id, text: 'go' });
    const turn = await h.waitFor(() => h.turns.find((t) => t.chat === 'Busy'), 'Busy took both');
    const letterA = `[From chat "A", project Demo, account Claude Work]\nFor the user: from A\n${quote}`;
    const letterB = '[From chat "B", project Demo, account Claude Personal]\nFor the user: from B\nq of B';
    expect(turn.prompt).toContain(`${letterA}\n\n${letterB}`);
    const items = (await h.cmd<{ item: TranscriptItem }[]>({ type: 'get_transcript', chatId: h.chat('Busy').id, afterSeq: 0 })).map((e) => e.item);
    expect(items.filter((i) => i.type === 'user_text').slice(-2)).toEqual([
      { type: 'user_text', text: letterA, from: h.chat('A').id },
      { type: 'user_text', text: letterB, from: h.chat('B').id },
    ]);
  });

  it('a circle question that moves to a new master keeps its summary', async () => {
    h = await startHarness();
    await h.setup({ Old: 'Claude Work', Heir: 'Claude Work' });
    const hold = gate();
    h.scripts.set('Kid', async (_p, ctx) => (await ctx.call('ask', { chat: 'Old', message: 'which one?', summary: 'Which file?' })).text);
    h.scripts.set('Old', async (_p, ctx) => {
      await ctx.call('open_chat', { name: 'Kid', account: 'Claude Work', purpose: 'works' });
      await ctx.call('ask', { chat: 'Kid', message: 'do it' });
      await hold.promise;
      return 'late';
    });
    await h.cmd({ type: 'send', chatId: h.chat('Old').id, text: 'go' });
    await h.waitFor(() => h.engine.snapshot().messages.find((m) => m.text === 'which one?' && m.status === 'delivered'), 'Kid asked back');
    await h.cmd({ type: 'hand_over_master', fromChatId: h.chat('Old').id, toChatId: h.chat('Heir').id });
    await h.waitFor(() => h.turns.find((t) => t.chat === 'Heir' && t.prompt.includes(']\nFor the user: Which file?\nwhich one?')), 'Heir got the question with its summary');
    hold.open();
  });

  it('a failed ask keeps why it went to that chat apart from why it failed', async () => {
    h = await startHarness();
    await h.setup({ Asker: 'Claude Work', Busy: 'Claude Personal' });
    h.scripts.set('Busy', async () => gate().promise.then(() => 'never'));
    h.scripts.set('Asker', async (_p, ctx) => (await ctx.call('ask', { chat: 'Busy', message: 'q', reason: 'it knows the code' })).text);
    await h.cmd({ type: 'send', chatId: h.chat('Asker').id, text: 'go' });
    const sent = () => h.engine.snapshot().messages.find((m) => m.text === 'q');
    await h.waitFor(() => sent()?.status === 'delivered', 'asked');
    await h.cmd({ type: 'stop_chat', chatId: h.chat('Asker').id });
    expect(await h.waitFor(() => sent()?.status === 'failed' && sent(), 'ask failed')).toMatchObject({ reason: 'it knows the code', statusReason: null });
  });

  it('a turn cut by quitting leaves a note and shows as finished', async () => {
    h = await startHarness();
    await h.setup({ Asker: 'Claude Work', Busy: 'Claude Personal' });
    const never = gate();
    h.scripts.set('Busy', async () => {
      await never.promise;
      return 'never';
    });
    h.scripts.set('Asker', async (_p, ctx) => (await ctx.call('ask', { chat: 'Busy', message: 'q' })).text);
    await h.cmd({ type: 'send', chatId: h.chat('Busy').id, text: 'long job' });
    await h.cmd({ type: 'send', chatId: h.chat('Asker').id, text: 'go' });
    await h.waitFor(() => h.engine.snapshot().messages.find((m) => m.kind === 'ask' && m.status === 'queued'), 'ask queued');
    const dataDir = h.dataDir;
    await h.close(true);
    h = await startHarness({ dataDir });
    expect(h.chat('Busy')).toMatchObject({ state: 'finished_unread', unread: true });
    const items = (await h.cmd<{ item: { type: string; text?: string } }[]>({ type: 'get_transcript', chatId: h.chat('Busy').id, afterSeq: 0 })).map((e) => e.item);
    expect(items.at(-1)).toEqual({ type: 'note', text: 'Stopped when the app quit; your last message may not have been handled.' });
  });

  it('a tell to an idle chat whose CLI is not running starts its turn now, and says so', async () => {
    h = await startHarness();
    await h.setup({ Teller: 'Claude Work', Idle: 'Claude Personal' });
    const dataDir = h.dataDir;
    await h.close(true);
    h = await startHarness({ dataDir });
    h.scripts.set('Teller', async (_p, ctx) => (await ctx.call('tell', { chat: 'Idle', message: 'fyi' })).text);
    await h.cmd({ type: 'send', chatId: h.chat('Teller').id, text: 'go' });
    expect(await h.waitFor(resultOf('Teller'), 'Teller told')).toBe('"Idle" was not running: it starts now and gets your message at once.');
    await h.waitFor(() => h.turns.find((t) => t.chat === 'Idle' && t.prompt.endsWith('fyi')), 'Idle took the tell');
  });

  it('a chat that was only starting when the app quit gets no note', async () => {
    h = await startHarness();
    await h.setup({ Fresh: 'Claude Work' });
    const dataDir = h.dataDir;
    await h.close(true);
    const store = new Store(dataDir);
    const fresh = store.listChats().find((c) => c.name === 'Fresh')!;
    store.putChat({ ...fresh, state: 'starting' });
    store.close();
    h = await startHarness({ dataDir });
    expect(h.chat('Fresh')).toMatchObject({ state: 'idle', unread: false });
    expect(await h.cmd({ type: 'get_transcript', chatId: h.chat('Fresh').id, afterSeq: 0 })).toEqual([]);
  });
});
