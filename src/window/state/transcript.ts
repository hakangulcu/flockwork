// The parts of the chats' transcripts that the window holds. A chat opens with its newest lines; the rest comes when somebody
// goes there. Between two parts lines can be missing: rows.ts puts a place there that loads them. Pure but for the context.
import { createContext } from 'react';
import type { Id, PartOf, TranscriptEvent, TranscriptPart } from '../../shared/protocol';

export const PANEL_LINES = 300; // a chat that opens
export const CARD_LINES = 40; // what a card on the map says of a chat
const LET_GO = 1_000; // lines of a chat that nobody looks at; it keeps its newest ones

// Of the lines before the ones held: those that still count (TranscriptPart.lead), and how many messages came before `before`.
export interface Past {
  lead: TranscriptEvent[];
  before: number;
  asked: number;
}
const NO_PAST: Past = { lead: [], before: 0, asked: 0 };

export interface Lines {
  events: TranscriptEvent[]; // in order, each once
  past?: Past;
}

// Two lists in order as one, without what is in both. The same list again when nothing is new.
export function merge(list: TranscriptEvent[], more: readonly TranscriptEvent[]): TranscriptEvent[] {
  if (!more.length) return list;
  if (!list.length || list.at(-1)!.seq < more[0]!.seq) return [...list, ...more];
  const out: TranscriptEvent[] = [];
  let i = 0;
  for (const e of more) {
    while (i < list.length && list[i]!.seq < e.seq) out.push(list[i++]!);
    if (list[i]?.seq !== e.seq) out.push(e);
  }
  while (i < list.length) out.push(list[i++]!);
  return out.length === list.length ? list : out;
}

// newest: the part is the end of the chat. only: what the window held before goes, but for what came since.
export function takePart(held: Lines | undefined, part: TranscriptPart, newest = false, only = false): Lines {
  const last = part.events.at(-1)?.seq ?? 0;
  const had = held?.events ?? [];
  const events = only ? merge(part.events, had.filter((e) => e.seq > last)) : merge(had, part.events);
  const was = held?.past ?? NO_PAST;
  const past = newest ? { lead: merge(agentsOf(events, was.lead), part.lead), before: part.events[0]?.seq ?? 0, asked: part.asked ?? 0 } : part.lead.length ? { ...was, lead: merge(was.lead, part.lead) } : held?.past;
  return { events, past };
}

// Of the older lines, those of the agents whose steps are among these, and of the agents above them.
function agentsOf(events: readonly TranscriptEvent[], lead: readonly TranscriptEvent[]): TranscriptEvent[] {
  const ids = new Set<string>();
  const above = ({ item }: TranscriptEvent) => item.type === 'tool_call' && item.subagentOf && ids.add(item.subagentOf);
  if (!lead.length) return [];
  events.forEach(above);
  for (let n = -1; n !== ids.size; ) {
    n = ids.size;
    for (const e of lead) if (e.item.type === 'tool_call' && ids.has(e.item.callId)) above(e);
  }
  return lead.filter(({ item }) => (item.type === 'tool_call' || item.type === 'tool_result' || item.type === 'subagent') && ids.has(item.callId));
}

// What a chat stands at: its newest lines, as far back as none is missing, and the older ones that still count.
export function present(events: TranscriptEvent[], past?: Past): TranscriptEvent[] {
  let from = events.length - 1;
  while (from > 0 && events[from - 1]!.seq === events[from]!.seq - 1) from--;
  const run = from > 0 ? events.slice(from) : events;
  return past?.lead.length ? merge(run, past.lead) : run;
}

// What one agent did (PartOf.agent), with what came since. Null: lines between the two are missing, so it is to be read again.
export function withSince(read: TranscriptPart, events: TranscriptEvent[]): TranscriptEvent[] | null {
  const run = present(events);
  const through = read.through ?? 0;
  if (run.length && run[0]!.seq > through + 1) return null;
  return merge(merge(read.lead, read.events), run.filter((e) => e.seq > through));
}

// The same agent read again: the older steps that were loaded before stay, unless some between the two are missing.
export function readAgain(was: TranscriptPart | null, part: TranscriptPart): TranscriptPart {
  if (!was || !part.more || (part.events[0]?.seq ?? 0) > (was.through ?? 0)) return part;
  return { ...part, events: merge(was.events, part.events), lead: merge(was.lead, part.lead), more: was.more };
}

// How many messages the chat got.
export const askedOf = (events: readonly TranscriptEvent[], past: Past = NO_PAST): number => past.asked + events.filter((e) => e.item.type === 'user_text' && e.seq >= past.before).length;

// The chats that hold more than a card needs while nobody looks at their lines.
export const tooLong = (transcripts: Record<Id, TranscriptEvent[]>, reading: Id | null): Id[] => Object.keys(transcripts).filter((id) => id !== reading && transcripts[id]!.length > LET_GO);

// How a view asks for lines, and says that it shows some: those of its chat stay then. only: asked when the part is there, and
// true when it takes the place of all that is held.
export interface Loader {
  read(chatId: Id, of: PartOf): Promise<TranscriptPart>; // for the view alone
  load(chatId: Id, of: PartOf, only?: () => boolean): Promise<void>;
  reading: { current: Id | null };
}
export const LoadLines = createContext<Loader>({ read: () => Promise.resolve({ events: [], lead: [] }), load: () => Promise.resolve(), reading: { current: null } });
