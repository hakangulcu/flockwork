// Work that ended without a push: what the agents of a chat reported for one message of the user, and what the chat told him. There is no change to
// read then, so the look (unheard-branches.ts) asks only which points of the reports he was told.
import type { Chat, Id, IsoTime, TranscriptItem } from '../shared/protocol.js';
import { isShell, ranIn } from '../shared/request.js';
import { gitDoes } from './record.js';
import { newReports, pauses, type Said, SayingsIn } from './sayings.js';
import type { Store } from './store.js';
import type { HeardReport, ToldWords } from './unheard.js';
import { beginningOf, isCut, isHis, Orders, ranOutside, shown, SHOWS, type Whole } from './unheard-lead.js';

export interface OrderWork {
  at: IsoTime; // of his message
  next: IsoTime; // and of the one after it; '9': there is none
  text: string;
  began: IsoTime; // what he was told counts from here: before a short "yes" stands what it agrees to
  agents: ReadonlySet<string>; // the calls that started them
  reports: HeardReport[]; // oldest first
  told: ToldWords[];
  pushed: boolean; // the chat or an agent pushed something for it
}

// Did an agent report behind this line, since then? A few lines and no text: most chats have none.
export async function reportedSince(store: Store, chatId: Id, line: number, since: IsoTime): Promise<boolean> {
  const source = new SayingsIn(store);
  const pause = pauses();
  for (let after: number | null = line; after !== null; await pause()) {
    const page = source.page(chatId, after, since);
    if (page.events.some(({ item }) => item.type === 'subagent' && item.status === 'done')) return true;
    after = page.to;
  }
  return false;
}

// Has the chat this very report of an agent? By the call that started that one, and the time.
export const hasReport = (store: Store, chatId: Id, callId: string, at: IsoTime): boolean =>
  !!store.db.prepare("SELECT 1 FROM transcript WHERE chat_id = ? AND json_extract(item, '$.type') = 'subagent' AND json_extract(item, '$.callId') = ? AND json_extract(item, '$.status') = 'done' AND at = ? LIMIT 1").get(chatId, callId, at);

// The work of each of his messages that led to an agent, the oldest first. An agent is of the message before its start, also when it reports in a
// later turn. since: nothing before that is read, and work for a message from before then is left out.
export async function ordersOf(store: Store, lead: Chat, whole: Whole, since: IsoTime): Promise<OrderWork[]> {
  const source = new SayingsIn(store);
  const reader = source.reader(lead.id);
  const pause = pauses();
  const isNew = newReports();
  const begun = new Orders();
  const [his, words, reports]: Said[][] = [[], [], []];
  const cut = new Map<number, Extract<TranscriptItem, { type: 'tool_call' }>>(); // plans and questions of which the app keeps only the beginning
  const asks = new Set<string>();
  const pushes = new Map<string, { agent: string | null; at: IsoTime }>(); // that did not fail
  const agents = new Map<string, IsoTime>(); // and when the work was given out that each is of
  const agentIn = (x: Said['from'] | null): string | null => (x && typeof x !== 'string' ? (x.agent ?? null) : null);
  const add = (s: Said) => {
    const [from, to] = [agentIn(s.from), agentIn(s.to)];
    if (isHis(s)) his!.push(s);
    else if (s.kind === 'order' && to) {
      begun.add(to, from, s.at);
      agents.set(to, begun.startOf(to, s.at));
    } else if (s.kind === 'words' && !from) words!.push(s);
    if (isNew(s)) reports!.push(s);
  };
  for (let after: number | null = 0; after !== null; await pause()) {
    const page = source.page(lead.id, after, since);
    for (const e of page.events) {
      const { item, seq, at } = e;
      const own = { from: { chatId: lead.id }, at, chatId: lead.id, seq };
      if (item.type === 'tool_call') {
        if (isShell(item.name) && gitDoes(ranIn(item.name, item.input)).includes('push')) pushes.set(item.callId, { agent: item.subagentOf, at });
        if (!item.subagentOf && SHOWS.has(item.name) && ranOutside(lead, seq)) {
          if (isCut(item.input)) cut.set(seq, item);
          if (item.name === 'AskUserQuestion') asks.add(item.callId);
          add({ ...own, kind: 'words', to: 'user', text: shown(item) });
          continue;
        }
      } else if (item.type === 'tool_result') {
        if (!item.ok) pushes.delete(item.callId);
        const got = item.ok && asks.has(item.callId) ? source.line(lead.id, seq)?.item : null;
        if (got?.type === 'tool_result') add({ ...own, kind: 'order', from: 'user', to: own.from, text: got.text });
      }
      const s = reader.read(e);
      if (s) add(s as Said);
      else if (item.type === 'subagent' && item.status === 'done') {
        const agent = reader.agent(item.callId, seq);
        const text = source.answerIn(lead.id, agent, seq);
        if (text) add({ ...own, kind: 'report', from: { chatId: lead.id, agent: agent.callId }, to: own.from, text });
      }
    }
    after = page.to;
  }
  const full = await whole(lead, null, [...cut.values()].map((c) => c.callId)).catch(() => new Map() as Awaited<ReturnType<Whole>>);
  const textOf = (s: Said): string => {
    const item = s.seq === undefined ? undefined : cut.get(s.seq);
    const got = item && full.get(item.callId);
    return (got && shown({ ...item, input: got.input })) || s.text;
  };

  // Of which of his messages it is. -1: that is not known.
  const orderAt = (at: IsoTime): number => his!.findLastIndex((s) => s.at <= at);
  const pushed = new Set([...pushes.values()].map((p) => orderAt(begun.startOf(p.agent, p.at))));
  return his!.flatMap((order, i): OrderWork[] => {
    const its = reports!.filter((s) => orderAt(begun.startOf(agentIn(s.from), s.at)) === i);
    if (!its.length) return [];
    const began = his![beginningOf(his!, order.at)]!.at;
    const next = his![i + 1]?.at ?? '9';
    return [
      {
        ...{ at: order.at, next, text: order.text, began, pushed: pushed.has(i) },
        agents: new Set([...agents].flatMap(([agent, at]) => (orderAt(at) === i ? [agent] : []))),
        reports: its.map((s): HeardReport => {
          const agent = agentIn(s.from)!;
          const name = reader.agents.get(agent)?.name ?? 'Subagent';
          return { by: { chatId: lead.id, agent: name }, name, at: s.at, text: s.text, place: { chatId: lead.id, seq: s.seq! }, got: true, agent };
        }),
        told: words!.flatMap((s) => (s.at < began ? [] : [{ chatId: lead.id, name: null, at: s.at, text: textOf(s), place: { chatId: lead.id, seq: s.seq! }, about: s.at >= order.at && s.at < next }])),
      },
    ];
  });
}
