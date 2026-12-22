// The chats that the user opened himself since this window came up. The CLI of such a chat starts with its screen. Where the window
// only stands at the place he left, the screen waits for his first press or key in it: opening the app starts no CLI.
import type { Id } from '../../shared/protocol';

const opened = new Set<Id>();
export const openedByHim = (id: Id): void => void opened.add(id);
export const isOpened = (id: Id): boolean => opened.has(id);
