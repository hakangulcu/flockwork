// Window state that survives a page reload (the app reloads the page when the engine restarts on a new port). What the user
// wrote and did not send yet survives a quit too.
import { useCallback, useState } from 'react';

const WRITTEN = /^(composer:|own:|newchat:msg$)/;
const storeOf = (key: string): Storage => (WRITTEN.test(key) ? localStorage : sessionStorage);

const read = <T,>(key: string, initial: T): T => {
  try {
    const raw = storeOf(key).getItem(key);
    return raw === null ? initial : (JSON.parse(raw) as T);
  } catch {
    return initial;
  }
};

export function useSession<T>(key: string, initial: T): [T, (next: T | ((prev: T) => T)) => void] {
  const [value, setValue] = useState<T>(() => read(key, initial));
  const set = useCallback(
    (next: T | ((prev: T) => T)) =>
      setValue((prev) => {
        const v = typeof next === 'function' ? (next as (p: T) => T)(prev) : next;
        try {
          if (v === initial || v === '' || v === null) storeOf(key).removeItem(key);
          else storeOf(key).setItem(key, JSON.stringify(v));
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

// Drop every saved value whose key starts with `prefix` (a closed dialog's fields), except those in `keep`.
export function forget(prefix: string, keep: readonly string[] = []): void {
  for (const store of [sessionStorage, localStorage]) {
    for (let i = store.length - 1; i >= 0; i--) {
      const k = store.key(i);
      if (k?.startsWith(prefix) && !keep.includes(k)) store.removeItem(k);
    }
  }
}
