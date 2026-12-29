import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Chat, TranscriptItem } from '../shared/protocol.js';
import { readDay, spansOf, type DayLine } from './day.js';
import { Store } from './store.js';
import { SLOT_MS } from './use.js';

const DAY = Date.parse('2026-12-21T00:00:00.000Z');
const at = (clock: string) => DAY + (Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3))) * 60_000;
const clockOf = (ms: number) => new Date(ms).toISOString().slice(11, 16);

describe('from when to when a chat was at work', () => {
  // "09:00 order, 09:04 call"
  const lines = (text: string): DayLine[] => text.split(', ').map((x) => ({ at: at(x.slice(0, 5)), is: x.slice(6).split(' ')[0] as DayLine['is'], id: x.split(' ')[2] }));
  const spans = (text: string, more: Partial<Parameters<typeof spansOf>[1]> = {}) =>
    spansOf(text ? lines(text) : [], { from: DAY, now: at('15:00'), works: false, own: false, worked: () => false, ...more }).map((s) => `${clockOf(s.from)}-${clockOf(s.to)}${s.open ? ' now' : ''}`);

  it('joins what lies close together, and leaves out what he took to answer', () => {
    expect(spans('09:00 order, 09:03 call, 09:06 back, 09:07 said, 09:10 order, 09:12 said, 10:40 order, 10:44 call, 10:45 said, 10:49 order, 10:50 said')).toEqual(['09:00-09:12', '10:40-10:45', '10:49-10:50']);
  });

  it('believes a longer silence of a turn outside the app for a while, and only when the turn went on', () => {
    expect(spans('09:00 order, 09:08 call, 09:10 back, 09:19 said')).toEqual(['09:00-09:19']); // it thought
    expect(spans('09:00 order, 09:01 said, 09:09 call, 09:10 said')).toEqual(['09:00-09:01', '09:09-09:10']); // it had ended, and something woke it
    expect(spans('09:00 order, 09:02 call, 09:09 back, 09:10 said')).toEqual(['09:00-09:02', '09:09-09:10']); // it may have waited for his Allow
    expect(spans('09:00 order, 09:02 asks q, 09:10 back q, 09:11 said')).toEqual(['09:00-09:02', '09:10-09:11']); // it asked him
  });

  it('knows a turn that the app ran to its end, as far as the app saw the chat at work', () => {
    const long = '09:00 order, 09:02 call, 09:50 back, 09:51 said, 09:51 end';
    expect(spans(long, { own: true, worked: () => true })).toEqual(['09:00-09:51']);
    expect(spans(long, { own: true })).toEqual(['09:00-09:02', '09:50-09:51']); // the Mac slept
    expect(spans('09:00 order, 09:02 call, 09:09 back, 09:10 said, 09:10 end', { own: true })).toEqual(['09:00-09:02', '09:09-09:10']); // for a few minutes too
    expect(spans('14:50 order, 14:52 call', { own: true, works: true })).toEqual(['14:50-14:52']); // it sleeps, or slept, since then
    expect(spans('09:00 order, 09:01 said, 09:01 end, 09:09 order, 09:10 end', { own: true, worked: () => true })).toEqual(['09:00-09:01', '09:09-09:10']);
  });

  it('ends with its last line where the app quit: what is written at the next start is no work', () => {
    const own = { own: true, worked: () => true };
    expect(spans('08:00 order, 08:02 asks q, 08:09 cut, 08:09 closed q', own)).toEqual(['08:00-08:02']);
    expect(spans('08:00 order, 08:01 call, 08:02 cut, 08:02 closed q, 08:04 order, 08:05 said, 08:05 end', own)).toEqual(['08:00-08:01', '08:04-08:05']);
    expect(spans('08:00 order, 08:02 asks q, 08:20 closed q, 08:24 back, 08:25 end', own)).toEqual(['08:00-08:02', '08:20-08:25']); // he allowed it
    expect(spans('08:00 order, 08:02 asks q, 08:20 closed q', own)).toEqual(['08:00-08:02']);
  });

  it('goes on until now only for one that is at work and gave a sign, and an order alone is no work', () => {
    const busy = { works: true };
    expect(spans('14:40 order, 14:52 call', busy)).toEqual(['14:52-15:00 now']);
    expect(spans('14:20 order, 14:22 call', busy)).toEqual(['14:20-14:22']); // silent: nobody knows
    expect(spans('14:20 order, 14:22 call', { works: true, own: true, worked: () => true })).toEqual(['14:20-15:00 now']);
    expect(spans('14:50 order, 14:55 call')).toEqual(['14:50-14:55']);
  });

  it('begins at midnight for one that worked through it, and says nothing without a line', () => {
    expect(spansOf([{ at: DAY - 4 * 60_000, is: 'back' }, { at: DAY + 3 * 60_000, is: 'call' }], { from: DAY, now: at('15:00'), works: false, own: false, worked: () => false })).toEqual([{ from: DAY, to: DAY + 3 * 60_000 }]);
    expect(spans('')).toEqual([]);
  });
});

describe('the day of a project', () => {
  let dir = '';
  let store: Store;
  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('has the work of its chats since that time, also of closed ones, and of agents whose lines came in late', async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'orch-day-'));
    store = new Store(dir);
    const put = (chatId: string, clock: string, item: TranscriptItem) => store.appendTranscript(chatId, new Date(at(clock)).toISOString(), item);
    const order: TranscriptItem = { type: 'user_text', text: 'Fix it', from: 'user' };
    const call = (callId: string, subagentOf: string | null = null): TranscriptItem => ({ type: 'tool_call', callId, name: 'Bash', input: { command: 'x'.repeat(900) }, subagentOf });
    const back = (callId: string): TranscriptItem => ({ type: 'tool_result', callId, ok: true, text: 'y'.repeat(5_000) });
    const end: TranscriptItem = { type: 'turn_end', costUsd: null, inputTokens: null, outputTokens: null };
    put('lead', '09:00', order);
    put('lead', '09:02', call('1'));
    put('lead', '09:32', back('1'));
    put('lead', '09:33', end);
    put('lead', '09:40', { type: 'note', text: 'The app started again.' }); // no work
    put('found', '11:00', order);
    put('found', '11:01', { type: 'assistant_text', text: 'I look at it.', goesOn: true });
    put('found', '11:09', { type: 'assistant_text', text: 'Done.' });
    put('found', '10:30', call('2', 'agent'));
    put('found', '10:31', back('2'));
    put('closed', '08:00', order);
    put('closed', '08:01', { type: 'assistant_text', text: 'Done.' });
    put('elsewhere', '08:00', order);
    put('quit', '08:10', order);
    put('quit', '08:12', call('3'));
    put('quit', '08:16', { ...end, cut: 'quit' });
    put('quit', '08:16', { type: 'permission_closed', requestId: 'r' });
    for (const id of ['slept', 'woke']) {
      put(id, '08:30', { type: 'note', text: 'New.' });
      put(id, '08:35', order);
      put(id, '08:36', call(`${id} 4`));
      put(id, '08:48', back(`${id} 4`));
      put(id, '08:49', end);
    }
    const work = store.db.prepare('INSERT INTO worked (chat_id, task_id, account_id, slot, ms) VALUES (?, ?, ?, ?, ?)');
    for (let t = at('09:00'); t < at('09:33'); t += SLOT_MS) work.run('lead', '', 'a', t / SLOT_MS, SLOT_MS);
    // Neither has a whole slot in its silence of twelve minutes. The Mac of the first one slept in the middle of it.
    for (const [id, a, b] of [['slept', 2, 3], ['woke', 5, 9]] as const) for (const [t, min] of [[at('08:30'), a], [at('08:40'), b]] as const) work.run(id, '', 'a', t / SLOT_MS, min * 60_000);
    const chat = (id: string, x: Partial<Chat> = {}) => ({ id, projectId: 'p', state: 'idle', ...x }) as Chat;
    const chats = [chat('lead'), chat('found', { found: 'terminal' }), chat('closed', { removedAt: new Date(at('08:05')).toISOString() }), chat('elsewhere', { projectId: 'q' }), chat('quiet'), chat('quit'), ...['slept', 'woke'].map((id) => chat(id, { createdAt: new Date(at('08:35')).toISOString() }))];
    const day = await readDay(store, chats, { projectId: 'p', since: new Date(at('08:01')).toISOString() }, at('12:00'));
    const said = day.chats.map((c) => `${c.chatId} ${c.spans.map((s) => `${s.from.slice(11, 16)}-${s.to.slice(11, 16)}`).join(' ')}`);
    expect(new Set(said)).toEqual(new Set(['lead 09:00-09:33', 'found 10:30-10:31 11:00-11:09', 'closed 08:01-08:01', 'quit 08:10-08:12', 'slept 08:35-08:36 08:48-08:49', 'woke 08:35-08:49']));
  });

  it('gives work that stands in two chats, as one is a copy of the other, to the one that was there first', async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'orch-day-'));
    store = new Store(dir);
    const line = (chatId: string, clock: string, item: TranscriptItem) => store.appendTranscript(chatId, new Date(at(clock)).toISOString(), item);
    for (const id of ['copy', 'first']) {
      line(id, '09:00', { type: 'user_text', text: 'Fix it', from: 'user' });
      line(id, '09:01', { type: 'tool_call', callId: 'a', name: 'Read', input: {}, subagentOf: null });
      line(id, '09:02', { type: 'assistant_text', text: 'Done.' });
      line(id, '10:00', { type: 'user_text', text: 'To both of you: stop.', from: 'user' });
      line(id, '10:01', { type: 'assistant_text', text: `I am ${id}.` });
    }
    line('late', '10:00', { type: 'user_text', text: 'To both of you: stop.', from: 'user' }); // the same words at the same time are no copy
    line('late', '10:01', { type: 'assistant_text', text: 'I stop.' });
    const chat = (id: string, clock: string) => ({ id, projectId: 'p', state: 'idle', found: 'terminal', createdAt: new Date(at(clock)).toISOString() }) as Chat;
    const day = await readDay(store, [chat('copy', '09:30'), chat('late', '11:00'), chat('first', '09:01')], { projectId: 'p', since: new Date(DAY).toISOString() }, at('12:00'));
    const said = day.chats.map((c) => `${c.chatId} ${c.spans.map((s) => `${s.from.slice(11, 16)}-${s.to.slice(11, 16)}`).join(' ')}`);
    expect(said).toEqual(['first 09:00-09:02 10:00-10:01', 'copy 10:01-10:01', 'late 10:00-10:01']);
  });
});
