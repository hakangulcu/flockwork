// Night mode: while the user has it on, the app's brakes (brakes.ts) ask nothing. What they would have asked about is kept, so
// that the user reads in the morning what was let go on. Only the switch and the counts; engine.ts does what follows from them.
import { randomUUID } from 'node:crypto';
import type { Chat, Id, IsoTime, LetGo, NightMode } from '../shared/protocol.js';
import { pairKey, type Swarm } from './brakes.js';
import type { Store } from './store.js';

const KEY = 'nightMode';
const KEPT = 50; // rows, the newest

export class Night {
  private is: NightMode;
  // What two chats wrote each other since it is on. Only in memory: after a quit a row goes on from its own count.
  private readonly wrote = new Map<string, { ids: readonly Id[]; n: number }>();
  private readonly before = new Map<Id, number>(); // of each row of messages: what is in its count and not in `wrote`

  constructor(
    private readonly store: Store,
    private readonly now: () => IsoTime,
    private readonly changed: (night: NightMode) => void,
  ) {
    this.is = kept(store.setting(KEY));
    for (const row of this.is.let) this.before.set(row.id, row.count);
  }

  get on(): boolean {
    return this.is.since !== null;
  }

  get state(): NightMode {
    return this.is;
  }

  // sent: what the chats wrote each other already, as far as the brakes count it.
  turn(on: boolean, sent: readonly { ids: readonly Id[]; n: number }[] = []): void {
    this.wrote.clear();
    this.before.clear();
    if (on) for (const p of sent) this.wrote.set(pairKey(p.ids[0]!, p.ids[1]!), { ...p });
    this.save({ ...this.is, since: on ? this.now() : null, ...(on ? { asks: 0 } : {}) });
  }

  // One message more. A row of these two, or of a ring that they are in, grows with it.
  message(from: Chat, to: Id): void {
    if (!this.on) return;
    const key = pairKey(from.id, to);
    this.wrote.set(key, { ids: [from.id, to], n: (this.wrote.get(key)?.n ?? 0) + 1 });
    const grows = (x: LetGo) => this.goesOn(x, 'messages') && x.chatIds.includes(from.id) && x.chatIds.includes(to);
    if (this.is.let.some(grows)) this.save({ ...this.is, let: this.is.let.map((x) => (grows(x) ? this.counted({ ...x, chatIds: [from.id, ...x.chatIds.filter((id) => id !== from.id)] }) : x)) });
  }

  // These go on where a brake stands. asked: it had asked the user already, before Night mode was on.
  messages(who: ReadonlySet<Id>, projectId: Id, asked = false): void {
    const all = this.is.let.filter((x) => this.goesOn(x, 'messages'));
    const over = all.find((x) => [...who].every((id) => x.chatIds.includes(id)));
    const inside = over ? [over] : all.filter((x) => x.chatIds.every((id) => who.has(id)));
    const [first] = inside;
    const row = { id: first?.id ?? randomUUID(), what: 'messages' as const, chatIds: over?.chatIds ?? [...who], projectId: first?.projectId ?? projectId, count: 0, asks: inside.reduce((n, x) => n + x.asks, asked ? 0 : 1), at: this.now() };
    this.before.set(row.id, inside.reduce((n, x) => n + (this.before.get(x.id) ?? 0), 0));
    this.keep(this.counted(row), inside, asked);
  }

  // One more agent started in a turn that has a row, or (at the brake) the one that would have been asked about.
  agent(chat: Chat, swarm: Swarm, at: 'more' | 'brake' | 'asked'): void {
    const was = this.is.let.find((x) => x.id === swarm.row && this.goesOn(x, 'agents'));
    if (!this.on || (at === 'more' && !was)) return;
    const row = { id: was?.id ?? randomUUID(), what: 'agents' as const, chatIds: [chat.id], projectId: chat.projectId, count: swarm.started, asks: (was?.asks ?? 0) + (at === 'brake' ? 1 : 0), at: this.now() };
    swarm.row = row.id;
    this.keep(row, was ? [was] : [], at !== 'brake');
  }

  // Not a row of an earlier night: that one stays as it was.
  private goesOn(x: LetGo, what: LetGo['what']): boolean {
    return x.what === what && this.is.since !== null && x.at >= this.is.since;
  }

  private counted(row: LetGo): LetGo {
    const inside = [...this.wrote.values()].filter((p) => p.ids.every((id) => row.chatIds.includes(id)));
    return { ...row, at: this.now(), count: (this.before.get(row.id) ?? 0) + inside.reduce((n, p) => n + p.n, 0) };
  }

  private keep(row: LetGo, instead: readonly LetGo[], asked: boolean): void {
    const rest = this.is.let.filter((x) => !instead.includes(x));
    this.save({ ...this.is, asks: this.is.asks + (asked ? 0 : 1), let: [...rest, row].sort((a, b) => a.at.localeCompare(b.at)).slice(-KEPT) });
  }

  private save(is: NightMode): void {
    this.is = is;
    this.store.putSetting(KEY, JSON.stringify(is));
    this.changed(is);
  }
}

function kept(text: string | undefined): NightMode {
  try {
    const { since, asks, let: rows } = JSON.parse(text ?? '') as Partial<NightMode>;
    return { since: typeof since === 'string' ? since : null, asks: Number(asks) || 0, let: Array.isArray(rows) ? rows : [] };
  } catch {
    return { since: null, asks: 0, let: [] };
  }
}
