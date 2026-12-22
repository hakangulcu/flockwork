// What two chats wrote each other, and the line of a chat at which one of these letters came in. Pure, but for the lines it asks for.
import type { Id, Message, PartOf, TranscriptEvent, TranscriptPart } from '../../shared/protocol';
import type { Model } from '../model';

const LETTERS = new Set(['ask', 'answer', 'tell', 'interrupt', 'open_chat']);

// The newest first.
export const lettersOf = (model: Model, a: Id, b: Id): Message[] =>
  model.messages.filter((m) => LETTERS.has(m.kind) && !m.byApp && m.status !== 'dropped' && ((m.from === a && m.to === b) || (m.from === b && m.to === a))).reverse();

// How many there are in all, also those that the window does not hold.
export function countOf(model: Model, a: Id, b: Id, held: number): number {
  const p = model.app.pairs.find((x) => (x.a === a && x.b === b) || (x.a === b && x.b === a));
  return Math.max(held, (p?.sent ?? 0) + (p?.got ?? 0));
}

const isIt = (m: Message) => (e: TranscriptEvent) => e.item.type === 'user_text' && e.item.messageId === m.id;
const STEPS = 20;

// By its id among the lines around the time at which it was sent: the lines of a long chat are halved, not read. Without the id
// (what ran outside has none) the first line from the same sender after that time. null: it never came in, or its line is gone.
export async function lineOf(m: Message, held: readonly TranscriptEvent[], read: (of: PartOf) => Promise<Pick<TranscriptPart, 'events'>>): Promise<number | null> {
  const here = held.find(isIt(m));
  if (here) return here.seq;
  let events = (await read({ before: null })).events;
  let [low, high] = [1, events[0]?.seq ?? 0]; // it is not before low; what is after high was looked at
  for (let i = 0; i < STEPS; i++) {
    const found = events.find(isIt(m));
    if (found) return found.seq;
    const [first, last] = [events[0], events.at(-1)];
    if (!first || !last) return null;
    if (first.at <= m.at && last.at >= m.at) break;
    if (first.at > m.at) high = Math.min(high, first.seq);
    else low = Math.max(low, last.seq);
    if (high - low <= 1) break;
    events = (await read({ at: Math.floor((low + high) / 2) })).events;
  }
  return events.find((e) => e.at >= m.at && e.item.type === 'user_text' && e.item.from === m.from)?.seq ?? null;
}
