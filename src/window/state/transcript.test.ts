import { describe, expect, it } from 'vitest';
import type { RequestAbout, TranscriptEvent, TranscriptItem } from '../../shared/protocol';
import { askedOf, present, readAgain, shortened, takePart, withSince, type Lines } from './transcript';

const ev = (seq: number, item: TranscriptItem = { type: 'assistant_text', text: String(seq) }): TranscriptEvent => ({ chatId: 'c', seq, at: '2026-12-22T12:00:00Z', item });
const user = (seq: number) => ev(seq, { type: 'user_text', text: '', from: 'user' });
const run = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => ev(from + i));
const seqs = (events: readonly TranscriptEvent[]) => events.map((e) => e.seq);

describe('the lines of a chat that the window holds', () => {
  it('stay in order and single, however the parts and the live lines come in', () => {
    // Opened while it works, read upwards, cut off, and connected again.
    let held: Lines = takePart({ events: run(101, 102) }, { events: run(95, 101), lead: [], asked: 7 }, true);
    held = takePart(held, { events: run(80, 94), lead: [] });
    held = takePart(held, { events: [ev(103)], lead: [] });
    held = takePart(held, { events: run(140, 150), lead: [], asked: 9 }, true);
    held = takePart(held, { events: run(60, 85), lead: [] });
    expect(seqs(held.events)).toEqual(seqs([...run(60, 103), ...run(140, 150)]));
    held = takePart(held, { events: run(100, 145), lead: [] });
    expect(seqs(held.events)).toEqual(seqs(run(60, 150)));
  });

  it('that go make room for the newest ones, and what came since stays', () => {
    const held = takePart({ events: run(1, 3_000) }, { events: run(2_900, 2_998), lead: [ev(2_000)], asked: 5 }, true, true);
    expect(seqs(held.events)).toEqual(seqs(run(2_900, 3_000)));
  });

  it('say what the chat stands at: the newest without a gap, and the older ones that still count', () => {
    const { events, past } = takePart({ events: run(1, 5) }, { events: run(50, 60), lead: [user(20)], asked: 1 }, true);
    expect(seqs(present(events, past))).toEqual(seqs([ev(20), ...run(50, 60)]));
  });

  it('count each message once, also when older lines come', () => {
    let held = takePart(undefined, { events: [user(10), ev(11)], lead: [], asked: 3 }, true);
    held = takePart(held, { events: [user(7), user(8), ev(9)], lead: [] });
    held = takePart(held, { events: [user(12)], lead: [] });
    expect(askedOf(held.events, held.past)).toBe(5);
  });

  it('keep the calls of the agents whose steps are held when the newest lines come again', () => {
    const call = (seq: number, callId: string, subagentOf: string | null = null) => ev(seq, { type: 'tool_call', callId, name: 'Agent', input: {}, subagentOf });
    let held = takePart(undefined, { events: run(900, 901), lead: [user(800)] }, true);
    held = takePart(held, { events: [499, 500, 501].map((n) => call(n, `s${n}`, 'B')), lead: [call(5, 'gone'), call(10, 'A'), call(12, 'B', 'A')] });
    held = takePart(held, { events: run(1_500, 1_501), lead: [user(1_400)] }, true);
    expect(seqs(held.past!.lead)).toEqual([10, 12, 1_400]);
  });

  // The same story as in test/engine/history.test.ts: the engine says there what still counts.
  it('are few once nobody looks, and nothing is lost that still counts', () => {
    const items: TranscriptItem[] = [];
    const call = (callId: string, subagentOf: string | null = null, name = 'Read'): TranscriptItem => ({ type: 'tool_call', callId, name, input: {}, subagentOf });
    const asks = (requestId: string): TranscriptItem => ({ type: 'permission_request', requestId, tool: 'Bash', input: {} });
    const agent = (callId: string): TranscriptItem => ({ type: 'subagent', callId, status: 'started', description: '' });
    const says = (text: string, from?: string): TranscriptItem => (from ? { type: 'user_text', text, from } : { type: 'assistant_text', text });
    const known = (requestId: string): TranscriptItem => ({ type: 'permission_about', requestId, about: {} as RequestAbout }); // what git said of it
    // An agent works on after the first turn, and its request waits on.
    items.push(says('old', 'user'), asks('own'), asks('over'), asks('agents'), known('agents'), { type: 'turn_end', costUsd: null, inputTokens: null, outputTokens: null, open: ['agents'] });
    items.push(says('the order', 'user'), says('I look.'), call('top', null, 'Agent'), agent('top'), call('under', 'top', 'Agent'), agent('under'), asks('cli'), known('cli'), { type: 'question', requestId: 'q', questions: [] });
    for (let i = 0; i < 300; i++) items.push(call(`deep${i}`, 'under'), { type: 'tool_result', callId: `deep${i}`, ok: true, text: 'ok' });
    const all: Lines = { events: items.map((item, i) => ev(i + 1, item)) };
    const few = shortened(all, ['own']);
    expect(few.events.length).toBeLessThan(150);
    expect(few.events.at(-1)).toBe(all.events.at(-1));
    expect(few.past!.lead.map(({ item }) => ('requestId' in item ? item.requestId : 'callId' in item ? `${item.type} ${item.callId}` : 'text' in item ? item.text : item.type))).toEqual(
      ['own', 'agents', 'agents', 'turn_end', 'the order', 'I look.', 'tool_call top', 'subagent top', 'tool_call under', 'subagent under', 'cli', 'cli', 'q'],
    );
    expect(askedOf(few.events, few.past)).toBe(2);
    expect(shortened(few, ['own'])).toBe(few); // or its card would be drawn again
    // It goes on, and is made short again.
    const on = shortened({ events: [...few.events, ...run(616, 700)], past: few.past }, ['own']);
    expect(seqs(on.events)).toEqual(seqs(run(661, 700)));
    expect(on.past!.lead.map((e) => e.seq)).toEqual([2, 4, 5, 6, 7, 13, 14, 15]);
    expect(askedOf(on.events, on.past)).toBe(2);
  });

  it('keep what an agent that works on asked in a turn that is over, until it is closed', () => {
    const asks = (seq: number, requestId: string) => ev(seq, { type: 'permission_request', requestId, tool: 'Bash', input: {} });
    const end = ev(4, { type: 'turn_end', costUsd: null, inputTokens: null, outputTokens: null, open: ['open'] });
    const all: Lines = { events: [user(1), asks(2, 'over'), asks(3, 'open'), end, user(5), ...run(6, 200)] };
    expect(seqs(shortened(all).past!.lead)).toEqual([3, 4, 5]);
    all.events[9] = ev(10, { type: 'permission_closed', requestId: 'open' });
    expect(seqs(shortened(all).past!.lead)).toEqual([3, 4, 5, 10]);
  });

  it('go on with what an agent did, unless some between are missing', () => {
    const read = { events: [ev(30), ev(40)], lead: [ev(10)], through: 50 };
    expect(seqs(withSince(read, run(45, 53))!)).toEqual([10, 30, 40, 51, 52, 53]);
    expect(withSince(read, run(52, 53))).toBeNull();
    // Read again: older steps that somebody scrolled up to stay.
    const next = { events: [ev(40), ev(60)], lead: [], through: 70, more: true };
    expect(readAgain(read, next)).toMatchObject({ through: 70, more: undefined, events: [{ seq: 30 }, { seq: 40 }, { seq: 60 }] });
    expect(readAgain(read, { ...next, events: [ev(60)] }).events).toHaveLength(1);
  });
});
