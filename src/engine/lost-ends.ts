// The other end of a message that went over a local socket, when that chat was closed before the app ever saw it. The sender's
// file has only its name, and the CLI's record of it is gone with its process; but the file of each side has the message's id.
// - Only files are looked into that no chat of the app holds and that were written since the message, those of the same project
//   first, until every id is found. Each is read once, from its end back to three days ago; which messages it has stays kept
//   with its size and time, so a start with hundreds of old sessions reads nothing.
// - Without the id in exactly one file no chat is named: a name alone is a guess. The message then stands with that name in
//   words, and gets its chat if one turns up.
import fs from 'node:fs';
import path from 'node:path';
import { appError } from '../shared/clean.js';
import type { Account, IsoTime } from '../shared/protocol.js';
import { claudeConfigRoot } from './adapters/claude-common.js';
import { claudeSessionFiles, messageIdsIn } from './adapters/claude-history.js';
import { realPath } from './adapters/common.js';
import type { Store } from './store.js';

const WAIT_MS = 5_000; // the other side is most often read by then
const AGAIN_MS = 60_000;
const TRIES = 5;
const SLACK_MS = 60_000;
const BACK_MS = 3 * 24 * 60 * 60_000;
const INDEX = 'messagesInFiles'; // setting
const PARALLEL = 16;

export interface Lost {
  msgId: string;
  side: 'sent' | 'received'; // the one that the app has
  at: IsoTime;
  file: string | null; // of the chat that has it: its folder comes first
}

export interface LostDeps {
  home: string;
  store: Store;
  now(): number;
  on(): boolean;
  accounts(): Account[]; // of Claude
  holds(sessionId: string): boolean;
  open(msgId: string): boolean; // its other end is still not known
  found(lost: Lost, sessionId: string): Promise<void>;
  notFound(lost: Lost): void;
  log(line: string): void;
}

// What a file has: its size and time then, how far back it was read, and the ids of what the chat sent and got.
interface Has {
  size: number;
  mtimeMs: number;
  since: number;
  sent: string[];
  received: string[];
}

export class LostEnds {
  private readonly lost = new Map<string, Lost & { tries: number }>();
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  private stopped = false;

  constructor(
    private readonly deps: LostDeps,
    private readonly waitMs = WAIT_MS,
  ) {}

  add(lost: Lost): void {
    if (this.lost.has(lost.msgId) || this.deps.now() - Date.parse(lost.at) > BACK_MS) return;
    this.lost.set(lost.msgId, { ...lost, tries: 0 });
    this.later(this.waitMs);
  }

  shutdown(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
  }

  private later(ms: number): void {
    if (this.stopped || this.timer || this.running) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.running = this.look()
        .catch((err: unknown) => this.deps.log(`looking for the other end of a message failed: ${appError(err)}`))
        .finally(() => {
          this.running = null;
          const next = [...this.lost.values()];
          if (next.length) this.later(next.some((l) => !l.tries) ? this.waitMs : AGAIN_MS);
        });
    }, ms);
    this.timer.unref();
  }

  private async look(): Promise<void> {
    const { deps } = this;
    for (const id of this.lost.keys()) if (!deps.open(id)) this.lost.delete(id);
    const wanted = [...this.lost.values()];
    if (!wanted.length || !deps.on()) return this.lost.clear();
    const from = Math.min(...wanted.map((l) => Date.parse(l.at))) - SLACK_MS;
    const near = new Set(wanted.flatMap((l) => (l.file ? [path.basename(path.dirname(l.file))] : [])));
    const all = await this.files(from);
    all.sort((a, b) => Number(near.has(b.folder)) - Number(near.has(a.folder)) || b.mtimeMs - a.mtimeMs);

    const index = JSON.parse(deps.store.setting(INDEX) ?? '{}') as Record<string, Has>;
    const holder = new Map<string, Set<string>>(); // message and side -> the sessions whose files have it
    const has = (l: Lost) => holder.get(`${l.side === 'sent' ? 'received' : 'sent'} ${l.msgId}`);
    let read = false;
    for (const [i, f] of all.entries()) {
      // Of a folder all files are read: a second one with the id is a fork's, and then it is not sure whose it is.
      if (all[i - 1]?.folder !== f.folder && wanted.every(has)) break;
      let known: Has | undefined = index[f.file];
      if (!known || known.size !== f.size || known.mtimeMs !== f.mtimeMs) {
        const grew = known && known.size < f.size ? known : null;
        const since = deps.now() - BACK_MS;
        const more = await messageIdsIn(f.file, grew?.size ?? 0, since).catch(() => null);
        if (this.stopped) return;
        if (!more) continue;
        known = { size: f.size, mtimeMs: f.mtimeMs, since: grew?.since ?? since, sent: [...new Set([...(grew?.sent ?? []), ...more.sent])], received: [...new Set([...(grew?.received ?? []), ...more.received])] };
        index[f.file] = known;
        read = true;
      }
      for (const side of ['sent', 'received'] as const) for (const id of known[side]) holder.set(`${side} ${id}`, (holder.get(`${side} ${id}`) ?? new Set()).add(f.sessionId));
    }
    if (read) deps.store.putSetting(INDEX, JSON.stringify(Object.fromEntries(Object.entries(index).filter(([, h]) => deps.now() - h.mtimeMs < BACK_MS))));

    for (const l of wanted) {
      const sessions = has(l);
      if (this.stopped) return;
      if (sessions?.size === 1) {
        this.lost.delete(l.msgId);
        await deps.found(l, [...sessions][0]!);
      } else {
        if (++l.tries >= TRIES) this.lost.delete(l.msgId);
        if (l.tries === 1 && deps.open(l.msgId)) deps.notFound(l);
      }
    }
  }

  // The session files that no chat of the app holds and that were written since.
  private async files(since: number): Promise<{ file: string; folder: string; sessionId: string; size: number; mtimeMs: number }[]> {
    const roots = new Set(this.deps.accounts().map((a) => realPath(path.join(claudeConfigRoot(a, this.deps.home), 'projects'))));
    const names = (await Promise.all([...roots].map(claudeSessionFiles))).flat();
    const out: Awaited<ReturnType<LostEnds['files']>> = [];
    let next = 0;
    const worker = async () => {
      while (next < names.length) {
        const file = names[next++]!;
        const st = await fs.promises.stat(file).catch(() => null);
        const sessionId = path.basename(file, '.jsonl');
        if (st && st.mtimeMs >= since && !this.deps.holds(sessionId)) out.push({ file, folder: path.basename(path.dirname(file)), sessionId, size: st.size, mtimeMs: st.mtimeMs });
      }
    };
    await Promise.all(Array.from({ length: PARALLEL }, worker));
    return out;
  }
}
