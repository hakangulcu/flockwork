// The strip of the day in the head of a project: a line for each stretch in which a piece of work was at work, as the engine read it
// (engine/day.ts), as many on top of each other as went on at once. No look. Pure; Strip.tsx draws it.
import type { ChatAgent, Id, ProjectDay } from '../../shared/protocol';
import { clock } from '../model';

const MIN = 60_000;
const HOUR = 60 * MIN;
const JOINED = 3 * MIN; // a gap that is shorter is none
const FREE = 3 * MIN; // so long a line is free before the next stretch begins on it
export const READ_MS = 5 * MIN; // while somebody works, the engine is asked again so often
const LANES = 8;
const ROOM = 640; // px, about how wide the strip is
const LEAST = 5; // px of a stretch
const LABEL = 70; // px between the words of two hours
const END = 45; // px of the word at the right end

// A piece of work as the page knows it now. at: since when it asks him. failed: when a chat of it did.
export interface Worker {
  key: string;
  name: string;
  chats: readonly Id[];
  is: 'works' | 'asks' | 'over';
  at: number | null;
  failed: number | null;
  job?: true; // of agents (shared/jobs.ts): where there is no room, it is left out before a piece
  agents?: readonly Stretch[]; // when agents of its jobs were at work, as the window knows it itself
}
type Stretch = Pick<ChatAgent, 'startedAt' | 'wokenAt' | 'endedAt' | 'lastAt' | 'state'>;
export interface Bar {
  key: string; // of the piece; of a chat that is on the page no more, its id
  name: string;
  from: number; // as drawn: a short one is drawn longer than it was
  to: number;
  since: number; // as it was
  until: number;
  is: Worker['is'] | 'failed';
  lane: number; // from above
  job?: true;
}
export interface Axis {
  from: number;
  to: number;
  hours: { at: number; says: string }[];
}

export const startOfDay = (now: number, back = 0): number => {
  const d = new Date(now);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - back).getTime();
};

const firstOf = (days: readonly ProjectDay[], from = 0): number => Math.min(...days.flatMap((d) => d.chats.flatMap((c) => c.spans.flatMap((s) => (Date.parse(s.to) >= from ? [Math.max(from, Date.parse(s.from))] : [])))));

// Since when the strip goes: midnight, and the one before until an hour has passed since the first work of today. days: what is known.
export function askedSince(days: readonly ProjectDay[], now: number): number {
  const today = startOfDay(now);
  return now - firstOf(days, today) >= HOUR ? today : startOfDay(now, 1);
}

// One for all projects of the page. null: nobody worked in this time, as far as the app knows.
export function axisOf(days: readonly ProjectDay[], since: number, now: number): Axis | null {
  const from = firstOf(days, since);
  if (from >= now) return null;
  const px = ROOM / (now - from);
  const step = [1, 2, 3, 4, 6, 12].find((h) => h * HOUR * px >= LABEL) ?? 24;
  const hours: Axis['hours'] = [];
  const d = new Date(from);
  d.setMinutes(0, 0, 0);
  // Hour by hour, as the clock goes on a day with 23 or 25 of them.
  for (; d.getTime() < now; d.setTime(d.getTime() + HOUR)) {
    const at = d.getTime();
    if (at < from || d.getHours() % step || (now - at) * px < END) continue;
    const says = clock(d.toISOString(), at);
    hours.push({ at, says: / [AP]M$/.test(says) ? says.replace(':00', '') : says });
  }
  return { from, to: now, hours };
}

// How many lines on top of each other a strip has room for. It is settled before the engine answers and holds then, so that no row below
// moves by that. read: what it answered before; else each piece that worked has a line of its own. known: the last turns that the window
// knows of (Column.known).
export function roomOf(read: ProjectDay | null, known: ProjectDay, workers: readonly Worker[], axis: Axis, nameOf: (chat: Id) => string | undefined): number {
  if (read) return Math.max(0, ...barsOf({ ...known, chats: [...read.chats, ...known.chats] }, workers, axis, nameOf).map((b) => b.lane + 1));
  const bars = barsOf(known, workers, axis, nameOf, Infinity);
  return Math.min(LANES, new Set(bars.map((b) => `${b.key} ${b.is === 'failed'}`)).size);
}

export function barsOf(day: ProjectDay, workers: readonly Worker[], { from, to }: Axis, nameOf: (chat: Id) => string | undefined, most = LANES): Bar[] {
  const of = new Map(workers.flatMap((w) => w.chats.map((id) => [id, w] as const)));
  const spans = new Map<string, { w: Worker; all: { from: number; to: number; open?: true }[] }>();
  for (const c of day.chats) {
    const name = of.has(c.chatId) ? '' : nameOf(c.chatId);
    const w = of.get(c.chatId) ?? (name && { key: c.chatId, name, chats: [c.chatId], is: 'over' as const, at: null, failed: null });
    if (!w) continue;
    const mine = spans.get(w.key) ?? { w, all: [] };
    spans.set(w.key, mine);
    mine.all.push(...c.spans.map((s) => ({ ...s, from: Date.parse(s.from), to: Date.parse(s.to) })));
  }
  // The engine says only when whole chats were at work. Of an agent that was called again nobody knows when it ended before.
  const fresh = to - Date.parse(day.to) <= 2 * READ_MS;
  for (const w of workers) {
    const all = (w.agents ?? []).flatMap((a) => {
      const began = Date.parse(a.wokenAt ?? a.startedAt);
      if (a.endedAt) return [{ from: began, to: Date.parse(a.endedAt) }];
      return a.state === 'working' ? [{ from: began, to: fresh ? to : Date.parse(a.lastAt ?? '') || began, open: true as const }] : [];
    });
    if (!all.length) continue;
    const mine = spans.get(w.key) ?? { w, all: [] };
    spans.set(w.key, mine);
    mine.all.push(...all);
  }
  for (const w of workers) if (!spans.has(w.key) && (w.at !== null || w.failed !== null)) spans.set(w.key, { w, all: [] });
  const least = (LEAST / ROOM) * (to - from);
  const bars = [...spans.values()].flatMap(({ w, all }): Omit<Bar, 'lane'>[] => {
    const its = { key: w.key, name: w.name, ...(w.job && { job: w.job }) };
    const joined: { from: number; to: number; open?: true }[] = [];
    for (const s of all.sort((a, b) => a.from - b.from)) {
      const last = joined.at(-1);
      if (!last || s.from - last.to >= JOINED) joined.push({ ...s });
      else {
        last.to = Math.max(last.to, s.to);
        if (s.open) last.open = true;
      }
    }
    // What was at work when the engine read it goes on until now, as long as the piece does.
    const last = joined.at(-1);
    // Not when that was long ago: the Mac slept, or the window did, and nobody knows what went on.
    const works = w.is === 'works' && !!last?.open && fresh;
    if (works) last.to = to;
    const asks = w.is === 'asks' ? w.at : null;
    const bar = (from: number, to: number, is: Bar['is']) => ({ ...its, from, to, since: from, until: to, is });
    const past = joined.flatMap((s) => (asks !== null && s.from >= asks ? [] : [bar(s.from, asks === null ? s.to : Math.min(s.to, asks), works && s === last ? 'works' : 'over')]));
    // A failure is a mark: another chat of the piece can have gone on.
    return [...past, ...(w.failed === null ? [] : [bar(w.failed, w.failed, 'failed')]), ...(asks === null ? [] : [bar(asks, to, 'asks')])];
  });
  const drawn = bars.flatMap((b) => {
    if (b.to < from || b.from > to) return [];
    const end = Math.min(to, Math.max(b.to, Math.max(from, b.from) + least));
    return [{ ...b, from: Math.max(from, Math.min(b.from, end - least)), to: end }];
  });
  // More than have room at once: pieces come before jobs, then who works, who asks and what failed, then the longest.
  const rank = { works: 0, asks: 1, failed: 2, over: 3 };
  const kept: typeof drawn = [];
  const crowd = (b: (typeof drawn)[number]) => Math.max(...[b, ...kept].map((x) => (x.from >= b.from && x.from < b.to + FREE ? kept.filter((k) => k.from <= x.from && k.to + FREE > x.from).length : 0)));
  for (const b of drawn.toSorted((a, c) => Number(!!a.job) - Number(!!c.job) || rank[a.is] - rank[c.is] || c.to - c.from - (a.to - a.from))) if (crowd(b) < most) kept.push(b);
  const free: number[] = [];
  return kept
    .sort((a, b) => a.from - b.from || b.to - a.to || a.key.localeCompare(b.key))
    .map((b) => {
      const at = free.findIndex((t) => t <= b.from);
      const lane = at < 0 ? free.length : at;
      free[lane] = b.to + FREE;
      return { ...b, lane };
    });
}
