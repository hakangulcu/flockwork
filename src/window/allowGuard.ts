// Pure guard against accidental permission approvals: a request must have been visible
// at its current place for a short moment before Allow accepts a click or key press,
// and double-clicks or held/repeated keys never allow.

export const ALLOW_HOLD_MS = 700;

export interface AllowState {
  shownAt: number; // timestamp (ms) when this request settled at its current place
  lastAllowAt: number; // timestamp (ms) of the last successful Allow anywhere (0 if none)
}

export interface AllowPress {
  detail: number; // mouse click count (> 1 on 2nd+ click of a double click; 0 for keyboard)
  repeat?: boolean; // true for held/repeated Enter or Space
}

export function mayAllow(state: AllowState, press: AllowPress, now: number): boolean {
  if (press.detail > 1 || press.repeat) return false;
  if (now - state.shownAt < ALLOW_HOLD_MS) return false;
  if (state.lastAllowAt > 0 && now - state.lastAllowAt < ALLOW_HOLD_MS) return false;
  return true;
}

// Module-level timestamp of the last approval across all Allow buttons, so a second request
// taking the same spot (or sliding under the mouse) cannot be approved by a stray second press.
let lastApprovedAt = 0;

export function getLastAllowAt(): number {
  return lastApprovedAt;
}

export function markAllowAt(now: number): void {
  lastApprovedAt = now;
}
