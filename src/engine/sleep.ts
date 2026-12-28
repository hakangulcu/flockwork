// An open CLI holds its memory also while it does nothing: Claude Code about 455 MB. So a CLI that nobody has needed for a
// while is ended. Its chat stays as it is, and the next message starts it again: the same session, with the same settings.
// Nothing may be lost by it, so whatever is not surely at rest stays.

import { existsSync } from 'node:fs';
import type { Account, Chat, Id } from '../shared/protocol.js';
import { appError } from '../shared/clean.js';
import type { Adapter, ChatProcess } from './adapters/types.js';
import type { Runtime } from './engine.js';
import type { Store } from './store.js';

export const SLEEP_AFTER_MS = 30 * 60_000;

// With these a chat orders a prompt for later, which only comes while its CLI runs: Claude's, then agy's.
const SCHEDULES = ['CronCreate', 'ScheduleWakeup', 'schedule'];

export interface SleepHost {
  store: Store;
  chats: ReadonlyMap<Id, Chat>;
  runtimes: ReadonlyMap<Id, Runtime>;
  now(): number;
  account(chat: Chat): Account | undefined;
  adapterOf(account: Account): Adapter | undefined;
  ownCli(chatId: Id): 'none' | 'idle' | 'busy';
  holds(chat: Chat): boolean; // the app itself goes on with the chat, somebody looks at its screen, or it could not start again now
  end(chat: Chat): void;
  who(chat: Chat): string;
  log(line: string): void;
}

interface Rest {
  proc: ChatProcess;
  turn: number; // the last one before it
  since: number;
  scheduled?: boolean;
}

export class Sleep {
  private readonly rests = new Map<Id, Rest>();

  constructor(private readonly host: SleepHost) {}

  // The user did something with the chat.
  used(chatId: Id): void {
    this.rests.delete(chatId);
  }

  // Ends one CLI at most: many at once would slow the Mac down, and the next look comes soon.
  look(): void {
    for (const [id, r] of this.host.runtimes) {
      const chat = this.host.chats.get(id);
      try {
        if (!chat || !this.rested(chat, r)) continue;
      } catch (err) {
        this.rests.delete(id); // asked again after as long
        this.host.log(`looking whether the CLI of ${this.host.who(chat!)} can rest failed: ${appError(err)}`);
        continue;
      }
      this.rests.delete(id);
      this.host.log(`${this.host.who(chat)} has done nothing for ${SLEEP_AFTER_MS / 60_000} min: its CLI is ended until its next message`);
      return this.host.end(chat);
    }
  }

  private rested(chat: Chat, r: Runtime): boolean {
    const { proc, turn } = r;
    if (!proc || this.needed(chat, r)) {
      this.rests.delete(chat.id);
      return false;
    }
    const rest = this.rests.get(chat.id);
    if (rest?.proc === proc && rest.turn === turn) return this.host.now() - rest.since >= SLEEP_AFTER_MS && this.comesBack(chat, rest);
    this.rests.set(chat.id, { proc, turn, since: this.host.now() });
    return false;
  }

  // All that the engine knows. Nothing here waits for anything: a message is in its queue, or in a turn, before the next look.
  private needed(chat: Chat, r: Runtime): boolean {
    return (
      this.host.ownCli(chat.id) !== 'idle' ||
      !['idle', 'finished_unread'].includes(chat.state) ||
      !!chat.found ||
      chat.openElsewhere ||
      !!chat.waitingFor ||
      !!chat.screenWaits ||
      !!chat.shell ||
      !!chat.needs?.length ||
      !!chat.openRequests?.length ||
      r.stopping ||
      !!r.over ||
      r.queue.length + r.outgoing.length + r.questions.length + r.jobs.length > 0 ||
      r.permissionRequests.size + r.userQuestions.size > 0 ||
      this.host.holds(chat)
    );
  }

  // Would a new CLI go on where this one stands? Reads files, so it is asked last.
  private comesBack(chat: Chat, rest: Rest): boolean {
    const scheduled = () => (rest.scheduled ??= this.host.store.calledTool(chat.id, SCHEDULES));
    if (!rest.proc.canSleep?.({ contextTokens: chat.contextTokens, permissionMode: chat.permissionMode, scheduled })) return false;
    const account = this.host.account(chat);
    const file = account && chat.sessionId && this.host.adapterOf(account)?.sessionFile?.(account, chat.sessionId, chat.cwd);
    if (!file || !existsSync(file) || !existsSync(chat.cwd)) return false;
    // A session that came from another account, and that its CLI has not taken over yet.
    const handoff = this.host.store.handoff(chat.id);
    return !handoff?.fork && !handoff?.geminiCopy && !handoff?.geminiPlan && !handoff?.forkPlan;
  }
}
