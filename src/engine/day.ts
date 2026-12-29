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
const STEP = 100; // lines that are read at once
const TICK_MS = 75_000; // the app writes down once a minute who was at work
const MISSES_MS = SLOT_MS / 10; // so much of a slot may be missing: less than what is joined anyway

export interface DayLine {
  at: number;
  // order: a turn begins. said: the turn may be over with it. goes: any other sign of work. asks: the user has to answer, until the `back`
  // with its id, or until it is `closed`: he answered, or nobody can any more. end: the app ran this turn, and it is over. cut: the app
  // quit in this turn, and wrote that when it started again.
  is: 'order' | 'said' | 'goes' | 'call' | 'back' | 'asks' | 'closed' | 'end' | 'cut';
  id?: string;
  more?: true; // of an end: agents of it went on
  key?: string; // the same in two chats: one is a copy of the other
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
  born?: number; // it was not there before
  worked(from: number, to: number, rests: readonly Rest[]): boolean; // the app saw it at work all this time. rests: when it surely was not
}
export type Rest = readonly [from: number, to: number];

export function spansOf(lines: readonly DayLine[], { from, now, works, own, born, worked }: About): Span[] {
  const all = lines.toSorted((a, b) => a.at - b.at); // those of an agent can come in after what its chat did later
  // Whether the app runs the turn that this line is in, up to its known end.
  const known: boolean[] = [];
  let runs = works && own;
  for (let i = all.length - 1; i >= 0; i--) {
    const over = all[i]!.is === 'end' || all[i]!.is === 'cut';
    if (over) runs = false;
    known[i] = runs;
    if (over) runs = true;
    else if (all[i]!.is === 'order') runs = false;
  }
  const rests: Rest[] = [[-Infinity, born ?? -Infinity], ...(works ? [[now - TICK_MS, Infinity] as const] : [])];
  all.forEach((x, i) => {
    const next = all[i + 1];
    if (x.is === 'end' && !x.more && (next ? next.is === 'order' : !works)) rests.push([x.at, next?.at ?? Infinity]);
  });
  const out: Span[] = [];
  const asks = new Set<string | undefined>();
  let span: Span | null = null;
  let proven = false; // more than an order stands in it
  let answered = false; // it began with an answer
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
    return known[i] ? worked(all[i]!.at, to, rests) : gap <= TRUST_MS; // of its own turns the app knows it
  };
  all.forEach((x, i) => {
    const before = all[i - 1];
    if (x.is === 'cut') {
      close();
      asks.clear();
      return;
    }
    if (x.is === 'closed' && !asks.has(x.id)) return; // written when its turn was over already
    // Behind a call in a terminal it may have waited for his Allow as well: no line there says so.
    if (before && !through(i - 1, x.at, x.is !== 'order' && !['said', 'end', 'call', 'closed'].includes(before.is))) close();
    // An answer proves nothing by itself: what comes behind it does.
    if (!span) [span, answered] = [{ from: x.at, to: x.at }, x.is === 'closed'];
    else if (x.is === 'order' && answered && !proven) span = { from: x.at, to: x.at };
    else if (x.is !== 'closed') span.to = x.at;
    proven ||= !['order', 'closed'].includes(x.is);
    if (x.is === 'asks') asks.add(x.id);
    else if (x.is === 'back' || x.is === 'closed') asks.delete(x.id);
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
const LINES = `SELECT at, CASE WHEN substr(item, 1, 14) = '{"type":"tool_' THEN substr(item, 1, 200) ELSE item END AS item FROM transcript WHERE chat_id = ? AND seq > ? AND seq <= ? AND at >= ? ORDER BY seq`;
const TOOL = /^\{"type":"tool_(call|result)","callId":"([^"]*)"(?:,"name":"([^"]*)")?/;

function lineOf(at: number, item: string): DayLine | null {
  if (item.startsWith('{"type":"tool_')) {
    const [, is, id, name] = TOOL.exec(item) ?? [];
    return { at, is: is === 'result' ? 'back' : name && ASKS.includes(name) ? 'asks' : 'call', id };
  }
  const x = JSON.parse(item) as { type: string; goesOn?: true; within?: true; requestId?: string; cut?: string; open?: string[] };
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
      return { at, is: 'closed', id: x.requestId };
    case 'turn_end':
      return { at, is: x.cut === 'quit' ? 'cut' : 'end', ...(x.open?.length ? { more: true as const } : {}) };
    default:
      return null; // a note of the app, or a command that the user ran there
  }
}

export async function readDay(store: Store, chats: Iterable<Chat>, { projectId, since }: { projectId: Id; since: IsoTime }, now: number): Promise<ProjectDay> {
  const from = Math.max(Date.parse(since), now - LONGEST_MS);
  const first = new Date(from - TRUST_MS).toISOString(); // it may have begun before
  const last = store.db.prepare('SELECT seq, at FROM transcript WHERE chat_id = ? ORDER BY seq DESC LIMIT 1');
  const lines = store.db.prepare(LINES);
  const slots = store.db.prepare('SELECT sum(ms) AS ms FROM worked WHERE chat_id = ? AND slot = ?');
  const out: ProjectDay = { projectId, from: new Date(from).toISOString(), to: new Date(now).toISOString(), chats: [] };
  let began = performance.now();
  const pause = async () => {
    if (performance.now() - began <= SLICE_MS) return;
    await breath();
    began = performance.now();
  };
  // A session that was forked, or went on in a new file, has the lines of the first one, with their times: they count there only.
  const had = new Set<string>();
  for (const c of [...chats].filter((x) => x.projectId === projectId).sort((x, y) => (x.createdAt ?? '').localeCompare(y.createdAt ?? ''))) {
    await pause();
    const end = last.get(c.id) as { seq: number; at: string } | undefined;
    if (!end || ((c.lastTurnAt ?? '') < first && end.at < first)) continue;
    const all: DayLine[] = [];
    for (let seq = 0; seq < end.seq; seq += STEP) {
      for (const r of lines.all(c.id, seq, Math.min(seq + STEP, end.seq), first) as { at: string; item: string }[]) {
        const x = lineOf(Date.parse(r.at), r.item);
        if (x) all.push({ ...x, key: r.at + (x.id ? x.is + x.id : r.item.slice(0, 200)) });
      }
      await pause();
    }
    // He can write the same to two chats at once, and two turns can end at once. What was done or said is never the same.
    const twice = (x: DayLine) => !!x.key && had.has(x.key);
    const mine = all.some((x) => ['call', 'back', 'said'].includes(x.is) && twice(x)) ? all.filter((x) => !twice(x)) : all;
    for (const { key } of mine) if (key) had.add(key);
    const spans = spansOf(mine, {
      from,
      now,
      works: !c.removedAt && !c.closedAt && atWork(c),
      own: !c.found && !c.openElsewhere,
      ...(c.createdAt && all[0] && all[0].at >= Date.parse(c.createdAt) ? { born: Date.parse(c.createdAt) } : {}),
      // Of the slots at both ends only a part lies in this time: what is missing there counts, unless it surely rested then.
      worked: (a, b, rests) => {
        for (let slot = Math.floor(a / SLOT_MS); slot * SLOT_MS < b; slot++) {
          const [begins, ends] = [slot * SLOT_MS, (slot + 1) * SLOT_MS];
          const rested = rests.reduce((ms, [x, y]) => ms + Math.max(0, Math.min(y, ends) - Math.max(x, begins)), 0);
          if (SLOT_MS - rested - Number(slots.get(c.id, slot)?.ms ?? 0) > MISSES_MS) return false;
        }
        return true;
      },
    });
    if (spans.length) out.chats.push({ chatId: c.id, spans: spans.map((s) => ({ ...s, from: new Date(s.from).toISOString(), to: new Date(s.to).toISOString() })) });
  }
  return out;
}
