// The new pages (Home, All projects, the map, the side), or the earlier ones, for as long as those are still here: a switch in
// Settings. Read once: the window loads again to change it.
import { dropPlace } from './session';
import { read, write } from './sizes';

const KEY = 'look:earlier';
export const NEXT = read(KEY) !== true;
export const IT = NEXT ? 'branch' : 'task'; // what has a worktree: on the new map a task is what the user puts chats into
if (NEXT && globalThis.document) document.documentElement.dataset.pages = 'new'; // the colours of all the rest, see calm/frame.css

export function setEarlier(on: boolean): void {
  write(KEY, on || null);
  dropPlace(['sel', 'panel', 'full']); // the chat beside the earlier map: these pages open their own
  location.reload();
}
