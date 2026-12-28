// Since when a chat waits for him. The map and Home order by it, and Home says it.
import { OWN_REQUESTS, type Chat, type IsoTime, type TranscriptEvent } from '../shared/protocol';

const time = (iso: IsoTime | null | undefined): number | null => (iso ? Date.parse(iso) : null);

// The oldest request that nobody answered.
const oldest = new WeakMap<readonly TranscriptEvent[], number | null>();
export function askedAt(lines: readonly TranscriptEvent[] = []): number | null {
  let at = oldest.get(lines);
  if (at === undefined) {
    const open = new Map<string, number>();
    const own = new Set<string>(); // of the app itself: they outlive the turn
    for (const { item, at: when } of lines) {
      if (item.type === 'permission_request' || item.type === 'question') {
        if (!open.has(item.requestId)) open.set(item.requestId, Date.parse(when));
        if (item.type === 'permission_request' && OWN_REQUESTS.includes(item.tool)) own.add(item.requestId);
      } else if (item.type === 'permission_closed' || item.type === 'question_answered') open.delete(item.requestId);
      else if (item.type === 'turn_end') for (const id of open.keys()) if (!own.has(id) && !item.open?.includes(id)) open.delete(id);
    }
    oldest.set(lines, (at = open.size ? Math.min(...open.values()) : null));
  }
  return at;
}

// isCut: the quit of the app cut it off, which the app wrote down as a note. null: nobody tells, as of a question on its own screen.
// Never the time of its last turn: that ended before it began to ask.
type Asks = Pick<Chat, 'asksTrust' | 'screenWaits' | 'state' | 'needs' | 'step' | 'words'>;
export function waitsSince(c: Asks, isCut: boolean, lines: readonly TranscriptEvent[] | undefined): number | null {
  if (isCut) return time(lines?.findLast((e) => e.item.type === 'note')?.at);
  // Its lines can come after it, and it can ask in its last answer: the engine tells both.
  const told = c.screenWaits ? null : (c.words?.asks?.at ?? (c.state === 'asked_you' ? c.words?.said?.at : null));
  return time(c.asksTrust?.since) ?? askedAt(lines) ?? time(told ?? c.needs?.[0]?.at ?? c.step?.since);
}
