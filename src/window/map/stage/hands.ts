// The pointer, the trackpad and the wheel on the stage: two fingers pan, a pinch or ⌘ with the wheel zooms at the pointer, the
// ground is pulled, a body is carried by its grip. The middle button, or Space held down, pulls the map from anywhere. A click
// is still a click, and Escape puts back what is carried.
import type { View } from '../view';

const CLICK = 5; // px: moved no further, it was one
const LINE = 16; // px of a wheel that counts in lines
const NOTCH = 25; // a mouse wheel says 100 and more at once, a pinch 1 to 10: no single one jumps

export interface Hands {
  view(): View;
  pan(tx: number, ty: number): void;
  zoom(by: number, x: number, y: number): void;
  grab(id: string): { x: number; y: number } | null; // where the body stands. null: it cannot be moved
  carry(id: string, to: { x: number; y: number }, done: boolean): void;
}

export const pinch = (delta: number) => Math.exp(-Math.max(-NOTCH, Math.min(NOTCH, delta)) * 0.01);

const HANDLES = 'a,button,input,textarea,select,summary,[contenteditable],[role="button"],[data-body]';

// Listens until the function that it returns is called.
export function listen(room: HTMLElement, h: Hands): () => void {
  type Held = { id: string | null; on: boolean; over: boolean; x: number; y: number; map: { x: number; y: number }; from: { x: number; y: number }; tx: number; ty: number };
  let held: Held | null = null;
  let last = { x: 0, y: 0 };
  let space = false;
  let dragged = false; // the click that ends a drag is none
  let soon = 0; // a mouse says more often where it is than the screen shows
  const inRoom = (e: { clientX: number; clientY: number }) => {
    const b = room.getBoundingClientRect();
    return { x: e.clientX - b.left, y: e.clientY - b.top };
  };
  const onMap = ({ x, y }: { x: number; y: number }) => {
    const v = h.view();
    return { x: (x - v.tx) / v.scale, y: (y - v.ty) / v.scale };
  };
  const spot = (d: Held) => {
    const at = onMap(last);
    return { x: Math.round(d.from.x + at.x - d.map.x), y: Math.round(d.from.y + at.y - d.map.y) };
  };
  const follow = () => {
    soon = 0;
    if (!held?.on || held.over) return;
    if (held.id) h.carry(held.id, spot(held), false);
    else h.pan(held.tx + last.x - held.x, held.ty + last.y - held.y);
  };
  const down = (e: PointerEvent) => {
    const pulls = e.button === 1 || (space && e.button === 0);
    if (!pulls && (e.button || e.ctrlKey)) return;
    cancel(); // its end was lost
    const el = e.target as Element;
    const grip = pulls ? null : el.closest<HTMLElement>('[data-grip]');
    if (!pulls && !grip && el.closest(HANDLES)) return;
    if (pulls) e.preventDefault();
    const { tx, ty } = h.view();
    last = inRoom(e);
    held = { id: grip?.closest<HTMLElement>('[data-body]')?.dataset.body ?? null, on: false, over: false, ...last, map: onMap(last), from: { x: 0, y: 0 }, tx, ty };
  };
  const move = (e: PointerEvent) => {
    if (!held || held.over) return;
    last = inRoom(e);
    if (!held.on) {
      if (Math.hypot(last.x - held.x, last.y - held.y) < CLICK) return;
      held.on = true;
      const from = held.id && h.grab(held.id);
      if (from) held.from = from;
      else held.id = null; // it has its place: the hand pulls the map
      room.dataset.hand = held.id ? 'carries' : 'pulls';
    }
    soon ||= requestAnimationFrame(follow);
  };
  const end = (back: boolean) => {
    if (soon) cancelAnimationFrame(soon);
    if (held?.on && !held.over) {
      if (!back) follow();
      if (held.id) h.carry(held.id, back ? held.from : spot(held), true);
      else if (back) h.pan(held.tx, held.ty);
      held.over = true;
    }
    soon = 0;
    if (space) room.dataset.hand = 'open';
    else delete room.dataset.hand;
  };
  const up = () => {
    end(false);
    dragged = !!held?.on;
    held = null;
    if (dragged) setTimeout(() => (dragged = false));
  };
  const cancel = () => {
    end(true);
    held = null;
  };
  const click = (e: MouseEvent) => {
    if (!dragged) return;
    e.preventDefault();
    e.stopPropagation();
  };
  const key = (e: KeyboardEvent) => {
    if (e.type === 'keydown' && e.key === 'Escape' && held?.on && !held.over) {
      e.preventDefault();
      e.stopImmediatePropagation(); // it closes nothing
      return end(true);
    }
    if (e.key !== ' ') return;
    const on = e.type === 'keydown' && room.contains(e.target as Node) && !(e.target as Element).closest('a,button,input,textarea,select,summary,[contenteditable],[role="button"]');
    if (on) e.preventDefault(); // it scrolls nothing
    if (on === space) return;
    space = on;
    if (!held?.on) {
      if (on) room.dataset.hand = 'open';
      else delete room.dataset.hand;
    }
  };
  const blur = () => {
    space = false;
    cancel();
  };
  const wheel = (e: WheelEvent) => {
    const zooms = e.ctrlKey || e.metaKey;
    if (!zooms && (e.target as Element).closest('[data-scrolls]')) return;
    e.preventDefault();
    const { x, y } = inRoom(e);
    const px = e.deltaMode ? LINE : 1;
    const v = h.view();
    if (zooms) h.zoom(pinch(e.deltaY * px), x, y);
    else h.pan(v.tx - e.deltaX * px, v.ty - e.deltaY * px);
    // What is pulled goes on from here; what is carried stays under the pointer.
    if (held && !held.id) Object.assign(held, { x: last.x, y: last.y, tx: h.view().tx, ty: h.view().ty });
    else follow();
  };
  room.addEventListener('pointerdown', down);
  room.addEventListener('click', click, true);
  room.addEventListener('wheel', wheel, { passive: false });
  addEventListener('pointermove', move);
  addEventListener('pointerup', up);
  addEventListener('pointercancel', cancel);
  addEventListener('blur', blur);
  addEventListener('keydown', key, true);
  addEventListener('keyup', key, true);
  return () => {
    blur();
    room.removeEventListener('pointerdown', down);
    room.removeEventListener('click', click, true);
    room.removeEventListener('wheel', wheel);
    removeEventListener('pointermove', move);
    removeEventListener('pointerup', up);
    removeEventListener('pointercancel', cancel);
    removeEventListener('blur', blur);
    removeEventListener('keydown', key, true);
    removeEventListener('keyup', key, true);
  };
}
