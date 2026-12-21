// The trail of an order (shared/trail.ts), read from the store: only short parts of a transcript, found with an index.
import type { Chat, Id, Message, Trail, TrailDetail, TrailOf, TrailRows, TranscriptEvent, TranscriptItem } from '../shared/protocol.js';
import { buildTrail, trailDetail, type TrailSource } from '../shared/trail.js';
import type { Store } from './store.js';

type Row = Record<string, unknown>;
// As the index in store.ts has it, or SQLite does not use it.
const TURNS = "json_extract(item, '$.type') IN ('user_text', 'turn_end')";
const SENT = "json_extract(data, '$.from')";
const AT = "json_extract(data, '$.at')";

function sourceOf({ db }: Store, chat: (id: Id) => Chat | undefined): TrailSource {
  const event = (chatId: Id) => (r: Row): TranscriptEvent => ({ chatId, seq: Number(r.seq), at: String(r.at), item: JSON.parse(String(r.item)) as TranscriptItem });
  const message = (r: Row | undefined): Message | undefined => r && (JSON.parse(String(r.data)) as Message);
  const end = (n: number) => Math.min(n, Number.MAX_SAFE_INTEGER);
  const rows = db.prepare('SELECT seq, at, item FROM transcript WHERE chat_id = ? AND seq BETWEEN ? AND ? ORDER BY seq LIMIT ?');
  const marks = db.prepare(`SELECT seq, at, item FROM transcript WHERE chat_id = ? AND seq >= ? AND ${TURNS} ORDER BY seq LIMIT ?`);
  const before = db.prepare(`SELECT seq, at, item FROM transcript WHERE chat_id = ? AND seq <= ? AND ${TURNS} ORDER BY seq DESC LIMIT 1`);
  const markAt = db.prepare(`SELECT seq FROM transcript WHERE chat_id = ? AND ${TURNS} AND at <= ? ORDER BY seq DESC LIMIT 1`);
  const first = db.prepare('SELECT seq, at FROM transcript WHERE chat_id = ? ORDER BY seq LIMIT 1');
  const byId = db.prepare('SELECT data FROM messages WHERE id = ?');
  const reply = db.prepare("SELECT data FROM messages WHERE json_extract(data, '$.replyTo') = ? AND kind = 'answer' ORDER BY seq LIMIT 1");
  const sent = (order: string) => db.prepare(`SELECT data FROM messages WHERE ${SENT} = ? AND ${AT} >= ? AND ${AT} <= ? ORDER BY ${AT} ${order} LIMIT ?`);
  const [oldest, newest] = [sent('ASC'), sent('DESC')];
  return {
    chat,
    message: (id) => message(byId.get(id)),
    answerTo: (id) => message(reply.get(id)),
    sentBy: (id, from, to, limit, fromEnd) => {
      const list = (fromEnd ? newest : oldest).all(id, from ?? '', to ?? '9', limit).map((r) => message(r)!);
      return fromEnd ? list.reverse() : list;
    },
    rows: (id, from, to, limit) => rows.all(id, from, end(to), limit).map(event(id)),
    marks: (id, from, limit) => marks.all(id, from, limit).map(event(id)),
    markBefore: (id, seq) => {
      const r = before.get(id, end(seq));
      return r && event(id)(r);
    },
    seqAt: (id, at) => {
      const start = first.get(id);
      return Number(markAt.get(id, at)?.seq ?? (start && String(start.at) <= at ? start.seq : 0));
    },
  };
}

// chat: any chat that the app has or had. The user sees all of their own; no chat ever gets a trail.
export function readTrail(store: Store, chat: (id: Id) => Chat | undefined, of: TrailOf, rows?: TrailRows): Trail | TrailDetail {
  const source = sourceOf(store, chat);
  return rows ? trailDetail(source, rows) : buildTrail(source, of);
}
