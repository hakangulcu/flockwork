// When the user last had the window in front, kept across restarts: "since you last looked" counts from there.
import { useEffect, useState } from 'react';
import { read, write } from './sizes';

const KEY = 'home:looked';
const SHORT_MS = 5 * 60_000; // a shorter time away, such as a look into a terminal, is still the same look

export interface Look {
  since: string; // the end of the look before this one
  left: string | null; // when the window went to the back; null: it is in front
}

// From when on something is news: from `left` once the user was away for a while.
export const lookedAt = (l: Look, now: number): string => (l.left && now - Date.parse(l.left) > SHORT_MS && l.left > l.since ? l.left : l.since);

const stored = (now: number): Look => {
  const raw = read(KEY) as Partial<Look> | null;
  const time = (x: unknown) => typeof x === 'string' && !Number.isNaN(Date.parse(x));
  // On the very first start nothing happened before.
  return { since: time(raw?.since) ? raw!.since! : new Date(now).toISOString(), left: time(raw?.left) ? raw!.left! : null };
};

// `fixed`: the demo's own time, which is not kept. `now` is the time of the model, so that nothing here needs a timer.
export function useLookedAt(now: number, fixed?: string): string {
  const [look, setLook] = useState(() => stored(Date.now()));
  useEffect(() => {
    if (fixed) return;
    const save = (next: (l: Look) => Look) =>
      setLook((l) => {
        const n = next(l);
        write(KEY, n);
        return n;
      });
    const front = () => save((l) => ({ since: lookedAt(l, Date.now()), left: null }));
    const back = () => save((l) => (l.left ? l : { ...l, left: new Date().toISOString() }));
    // Hidden without a blur: a locked screen, or another window over all of it.
    const seen = () => (document.visibilityState === 'hidden' ? back() : document.hasFocus() && front());
    if (document.hasFocus()) front();
    addEventListener('focus', front);
    addEventListener('blur', back);
    addEventListener('pagehide', back);
    document.addEventListener('visibilitychange', seen);
    return () => {
      removeEventListener('focus', front);
      removeEventListener('blur', back);
      removeEventListener('pagehide', back);
      document.removeEventListener('visibilitychange', seen);
    };
  }, [fixed]);
  return fixed ?? lookedAt(look, now);
}
