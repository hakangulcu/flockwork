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

// The clock of the Mac was ahead and is right again: nothing is news from a time that has not come yet.
export const notAhead = (l: Look, now: number): Look => {
  const ahead = (at: string | null) => !!at && Date.parse(at) > now + 60_000;
  const at = new Date(now).toISOString();
  return ahead(l.since) || ahead(l.left) ? { since: ahead(l.since) ? at : l.since, left: ahead(l.left) ? at : l.left } : l;
};

const stored = (now: number): Look => {
  const raw = read(KEY) as Partial<Look> | null;
  const time = (x: unknown) => typeof x === 'string' && !Number.isNaN(Date.parse(x));
  // On the very first start nothing happened before.
  return notAhead({ since: time(raw?.since) ? raw!.since! : new Date(now).toISOString(), left: time(raw?.left) ? raw!.left! : null }, now);
};

// `fixed`: the demo's own time, which is not kept. `now` is the time of the model, so that nothing here needs a timer.
// away: the window is the small one, which he only sees from the corner of his eye. That is no look.
export function useLookedAt(now: number, fixed?: string, away = false): string {
  const [look, setLook] = useState(() => stored(Date.now()));
  useEffect(() => {
    if (fixed) return;
    const save = (next: (l: Look) => Look) =>
      setLook((l) => {
        const n = next(notAhead(l, Date.now()));
        write(KEY, n);
        return n;
      });
    const front = () => save((l) => ({ since: lookedAt(l, Date.now()), left: null }));
    const back = () => save((l) => (l.left ? l : { ...l, left: new Date().toISOString() }));
    // Hidden without a blur: a locked screen, or another window over all of it.
    if (away) return back();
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
  }, [fixed, away]);
  useEffect(() => {
    if (notAhead(look, Date.now()) !== look) setLook((l) => notAhead(l, Date.now()));
  }, [look, now]);
  return fixed ?? lookedAt(look, now);
}
