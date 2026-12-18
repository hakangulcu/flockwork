// Loading a chat's transcript from the engine.
import type { Id, TranscriptEvent, WindowCommandBody } from '../../shared/protocol';

export const TRANSCRIPT_PAGE = 2000; // the engine returns at most this many events per call

export async function fetchTranscript(send: (body: WindowCommandBody) => Promise<unknown>, chatId: Id, afterSeq = 0): Promise<TranscriptEvent[]> {
  const all: TranscriptEvent[] = [];
  for (let after = afterSeq; ; ) {
    const data = await send({ type: 'get_transcript', chatId, afterSeq: after });
    const page = Array.isArray(data) ? (data as TranscriptEvent[]) : [];
    all.push(...page);
    const last = page[page.length - 1];
    if (page.length < TRANSCRIPT_PAGE || !last || last.seq <= after) return all;
    after = last.seq;
  }
}

// The last seq the window holds without a gap from the start: a fetch goes on from there, so what is held is not
// fetched again (live events can arrive before the older ones were loaded).
export function heldThrough(events: readonly TranscriptEvent[] | undefined): number {
  let n = 0;
  for (const e of events ?? []) {
    if (e.seq !== n + 1) break;
    n = e.seq;
  }
  return n;
}
