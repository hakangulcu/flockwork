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

// A request as it is drawn now: its text, the size of the box that shows it, how high all of it is, and how far it is scrolled.
export interface Sight {
  what: string;
  width: number;
  height: number;
  full: number;
  top: number;
}
export interface ReadTo {
  at: Sight;
  end: boolean; // its end was in sight since it is drawn like this
  turn: number; // goes up when it is drawn anew: the hold of Allow starts again
}

// Whether he can have read it to its end. What he saw of another text, or at another size, does not count: a box that gets
// its width late, a longer command or one more fact makes it unread, unless its end is in sight as it stands now.
export function readOn(was: ReadTo | null, at: Sight): ReadTo {
  const inSight = at.width > 0 && at.height > 0 && at.full - at.top - at.height < 8;
  const same = !!was && was.at.what === at.what && was.at.width === at.width && was.at.height === at.height && was.at.full === at.full;
  if (!same) return { at, end: inSight, turn: (was?.turn ?? 0) + 1 };
  return was.end || !inSight ? was : { ...was, end: true };
}

// Whether the engine took an answer; run says why it did not.
export const taken = (sent: Promise<unknown>): Promise<boolean> => sent.then(() => true, () => false);
