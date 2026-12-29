// Where the keyboard goes on. Nothing here opens or shuts anything: it only moves the focus.

// Cmd+T leads out of a CLI's own screen, which gets every other key: to what is marked data-out, the nearest one around it.
export const leavesScreen = (e: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>): boolean => e.key.toLowerCase() === 't' && e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey;

// A CLI's screen is drawn without words that a screen reader could find. While one is on, the terminal writes them out as well.
export const forReader = (term: { options: { screenReaderMode?: boolean } }): (() => void) => window.orchestrator?.onReader?.((on) => (term.options.screenReaderMode = on)) ?? (() => {});

// The app's own shortcuts do not see the keys that go to the CLI. Returns how to end it.
export function screenKeys(el: HTMLElement): () => void {
  const out = (e: KeyboardEvent) => {
    if (!leavesScreen(e)) return;
    e.preventDefault();
    e.stopPropagation();
    for (let at = el.parentElement; at; at = at.parentElement) {
      const to = [...at.querySelectorAll<HTMLElement>('[data-out]')].find(canHave);
      if (to) return to.focus();
    }
  };
  const stays = (e: KeyboardEvent) => e.stopPropagation();
  el.addEventListener('keydown', out, true); // before the terminal
  el.addEventListener('keydown', stays);
  return () => {
    el.removeEventListener('keydown', out, true);
    el.removeEventListener('keydown', stays);
  };
}

export const canHave = (el: HTMLElement) => el.isConnected && !el.closest('[inert]') && el.checkVisibility({ visibilityProperty: true });

// A key led him from a text field to another chat, which takes the keys only when he writes nowhere: what he types next is meant for that
// one, and Return would send it where he was. Called after the other one was opened, so that the way back leads to the field.
export function leavesField(): void {
  const at = document.activeElement;
  if (at instanceof HTMLElement && at.matches('input, textarea, select, [contenteditable]')) at.blur();
}

export const onNothing = (): boolean => !document.activeElement || document.activeElement === document.body;

// Gives the keys back to what had them. The one place that decides it: never into a terminal whose chat waits for him, since it may show
// a question by now that he has not read, and his next Enter would answer it. Then they stand beside it, on what is marked data-waits
// (mayAsk in counts.ts).
export function keysInto(to: HTMLElement): void {
  const waits = to.closest('.xterm') && to.closest<HTMLElement>('[data-waits]');
  if (waits) waits.tabIndex = -1;
  (waits || to).focus({ preventScroll: true });
}

// Back to where the keys were, unless something else has them by now. other: where they go when nothing had them, as after a press on
// the map, or when that is gone.
export function focusBack(to: Element | null | undefined, other?: () => void): void {
  setTimeout(() => {
    if (!onNothing() && document.activeElement !== to) return; // to: a dialog that shuts gives them back by itself, also into a terminal
    if (to instanceof HTMLElement && to !== document.body && canHave(to)) keysInto(to);
    else other?.();
  });
}

// What had the focus may go away with the press: a request that was answered, a chat that was removed, an area that was folded.
// The keys then go on beside it, and not from the top of the window: to the text field of the same chat, else to the nearest thing,
// but never to a field or an answer of another chat: the next key would write or press there.
const STOPS = 'button:enabled,a[href],input:enabled,select:enabled,textarea:enabled,[tabindex]';
const CHAT = '.c-side,.side,.cv';
const ONE = '.wings-ask,[role=group]'; // the card of one chat
const LATER = 60; // ms: whoever knows better where to go comes first

export function nextTo(was: { x: number; y: number }, all: readonly { left: number; top: number; right: number; bottom: number }[]): number {
  const far = all.map((r) => Math.hypot(Math.max(r.left - was.x, 0, was.x - r.right), Math.max(r.top - was.y, 0, was.y - r.bottom)));
  return far.indexOf(Math.min(...far));
}

export function keepFocus(): () => void {
  let last: { el: HTMLElement; around: HTMLElement[]; x: number; y: number } | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const came = (e: FocusEvent) => {
    const el = e.target as HTMLElement;
    const around: HTMLElement[] = [];
    for (let at = el.parentElement; at; at = at.parentElement) around.push(at);
    const r = el.getBoundingClientRect();
    last = { el, around, x: r.left + r.width / 2, y: r.top + r.height / 2 };
  };
  const look = () => {
    timer = undefined;
    if (!last || !onNothing() || canHave(last.el)) return;
    const { around, ...was } = last;
    last = null;
    for (const at of around) {
      if (!canHave(at)) continue;
      const chat = at.closest(CHAT);
      const skip = chat ? '.xterm-helper-textarea' : at.closest(ONE) ? 'input,textarea' : 'input,textarea,[data-acts],:is(.wings-ask,[role=group]) :not([data-reach])';
      const all = [...at.querySelectorAll<HTMLElement>(STOPS)].filter((x) => x.tabIndex >= 0 && canHave(x) && !x.matches(skip));
      const field = chat && all.find((x) => x.matches('textarea'));
      const to = field || all[nextTo(was, all.map((x) => x.getBoundingClientRect()))];
      if (to) return to.focus({ preventScroll: true });
    }
  };
  const later = () => {
    if (last && onNothing()) timer ??= setTimeout(look, LATER);
  };
  const seen = new MutationObserver(later);
  seen.observe(document.body, { childList: true, subtree: true });
  document.addEventListener('focusin', came);
  document.addEventListener('focusout', later);
  return () => {
    clearTimeout(timer);
    seen.disconnect();
    document.removeEventListener('focusin', came);
    document.removeEventListener('focusout', later);
  };
}
