// Window state that survives a page reload (the app reloads the page when the engine restarts on a new port).
import { useCallback, useState } from 'react';
import { read as readKept, write as writeKept } from './sizes';

const PLACE = 'place:';
const read = <T,>(key: string, initial: T, stays: boolean): T => {
  try {
    const raw = sessionStorage.getItem(key);
    return raw !== null ? (JSON.parse(raw) as T) : ((stays ? (readKept(PLACE + key) as T | null) : null) ?? initial);
  } catch {
    return initial;
  }
};

const never = () => false;
export const always = () => true;

// stays: what of it is there again after a restart of the app too: where the user was.
export function useSession<T>(key: string, initial: T, stays: (value: T) => boolean = never): [T, (next: T | ((prev: T) => T)) => void] {
  const [value, setValue] = useState<T>(() => read(key, initial, stays !== never));
  const set = useCallback(
    (next: T | ((prev: T) => T)) =>
      setValue((prev) => {
        const v = typeof next === 'function' ? (next as (p: T) => T)(prev) : next;
        const none = v === initial || v === '' || v === null;
        if (stays !== never) writeKept(PLACE + key, none || !stays(v) ? null : v);
        try {
          if (none) sessionStorage.removeItem(key);
          else sessionStorage.setItem(key, JSON.stringify(v));
        } catch {
          // storage full or blocked: the value still lives in memory
        }
        return v;
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [key],
  );
  return [value, set];
}

// As if the user had never been there.
export function dropPlace(keys: readonly string[]): void {
  for (const k of keys) {
    sessionStorage.removeItem(k);
    writeKept(PLACE + k, null);
  }
}

// The demo and the user's own chats never take each other's place in this window: it may show one after the other.
export function sessionOf(whose: 'demo' | 'own'): void {
  try {
    const was = sessionStorage.getItem('whose');
    if (was !== null && was !== whose) sessionStorage.clear();
    sessionStorage.setItem('whose', whose);
  } catch {
    // storage blocked: nothing is kept
  }
}

// Drop every saved value whose key starts with `prefix` (a closed dialog's fields).
export function forget(prefix: string): void {
  for (let i = sessionStorage.length - 1; i >= 0; i--) {
    const k = sessionStorage.key(i);
    if (k?.startsWith(prefix)) sessionStorage.removeItem(k);
  }
}
