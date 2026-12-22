// The parts of the chats' transcripts that the window holds. A chat opens with its newest lines; the rest comes when somebody
// goes there. Between two parts lines can be missing: rows.ts puts a place there that loads them. Pure but for the context.
import { createContext } from 'react';
import type { Id, PartOf, TranscriptEvent, TranscriptItem, TranscriptPart } from '../../shared/protocol';

export const PANEL_LINES = 300; // a chat that opens
export const CARD_LINES = 40; // what a card on the map says of a chat
const MORE = 100; // lines before those in which a row is looked for that begins there
const BEGINS = new Set<TranscriptItem['type']>(['user_text', 'assistant_text', 'turn_end', 'error', 'note']);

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

// A chat that nobody looks at: what its card needs, as the engine's newest part would have it (counts in history.ts). These
// are its newest lines, and of those before them the ones that still count. waits: its own requests, which outlive a turn.
// The same again when nothing goes.
export function shortened(held: Lines, waits: readonly string[] = []): Lines {
  const { events } = held;
  const run = present(events).length;
  let from = events.length - Math.min(run, CARD_LINES);
  const down = events.length - Math.min(run, CARD_LINES + MORE);
  while (from > down && !BEGINS.has(events[from]!.item.type)) from--;
  if (!from) return held;
  const [gone, kept] = [events.slice(0, from), events.slice(from)];
  const was = held.past ?? NO_PAST;
  const old = merge(was.lead, gone);
  const lead = new Set(agentsOf(kept, old));
  const lastOf = (type: TranscriptItem['type']) => old.findLast((e) => e.item.type === type);
  const add = (e: TranscriptEvent | undefined) => e && lead.add(e);
  const has = (type: TranscriptItem['type']) => kept.some((e) => e.item.type === type);
  if (!has('user_text')) add(lastOf('user_text'));
  if (!has('assistant_text')) add(lastOf('assistant_text'));
  const inTurn = !has('turn_end');
  const ended = lastOf('turn_end');
  if (inTurn) add(ended);
  const last = (kept.findLast((e) => e.item.type === 'turn_end') ?? ended)?.item;
  const open = (last?.type === 'turn_end' && last.open) || []; // what agents that work on asked in a turn that is over
  for (const e of old) {
    const { item } = e;
    const asks = item.type === 'permission_request' || item.type === 'permission_about' || item.type === 'permission_closed' || item.type === 'question' || item.type === 'question_answered';
    // Where the turn began, and what it asked; an own request of the app stays longer.
    if (inTurn && (e.seq === (ended?.seq ?? 0) + 1 || (asks && e.seq > (ended?.seq ?? 0)))) lead.add(e);
    else if ((asks && open.includes(item.requestId)) || (item.type === 'permission_request' && waits.includes(item.requestId))) lead.add(e);
  }
  return { events: kept, past: { lead: [...lead].sort((a, b) => a.seq - b.seq), before: Math.max(was.before, kept[0]!.seq), asked: askedOf(gone, held.past) } };
}

// How a view asks for lines, and says that it shows some: those of its chat stay then. only: asked when the part is there, and
// true when it takes the place of all that is held.
export interface Loader {
  read(chatId: Id, of: PartOf): Promise<TranscriptPart>; // for the view alone
  load(chatId: Id, of: PartOf, only?: () => boolean): Promise<void>;
  reading: { current: Id | null };
}
export const LoadLines = createContext<Loader>({ read: () => Promise.resolve({ events: [], lead: [] }), load: () => Promise.resolve(), reading: { current: null } });
