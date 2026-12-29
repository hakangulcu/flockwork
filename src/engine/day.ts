// From when to when each chat of a project was at work, for the strip of the day on All projects: read from the lines that the app
// keeps of it, when the window asks. What no line proves is left out: a turn that ran outside the app has no end, a long silence in it
// may be the wait for an Allow in the terminal, and the Mac may have slept.
import { setImmediate as breath } from 'node:timers/promises';
import type { Chat, Id, IsoTime, ProjectDay } from '../shared/protocol.js';
import { atWork } from '../shared/map-data.js';
import { ASKS } from './outside.js';
import type { Store } from './store.js';
import { SLOT_MS } from './use.js';

const SHORT_MS = 3 * 60_000; // what lies closer together is one stretch
const TRUST_MS = 10 * 60_000; // a model can think for so long without a line, and then its turn goes on
const LONGEST_MS = 3 * 86_400_000; // nobody asks for more
const SLICE_MS = 12; // of work before the engine may do something else

export interface DayLine {
  at: number;
  // order: a turn begins. said: the turn may be over with it. goes: any other sign of work. asks: the user has to answer, until the `back`
  // with its id. end: the app ran this turn, and it is over.
  is: 'order' | 'said' | 'goes' | 'call' | 'back' | 'asks' | 'end';
  id?: string;
}
export interface Span {
  from: number;
  to: number;
  open?: true; // it is at work now
}

export interface About {
  from: number;
  now: number;
  works: boolean; // now
  own: boolean; // the app runs it
  worked(from: number, to: number): boolean; // the app saw it at work all this time
}

export function spansOf(lines: readonly DayLine[], { from, now, works, own, worked }: About): Span[] {
  const all = lines.toSorted((a, b) => a.at - b.at); // those of an agent can come in after what its chat did later
  // Whether the app runs the turn that this line is in, up to its known end.
  const known: boolean[] = [];
  let runs = works && own;
  for (let i = all.length - 1; i >= 0; i--) {
    if (all[i]!.is === 'end') runs = false;
    known[i] = runs;
    if (all[i]!.is === 'end') runs = true;
    else if (all[i]!.is === 'order') runs = false;
  }
  const out: Span[] = [];
  const asks = new Set<string | undefined>();
  let span: Span | null = null;
  let proven = false; // more than an order stands in it
  const close = () => {
    if (span && proven && span.to >= from) out.push({ ...span, from: Math.max(from, span.from) });
    span = null;
    proven = false;
  };
  // Whether it was at work between this line and the next one.
  const through = (i: number, to: number, goesOn: boolean): boolean => {
    const gap = to - all[i]!.at;
    if (gap <= SHORT_MS) return true;
    if (asks.size || !(known[i] || goesOn)) return false; // it waited for him, or nothing went on
    return gap <= TRUST_MS || (known[i]! && worked(all[i]!.at, to));
  };
  all.forEach((x, i) => {
    const before = all[i - 1];
    // Behind a call in a terminal it may have waited for his Allow as well: no line there says so.
    if (before && !through(i - 1, x.at, x.is !== 'order' && !['said', 'end', 'call'].includes(before.is))) close();
    if (span) span.to = x.at;
    else span = { from: x.at, to: x.at };
    proven ||= x.is !== 'order';
    if (x.is === 'asks') asks.add(x.id);
    else if (x.is === 'back') asks.delete(x.id);
    else if (x.is === 'order' || x.is === 'end') asks.clear();
  });
  const last = all.length - 1;
  if (works && span && through(last, now, true)) {
    span = { ...(span as Span), to: now, open: true };
    proven = true;
  }
  close();
  return out;
}

/* ---------- from the store ---------- */

// The lines of tools are most of all, and long. Their beginning says all that counts here.
const LINES = `SELECT at, CASE WHEN substr(item, 1, 14) = '{"type":"tool_' THEN substr(item, 1, 200) ELSE item END AS item FROM transcript WHERE chat_id = ? AND at >= ? ORDER BY seq`;
const TOOL = /^\{"type":"tool_(call|result)","callId":"([^"]*)"(?:,"name":"([^"]*)")?/;

function lineOf(at: number, item: string): DayLine | null {
  if (item.startsWith('{"type":"tool_')) {
    const [, is, id, name] = TOOL.exec(item) ?? [];
    return { at, is: is === 'result' ? 'back' : name && ASKS.includes(name) ? 'asks' : 'call', id };
  }
  const x = JSON.parse(item) as { type: string; goesOn?: true; within?: true; requestId?: string };
  switch (x.type) {
    case 'user_text':
      return { at, is: x.within ? 'goes' : 'order' };
    case 'assistant_text':
      return { at, is: x.goesOn ? 'goes' : 'said' };
    case 'thinking':
    case 'subagent':
      return { at, is: 'goes' };
    case 'permission_request':
    case 'question':
      return { at, is: 'asks', id: x.requestId };
    case 'permission_closed':
    case 'question_answered':
      return { at, is: 'back', id: x.requestId };
    case 'turn_end':
      return { at, is: 'end' };
    default:
      return null; // a note of the app, or a command that the user ran there
  }
}

export async function readDay(store: Store, chats: Iterable<Chat>, { projectId, since }: { projectId: Id; since: IsoTime }, now: number): Promise<ProjectDay> {
  const from = Math.max(Date.parse(since), now - LONGEST_MS);
  const first = new Date(from - TRUST_MS).toISOString(); // it may have begun before
  const last = store.db.prepare('SELECT at FROM transcript WHERE chat_id = ? ORDER BY seq DESC LIMIT 1');
  const lines = store.db.prepare(LINES);
  const slots = store.db.prepare('SELECT sum(ms) AS ms FROM worked WHERE chat_id = ? AND slot = ?');
  const out: ProjectDay = { projectId, from: new Date(from).toISOString(), to: new Date(now).toISOString(), chats: [] };
  let began = performance.now();
  for (const c of chats) {
    if (c.projectId !== projectId) continue;
    if (performance.now() - began > SLICE_MS) {
      await breath();
      began = performance.now();
    }
    if ((c.lastTurnAt ?? '') < first && String(last.get(c.id)?.at ?? '') < first) continue;
    const spans = spansOf(
      (lines.all(c.id, first) as { at: string; item: string }[]).flatMap((r) => lineOf(Date.parse(r.at), r.item) ?? []),
      {
        from,
        now,
        works: !c.removedAt && !c.closedAt && atWork(c),
        own: !c.found && !c.openElsewhere,
        worked: (a, b) => {
          for (let slot = Math.ceil(a / SLOT_MS); (slot + 1) * SLOT_MS <= b; slot++) if (Number(slots.get(c.id, slot)?.ms ?? 0) < 0.9 * SLOT_MS) return false;
          return true;
        },
      },
    );
    if (spans.length) out.chats.push({ chatId: c.id, spans: spans.map((s) => ({ ...s, from: new Date(s.from).toISOString(), to: new Date(s.to).toISOString() })) });
  }
  return out;
}
