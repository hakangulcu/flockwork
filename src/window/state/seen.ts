// Which crashed or silent chats the user has already looked at, kept across restarts: those need them no more.
import { useEffect, useMemo, useState } from 'react';
import type { Chat, Id } from '../../shared/protocol';
import { seenNow } from '../model';

const KEY = 'seen';

const read = (): readonly string[] => {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(value) ? value.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
};

// `chats` is null while they are not known. The open chat is looked at only while the window is in front.
export function useSeen(chats: Chat[] | null, openChat: Id | null): readonly string[] {
  const [stored, setStored] = useState(read);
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
  const seen = useMemo(() => (chats ? seenNow(stored, chats, inFront ? openChat : null) : stored), [stored, chats, inFront, openChat]);
  useEffect(() => {
    if (seen === stored) return;
    setStored(seen);
    try {
      localStorage.setItem(KEY, JSON.stringify(seen));
    } catch {
      // storage blocked: it holds until the window closes
    }
  }, [seen, stored]);
  return seen;
}
