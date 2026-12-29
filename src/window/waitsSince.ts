// Since when a chat waits for him, and when one stopped before it was done. All pages take these times from here.
import { staysCutOff } from '../shared/cuts';
import { WAITS_FOR_USER } from '../shared/describe';
import { canceledThere } from '../shared/says';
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

// When the quit of the app cut it off: the app wrote it down as a note, and keeps it in what it knows of the chat's words.
const cutSince = (c: { words?: Chat['words'] }, lines?: readonly TranscriptEvent[]): IsoTime | null => c.words?.cutAt ?? lines?.findLast((e) => e.item.type === 'note')?.at ?? null;

// When the last turn of one at rest ended before its time: he stopped it, here or in its terminal, or the app quit and he has
// looked at it since. null: it did not, or nobody knows.
export const haltedAt = (c: Chat): IsoTime | null => (c.state === 'stopped' ? c.stoppedAt : (canceledThere(c) ?? (staysCutOff(c) ? cutSince(c) : null))) ?? null;

// isCut: the quit of the app cut it off, and he has not looked. null: nobody tells, as of a question on its own screen.
// Never the time of its last turn, nor that of its last step: that ended before it began to ask.
type Asks = Pick<Chat, 'asksTrust' | 'screenWaits' | 'state' | 'needs' | 'step' | 'words'>;
export function waitsSince(c: Asks, isCut: boolean, lines: readonly TranscriptEvent[] | undefined): number | null {
  if (isCut) return time(cutSince(c, lines));
  // Its lines can come after it, and it can ask in its last answer: the engine tells both.
  const told = c.screenWaits ? null : (c.words?.asks?.at ?? (c.state === 'asked_you' ? c.words?.said?.at : null));
  return time(c.asksTrust?.since) ?? askedAt(lines) ?? time(told ?? c.needs?.[0]?.at ?? (c.step?.text === WAITS_FOR_USER ? c.step.since : null));
}
