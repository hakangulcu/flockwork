// The end of a turn, of a CLI, and a limit must not be left out when the database takes no write: another program holds it,
// or the disk is full. They wait here, in their order, and are handled once it takes one. No turn starts before that.

import { appError } from '../shared/clean.js';
import type { Id } from '../shared/protocol.js';
import { NotBegun, type Store } from './store.js';

const AGAIN_MS = 500;
const AGAIN_AT_MOST_MS = 30_000;

interface Step {
  chatId: Id;
  what: string; // for the log
  change: () => void;
  kept: () => void;
}

export class Held {
  private readonly steps: Step[] = [];
  private readonly starts = new Set<Id>(); // chats whose next turn waits
  private readonly waiters: (() => void)[] = [];
  private failing = false;
  private failedAt = 0;
  private wait = AGAIN_MS;
  private timer: NodeJS.Timeout | null = null;
  private closed = false;

  constructor(
    private readonly store: Store,
    private readonly log: (line: string) => void,
    private readonly goOn: (chatId: Id) => void,
  ) {}

  // Does something of this chat wait? All that its CLI says after that waits behind it.
  waits(chatId: Id): boolean {
    return this.steps.some((s) => s.chatId === chatId);
  }

  // Handles it in one transaction, now or later, and never twice: only what had not begun is tried again. After any other
  // error the engine's memory has it. kept: what follows once the disk has it, and only then.
  do(chatId: Id, what: string, change: () => void, kept: () => void): void {
    const step = { chatId, what, change, kept };
    if (!this.steps.length && this.done(step)) return;
    this.steps.push(step);
    this.fails();
  }

  // The database did not take a write.
  fails(): void {
    if (this.closed || this.failing) return;
    this.failing = true;
    // One that fails again and again although there seems to be room is tried less and less often.
    this.wait = Date.now() - this.failedAt > 2 * AGAIN_AT_MOST_MS ? AGAIN_MS : Math.min(2 * this.wait, AGAIN_AT_MOST_MS);
    this.failedAt = Date.now();
    this.later();
  }

  takesNoWrite(): boolean {
    return this.failing;
  }

  // Must the next turn of this chat wait? It is started later then.
  holdsStart(chatId: Id): boolean {
    if (this.failing) this.starts.add(chatId);
    return this.failing;
  }

  // This chat could not go on, as a write failed: after the next try, and never at once, also when the database took others.
  startsLater(chatId: Id): void {
    this.fails();
    this.starts.add(chatId);
  }

  // After a write that failed: until it may be tried again. Never, once the app quits.
  takesAgain(): Promise<void> {
    this.fails();
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  // The app quits: one last try. The store closes after this.
  close(): void {
    if (this.steps.length && this.store.takes()) {
      this.failing = false;
      this.handle();
    }
    this.closed = true;
    clearTimeout(this.timer ?? undefined);
    for (const s of this.steps.splice(0)) this.log(`${s.what} was left out: the database took no write before the app closed`);
  }

  private later(): void {
    this.timer = setTimeout(() => {
      if (!this.store.takes()) return this.later();
      this.failing = false;
      this.handle();
      for (const resolve of this.waiters.splice(0)) resolve();
      if (this.steps.length) return this.fails();
      const starts = [...this.starts];
      this.starts.clear();
      for (const id of starts) this.goOn(id);
    }, this.wait);
    this.timer.unref();
  }

  private handle(): void {
    while (this.steps.length && this.done(this.steps[0]!)) this.steps.shift();
  }

  // False: nothing of it was done.
  private done({ what, change, kept }: Step): boolean {
    try {
      this.store.atomic(change, true);
      kept();
    } catch (err) {
      if (err instanceof NotBegun && !this.closed) return false;
      this.log(`${what} failed: ${appError(err)}`);
    }
    return true;
  }
}
