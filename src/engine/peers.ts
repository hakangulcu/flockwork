// Shows what two Claude chats outside the app wrote to each other with Claude Code's own messaging (SendMessage) as a
// message between their chats in the app: in the Messages panel and on the map. Read only: the app never sends them
// anything and never writes to the CLI's session records.
// - Each side of a message carries the same id. The first side the app reads is kept; the other side, read later or after
//   a restart, adds nothing more — except that when the receiver's side was read first without a summary, reading the
//   sender's side later adds its summary to that saved message without adding a second message or changing anything else.
//   A message the app made is marked done by its id.
// - The other chat of one side is found in the CLI's session records (<config>/sessions/<pid>.json): the sender by its
//   process, the recipient by its name when exactly one running chat has that name. Records are only trusted for a
//   process that started before the message. A chat found that way and not in the app is offered with one click.
// - A message that went through the Claude app has no id that both sides know: each side names the other chat by the id it
//   has in that app (claude-app.ts). The two meet by the text and the two chats: the first time that one side has a text is the
//   first time that the other has it, and so on, so the same words said twice are two messages.
// - The file of a chat that was forked holds copies of the lines of the one it came from. So whose file a line is in says less
//   than what the other side names: that corrects a message which the app read from a copy first.
// - Two chats whose records say nothing (names that repeat, a sender that ended) still meet by the message id once both
//   are in the app.
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { appError } from '../shared/clean.js';
import { NOT_FOUND, type Account, type Chat, type Id, type IsoTime, type Message } from '../shared/protocol.js';
import { claudeConfigRoot } from './adapters/claude-common.js';
import { isPidAlive } from './adapters/common.js';
import type { ImportedTranscriptEntry, PeerLine } from './adapters/types.js';
import type { ClaudeApp } from './claude-app.js';
import type { Lost } from './lost-ends.js';
import type { Store } from './store.js';

const START_SLACK_MS = 1_000; // the record's start time is given to the second
const SENT_SLACK_MS = 60_000; // the result that says a message went out can be written after the other side has it
// Its status stays 'delivered': 'queued' is what the app itself still has to give to a chat.
const NOT_READ = 'It waits in the Claude app until that chat is free, as far as this app knows.';
const SAME_CHARS = 8_000; // of a text say that it is the same: a long one may be cut on one side

export interface PeerDeps {
  home: string;
  closing(): boolean;
  store: Store;
  app: ClaudeApp;
  chats(): Chat[]; // in the app now
  left(): Chat[]; // found ones that are not on the map any more
  bring(sessionId: string): Promise<void>; // a closed chat comes in, if there is one (closed.ts)
  accounts(): Account[];
  saveMessage(message: Message): void;
  lost(message: Lost): void; // its other chat is not known: the files of closed ones may say it (lost-ends.ts)
  offer(chat: Chat, sessionId: string): void; // a chat outside the app that this one talked to
  now(): number;
  written(sessionId: string, sinceMs: number): Promise<ImportedTranscriptEntry[]>; // the messages in the file of a session
  log(line: string): void;
}

const JUST_NOW_MS = 10_000; // no terminal goes on with another session as soon after a message
const AROUND_MS = 60_000; // the two sides write a message down within this

interface Half {
  chatId: Id;
  side: PeerLine['side'];
  summary: string | null;
  text: string;
  at: IsoTime;
  name?: string; // what it calls the other chat
  message?: Id; // which stands without that chat, as nobody found it
}

interface SessionRecord {
  pid: number;
  sessionId: string;
  name: string | null;
  socket: string | null;
  startedMs: number | null;
}

// A message through the Claude app, as far as its sides are read. Of each pair the sender is the first.
interface Apart {
  named: (string | null)[]; // the two chats' ids in the Claude app, as the other side names each
  own: (string | null)[]; // and those of the chats in whose files the lines are. null: not known
  chats: (Id | null)[]; // these chats
  sent: { msgId: string; at: IsoTime; summary: string | null; waits: boolean } | null;
  received: { msgId: string; at: IsoTime } | null;
  message: Id | null; // null: one of the two chats is not in the app yet
}

const keyOf = (msgId: string) => `peer:${msgId}`;
// The CLI can put a note of its own under a text, which begins with a mark such as <written-by-others/>: not a part of it.
const textKey = (text: string) => `peer-app:${createHash('sha256').update(text.replace(/\s+<[a-z]+(?:-[a-z]+)+\/>[^]*$/, '').replace(/\s+/g, ' ').trim().slice(0, SAME_CHARS)).digest('hex').slice(0, 32)}`;

export class PeerMessages {
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly deps: PeerDeps) {}

  // Lines of a chat that holds its own outside session, new or read at import.
  seen(chat: Chat, entries: readonly ImportedTranscriptEntry[]): void {
    const some = entries.filter((e) => e.peer || e.starts);
    if (!some.length) return;
    for (const { starts } of some) if (starts) this.deps.app.startedBy(starts, chat.id);
    this.queue = this.queue.then(async () => {
      for (const { at, peer, starts } of some) {
        if (this.deps.closing()) return;
        if (starts) await this.other(await this.deps.app.cliOf(starts));
        if (!peer) continue;
        await (peer.apart ? this.throughApp(chat, at, peer) : this.one(chat, at, peer)).catch((err) => this.deps.log(`reading a message between outside chats failed: ${appError(err)}`));
      }
    });
  }

  // Resolves once everything seen so far is handled.
  settled(): Promise<void> {
    return this.queue;
  }

  // The chats that a message can be of: a found one off the map still names what it wrote.
  private known(): Chat[] {
    return [...this.deps.chats(), ...this.deps.left()];
  }

  // The chat that holds this session. One that nobody has open now comes into the app for it.
  private async other(sessionId: string | null): Promise<Chat | undefined> {
    const holder = () => this.known().find((c) => c.sessionId === sessionId);
    if (sessionId && !holder()) await this.deps.bring(sessionId);
    return sessionId ? holder() : undefined;
  }

  private async one(chat: Chat, at: IsoTime, peer: PeerLine): Promise<void> {
    const inApp = this.known();
    if (!inApp.some((c) => c.id === chat.id) || !chat.sessionId) return;
    const key = keyOf(peer.msgId);
    const kept = parseKept(this.deps.store.setting(key));
    if (kept && 'done' in kept) {
      const saved = kept.done ? this.deps.store.getMessage(kept.done) : undefined;
      if (saved && peer.side === 'sent' && peer.summary && saved.from === chat.id && !saved.summary) {
        this.deps.saveMessage({ ...saved, summary: peer.summary });
      }
      if (saved && peer.side === 'received' && peer.app) {
        const from = await this.other(await this.deps.app.cliOf(peer.app));
        if (from && from.id !== saved.from && from.id !== saved.to && !this.deps.closing()) this.deps.saveMessage({ ...saved, from: from.id });
      }
      return;
    }
    const name = peer.side === 'sent' ? peer.to : peer.fromName;
    const mine: Half = { chatId: chat.id, side: peer.side, summary: peer.summary, text: peer.text, at, ...(name ? { name } : {}) };
    if (kept && kept.chatId !== chat.id && kept.side !== peer.side) {
      const named = peer.side === 'received' && peer.app ? await this.other(await this.deps.app.cliOf(peer.app)) : undefined;
      if (this.deps.closing()) return;
      if (named && named.id !== chat.id) kept.chatId = named.id;
      const other = this.known().find((c) => c.id === kept.chatId);
      if (other) return this.make(peer.msgId, peer.side === 'sent' ? [mine, kept] : [kept, mine], kept.message);
    }
    // Read again, or a fork's copy of it: the first that was read keeps it.
    if (kept && (kept.chatId === chat.id || (kept.side === peer.side && this.known().some((c) => c.id === kept.chatId)))) return;

    const sessionId = await this.otherSession(chat.sessionId, Date.parse(at), peer);
    const other = await this.other(sessionId);
    if (this.deps.closing() || !this.known().some((c) => c.id === chat.id)) return;
    if (sessionId) {
      if (other && other.id !== chat.id) {
        const half: Half = { chatId: other.id, side: peer.side === 'sent' ? 'received' : 'sent', summary: null, text: '', at };
        return this.make(peer.msgId, peer.side === 'sent' ? [mine, half] : [half, mine], kept?.message);
      }
      this.deps.offer(chat, sessionId);
    }
    this.deps.store.putSetting(key, JSON.stringify({ ...mine, message: kept?.message }));
    if (!sessionId) this.deps.lost({ msgId: peer.msgId, side: peer.side, at });
  }

  // Those with one side that were there before the engine started.
  resume(): void {
    for (const { key, value } of this.deps.store.settingsFrom(keyOf(''))) {
      const kept = parseKept(value);
      const chat = kept && 'chatId' in kept ? this.known().find((c) => c.id === kept.chatId) : undefined;
      if (chat) this.deps.lost({ msgId: key.slice(keyOf('').length), side: (kept as Half).side, at: (kept as Half).at });
    }
  }

  isOpen(msgId: string): boolean {
    const kept = parseKept(this.deps.store.setting(keyOf(msgId)));
    return !!kept && 'chatId' in kept;
  }

  // Nobody knows the other chat: the message stands with its name in words, until one turns up that has it too.
  notFound(msgId: string): void {
    const kept = parseKept(this.deps.store.setting(keyOf(msgId)));
    if (!kept || 'done' in kept || !this.known().some((c) => c.id === kept.chatId)) return;
    const stands = kept.message ? this.deps.store.getMessage(kept.message) : undefined;
    if (stands && kept.chatId === (kept.side === 'sent' ? stands.from : stands.to)) return;
    const there = `${NOT_FOUND}${kept.name ?? ''}`;
    const [from, to] = kept.side === 'sent' ? [kept.chatId, there] : [there, kept.chatId];
    const called = kept.name ? `a chat called "${kept.name}"` : 'another chat';
    const message: Message = { ...told(from, to, kept.text, kept.summary, kept.at), statusReason: `${kept.side === 'sent' ? 'To' : 'From'} ${called}, which this app did not find.`, ...(kept.message ? { id: kept.message } : {}) };
    this.deps.store.atomic(() => {
      this.deps.saveMessage(message);
      this.deps.store.putSetting(keyOf(msgId), JSON.stringify({ ...kept, message: message.id }));
    });
  }

  // One side of a message that went through the Claude app.
  private async throughApp(chat: Chat, at: IsoTime, peer: PeerLine): Promise<void> {
    if (!chat.sessionId || !peer.app) return;
    const [me, you] = peer.side === 'sent' ? [0, 1] : [1, 0];
    const own = await this.deps.app.idOf(chat.sessionId);
    const cli = await this.deps.app.cliOf(peer.app);
    const there = await this.other(cli);

    const key = textKey(peer.text);
    const all = JSON.parse(this.deps.store.setting(key) ?? '[]') as Apart[];
    let m = all.find((x) => x[peer.side]?.msgId === peer.msgId);
    if (m && m.chats[me] === chat.id && m.message) return; // read again
    if (!m) {
      const open = all.filter((x) => !x[peer.side] && Date.parse(x.sent?.at ?? at) <= Date.parse(x.received?.at ?? at) + SENT_SLACK_MS);
      const fits = (id: string | null | undefined, other: string | null | undefined) => !id || !other || id === other;
      const byMe = (x: Apart) => fits(x.named[me], own);
      const byYou = (x: Apart) => fits(x.own[you], peer.app);
      m = open.find((x) => byMe(x) && byYou(x)) ?? open.find((x) => byMe(x) || byYou(x)); // one of the two may be read from a copy
    }
    if (!m) all.push((m = { named: [null, null], own: [null, null], chats: [null, null], sent: null, received: null, message: null }));
    m.named[you] = peer.app;
    // Of two chats with the same line: the one that the other side names, else one of the Claude app, else the first.
    if (!m.chats[me] || (own && own !== m.own[me] && (m.named[me] ? own === m.named[me] : !m.own[me]))) {
      m.own[me] = own;
      m.chats[me] = chat.id;
    }
    if (peer.side === 'sent') m.sent = { msgId: peer.msgId, at, summary: peer.summary, waits: !!peer.waits };
    else m.received = { msgId: peer.msgId, at };

    const { named, chats } = m;
    const mine = named[me] && named[me] !== m.own[me] ? await this.other(await this.deps.app.cliOf(named[me])) : undefined;
    const known = this.known();
    if (this.deps.closing() || !known.some((c) => c.id === chat.id)) return;
    // The chat with the line in its own file is surer than the session that a chat of the Claude app is in now.
    const end = (i: number, holder: Chat | undefined) => (named[i] && named[i] !== m.own[i] && holder) || known.find((c) => c.id === chats[i]) || holder;
    const [from, to] = me === 0 ? [end(0, mine), end(1, there)] : [end(0, there), end(1, mine)];
    const saved = m.message ? this.deps.store.getMessage(m.message) : undefined;
    const waits = !!m.sent?.waits && !m.received;
    let message: Message | null = null;
    if (from && to && from.id !== to.id && (saved || !m.message)) {
      const { statusReason: _, ...was } = saved ?? told(from.id, to.id, peer.text, null, at);
      message = { ...was, from: from.id, to: to.id, summary: m.sent?.summary ?? was.summary, at: m.sent?.at ?? was.at, ...(waits ? { statusReason: NOT_READ } : {}) };
      m.message = message.id;
    }
    this.deps.store.atomic(() => {
      if (message && JSON.stringify(message) !== JSON.stringify(saved)) this.deps.saveMessage(message);
      this.deps.store.putSetting(key, JSON.stringify(all));
    });
    if (!m.message && cli && !there) this.deps.offer(chat, cli);
  }

  private make(msgId: string, [sent, received]: [Half, Half], id?: Id): void {
    const message = { ...told(sent.chatId, received.chatId, sent.text || received.text, sent.summary, sent.text ? sent.at : received.at), ...(id ? { id } : {}) };
    this.deps.store.atomic(() => {
      this.deps.saveMessage(message);
      this.deps.store.putSetting(keyOf(msgId), JSON.stringify({ done: message.id }));
    });
  }

  // The session of the other chat, when the records name exactly one.
  private async otherSession(own: string, atMs: number, peer: PeerLine): Promise<string | null> {
    const cli = peer.app && (await this.deps.app.cliOf(peer.app));
    if (cli && cli !== own) return cli;
    const startedBefore = (r: SessionRecord) => r.startedMs === null || !Number.isFinite(atMs) || r.startedMs <= atMs + START_SLACK_MS;
    const records = (await this.records()).filter((r) => r.sessionId !== own && startedBefore(r));
    const found =
      peer.side === 'received'
        ? records.filter((r) => (peer.fromPid !== undefined && r.pid === peer.fromPid) || (!!peer.fromSocket && r.socket === peer.fromSocket))
        : records.filter((r) => r.name === peer.to && isPidAlive(r.pid));
    const ids = new Set(found.map((r) => r.sessionId));
    const id = ids.size === 1 ? [...ids][0]! : null;
    return id && (await this.wasIn(id, atMs, peer.msgId)) ? id : null;
  }

  // A record names the session that its process has now. After /clear or /resume that need not be the one that had the
  // message, unless it came just now. What a chat has that the app follows is read anyway: the two sides meet by the id.
  private async wasIn(sessionId: string, atMs: number, msgId: string): Promise<boolean> {
    if (!(this.deps.now() - atMs > JUST_NOW_MS)) return true;
    if (this.deps.chats().some((c) => c.sessionId === sessionId && c.openElsewhere)) return false;
    return (await this.deps.written(sessionId, atMs - AROUND_MS)).some((e) => e.peer?.msgId === msgId);
  }

  private async records(): Promise<SessionRecord[]> {
    const dirs = [path.join(this.deps.home, '.claude', 'sessions'), ...this.deps.accounts().filter((a) => a.provider === 'claude').map((a) => path.join(claudeConfigRoot(a, this.deps.home), 'sessions'))];
    const seen = new Set<string>();
    const out: SessionRecord[] = [];
    for (const dir of dirs) {
      const real = await fs.promises.realpath(dir).catch(() => null);
      if (!real || seen.has(real)) continue;
      seen.add(real);
      const names = (await fs.promises.readdir(real).catch(() => [] as string[])).filter((n) => n.endsWith('.json'));
      for (const name of names) {
        const r = await fs.promises
          .readFile(path.join(real, name), 'utf8')
          .then((t) => JSON.parse(t) as Record<string, unknown>)
          .catch(() => null);
        if (!r || typeof r.pid !== 'number' || typeof r.sessionId !== 'string' || !r.sessionId) continue;
        const started = typeof r.procStart === 'string' ? Date.parse(`${r.procStart.replace(/\s+/g, ' ').trim()} UTC`) : NaN;
        out.push({
          pid: r.pid,
          sessionId: r.sessionId,
          name: typeof r.name === 'string' ? r.name.trim() : null,
          socket: typeof r.messagingSocketPath === 'string' ? r.messagingSocketPath : null,
          startedMs: Number.isFinite(started) ? started : null,
        });
      }
    }
    return out;
  }
}

// Neither side says whether it is a question: that it waits for an answer would be a guess.
const told = (from: Id, to: Id, text: string, summary: string | null, at: IsoTime): Message => ({ id: randomUUID(), from, to, kind: 'tell', text, summary, replyTo: null, reason: null, status: 'delivered', at });

function parseKept(raw: string | undefined): Half | { done: Id | null } | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<Half> & { done?: unknown };
    if (v.done) return { done: typeof v.done === 'string' && v.done ? v.done : null };
    return typeof v.chatId === 'string' && (v.side === 'sent' || v.side === 'received') && typeof v.text === 'string' && typeof v.at === 'string'
      ? { chatId: v.chatId, side: v.side, summary: typeof v.summary === 'string' ? v.summary : null, text: v.text, at: v.at, ...(typeof v.name === 'string' ? { name: v.name } : {}), ...(typeof v.message === 'string' ? { message: v.message } : {}) }
      : null;
  } catch {
    return null;
  }
}
