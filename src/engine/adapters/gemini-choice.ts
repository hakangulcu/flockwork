// Which model, level and mode the user chose on a Gemini chat's screen, from what agy says of itself (state.json). For some
// seconds after its start it names others than it was started with (seen live), so nothing counts before it has named those
// once, or before that time is over: agy takes another model, without a word, when it does not know the one it is given.

import type { Effort, PermissionMode } from '../../shared/protocol.js';

export interface Shown {
  model: string;
  effort: string;
  mode: string; // agy's own name for it
}

export interface Change {
  model?: { id: string; label: string };
  effort?: Effort;
  permissionMode?: PermissionMode;
}

const SETTLED_MS = 10_000;
const CHOICE_MS = 5_000; // a key that changes something shows within this

export class AgyChoice {
  private shown: Shown | null = null;
  private mode: PermissionMode;
  private unasked = false; // it asks first now, and no key of the user's came before that
  private owed = false; // the user chose to be asked, in the app: that counts after the restart
  private readonly startedAt: number;

  constructor(
    private readonly start: { model: string | null; effort: string | null; mode: PermissionMode },
    private readonly now: () => number = Date.now,
  ) {
    this.mode = start.mode;
    this.startedAt = now();
  }

  // The user chose this one in the app.
  chosen(mode: PermissionMode): void {
    this.owed = mode !== 'auto' && this.mode === 'auto';
  }

  get runsIn(): PermissionMode {
    return this.mode;
  }

  // lastKey: when the user last pressed one, since the chat takes keys. Null: nothing is new.
  see(is: Shown, lastKey: number): Change | null {
    const { start } = this;
    const first = { model: start.model ?? is.model, effort: start.effort ?? is.effort, mode: start.mode === 'auto' ? 'auto' : 'default' };
    const same = (a: Shown, b: Shown) => a.model === b.model && a.effort === b.effort && a.mode === b.mode;
    if (!this.shown && !same(is, first) && this.now() - this.startedAt < SETTLED_MS) return null;
    const was = this.shown ?? first;
    const byUser = this.shown ? this.now() - lastKey < CHOICE_MS : lastKey > 0;
    this.shown = is;
    const mode = is.mode === was.mode ? this.mode : this.modeOf(is.mode, byUser);
    const change: Change = {
      ...(is.model && is.model !== was.model ? { model: { id: is.model, label: is.model } } : {}),
      ...(is.effort && is.effort !== was.effort ? { effort: is.effort as Effort } : {}),
      ...(mode !== this.mode ? { permissionMode: mode } : {}),
    };
    this.mode = mode;
    return Object.keys(change).length || is.mode !== was.mode ? change : null;
  }

  private modeOf(mode: string, byUser: boolean): PermissionMode {
    if (mode === 'plan') return this.mode;
    if (mode !== 'auto') {
      if (this.mode === 'auto') this.unasked = !byUser;
      if (this.owed && !byUser) return this.mode; // it can go back by itself
      return 'manual'; // also accept-edits, which is between the two that the map knows
    }
    // Asking less is the user's choice: a key comes before it, or it only goes back to what the user had chosen.
    return byUser || (this.unasked && !this.owed) ? 'auto' : this.mode;
  }
}
