import { describe, expect, it } from 'vitest';
import type { TranscriptEvent } from '../shared/protocol';
import { makeDemo } from './demo/data';
import { Model } from './model';
import { initialState, reduce } from './state/reducer';

const NOW = Date.parse('2026-12-17T12:00:00Z');

describe('open permission requests', () => {
  it('lists every request not answered yet, also after the engine moved the chat on from needs_permission', () => {
    const s0 = makeDemo(NOW).events.reduce(reduce, initialState);
    const at = '2026-12-17T12:00:00Z';
    const seq = s0.transcripts['c-code']!.at(-1)!.seq;
    const second: TranscriptEvent = {
      chatId: 'c-code',
      seq: seq + 1,
      at,
      item: { type: 'permission_request', requestId: 'perm-2', tool: 'Bash', input: { command: 'npm run lint' } },
    };
    const both = reduce(s0, { type: 'transcript', event: second });
    const open = (s: typeof both) => new Model(s.app!, s.transcripts, new Set(), NOW, s.answered).infoOf(s.app!.chats.find((c) => c.id === 'c-code')!).open;
    expect(open(both).map((p) => p.requestId)).toEqual(['perm-1', 'perm-2']);

    // The user answers the first; the engine reports the chat as working again.
    const answered = reduce(both, { type: 'permission_answered', chatId: 'c-code', requestId: 'perm-1' });
    const chat = answered.app!.chats.find((c) => c.id === 'c-code')!;
    const moved = reduce(answered, { type: 'chat', chat: { ...chat, state: 'working' } });
    expect(open(moved).map((p) => p.requestId)).toEqual(['perm-2']);

    // A finished turn ends every question of that turn.
    const ended = reduce(moved, {
      type: 'transcript',
      event: { chatId: 'c-code', seq: seq + 2, at, item: { type: 'turn_end', costUsd: null, inputTokens: null, outputTokens: null } },
    });
    expect(open(ended)).toEqual([]);
  });
});
