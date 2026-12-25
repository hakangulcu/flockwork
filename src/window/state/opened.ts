// The chats and tasks that the user opened himself since this window came up. The CLI of such a chat starts with its screen. Where the window
// only stands at the place he left, the screen waits for his first press or key in it: opening the app starts no CLI.
import type { Id } from '../../shared/protocol';
import { read } from './sizes';

const opened = new Set<Id>();
export const openedByHim = (id: Id): void => void opened.add(id);

// He pressed "Open its terminal" on a card: the side of that chat shows its terminal, and the keys go there. Once, and only while
// that press is fresh: later the keys would go to a question that he has not read.
let toTerminal: { id: Id; at: number } | null = null;
export const openTerminal = (id: Id): void => void (toTerminal = { id, at: Date.now() });
export function wantsTerminal(id: Id): boolean {
  if (toTerminal?.id !== id) return false;
  const { at } = toTerminal;
  toTerminal = null;
  return Date.now() - at < 2_000;
}

// The results that he opened on Home, by their keys: they are not new any more.
export const OPENED = 'home:opened';
export function openedOnHome(): readonly string[] {
  const was = read(OPENED);
  return Array.isArray(was) ? was.filter((x) => typeof x === 'string') : [];
}

export const isOpened = (id: Id): boolean => opened.has(id);
