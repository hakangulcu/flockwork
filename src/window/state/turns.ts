// Chats at work send a line many times a second, and each one makes the whole window work out again what it shows. What nobody
// waits for (the lines of a chat that is not open, what a chat or an agent does at the moment) is taken a few times a second,
// together. All else is taken at once, and first what came before it, so the order stays: a new state, and what a chat asks,
// also when that comes a moment after the state.
import { WAITS_FOR_USER } from '../../shared/describe';
import type { ChatNews, EngineEvent, Id, TranscriptItem } from '../../shared/protocol';

const WAIT = 250; // ms
const AWAY = 5000; // while the window is hidden; it is all there once he comes back

// What changes while a chat works, without its state.
const OFTEN: ReadonlySet<string> = new Set<keyof ChatNews>(['step', 'words', 'agents', 'lastTurnAt', 'contextTokens', 'warmUntil', 'commands']);
const ASKS: ReadonlySet<string> = new Set<TranscriptItem['type']>(['permission_request', 'permission_closed', 'question', 'question_answered']);

const same = (x: unknown, y: unknown): boolean => Object.is(x, y) || (typeof x === 'object' && typeof y === 'object' && JSON.stringify(x) === JSON.stringify(y));
// What it asks him, and what broke. Outside the app its step says that it waits, and its open calls for what.
const tells = ({ words, step, found, openElsewhere }: ChatNews) => [words?.asks, words?.failed, (!!found || openElsewhere) && step?.text === WAITS_FOR_USER && [words?.calls]];
const sameElse = (a: ChatNews, b: ChatNews): boolean =>
  [...new Set([...Object.keys(a), ...Object.keys(b)])].every((k) => OFTEN.has(k) || same(a[k as keyof ChatNews], b[k as keyof ChatNews])) && same(tells(a), tells(b));

export interface Turns {
  take(e: EngineEvent, open: Id | null): void; // open: the chat that he reads now
  now(): void; // all that waits
  stop(): void;
}
export function turns(give: (e: EngineEvent) => void): Turns {
  let waits: EngineEvent[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last = new Map<Id, ChatNews>(); // the last news of each chat, drawn or not
  const now = () => {
    clearTimeout(timer);
    timer = undefined;
    const all = waits;
    waits = [];
    all.forEach(give);
  };
  const canWait = (e: EngineEvent, open: Id | null): boolean => {
    if (e.type === 'snapshot') last = new Map(e.state.chats.map((c) => [c.id, c]));
    if (e.type === 'use' || e.type === 'commands') return true;
    if (e.type === 'transcript') return e.event.chatId !== open && !ASKS.has(e.event.item.type);
    if (e.type === 'agents') return e.chatId !== open;
    if (e.type !== 'chat') return false;
    const was = last.get(e.chat.id);
    last.set(e.chat.id, e.chat);
    return e.chat.id !== open && !!was && sameElse(was, e.chat);
  };
  const seen = () => document.hidden || now();
  globalThis.document?.addEventListener('visibilitychange', seen);
  return {
    take(e, open) {
      waits.push(e);
      if (!canWait(e, open)) now();
      else timer ??= setTimeout(now, globalThis.document?.hidden ? AWAY : WAIT);
    },
    now,
    stop() {
      now();
      globalThis.document?.removeEventListener('visibilitychange', seen);
    },
  };
}
