// What stands on the map, and what joins it: from the state of the app to things and lines. No places, no look. Pure.
// What did not change is the same object as last time, so it is neither drawn nor measured nor laid out again.
import { WAITS_FOR_USER } from '../../../shared/describe';
import { atWork, asksHim, pairKey, talks, teams, wordsOf, works, type MapAgent, type MapChat, type MapEvent, type MapState, type Team, type Work } from '../../../shared/map-data';
import type { Id, IsoTime, Provider, TranscriptEvent } from '../../../shared/protocol';
import { resultLine } from '../../../shared/result';

/* ---------- things: each has a place ---------- */

export interface Person {
  id: Id; // of a chat
  name: string;
}

export interface You {
  kind: 'you';
  id: typeof YOU;
  name: string; // what a screen reader says; so in all of them
  asks: Person[]; // the chats that wait for him
}
export interface ChatThing {
  kind: 'lead' | 'chat'; // lead: others work for it
  id: Id;
  name: string;
  title: string;
  task: string | null; // the name of the task it works on: many chats are only called Lead or Coder
  provider: Provider | null;
  account: string;
  is: 'works' | 'asks' | 'failed' | 'stopped' | 'waits' | 'rests' | 'gave'; // gave: it ended its turn, and he has not looked yet
  does: string; // its step, or what it asks; '' when it says nothing
  since: IsoTime | null; // of what it is
  quiet: IsoTime | null; // at work, but no sign since then
  said: string; // its last sentence. When it rests, that is its result
  waitsFor: Person | null;
  chats: number; // that it started
  agents: { working: number; late: number; done: number; failed: number; stopped: number };
  by: string | null; // who started it, when that one is not on this map
}
export interface TeamThing {
  kind: 'team';
  id: string;
  name: string;
  chat: Id;
  team: Team; // one that stands alone never is here
  results: Result[]; // the last ones, the newest first
}
export interface AgentThing {
  kind: 'agent';
  id: string;
  name: string;
  chat: Id;
  agent: MapAgent;
  late: boolean; // no sign for longer than is normal
  result: Result | null;
}
export interface OlderThing {
  kind: 'older';
  id: typeof OLDER;
  name: string;
  chats: Person[]; // the newest first
}
export interface Result {
  id: Id; // whose
  by: string;
  text: string;
  at: IsoTime;
}
export type Thing = You | ChatThing | TeamThing | AgentThing | OlderThing;

/* ---------- lines: each goes from one thing to another ---------- */

export interface LeadLine {
  kind: 'leads';
  id: string;
  from: string; // the things at its ends
  to: string;
  name: string;
  works: boolean; // something goes on at its far end
  words: string; // from him: what he said last to that chat; '' else
  at: IsoTime | null;
}
export interface TalkLine {
  kind: 'talks';
  id: string;
  from: string; // a chat; the same end always, whoever spoke last
  to: string;
  name: string;
  back: boolean; // the last word went from `to` to `from`
  speaker: string;
  listener: string;
  words: string; // the last ones; '' when the window does not have them any more
  at: IsoTime;
  count: number;
  fresh: boolean; // just now
  owed: { by: string; words: string; at: IsoTime } | null; // the oldest question without an answer
  message: Id | null; // to open it with
}
export type Tie = LeadLine | TalkLine;

export const YOU = 'you';
export const OLDER = 'older';
const FRESH_MS = 3 * 60_000;
const OLD_MS = 24 * 3_600_000;
const MANY = 24; // up to so many chats, all of them stand there
const RESULTS = 3;

export interface Scene {
  things: Thing[]; // in an order that holds, what is new behind
  ties: Tie[];
  at: ReadonlyMap<Id, string>; // on which thing a chat or an agent stands
  // To say next time what changed, and what stands there because it did before.
  parts: ReadonlyMap<Id, Part>;
  shown: ReadonlySet<Id>;
}
interface Part {
  chat: MapChat;
  key: string;
  teams: Team[];
  things: Thing[];
  ties: LeadLine[];
}

export interface Seen {
  project: Id;
  now: number;
  said: Readonly<Record<Id, string>>; // the last sentence of a chat, where the window has it
  all: boolean; // the old ones too
}

export function sceneOf(s: MapState, { project, now, said, all }: Seen, was: Scene | null = null): Scene {
  const chats = new Map(s.chats.map((c) => [c.id, c]));
  const accounts = new Map((s.accounts ?? []).map((a) => [a.id, a]));
  const tasks = new Map(s.tasks.map((t) => [t.id, t.name]));
  const groups = works(s, project);

  // Those of long ago are one thing together. Who stands there already stays, however old it gets meanwhile.
  const old = new Date(now - OLD_MS).toISOString();
  const many = groups.reduce((n, w) => n + w.chats.length, 0) > MANY;
  const rests = (w: Work) => many && !all && !w.atWork && !w.asks.length && w.lastAt < old && !w.chats.some((c) => was?.shown.has(c.id) || chats.get(c.id)!.unread);
  const [here, gone] = [groups.filter((w) => !rests(w)), groups.filter(rests)];
  const shown = new Set(here.flatMap((w) => w.chats.map((c) => c.id)));

  const orders = ordersOf(s);
  const parts = new Map<Id, Part>();
  const ties: Tie[] = [];
  const tick = Math.floor(now / 30_000); // of an agent at work one also says how long it has been silent
  for (const w of here) {
    const kids = new Map<Id, number>();
    for (const m of w.chats) if (m.by && m.by !== 'user') kids.set(m.by, (kids.get(m.by) ?? 0) + 1);
    for (const m of w.chats) {
      const c = chats.get(m.id)!;
      const waitsFor = c.waitingFor ? (chats.get(c.waitingFor)?.name ?? null) : null;
      const order = m.by === 'user' ? orders.get(c.id) : undefined;
      const live = c.agents?.some((a) => a.state === 'working');
      const boss = m.by && m.by !== 'user' ? (chats.get(m.by)?.name ?? m.byName) : m.by ? null : m.byName;
      const by = m.by && (m.by === 'user' || shown.has(m.by)) ? m.by : null;
      const more: More = { by, boss, task: (c.taskId && tasks.get(c.taskId)) || null, chats: kids.get(c.id) ?? 0, said: said[c.id] ?? '', waitsFor, order: order ?? null, provider: accounts.get(c.accountId)?.provider ?? null, account: accounts.get(c.accountId)?.name ?? '' };
      const key = JSON.stringify([more, live && tick]);
      const before = was?.parts.get(c.id);
      const part = before?.chat === c && before.key === key ? before : partOf(c, more, now, key, before);
      parts.set(c.id, part);
      ties.push(...part.ties);
    }
  }

  const at = new Map<Id, string>();
  for (const [id, p] of parts) {
    at.set(id, id);
    for (const t of p.teams) for (const a of t.agents) at.set(a.id, thingOf(id, t));
  }
  const nameOf = (id: Id) => chats.get(id)?.name ?? '';
  for (const t of talks(s, project, now)) {
    if (!shown.has(t.a) || !shown.has(t.b)) continue;
    const back = t.last?.from === t.b;
    const [speaker, listener] = back ? [nameOf(t.b), nameOf(t.a)] : [nameOf(t.a), nameOf(t.b)];
    const owed = t.owed[0];
    const words = t.last?.text ?? '';
    const count = t.sent + t.got;
    ties.push({
      kind: 'talks', id: talkId(t.a, t.b), from: t.a, to: t.b, back, speaker, listener, words, at: t.lastAt, count,
      name: `${speaker} to ${listener}${words && `: ${words}`} (${many2(count, 'message')})`,
      fresh: t.ageMs < FRESH_MS,
      owed: owed ? { by: nameOf(owed.by), words: owed.text, at: owed.at } : null,
      message: t.last?.messageId ?? null,
    });
  }

  const things: Thing[] = [...parts.values()].flatMap((p) => p.things);
  if (things.length || gone.length) {
    const asks = here.flatMap((w) => w.asks).map((id) => ({ id, name: nameOf(id) }));
    things.unshift({ kind: 'you', id: YOU, asks, name: asks.length ? `You. ${many2(asks.length, 'chat')} ${asks.length === 1 ? 'waits' : 'wait'} for you: ${asks.map((a) => a.name).join(', ')}` : 'You. Nobody waits for you' });
  }
  if (gone.length) {
    const list = gone.toSorted((a, b) => (a.lastAt < b.lastAt ? 1 : -1)).flatMap((w) => w.chats.map((c) => ({ id: c.id, name: nameOf(c.id) })));
    things.push({ kind: 'older', id: OLDER, chats: list, name: `${many2(list.length, 'older chat')}. Press Enter to show them` });
  }
  return { things: kept(things, was?.things), ties: kept(ties, was?.ties), at, parts, shown };
}

const thingOf = (chat: Id, t: Team) => `${chat}/${t.key}`;
export const talkId = (a: Id, b: Id) => `talk:${pairKey(a, b)}`;
export const leadId = (from: string, to: string) => `lead:${from}>${to}`;

// What a chat shows that does not stand in it.
interface More {
  by: Id | 'user' | null; // who started it, if that one is on this map
  boss: string | null; // the name of that chat
  task: string | null;
  chats: number;
  said: string;
  waitsFor: string | null;
  order: Order | null;
  provider: Provider | null;
  account: string;
}

function partOf(c: MapChat, { by, boss, task, chats, said, waitsFor, order, provider, account }: More, now: number, key: string, was: Part | undefined): Part {
  const all = teams(c, now, was?.teams);
  const agents = { working: 0, late: 0, done: 0, failed: 0, stopped: 0 };
  for (const t of all) for (const k of Object.keys(agents) as (keyof typeof agents)[]) agents[k] += t[k];
  const is = stateOf(c);
  const asks = is === 'asks';
  const me: ChatThing = {
    kind: chats || all.length ? 'lead' : 'chat', id: c.id, title: c.name, task, provider, account, is,
    does: (asks && (c.openRequests?.[0]?.question ?? c.needs?.[0]?.what ?? c.screenWaits)) || (c.step?.text === WAITS_FOR_USER ? '' : (c.step?.text ?? '')),
    since: c.step?.since ?? c.lastTurnAt, quiet: is === 'works' ? c.quietSince : null, said,
    waitsFor: c.waitingFor && waitsFor !== null ? { id: c.waitingFor, name: waitsFor } : null, chats, agents,
    by: by ? null : boss, name: '',
  };
  me.name = readerOf(me);
  const things: Thing[] = [me];
  const ties: LeadLine[] = [];
  const line = (from: string, to: string, name: string, works: boolean, o: Order | null = null) => ties.push({ kind: 'leads', id: leadId(from, to), from, to, name, works, words: o?.words ?? '', at: o?.at ?? null });
  if (by === 'user') line(YOU, c.id, `You lead ${c.name}`, atWork(c), order);
  else if (by) line(by, c.id, `${boss ?? 'A chat'} leads ${c.name}`, atWork(c));
  const holds = new Map(all.flatMap((t) => t.agents.map((a) => [a.id, t] as const)));
  for (const t of all) {
    const id = thingOf(c.id, t);
    const results = t.agents.flatMap((a): Result[] => (a.result && a.endedAt ? [{ id: a.id, by: a.name, text: a.result, at: a.endedAt }] : [])).sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, RESULTS);
    if (t.single) things.push({ kind: 'agent', id, chat: c.id, agent: t.agents[0]!, late: !!t.late, result: results[0] ?? null, name: `${t.name}, agent of ${c.name}: ${agentIs(t.agents[0]!, !!t.late)}` });
    else things.push({ kind: 'team', id, chat: c.id, team: t, results, name: `${t.name}, ${t.agents.length} agents of ${c.name}: ${countsOf(t)}` });
    const under = t.by ? holds.get(t.by) : undefined;
    line(under && under !== t ? thingOf(c.id, under) : c.id, id, `${c.name} leads ${t.name}`, t.working > 0);
  }
  return { chat: c, key, teams: all, things: kept(things, was?.things), ties: kept(ties, was?.ties) };
}

function stateOf(c: MapChat): ChatThing['is'] {
  if (asksHim(c)) return 'asks';
  if (c.state === 'crashed' || c.state === 'account_limit') return 'failed';
  if (c.state === 'stopped') return 'stopped';
  if (c.state === 'waiting_for_chat') return 'waits';
  if (atWork(c)) return 'works';
  return c.state === 'finished_unread' && c.unread ? 'gave' : 'rests';
}

const IS: Record<ChatThing['is'], string> = { works: 'at work', asks: 'waits for you', failed: 'failed', stopped: 'stopped', waits: 'waits for', rests: 'nothing to do', gave: 'is done' };
const many2 = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`;
const countsOf = (t: { working: number; late: number; done: number; failed: number; stopped: number }) =>
  [[t.working, 'at work'], [t.late, 'silent for long'], [t.done, 'done'], [t.failed, 'failed'], [t.stopped, 'stopped']].flatMap(([n, w]) => (n ? [`${n} ${w}`] : [])).join(', ');
const agentIs = (a: MapAgent, late: boolean) => (a.state === 'working' ? (late ? 'silent for long' : (a.step ?? 'at work')) : a.state) + (a.result ? `. ${a.result}` : '');
function readerOf(c: ChatThing): string {
  const agents = countsOf(c.agents);
  const is = c.is === 'waits' ? `waits for ${c.waitsFor?.name ?? 'a chat'}` : IS[c.is];
  return [`${c.title}${c.task ? `, ${c.task}` : ''}, ${is}`, c.does, c.chats && `leads ${many2(c.chats, 'chat')}`, agents && `agents: ${agents}`, c.said].filter(Boolean).join('. ');
}

interface Order {
  words: string;
  at: IsoTime;
}
// The last thing he said to each chat.
function ordersOf(s: MapState): Map<Id, Order> {
  const out = new Map<Id, Order>();
  for (const m of s.messages) if (m.from === 'user' && m.kind === 'user' && !m.byApp && m.status !== 'dropped' && m.status !== 'failed') out.set(m.to, { words: wordsOf(m), at: m.at });
  return out;
}

/* ---------- what a chat said last ---------- */

const sentences = new WeakMap<readonly TranscriptEvent[], string>();
// The same object while nobody said anything new: then nothing at all is worked out again for a new line of a transcript.
export function lastSaid(all: Readonly<Record<Id, readonly TranscriptEvent[]>>, was: Record<Id, string>): Record<Id, string> {
  const out: Record<Id, string> = {};
  for (const [id, lines] of Object.entries(all)) {
    let text = sentences.get(lines);
    if (text === undefined) {
      const item = lines.findLast((e) => e.item.type === 'assistant_text')?.item;
      sentences.set(lines, (text = item?.type === 'assistant_text' ? resultLine(item.text) : ''));
    }
    if (text) out[id] = text;
  }
  const keys = Object.keys(out);
  return keys.length === Object.keys(was).length && keys.every((k) => out[k] === was[k]) ? was : out;
}

/* ---------- what stays the same ---------- */

const SOON = 30_000;
// The last sign of life says the same for half a minute: a new one alone changes nothing that one sees.
export function same(a: unknown, b: unknown, key = ''): boolean {
  if (Object.is(a, b)) return true;
  if (key === 'lastAt' && typeof a === 'string' && typeof b === 'string') return Math.abs(Date.parse(a) - Date.parse(b)) < SOON;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b || Array.isArray(a) !== Array.isArray(b)) return false;
  const [x, y] = [a as Record<string, unknown>, b as Record<string, unknown>];
  const keys = Object.keys(x);
  return keys.length === Object.keys(y).length && keys.every((k) => k in y && same(x[k], y[k], k));
}

// Those that say the same as before are the same objects; and all of them together the same list.
export function kept<T extends { id: string }>(now: T[], was: readonly T[] = []): T[] {
  const old = new Map(was.map((x) => [x.id, x]));
  const out = now.map((x) => {
    const o = old.get(x.id);
    return o && same(o, x) ? o : x;
  });
  return out.length === was.length && out.every((x, i) => x === was[i]) ? (was as T[]) : out;
}

/* ---------- what one touches ---------- */

// Each thing and line with what it is joined to: a line its ends, a thing its lines and who stands at their other ends.
export function neighbours(ties: readonly Tie[]): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  const add = (a: string, b: string) => {
    let of = out.get(a);
    if (!of) out.set(a, (of = new Set([a])));
    of.add(b);
  };
  for (const t of ties) {
    for (const [a, b] of [[t.from, t.to], [t.to, t.from], [t.id, t.from], [t.id, t.to], [t.from, t.id], [t.to, t.id]] as const) add(a, b);
  }
  return out;
}

/* ---------- what moves ---------- */

export interface Move {
  line: string; // along this one
  back: boolean; // from its far end
  is: MapEvent['is'];
  key: string;
}

// What just happened, as ways along lines. What has no line, or shows by itself (a stop, a failure, a new thing), moves nothing.
export function movesOf(all: readonly MapEvent[], scene: Scene, was: Scene | null): Move[] {
  const lines = new Map(scene.ties.map((t) => [t.id, t]));
  const into = new Map(scene.ties.flatMap((t) => (t.kind === 'leads' ? [[t.to, t] as const] : [])));
  const stood = new Set(was?.things.map((t) => t.id));
  return all.flatMap((e): Move[] => {
    const go = (t: Tie | undefined, back: boolean): Move[] => (t ? [{ line: t.id, back, is: e.is, key: e.key }] : []);
    const on = scene.at.get(e.who);
    if (e.is === 'came') return on && stood.has(on) ? go(into.get(on), false) : []; // a new thing comes out of its leader anyway
    if (e.is === 'stopped' || e.is === 'failed') return [];
    if (e.agent) return e.is === 'gave' && on ? go(into.get(on), true) : [];
    if (e.other === 'user') return go(lines.get(leadId(YOU, e.who)), true);
    if (!e.other) return [];
    if (e.who === 'user') return go(lines.get(leadId(YOU, e.other)), false);
    const talk = lines.get(talkId(e.who, e.other));
    return go(talk, talk?.from !== e.who);
  });
}
