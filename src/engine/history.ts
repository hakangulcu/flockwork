// Parts of a chat's transcript for the window, so that a chat with a week of work opens like a new one. What has no index is
// looked for in short stretches: the engine serves the chats in between.
import { setImmediate as breath } from 'node:timers/promises';
import type { Chat, Id, PartOf, TranscriptEvent, TranscriptItem, TranscriptPart } from '../shared/protocol.js';
import { lengthOf, unpacked } from './packed.js';
import type { Store } from './store.js';

type Row = Record<string, unknown>;
const LINES = 300;
const MORE = 100; // lines behind those in which a part looks for a good place to begin
const AROUND = 60; // lines in front of the one that somebody wants to see
const CHARS = 1_000_000; // of one part: a line longer than that comes alone
const AGENT_LINES = 1_000;
const OWN_LINES = 200;
const SAID_WITHIN = 2_000; // lines in which the last text of the chat is looked for
const NEAR = 200; // lines between a call and what the CLI said of it at once
const RANGE = 200; // lines looked through at once
const SLICE_MS = 12; // of work before the engine may do something else
const GIST = 600; // of an agent's answer in a list

const TYPE = "json_extract(item, '$.type')";
const CALL = "json_extract(item, '$.callId')";
// As the indexes in store.ts have them, or SQLite does not use them.
const TURNS = `${TYPE} IN ('user_text', 'turn_end')`;
const REQUESTS = `${TYPE} IN ('permission_request', 'permission_about', 'permission_closed', 'question', 'question_answered')`;

// Rows are made from the lines before these with those before them; from these on, never.
const BEGINS = new Set<TranscriptItem['type']>(['user_text', 'assistant_text', 'turn_end', 'error', 'note']);
const bySeq = (events: Iterable<TranscriptEvent>): TranscriptEvent[] => [...new Map([...events].map((e) => [e.seq, e])).values()].sort((a, b) => a.seq - b.seq);

export async function readPart(store: Store, chat: Chat, of: PartOf): Promise<TranscriptPart> {
  const h = new History(store, chat.id);
  if ('own' in of) return { events: await h.own(of.own), lead: [] };
  if ('ends' in of) return { events: await h.ends(of.ends, of.lines ?? []), lead: [] };
  if ('agent' in of) return h.agent(of.agent, of.before ?? Infinity);
  if ('at' in of) {
    const back = h.back(of.at, AROUND);
    const events = [...back, ...h.on(of.at - 1, LINES - AROUND)];
    return { events, lead: await h.parents(events) };
  }
  if ('after' in of) {
    const events = h.on(of.after, LINES);
    return { events, lead: await h.parents(events) };
  }
  const events = h.back(of.before ?? Infinity, Math.max(1, Math.min(of.limit ?? LINES, 1_000)));
  const lead = await h.parents(events);
  if (of.before !== null) return { events, lead };
  const first = events[0]?.seq ?? 1;
  const counts = first > 1 ? await h.counts(chat, events, first) : [];
  return { events, lead: bySeq([...lead, ...counts]), asked: await h.asked(first) };
}

class History {
  private since = performance.now();

  constructor(
    private readonly store: Store,
    private readonly id: Id,
  ) {}

  private read(where: string, ...values: (string | number)[]): TranscriptEvent[] {
    return (this.store.db.prepare(`SELECT seq, at, item FROM transcript WHERE chat_id = ? AND ${where}`).all(this.id, ...values.map(whole)) as Row[]).map((r) => this.event(r));
  }
  private event(r: Row): TranscriptEvent {
    return { chatId: this.id, seq: Number(r.seq), at: String(r.at), item: unpacked(String(r.item)) };
  }
  private async pause(): Promise<void> {
    if (performance.now() - this.since < SLICE_MS) return;
    await breath();
    this.since = performance.now();
  }

  // The lines before one, back to where a row begins, if there is such a place soon.
  back(before: number, limit: number): TranscriptEvent[] {
    const out: TranscriptEvent[] = [];
    let chars = 0;
    for (const r of this.store.db.prepare('SELECT seq, at, item FROM transcript WHERE chat_id = ? AND seq < ? ORDER BY seq DESC LIMIT ?').iterate(this.id, whole(before), limit + MORE) as Iterable<Row>) {
      const e = this.event(r);
      chars += lengthOf(String(r.item), e.item);
      if (out.length && chars > CHARS) break;
      out.push(e);
      if (out.length >= limit && BEGINS.has(e.item.type)) break;
    }
    return out.reverse();
  }
  on(after: number, limit: number): TranscriptEvent[] {
    const out: TranscriptEvent[] = [];
    let chars = 0;
    for (const r of this.store.db.prepare('SELECT seq, at, item FROM transcript WHERE chat_id = ? AND seq > ? ORDER BY seq LIMIT ?').iterate(this.id, after, limit) as Iterable<Row>) {
      const e = this.event(r);
      chars += lengthOf(String(r.item), e.item);
      if (out.length && chars > CHARS) break;
      out.push(e);
    }
    return out;
  }

  // Goes back over the lines that match, the newest first, from before one down to another. SQLite looks at each line.
  private async *over(match: string, values: string[], before: number, down = 1): AsyncGenerator<TranscriptEvent> {
    for (let to = Math.min(before - 1, this.store.lastSeq(this.id)); to >= down; to -= RANGE) {
      yield* this.read(`seq BETWEEN ? AND ? AND ${match} ORDER BY seq DESC`, Math.max(down, to - RANGE + 1), to, ...values);
      await this.pause();
    }
  }

  // The calls that started the agents whose work is in these lines, and theirs, with what the CLI said of them so far.
  async parents(events: readonly TranscriptEvent[]): Promise<TranscriptEvent[]> {
    const first = events[0]?.seq ?? 1;
    const known = new Set<string>();
    const wanted: string[] = [];
    const want = (e: TranscriptEvent) => {
      if (e.item.type !== 'tool_call') return;
      if (e.item.subagentOf && !known.has(e.item.subagentOf)) wanted.push(e.item.subagentOf);
      known.add(e.item.callId);
    };
    events.forEach(want);
    const lead: TranscriptEvent[] = [];
    for (let callId; (callId = wanted.shift()) !== undefined; ) {
      if (known.has(callId)) continue;
      const call = await this.callOf(callId, first);
      if (!call) {
        known.add(callId);
        continue;
      }
      want(call);
      const told = this.read(`${TYPE} = 'subagent' AND ${CALL} = ? AND seq BETWEEN ? AND ? ORDER BY seq`, callId, call.seq - NEAR, first - 1);
      const back = this.read(`seq BETWEEN ? AND ? AND ${TYPE} = 'tool_result' AND ${CALL} = ? ORDER BY seq LIMIT 1`, call.seq, Math.min(first - 1, call.seq + NEAR), callId);
      lead.push(call, ...told.slice(0, 1), ...told.slice(1).slice(-1), ...back);
    }
    return bySeq(lead);
  }
  // The call with this id before a line. What the CLI said of the agent has an index and stands beside its call.
  private async callOf(callId: string, before: number): Promise<TranscriptEvent | undefined> {
    const [said] = this.read(`${TYPE} = 'subagent' AND ${CALL} = ? AND seq < ? AND json_extract(item, '$.status') = 'started' ORDER BY seq DESC LIMIT 1`, callId, before);
    for await (const e of this.over(`${TYPE} = 'tool_call' AND ${CALL} = ?`, [callId], Math.min(before, (said?.seq ?? Infinity) + NEAR))) return e;
    return undefined;
  }

  // What stands before the newest lines and still counts.
  async counts(chat: Chat, events: readonly TranscriptEvent[], first: number): Promise<TranscriptEvent[]> {
    const out: TranscriptEvent[] = [];
    const has = (...types: TranscriptItem['type'][]) => events.some((e) => types.includes(e.item.type));
    const lastOf = (type: string) => this.read(`${TURNS} AND ${TYPE} = '${type}' AND seq < ? ORDER BY seq DESC LIMIT 1`, first);
    if (!has('user_text')) out.push(...lastOf('user_text'));
    // Where the turn began: the line behind the end of the one before it.
    const [ended] = has('turn_end') ? [] : lastOf('turn_end');
    if (!has('turn_end')) out.push(...(ended ? [ended] : []), ...this.read('seq = ? AND seq < ?', (ended?.seq ?? 0) + 1, first));
    if (!has('assistant_text')) {
      for await (const e of this.over(`${TYPE} = 'assistant_text'`, [], first, Math.max(1, first - SAID_WITHIN))) {
        out.push(e);
        break;
      }
    }
    // A question or a request of the CLI is over with its turn, but for those of agents that work on; the app's own ones stay.
    const own = new Set(chat.openRequests?.map((r) => r.requestId));
    const waits = chat.state === 'needs_permission' || chat.state === 'asked_you';
    const before = (events.findLast((e) => e.item.type === 'turn_end') ?? ended)?.item;
    if (waits && before?.type === 'turn_end') for (const id of before.open ?? []) own.add(id);
    if (!own.size && !waits) return out;
    const turn = has('turn_end') ? first : (ended?.seq ?? 0);
    if (turn < first) for await (const e of this.over(REQUESTS, [], first, turn + 1)) out.push(e);
    for (const e of [...events, ...out]) if (e.item.type === 'permission_request' || e.item.type === 'question') own.delete(e.item.requestId);
    if (!own.size) return out;
    for await (const e of this.over(`${TYPE} IN ('permission_request', 'permission_about', 'question')`, [], Math.min(first, turn + 1))) {
      if (e.item.type === 'permission_about' && own.has(e.item.requestId)) out.push(e);
      if ((e.item.type !== 'permission_request' && e.item.type !== 'question') || !own.delete(e.item.requestId)) continue;
      out.push(e);
      if (!own.size) break;
    }
    return out;
  }
  async asked(before: number): Promise<number> {
    let n = 0;
    const count = this.store.db.prepare(`SELECT COUNT(*) AS n FROM transcript WHERE chat_id = ? AND seq BETWEEN ? AND ? AND ${TURNS} AND ${TYPE} = 'user_text'`);
    for (let from = 1; from < before; from += 10 * RANGE) {
      n += Number((count.get(this.id, from, Math.min(before - 1, from + 10 * RANGE - 1)) as Row).n);
      await this.pause();
    }
    return n;
  }

  async own(before: number): Promise<TranscriptEvent[]> {
    const out: TranscriptEvent[] = [];
    for await (const e of this.over(`(${TYPE} = 'shell' OR (${TYPE} = 'user_text' AND json_extract(item, '$.from') = 'user'))`, [], before)) if (out.push(e) >= OWN_LINES) break;
    return out.reverse();
  }

  // The last lines of what an agent did, and of the agents under it, with the call that started it and its answer.
  async agent(callId: string, before: number): Promise<TranscriptPart> {
    const last = this.store.lastSeq(this.id);
    const [said] = this.read(`${TYPE} = 'subagent' AND ${CALL} = ? ORDER BY seq LIMIT 1`, callId);
    const call = await this.callOf(callId, said ? said.seq + NEAR : last + 1);
    const mine = new Map([[callId, call?.seq ?? 0]]); // where each was called
    const ups = new Map<number, string>(); // the calls of agents under it: by whom
    const seqs: number[] = [];
    const lines = this.store.db.prepare(
      `SELECT seq, ${TYPE} AS type, ${CALL} AS id, json_extract(item, '$.subagentOf') AS up FROM transcript WHERE chat_id = ? AND seq BETWEEN ? AND ? AND ${TYPE} IN ('tool_call', 'tool_result', 'subagent') ORDER BY seq`,
    );
    for (let from = call?.seq ?? said?.seq ?? 1; from <= last; from += RANGE) {
      for (const r of lines.all(this.id, from, Math.min(last, from + RANGE - 1)) as Row[]) {
        const id = String(r.id);
        if (r.type === 'tool_call' && r.up && mine.has(String(r.up))) {
          mine.set(id, Number(r.seq));
          ups.set(Number(r.seq), String(r.up));
        } else if (r.type === 'tool_call' || !mine.has(id)) continue;
        if (Number(r.seq) < before) seqs.push(Number(r.seq));
      }
      await this.pause();
    }
    const events: TranscriptEvent[] = [];
    const one = this.store.db.prepare('SELECT seq, at, item FROM transcript WHERE chat_id = ? AND seq = ?');
    const lead = new Set(call ? [call.seq] : []);
    let chars = 0;
    while (seqs.length && events.length < AGENT_LINES && chars < CHARS) {
      const r = one.get(this.id, seqs.pop()!) as Row;
      const e = this.event(r);
      chars += lengthOf(String(r.item), e.item);
      events.push(e);
      for (let up = ups.get(Number(r.seq)); up; up = ups.get(mine.get(up)!)) lead.add(mine.get(up)!);
    }
    return { events: events.reverse(), lead: [...lead].filter((seq) => seq > 0).map((seq) => this.event(one.get(this.id, seq) as Row)).sort((a, b) => a.seq - b.seq), more: seqs.length > 0, through: last };
  }

  async ends(callIds: readonly string[], lines: readonly number[]): Promise<TranscriptEvent[]> {
    const out: TranscriptEvent[] = lines.flatMap((seq) => this.read('seq = ?', seq));
    for (const callId of callIds) {
      const [end] = this.read(`${TYPE} = 'subagent' AND ${CALL} = ? AND json_extract(item, '$.status') = 'done' ORDER BY seq DESC LIMIT 1`, callId);
      if (!end) continue;
      out.push(end);
      // Without a text there, the result of its call is the answer.
      if (end.item.type === 'subagent' && !end.item.text) out.push(...this.read(`seq BETWEEN ? AND ? AND ${TYPE} = 'tool_result' AND ${CALL} = ? ORDER BY seq LIMIT 1`, end.seq - NEAR, end.seq + NEAR, callId));
      await this.pause();
    }
    return bySeq(out).map((e) => ('text' in e.item && e.item.type !== 'question_answered' && e.item.text ? { ...e, item: { ...e.item, text: e.item.text.slice(0, GIST) } as TranscriptItem } : e));
  }
}

const whole = <T extends string | number>(n: T): T | number => (n === Infinity ? Number.MAX_SAFE_INTEGER : n);
