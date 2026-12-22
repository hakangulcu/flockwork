// The words that come up beside what the pointer rests on, or the keyboard is on: those that each part has as its `title`, in
// the look of the window. One for the whole window; no part has to know of it.
import { useEffect, useRef, useState } from 'react';
import './find.css';

const REST_MS = 450;
const NEXT_MS = 80; // from one to the next, while one shows or just did
const AWAY_MS = 300;

export function Tips() {
  const [tip, setTip] = useState<{ text: string; box: DOMRect } | null>(null);
  const el = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let on: { el: HTMLElement; text: string } | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let left = 0;
    // While it is on one, that has no title: the system would show its own beside this one.
    const off = () => {
      clearTimeout(timer);
      if (!on) return;
      if (!on.el.hasAttribute('title')) on.el.setAttribute('title', on.text);
      if (on.el.getAttribute('aria-description') === on.text) on.el.removeAttribute('aria-description');
      on = null;
      setTip((was) => (was && (left = Date.now()), null));
    };
    const to = (target: EventTarget | null, keys: boolean) => {
      const at = target instanceof Element ? target.closest<HTMLElement>('[title]') : null;
      if (at && at === on?.el) return;
      off();
      const text = at?.getAttribute('title');
      if (!at || !text || at.closest('.xterm')) return;
      on = { el: at, text };
      at.setAttribute('aria-description', text);
      at.removeAttribute('title');
      timer = setTimeout(() => at.isConnected && setTip({ text, box: at.getBoundingClientRect() }), keys ? REST_MS * 2 : Date.now() - left < AWAY_MS ? NEXT_MS : REST_MS);
    };
    const over = (e: PointerEvent) => {
      const at = (e.target as Element).closest?.('[title]');
      if (on?.el.contains(e.target as Node) && !(at && on.el.contains(at))) return; // still on it
      to(e.target, false);
    };
    const focus = (e: FocusEvent) => e.target instanceof Element && e.target.matches(':focus-visible') && !e.target.matches('input, textarea') && to(e.target, true);
    const away = () => off();
    const all = [['pointerdown', away], ['wheel', away], ['keydown', away], ['blur', away], ['focusout', away]] as const;
    document.addEventListener('pointerover', over);
    document.addEventListener('focusin', focus);
    document.documentElement.addEventListener('pointerleave', away);
    for (const [name, f] of all) window.addEventListener(name, f, { capture: true, passive: true });
    return () => {
      off();
      document.removeEventListener('pointerover', over);
      document.removeEventListener('focusin', focus);
      document.documentElement.removeEventListener('pointerleave', away);
      for (const [name, f] of all) window.removeEventListener(name, f, { capture: true });
    };
  }, []);
  useEffect(() => {
    const t = el.current;
    if (!t || !tip) return;
    // Over all, dialogs too; under what it is about, or above it where the window ends.
    t.showPopover?.();
    const { box } = tip;
    const x = Math.max(8, Math.min(box.left + box.width / 2 - t.offsetWidth / 2, innerWidth - t.offsetWidth - 8));
    const y = box.bottom + 8 + t.offsetHeight > innerHeight - 8 ? box.top - t.offsetHeight - 8 : box.bottom + 8;
    t.style.translate = `${Math.round(x)}px ${Math.round(Math.max(8, y))}px`;
    t.style.opacity = '1';
  }, [tip]);
  return tip && (
    <div key={tip.text} ref={el} className="cf-tip" popover="manual" aria-hidden="true">
      {tip.text}
    </div>
  );
}
