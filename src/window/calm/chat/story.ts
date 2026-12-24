// A chat as it is read: what he asked, what it answered, and between them one line at its time for each thing that the machine
// did: letters, agents, steps. An order that is over folds to its last answer; the present one stands whole. Pure: made from
// the rows of rows.ts and steps.ts.
import { toolArgs } from '../../../shared/describe';
import { heldBack } from '../../../shared/held';
import { callKind } from '../../../shared/trail';
import type { Chat, ChatAgent, Id, ImageRef, TranscriptEvent } from '../../../shared/protocol';
import type { Row, ToolCall } from '../../rows';
import { seqOf, talkRows, type Steps, type TalkRow } from '../../steps';

type Plain = Exclude<TalkRow, { kind: 'text' | 'user' | 'question' | 'answered' }>;

export interface Did {
  kind: 'did';
  key: string;
  at?: string;
  what: 'to' | 'from' | 'called' | 'opened' | 'back' | 'failed' | 'stopped' | 'asked' | 'held'; // held: an agent, by the app
  tried?: 'to' | 'opened' | 'called'; // failed: what the machine wanted to do; missing: the agent itself did not finish
  names: string[]; // of the chats or agents; empty: the app
  text: string; // what was written or came out, whole: the line shows how it begins
  chat?: Id; // the other chat, where it is known
  agents: Id[]; // those that are still in its list
  tools: ToolCall[]; // what stands behind the line when nothing else can be opened
}
export type StoryRow =
  | (Plain & { at?: string })
  | { kind: 'said'; key: string; at?: string; text: string }
  // by: who gave the order when it was not he. answer: to what the chat had asked.
  | { kind: 'mine'; key: string; at?: string; text: string; images: ImageRef[]; by?: Id; answer?: boolean }
  | Did
  // An order that is over: so many lines are folded, or stand below. id: what is unfolded by it.
  | { kind: 'fold'; key: string; id: string; n: number; from?: string; to?: string; open: boolean };

export interface StoryOf {
  c: Pick<Chat, 'id' | 'parentId' | 'startedBy' | 'agents'>;
  rows: readonly Row[]; // buildRows
  events: readonly TranscriptEvent[];
  lead?: readonly TranscriptEvent[];
  waits?: ReadonlySet<string>; // the requests that still wait: they stand in the place of the field
  chatNamed(name: string, text: string): Id | undefined; // the chat that a letter with this text went to
  nameOf?(id: Id): string | undefined;
  unfolded?(steps: Steps): boolean;
  open?(id: string): boolean; // an order that is over, unfolded
  place?: number; // a line that he came for: its order stands whole
  since?: string; // orders from this one on stay whole: they were not over when he came
}

const FEW = 4; // an order with no more lines than this has nothing to fold
const str = (...xs: unknown[]) => xs.find((x): x is string => typeof x === 'string' && x.trim() !== '');

// The call that wrote to somebody, or opened a chat.
// body: the text itself, where `text` is what it is about.
function letterOf({ name, input }: ToolCall): { what: 'to' | 'opened'; names: string[]; text: string; body?: string } | null {
  const i = toolArgs(input);
  if (/__(ask|tell)$/.test(name)) return { what: 'to', names: [str(i.chat) ?? 'another chat'], text: str(i.summary, i.message) ?? '' };
  if (name.endsWith('__ask_many') && Array.isArray(i.asks)) {
    const asks = (i.asks as Record<string, unknown>[]).filter((a) => a && typeof a === 'object');
    return { what: 'to', names: asks.map((a) => str(a.chat) ?? 'another chat'), text: str(...asks.map((a) => a.summary), ...asks.map((a) => a.message)) ?? '' };
  }
  if (name.endsWith('__open_chat')) return { what: 'opened', names: [str(i.name) ?? 'a chat'], text: str(i.summary, i.message, i.task) ?? '' };
  // Claude's own, that of the Claude app, and agy's.
  if (/^SendMessage$|(^|__)send_message$/.test(name)) return { what: 'to', names: [str(i.to, i.session_id, i.Recipient, i.recipient)?.replace(/\s*\[[^\]]*\]$/, '') ?? 'another agent'], text: str(i.summary, i.message, i.Message) ?? '', body: str(i.message, i.Message) };
  return null;
}

export function storyOf(of: StoryOf): StoryRow[] {
  const { c, rows, events, lead = [], waits } = of;
  const agents = c.agents ?? [];
  const byCall = new Map(agents.map((a) => [a.callId, a]));
  const at = new Map([...lead, ...events].map((e) => [e.seq, e.at]));
  const called = new Map([...lead, ...events].flatMap(({ item }) => (item.type === 'subagent' && item.agentId && item.description ? [[item.agentId, item.description] as const] : []))); // also those that left the list
  const timeOf = (key: string) => at.get(seqOf(key));
  const bosses: (Id | null | undefined)[] = [c.parentId, c.startedBy?.chatId];

  const out: StoryRow[] = [];
  let steps: Row[] = [];
  const flush = () => {
    for (const r of talkRows(steps, waits, of.unfolded) as Plain[]) {
      const at = timeOf(r.key);
      out.push(at ? { ...r, at } : r);
    }
    steps = [];
  };
  const did = (x: Did) => {
    flush();
    const last = out.at(-1);
    // Agents called or stopped one after the other are one line.
    if (last?.kind === 'did' && last.what === x.what && (x.what === 'called' || x.what === 'stopped')) out[out.length - 1] = join(last, x);
    else out.push(x);
  };

  const ends = endsOf(events, lead, agents);
  let next = 0;
  const endsUpTo = (seq: number) => {
    for (; next < ends.length && ends[next]!.seq < seq; next++) did(ends[next]!.did);
  };
  for (const r of rows) {
    endsUpTo(seqOf(r.key));
    if (r.kind === 'tool') {
      const t = r.tool;
      const base = { kind: 'did' as const, key: r.key, at: t.at, tools: [t] };
      const letter = letterOf(t);
      if (letter) {
        const { body = '', ...line } = letter;
        const [name, more] = letter.names;
        const agent = agents.find((a) => a.id === name || a.name === name);
        const chat = more || agent ? undefined : of.chatNamed(name!, body);
        // An id says nothing to him: the name behind it, else what it is.
        const said = (n: string) => (/^local_/.test(n) ? 'another chat' : /^[0-9a-f-]{16,}$/i.test(n) ? (called.get(n) ?? 'an agent') : n);
        const names = letter.names.map((n) => (n !== name ? said(n) : (agent?.name ?? (chat && of.nameOf?.(chat)) ?? said(n))));
        did({ ...base, ...line, names, ...(t.status === 'failed' ? { what: 'failed' as const, tried: letter.what } : {}), chat, agents: agent && !more ? [agent.id] : [] });
        continue;
      }
      if (t.subagent || callKind(t.name, t.input) === 'agent') {
        const a = byCall.get(t.callId);
        const name = a?.name || t.subagent?.description || str(...['description', 'Description', 'name'].map((k) => toolArgs(t.input)[k])) || 'An agent';
        const held = t.status === 'held' && heldBack({ ok: false, text: t.result ?? '' });
        if (held) did({ ...base, what: 'held', names: [name], text: held, agents: [] });
        else did({ ...base, ...(t.status === 'failed' && !t.subagent ? { what: 'failed' as const, tried: 'called' as const } : { what: 'called' as const }), names: [name], text: '', agents: a ? [a.id] : [] });
        continue;
      }
    }
    if (r.kind === 'text' || r.kind === 'user' || r.kind === 'answered' || (r.kind === 'question' && !waits?.has(r.requestId))) flush();
    if (r.kind === 'text') out.push({ kind: 'said', key: r.key, at: timeOf(r.key), text: r.text });
    else if (r.kind === 'answered') out.push({ kind: 'mine', key: r.key, at: timeOf(r.key), text: r.text, images: [], answer: true });
    else if (r.kind === 'user') {
      const boss = bosses.includes(r.from) && !/^\[(?:Answer to your ask|Reply to your message)/.test(r.text);
      if (r.from === 'user' || boss) out.push({ kind: 'mine', key: r.key, at: r.at, text: r.text, images: r.images, ...(boss ? { by: r.from } : {}) });
      else out.push({ kind: 'did', key: r.key, at: r.at, what: 'from', names: [], text: r.text, chat: r.from, agents: [], tools: [] });
    } else if (r.kind === 'question') {
      if (!waits?.has(r.requestId)) out.push({ kind: 'did', key: r.key, at: timeOf(r.key), what: 'asked', names: [], text: r.questions.map((q) => q.question).join(' ') || 'A question that it could not show', agents: [], tools: [] });
    } else steps.push(r);
  }
  endsUpTo(Infinity);
  flush();
  return foldOrders(packed(out), of);
}

const join = (a: Did, b: Did): Did => ({ ...a, names: [...a.names, ...b.names], agents: [...a.agents, ...b.agents], tools: [...a.tools, ...b.tools] });

// Many results in a row are one line; a few stand each with what came out.
function packed(rows: StoryRow[]): StoryRow[] {
  const out: StoryRow[] = [];
  for (let i = 0; i < rows.length; ) {
    let end = i;
    while (end < rows.length && isBack(rows[end]!)) end++;
    if (end - i > FEW) out.push({ ...(rows.slice(i, end) as Did[]).reduce(join), text: '' });
    else out.push(...rows.slice(i, Math.max(end, i + 1)));
    i = Math.max(end, i + 1);
  }
  return out;
}
const isBack = (r: StoryRow) => r.kind === 'did' && r.what === 'back';

const isOrder = (r: StoryRow) => r.kind === 'mine' && !r.answer;
export const lastOrder = (rows: readonly StoryRow[]): string | undefined => rows.findLast(isOrder)?.key;

function foldOrders(rows: StoryRow[], { open, place, since }: StoryOf): StoryRow[] {
  const starts = [0, ...rows.flatMap((r, i) => (i > 0 && isOrder(r) ? [i] : []))];
  const out: StoryRow[] = [];
  let over = true;
  starts.forEach((from, n) => {
    const part = rows.slice(from, starts[n + 1]);
    if (part[0]?.key === since) over = false;
    const order = part[0] && isOrder(part[0]) ? part[0] : null;
    const said = part.findLastIndex((r) => r.kind === 'said');
    // What broke after the last answer stays in sight, and so does the place where lines are missing.
    const stays = (r: StoryRow, i: number) => r === order || i === said || r.kind === 'gap' || (r.kind === 'error' && i > said);
    const hidden = part.filter((r, i) => !stays(r, i) && r.kind !== 'turn' && r.kind !== 'step');
    if (!over || n === starts.length - 1 || hidden.length <= FEW) return void out.push(...part);
    const id = `order:${part.at(-1)!.key}`;
    const next = rows[starts[n + 1]!];
    const first = seqOf((order ?? part[0]!).key);
    const wanted = place !== undefined && place > (order ? first : first - 1) && place < seqOf(next!.key) && place !== seqOf(hidden[0]!.key);
    const shown = wanted || !!open?.(id);
    const times = hidden.flatMap((r) => ('at' in r && r.at ? [r.at] : []));
    const fold: StoryRow = { kind: 'fold', key: `${id}/fold:${seqOf(hidden[0]!.key)}`, id, n: hidden.length, from: times[0], to: times.at(-1), open: shown };
    if (order) out.push(order);
    const rest = part.filter((r) => r !== order);
    if (shown) out.push(fold, ...rest);
    else out.push(...rest.filter((r) => r.kind === 'gap' && seqOf(r.key) <= seqOf(hidden[0]!.key)), fold, ...rest.filter((r) => stays(r, part.indexOf(r)) && !(r.kind === 'gap' && seqOf(r.key) <= seqOf(hidden[0]!.key))));
  });
  return out;
}

// How the agents that the chat itself started ended, each at its time.
function endsOf(events: readonly TranscriptEvent[], lead: readonly TranscriptEvent[], agents: readonly ChatAgent[]): { seq: number; did: Did }[] {
  const nested = new Set(agents.flatMap((a) => (a.parentId ? [a.callId] : [])));
  const names = new Map<string, string>();
  for (const { item } of [...lead, ...events]) {
    if (item.type === 'tool_call' && item.subagentOf) nested.add(item.callId);
    if (item.type === 'subagent' && item.description) names.set(item.callId, item.description);
  }
  const byCall = new Map(agents.map((a) => [a.callId, a]));
  return events.flatMap(({ chatId, seq, at, item }) => {
    if (item.type !== 'subagent' || (item.status !== 'done' && item.status !== 'failed') || nested.has(item.callId)) return [];
    const a = byCall.get(item.callId);
    const what = item.status === 'done' ? 'back' : item.stopped || a?.state === 'stopped' ? 'stopped' : 'failed';
    return [{ seq, did: { kind: 'did', key: `${chatId}/end:${seq}`, at, what, names: [a?.name || names.get(item.callId) || 'An agent'], text: item.text ?? '', agents: a ? [a.id] : [], tools: [] } satisfies Did }];
  });
}
