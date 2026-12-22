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
// - Two chats whose records say nothing (names that repeat, a sender that ended) still meet by the message id once both
//   are in the app.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { appError } from '../shared/clean.js';
import type { Account, Chat, Id, IsoTime, Message } from '../shared/protocol.js';
import { claudeConfigRoot } from './adapters/claude-common.js';
import { isPidAlive } from './adapters/common.js';
import type { ImportedTranscriptEntry, PeerLine } from './adapters/types.js';
import type { Store } from './store.js';

const START_SLACK_MS = 1_000; // the record's start time is given to the second

export interface PeerDeps {
  home: string;
  closing(): boolean;
  store: Store;
  chats(): Chat[]; // in the app now
  accounts(): Account[];
  saveMessage(message: Message): void;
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
}

interface SessionRecord {
  pid: number;
  sessionId: string;
  name: string | null;
  socket: string | null;
  startedMs: number | null;
}

const keyOf = (msgId: string) => `peer:${msgId}`;

export class PeerMessages {
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly deps: PeerDeps) {}

  // Lines of a chat that holds its own outside session, new or read at import.
  seen(chat: Chat, entries: readonly ImportedTranscriptEntry[]): void {
    const peers = entries.flatMap((e) => (e.peer ? [{ at: e.at, peer: e.peer }] : []));
    if (!peers.length) return;
    this.queue = this.queue.then(async () => {
      for (const { at, peer } of peers) {
        if (this.deps.closing()) return;
        await this.one(chat, at, peer).catch((err) => this.deps.log(`reading a message between outside chats failed: ${appError(err)}`));
      }
    });
  }

  // Resolves once everything seen so far is handled.
  settled(): Promise<void> {
    return this.queue;
  }

  private async one(chat: Chat, at: IsoTime, peer: PeerLine): Promise<void> {
    const inApp = this.deps.chats();
    if (!inApp.some((c) => c.id === chat.id) || !chat.sessionId) return;
    const key = keyOf(peer.msgId);
    const kept = parseKept(this.deps.store.setting(key));
    if (kept && 'done' in kept) {
      if (kept.done && peer.side === 'sent' && peer.summary) {
        const saved = this.deps.store.getMessage(kept.done);
        if (saved && saved.from === chat.id && !saved.summary) {
          this.deps.saveMessage({ ...saved, summary: peer.summary });
        }
      }
      return;
    }
    const mine: Half = { chatId: chat.id, side: peer.side, summary: peer.summary, text: peer.text, at };
    if (kept && kept.chatId !== chat.id && kept.side !== peer.side) {
      const other = inApp.find((c) => c.id === kept.chatId);
      if (other) return this.make(peer.msgId, peer.side === 'sent' ? [mine, kept] : [kept, mine]);
    }
    if (kept?.chatId === chat.id) return; // read again

    const sessionId = await this.otherSession(chat.sessionId, Date.parse(at), peer);
    if (this.deps.closing() || !this.deps.chats().some((c) => c.id === chat.id)) return;
    if (sessionId) {
      const other = this.deps.chats().find((c) => c.id !== chat.id && c.sessionId === sessionId);
      if (other) {
        const half: Half = { chatId: other.id, side: peer.side === 'sent' ? 'received' : 'sent', summary: null, text: '', at };
        return this.make(peer.msgId, peer.side === 'sent' ? [mine, half] : [half, mine]);
      }
      this.deps.offer(chat, sessionId);
    }
    this.deps.store.putSetting(key, JSON.stringify(mine));
  }

  private make(msgId: string, [sent, received]: [Half, Half]): void {
    const message: Message = {
      id: randomUUID(),
      from: sent.chatId,
      to: received.chatId,
      kind: 'tell',
      text: sent.text || received.text,
      summary: sent.summary,
      replyTo: null,
      reason: null,
      status: 'delivered',
      at: sent.text ? sent.at : received.at,
    };
    this.deps.store.atomic(() => {
      this.deps.saveMessage(message);
      this.deps.store.putSetting(keyOf(msgId), JSON.stringify({ done: message.id }));
    });
  }

  // The session of the other chat, when the records name exactly one.
  private async otherSession(own: string, atMs: number, peer: PeerLine): Promise<string | null> {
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

function parseKept(raw: string | undefined): Half | { done: Id | null } | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<Half> & { done?: unknown };
    if (v.done) return { done: typeof v.done === 'string' && v.done ? v.done : null };
    return typeof v.chatId === 'string' && (v.side === 'sent' || v.side === 'received') && typeof v.text === 'string' && typeof v.at === 'string'
      ? { chatId: v.chatId, side: v.side, summary: typeof v.summary === 'string' ? v.summary : null, text: v.text, at: v.at }
      : null;
  } catch {
    return null;
  }
}
