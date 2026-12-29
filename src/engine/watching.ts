// The chats, the clock and the database for watch.ts: it gives it every event of the engine, puts what it found on the chat (Chat.watched),
// and keeps what it knows over a restart. It asks no model, runs nothing and writes to no chat, so it needs no trust.
import { createHash } from 'node:crypto';
import { WAITS_FOR_USER } from '../shared/describe.js';
import { asksUser } from '../shared/trail.js';
import type { Chat, EngineEvent, Id, IsoTime } from '../shared/protocol.js';
import type { Store } from './store.js';
import { Watch } from './watch.js';

const SWITCH = 'watches'; // setting: 'off'
const KEPT = 'watched:'; // and the id of the chat
const SOON_MS = 200;
const KEEP_MS = 10_000;
const SLICE_MS = 12; // of this work before the engine may do something else
const TICK_MS = 60_000;
const MISSED = 2_000; // lines that an engine which died had not kept

const RESTS: Chat['state'][] = ['idle', 'finished_unread', 'stopped', 'crashed', 'account_limit'];
const works = (c: Chat): boolean => !c.closedAt && !RESTS.includes(c.state);
// Nothing of it runs any more, also not in the background.
const isGone = (c: Chat): boolean => (c.found || c.openElsewhere ? !!c.closedAt : !c.runs);

const hashOf = (row: string): string => createHash('sha1').update(row).digest('base64');

export interface WatchingDeps {
  store: Store;
  now(): number;
  chat(id: Id): Chat | undefined;
  emit(event: EngineEvent): void;
  log(line: string): void;
}

export class Watching {
  on: boolean;
  private readonly watch = new Watch();
  private readonly unkept = new Set<Id>();
  private readonly rows = new Map<Id, string>(); // the hash of what the database has
  private steps: (() => void)[] = []; // what came and is not read yet, in its order
  private reads: NodeJS.Immediate | null = null;
  private closed = false;
  private soon: NodeJS.Timeout | null = null;
  private keeps: NodeJS.Timeout | null = null;
  private tick: NodeJS.Timeout | null = null;

  constructor(
    private readonly deps: WatchingDeps,
    private readonly soonMs = SOON_MS,
    private readonly tickMs = TICK_MS,
  ) {
    this.on = deps.store.setting(SWITCH) !== 'off';
  }

  // Once the chats are there, and before the first event.
  start(): void {
    const rows = this.on ? this.deps.store.settingsFrom(KEPT) : [];
    this.later(...rows.map(({ key, value }) => () => this.takesUp(key.slice(KEPT.length), value)), ...this.steps.splice(0)); // the older lines first
    this.read(SLICE_MS);
    this.show();
    this.tick = setInterval(() => {
      for (const id of this.watch.goesBy(this.deps.now())) this.look(id);
      this.show();
    }, this.tickMs);
    this.tick.unref();
  }

  private takesUp(id: Id, row: string): void {
    const { store } = this.deps;
    const chat = this.deps.chat(id);
    if (!chat) return;
    try {
      const upTo = this.watch.takeUp(id, row);
      if (!upTo) throw new Error('its shape');
      this.rows.set(id, hashOf(row));
      for (const e of store.transcriptAfter(id, Math.max(upTo, store.lastSeq(id) - MISSED), MISSED)) this.watch.line(e, chat.cwd);
      this.stands(chat);
    } catch (err) {
      this.forget(id); // it begins anew
      this.deps.log(`what was watched of a chat cannot be read: ${(err as Error).name}`);
    }
  }

  shutdown(): void {
    this.read(Infinity);
    this.closed = true; // the CLIs end now, and that says nothing
    for (const t of [this.soon, this.keeps, this.tick]) clearTimeout(t ?? undefined);
    this.soon = this.keeps = this.tick = null;
    for (const id of this.watch.changed) this.unkept.add(id);
    this.keep();
  }

  // Every event of the engine comes by here: nothing is read, and nothing grows with the length of a chat.
  saw(event: EngineEvent): void {
    if (!this.on || this.closed) return;
    if (event.type === 'transcript') this.later(() => this.watch.line(event.event, this.deps.chat(event.event.chatId)?.cwd));
    else if (event.type === 'chat') {
      const { id, removedAt, leftAt } = event.chat;
      this.later(() => (removedAt || leftAt ? this.forget(id) : this.stands(event.chat as Chat)));
    }
  }

  // A session that comes in can have thousands of lines at once.
  private later(...steps: (() => void)[]): void {
    this.steps.push(...steps);
    this.reads ??= setImmediate(() => this.read(SLICE_MS)).unref();
  }

  private read(ms: number): void {
    if (this.reads) clearImmediate(this.reads);
    this.reads = null;
    let n = 0;
    for (const since = performance.now(); n < this.steps.length && performance.now() - since < ms; n++)
      try {
        this.steps[n]!();
      } catch (err) {
        this.deps.log(`watching a chat failed: ${(err as Error).name}`);
      }
    this.steps.splice(0, n);
    if (this.steps.length) this.later();
    this.wait();
  }

  // The CLI said that a command of the chat in the background has ended.
  over(chatId: Id, task: string): void {
    if (!this.on || this.closed) return;
    this.later(() => this.watch.over(chatId, task));
  }

  knows(chatId: Id, finding: Id): void {
    if (!this.on || !this.deps.chat(chatId)) return;
    this.watch.knows(chatId, finding);
    this.show();
    this.keep();
  }

  // Off, it forgets all: what happens until it is on again it never sees.
  set(on: boolean, chats: Iterable<Chat>): void {
    if (on === this.on) return;
    this.on = on;
    this.deps.store.putSetting(SWITCH, on ? 'on' : 'off');
    if (!on) {
      for (const { key } of this.deps.store.settingsFrom(KEPT)) this.deps.store.dropSetting(key);
      this.steps = [];
      this.unkept.clear();
      this.rows.clear();
      this.watch.clear();
      for (const chat of chats) this.put(chat, []);
    }
    this.deps.emit({ type: 'watches', on });
  }

  private stands(chat: Chat): void {
    const asks = asksUser(chat);
    const at = asks && chat.step?.text === WAITS_FOR_USER ? chat.step.since : this.iso(); // outside, the app can see it late
    this.watch.stands(chat.id, works(chat), { asks, gone: isGone(chat), at });
  }

  private forget(id: Id): void {
    this.watch.forget(id);
    this.unkept.delete(id);
    this.rows.delete(id);
    this.deps.store.dropSetting(KEPT + id);
  }

  private wait(): void {
    if (!this.watch.changed.size) return;
    this.soon ??= setTimeout(() => ((this.soon = null), this.show()), this.soonMs).unref();
  }

  private show(): void {
    const ids = [...this.watch.changed];
    this.watch.changed.clear();
    for (const id of ids) {
      this.unkept.add(id);
      this.look(id);
    }
    if (this.unkept.size) this.keeps ??= setTimeout(() => ((this.keeps = null), this.keep()), KEEP_MS).unref();
  }

  private look(id: Id): void {
    const chat = this.deps.chat(id);
    if (chat) this.put(chat, this.watch.list(id, this.deps.now()));
  }

  private put(chat: Chat, found: Chat['watched'] & object): void {
    if (JSON.stringify(found) === JSON.stringify(chat.watched ?? [])) return;
    if (found.length) chat.watched = found;
    else delete chat.watched;
    this.deps.emit({ type: 'chat', chat: { ...chat } });
  }

  private keep(): void {
    const { store } = this.deps;
    const rows = [...this.unkept].flatMap((id) => {
      const row = this.deps.chat(id) && this.watch.kept(id);
      const hash = row && hashOf(row);
      return row && hash && hash !== this.rows.get(id) ? [{ id, row, hash }] : [];
    });
    try {
      if (rows.length) store.atomic(() => rows.forEach(({ id, row }) => store.putSetting(KEPT + id, row)));
      for (const { id, hash } of rows) this.rows.set(id, hash);
      this.unkept.clear();
    } catch (err) {
      this.deps.log(`keeping what was watched failed: ${(err as Error).name}`); // a full disk: once more with the next one
    }
  }

  private iso(): IsoTime {
    return new Date(this.deps.now()).toISOString();
  }
}
