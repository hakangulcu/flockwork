// The record of who said what to whom, read from the store: the messages between chats, and what the lines of a transcript say
// (shared/sayings.ts), with their whole texts. For "Who heard this?" (heard.ts) and for whoever wants to know what the agents of a
// task reported, and what the user was told. Never from the CLIs' own files, and nothing is written.
import { setImmediate as breath } from 'node:timers/promises';
import type { Chat, Id, IsoTime, Message, MessageKind, Task, TranscriptEvent, TranscriptItem } from '../shared/protocol.js';
import { isAnswer } from '../shared/result.js';
import { ChatReader, HANDS_OVER, type AgentOf, type Saying, type Speaker } from '../shared/sayings.js';
import { unpacked } from './packed.js';
import type { Store } from './store.js';
import { timesIn } from './trail.js';

type Row = Record<string, unknown>;
const PAGE = 200; // lines read at once
const PAGE_CHARS = 400_000; // or so many characters
const SLICE_MS = 10; // of work before the engine may do something else
const FROM = "json_extract(data, '$.from')"; // as the index in store.ts has them
const AT = "json_extract(data, '$.at')";
const AGENT = "json_extract(item, '$.type') = 'subagent'";
const EVER = '';
const HEAD = 400; // letters of a result
// What tools gave back and thoughts are no sayings, and can be long. Of a result only its beginning is read: whose it is, and whether it
// worked.
const SHORT = `CASE WHEN item LIKE '{"type":"thinking"%' THEN NULL WHEN item LIKE '{"type":"tool_result"%' THEN substr(item, 1, ${HEAD}) ELSE item END`;
const RESULT = /^\{"type":"tool_result","callId":("(?:[^"\\]|\\.)*"),"ok":(true|false)[,}]/;

// Long work stops here in between: the engine serves the chats meanwhile.
export function pauses(): () => Promise<void> | void {
  let since = performance.now();
  return () => {
    if (performance.now() - since < SLICE_MS) return;
    return breath().then(() => void (since = performance.now()));
  };
}

// Reads the store for one question, or for several.
export class SayingsIn {
  private readonly sql;
  constructor(private readonly store: Store) {
    const { db } = store;
    this.sql = {
      lines: db.prepare(`SELECT seq, at, ${SHORT} AS item FROM transcript WHERE chat_id = ? AND seq > ? AND at >= ? ORDER BY seq LIMIT ${PAGE}`),
      back: db.prepare(`SELECT seq, at, ${SHORT} AS item FROM transcript WHERE chat_id = ? AND seq <= ? ORDER BY seq DESC LIMIT ${PAGE}`),
      got: db.prepare(`SELECT data FROM messages WHERE to_id = ? AND status IN ('delivered', 'answered') AND ${AT} BETWEEN ? AND ? ORDER BY ${AT}`),
      line: db.prepare('SELECT seq, at, item FROM transcript WHERE chat_id = ? AND seq = ?'),
      between: db.prepare("SELECT seq, at, item FROM transcript WHERE chat_id = ? AND seq > ? AND item NOT LIKE '{\"type\":\"thinking\"%' ORDER BY seq LIMIT 400"),
      before: db.prepare('SELECT seq, at, item FROM transcript WHERE chat_id = ? AND seq <= ? ORDER BY seq DESC LIMIT 100'),
      answers: db.prepare("SELECT COUNT(*) AS n FROM messages WHERE to_id = ? AND status IN ('delivered', 'answered') AND json_extract(data, '$.kind') = 'answer'"),
      // In the words of the index transcript_turns (store.ts).
      turn: db.prepare("SELECT seq, at, item FROM transcript WHERE chat_id = ? AND json_extract(item, '$.type') IN ('user_text', 'turn_end') AND seq < ? ORDER BY seq DESC LIMIT 1"),
      time: db.prepare('SELECT seq, at FROM transcript WHERE chat_id = ? AND seq <= ? ORDER BY seq DESC LIMIT 1'),
      result: db.prepare(`SELECT seq, at, item FROM transcript WHERE chat_id = ? AND seq BETWEEN ? AND ? AND item LIKE '{"type":"tool_result"%'`),
      sent: db.prepare(`SELECT data FROM messages WHERE ${FROM} = ? AND ${AT} >= ? ORDER BY ${AT}, seq`),
      agentOf: db.prepare(`SELECT json_extract(item, '$.agentId') AS id FROM transcript WHERE chat_id = ? AND ${AGENT} AND json_extract(item, '$.callId') = ? AND json_extract(item, '$.agentId') IS NOT NULL LIMIT 1`),
      starts: db.prepare(`SELECT seq, json_extract(item, '$.callId') AS callId, json_extract(item, '$.description') AS description FROM transcript WHERE chat_id = ? AND ${AGENT} AND json_extract(item, '$.agentId') = ? ORDER BY seq LIMIT 1`),
      startOf: db.prepare(`SELECT seq, json_extract(item, '$.callId') AS callId, json_extract(item, '$.description') AS description FROM transcript WHERE chat_id = ? AND ${AGENT} AND json_extract(item, '$.callId') = ? ORDER BY seq LIMIT 1`),
    };
  }

  // One that reads a chat from some line on: an agent that began before that is looked up.
  reader(chatId: Id): ChatReader {
    return new ChatReader(chatId, (ref) => this.agentBefore(chatId, ref));
  }

  // The CLI's id of the agent that this call started.
  idOf(chatId: Id, callId: string): string | null {
    const id = (this.sql.agentOf.get(chatId, callId) as Row | undefined)?.id;
    return id ? String(id) : null;
  }

  // By a call that started or woke it, or by the CLI's id of it.
  private agentBefore(chatId: Id, ref: string): (AgentOf & { id: string | null }) | null {
    const byId = (id: unknown) => this.sql.starts.get(chatId, String(id)) as Row | undefined;
    const id = (this.sql.agentOf.get(chatId, ref) as Row | undefined)?.id ?? (byId(ref) ? ref : null);
    const start = (id === null ? undefined : byId(id)) ?? (this.sql.startOf.get(chatId, ref) as Row | undefined);
    if (!start) return null;
    const callId = String(start.callId);
    // Its call stands shortly before.
    const calls = new ChatReader(chatId);
    for (const e of (this.sql.before.all(chatId, Number(start.seq)) as Row[]).flatMap((r) => this.event(chatId, r) ?? [])) if (e.item.type === 'tool_call' && e.item.callId === callId) calls.read(e);
    const found = calls.agents.get(callId);
    return { callId, name: found?.name ?? (String(start.description ?? '').slice(0, 80) || 'Subagent'), by: found?.by ?? null, seq: found?.seq ?? Number(start.seq), id: id === null ? null : String(id) };
  }

  // A line that cannot be read is left out: it keeps no other from being read.
  private event(chatId: Id, r: Row): TranscriptEvent | null {
    try {
      return { chatId, seq: Number(r.seq), at: String(r.at), item: unpacked(String(r.item)) };
    } catch {
      return null;
    }
  }

  line(chatId: Id, seq: number): TranscriptEvent | null {
    const r = this.sql.line.get(chatId, seq) as Row | undefined;
    return r ? this.event(chatId, r) : null;
  }

  // No thought, and a result without its text.
  private short(chatId: Id, r: Row): TranscriptEvent | null {
    if (r.item === null) return null;
    if (!String(r.item).startsWith('{"type":"tool_result"')) return this.event(chatId, r);
    const [, callId, ok] = RESULT.exec(String(r.item)) ?? [];
    if (callId) return { chatId, seq: Number(r.seq), at: String(r.at), item: { type: 'tool_result', callId: JSON.parse(callId) as string, ok: ok === 'true', text: '' } };
    return this.line(chatId, Number(r.seq)); // written in another way
  }

  // The lines behind this one that were written since then, in their order; results come without their texts. to: the last that was read; null: there are no more.
  page(chatId: Id, after: number, since: IsoTime): { events: TranscriptEvent[]; lines: number; to: number | null } {
    const events: TranscriptEvent[] = [];
    let [lines, chars, to] = [0, 0, after];
    for (const r of this.sql.lines.iterate(chatId, after, since) as Iterable<Row>) {
      lines++;
      to = Number(r.seq);
      const e = this.short(chatId, r);
      if (e) events.push(e);
      chars += r.item === null ? 0 : String(r.item).length;
      if (chars > PAGE_CHARS) return { events, lines, to };
    }
    return { events, lines, to: lines < PAGE ? null : to };
  }

  // The same the other way: this line and those before it, the last one first. from: where the next page begins; 0: there is none.
  back(chatId: Id, seq: number): { events: TranscriptEvent[]; from: number } {
    const rows = this.sql.back.all(chatId, seq) as Row[];
    return { events: rows.flatMap((r) => this.short(chatId, r) ?? []), from: rows.length < PAGE ? 0 : Number(rows.at(-1)!.seq) - 1 };
  }

  // The user's last order to a chat up to that time.
  orderBefore(chatId: Id, at: IsoTime): Saying | null {
    const reader = new ChatReader(chatId);
    for (let [from, n] = [this.lastUpTo(chatId, at), 0]; from > 0 && n < 20; n++) {
      const page = this.back(chatId, from);
      for (const e of page.events) if (e.item.type === 'user_text' && e.item.from === 'user') return reader.read(e);
      from = page.from;
    }
    return null;
  }

  // The messages that a chat read, by when they were sent.
  got(chatId: Id, from: IsoTime, to: IsoTime): Message[] {
    return (this.sql.got.all(chatId, from, to) as Row[]).map((r) => JSON.parse(String(r.data)) as Message);
  }

  // Of any kind, also what a tool gave back.
  *between(chatId: Id, from: IsoTime, to: IsoTime): Generator<TranscriptEvent> {
    for (const r of this.sql.between.iterate(chatId, this.lastUpTo(chatId, from)) as Iterable<Row>) {
      if (String(r.at) > to) return;
      const e = this.event(chatId, r);
      if (e) yield e;
    }
  }

  // Whom it works for at this line: who wrote to it last, also into its running turn. Null: that turn is over, or nobody did.
  worksFor(chatId: Id, seq: number): Id | 'user' | 'app' | null {
    const r = this.sql.turn.get(chatId, seq) as Row | undefined;
    const item = r && this.event(chatId, r)?.item;
    return item?.type === 'user_text' ? item.from : null;
  }

  answersTo(chatId: Id): number {
    return Number((this.sql.answers.get(chatId) as Row).n);
  }

  // The last line up to that time; 0: none. The lines stand in the order of their times, so few of them are looked at.
  lastUpTo(chatId: Id, at: IsoTime): number {
    let [low, high] = [0, this.store.lastSeq(chatId)];
    while (low < high) {
      const r = this.sql.time.get(chatId, Math.ceil((low + high) / 2)) as Row | undefined;
      if (r && String(r.at) > at) high = Number(r.seq) - 1;
      else low = Math.ceil((low + high) / 2);
    }
    return Number((this.sql.time.get(chatId, low) as Row | undefined)?.seq ?? 0);
  }

  // The messages of a chat, 'user' or 'app' since then, oldest first.
  sent(from: Id | 'user' | 'app', since: IsoTime): Message[] {
    return (this.sql.sent.all(from, since) as Row[]).map((r) => JSON.parse(String(r.data)) as Message);
  }

  // What an agent answered, where only the result of its call has it.
  answerIn(chatId: Id, agent: AgentOf, until: number): string {
    for (const r of this.sql.result.all(chatId, agent.seq, until + PAGE) as Row[]) {
      const item = this.event(chatId, r)?.item as Extract<TranscriptItem, { type: 'tool_result' }> | undefined;
      if (item?.callId === agent.callId && item.ok && isAnswer(item.text)) return item.text;
    }
    return '';
  }
}

/* ---------- a chat, a task, or all since a moment ---------- */

// messages between chats have their kind; the rest is as in Saying.
export type Said = Omit<Saying, 'kind' | 'seq'> & { kind: Saying['kind'] | Exclude<MessageKind, 'user' | 'shell'>; seq?: number };

export interface SayingsAsk {
  of: { chatId: Id } | { taskId: Id } | 'all'; // a task: only what was said while a chat was in it, and what others answered it
  from?: IsoTime;
  to?: IsoTime;
  calls?: boolean; // also what tools got
}
interface Known {
  chat(id: Id): Chat | undefined; // also one that was removed
  task(id: Id): Task | undefined;
  chats(): Iterable<Chat>;
}

// Who said what to whom, oldest first. All of it is held at once: ask for a chat or a task, or for a short time.
export async function sayings(store: Store, known: Known, ask: SayingsAsk): Promise<Said[]> {
  return (await collect(store, known, ask)).said;
}

// With the agents of each chat, by the call that started them.
export async function collect(store: Store, known: Known, { of, from = EVER, to, calls = false }: SayingsAsk): Promise<{ said: Said[]; agents: Map<Id, ReadonlyMap<string, AgentOf>>; lines: Map<Id, { chatId: Id; seq: number }> }> {
  const source = new SayingsIn(store);
  const pause = pauses();
  const said: Said[] = [];
  const agents = new Map<Id, ReadonlyMap<string, AgentOf>>();
  const lines = new Map<Id, { chatId: Id; seq: number }>(); // where a message came in
  const until = to ?? '9';
  const times = (c: Chat) => (of !== 'all' && 'taskId' in of ? timesIn(c, known.task).filter((t) => t.id === of.taskId) : []);
  const chats = [...known.chats()].filter((c) => of === 'all' || ('chatId' in of ? c.id === of.chatId : times(c).length > 0));
  const counts = (c: Chat, at: IsoTime) => at >= from && at <= until && (of === 'all' || 'chatId' in of || times(c).some((t) => at >= t.from && (!t.to || at <= t.to)));
  const seen = new Set<Id>();
  for (const c of chats) {
    const reader = source.reader(c.id);
    agents.set(c.id, reader.agents);
    for (let after: number | null = 0; after !== null; await pause()) {
      const page = source.page(c.id, after, from);
      for (const e of page.events) {
        const s = reader.read(e);
        if (s?.messageId) lines.set(s.messageId, { chatId: c.id, seq: s.seq });
        // What came from another chat stands in the messages, with its kind and its sender's time.
        if (s && counts(c, s.at) && (calls || s.kind !== 'call') && !(s.kind === 'message' && s.messageId && s.from !== 'app')) said.push(s);
        else if (!s && e.item.type === 'subagent' && e.item.status === 'done' && counts(c, e.at)) {
          const agent = reader.agent(e.item.callId, e.seq);
          const text = source.answerIn(c.id, agent, e.seq);
          if (text) said.push({ kind: 'report', from: { chatId: c.id, agent: agent.callId }, to: { chatId: c.id, ...(agent.by ? { agent: agent.by } : {}) }, at: e.at, chatId: c.id, seq: e.seq, text });
        }
      }
      after = page.to;
    }
  }
  // Both ways: what these chats wrote, and what others wrote to them.
  const mine = new Map(chats.map((c) => [c.id, c]));
  // Not before the first of them was in the task.
  const begins = chats.flatMap((c) => times(c).map((t) => t.from)).reduce((a, b) => (a < b ? a : b), of !== 'all' && 'taskId' in of ? until : from);
  for (const { id } of chats.length ? [...known.chats()] : []) {
    for (const m of source.sent(id, begins > from ? begins : from)) {
      if (m.to === 'user' || m.kind === 'user' || m.kind === 'shell' || seen.has(m.id) || !['delivered', 'answered'].includes(m.status)) continue;
      const one = mine.get(m.from) ?? mine.get(m.to);
      if (!one || !counts(one, m.at)) continue;
      seen.add(m.id);
      said.push({ kind: m.kind, from: { chatId: m.from }, to: { chatId: m.to }, at: m.at, chatId: m.to, text: m.text, messageId: m.id });
    }
    await pause();
  }
  // In the same millisecond a message comes before a line: what its sender wrote right behind it counts as said after it.
  const line = (s: Said) => Number(s.seq !== undefined);
  return { said: said.sort((a, b) => a.at.localeCompare(b.at) || line(a) - line(b)), agents, lines };
}

/* ---------- what came back, and what the user was told ---------- */

export interface Report {
  by: { chatId: Id; agent?: { callId: string; name: string; under: string | null } }; // an agent at any depth, or a chat that was asked
  to: Speaker; // the chat, or the agent of one, that it reported to
  at: IsoTime;
  text: string; // all of it
  place: { chatId: Id; seq: number }; // the line that has it
  messageId?: Id; // of a chat's answer
}
export interface Reports {
  since: IsoTime | null; // when the first agent was opened, or a chat of the task first gave another one work (ask, tell). Null: none did
  reports: Report[]; // all of them, also when one reported twice; oldest first
  told: { chatId: Id; at: IsoTime; seq: number; text: string }[]; // what the chats of the task wrote to the user since then, whole, oldest first
  said: Said[]; // all that these are from
  mark: string; // for reportsChanged
}

// For the sayings in their order: is this the report of an agent, and not the same once more? Its end says again what it handed over before.
export function newReports(): (s: Said) => boolean {
  const last = new Map<string, { text: string; handed: boolean }>(); // of an agent, since it got its last order
  return (s) => {
    if (s.kind === 'order' && s.to && typeof s.to !== 'string' && s.to.agent) last.delete(`${s.to.chatId} ${s.to.agent}`);
    if (s.kind !== 'report' || typeof s.from === 'string' || !s.from.agent) return false;
    const [key, handed] = [`${s.from.chatId} ${s.from.agent}`, s.tool === HANDS_OVER];
    const before = last.get(key);
    if (before && ((before.handed && !s.tool) || before.text === s.text)) return false;
    last.set(key, { text: s.text, handed });
    return true;
  };
}

// What the agents of a task reported, and the chats that were asked for it, and what the chats of the task told the user since the
// first of them was opened; all of it up to a moment. Whether he was told of a report is not said here: only what he was told, and when.
export async function reportsOf(store: Store, known: Known, taskId: Id, until?: IsoTime): Promise<Reports> {
  const mark = markOf(store, known, taskId); // before the lines are read: what comes meanwhile is new
  const { said, agents, lines } = await collect(store, known, { of: { taskId }, to: until });
  const mine = new Set(chatsOf(known, taskId).map((c) => c.id));
  const source = new SayingsIn(store);
  const reports: Report[] = [];
  const isNew = newReports();
  const told: Reports['told'] = [];
  let since: IsoTime | null = null;
  for (const s of said) {
    const to = s.to && typeof s.to !== 'string' ? s.to : null;
    if ((s.kind === 'order' && to?.agent) || ((s.kind === 'ask' || s.kind === 'tell') && s.from !== 'user' && s.from !== 'app' && mine.has(s.from.chatId))) since ??= s.at;
    const reported = isNew(s);
    if (typeof s.from === 'string') continue;
    const { chatId, agent } = s.from;
    if (s.kind === 'words') {
      if (since) told.push({ chatId, at: s.at, seq: s.seq!, text: s.text });
    } else if (reported && agent) {
      const a = agents.get(chatId)?.get(agent);
      reports.push({ by: { chatId, agent: { callId: agent, name: a?.name ?? 'Subagent', under: a?.by ?? null } }, to: s.to!, at: s.at, text: s.text, place: { chatId, seq: s.seq! } });
    } else if (s.kind === 'answer' && to && mine.has(to.chatId)) {
      // An answer that came as the result of a call has no line of its own: then the last one that its chat had written by then.
      const place = lines.get(s.messageId!) ?? { chatId, seq: source.lastUpTo(chatId, s.at) || 1 };
      reports.push({ by: { chatId }, to, at: s.at, text: s.text, place, messageId: s.messageId! });
    }
  }
  return { since, reports, told, said, mark };
}

const chatsOf = (known: Known, taskId: Id): Chat[] => [...known.chats()].filter((c) => timesIn(c, known.task).some((t) => t.id === taskId));

// How far each chat of the task is, and how many answers it got.
function markOf(store: Store, known: Known, taskId: Id): string {
  const source = new SayingsIn(store);
  return JSON.stringify(Object.fromEntries(chatsOf(known, taskId).map((c) => [c.id, [store.lastSeq(c.id), source.answersTo(c.id)]])));
}

// Did an agent of this chat report, or did it tell the user something, behind this line?
export async function saysMore(store: Store, chatId: Id, seq: number): Promise<boolean> {
  const source = new SayingsIn(store);
  const pause = pauses();
  const reader = source.reader(chatId);
  for (let after: number | null = seq; after !== null; await pause()) {
    const page = source.page(chatId, after, EVER);
    for (const e of page.events) {
      const kind = reader.read(e)?.kind;
      if (kind === 'words' || kind === 'report' || (e.item.type === 'subagent' && e.item.status === 'done')) return true;
    }
    after = page.to;
  }
  return false;
}

// Did an agent report, or was the user told something, since the mark of the last look? Reads only the lines behind it. mark: for the
// next look.
export async function reportsChanged(store: Store, known: Known, taskId: Id, mark: string): Promise<{ changed: boolean; mark: string }> {
  const now = markOf(store, known, taskId);
  if (now === mark) return { changed: false, mark };
  const was = JSON.parse(mark) as Record<Id, [number, number]>;
  for (const [id, [, answers]] of Object.entries(JSON.parse(now) as typeof was)) {
    const [seq, had] = was[id] ?? [0, 0];
    if (answers !== had || (await saysMore(store, id, seq))) return { changed: true, mark: now };
  }
  return { changed: false, mark: now };
}
