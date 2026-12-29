// The sessions of the Claude app on this Mac (macOS): which session of the CLI each one is, and which one started it. The app
// has an id of its own for each, local_<uuid>, and its chats name each other by that (peers.ts, links.ts).
// - It keeps one record per session, <home>/Library/Application Support/Claude/claude-code-sessions/<uuid>/<uuid>/<id>.json.
//   Of a record only `cliSessionId`, `spawnedFrom` and `lineageDetached` are taken, and no other file of that folder is ever
//   opened. Read only.
// - A record can point to another session of the CLI later, after /clear or a restart. The one before stays known as the same
//   session of the app: its messages are in the file of that one.
// - Records are large, there can be thousands, and a working chat's changes all the time. So one that did not change is only
//   looked up by its time, one that did is read as far as `cliSessionId`, which stands at its beginning, and `spawnedFrom`
//   is looked for once, and again while the record is new. `lineageDetached` comes later, when a chat or the user sets the
//   session free, and `spawnedFrom` stays: the record of one with a starter is read again when it changed, but not at each look.
import fs from 'node:fs';
import path from 'node:path';
import type { Id } from '../shared/protocol.js';
import { isText, listOf, mapOf, saved } from './saved.js';
import type { Store } from './store.js';

const FOLDER = 'Library/Application Support/Claude/claude-code-sessions';
const RECORD = /^local_[\w-]+\.json$/;
const HEAD_BYTES = 4_096;
const PARALLEL = 16;
const NEW_MS = 5 * 60_000; // what is not in a record yet may still come for as long
const AGAIN_MS = 5_000; // between two looks whether a session was set free
const ALL_MS = 10_000; // between two looks at all records, for a session that none names
const ALL_LOOKS = 6; // so often for one session: most run in a terminal and have none
const EARLIER = 'claudeAppEarlier'; // setting: sessions of the CLI that a record named before the one it names now
const EARLIER_KEPT = 1_000;
const startKey = (id: string) => `claude-app-start:${id}`;

interface Rec {
  file: string;
  mtimeMs: number;
  size: number;
  since: number; // when the app first saw it
  cli: string | null;
  by: Starter | null | undefined; // undefined: not looked for yet
  free: boolean; // it does not belong to its starter any more
  readAt: number; // when these two were last read, and of which state of the record
  readOf: number;
}

export interface Starter {
  id: string; // the session in the Claude app
  title: string | null;
}

export class ClaudeApp {
  private readonly root: string;
  private readonly records = new Map<string, Rec>(); // by the app's id
  private readonly idByCli: Map<string, string>;
  private readonly folders = new Map<string, number>(); // when they last changed
  private readonly unknown = new Map<string, number>(); // session of the CLI -> how often all records were looked through for it
  private lastAll = 0;
  private listing: Promise<void> | null = null;

  constructor(
    home: string,
    private readonly store: Store,
    private readonly againMs = AGAIN_MS,
  ) {
    this.root = path.join(home, FOLDER);
    this.idByCli = new Map(Object.entries(mapOf(saved(store, EARLIER), isText)));
  }

  // Brings what is known of these sessions of the CLI up to date.
  async look(cli: readonly string[]): Promise<void> {
    await this.list();
    const wanted = new Set(cli.flatMap((s) => this.idByCli.get(s) ?? []));
    const now = Date.now();
    for (const [id, r] of this.records) if (!r.cli && now - r.since < NEW_MS) wanted.add(id);
    await this.each([...wanted], (id) => this.refresh(id));
    const missing = cli.filter((s) => !this.idByCli.has(s) && (this.unknown.get(s) ?? 0) < ALL_LOOKS);
    if (this.records.size && missing.length && now - this.lastAll >= ALL_MS) {
      this.lastAll = now;
      for (const s of missing) this.unknown.set(s, (this.unknown.get(s) ?? 0) + 1);
      await this.each([...this.records.keys()], (id) => this.refresh(id));
    }
    await this.each(cli.flatMap((s) => this.idByCli.get(s) ?? []), (id) => this.findStarter(id));
  }

  // The app's id of this session of the CLI. Null: it is none of the app's, or that is not known.
  async idOf(cli: string): Promise<string | null> {
    if (!this.idByCli.has(cli)) await this.list();
    return this.idByCli.get(cli) ?? null;
  }

  // The session of the CLI that it is now.
  async cliOf(id: string): Promise<string | null> {
    if (!this.records.has(id)) await this.list();
    await this.refresh(id);
    return this.records.get(id)?.cli ?? null;
  }

  // Of a session that look() saw.
  starterOf(cli: string): { id: string; by: Starter | null; free: boolean } | null {
    const id = this.idByCli.get(cli);
    const r = id ? this.records.get(id) : undefined;
    return id ? { id, by: r?.by ?? null, free: r?.free ?? false } : null;
  }

  // A chat's own file says that it started this one. So can that of a fork of it, which holds copies of its lines.
  startedBy(id: string, chatId: Id): void {
    const said = this.saidToStart(id);
    if (!said.includes(chatId)) this.store.putSetting(startKey(id), JSON.stringify([...said, chatId]));
  }

  saidToStart(id: string): Id[] {
    return listOf(saved(this.store, startKey(id)), isText);
  }

  // The records that came or went.
  private list(): Promise<void> {
    return (this.listing ??= this.listNow().finally(() => (this.listing = null)));
  }

  private async listNow(): Promise<void> {
    const inside = async (dir: string) => (await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => [])).filter((d) => d.isDirectory()).map((d) => path.join(dir, d.name));
    const fresh: string[] = [];
    for (const dir of (await Promise.all((await inside(this.root)).map(inside))).flat()) {
      const at = (await fs.promises.stat(dir).catch(() => null))?.mtimeMs;
      if (at === undefined || this.folders.get(dir) === at) continue;
      this.folders.set(dir, at);
      const names = new Set((await fs.promises.readdir(dir).catch(() => [] as string[])).filter((n) => RECORD.test(n)));
      for (const [id, r] of this.records) if (path.dirname(r.file) === dir && !names.has(`${id}.json`)) this.records.delete(id);
      for (const name of names) {
        const id = name.slice(0, -'.json'.length);
        if (this.records.has(id)) continue;
        this.records.set(id, { file: path.join(dir, name), mtimeMs: 0, size: -1, since: Date.now(), cli: null, by: undefined, free: false, readAt: 0, readOf: 0 });
        fresh.push(id);
      }
    }
    await this.each(fresh, (id) => this.refresh(id));
  }

  private async refresh(id: string): Promise<void> {
    const r = this.records.get(id);
    const st = r && (await fs.promises.stat(r.file).catch(() => null));
    if (!r || !st || (st.mtimeMs === r.mtimeMs && st.size === r.size)) return;
    const cli = await cliIn(r.file);
    Object.assign(r, { mtimeMs: st.mtimeMs, size: st.size });
    if (r.by === null && Date.now() - r.since < NEW_MS) r.by = undefined;
    if (!cli || cli === r.cli) return;
    if (r.cli) this.keepEarlier(r.cli, id);
    r.cli = cli;
    this.idByCli.set(cli, id);
  }

  private keepEarlier(cli: string, id: string): void {
    const kept = Object.entries({ ...mapOf(saved(this.store, EARLIER), isText), [cli]: id });
    this.store.putSetting(EARLIER, JSON.stringify(Object.fromEntries(kept.slice(-EARLIER_KEPT))));
  }

  private async findStarter(id: string): Promise<void> {
    const r = this.records.get(id);
    if (!r || r.by === null || (r.by && (r.readOf === r.mtimeMs || Date.now() - r.readAt < this.againMs))) return;
    const { mtimeMs } = r;
    r.readAt = Date.now();
    const record = await whole(r.file);
    if (!record && r.by) return; // half written: it is as it was
    r.readOf = mtimeMs;
    r.free = record?.lineageDetached === true;
    const from = record?.spawnedFrom as Partial<Record<'sessionId' | 'title', unknown>> | null | undefined;
    r.by = from && typeof from.sessionId === 'string' && from.sessionId !== id ? { id: from.sessionId, title: typeof from.title === 'string' && from.title.trim() ? from.title.trim() : null } : null;
  }

  private async each(ids: readonly string[], work: (id: string) => Promise<void>): Promise<void> {
    let next = 0;
    const worker = async () => {
      while (next < ids.length) await work(ids[next++]!);
    };
    await Promise.all(Array.from({ length: Math.min(PARALLEL, ids.length) }, worker));
  }
}

async function cliIn(file: string): Promise<string | null> {
  const handle = await fs.promises.open(file, 'r').catch(() => null);
  if (!handle) return null;
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(HEAD_BYTES), 0, HEAD_BYTES, 0);
    const id = /(?<!\\)"cliSessionId"\s*:\s*"([\w-]+)"/.exec(buffer.toString('utf8', 0, bytesRead))?.[1];
    if (id) return Buffer.from(id).toString(); // a string of its own: a part of a text keeps all of it in memory
  } catch {
    return null;
  } finally {
    await handle.close();
  }
  const id = (await whole(file))?.cliSessionId;
  return typeof id === 'string' && id ? id : null;
}

// Null: gone, half written, or of another shape.
async function whole(file: string): Promise<Record<string, unknown> | null> {
  try {
    const { cliSessionId, spawnedFrom, lineageDetached } = JSON.parse(await fs.promises.readFile(file, 'utf8')) as Record<string, unknown>;
    return { cliSessionId, spawnedFrom, lineageDetached };
  } catch {
    return null;
  }
}
