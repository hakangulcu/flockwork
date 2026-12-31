// The search in all chats. The index is SQLite's full text search over pieces of the transcripts: some lines of one chat that
// follow each other. It only knows which three letters stand in which piece, not where, which keeps it small. What the pieces
// that can have the words say is read from the transcript (shared/search.ts).
// It is made and kept up in the background, a few milliseconds at a time. All of it can be made again from the transcripts.

import { setImmediate as breath } from 'node:timers/promises';
import { appError } from '../shared/clean.js';
import type { ChatSearch, Id, TranscriptItem } from '../shared/protocol.js';
import { canFind, Findings, fold, lineOf, wordsOf, type Line } from '../shared/search.js';
import { SEARCH_TEXT, type Store } from './store.js';

const PIECE = 8_000; // characters. Longer ones make a smaller index and more to read for an answer
const STEP_MS = 5; // of work without a stop; one more line or piece can come on top
const JOIN_PAGES = 48; // of the index, joined in one step
const PAUSE_MS = 15; // between two steps
const FIRST_MS = 3_000; // after the start, when there may be much to do
const IDLE_MS = 15_000; // between two looks for new lines. A search looks first, so nothing waits for this
const READ_MS = 50; // of a search, for what the pieces say; longer while nothing is found
const SLICE_MS = 10; // of that without a stop

export interface SearchDeps {
  store: Store;
  chats(): Id[]; // that can be found, the oldest first
  log(line: string): void;
  readMs?: number; // for tests
}

interface Piece {
  id: number | null; // null: not kept yet
  to: number; // the last line that was read for it
  at: string; // of its last line with words
  size: number;
  lines: number[]; // with words
  texts: string[];
  grown: boolean;
}

type Row = Record<string, unknown>;

export class ChatSearcher {
  private readonly known = new Set<Id>(); // chats that were compared with the index, or are in it
  private readonly behind = new Set<Id>(); // with lines that are not in the index
  private readonly gone = new Set<Id>(); // in the index, and not in the app any more
  private readonly sql;
  private joins = true; // the index has parts to join
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;
  private failure = ''; // the last one
  private skipped = false; // a line that cannot be read was in the log
  private readonly asked = new WeakMap<object, object>(); // the last question of each window

  constructor(private readonly deps: SearchDeps) {
    const { db } = deps.store;
    this.sql = {
      // Results of tools and thoughts are not found, and can be long.
      after: db.prepare(`SELECT seq, at, CASE WHEN item LIKE '{"type":"tool_result"%' OR item LIKE '{"type":"thinking"%' THEN NULL ELSE item END AS item FROM transcript WHERE chat_id = ? AND seq > ? ORDER BY seq`),
      line: db.prepare('SELECT at, item FROM transcript WHERE chat_id = ? AND seq = ?'),
      last: db.prepare('SELECT id, to_seq, at, size, lines FROM search_pieces WHERE chat_id = ? ORDER BY to_seq DESC LIMIT 1'),
      add: db.prepare('INSERT INTO search_pieces (chat_id, to_seq, at, size, lines) VALUES (?, ?, ?, ?, ?)'),
      grow: db.prepare('UPDATE search_pieces SET to_seq = ?, at = ?, size = ?, lines = ? WHERE id = ?'),
      some: db.prepare('SELECT id FROM search_pieces WHERE chat_id = ? ORDER BY to_seq DESC LIMIT 50'),
      drop: db.prepare('DELETE FROM search_pieces WHERE id = ?'),
      piece: db.prepare('SELECT chat_id, lines FROM search_pieces WHERE id = ?'),
    };
  }

  // after: what is to be done first. A search does not wait for it.
  start(after: Promise<unknown> = Promise.resolve()): void {
    this.compare();
    void after.then(() => this.timer ?? this.next(FIRST_MS));
  }

  shutdown(): void {
    this.stopped = true;
    clearTimeout(this.timer ?? undefined);
  }

  private next(ms: number): void {
    if (this.stopped) return;
    clearTimeout(this.timer ?? undefined);
    this.timer = setTimeout(() => this.next(this.step(STEP_MS) ? IDLE_MS : PAUSE_MS), ms);
    this.timer.unref();
  }

  // Compares all chats with the index at the next look.
  private compare(): void {
    this.known.clear();
    this.behind.clear();
    this.gone.clear();
    for (const r of this.deps.store.db.prepare('SELECT DISTINCT chat_id FROM search_pieces').all() as Row[]) this.gone.add(String(r.chat_id)); // until look() sees them
  }

  // What is new and what left. A chat that comes back is read again.
  private look(): void {
    const { store, chats } = this.deps;
    const ids = chats();
    const here = new Set(ids);
    for (const id of this.known) {
      if (here.has(id)) continue;
      this.known.delete(id);
      this.behind.delete(id);
      this.gone.add(id);
    }
    for (const id of ids.reverse()) {
      if (this.known.has(id)) {
        if (store.written.has(id)) this.behind.add(id);
        continue;
      }
      this.known.add(id);
      this.gone.delete(id);
      if (store.lastSeq(id) > Number((this.sql.last.get(id) as Row | undefined)?.to_seq ?? 0)) this.behind.add(id);
    }
    store.written.clear();
  }

  // Works on the index for about this long: true when nothing is left to do.
  private step(ms: number): boolean {
    const { db } = this.deps.store;
    try {
      this.look();
      if (!this.behind.size && !this.gone.size && !this.joins) return true;
      const until = performance.now() + ms;
      db.exec('BEGIN');
      try {
        const work = (list: Set<Id>, one: (id: Id) => boolean) => {
          for (const id of list) {
            if (performance.now() > until || !one(id)) return;
            list.delete(id);
          }
        };
        work(this.gone, (id) => this.forget(id));
        work(this.behind, (id) => this.read(id, until));
        this.joins = this.join();
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
      return !this.behind.size && !this.gone.size && !this.joins;
    } catch (err) {
      this.failed(err);
      return true; // not at once again
    }
  }

  // Each step adds a small part to the index. Many of them make it large and slow. True: there is more to join.
  private join(): boolean {
    const { db } = this.deps.store;
    const changes = () => Number((db.prepare('SELECT total_changes() AS n').get() as Row).n);
    const before = changes();
    db.prepare("INSERT INTO search_text (search_text, rank) VALUES ('merge', ?)").run(JOIN_PAGES);
    return changes() - before > 1; // as SQLite says it
  }

  // An index that cannot be read is made again.
  private failed(err: unknown): void {
    if (this.stopped) return;
    const why = appError(err);
    if (why !== this.failure) this.deps.log(`the search in all chats failed: ${why}`); // it tries again at each look
    this.failure = why;
    try {
      const corrupt = (Number((err as { errcode?: number }).errcode) & 0xff) === 11;
      if (corrupt) this.deps.store.db.exec(`DELETE FROM search_pieces; DROP TABLE search_text; ${SEARCH_TEXT}`);
      this.compare();
    } catch (again) {
      this.deps.log(`its index could not be read again: ${appError(again)}`);
    }
  }

  // Some of a chat's pieces, the newest first, so that what is left has no gap: true when none is.
  private forget(chatId: Id): boolean {
    const ids = (this.sql.some.all(chatId) as Row[]).map((r) => Number(r.id));
    const drop = this.deps.store.db.prepare('DELETE FROM search_text WHERE rowid = ?');
    for (const id of ids) {
      drop.run(id);
      this.sql.drop.run(id);
    }
    return ids.length < 50;
  }

  // The lines of a chat that are not in the index: true when all are.
  private read(chatId: Id, until: number): boolean {
    let piece = this.lastPiece(chatId);
    const fresh = (to: number): Piece => ({ id: null, to, at: '', size: 0, lines: [], texts: [], grown: false });
    if (!piece || piece.size >= PIECE) piece = fresh(piece?.to ?? 0);
    let since = piece.to;
    for (const r of this.sql.after.iterate(chatId, since) as Iterable<Row>) {
      piece.to = Number(r.seq);
      const line = r.item ? this.said(String(r.item)) : null;
      if (line) this.grow(piece, piece.to, String(r.at), line.text);
      const full = piece.size >= PIECE;
      const late = performance.now() > until;
      if (!full && !late) continue;
      this.keep(chatId, piece);
      if (late) return false;
      piece = fresh((since = piece.to));
    }
    if (piece.to > since) this.keep(chatId, piece);
    return true;
  }

  private grow(piece: Piece, seq: number, at: string, text: string): void {
    piece.lines.push(seq);
    piece.texts.push(text);
    piece.size += text.length;
    piece.at = at;
    piece.grown = true;
  }

  // With its words when it can still grow: the index has none to add to.
  private lastPiece(chatId: Id): Piece | null {
    const r = this.sql.last.get(chatId) as Row | undefined;
    if (!r) return null;
    const lines = JSON.parse(String(r.lines)) as number[];
    const piece: Piece = { id: Number(r.id), to: Number(r.to_seq), at: String(r.at), size: Number(r.size), lines, texts: [], grown: false };
    if (piece.size < PIECE) piece.texts = lines.map((seq) => this.line(chatId, seq)?.line.text ?? '');
    return piece;
  }

  private keep(chatId: Id, p: Piece): void {
    const row = [p.to, p.at, p.size, JSON.stringify(p.lines)] as const;
    if (p.id === null) p.id = Number(this.sql.add.run(chatId, ...row).lastInsertRowid);
    else this.sql.grow.run(...row, p.id);
    if (p.grown) this.deps.store.db.prepare('INSERT OR REPLACE INTO search_text (rowid, text) VALUES (?, ?)').run(p.id, fold(p.texts.join('\n')));
  }

  // One line that cannot be read is not found: it does not keep the others from it.
  private said(item: string): Line | null {
    try {
      return lineOf(JSON.parse(item) as TranscriptItem);
    } catch (err) {
      if (!this.skipped) this.deps.log(`the search in all chats leaves out a line that it cannot read: ${appError(err)}`);
      this.skipped = true;
      return null;
    }
  }

  private line(chatId: Id, seq: number) {
    const r = this.sql.line.get(chatId, seq) as Row | undefined;
    const line = r && this.said(String(r.item));
    return line ? { at: String(r.at), line } : null;
  }

  // Chats whose lines are not all in the index, or not known to be.
  private unread(here: ReadonlySet<Id>): number {
    return [...here].filter((id) => !this.known.has(id) || this.behind.has(id)).length;
  }

  // Looks for a moment, and longer while nothing is found, with a breath for the chats in between. by: the window that asks. Its
  // next question ends this one.
  async search(typed: string, by: object = this): Promise<ChatSearch> {
    const turn = {};
    this.asked.set(by, turn);
    const words = wordsOf(typed);
    // All runs of three characters in the words. Without one the index cannot say anything.
    if (!canFind(words)) return { chats: [], more: false, unread: 0 };
    const threes = new Set<string>();
    for (const w of words.map((x) => [...x])) for (let i = 0; i + 3 <= w.length; i++) threes.add(w.slice(i, i + 3).join(''));
    this.next(this.step(4 * STEP_MS) ? IDLE_MS : PAUSE_MS); // what was said just now is found
    const found = new Findings();
    let cut = false; // there may be more
    try {
      const pieces = this.deps.store.db
        .prepare('SELECT p.id FROM search_text t JOIN search_pieces p ON p.id = t.rowid WHERE search_text MATCH ? ORDER BY p.at DESC, p.id DESC')
        .all([...threes].map((t) => `"${t.replaceAll('"', '""')}"`).join(' AND ')) as Row[];
      const { chats, readMs = READ_MS } = this.deps;
      const here = new Set(chats());
      let since = performance.now();
      const until = since + readMs;
      for (const { id } of pieces) {
        if (found.done || (found.any && performance.now() > until)) {
          cut = true;
          break;
        }
        if (performance.now() - since > Math.min(SLICE_MS, readMs)) {
          await breath();
          if (this.stopped || this.asked.get(by) !== turn) return { chats: [], more: true, unread: 0 };
          since = performance.now();
        }
        const r = this.sql.piece.get(Number(id)) as Row | undefined;
        if (!r) continue; // its chat left meanwhile
        const chatId = String(r.chat_id);
        if (!here.has(chatId)) continue;
        if (found.full(chatId)) {
          cut = true;
          continue;
        }
        for (const seq of JSON.parse(String(r.lines)) as number[]) {
          const x = this.line(chatId, seq);
          if (x) found.add(chatId, seq, x.at, x.line, words);
        }
      }
    } catch (err) {
      this.failed(err);
      throw new Error('The search did not work just now. Try again in a moment.');
    }
    const here = new Set(this.deps.chats());
    const { chats, more } = found.list();
    return { chats: chats.filter((c) => here.has(c.chatId)), more: more || cut, unread: this.unread(here) };
  }
}
