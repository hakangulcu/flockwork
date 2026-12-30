// What stands between two chats for as long as the app has them: how many messages went each way, the first and the last time,
// and which chat of the Claude app started which. For the user's own window only: no chat is told any of it.
import { appError } from '../shared/clean.js';
import { NOT_FOUND, type Chat, type Id, type Message, type PairCount } from '../shared/protocol.js';
import type { ClaudeApp } from './claude-app.js';
import type { Store } from './store.js';

const LOOK_MS = 2_000;
const LEFT_MS = 60_000; // between two looks at one that left the map, until its starter is known

export interface LinksDeps {
  store: Store;
  app: ClaudeApp;
  closing(): boolean;
  chats(): Chat[]; // the Claude chats on the map
  left(): Chat[]; // found ones that left it
  bring(sessionId: string): Promise<void>; // a closed chat comes in, if there is one (closed.ts)
  bringLate(): Promise<void>; // those that did not come at first
  chat(id: Id): Chat | undefined; // on the map or not
  chatWith(sessionId: string): Chat | undefined; // on the map, else a found one that left it
  saveChat(chat: Chat): void;
  changed(pair: PairCount): void;
  log(line: string): void;
}

export class Links {
  private pairs: Map<string, PairCount> | null = null;
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  private failed = false;
  private readonly again = new Map<Id, number>(); // of those that left the map: when to look at it again

  constructor(
    private readonly deps: LinksDeps,
    private readonly lookMs = LOOK_MS,
    private readonly leftMs = (lookMs / LOOK_MS) * LEFT_MS,
  ) {}

  start(): void {
    this.timer ??= setInterval(() => void this.look(), this.lookMs);
    this.timer.unref();
    void this.look();
  }

  shutdown(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  list(): PairCount[] {
    return [...this.all().values()].map((p) => ({ ...p }));
  }

  // A message that was not there before.
  wrote(m: Message): void {
    if (!between(m)) return;
    const p = this.pair(m.from, m.to);
    count(p, m.from, 1, m.at, m.at);
    this.deps.changed({ ...p });
  }

  // It turned out to be between others.
  moved(was: Message, is: Message): void {
    this.pairs = null;
    for (const m of [was, is]) if (between(m)) this.deps.changed({ ...this.pair(m.from, m.to) });
  }

  roundTrip(x: Id, y: Id): void {
    const p = this.pair(x, y);
    p.roundTrips = this.deps.store.addRoundTrip(x, y).roundTrips;
    this.deps.changed({ ...p });
  }

  // The app dropped its copy of the chat, with its messages.
  dropped(id: Id): void {
    for (const [key, p] of this.all()) if (p.a === id || p.b === id) this.pairs!.delete(key);
  }

  private pair(x: Id, y: Id): PairCount {
    const [a, b] = x < y ? [x, y] : [y, x];
    const all = this.all();
    let p = all.get(`${a} ${b}`);
    if (!p) all.set(`${a} ${b}`, (p = { a, b, roundTrips: 0, sent: 0, got: 0 }));
    return p;
  }

  private all(): Map<string, PairCount> {
    if (this.pairs) return this.pairs;
    this.pairs = new Map(this.deps.store.listPairs().map((p) => [`${p.a} ${p.b}`, { ...p, sent: 0, got: 0 }]));
    for (const w of this.deps.store.wrote()) count(this.pair(w.from, w.to), w.from, w.n, w.first, w.last);
    return this.pairs;
  }

  // Who started the chats that the Claude app has, as its records say it, else the file of the chat that did it. It is no
  // `parentId`: that one makes a chat part of the other's team, which places it, holds its end back and carries its notes.
  private look(): Promise<void> {
    return (this.running ??= this.lookNow().finally(() => (this.running = null)));
  }

  // Once it has looked at all chats that are on the map now.
  async looked(): Promise<void> {
    await this.running;
    await this.look();
  }

  private async lookNow(): Promise<void> {
    if (this.deps.closing()) return;
    try {
      const { app } = this.deps;
      await this.deps.bringLate();
      const now = Date.now();
      const left = this.deps.left().filter((c) => (this.again.get(c.id) ?? 0) <= now);
      const chats = [...this.deps.chats(), ...left];
      await app.look(chats.flatMap((c) => c.sessionId ?? []));
      for (const c of left) this.again.set(c.id, now + this.leftMs);
      for (const chat of chats) {
        const at = chat.sessionId && app.starterOf(chat.sessionId);
        if (!at) continue;
        // It stands on its own there now. What the app and the other's file knew of its beginning does not bring that back.
        if (at.free) {
          if (this.again.has(chat.id)) this.again.set(chat.id, Infinity);
          if (chat.startedBy === null) continue;
          const known = !!chat.startedBy;
          chat.startedBy = null;
          // What it asked till then it asked the one that started it, unless the user wrote to it himself.
          if (known && chat.words?.ends && !chat.words.hisAt) chat.words = { ...chat.words, ends: undefined };
          this.deps.saveChat(chat);
          continue;
        }
        const cli = at.by && (await app.cliOf(at.by.id));
        if (cli && !this.deps.chatWith(cli)) await this.deps.bring(cli);
        if (this.deps.closing()) return;
        // Only a chat of the Claude app can start one there: of two with the line, one in a terminal has a copy of it.
        const said = app.saidToStart(at.id);
        const sure = said.filter((id) => app.starterOf(this.deps.chat(id)?.sessionId ?? ''));
        const before = chat.startedBy?.chatId;
        // The chat it is in now: a session that was cleared goes on in another one.
        const named = cli ? this.deps.chatWith(cli)?.id : undefined;
        const by = [named, ...sure, ...said, before].find((id) => id && id !== chat.id && this.deps.chat(id)) ?? null;
        if (by && (!at.by || by === named) && this.again.has(chat.id)) this.again.set(chat.id, Infinity);
        if (!by && !at.by) continue;
        const name = at.by?.title ?? null;
        if (chat.startedBy && chat.startedBy.chatId === by && chat.startedBy.name === name) continue;
        chat.startedBy = { chatId: by, name };
        this.deps.saveChat(chat);
      }
    } catch (err) {
      if (!this.failed) this.deps.log(`looking which chat of the Claude app started which failed: ${appError(err)}`);
      this.failed = true;
    }
  }
}

// Written by one chat to another. A note is the app's, and what a shell command printed is nobody's.
const between = (m: Message): boolean => ![m.from, m.to].some((x) => x === 'user' || x === 'app' || x.startsWith(NOT_FOUND)) && m.from !== m.to && m.kind !== 'note' && m.kind !== 'shell';

function count(p: PairCount, from: Id, n: number, first: string, last: string): void {
  if (from === p.a) p.sent = (p.sent ?? 0) + n;
  else p.got = (p.got ?? 0) + n;
  if (!p.firstAt || first < p.firstAt) p.firstAt = first;
  if (!p.lastAt || last > p.lastAt) p.lastAt = last;
}
