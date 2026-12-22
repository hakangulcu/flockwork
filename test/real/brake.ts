// The brake: how many turns the run may take, and how much of each account's limits. It is asked before every order and all the
// time between. An order goes out once, whatever happened to it: nothing here starts a turn a second time.
import type { AccountLimits, Id } from '../../src/shared/protocol.js';
import type { FileSession } from './files.js';
import { rootsOf, type Order } from './plan.js';

export class BrakeHit extends Error {}

export interface BrakeLimits {
  turns: number; // in all
  points: number; // of each account's limits, more than at the start
}
export interface BrakeSeen {
  turns(): ReadonlyMap<string | null, number>; // that the CLIs' files have, by the order of the user's; null: of no order
  ended(): number; // turns whose end the app told, if the files should say less
  limits(accountId: Id): AccountLimits | undefined;
  works(accountId: Id): boolean; // a chat of this account is at work
}

// The app asks each account every 5 minutes. One reading may fail; after two, nobody knows what the chats used.
const OLD_MS = 11 * 60_000;

export class Brake {
  private readonly start = new Map<Id, { fiveHour: number | null; weekly: number | null }>();
  private readonly planned = new Map<string, number>(); // by order

  constructor(
    readonly most: BrakeLimits,
    private readonly seen: BrakeSeen,
    private readonly names: ReadonlyMap<Id, string>, // the accounts that count
    private readonly now: () => number = Date.now,
  ) {
    this.over(); // takes the start
  }

  // Of each order what it was planned to take, or what it took if that is more.
  get turns(): number {
    const took = this.seen.turns();
    const each = [...new Set([...this.planned.keys(), ...took.keys()])].map((id) => Math.max(this.planned.get(id ?? '') ?? 0, took.get(id) ?? 0));
    return Math.max(each.reduce((a, b) => a + b, 0), this.seen.ended());
  }

  // Before an order goes out. turns: the most that it can take.
  take(order: { id: string; turns: number }): void {
    if (this.planned.has(order.id)) throw new Error(`Order ${order.id} went out already: it is not sent again.`);
    const why = this.over(true);
    if (why) throw new BrakeHit(why);
    if (this.turns + order.turns > this.most.turns) throw new BrakeHit(`order ${order.id} can take ${order.turns} turns, and ${this.turns} of ${this.most.turns} are used`);
    this.planned.set(order.id, order.turns);
  }

  // Why the run must stop now; null: it may go on. more: a chat is about to work.
  over(more = false): string | null {
    if (this.turns > this.most.turns) return `${this.turns} turns, and ${this.most.turns} are allowed`;
    for (const [id, name] of this.names) {
      const now = this.seen.limits(id);
      const start = this.start.get(id) ?? { fiveHour: null, weekly: null };
      this.start.set(id, start);
      for (const [key, words] of [['fiveHour', '5-hour'], ['weekly', 'weekly']] as const) {
        const used = now?.[key]?.usedPct;
        if (used === undefined) continue;
        start[key] = Math.min(start[key] ?? used, used); // a limit that was reset starts again
        if (used - start[key] >= this.most.points) return `${name} used ${Math.round((used - start[key]) * 10) / 10} points of its ${words} limit, and ${this.most.points} are allowed`;
      }
      const old = now ? this.now() - Date.parse(now.updatedAt) : Infinity;
      if (old > OLD_MS && (more || this.seen.works(id))) return `nobody knows what ${name} has used: ${now ? `the last reading of its limits is ${Math.round(old / 60_000)} minutes old` : 'its limits were never read'}`;
    }
    return null;
  }
}

// How many turns each order of the user's has begun, from the CLIs' files, so with the chats in a terminal and by a command.
// They are read once a second at the most.
export function turnsIn(read: () => FileSession[], orders: Order[]): () => ReadonlyMap<string | null, number> {
  const roots = rootsOf(orders);
  let last = { at: -Infinity, turns: new Map<string | null, number>() };
  return () => {
    if (performance.now() - last.at < 1_000) return last.turns;
    const turns = new Map<string | null, number>();
    for (const { order } of read().flatMap((s) => [...s.prompts, ...s.wakes])) {
      const root = roots.get(order ?? '') ?? null;
      turns.set(root, (turns.get(root) ?? 0) + 1);
    }
    last = { at: performance.now(), turns };
    return turns;
  };
}
