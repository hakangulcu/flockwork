// The trail of an order (shared/trail.ts), read from the store: only short parts of a transcript, found with an index.
import { setImmediate as breath } from 'node:timers/promises';
import type { Chat, Id, Message, Task, TaskTime, Trail, TrailDetail, TrailOf, TrailRows, TranscriptEvent, TranscriptItem } from '../shared/protocol.js';
import { shorten } from '../shared/checks.js';
import { ownWords, withoutNote } from '../shared/own-words.js';
import { briefly, buildTrail, trailDetail, type TrailSource } from '../shared/trail.js';
import { isShell, plainPath } from '../shared/trail-summary.js';
import { askedAtRest } from './lookers.js';
import { lengthOf, unpacked } from './packed.js';
import type { Store } from './store.js';

type Row = Record<string, unknown>;
// As the index in store.ts has it, or SQLite does not use it.
const TURNS = "json_extract(item, '$.type') IN ('user_text', 'turn_end')";
const SENT = "json_extract(data, '$.from')";
const AT = "json_extract(data, '$.at')";
const SLICE_MS = 12; // of work before the engine may do something else
const READ_CHARS = 1_000_000; // of lines read at once
const PAGE = 100;
const PAGES = 400;
const ASKED = 500; // messages of one chat, where a question about a task is looked for
const KEPT_CHARS = 24_000_000; // of all pages kept
const LONG = 600; // what a trail needs of a long text
const LAST = 400; // and of what a command printed also the end, and what lies between that says how a test or a build went
const COMMAND = 20_000; // a command is read whole: its end can change what its result means

const parse = (chatId: Id, r: Row): TranscriptEvent => ({ chatId, seq: Number(r.seq), at: String(r.at), item: untagged(unpacked(String(r.item))) });
// A line that was kept before the tags were known.
const untagged = (item: TranscriptItem): TranscriptItem =>
  item.type === 'user_text' && item.from === 'user' ? { ...item, text: ownWords(item.text) || item.text } : item.type === 'subagent' && item.text ? { ...item, text: withoutNote(item.text) } : item;

// A line as a trail needs it: long texts cut short, and of a change only which lines came and went.
function slim(item: TranscriptItem): TranscriptItem {
  if (item.type === 'tool_result') return { ...item, text: shorten(item.text, LONG, LAST), ...(item.diffs ? { diffs: item.diffs.map((d) => ({ ...d, hunks: d.hunks.map((h) => ({ ...h, lines: h.lines.map((l) => l.slice(0, 1)) })) })) } : {}) };
  if (item.type === 'tool_call') return { ...item, input: short(item.input, isShell(item.name) ? COMMAND : 2 * LONG) };
  return item.type === 'thinking' || item.type === 'subagent' ? { ...item, text: '' } : item;
}
// The length stays in it: two commands that begin alike are not the same one.
function short(value: unknown, max: number): unknown {
  if (typeof value === 'string') return value.length > max ? `${value.slice(0, max)}… (${value.length})` : value;
  if (Array.isArray(value)) return value.map((v) => short(v, max));
  return value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, short(v, max)])) : value;
}

// Lines of a transcript never change: those that a trail read stay here for the next look at it, until others need the room.
class Pages {
  private readonly kept = new Map<string, { rows: TranscriptEvent[]; chars: number }>();
  private chars = 0;

  // The lines of one page that are there, from `from` on; fewer when they are long.
  read(chatId: Id, page: number, from: number, load: (from: number, to: number) => { rows: TranscriptEvent[]; chars: number }): TranscriptEvent[] {
    const key = `${chatId} ${page}`;
    const [first, last] = [page * PAGE + 1, (page + 1) * PAGE];
    const has = this.kept.get(key) ?? { rows: [], chars: 0 };
    this.kept.delete(key);
    this.kept.set(key, has);
    while (has.rows.length < PAGE && first + has.rows.length <= from) {
      const more = load(first + has.rows.length, last);
      if (!more.rows.length) break;
      has.rows.push(...more.rows);
      has.chars += more.chars;
      this.chars += more.chars;
    }
    for (const [k, p] of this.kept) {
      if ((this.kept.size <= PAGES && this.chars <= KEPT_CHARS) || k === key) break;
      this.kept.delete(k);
      this.chars -= p.chars;
    }
    return has.rows.slice(from - first);
  }
}
const pagesOf = new WeakMap<Store, Pages>();

// When a chat was in which task. Of one from before protocol 44 only the task it is in is known: it counts from the creation of that,
// or from its own, when it is the copy of a session from another folder.
export function timesIn(chat: Chat, task: (id: Id) => Task | undefined): TaskTime[] {
  if (chat.tasks || !chat.taskId) return chat.tasks ?? [];
  const made = task(chat.taskId)?.createdAt ?? chat.createdAt;
  return [{ id: chat.taskId, from: chat.importedFrom && chat.createdAt > made ? chat.createdAt : made }];
}
export const inside = (folder: string, path: string): boolean => plainPath(path) === plainPath(folder) || plainPath(path).startsWith(`${plainPath(folder)}/`);

// What the engine has in memory: also chats that it removed.
export interface Known {
  chat(id: Id): Chat | undefined;
  task(id: Id): Task | undefined;
  chats(): Iterable<Chat>;
  worktreesOf(task: Task): string[]; // where its code is, or was
  leftOf(task: Task): number; // how often a chat went on without it, as its log says
}

export function sourceOf(store: Store, { chat, task, chats, worktreesOf, leftOf }: Known): TrailSource {
  const { db } = store;
  let pages = pagesOf.get(store);
  if (!pages) pagesOf.set(store, (pages = new Pages()));
  const message = (r: Row | undefined): Message | undefined => r && (JSON.parse(String(r.data)) as Message);
  const end = (n: number) => Math.min(n, Number.MAX_SAFE_INTEGER);
  const rows = db.prepare('SELECT seq, at, item FROM transcript WHERE chat_id = ? AND seq BETWEEN ? AND ? ORDER BY seq LIMIT ?');
  const marks = db.prepare(`SELECT seq, at, item FROM transcript WHERE chat_id = ? AND seq >= ? AND ${TURNS} ORDER BY seq LIMIT ?`);
  const before = db.prepare(`SELECT seq, at, item FROM transcript WHERE chat_id = ? AND seq <= ? AND ${TURNS} ORDER BY seq DESC LIMIT 1`);
  const markAt = db.prepare(`SELECT seq FROM transcript WHERE chat_id = ? AND ${TURNS} AND at <= ? ORDER BY seq DESC LIMIT 1`);
  const first = db.prepare('SELECT seq, at FROM transcript WHERE chat_id = ? ORDER BY seq LIMIT 1');
  const lastAt = db.prepare('SELECT seq FROM transcript WHERE chat_id = ? AND seq BETWEEN ? AND ? AND at <= ? ORDER BY seq DESC LIMIT 1');
  const startOf = db.prepare("SELECT seq FROM transcript WHERE chat_id = ? AND json_extract(item, '$.type') = 'subagent' AND json_extract(item, '$.callId') = ? AND seq <= ? AND json_extract(item, '$.status') = 'started' ORDER BY seq DESC LIMIT 1");
  const byId = db.prepare('SELECT data FROM messages WHERE id = ?');
  const reply = db.prepare("SELECT data FROM messages WHERE json_extract(data, '$.replyTo') = ? AND kind = 'answer' ORDER BY seq LIMIT 1");
  const sent = (order: string) => db.prepare(`SELECT data FROM messages WHERE ${SENT} = ? AND ${AT} >= ? AND ${AT} <= ? ORDER BY ${AT} ${order}, seq ${order} LIMIT ?`);
  const [oldest, newest] = [sent('ASC'), sent('DESC')];
  // Stops early behind long lines.
  const load = (chatId: Id, from: number, to: number, limit: number, make: (item: TranscriptItem) => TranscriptItem) => {
    const out = { rows: [] as TranscriptEvent[], chars: 0 };
    let chars = 0;
    for (const r of rows.iterate(chatId, from, end(to), limit) as Iterable<Row>) {
      const all = parse(chatId, r);
      chars += lengthOf(String(r.item), all.item);
      const e = { ...all, item: make(all.item) };
      out.rows.push(e);
      out.chars += e.item.type === 'tool_result' ? e.item.text.length + 300 : Math.min(String(r.item).length, 20_000);
      if (chars > READ_CHARS) break;
    }
    return out;
  };
  // What others were asked about the code of a task while its coder rested, up to its merge: who asked may stand outside the task.
  const askedOf = (t: Task): Message[] => {
    const coder = t.coderChatId ? chat(t.coderChatId) : undefined;
    if (!coder) return [];
    const until = t.merged?.at ?? null;
    const rests: { from: string; to: string | null }[] = [];
    for (let from = 1; ; ) {
      const page = marks.all(coder.id, from, PAGE).map((r) => parse(coder.id, r));
      for (const { at, item } of page) {
        const last = rests.at(-1);
        if (last && !last.to) last.to = at; // the next turn begins, or this is a later end of the same
        if (item.type === 'turn_end' && (!until || at < until)) rests.push({ from: at, to: null });
      }
      if (page.length < PAGE) break;
      from = page.at(-1)!.seq + 1;
    }
    const last = rests.at(-1);
    if (last && until) last.to = last.to && last.to < until ? last.to : until;
    return askedAtRest(t, coder, rests, { known: chat, sentBy: (id, from, to) => store.sentBetween(id, from, to, ASKED) }).asks;
  };
  return {
    chat,
    task: (id) => {
      const t = task(id);
      if (!t) return undefined;
      const folders = worktreesOf(t);
      const times = new Map<Id, TaskTime[]>();
      let left = 0;
      for (const c of chats()) {
        const its = timesIn(c, task).filter((x) => x.id === id);
        // Before 39 Finish did not say whom it let go: one that worked in the worktree was one of them.
        if (t.status === 'done' && c.found && !c.taskId && !c.tasks && folders.some((f) => inside(f, c.cwd))) its.push({ id, from: t.createdAt, to: t.log.at(-1)?.at ?? t.createdAt });
        if (its.length) times.set(c.id, its);
        left += its.filter((x) => x.to).length;
      }
      return { chats: [...times.keys()], folders, times, asked: askedOf(t), ...((t.status === 'done' && !folders.length) || leftOf(t) > left ? { unsure: true as const } : {}) };
    },
    near: (folders) => [...chats()].filter((c) => folders.some((f) => inside(f, c.cwd))).map((c) => c.id),
    message: (id) => message(byId.get(id)),
    answerTo: (id) => message(reply.get(id)),
    sentBy: (id, from, to, limit, fromEnd) => {
      const list = (fromEnd ? newest : oldest).all(id, from ?? '', to ?? '9', limit).map((r) => message(r)!);
      return fromEnd ? list.reverse() : list;
    },
    rows: (id, from, to, limit) => {
      const at = Math.max(1, from);
      if (at > to) return [];
      const got = pages.read(id, Math.floor((at - 1) / PAGE), at, (a, b) => load(id, a, b, PAGE, slim));
      return got.slice(0, Math.min(limit, to - at + 1));
    },
    full: (id, from, to, limit) => load(id, from, to, limit, (item) => item).rows,
    marks: (id, from, limit) => marks.all(id, from, limit).map((r) => parse(id, r)),
    markBefore: (id, seq) => {
      const r = before.get(id, end(seq));
      return r && parse(id, r);
    },
    seqAt: (id, at) => {
      const start = first.get(id);
      return Number(markAt.get(id, at)?.seq ?? (start && String(start.at) <= at ? start.seq : 0));
    },
    lastAt: (id, at, from, to) => Number(lastAt.get(id, from, end(to), at)?.seq ?? 0),
    startOf: (id, callId, seq) => Number(startOf.get(id, callId, end(seq))?.seq ?? 0),
  };
}

// The user sees all of their own; no chat ever gets a trail. A large one is made in
// short stretches: the engine serves the chats in between.
export async function readTrail(store: Store, known: Known, of: TrailOf, { rows, whole = false, brief = false }: { rows?: TrailRows; whole?: boolean; brief?: boolean } = {}): Promise<Trail | TrailDetail> {
  const source = sourceOf(store, known);
  const work: Generator<undefined, Trail | TrailDetail> = rows ? trailDetail(source, rows, whole) : brief ? briefly(buildTrail(source, of)) : buildTrail(source, of);
  for (let since = performance.now(); ; ) {
    const r = work.next();
    if (r.done) return r.value;
    if (performance.now() - since < SLICE_MS) continue;
    await breath();
    since = performance.now();
  }
}
