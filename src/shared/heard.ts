// Who heard this? Which chats have some words since they were said, which may have them, and by which way they came. Pure: what was
// said comes in from the store (engine/heard.ts) or the demo, chat by chat in any order, and each answer is counted anew from it.
// - has it: the words stand in what a chat got, wrote or put into a file. They are compared as the search does, and no model is asked.
// - may have it: a message, an order or an answer came to it from one that has them or may have them, after that one got them.
// - Both only forward in time. A word of the user's that corrects the words (tell_heard) quotes them, and does not count.
import { correctedTo } from './correction.js';
import type { Heard, HeardAgent, HeardChat, HeardPlace, HeardTell, HeardWay, HeardWork, Id, IsoTime, Message, OutsideText, WhoHeard } from './protocol.js';
import type { AgentOf, Saying, Speaker } from './sayings.js';
import { fold, shownAt } from './search.js';

/* ---------- the words ---------- */

const SIGNS = /[“”„«»‘–—]/g;
const SIGN: Record<string, string> = { '‘': "'", '–': '-', '—': '-' };
const flat = (text: string): string => fold(text.normalize('NFC').replace(/[*`\0]+/g, '').replace(/\s+/g, ' ')).replace(SIGNS, (c) => SIGN[c] ?? '"');
const LETTER = /[\p{L}\p{N}]/u;
const oneLine = (text: string, max: number): string => {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max).replace(/[\uD800-\uDBFF]$/, '')}…` : line;
};

// Some words, looked for in many texts: without regard to case, accents, white space, typographic signs and the signs of Markdown.
class Wanted {
  readonly words: string;
  constructor(text: string) {
    this.words = flat(text).replace(/^[\s"'.,;:!?()[\]…-]+|[\s"'.,;:!?()[\]…-]+$/g, '');
  }
  get enough(): boolean {
    return [...this.words.replace(/ /g, '')].length > 2;
  }
  // Where they stand in a text that is flat; -1: nowhere. Not inside of another word or number: "4 days" is not in "14 days".
  in(low: string): number {
    const { words } = this;
    if (!words) return -1;
    for (let i = low.indexOf(words); i >= 0; i = low.indexOf(words, i + 1)) {
      const [before, after] = [low.slice(Math.max(0, i - 2), i), low.slice(i + words.length, i + words.length + 2)];
      if (LETTER.test(words[0]!) && LETTER.test(before.at(-1) ?? '')) continue;
      if (/\d/.test(words[0]!) && /\d[.,]$/.test(before)) continue;
      if (/\d$/.test(words) && /^(?:\d|[.,]\d)/.test(after)) continue;
      return i;
    }
    return -1;
  }
}

export const hasWords = (text: string, words: string): boolean => new Wanted(words).in(flat(text)) >= 0;
export const canHear = (text: string): boolean => new Wanted(text).enough;
export const sameWords = (a: string, b: string): boolean => new Wanted(a).words === new Wanted(b).words;

// The sentence with the words, and where they stand in it.
function placeOf(text: string, wanted: Wanted): { text: string; marks: [number, number][] } {
  const all = text.normalize('NFC');
  // Which letter of the text each letter of the flat one is.
  const at: number[] = [];
  for (let i = 0; i < all.length; i++) {
    const c = all[i]!;
    if ('*`\0'.includes(c) || (/\s/.test(c) && at.length && /\s/.test(all[at.at(-1)!]!))) continue;
    at.push(i);
  }
  const i = wanted.in(flat(all));
  const [from, to] = i < 0 ? [0, 0] : [at[i] ?? 0, (at[i + wanted.words.length - 1] ?? 0) + 1];
  const { shown, from: begins, ahead } = shownAt(all, from);
  const mark: [number, number] = [from - begins + ahead, Math.min(to - begins + ahead, shown.length)];
  return { text: shown, marks: to > from && mark[1] > mark[0] ? [mark] : [] };
}

// The parts of a sentence that say what it is about, wherever they stand: a number with its word, names in code, paths, what stands in
// quotes, names in capitals. name: only its capital speaks for it. closed: nothing inside of it is one by itself.
const PARTS: { of: RegExp; name?: true; closed?: true }[] = [
  { of: /`([^`\n]{3,80})`|"([^"\n]{3,80})"|“([^”\n]{3,80})”|„([^“”\n]{3,80})[“”]|«([^»\n]{3,80})»/gu, closed: true },
  { of: /(?<![\p{L}\p{N}/])((?:~|\.{1,2})?\/?(?:[\w@.-]+\/)+[\w@.-]*\w|[\w-]+(?:\.[\w-]+)*\.(?:[cm]?[jt]sx?|json|md|py|go|rs|rb|java|kt|swift|c|h|cpp|cs|php|sql|ya?ml|toml|sh|css|html|txt|env|csv))(?![\p{L}\p{N}])/gu, closed: true },
  { of: /([\p{L}_][\p{L}\p{N}_.]*\s*[=:]\s*\d[\d.,]*\d|[\p{L}_][\p{L}\p{N}_.]*\s*[=:]\s*\d)(?![\p{L}\p{N}])/gu, closed: true },
  { of: /(?<![\p{L}\p{N}_.])([$€£%]\s?\d(?:[\d.,]*\d)?|\d[\d.,:]*(?:\s?[%°€$]|[ \u00a0-]?\p{L}[\p{L}\p{N}]*))/gu },
  { of: /(?<![\p{L}\p{N}_.])((?:[A-Za-z$][\w$]*)?(?:_[\w$]+|[a-z][A-Z][\w$]*|\.[a-z][\w$]*)[\w$.]*(?<!\.)(?:\(\))?|[A-Z][A-Z0-9]{2,})(?![\p{L}\p{N}_])/gu },
  { of: /(?<=[\p{L}\p{N},;:)] )(\p{Lu}[\p{L}\p{N}]+(?: \p{Lu}[\p{L}\p{N}]+)*)/gu, name: true },
];
const MOST_PARTS = 8;
const READ = 4_000; // letters that are looked through. One long word takes the expressions above very long: its end, and what the cut left there, is not read
const LONG_WORD = /\S{200,}/g;
export function tellingParts(sentence: string): { text: string; name?: true }[] {
  const text = sentence
    .slice(0, READ)
    .normalize('NFC')
    .replace(LONG_WORD, (w) => w.slice(0, 200).replace(/[\w.$/@-]+$/, ''))
    .replace(/\s+/g, ' ');
  const whole = new Wanted(text).words;
  const found = new Map<string, { text: string; name?: true }>();
  const closed: [number, number][] = [];
  for (const { of, name, closed: closes } of PARTS) {
    for (const m of text.matchAll(of)) {
      const [from, to] = [m.index, m.index + m[0].length];
      if (closed.some(([a, b]) => from >= a && from < b)) continue;
      if (closes) closed.push([from, to]);
      const part = m.slice(1).find(Boolean)!.trim();
      const { words, enough } = new Wanted(part);
      if (enough && words !== whole && !found.has(words) && !(name && [...found.keys()].some((k) => k.includes(words)))) found.set(words, { text: part, ...(name ? { name } : {}) });
    }
  }
  return [...found.values()].slice(0, MOST_PARTS);
}

/* ---------- what is known ---------- */

type Node = string; // a chat, or an agent of one: "<chat>\n<call>"
const nodeOf = (s: Speaker | null): Node | null => (!s || typeof s === 'string' ? null : s.agent ? `${s.chatId}\n${s.agent}` : s.chatId);
const chatOf = (n: Node): Id => n.split('\n', 1)[0]!;

// From one that has the words to another one. got: when it came there; Infinity: it still waits.
interface Edge {
  from: Node | 'user';
  to: Node;
  at: number;
  got: number;
  kind: HeardWay['kind'];
  text: string; // in one line
  whole?: string; // when the words stand in it
  begins?: string; // to find it where it came as the result of a call
  seq?: number; // the line where it came in, if a line said so
  holds: boolean;
  messageId?: Id;
}
// Where the words stand first. line null: the transcript has no line of its own for it that was read.
interface Hit {
  at: number;
  line: Pick<Saying, 'seq' | 'from' | 'tool' | 'file' | 'text'> | null;
  by?: Edge;
}
interface Edit {
  node: Node;
  file: string;
  at: number;
  seq: number;
  holds: boolean;
  out: boolean;
  line: Hit['line'];
}

const ms = (at: IsoTime): number => Date.parse(at);
const iso = (at: number): IsoTime => new Date(at).toISOString();
const NEAR_MS = 5_000; // between a message and the call that sent it
const LINE = 300;
const FILES = 20;
const AGENTS = 100;

// What the answer needs of the app.
export interface Around {
  knows(chatId: Id): boolean;
  goneName(chatId: Id): string | undefined; // of a chat that is not on the map any more
  tell(chatId: Id): HeardTell;
  taskAt(chatId: Id, at: IsoTime): Id | null; // the task that a chat was in then
  work(taskId: Id): { is: HeardWork['is']; folders: string[] } | null; // null: it goes on
  folder(chatId: Id): string; // where a chat works
  // The line of a chat between two times that has these words, for a message that came as the result of a call, or whose sending call is
  // wanted. Without one the last line up to then, with no text; null: none.
  line(chatId: Id, from: IsoTime, to: IsoTime, has: (text: string) => boolean): Pick<Saying, 'seq' | 'text' | 'tool'> | null;
}

export interface Origin {
  text: string; // the whole sentence
  part?: string; // the search goes by this part of it
  at: IsoTime; // when it was said
  chatId: Id; // in whose transcript it was asked, and in which line
  seq: number;
  said: Saying | null; // that line; null: it is no saying, as a tool's result
  from: Id | 'user' | 'app';
  agent?: string; // name
  outside?: OutsideText;
}

export class Hearing {
  private readonly wanted: Wanted;
  // chats: that have it by their lines; letters: by a message that one sent or got; waits: by one that it did not get yet.
  private readonly parts: { text: string; name?: true; wanted: Wanted; chats: Set<Id>; letters: Set<Id>; waits: Set<Id> }[];
  private readonly words: string; // that are looked for
  private readonly since: number;
  private readonly hits = new Map<Node, Hit>();
  private readonly inner: Edge[] = []; // between a chat and its agents, and what the user wrote
  private letters: Edge[] = []; // between chats
  private readonly came = new Map<Id, { at: number; seq: number }>(); // messages, in the chat that got them
  private corrections = new Map<Id, Message>();
  private readonly edits = new Set<Edit>();
  private readonly calls = new Map<string, Edit>(); // the last edit of each call id of a chat
  private readonly agents = new Map<Id, ReadonlyMap<string, AgentOf>>();
  private readonly looked = new Map<Id, number>(); // lines

  constructor(private readonly origin: Origin) {
    this.words = origin.part ?? origin.text;
    this.wanted = new Wanted(this.words);
    this.parts = tellingParts(origin.text).map((p) => ({ ...p, wanted: new Wanted(p.text), chats: new Set<Id>(), letters: new Set<Id>(), waits: new Set<Id>() }));
    this.since = ms(origin.at);
    const { said, chatId, seq } = origin;
    const node = nodeOf(said?.kind === 'message' ? said.to : said && said.from !== 'user' ? said.from : null) ?? chatId;
    if (said?.kind !== 'message') {
      this.hit(node, { at: this.since, line: said ?? { seq, from: { chatId }, text: origin.text } });
      for (const p of this.parts) p.chats.add(chatId);
    }
    if (this.otherSaid) for (const p of this.parts) p.chats.add(origin.from);
    this.looked.set(chatId, 0);
  }

  // Another chat than the one where it was asked said it.
  private get otherSaid(): boolean {
    const { from, chatId } = this.origin;
    return from !== 'user' && from !== 'app' && from !== chatId;
  }

  private hit(node: Node, hit: Hit): void {
    const has = this.hits.get(node);
    if (!has || hit.at < has.at) this.hits.set(node, hit);
  }

  private test(text: string, chatId: Id): boolean {
    const low = flat(text);
    for (const p of this.parts) if (!p.chats.has(chatId) && p.wanted.in(low) >= 0) p.chats.add(chatId);
    return this.wanted.in(low) >= 0;
  }

  // The lines of a chat were read: so many more.
  read(chatId: Id, lines: number, agents: ReadonlyMap<string, AgentOf>): void {
    this.looked.set(chatId, (this.looked.get(chatId) ?? 0) + lines);
    this.agents.set(chatId, agents);
  }

  // A line of a transcript. The letters came first (sent), so that corrections are known.
  said(s: Saying): void {
    const at = ms(s.at);
    if (at < this.since || (s.messageId && this.corrections.has(s.messageId))) return;
    const [from, to] = [nodeOf(s.from), nodeOf(s.to)];
    const holds = this.test(s.text, s.chatId);
    if (s.messageId) this.came.set(s.messageId, { at, seq: s.seq });
    const line = holds ? { seq: s.seq, from: s.from, tool: s.tool, file: s.file, text: s.text } : null;
    if (s.kind === 'message') {
      // The letter itself has who sent it when. Before messages were named in the lines, only the line has it.
      if (from && !s.messageId) this.test(s.text, chatOf(from));
      const by: Edge | undefined = from && to && !s.messageId ? { from, to, at, got: at, kind: 'tell', text: s.text, holds, seq: s.seq } : undefined;
      if (by) this.inner.push({ ...by, text: oneLine(s.text, LINE) });
      if (line && to) this.hit(to, { at, line, ...(by ? { by } : {}) });
      return;
    }
    if (from && line) this.hit(from, { at, line });
    if (to && line) this.hit(to, { at, line, ...(s.from === 'user' ? { by: { from: 'user', to, at, got: at, kind: 'user', text: s.text, holds, seq: s.seq, ...(s.messageId ? { messageId: s.messageId } : {}) } } : {}) });
    if (from && to) this.inner.push({ from, to, at, got: at, kind: s.kind === 'report' ? 'answer' : 'ask', text: '', holds });
    if (!from || !s.file) return;
    const edit = { node: from, file: s.file, at, seq: s.seq, holds, out: !holds && !!s.was && this.wanted.in(flat(s.was)) >= 0, line };
    this.edits.add(edit);
    if (s.callId) this.calls.set(`${s.chatId}\n${s.callId}`, edit);
  }

  // This call did not work, or was refused: nothing of it is in a file. Who wrote it knows the words all the same.
  failed(chatId: Id, callId: string): void {
    const edit = this.calls.get(`${chatId}\n${callId}`);
    if (!edit) return;
    this.edits.delete(edit);
    if (edit.line) delete edit.line.file;
  }

  // All messages since then, again with each answer: what still waited may have been read. The user's come first.
  *sent(messages: Iterable<Message>): Generator<undefined, void> {
    const letters: Edge[] = [];
    const corrections = new Map<Id, Message>();
    const inParts = this.parts.map(() => ({ letters: new Set<Id>(), waits: new Set<Id>() }));
    for (const m of messages) {
      yield;
      if (m.corrects !== undefined) corrections.set(m.id, m);
      const about = m.from === 'app' && m.replyTo ? corrections.has(m.replyTo) : false;
      if (m.corrects !== undefined || about || m.to === 'user' || ['failed', 'dropped'].includes(m.status) || m.kind === 'shell' || ms(m.at) < this.since) continue;
      const whole = m.summary ? `${m.text}\n${m.summary}` : m.text;
      const low = flat(whole);
      const holds = this.wanted.in(low) >= 0;
      this.parts.forEach((p, i) => {
        if (p.wanted.in(low) < 0) return;
        inParts[i]![m.status === 'queued' ? 'waits' : 'letters'].add(m.to);
        if (m.from !== 'user' && m.from !== 'app') inParts[i]!.letters.add(m.from);
      });
      if ((m.from === 'user' || m.from === 'app') && !holds) continue; // both say nothing more of who heard it
      const at = ms(m.at);
      letters.push({ from: m.from === 'app' ? 'user' : m.from, to: m.to, at, got: m.status === 'queued' ? Infinity : at, kind: m.kind, text: oneLine(m.summary || m.text, LINE), holds, messageId: m.id, begins: m.text.trim().slice(0, 80), ...(holds ? { whole } : {}) });
    }
    this.letters = letters;
    this.corrections = corrections;
    this.parts.forEach((p, i) => Object.assign(p, inParts[i]));
  }

  // The chats in the order in which it can have come to them, as far as is known now.
  reached(): Id[] {
    const { known } = this.sweep(this.copy());
    return [...new Set([...known].sort((a, b) => a[1].at - b[1].at).map(([n]) => chatOf(n)))];
  }

  // Forward in time: from each that has them, or may have them, by what it sent after that.
  private sweep(hits: Map<Node, Hit>): { known: Map<Node, { at: number; by?: Edge }>; waits: Map<Node, Edge> } {
    const edges = [...this.inner, ...this.letters.map((e) => ({ ...e, got: e.got === Infinity ? e.got : (this.came.get(e.messageId!)?.at ?? e.got) }))].sort((a, b) => a.at - b.at);
    const waits = new Map<Node, Edge>();
    const wait = (e: Edge) => {
      const has = waits.get(e.to);
      if (!has || (e.holds && !has.holds)) waits.set(e.to, e);
    };
    const put = (node: Node, hit: Hit) => {
      const has = hits.get(node);
      // The line of a message and the message are one: together they say where it stands and by whom it came.
      if (has && hit.by?.messageId && this.came.get(hit.by.messageId)?.seq === has.line?.seq && has.line) has.by = hit.by;
      else if (!has || hit.at < has.at) hits.set(node, hit);
    };
    for (const e of edges) {
      if (!e.holds) continue;
      if (e.got === Infinity) wait(e);
      else if (e.messageId) put(e.to, { at: e.got, line: null, by: e });
      const sender = e.from !== 'user' ? hits.get(e.from) : undefined;
      if (e.from !== 'user' && !(sender && sender.at <= e.at + NEAR_MS)) put(e.from, { at: e.at, line: null });
    }
    const known = new Map<Node, { at: number; by?: Edge }>();
    for (const [node, h] of hits) known.set(node, { at: h.at, by: h.by });
    for (let again = true, n = 0; again && n < 5; n++) {
      again = false; // two at the same moment can stand the wrong way round
      for (const e of edges) {
        const from = e.from === 'user' ? undefined : known.get(e.from);
        if (!from || from.at > e.at + (e.holds ? NEAR_MS : 0)) continue;
        if (e.got === Infinity) wait(e);
        else if (e.got < (known.get(e.to)?.at ?? Infinity)) {
          known.set(e.to, { at: e.got, by: e });
          again = true;
        }
      }
    }
    return { known, waits };
  }

  private copy(): Map<Node, Hit> {
    return new Map([...this.hits].map(([n, h]) => [n, { ...h }]));
  }

  // Stops in between, for whoever may not wait for all of it at once. left: chats that were not read whole.
  *answer(around: Around, left: number): Generator<undefined, WhoHeard> {
    const { origin } = this;
    const hits = this.copy();
    if (this.otherSaid) hits.set(origin.from, { at: this.since, line: null }); // it said them
    const { known, waits } = this.sweep(hits);
    const chats = new Map<Id, HeardChat>();
    const held = new Map<Id, Edit[]>();
    for (const e of this.edits) if (e.holds) held.set(chatOf(e.node), [...(held.get(chatOf(e.node)) ?? []), e]);
    const corrections = [...this.corrections.values()].filter((m) => !['failed', 'dropped'].includes(m.status) && sameWords(m.corrects!, origin.text));
    const newest = corrections.reduce<Message | undefined>((a, b) => (a && a.at > b.at ? a : b), undefined);
    const inChat = new Map<Id, Node[]>();
    for (const n of [...known.keys(), ...waits.keys()]) {
      const id = chatOf(n);
      if (around.knows(id)) inChat.set(id, [...(inChat.get(id) ?? []).filter((x) => x !== n), n]);
    }
    for (const [chatId, nodes] of inChat) {
      yield;
      const own = known.get(chatId);
      const agents = this.agentsOf(chatId, nodes, known, hits);
      const [first] = nodes.flatMap((n) => (hits.has(n) ? [{ n, h: hits.get(n)! }] : [])).sort((a, b) => a.h.at - b.h.at);
      // Of one that may have it, the message with the words that waits says more.
      const inQueue = waits.get(chatId);
      const waiting = own && (first || !inQueue?.holds) ? undefined : inQueue;
      const by = waiting ?? hits.get(chatId)?.by ?? own?.by;
      // By its own agent is no way from another chat.
      const way = by && (by.from === 'user' || !by.from.includes('\n')) && by.from !== chatId ? by : undefined;
      const files = [...new Set((held.get(chatId) ?? []).map((e) => within(e.file, [around.folder(chatId)])))];
      const told = corrections.findLast((m) => m.to === chatId);
      const name = around.goneName(chatId);
      const times = [...nodes.flatMap((n) => known.get(n)?.at ?? []), ...(waiting ? [waiting.at] : [])];
      chats.set(chatId, {
        chatId,
        ...(name !== undefined ? { name } : {}),
        heard: first || waiting?.holds ? 'has' : 'may',
        at: iso(first ? first.h.at : waiting ? waiting.at : Math.min(...times)),
        ...(first ? { place: this.place(chatId, first.n, first.h, around) } : {}),
        ...(way ? { way: { from: way.from, kind: way.kind, at: iso(way.at), text: oneLine(way.text, LINE), holds: way.holds, ...(way.messageId ? { messageId: way.messageId } : {}), ...this.cameIn(chatId, way, around) } } : {}),
        ...(own || waiting ? {} : { onlyAgents: true as const }),
        ...(waiting ? { waits: true as const } : {}),
        ...(files.length ? { files: files.slice(0, FILES) } : {}),
        ...(agents.length ? { agents: agents.slice(0, AGENTS) } : {}),
        ...(agents.length > AGENTS ? { agentsMore: agents.length - AGENTS } : {}),
        ...(told ? { told: { at: told.at, read: told.status !== 'queued' } } : {}),
        tell: around.tell(chatId),
      });
    }
    const all = [...this.looked.values()].filter((n) => n > 0).length;
    const inParts = this.parts.map((p) => {
      const has = new Set([...p.chats, ...p.letters]);
      const many = (ids: Iterable<Id>) => [...ids].filter((id) => around.knows(id)).length;
      return { ...p, count: many(has), waiting: many([...p.waits].filter((id) => !has.has(id))) };
    });
    return {
      text: oneLine(this.words, 2 * LINE),
      said: { from: origin.from, at: origin.at, ...(origin.agent ? { agent: origin.agent } : {}), ...(origin.outside ? { outside: origin.outside } : {}) },
      chats: [...chats.values()].sort((a, b) => Number(b.chatId === origin.chatId) - Number(a.chatId === origin.chatId) || a.at.localeCompare(b.at)),
      // A plain word that more than half of the chats use tells nothing.
      parts: inParts.filter((p) => !(p.name && all > 3 && p.count * 2 > all)).map((p) => ({ text: p.text, chats: p.count, ...(p.waiting ? { waits: p.waiting } : {}) })),
      work: yield* this.work(known, around),
      ...(newest ? { corrected: { text: correctedTo(newest.text), at: newest.at } } : {}),
      looked: { chats: all, lines: [...this.looked.values()].reduce((a, b) => a + b, 0), left },
      whole: left === 0,
    };
  }

  // The line where a message came in.
  private cameIn(chatId: Id, way: Edge, around: Around): { seq?: number } {
    const known = way.seq ?? (way.messageId ? this.came.get(way.messageId)?.seq : undefined);
    if (known || way.got === Infinity || !way.begins) return known ? { seq: known } : {};
    const line = around.line(chatId, iso(way.at - NEAR_MS), iso(way.at + 120 * NEAR_MS), (text) => text.includes(way.begins!));
    return line?.text ? { seq: line.seq } : {};
  }

  private agentsOf(chatId: Id, nodes: Node[], known: Map<Node, { at: number }>, hits: Map<Node, Hit>): HeardAgent[] {
    const all = this.agents.get(chatId);
    const weight = (h: Heard) => Number(h === 'may');
    return nodes
      .flatMap((n): HeardAgent[] => {
        const callId = n.split('\n')[1];
        const k = known.get(n);
        if (!callId || !k) return [];
        const agent = all?.get(callId);
        const hit = hits.get(n);
        return [{ callId, name: agent?.name ?? 'Subagent', ...(agent?.by ? { under: agent.by } : {}), heard: hit ? 'has' : 'may', at: iso(Math.min(k.at, hit?.at ?? Infinity)), seq: hit?.line?.seq ?? agent?.seq ?? 1 }];
      })
      .sort((a, b) => weight(a.heard) - weight(b.heard) || a.at.localeCompare(b.at));
  }

  private place(chatId: Id, node: Node, { at, line, by }: Hit, around: Around): HeardPlace {
    const has = (text: string) => this.wanted.in(flat(text)) >= 0;
    // Sent: its call or its words stand shortly before. Got: the line comes behind, also as the result of a call.
    const came = by?.messageId ? this.came.get(by.messageId) : undefined;
    const found = line ?? (came ? null : around.line(chatId, iso(by ? at - NEAR_MS : at - 12 * NEAR_MS), iso(by ? at + 120 * NEAR_MS : at + NEAR_MS), has));
    const seq = found?.seq ?? came?.seq ?? 1;
    const agent = node.includes('\n') ? (this.agents.get(chatId)?.get(node.split('\n')[1]!)?.name ?? 'Subagent') : undefined;
    const from = line ? (typeof line.from === 'string' ? line.from : line.from.chatId) : by ? (by.from === 'user' ? 'user' : chatOf(by.from)) : chatId;
    return { seq, at: iso(at), from, ...(found?.tool ? { tool: found.tool } : {}), ...(line?.file ? { file: within(line.file, [around.folder(chatId)]) } : {}), ...(agent ? { agent } : {}), ...placeOf(found?.text || (by?.whole ?? by?.text ?? ''), this.wanted) };
  }

  private *work(known: Map<Node, { at: number }>, around: Around): Generator<undefined, HeardWork[]> {
    const tasks = new Map<Id, HeardWork | null>();
    for (const e of [...this.edits].sort((a, b) => a.at - b.at)) {
      yield;
      const chatId = chatOf(e.node);
      const after = Math.min(known.get(e.node)?.at ?? Infinity, known.get(chatId)?.at ?? Infinity) <= e.at;
      if (!e.holds && !after && !e.out) continue;
      const taskId = around.knows(chatId) ? around.taskAt(chatId, iso(e.at)) : null;
      if (!taskId) continue;
      const work = tasks.has(taskId) ? null : around.work(taskId);
      if (!tasks.has(taskId) && (e.holds || after)) tasks.set(taskId, work && { taskId, is: work.is, holds: false, files: [] });
      const row = tasks.get(taskId);
      if (!row) continue;
      const path = within(e.file, around.work(taskId)!.folders);
      const file = row.files.find((f) => f.path === path);
      if (e.holds) {
        row.holds = true;
        if (file) delete file.out;
        else row.files.push({ path, chatId, seq: e.seq });
      } else if (e.out && file) file.out = true;
    }
    return [...tasks.values()]
      .filter((t) => t !== null)
      .map((t) => ({ ...t, files: t.files.slice(0, FILES) }))
      .sort((a, b) => Number(b.holds) - Number(a.holds));
  }
}

// A path from the folder that it lies in.
const within = (path: string, folders: readonly string[]): string => {
  const folder = folders.find((f) => f && path.startsWith(`${f.replace(/\/$/, '')}/`));
  return folder ? path.slice(folder.replace(/\/$/, '').length + 1) : path;
};
