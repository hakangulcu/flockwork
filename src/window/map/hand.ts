// The pointer on the map: it moves the map by its background, a task by its title and a group by its name. What it holds
// follows it over a map that stands still, and Escape puts it back. A click is still a click.
import { framesWithout, groupUnder, type Spot } from './arrange';
import type { Board, Rect } from './layout';
import type { View } from './view';

const CLICK = 5; // px: moved no further, it was one

export interface Hands {
  view(): View;
  pan(tx: number, ty: number): void;
  zoom(by: number, x: number, y: number): void;
  lift(id: string): boolean; // an area or a group. false: it cannot be moved
  carry(by: Spot, pointer: Spot): void; // px of the map
  drop(back: boolean): void;
}

const TITLES = '.frame>header,.area>header,.area.slim>.stop,.far-area';

// Listens until the function that it returns is called.
export function listen(map: HTMLElement, h: Hands): () => void {
  let held: { id: string | null; on: boolean; over: boolean; x: number; y: number; from: Spot; tx: number; ty: number } | null = null;
  let last = { x: 0, y: 0 };
  let dragged = false; // the click that ends a drag is none
  const onMap = ({ x, y }: Spot): Spot => {
    const b = map.getBoundingClientRect();
    const v = h.view();
    return { x: (x - b.left - v.tx) / v.scale, y: (y - b.top - v.ty) / v.scale };
  };
  const follow = () => {
    if (!held?.on || held.over || !held.id) return;
    const at = onMap(last);
    h.carry({ x: at.x - held.from.x, y: at.y - held.from.y }, at);
  };
  const down = (e: PointerEvent) => {
    if (e.button || e.ctrlKey) return;
    cancel(); // its end was lost
    const el = e.target as Element;
    const title = el.closest('.ui-button,.ui-icon-button,input') ? null : el.closest<HTMLElement>(TITLES);
    if (!title && el.closest('button,input,.toast,.ui-bar,.asks,.over,.map-tools')) return;
    const id = title && (title.dataset.at ?? title.closest<HTMLElement>('[data-group]')?.dataset.group ?? title.closest<HTMLElement>('[data-area]')?.dataset.area);
    const { tx, ty } = h.view();
    last = { x: e.clientX, y: e.clientY };
    held = { id: id ?? null, on: false, over: false, ...last, from: onMap(last), tx, ty };
  };
  const move = (e: PointerEvent) => {
    if (!held || held.over) return;
    last = { x: e.clientX, y: e.clientY };
    const [dx, dy] = [last.x - held.x, last.y - held.y];
    if (!held.on) {
      if (Math.hypot(dx, dy) < CLICK) return;
      held.on = true;
      if (held.id && !h.lift(held.id)) return void (held.over = true);
      map.classList.add(held.id ? 'holds' : 'pan');
    }
    if (held.id) follow();
    else h.pan(held.tx + dx, held.ty + dy);
  };
  const end = (back: boolean) => {
    if (!held?.on || held.over) return;
    held.over = true;
    map.classList.remove('holds', 'pan');
    if (held.id) h.drop(back);
    else if (back) h.pan(held.tx, held.ty);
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
  const key = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || !held?.on || held.over) return;
    e.preventDefault();
    e.stopImmediatePropagation(); // it closes nothing
    end(true);
  };
  const click = (e: MouseEvent) => {
    if (!dragged) return;
    e.preventDefault();
    e.stopPropagation();
  };
  const wheel = (e: WheelEvent) => {
    if ((e.target as Element).closest('.undos,.ask-pop')) return; // a long stack or command preview scrolls
    e.preventDefault();
    const b = map.getBoundingClientRect();
    const v = h.view();
    if (e.ctrlKey || e.metaKey) h.zoom(Math.exp(-e.deltaY * 0.01), e.clientX - b.left, e.clientY - b.top);
    else h.pan(v.tx - e.deltaX, v.ty - e.deltaY);
    follow();
  };
  map.addEventListener('pointerdown', down);
  map.addEventListener('click', click, true);
  map.addEventListener('wheel', wheel, { passive: false });
  addEventListener('pointermove', move);
  addEventListener('pointerup', up);
  addEventListener('pointercancel', cancel);
  addEventListener('blur', cancel);
  addEventListener('keydown', key, true);
  return () => {
    cancel();
    map.removeEventListener('pointerdown', down);
    map.removeEventListener('click', click, true);
    map.removeEventListener('wheel', wheel);
    removeEventListener('pointermove', move);
    removeEventListener('pointerup', up);
    removeEventListener('pointercancel', cancel);
    removeEventListener('blur', cancel);
    removeEventListener('keydown', key, true);
  };
}

const GLIDE = 220; // ms

// What was in the way steps aside for all to see; what was put down is there already.
export function glide(world: HTMLElement): void {
  world.classList.add('glide');
  setTimeout(() => {
    world.classList.remove('glide');
    for (const el of world.querySelectorAll('.held')) el.classList.remove('held');
  }, GLIDE);
}

export interface InHand {
  id: string;
  carry(by: Spot, pointer: Spot): void;
  end(): { to: Spot; group: string | null }; // what the pointer held is drawn by the map again
}

// Takes an area or a group in the hand. The map itself is not laid out again meanwhile: only what is held moves, and the
// frames say where it would go.
export function pickUp(world: HTMLElement, board: Board, id: string): InHand | null {
  const whole = board.groups.find((g) => g.id === id);
  const area = board.areas.find((a) => a.key === id);
  const start = whole ?? area;
  if (!start) return null;
  // Near and far: the user may zoom meanwhile.
  const drawn = (key: string) => [...world.querySelectorAll<HTMLElement>(['data-area', 'data-at', 'data-group'].map((a) => `:is(.near,.far)>[${a}="${CSS.escape(key)}"]`).join())];
  const held = [id, ...(whole?.tasks ?? [])].flatMap(drawn);
  const own = board.groups.find((g) => g.tasks.includes(id));
  const frames = new Map(board.groups.map((g): [string, Rect] => [g.id, g]));
  const without = area && own && framesWithout(board, id).get(own.id);
  const ownFrames = own ? drawn(own.id) : [];
  const before = [...held, ...ownFrames].map((el) => [el, el.style.cssText] as const);
  const joins = area && area.kind !== 'loose';
  let at: Spot = start;
  let group = own?.id ?? null;
  const light = () => {
    for (const el of world.querySelectorAll<HTMLElement>('.frame')) el.classList.toggle('over', el.dataset.group === group);
    // The frame it came from lets go of it.
    const f = group === own?.id ? own : without;
    if (f) for (const el of ownFrames) Object.assign(el.style, { transform: `translate(${f.x}px,${f.y}px)`, width: `${f.w}px`, height: `${f.h}px` });
  };
  world.classList.add('arranging');
  for (const el of held) el.classList.add('held');
  if (joins) light();
  return {
    id,
    carry(by, pointer) {
      at = { x: start.x + by.x, y: start.y + by.y };
      for (const el of held) el.style.translate = `${by.x}px ${by.y}px`;
      const to = joins ? groupUnder({ ...start, ...at }, pointer, frames) : null;
      if (to === group) return;
      group = to;
      if (joins) light();
    },
    end() {
      for (const [el, css] of before) el.style.cssText = css;
      for (const el of world.querySelectorAll('.over')) el.classList.remove('over');
      world.classList.remove('arranging');
      return { to: { x: Math.round(at.x), y: Math.round(at.y) }, group };
    },
  };
}
