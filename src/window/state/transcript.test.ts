import { describe, expect, it } from 'vitest';
import type { TranscriptEvent, WindowCommandBody } from '../../shared/protocol';
import { TRANSCRIPT_PAGE, fetchTranscript, heldThrough } from './transcript';

describe('fetchTranscript', () => {
  it('asks for more until a page comes back short, so long chats arrive whole', async () => {
    const total = TRANSCRIPT_PAGE * 2 + 5;
    const all: TranscriptEvent[] = Array.from({ length: total }, (_, i) => ({
      chatId: 'c1',
      seq: i + 1,
      at: '2026-12-17T12:00:00Z',
      item: { type: 'assistant_text', text: String(i + 1) },
    }));
    const calls: number[] = [];
    const send = async (body: WindowCommandBody) => {
      if (body.type !== 'get_transcript') throw new Error('unexpected');
      calls.push(body.afterSeq);
      return all.filter((e) => e.seq > body.afterSeq).slice(0, TRANSCRIPT_PAGE);
    };
    const got = await fetchTranscript(send, 'c1');
    expect(got.map((e) => e.seq)).toEqual(all.map((e) => e.seq));
    expect(calls).toEqual([0, TRANSCRIPT_PAGE, TRANSCRIPT_PAGE * 2]);
  });

  it('goes on after what the window already holds without a gap', () => {
    const ev = (seq: number): TranscriptEvent => ({ chatId: 'c1', seq, at: '2026-12-17T12:00:00Z', item: { type: 'assistant_text', text: '' } });
    expect(heldThrough([1, 2, 3].map(ev))).toBe(3);
    // Live events 9 and 10 arrived before 4..8 were loaded: fetch after 3.
    expect(heldThrough([1, 2, 3, 9, 10].map(ev))).toBe(3);
    expect(heldThrough([9, 10].map(ev))).toBe(0);
    expect(heldThrough(undefined)).toBe(0);
  });
});
