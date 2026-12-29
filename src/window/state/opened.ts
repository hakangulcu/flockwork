// The chats and tasks that the user opened himself since this window came up. The CLI of such a chat starts with its screen. Where the window
// only stands at the place he left, the screen waits for his first press or key in it: opening the app starts no CLI.
import type { Id } from '../../shared/protocol';
import { read, write } from './sizes';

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
export const MOST_OPENED = 400;
export function openedOnHome(): readonly string[] {
  const was = read(OPENED);
  return Array.isArray(was) ? was.filter((x) => typeof x === 'string') : [];
}

export const isOpened = (id: Id): boolean => opened.has(id);

// What nobody told him about a pushed branch (told.ts): the looks whose page he opened. The map and Home forget them together.
const TOLD = 'told:opened';
const MOST_TOLD = 400;
let told: ReadonlySet<Id> | null = null;
const listeners = new Set<() => void>();
export function openedLooks(): ReadonlySet<Id> {
  if (told) return told;
  const was = read(TOLD);
  return (told = new Set(Array.isArray(was) ? was.filter((x) => typeof x === 'string') : []));
}
export function lookOpened(id: Id): void {
  if (openedLooks().has(id)) return;
  told = new Set([...openedLooks(), id].slice(-MOST_TOLD));
  write(TOLD, [...told]);
  listeners.forEach((f) => f());
}
export const onLookOpened = (f: () => void): (() => void) => (listeners.add(f), () => void listeners.delete(f));
