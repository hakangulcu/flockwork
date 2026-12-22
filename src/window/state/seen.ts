// Which crashed or silent chats the user has already looked at, kept across restarts: those need them no more.
import { useEffect, useMemo, useState } from 'react';
import type { Chat, Id } from '../../shared/protocol';
import { seenNow } from '../model';
import { read, write } from './sizes';

const KEY = 'seen';

const stored = (): readonly string[] => {
  const value = read(KEY);
  return Array.isArray(value) ? value.filter((x) => typeof x === 'string') : [];
};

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
  const seen = useMemo(() => (chats ? seenNow(was, chats, inFront ? openChat : null) : was), [was, chats, inFront, openChat]);
  useEffect(() => {
    if (seen === was) return;
    setWas(seen);
    write(KEY, seen);
  }, [seen, was]);
  return seen;
}
