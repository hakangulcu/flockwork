// Escape shuts one thing: what was opened last, if nothing lies over it. Menus, lists and an opened request say here that they
// are open; what is larger (a dialog, Settings, a chat) takes the Escape that none of them took.
import { useEffect, useRef, type RefObject } from 'react';

export interface Opened {
  el: RefObject<Element | null>;
  shut(): void;
}

const all: Opened[] = [];

// Under Settings (which makes what is below inert), or under a dialog that it is not in.
function covered(el: Element | null): boolean {
  if (!el || el.closest('[inert]')) return true;
  const dialog = [...document.querySelectorAll('dialog[open]')].at(-1);
  return !!dialog && !dialog.contains(el);
}

// Which one takes it; none for a key that goes to a CLI, or to the list of commands over the text field.
export function takesEscape<T extends { el: RefObject<Element | null> }>(opened: readonly T[], target: Element | null, under = covered): T | undefined {
  if (target?.closest('.xterm') || target?.closest('.say')?.querySelector('.cmds')) return undefined;
  return opened.findLast((x) => !under(x.el.current));
}

const key = (e: KeyboardEvent) => {
  if (e.key !== 'Escape' || e.isComposing || e.defaultPrevented) return;
  const top = takesEscape(all, e.target instanceof Element ? e.target : null);
  if (!top) return;
  e.preventDefault(); // a dialog stays, too
  e.stopPropagation();
  top.shut();
};

export function useEscape(open: boolean, el: RefObject<Element | null>, shut: () => void) {
  const now = useRef(shut);
  now.current = shut;
  useEffect(() => {
    if (!open) return;
    const me: Opened = { el, shut: () => now.current() };
    if (!all.length) document.addEventListener('keydown', key, true);
    all.push(me);
    return () => {
      all.splice(all.indexOf(me), 1);
      if (!all.length) document.removeEventListener('keydown', key, true);
    };
  }, [open, el]);
}
