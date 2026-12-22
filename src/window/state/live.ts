// What a chat's terminal shows beside the transcript: the text that is being written now, and the lines the window itself
// adds (what "/effort high" did). Neither is stored, and neither is part of the app's state: it changes ten times a second.
import { useEffect, useState } from 'react';
import type { EngineEvent, Id, LiveText } from '../../shared/protocol';

export interface Said {
  after: number; // the transcript item it stands behind (seq)
  command: string;
  text: string;
}
export interface Beside {
  live: Partial<Record<LiveText['kind'], string>>;
  said: readonly Said[];
}
const NOTHING: Beside = { live: {}, said: [] };
const SAID_MAX = 50; // per chat

const chats = new Map<Id, Beside>();
const listeners = new Set<(chatId: Id | null) => void>();
const set = (chatId: Id, next: Partial<Beside>) => {
  chats.set(chatId, { ...(chats.get(chatId) ?? NOTHING), ...next });
  for (const l of listeners) l(chatId);
};
const put = (chatId: Id, kind: LiveText['kind'], text: string) => {
  const live = chats.get(chatId)?.live ?? {};
  if ((live[kind] ?? '') !== text) set(chatId, { live: { ...live, [kind]: text } });
};

// Which text each one is (LiveText.nr). A piece that comes twice, late or behind a lost one puts no wrong letter in.
const texts = new Map<string, { nr: number; over?: boolean; asked?: boolean }>();
const keyOf = (chatId: Id, kind: LiveText['kind']) => `${chatId} ${kind}`;

// False: letters before this piece are missing, so all of the text is to be asked for, once.
function takePiece({ chatId, kind, text, nr, from = 0 }: LiveText): boolean {
  if (nr === undefined) return (put(chatId, kind, text), true);
  const key = keyOf(chatId, kind);
  const at = texts.get(key);
  if (at && (nr < at.nr || (nr === at.nr && at.over))) return true;
  const had = at?.nr === nr ? (chats.get(chatId)?.live[kind] ?? '') : '';
  const missing = from > had.length;
  texts.set(key, { nr, asked: missing });
  put(chatId, kind, !missing && from + text.length > had.length ? had.slice(0, from) + text : had);
  return !missing || (at?.nr === nr && !!at.asked);
}
const finish = (chatId: Id, kind: LiveText['kind']) => {
  const at = texts.get(keyOf(chatId, kind));
  if (at) at.over = true;
  put(chatId, kind, '');
};

// Takes every event of the engine. A finished text takes the place of the live one in the same go: never both, never none.
// Returns the chat whose text has to be asked for (get_live), because a piece of it did not arrive.
export function takeLive(e: EngineEvent): Id | null {
  if (e.type === 'live') return takePiece(e.live) ? null : e.live.chatId;
  if (e.type === 'transcript') {
    const { type } = e.event.item;
    if (type === 'assistant_text' || type === 'thinking') finish(e.event.chatId, type);
    else if (type === 'shell_end') finish(e.event.chatId, 'shell');
  } else if (e.type === 'chat' && (e.chat.removedAt || e.chat.leftAt)) chats.delete(e.chat.id);
  else if (e.type === 'snapshot') {
    texts.clear();
    for (const [id, c] of chats) chats.set(id, { ...c, live: {} });
    for (const l of listeners) l(null);
  }
  return null;
}

export const sayIn = (chatId: Id, line: Said): void => set(chatId, { said: [...(chats.get(chatId)?.said ?? []), line].slice(-SAID_MAX) });

export const beside = (chatId: Id): Beside => chats.get(chatId) ?? NOTHING;

// Plain state, not an external store: React then draws it together with the transcript that came in the same event.
export function useBeside(chatId: Id): Beside {
  const [now, setNow] = useState(() => beside(chatId));
  useEffect(() => {
    const changed = (id: Id | null) => (id === null || id === chatId) && setNow(beside(chatId));
    changed(chatId);
    listeners.add(changed);
    return () => void listeners.delete(changed);
  }, [chatId]);
  return now;
}
