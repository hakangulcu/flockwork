// Chats at work send a line many times a second, and each one makes the whole window work out again what it shows. What nobody
// waits for (the lines of a chat that is not open, what a chat or an agent does at the moment) is taken a few times a second,
// together. All else is taken at once, and first what came before it, so the order stays.
import type { AppState, Chat, EngineEvent, Id } from '../../shared/protocol';

const WAIT = 250; // ms
const AWAY = 5000; // while the window is hidden; it is all there once he comes back

// What changes while a chat works, without its state.
const OFTEN: ReadonlySet<string> = new Set<keyof Chat>(['step', 'words', 'agents', 'lastTurnAt', 'contextTokens', 'warmUntil']);
const sameElse = (a: Chat, b: Chat): boolean =>
  [...new Set([...Object.keys(a), ...Object.keys(b)])].every((k) => {
    const [x, y] = [a[k as keyof Chat], b[k as keyof Chat]];
    return OFTEN.has(k) || Object.is(x, y) || (typeof x === 'object' && typeof y === 'object' && JSON.stringify(x) === JSON.stringify(y));
  });

export function canWait(e: EngineEvent, app: AppState | null, open: Id | null): boolean {
  if (e.type === 'use') return true;
  if (e.type === 'transcript') return e.event.chatId !== open;
  if (e.type === 'agents') return e.chatId !== open;
  if (e.type !== 'chat' || e.chat.id === open) return false;
  const was = app?.chats.find((c) => c.id === e.chat.id);
  return !!was && sameElse(was, e.chat);
}

export interface Turns {
  take(e: EngineEvent, canWait: boolean): void;
  now(): void; // all that waits
  stop(): void;
}
export function turns(give: (e: EngineEvent) => void): Turns {
  let waits: EngineEvent[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  const now = () => {
    clearTimeout(timer);
    timer = undefined;
    const all = waits;
    waits = [];
    all.forEach(give);
  };
  const seen = () => document.hidden || now();
  globalThis.document?.addEventListener('visibilitychange', seen);
  return {
    take(e, later) {
      waits.push(e);
      if (!later) now();
      else timer ??= setTimeout(now, globalThis.document?.hidden ? AWAY : WAIT);
    },
    now,
    stop() {
      now();
      globalThis.document?.removeEventListener('visibilitychange', seen);
    },
  };
}
