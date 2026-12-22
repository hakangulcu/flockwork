// The parts of a transcript that the window asks for (src/engine/history.ts).
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readPart } from '../../src/engine/history.js';
import { Store } from '../../src/engine/store.js';
import type { Chat, PartOf, RequestAbout, TranscriptItem } from '../../src/shared/protocol.js';

let dir: string;
let store: Store;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'orch-history-'));
  store = new Store(dir);
});
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

const at = '2026-12-22T10:00:00.000Z';
const put = (...items: TranscriptItem[]) => store.atomic(() => items.map((item) => store.appendTranscript('c', at, item).seq));
const user = (text: string, from = 'user'): TranscriptItem => ({ type: 'user_text', text, from });
const says = (text: string): TranscriptItem => ({ type: 'assistant_text', text });
const call = (callId: string, subagentOf: string | null = null, name = 'Read'): TranscriptItem => ({ type: 'tool_call', callId, name, input: { file_path: callId }, subagentOf });
const back = (callId: string, text = 'ok'): TranscriptItem => ({ type: 'tool_result', callId, ok: true, text });
const steps = (n: number, name: string, by: string | null = null) => Array.from({ length: n }, (_, i) => [call(`${name}${i}`, by), back(`${name}${i}`)]).flat();
const agent = (callId: string, status: 'started' | 'done', text?: string): TranscriptItem => ({ type: 'subagent', callId, status, description: '', ...(text ? { text } : {}) });
const end: TranscriptItem = { type: 'turn_end', costUsd: null, inputTokens: null, outputTokens: null };
const part = (of: PartOf, chat: Partial<Chat> = {}) => readPart(store, { id: 'c', state: 'idle', ...chat } as Chat, of);
const seqs = (list: { seq: number }[]) => list.map((e) => e.seq);
const run = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

describe('the parts of a transcript', () => {
  it('follow each other from the newest line to the first, and to the last again, without a gap or a line twice', async () => {
    put(...Array.from({ length: 150 }, (_, i) => [user(`order ${i}`), ...steps(4, `s${i}-`), says('done'), end]).flat());
    const last = store.lastSeq('c');
    let all: number[] = [];
    for (let before: number | null = null; ; ) {
      const got = await part({ before });
      expect(got.events.length).toBeLessThanOrEqual(400);
      all = [...seqs(got.events), ...all];
      if (all[0] === 1) break;
      before = all[0]!;
    }
    expect(all).toEqual(run(1, last));

    const place = seqs((await part({ at: 700 })).events);
    expect(place).toContain(700);
    expect(place).toEqual(run(place[0]!, place.at(-1)!));
    const on = [...place];
    while (on.at(-1)! < last) on.push(...seqs((await part({ after: on.at(-1)! })).events));
    expect(on).toEqual(run(place[0]!, last));
  });

  it('are short when their lines are long, and a longer line comes alone', async () => {
    put(...Array.from({ length: 20 }, (_, i) => back(`r${i}`, 'x'.repeat(300_000))), back('huge', 'x'.repeat(3_000_000)));
    expect(seqs((await part({ before: null })).events)).toEqual([21]);
    expect((await part({ before: 21 })).events).toHaveLength(3);
    put(call('a', null, 'Agent'), agent('a', 'started'));
    for (let i = 0; i < 20; i++) put(call(`s${i}`, 'a'), back(`s${i}`, 'x'.repeat(90_000))); // each is packed at once
    expect((await part({ agent: 'a' })).events.filter((e) => e.item.type === 'tool_result')).toHaveLength(12);
  });

  it('bring what still counts from before the newest lines: the order, the last text, the requests that wait, and the agents at work', async () => {
    const own = { requestId: 'own', question: 'Let it?' };
    put(user('old'), { type: 'permission_request', requestId: 'own', tool: 'orch:give-work', input: {} }, { type: 'permission_request', requestId: 'over', tool: 'Bash', input: {} }, end);
    const [order] = put(user('the order'), says('I look.'), call('top', null, 'Agent'), agent('top', 'started'), call('under', 'top', 'Agent'), agent('under', 'started'));
    put({ type: 'permission_request', requestId: 'cli', tool: 'Bash', input: {} }, { type: 'permission_about', requestId: 'cli', about: {} as RequestAbout }, { type: 'question', requestId: 'q', questions: [] }, ...steps(300, 'deep', 'under'));
    const got = await part({ before: null }, { state: 'needs_permission', openRequests: [own] });
    expect(got.events.every((e) => e.seq > order! + 8)).toBe(true);
    expect(got.asked).toBe(2);
    const lead = got.lead.map(({ item }) => ('requestId' in item ? item.requestId : 'callId' in item ? `${item.type} ${item.callId}` : 'text' in item ? item.text : item.type));
    expect(lead).toEqual(['own', 'turn_end', 'the order', 'I look.', 'tool_call top', 'subagent top', 'tool_call under', 'subagent under', 'cli', 'cli', 'q']);
  });

  it('bring the request and the question of an agent that worked on when the turn ended, also with turns behind it', async () => {
    const stays: TranscriptItem = { ...end, open: ['cli', 'q'] };
    put(user('old'), { type: 'permission_request', requestId: 'cli', tool: 'Bash', input: {} }, { type: 'permission_about', requestId: 'cli', about: {} as RequestAbout }, { type: 'question', requestId: 'q', questions: [] }, { type: 'permission_request', requestId: 'over', tool: 'Bash', input: {} }, stays);
    const open = async () => (await part({ before: null }, { state: 'needs_permission' })).lead.flatMap(({ item }) => ('requestId' in item ? [item.requestId] : []));
    put(user('new'), ...steps(300, 'long'));
    expect(await open()).toEqual(['cli', 'cli', 'q']);
    put(stays, user('newest'));
    expect(await open()).toEqual(['cli', 'cli', 'q']);
  });

  it('give all that one agent did, how agents ended, and what the user wrote', async () => {
    put(user('go'), { type: 'shell', id: 's', command: 'ls' }, user('from another', 'chat-2'), call('a', null, 'Agent'), agent('a', 'started'), call('b', 'a', 'Agent'), agent('b', 'started'));
    put(...steps(600, 'x', 'a').flatMap((e, i) => [e, ...steps(1, `other${i}-`)]), call('last', 'b'), back('last'), agent('a', 'done', 'long '.repeat(500)));
    const first = await part({ agent: 'a' });
    const rest = await part({ agent: 'a', before: first.events[0]!.seq });
    expect([first.more, rest.more, first.through]).toEqual([true, false, store.lastSeq('c')]);
    const ids = [...rest.events, ...first.events].flatMap(({ item }) => (item.type === 'tool_call' ? [item.callId] : []));
    expect(ids).toEqual(['a', 'b', ...Array.from({ length: 600 }, (_, i) => `x${i}`), 'last'].slice(1));
    expect(first.lead.map((e) => 'callId' in e.item && e.item.callId)).toEqual(['a', 'b']); // the agent of its last call, too

    const [ended] = (await part({ ends: ['a', 'b'] })).events;
    expect(ended!.item).toMatchObject({ type: 'subagent', callId: 'a', text: expect.stringMatching(/^long .{590,600}$/) });
    expect((await part({ own: 1_000 })).events.map(({ item }) => ('command' in item ? item.command : 'text' in item && item.text))).toEqual(['go', 'ls']);
  });

  it('leave the engine free: a look at many lines is done in short stretches', async () => {
    put(call('a', null, 'Agent'), agent('a', 'started'), ...steps(1_000, 'x', 'a'));
    // Every look at the clock is 20 ms later, so each stretch takes too long.
    let clock = 0;
    const now = vi.spyOn(performance, 'now').mockImplementation(() => (clock += 20));
    let rounds = 0;
    let goes = true;
    const count = () => (rounds++, goes && setImmediate(count));
    setImmediate(count);
    await part({ agent: 'a' });
    goes = false;
    now.mockRestore();
    expect(rounds).toBeGreaterThan(8);
  });
});
