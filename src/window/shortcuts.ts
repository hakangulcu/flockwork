// Global keyboard shortcuts for the window. None of them takes a key from a CLI's own screen or an open dialog. In a text field of the
// app only those work that lead to another place (LEADS): the others mean something else there.

export type Shortcut =
  | { kind: 'tab'; index: number } // Cmd+1..9 (0-based): home, the map, then the projects
  | { kind: 'palette' } // Cmd+K
  | { kind: 'needs' } // Cmd+J
  | { kind: 'find' } // Cmd+F
  | { kind: 'new_chat' } // Cmd+N
  | { kind: 'settings' } // Cmd+,
  | { kind: 'zoom'; dir: 'in' | 'out' | 'fit' } // Cmd+= / Cmd++ / Cmd+- / Cmd+0
  | { kind: 'fit'; way: 'width' | 'open' } // Cmd+Shift+0 / Cmd+Option+0, on the map
  | { kind: 'undo' } // Cmd+Z: what was moved last on the map
  | { kind: 'fold_all'; fold: boolean }; // Cmd+Option+[ / Cmd+Option+]

export interface KeyLike {
  key: string;
  code?: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  defaultPrevented?: boolean;
  isComposing?: boolean;
  target: EventTarget | null;
}

const FIELD = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';
const NOT_OURS = '.screen, .xterm, dialog';
const LEADS: readonly Shortcut['kind'][] = ['tab', 'palette', 'needs', 'new_chat', 'settings'];

const isIn = (target: EventTarget | null, what: string): boolean => typeof (target as Element | null)?.closest === 'function' && !!(target as Element).closest(what);
export const isTypingTarget = (target: EventTarget | null): boolean => isIn(target, `${FIELD}, ${NOT_OURS}`);

// ⌘B: the small window and the whole one, in turn. From everywhere: a text field, a CLI's own screen (⌘ keys do not go to a CLI) and
// an open dialog too, since he comes back right after an answer.
export const turnsWindow = (e: KeyLike): boolean => e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.isComposing && e.key.toLowerCase() === 'b';

// ⇧⌘B: hides what is open at the right, and shows it again. Also from a text field and a CLI's own screen: both can be in it.
export const turnsSide = (e: KeyLike): boolean => e.metaKey && e.shiftKey && !e.ctrlKey && !e.altKey && !e.isComposing && e.key.toLowerCase() === 'b';

// A key that is held down comes again and again. Enter would press the same button each time, or one that has the focus since,
// and Escape would shut one thing after the other. Lines in a text, and a CLI on its own screen, do get them all.
export function heldAgain(e: Pick<KeyboardEvent, 'key' | 'repeat' | 'target'>): boolean {
  const inside = (sel: string) => typeof (e.target as Element | null)?.closest === 'function' && !!(e.target as Element).closest(sel);
  return e.repeat && ((e.key === 'Enter' && !inside('textarea, [contenteditable]')) || (e.key === 'Escape' && !inside('.xterm')));
}

export function matchShortcut(e: KeyLike, dialogOpen: boolean): Shortcut | null {
  if (dialogOpen || e.defaultPrevented || e.isComposing || isIn(e.target, NOT_OURS)) return null;
  const hit = shortcutOf(e);
  return hit && (LEADS.includes(hit.kind) || !isIn(e.target, FIELD)) ? hit : null;
}

function shortcutOf(e: KeyLike): Shortcut | null {
  if (!e.metaKey || e.ctrlKey) return null;

  // With Shift or Option the key says another letter, on each keyboard another one.
  if (e.code === 'Digit0' && e.shiftKey !== e.altKey) return { kind: 'fit', way: e.shiftKey ? 'width' : 'open' };

  // Cmd+Option+[ / Cmd+Option+] fold or unfold all open tasks in the project.
  // Check e.code too because Option+[ / Option+] produce typographic quotes on macOS keyboards.
  if (e.altKey && !e.shiftKey) {
    if (e.code === 'BracketLeft' || e.key === '[') return { kind: 'fold_all', fold: true };
    if (e.code === 'BracketRight' || e.key === ']') return { kind: 'fold_all', fold: false };
    return null;
  }
  if (e.altKey) return null;

  if (e.key === '=' || e.key === '+' || e.code === 'Equal') return { kind: 'zoom', dir: 'in' };
  if (e.shiftKey) return null;
  if (e.key === '-' || e.code === 'Minus') return { kind: 'zoom', dir: 'out' };
  if (e.key === '0') return { kind: 'zoom', dir: 'fit' };

  if (e.key >= '1' && e.key <= '9') return { kind: 'tab', index: Number(e.key) - 1 };

  const k = e.key.toLowerCase();
  if (k === 'k') return { kind: 'palette' };
  if (k === 'j') return { kind: 'needs' };
  if (k === 'f') return { kind: 'find' };
  if (k === 'n') return { kind: 'new_chat' };
  if (k === ',') return { kind: 'settings' };
  if (k === 'z') return { kind: 'undo' };
  return null;
}
