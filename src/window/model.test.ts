import { describe, expect, it } from 'vitest';
import type { ChatState, TranscriptItem } from '../shared/protocol';
import { makeDemo } from './demo/data';
import { Model } from './model';
import { initialState, reduce, type ClientState } from './state/reducer';

const NOW = Date.parse('2026-12-17T12:00:00Z');
const at = '2026-12-17T12:00:00Z';
const ask = (requestId: string): TranscriptItem => ({ type: 'permission_request', requestId, tool: 'Bash', input: { command: `run ${requestId}` } });

// The demo's coder chat 'c-code' waits on perm-1.
const start = () => makeDemo(NOW).events.reduce(reduce, initialState);
const add = (s: ClientState, ...items: TranscriptItem[]) =>
  items.reduce((x, item) => reduce(x, { type: 'transcript', event: { chatId: 'c-code', seq: x.transcripts['c-code']!.at(-1)!.seq + 1, at, item } }), s);
const setState = (s: ClientState, state: ChatState) => {
  const chat = s.app!.chats.find((c) => c.id === 'c-code')!;
  return reduce(s, { type: 'chat', chat: { ...chat, state } });
};
const answer = (s: ClientState, requestId: string) => reduce(s, { type: 'permission_answered', chatId: 'c-code', requestId });
const info = (s: ClientState) => new Model(s.app!, s.transcripts, new Set(), NOW, s.answered).infoOf(s.app!.chats.find((c) => c.id === 'c-code')!);
const open = (s: ClientState) => info(s).open.map((p) => p.requestId);

describe('open permission requests', () => {
  it('lists every unanswered request while the chat needs permission', () => {
    const both = add(start(), ask('perm-2'));
    expect(open(both)).toEqual(['perm-1', 'perm-2']);
    expect(open(answer(both, 'perm-1'))).toEqual(['perm-2']);
  });

  it('shows none on a chat that no longer needs permission, e.g. idle after an engine restart', () => {
    const idle = setState(start(), 'idle');
    expect(open(idle)).toEqual([]);
    expect(info(idle).doing).not.toMatch(/Needs you/);
  });

  it('shows a request again when a new turn reuses an answered id (a restarted Gemini process)', () => {
    let s = answer(start(), 'perm-1');
    s = add(s, { type: 'turn_end', costUsd: null, inputTokens: null, outputTokens: null }, { type: 'user_text', text: 'go on', from: 'user' }, ask('perm-1'));
    s = setState(s, 'needs_permission');
    expect(open(s)).toEqual(['perm-1']);
  });
});

describe('open questions to the user', () => {
  const question = (requestId: string): TranscriptItem => ({ type: 'question', requestId, questions: [{ question: `Pick ${requestId}?`, header: '', options: [], multiSelect: false }] });
  const asks = (s: ClientState) => info(s).asks.map((q) => q.requestId);

  it('stay open across text the user writes, until the engine records their answer', () => {
    let s = setState(add(start(), question('q1'), { type: 'user_text', text: 'meanwhile', from: 'user' }), 'asked_you');
    expect(asks(s)).toEqual(['q1']);
    s = add(s, { type: 'question_answered', requestId: 'q1', text: 'meanwhile' });
    expect(asks(s)).toEqual([]);
  });
});
