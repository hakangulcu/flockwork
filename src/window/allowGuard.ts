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

// A press somewhere on the page, of the mouse or of Enter and Space.
export interface PressAt {
  x: number; // where the pointer was; the same for all presses of the keyboard
  y: number;
  at: number;
  on: unknown; // what it was on: of these buttons the action, else the element
  stray: boolean;
}
export const BEAT_MS = 800;
// Whether this press belongs to a row of quick ones that began on something else: another button or another request came under
// who presses on. It goes by the rhythm, so who takes his time is never refused, and after a refusal one beat is enough.
export const isStray = (before: PressAt | null, now: Omit<PressAt, 'stray'>): boolean =>
  !!before && (before.stray || before.on !== now.on) && now.at - before.at < BEAT_MS && Math.hypot(now.x - before.x, now.y - before.y) <= 8;

// Module-level timestamp of the last answer across all these buttons, so a second request
// taking the same spot (or sliding under the mouse) cannot be answered by a stray second press.
let lastApprovedAt = 0;

export function getLastAllowAt(): number {
  return lastApprovedAt;
}

export function markAllowAt(now: number): void {
  lastApprovedAt = now;
}

// A request as it is drawn now: its text, the size of the box that shows it, how high all of it is, how far it is scrolled, and
// whether the upper and the lower edge of the box are in sight: not cut off, and nothing lies over them.
export interface Sight {
  what: string;
  width: number;
  height: number;
  full: number;
  top: number;
  above: boolean;
  below: boolean;
}
export interface ReadTo {
  at: Sight;
  start: boolean; // it was in sight since the text is this one
  end: boolean; // and its end, since it is also drawn like this
  turn: number; // goes up when it is drawn anew: the hold of Allow starts again
}

// Whether he can have read it. What he saw of another text does not count, not even its end: one more fact can stand above
// what he sees. At another size its end must be in sight again: a box can get its width late.
export function readOn(was: ReadTo | null, at: Sight): ReadTo {
  const shows = at.width > 0 && at.height > 0;
  const start = shows && at.above && at.top < 8;
  const end = shows && at.below && at.full - at.top - at.height < 8;
  const text = !!was && was.at.what === at.what;
  const same = text && was.at.width === at.width && was.at.height === at.height && was.at.full === at.full;
  if (!same) return { at, start: start || (text && was.start), end, turn: (was?.turn ?? 0) + 1 };
  return (was.start || !start) && (was.end || !end) ? was : { ...was, start: was.start || start, end: was.end || end };
}
export const isRead = (read: ReadTo | null): boolean => !!read?.start && read.end;

// Whether the engine took an answer; run says why it did not.
export const taken = (sent: Promise<unknown>): Promise<boolean> => sent.then(() => true, () => false);
