// The user chose a stricter permission mode for a chat whose CLI takes it only when it starts again, and that cannot be
// now: something is half typed on its screen, or a command runs in its background. Until then no message goes in, as it
// would run in the looser mode; the card says what holds it up.

import { permissionLabel, permissionRank } from '../shared/local.js';
import type { Chat, Id, PermissionMode } from '../shared/protocol.js';
import type { ChatProcess } from './adapters/types.js';

const AGAIN_MS = 2_000;
const AGENTS = 'Its agents still work: it goes in by itself once they are done. If they take too long, stop the chat and write to it again.';

export interface StricterDeps {
  waits(chat: Chat, proc: ChatProcess, why: string | null): void; // shows it on the card
  drain(chatId: Id): void; // tries again to start the next turn
}

export class Stricter {
  private readonly runs = new Map<Id, { mode: PermissionMode; said: string | null; timer: NodeJS.Timeout | null }>(); // the mode a CLI still runs in

  constructor(private readonly deps: StricterDeps) {}

  // Its CLI runs in `mode`, and takes what is chosen now only when it starts again.
  owed(chat: Chat, mode: PermissionMode): void {
    if (!this.runs.has(chat.id)) this.runs.set(chat.id, { mode, said: null, timer: null });
  }

  // The CLI ended, or its mode was changed on its screen.
  over(chat: Chat, proc: ChatProcess | null): void {
    const run = this.runs.get(chat.id);
    if (!run) return;
    clearTimeout(run.timer ?? undefined);
    this.runs.delete(chat.id);
    if (proc && run.said && chat.screenWaits === run.said) this.deps.waits(chat, proc, null);
  }

  // The looser mode it still runs in, or null.
  looser(chat: Chat): PermissionMode | null {
    const mode = this.runs.get(chat.id)?.mode;
    return mode && permissionRank(mode) > permissionRank(chat.permissionMode) ? mode : null;
  }

  // Asked when a turn could start. some: a message waits for one. atWork: its agents work, and the restart would end them.
  holds(chat: Chat, proc: ChatProcess, some: boolean, atWork: boolean): boolean {
    const run = this.runs.get(chat.id);
    if (!run) return false;
    const holds = some && !!this.looser(chat);
    const needs = !holds ? null : atWork ? AGENTS : proc.restartNeeds?.();
    const why = needs ? `A message waits: ${permissionLabel(chat.permissionMode)} counts only once its CLI has started again. ${needs}` : null;
    // What the CLI itself waits for stays on the card.
    if (why !== chat.screenWaits && (!chat.screenWaits || chat.screenWaits === run.said)) this.deps.waits(chat, proc, why);
    run.said = why;
    if (holds) {
      run.timer ??= setTimeout(() => {
        run.timer = null;
        this.deps.drain(chat.id);
      }, AGAIN_MS);
      run.timer.unref();
    }
    return holds;
  }
}
