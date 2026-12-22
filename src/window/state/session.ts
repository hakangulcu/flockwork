// Window state that survives a page reload (the app reloads the page when the engine restarts on a new port).
import { useCallback, useState } from 'react';

const read = <T,>(key: string, initial: T): T => {
  try {
    const raw = sessionStorage.getItem(key);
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
          if (v === initial || v === '' || v === null) sessionStorage.removeItem(key);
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

// Drop every saved value whose key starts with `prefix` (a closed dialog's fields), except those in `keep`.
export function forget(prefix: string, keep: readonly string[] = []): void {
  for (let i = sessionStorage.length - 1; i >= 0; i--) {
    const k = sessionStorage.key(i);
    if (k?.startsWith(prefix) && !keep.includes(k)) sessionStorage.removeItem(k);
  }
}
