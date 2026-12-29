// Which silent chats the user has already looked at, and which failed ones they said they have seen, kept across restarts: those
// need them no more.
import { useEffect, useMemo, useState } from 'react';
import type { Chat, Id } from '../../shared/protocol';
import { seenNow, troubleOf } from '../model';
import { read, write } from './sizes';

const KEY = 'seen';

const stored = (): readonly string[] => {
  const value = read(KEY);
  return Array.isArray(value) ? value.filter((x) => typeof x === 'string') : [];
};

// They pressed Seen at a chat that failed.
const listeners = new Set<(trouble: string) => void>();
export function sawFailed(c: Chat): void {
  const trouble = troubleOf(c);
  if (trouble) listeners.forEach((f) => f(trouble));
}

// `chats` is null while they are not known. The open chat is looked at only while the window is in front.
export function useSeen(chats: Chat[] | null, openChat: Id | null): readonly string[] {
  const [was, setWas] = useState(stored);
  const [inFront, setInFront] = useState(() => document.hasFocus());
  useEffect(() => {
    const update = () => setInFront(document.hasFocus());
    addEventListener('focus', update);
    addEventListener('blur', update);
    return () => {
      removeEventListener('focus', update);
      removeEventListener('blur', update);
    };
  }, []);
  useEffect(() => {
    const add = (trouble: string) =>
      setWas((now) => {
        const next = now.includes(trouble) ? now : [...now, trouble];
        write(KEY, next);
        return next;
      });
    listeners.add(add);
    return () => void listeners.delete(add);
  }, []);
  const seen = useMemo(() => (chats ? seenNow(was, chats, inFront ? openChat : null) : was), [was, chats, inFront, openChat]);
  useEffect(() => {
    if (seen === was) return;
    setWas(seen);
    write(KEY, seen);
  }, [seen, was]);
  return seen;
}
