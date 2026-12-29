// What is true about the chats of a project, for the page that shows them together. No look. Pure: no React, no I/O.
// A page gives it the state it has (AppState) and the time, and keeps what it got for the next time:
//   const work = steady(works(app, projectId), was.work); // his chats, each with those it leads
//   const talk = steady(talks(app, projectId, now), was.talk); // one connection for each two chats, however old
//   const body = teams(chat, now, was.teams[chat.id]); // the agents of one chat as a few bodies
//   for (const e of events(was.app, app, now, transcripts)) move(e); // was.app null: the window just opened
// `key` is what a thing is for as long as it is there: its place and its React key belong to it. `steady` leaves what was
// there in its order and puts the new behind it, so nothing moves because something came. Chats are given by their id, agents
// as they stand in `chat.agents`. While the window is offline the state is old: draw it as not known, and keep `was`.
import { WAITS_FOR_USER } from './describe.js';
import type { AppState, Chat, ChatAgent, Id, IsoTime, Message, PairCount, TranscriptEvent } from './protocol.js';
import { ownWordsOf } from './about.js';
import { resultLine } from './result.js';
import { isPresent, nameOf } from './says.js';

/* ---------- what it reads ---------- */

// Also what only a newer engine says; without it the rest holds.
export type MapAgent = Omit<ChatAgent, 'state'> & {
  state: ChatAgent['state'] | 'stopped';
  lastAt?: IsoTime;
  result?: string;
  run?: { id: Id; name: string; phase: string };
};
export type MapChat = Omit<Chat, 'agents'> & {
  agents?: readonly MapAgent[];
  startedBy?: { chatId: Id | null; name: string | null } | null;
};
export type MapPair = PairCount & { sent?: number; got?: number; firstAt?: IsoTime; lastAt?: IsoTime };
export type MapState = Partial<Pick<AppState, 'accounts' | 'limits' | 'projects' | 'rules'>> &
  Pick<AppState, 'tasks' | 'messages'> & { chats: readonly MapChat[]; removedChats: readonly MapChat[]; pairs: readonly MapPair[] };

/* ---------- identity and order ---------- */

const inOrder = (x: string, y: string): number => (x < y ? -1 : x > y ? 1 : 0);
export const pairKey = (a: Id, b: Id): string => (a < b ? `${a}|${b}` : `${b}|${a}`);

// Those that were there in their old order, then the new ones.
export function steady<T extends { key: string }>(now: readonly T[], was: readonly { key: string }[] = []): T[] {
  const at = new Map(was.map((x, i) => [x.key, i]));
  return [...now].sort((x, y) => (at.get(x.key) ?? was.length) - (at.get(y.key) ?? was.length));
}

/* ---------- one chat ---------- */

const rests = (c: MapChat): boolean => c.state === 'idle' || c.state === 'finished_unread';
const asksThere = (c: MapChat): boolean => (!!c.found || c.openElsewhere) && c.step?.text === WAITS_FOR_USER;
const agentsAtWork = (c: MapChat): number => (c.agents ?? []).reduce((n, a) => n + Number(a.state === 'working'), 0);

// It waits for him: an answer, a permission, its screen, or something only he can do.
export const asksHim = (c: MapChat): boolean =>
  c.state === 'needs_permission' || c.state === 'asked_you' || !!c.screenWaits || !!c.openRequests?.length || !!c.needs?.length || asksThere(c);

// It or an agent of it does something now.
export const atWork = (c: MapChat): boolean => (c.state === 'starting' || c.state === 'working' || (rests(c) && agentsAtWork(c) > 0)) && !c.screenWaits && !c.asksTrust && !asksThere(c);
// Its CLI starts: nothing came from it yet (`stepNow` in the engine).
export const startsNow = (c: MapChat): boolean => c.state === 'starting' || (c.state === 'working' && c.step?.text === 'Starting');

// Its CLI went away with him, and an older engine calls that a failure of its agents.
const wasStopped = (c: MapChat, a: MapAgent): boolean => a.state === 'failed' && c.state === 'stopped' && !!c.stoppedAt && !!a.endedAt && a.endedAt >= c.stoppedAt;
const agentsOf = (c: MapChat): MapAgent[] => (c.agents ?? []).map((a) => (wasStopped(c, a) ? { ...a, state: 'stopped' } : a));

/* ---------- 1. the pieces of work ---------- */

export interface Starter {
  by: Id | 'user' | null; // null: a chat that is not in the app
  byName: string | null; // of that one, if known
  how: 'user' | 'app' | 'command' | 'claude_app'; // he did, or a chat: through the app, with a command, in the Claude app
}

// by: who leads it in this work, or a chat of another project that does. One that a chat started in the Claude app has a job of
// its own (Chat.startedBy), so it leads a work of its own: by is null, and byName says who started it.
export interface Member extends Starter {
  id: Id;
  depth: number; // 0: the chat that leads the work
}

export interface Work {
  key: Id; // the chat that leads it
  by: Starter['by']; // who started that one: 'user', a chat that does not lead it or is of another project; null: one that is gone
  taskId: Id | null;
  chats: Member[]; // the one that leads first, then each behind the one that started it
  atWork: number; // of the chats
  agents: number; // at work
  asks: Id[]; // the chats that wait for him
  lastAt: IsoTime; // when something last went on in it
}

const HIM: Starter = { by: 'user', byName: null, how: 'user' };

function starterOf(c: MapChat, known: ReadonlyMap<Id, MapChat>, gone: ReadonlyMap<Id, MapChat>): Starter {
  const id = c.parentId ?? c.startedBy?.chatId;
  if (id && id !== c.id) {
    const how = c.parentId ? (c.found === 'command' ? 'command' : 'app') : 'claude_app';
    return known.has(id) ? { by: id, byName: null, how } : { by: null, byName: gone.get(id)?.name ?? c.startedBy?.name ?? null, how };
  }
  return c.startedBy ? { by: null, byName: c.startedBy.name, how: 'claude_app' } : HIM;
}

const byId = (chats: readonly MapChat[]): Map<Id, MapChat> => new Map(chats.map((c) => [c.id, c]));

// The chats that count: not those of a task that is done.
function liveChats(s: MapState): Map<Id, MapChat> {
  const done = new Set(s.tasks.flatMap((t) => (t.status === 'done' ? [t.id] : [])));
  return byId(s.chats.filter((c) => !c.taskId || !done.has(c.taskId)));
}

// A found chat has the time when the app first saw it as its beginning: that says nothing about when it last did something.
const lastOf = (c: MapChat): IsoTime => {
  let at = (c.found && c.lastTurnAt) || c.createdAt;
  for (const x of [c.lastTurnAt, c.closedAt, c.step?.since, ...(c.agents ?? []).map((a) => a.endedAt ?? a.lastAt ?? a.startedAt)]) if (x && x > at) at = x;
  return at;
};

export function works(s: MapState, project: Id): Work[] {
  const known = liveChats(s);
  const gone = byId(s.removedChats);
  const own = [...known.values()].filter((c) => c.projectId === project).sort((a, b) => inOrder(a.createdAt, b.createdAt) || inOrder(a.id, b.id));
  const starters = new Map(own.map((c) => [c.id, starterOf(c, known, gone)]));
  const under = new Map<Id, MapChat[]>();
  const leads: MapChat[] = [];
  for (const c of own) {
    const { by, how } = starters.get(c.id)!;
    if (!by || !starters.has(by) || how === 'claude_app') leads.push(c);
    else if (under.has(by)) under.get(by)!.push(c);
    else under.set(by, [c]);
  }
  const placed = new Set<Id>();
  const workOf = (lead: MapChat): Work => {
    const w: Work = { key: lead.id, by: starters.get(lead.id)!.by, taskId: lead.taskId, chats: [], atWork: 0, agents: 0, asks: [], lastAt: lead.createdAt };
    const add = (c: MapChat, depth: number) => {
      if (placed.has(c.id)) return;
      placed.add(c.id);
      const from = starters.get(c.id)!;
      const starter = from.how === 'claude_app' ? known.get(from.by ?? '') : undefined;
      w.chats.push({ id: c.id, depth, ...from, ...(starter ? { by: null, byName: nameOf(starter) } : {}) });
      w.atWork += Number(atWork(c));
      w.agents += agentsAtWork(c);
      if (asksHim(c)) w.asks.push(c.id);
      const at = lastOf(c);
      if (at > w.lastAt) w.lastAt = at;
      for (const kid of under.get(c.id) ?? []) add(kid, depth + 1);
    };
    add(lead, 0);
    return w;
  };
  const out = leads.map(workOf);
  for (const c of own) if (!placed.has(c.id)) out.push(workOf(c)); // chats that name each other as their starter
  return out;
}

/* ---------- 2. who talks with whom ---------- */

export interface Said {
  messageId: Id;
  from: Id;
  to: Id;
  text: string; // what the sender wrote for him, else its first sentence
  at: IsoTime;
}

export interface Talk {
  key: string; // pairKey
  a: Id; // a < b
  b: Id;
  sent: number; // from a to b
  got: number; // from b to a
  firstAt: IsoTime;
  lastAt: IsoTime;
  ageMs: number; // since the last word
  last: Said | null; // null: it is older than the messages the window has
  owed: (Said & { by: Id; ageMs: number })[]; // questions without an answer, the oldest first; by: who owes it
  starter: Id | null; // which of the two started the other: they have that connection too
}

// Written by one chat to another, and not taken back or lost.
const between = (m: Message): boolean => m.from !== 'user' && m.from !== 'app' && m.to !== 'user' && m.from !== m.to && m.kind !== 'note' && m.kind !== 'shell' && m.status !== 'dropped' && m.status !== 'failed';

const sentences = new WeakMap<Message, { of: string; line: string }>(); // a message that changes is another object
// all: the messages of the window, to leave away what the sender puts before each of them.
export function wordsOf(m: Message, all?: readonly Message[]): string {
  const summary = m.summary?.replace(/\s+/g, ' ').trim();
  if (summary) return summary;
  const of = all ? ownWordsOf(m, all) : m.text;
  let said = sentences.get(m);
  if (said?.of !== of) sentences.set(m, (said = { of, line: resultLine(of) }));
  return said.line;
}
const saidOf = (m: Message, all: readonly Message[]): Said => ({ messageId: m.id, from: m.from, to: m.to, text: wordsOf(m, all), at: m.at });

// project: of one of the two at least. null: of all.
export function talks(s: MapState, project: Id | null, now: number): Talk[] {
  const known = liveChats(s);
  const none = new Map<Id, MapChat>();
  const pairs = new Map<Id, Map<Id, { talk: Talk; last: Message | null }>>(); // by a, then by b
  const pairOf = (x: Id, y: Id) => {
    const [a, b] = x < y ? [x, y] : [y, x];
    let to = pairs.get(a);
    if (!to) pairs.set(a, (to = new Map()));
    let p = to.get(b);
    if (!p) {
      const [ca, cb] = [known.get(a), known.get(b)];
      if (!ca || !cb || (project !== null && ca.projectId !== project && cb.projectId !== project)) return null;
      const starter = starterOf(cb, known, none).by === a ? a : starterOf(ca, known, none).by === b ? b : null;
      to.set(b, (p = { talk: { key: pairKey(a, b), a, b, sent: 0, got: 0, firstAt: '', lastAt: '', ageMs: 0, last: null, owed: [], starter }, last: null }));
    }
    return p;
  };
  const saw = (t: Talk, first: IsoTime, last: IsoTime) => {
    if (!t.firstAt || first < t.firstAt) t.firstAt = first;
    if (last > t.lastAt) t.lastAt = last;
  };
  const answered = new Set<Id>();
  const asks: Message[] = [];
  for (const m of s.messages) {
    if (m.kind === 'answer' && m.replyTo) answered.add(m.replyTo);
    if (!between(m)) continue;
    const p = pairOf(m.from, m.to);
    if (!p) continue;
    if (m.from === p.talk.a) p.talk.sent++;
    else p.talk.got++;
    saw(p.talk, m.at, m.at);
    if (!p.last || m.at >= p.last.at) p.last = m;
    if (m.kind === 'ask' && m.status !== 'answered') asks.push(m);
  }
  // The engine counts those that the window does not have, too.
  for (const c of s.pairs) {
    if (!c.sent && !c.got) continue;
    const p = pairOf(c.a, c.b);
    if (!p) continue;
    p.talk.sent = Math.max(p.talk.sent, c.sent ?? 0);
    p.talk.got = Math.max(p.talk.got, c.got ?? 0);
    if (c.firstAt && c.lastAt) saw(p.talk, c.firstAt, c.lastAt);
  }
  const age = (at: IsoTime) => Math.max(0, now - Date.parse(at));
  for (const m of asks) if (!answered.has(m.id)) pairOf(m.from, m.to)!.talk.owed.push({ ...saidOf(m, s.messages), by: m.to, ageMs: age(m.at) });
  const out: Talk[] = [];
  for (const to of pairs.values())
    for (const { talk, last } of to.values()) {
      if (!talk.lastAt) continue;
      talk.last = last && saidOf(last, s.messages);
      talk.ageMs = age(talk.lastAt);
      if (talk.owed.length > 1) talk.owed.sort((x, y) => inOrder(x.at, y.at));
      out.push(talk);
    }
  return out.sort((x, y) => inOrder(x.firstAt, y.firstAt) || inOrder(x.key, y.key));
}

/* ---------- 3. the agents of a chat ---------- */

export interface Team {
  key: string; // of one that stands alone: the agent's id
  name: string;
  single: boolean; // an agent that stands alone
  by: Id | null; // the agent that started all of them; null: the chat did, or several (each agent has its parentId)
  agents: MapAgent[]; // in the order they started
  odd: MapAgent[]; // those to look at first: what failed, the newest first, then who is late, the most silent first
  working: number; // with the late ones
  late: number; // at work, but without a sign for longer than the others of the team
  done: number;
  failed: number;
  stopped: number; // on purpose: no failure
  startedAt: IsoTime;
  lastAt: IsoTime; // the last sign or end of one of them
}

const BODY = 4; // so many of one kind are a team
const MANY = 8; // up to so many agents, those that fit nowhere stand alone
const REST = 'rest';
const LATE_MS = 5 * 60_000; // silent for less is normal, as for a chat
const LATEST_MS = 20 * 60_000; // for more never, also when all of them are
const MORE = 3; // times as silent as the others are

// The kinds that the CLIs come with, and the usual ones of his own, in words.
const KINDS: Record<string, string> = { explore: 'Looking things up', plan: 'Planning', 'general-purpose': 'All kinds of work', implementer: 'Building', researcher: 'Research', reviewer: 'Review', 'workflow-subagent': 'Workflow' };
const kindName = (kind: string): string => {
  const own = kind.split(':').at(-1)!; // "workbench:implementer"
  return KINDS[own.toLowerCase()] ?? own.replace(/[-_]+/g, ' ');
};

// What stands before the part that differs: "find: the store", "Fresh reader, picture a", "Reader 3".
const START = /^(.{2,60}?)(?::\s*(?=\S)|,\s+|\s+[-–—]\s+|\s+#?(?=\d+$))/u;
const startOf = (name: string): string | null => {
  const start = START.exec(name.trim())?.[1];
  return start && /\p{L}/u.test(start) ? start : null;
};

type Group = readonly [key: string, name: string];
const sameWords = (x: MapAgent, y: MapAgent) => x.name === y.name && x.kind === y.kind && x.parentId === y.parentId && !x.run === !y.run;

// was: what this said last time. A team stays one while somebody is in it, nobody changes teams, and the order holds.
export function teams(chat: MapChat, now: number, was: readonly Team[] = []): Team[] {
  const all = agentsOf(chat);
  if (!all.length) return [];
  const place = new Map(all.map((a, i) => [a.id, i]));
  const agentAt = (id: Id | null) => (id !== null && place.has(id) ? all[place.get(id)!] : undefined);
  const parentOf = (a: MapAgent) => (a.parentId === a.id ? undefined : agentAt(a.parentId));

  const had = new Map(was.filter((t) => !t.single).map((t) => [t.key, t.name]));
  const groups = new Map<string, { name: string; agents: MapAgent[] }>();
  let left = all;
  const put = (key: string, name: string, agents: readonly MapAgent[]) => {
    const g = groups.get(key);
    if (g) g.agents.push(...agents);
    else groups.set(key, { name: (key !== REST && had.get(key)) || name, agents: [...agents] });
  };
  const gather = (groupOf: (a: MapAgent) => Group | null, least: number) => {
    const found = new Map<string, { name: string; agents: MapAgent[] }>();
    for (const a of left) {
      const g = groupOf(a);
      if (!g) continue;
      const f = found.get(g[0]);
      if (f) f.agents.push(a);
      else found.set(g[0], { name: g[1], agents: [a] });
    }
    const taken = new Set<MapAgent>();
    for (const [key, { name, agents }] of found) {
      if (agents.length < least && !had.has(key) && !groups.has(key)) continue;
      put(key, name, agents);
      for (const a of agents) taken.add(a);
    }
    if (taken.size) left = left.filter((a) => !taken.has(a));
  };

  const stays = new Map(was.flatMap((t) => (t.single || t.key === REST ? [] : t.agents.map((a) => [a.id, { t, a }] as const))));
  gather((a) => {
    const at = stays.get(a.id);
    return at && sameWords(at.a, a) ? [at.t.key, at.t.name] : null;
  }, 1);
  gather((a) => (a.run ? [`run:${a.run.id}:${a.run.phase}`, [a.run.name, a.run.phase].filter(Boolean).join(', ')] : null), 1);
  gather((a) => {
    const start = startOf(a.name);
    return start === null ? null : [`start:${start.toLowerCase().replace(/\s+/g, ' ')}`, start];
  }, BODY);
  gather((a) => {
    const by = parentOf(a);
    return by ? [`by:${by.id}`, `For ${by.name}`] : null;
  }, BODY);
  gather((a) => (a.kind ? [`kind:${a.kind}`, kindName(a.kind)] : null), BODY);
  if (left.length >= BODY && all.length > MANY || (left.length && had.has(REST))) {
    put(REST, groups.size ? 'Others' : 'Agents', left);
    left = [];
  }

  const signs = signsOf(all, parentOf);
  const out = [...groups].map(([key, g]) => teamOf(key, g.name, false, g.agents.sort((a, b) => place.get(a.id)! - place.get(b.id)!), signs, parentOf, now, chat));
  for (const a of left) out.push(teamOf(a.id, a.name, true, [a], signs, parentOf, now, chat));
  return steady(out.sort((x, y) => place.get(x.agents[0]!.id)! - place.get(y.agents[0]!.id)!), was);
}

// When each that works last gave a sign: one that waits for its own agents is as silent as they are. Not known: it is not in it.
function signsOf(all: readonly MapAgent[], parentOf: (a: MapAgent) => MapAgent | undefined): Map<Id, number> {
  const signs = new Map<Id, number>();
  for (const a of all) {
    if (a.state !== 'working') continue;
    const at = a.lastAt ? Date.parse(a.lastAt) : Infinity;
    const seen = new Set<Id>();
    for (let up: MapAgent | undefined = a; up && !seen.has(up.id); up = parentOf(up)) {
      seen.add(up.id);
      signs.set(up.id, Math.max(signs.get(up.id) ?? 0, at));
    }
  }
  return signs;
}

function teamOf(key: string, name: string, single: boolean, agents: MapAgent[], signs: ReadonlyMap<Id, number>, parentOf: (a: MapAgent) => MapAgent | undefined, now: number, chat: MapChat): Team {
  const n = { working: 0, done: 0, failed: 0, stopped: 0 };
  const by = parentOf(agents[0]!);
  let [startedAt, lastAt, one] = [agents[0]!.startedAt, '', true];
  for (const a of agents) {
    n[a.state]++;
    const at = a.endedAt ?? a.lastAt ?? a.startedAt;
    if (at > lastAt) lastAt = at;
    if (a.startedAt < startedAt) startedAt = a.startedAt;
    one &&= parentOf(a) === by;
  }
  const silent = agents.flatMap((a) => (a.state === 'working' ? [{ a, ms: Math.max(0, now - signs.get(a.id)!) }] : [])).sort((x, y) => y.ms - x.ms);
  const normal = silent.length >= BODY ? silent[Math.floor(silent.length / 2)]!.ms * MORE : 0;
  const late = silent.filter(({ ms }) => ms >= Math.min(LATEST_MS, Math.max(LATE_MS, normal)));
  const failed = agents.filter((a) => a.state === 'failed' && isPresent(chat, a)).sort((x, y) => inOrder(y.endedAt ?? '', x.endedAt ?? ''));
  return { key, name, single, by: (one && by?.id) || null, agents, odd: [...failed, ...late.map(({ a }) => a)], ...n, late: late.length, startedAt, lastAt };
}

/* ---------- 4. what happened ---------- */

export interface MapEvent {
  key: string; // the same thing never has two
  is: 'came' | 'said' | 'gave' | 'stopped' | 'failed' | 'asks';
  at: IsoTime;
  who: Id | 'user'; // the chat or the agent it is about
  chat: Id; // the chat it stands in: the agent's, else `who` itself; of his own words the one they went to
  agent: boolean;
  // The other side. came: who started it; said, gave: who gets it; asks: 'user'; stopped, failed: who started it, so who misses
  // it. null: not in the app.
  other: Id | 'user' | null;
  text: string; // its name when it came, else its words; '' when the window has none
}

const FRESH_MS = 2 * 60_000; // what is older came late: loaded by scrolling, or read from a file that was found
const RANK: Record<MapEvent['is'], number> = { came: 0, said: 1, asks: 2, gave: 3, stopped: 4, failed: 4 };
const LISTS = ['accounts', 'limits', 'projects', 'rules', 'tasks', 'chats', 'messages', 'pairs'] as const;

// What happened between two states, the causes first. Nothing when the state came as a whole: the window opened, or it was
// connected again. transcripts: for the words of a chat that finished.
export function events(before: MapState | null, after: MapState, now = Date.now(), transcripts: Readonly<Record<Id, readonly TranscriptEvent[]>> = {}): MapEvent[] {
  // Every change but a whole state leaves most of these lists as they are.
  if (!before || before === after || LISTS.every((k) => before[k] !== after[k] || !after[k])) return [];
  const out: MapEvent[] = [];
  const since = new Date(now - FRESH_MS).toISOString();
  const nowIso = new Date(now).toISOString();
  if (before.chats !== after.chats) {
    const old = byId(before.chats);
    const left = byId(before.removedChats);
    const [known, gone] = [byId(after.chats), byId(after.removedChats)];
    for (const c of after.chats) {
      const was = old.get(c.id);
      if (was !== c) ofChat(was ?? left.get(c.id), !was, c);
    }
    function ofChat(was: MapChat | undefined, came: boolean, c: MapChat): void {
      const by = starterOf(c, known, gone).by;
      const add = (is: MapEvent['is'], id: string, at: IsoTime, other: MapEvent['other'], text = '') => out.push({ key: `${is}:${c.id}:${id}`, is, at, who: c.id, chat: c.id, agent: false, other, text });
      if (came) add('came', was?.leftAt ?? '', was ? nowIso : c.createdAt, by, c.name);
      if (asksHim(c)) {
        const needs = (c.needs ?? []).filter((n) => !was?.needs?.some((x) => x.id === n.id));
        for (const n of needs) add('asks', n.id, n.at, 'user', n.what);
        if (!needs.length && !(was && asksHim(was))) add('asks', nowIso, nowIso, 'user', c.openRequests?.[0]?.question ?? c.screenWaits ?? '');
      }
      if (came || !was) return; // its agents and its state came with it
      if (c.state === 'finished_unread' && c.unread && !was.unread) add('gave', c.lastTurnAt ?? nowIso, c.lastTurnAt ?? nowIso, 'user', lastWords(transcripts[c.id]));
      if (c.state === 'stopped' && was.state !== 'stopped') add('stopped', c.stoppedAt ?? nowIso, c.stoppedAt ?? nowIso, by);
      if (c.state === 'crashed' && was.state !== 'crashed') add('failed', nowIso, nowIso, by);
      if (c.agents !== was.agents) ofAgents(was, c);
    }
    function ofAgents(was: MapChat, c: MapChat): void {
      const then = new Map(agentsOf(was).map((a) => [a.id, a]));
      const agents = agentsOf(c);
      const ids = new Set(agents.map((a) => a.id));
      for (const a of agents) {
        const x = then.get(a.id);
        const other = a.parentId && ids.has(a.parentId) ? a.parentId : c.id;
        const add = (is: MapEvent['is'], at: IsoTime, text: string) => at >= since && out.push({ key: `${is}:${a.id}:${at}`, is, at, who: a.id, chat: c.id, agent: true, other, text });
        if (!x) add('came', a.startedAt, a.name);
        if (a.state !== 'working' && x?.state !== a.state) add(a.state === 'done' ? 'gave' : a.state, a.endedAt ?? nowIso, a.result ?? '');
      }
    }
  }
  if (before.messages !== after.messages) {
    const old = new Set<Id>();
    for (const m of before.messages) if (m.at >= since) old.add(m.id);
    const known = byId(after.chats);
    for (const m of after.messages) {
      if (m.at < since || old.has(m.id) || m.byApp || !known.has(m.to) || !(between(m) ? known.has(m.from) : m.from === 'user' && m.kind === 'user')) continue;
      const is = m.kind === 'answer' ? 'gave' : 'said';
      out.push({ key: `${is}:${m.id}`, is, at: m.at, who: m.from as Id | 'user', chat: m.from === 'user' ? m.to : m.from, agent: false, other: m.to, text: wordsOf(m, after.messages) });
    }
  }
  // Nothing can be said of what has not come yet: those first, a chat before its agents.
  const first = (e: MapEvent) => (e.is !== 'came' ? 2 : Number(e.agent));
  return out.sort((x, y) => first(x) - first(y) || inOrder(x.at, y.at) || RANK[x.is] - RANK[y.is]);
}

function lastWords(lines: readonly TranscriptEvent[] = []): string {
  const item = lines.findLast((e) => e.item.type === 'assistant_text')?.item;
  return item?.type === 'assistant_text' ? resultLine(item.text) : '';
}
