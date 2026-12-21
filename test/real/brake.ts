// The brake: how many turns the run may take, and how much of each account's limits. It is asked before every order, and an
// order goes out once, whatever happened to it: nothing here starts a turn a second time.
import type { AccountLimits, Id } from '../../src/shared/protocol.js';

export class BrakeHit extends Error {}

export interface BrakeLimits {
  turns: number; // in all
  points: number; // of each account's limits, more than at the start
}

export class Brake {
  private readonly sent = new Set<string>();
  private readonly start = new Map<Id, { fiveHour: number | null; weekly: number | null }>();
  private planned = 0;

  constructor(
    readonly most: BrakeLimits,
    private readonly seen: { turns(): number; limits(accountId: Id): AccountLimits | undefined },
    private readonly names: ReadonlyMap<Id, string>, // the accounts that count
  ) {
    this.over(); // takes the start
  }

  get turns(): number {
    return Math.max(this.planned, this.seen.turns());
  }

  // Before an order goes out. turns: the most that it can take.
  take(order: { id: string; turns: number }): void {
    if (this.sent.has(order.id)) throw new Error(`Order ${order.id} went out already: it is not sent again.`);
    const why = this.over();
    if (why) throw new BrakeHit(why);
    if (this.turns + order.turns > this.most.turns) throw new BrakeHit(`order ${order.id} can take ${order.turns} turns, and ${this.turns} of ${this.most.turns} are used`);
    this.sent.add(order.id);
    this.planned += order.turns;
  }

  // Why the run must stop now; null: it may go on.
  over(): string | null {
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
    }
    return null;
  }
}
