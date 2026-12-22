// Pure guard against presses by accident: what a button does must have been visible at its current place for a short
// moment before the button (Allow, Answer, Stop, Restart, Move, Merge …) takes a click or key press, the press must have
// begun on the same action, and double-clicks or held/repeated keys never count.

export const ALLOW_HOLD_MS = 700;

export interface AllowState {
  shownAt: number; // timestamp (ms) since when it stands at its current place
  lastAllowAt: number; // timestamp (ms) of the last answer to any request (0 if none)
}

export interface AllowPress {
  detail: number; // mouse click count (> 1 on 2nd+ click of a double click; 0 for keyboard)
  repeat?: boolean; // true for held/repeated Enter or Space
  key?: string; // what the button does now
  began?: { key: string; at: number } | null; // what it did when the button or key went down, and when; null: not known
}

export function mayAllow(state: AllowState, press: AllowPress, now: number): boolean {
  if (press.detail > 1 || press.repeat) return false;
  const { began } = press;
  if (began && (began.key !== press.key || began.at - state.shownAt < ALLOW_HOLD_MS)) return false;
  if (now - state.shownAt < ALLOW_HOLD_MS) return false;
  if (state.lastAllowAt > 0 && now - state.lastAllowAt < ALLOW_HOLD_MS) return false;
  return true;
}

// Where a button stands on the screen: its left, top, right and lower edge.
export type Place = readonly [number, number, number, number];
export interface Stood {
  key: string; // what it does
  place: Place;
  since: number;
}

// Since when it stands where it is and does what it does; null: it is not to be seen. Asked again and again, and at the
// press itself: it does not matter who moved it.
export function standing(was: Stood | null, key: string, place: Place | null, now: number): Stood | null {
  if (!place) return null;
  return was?.key === key && place.every((v, i) => Math.abs(v - was.place[i]!) <= 2) ? was : { key, place, since: now };
}

// Module-level timestamp of the last answer across all these buttons, so a second request
// taking the same spot (or sliding under the mouse) cannot be answered by a stray second press.
let lastApprovedAt = 0;

export function getLastAllowAt(): number {
  return lastApprovedAt;
}

export function markAllowAt(now: number): void {
  lastApprovedAt = now;
}
