// The keyboard and a screen reader on a map that is painted on a canvas: over each thing lies an empty button with its name.
// The arrows go to the next one in that direction, Enter or Space opens it, Escape goes back. The mouse does not feel any of
// it. Whoever paints the map moves `ref` with it (transform: translate and scale) and draws which one has the focus.
import { memo, useLayoutEffect, useRef, useState, type Ref } from 'react';
import type { Rect } from '../layout';
import { near, type Dir } from '../view';

export interface Reached extends Rect {
  id: string;
  name: string; // what a screen reader says
}
export interface ReachProps {
  ref?: Ref<HTMLDivElement>;
  bodies: readonly Reached[]; // in px of the map, in the order they are read. The same list while nothing changed
  opened: string | null;
  asked?: { id: string } | null; // the keyboard is wanted there, each time by another object. It waits until that is on the map
  onPoint(id: string | null): void; // the keyboard came to it, or left the map
  onOpen(id: string): void;
  onMenu(id: string, x: number, y: number, from: HTMLElement): void; // the menu key, or Shift+F10: under its lower left corner
  onBack(): void; // only while something is opened
}

const DIRS: Partial<Record<string, Dir>> = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' };
const ALL = { position: 'absolute', left: 0, top: 0, width: 0, height: 0, transformOrigin: '0 0', pointerEvents: 'none', contain: 'layout style' } as const;
const ONE = { position: 'absolute', left: 0, top: 0, padding: 0, border: 0, background: 'none', outline: 'none', pointerEvents: 'none' } as const;

export const Reach = memo(function Reach({ ref, bodies, opened, asked, onPoint, onOpen, onMenu, onBack }: ReachProps) {
  const own = useRef<HTMLDivElement>(null);
  const [stop, setStop] = useState<string | null>(null); // the one that Tab goes to
  const focused = useRef<string | null>(null);
  const tab = bodies.some((b) => b.id === stop) ? stop : bodies[0]?.id;
  const buttonOf = (id: string) => own.current?.querySelector<HTMLElement>(`[data-reach="${CSS.escape(id)}"]`);
  const idOf = (e: { target: EventTarget }) => (e.target as HTMLElement).dataset.reach;

  // Who had the focus has left the map: the keyboard goes on from the first one, and not from the top of the window.
  useLayoutEffect(() => {
    const id = focused.current;
    if (!id || bodies.some((b) => b.id === id)) return;
    focused.current = null;
    if (tab && (!document.activeElement || document.activeElement === document.body)) buttonOf(tab)?.focus({ preventScroll: true });
    else onPoint(null);
  }, [bodies]); // eslint-disable-line react-hooks/exhaustive-deps

  // It goes there quietly, as after a press: the arrows show where it is. Until that is on the map the map itself has the focus, or
  // focus.ts would take it to the nearest button. If he went somewhere else by then, it stays there.
  const done = useRef(asked);
  const quiet = useRef(false);
  useLayoutEffect(() => {
    if (!asked || done.current === asked) return;
    const to = buttonOf(asked.id);
    const free = [null, document.body, own.current].includes(document.activeElement as HTMLElement | null);
    if (to || !free) done.current = asked;
    if (!free) return;
    quiet.current = true;
    (to ?? own.current!).focus({ preventScroll: true });
    quiet.current = false;
  }, [bodies, asked]); // eslint-disable-line react-hooks/exhaustive-deps

  const onKeyDown = (e: React.KeyboardEvent) => {
    const id = idOf(e);
    if (id && (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey))) {
      const { left, bottom } = (e.target as HTMLElement).getBoundingClientRect();
      onMenu(id, left, bottom, e.target as HTMLElement);
      e.preventDefault();
      return e.stopPropagation();
    }
    if (!id || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    const dir = DIRS[e.key];
    if (dir) {
      const to = near(Object.fromEntries(bodies.map((b) => [b.id, b])), id, dir);
      if (to) buttonOf(to)?.focus({ preventScroll: true });
    } else if (e.key === 'Escape' && opened) onBack();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  const onFocus = (e: React.FocusEvent) => {
    const id = idOf(e);
    if (!id) return;
    focused.current = id;
    setStop(id);
    if (!quiet.current && e.target.matches(':focus-visible')) onPoint(id);
  };
  const onBlur = (e: React.FocusEvent) => {
    focused.current = null;
    if (!own.current?.contains(e.relatedTarget)) onPoint(null); // to the next one it goes at once
  };
  const onClick = (e: React.MouseEvent) => {
    const id = idOf(e);
    if (id) onOpen(id);
  };
  return (
    <div ref={ref} style={ALL}>
      <div ref={own} role="group" aria-label="Live map" tabIndex={-1} style={{ outline: 'none' }} onKeyDown={onKeyDown} onFocus={onFocus} onBlur={onBlur} onClick={onClick}>
        {bodies.map((b) => (
          <One key={b.id} body={b} tab={b.id === tab} opened={b.id === opened} />
        ))}
      </div>
    </div>
  );
});

const One = memo(function One({ body: b, tab, opened }: { body: Reached; tab: boolean; opened: boolean }) {
  return <button type="button" data-reach={b.id} aria-label={b.name} aria-current={opened || undefined} tabIndex={tab ? 0 : -1} style={{ ...ONE, width: b.w, height: b.h, transform: `translate(${b.x}px,${b.y}px)` }} />;
});
