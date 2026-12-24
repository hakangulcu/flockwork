// The window changes its place and its size under the pointer: what stands there then is another button. The press that did it, and
// one right after it, must do nothing there. It goes by the rhythm, as with Allow: after a refusal one beat is enough.
import { BEAT_MS } from '../allowGuard';

const COMES_MS = 2000; // so long the other window may take to come
const HELD_MS = 10_000; // so long he may hold a button down that was refused
const REST_MS = 50; // the click comes right after the button went up

export type By = 'pointer' | 'key';
export interface Shut {
  by: By;
  until: number;
  going: number; // of a press that was refused, the rest is still to come (the button goes up, the click): until then at the latest. 0: none
}

export const shut = (by: By, now: number): Shut => ({ by, until: now + COMES_MS, going: 0 });
export const came = (was: Shut | null, now: number): Shut | null => was && { ...was, until: now + BEAT_MS };

const DOWN = ['pointerdown', 'keydown'];
const ENDS = ['pointerup', 'pointercancel', 'keyup'];
const OF: Record<By, readonly string[]> = { pointer: ['pointerdown', 'mousedown', 'pointerup', 'pointercancel', 'mouseup', 'click', 'dblclick', 'auxclick', 'contextmenu'], key: ['keydown', 'keyup', 'click'] };
export const EVENTS = [...new Set([...OF.pointer, ...OF.key])];

export function refuses(was: Shut | null, e: { type: string; key?: string; by?: By }, now: number): { shut: Shut | null; no: boolean } {
  if (!was || !OF[was.by].includes(e.type) || (e.by ?? was.by) !== was.by || (e.key !== undefined && e.key !== 'Enter' && e.key !== ' ')) return { shut: was, no: false };
  const inTime = now < was.until;
  if (DOWN.includes(e.type)) return inTime ? { shut: { ...was, until: now + BEAT_MS, going: now + HELD_MS }, no: true } : { shut: null, no: false };
  const no = inTime || now < was.going;
  return { shut: was.going && ENDS.includes(e.type) ? { ...was, until: Math.max(was.until, now + REST_MS), going: 0 } : was, no };
}

let now: Shut | null = null;
export const pressedAway = (by: By): void => void (now = shut(by, Date.now()));
export const windowCame = (): void => void (now = came(now, Date.now()));

// Before all else that takes a press.
export function guardPresses(): () => void {
  const look = (e: Event) => {
    // Return and Space make a click too, one without a count.
    const by = e.type !== 'click' ? undefined : (e as MouseEvent).detail ? 'pointer' : 'key';
    const said = refuses(now, { type: e.type, key: (e as KeyboardEvent).key, by }, Date.now());
    now = said.shut;
    if (!said.no) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  for (const type of EVENTS) addEventListener(type, look, true);
  return () => EVENTS.forEach((type) => removeEventListener(type, look, true));
}
