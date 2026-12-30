// The sizes of the panels the user can drag. The chosen size is kept as it was chosen, also across restarts; what
// shows is that size clamped to the window as it is now, so a small window never loses it.
import { useCallback, useState } from 'react';

export interface Limits {
  min: number;
  max: number;
}

export const LOG_HEIGHT = 180; // of the earlier look
export const logUsual = (windowHeight: number): number => (windowHeight < 1000 ? 220 : 300);
export const SIDE_LEAST = 350;
const SIDE_USUAL = 640; // the most that it takes until the user drags it wider
export const NARROW = 999; // up to this window width the side panel floats over the map (as in styles.css)
export const NO_TREE = 860; // up to this width the chat tree is hidden (as in styles.css)
const TREE = 256; // of the earlier look
const LIST = 280; // the list of chats at the left of the new pages, until the user drags its edge
const LIST_LIMITS: Limits = { min: 220, max: 420 };
export const STRIP = 48; // the same list folded to its signs (as in calm/list/list.css)
export const SIDE = 520; // the side of the new pages: 68 columns of a terminal, and the page stays the larger part
export const SIDE_MIN = 480; // as narrow as the user can make it
export const BESIDE_TALK = 700; // the terminal beside the conversation, in the whole window: there it has its 80 columns
export const PAGE = 320; // beside it, so much of the page stays in sight
const MAP_HEIGHT = 170; // the map always keeps at least this much
const MAP_WIDTH = 320; // beside the side panel
const MAP_STRIP = 160; // next to the floating side panel: enough to see and click the map

export const logLimits = (bodyHeight: number): Limits => ({ min: 96, max: Math.max(96, bodyHeight - MAP_HEIGHT) });

export const sideLimits = (windowWidth: number, tree = false): Limits => {
  const min = Math.min(SIDE_LEAST, windowWidth);
  const beside = (tree && windowWidth > NO_TREE ? TREE : 0) + (windowWidth > NARROW ? MAP_WIDTH : MAP_STRIP);
  return { min, max: Math.max(min, windowWidth - beside) };
};

// The usual width of the panel, whatever it shows: a third of the window, so that the map stays in sight.
export const sideWidthOf = (windowWidth: number): number => clampSize(windowWidth / 3, SIDE_LEAST, { min: SIDE_LEAST, max: SIDE_USUAL });

// While the user drags an edge, what must not follow each step of it waits: a CLI draws all of its screen anew at each size.
let waits: Set<() => void> | null = null;
export const dragBegins = (): void => void (waits ??= new Set());
export function dragEnds(): void {
  const all = waits;
  waits = null;
  all?.forEach((f) => f());
}
// True: an edge is being dragged, and this runs once it is let go.
export function heldByDrag(f: () => void): boolean {
  waits?.add(f);
  return !!waits;
}

// The width beside the list: the map is put in order again when it changes, and not when a panel opens beside or over it.
export const mapWidth = (windowWidth: number, tree: boolean) => windowWidth - (tree && windowWidth > NO_TREE ? TREE : 0);

// The new pages begin beside the open list where the side fits there as well. In a narrower window the list lies over them, and they
// begin where they do while it is folded, so that nothing of them moves when it opens: beside its strip on the map of a project, else at
// the edge (strip). A window up to NO_TREE has neither.
export const isBeside = (windowWidth: number, list: boolean): boolean => list && windowWidth >= LIST + PAGE + SIDE;
export const listLimits = (windowWidth: number): Limits => ({ ...LIST_LIMITS, max: isBeside(windowWidth, true) ? Math.min(LIST_LIMITS.max, windowWidth - PAGE - SIDE) : LIST_LIMITS.max });
export const listWidthOf = (wanted: unknown, windowWidth: number): number => clampSize(wanted, LIST, listLimits(windowWidth));
export const pageWidth = (windowWidth: number, list: boolean, strip: boolean, listWidth = LIST): number => windowWidth - (windowWidth <= NO_TREE ? 0 : isBeside(windowWidth, list) ? listWidth : strip ? STRIP : 0);

// `wanted` can be anything a broken or old store holds.
export function clampSize(wanted: unknown, fallback: number, { min, max }: Limits): number {
  const n = typeof wanted === 'number' && Number.isFinite(wanted) ? wanted : fallback;
  return Math.round(Math.min(max, Math.max(min, n)));
}

// All that the window keeps on this Mac goes through read and write. The demo has names of its own for it, so that its invented
// projects never write over what the user has; only how the window looks begins as he has it. main.tsx reads this as it loads:
// open.ts says it before.
let own = '';
export const keepAsDemo = (): void => void (own = 'demo:');
const LOOKS = /^(look:(theme|earlier)|screen:look|zoom:own|size:.*)$/;

export const read = (key: string): unknown => {
  try {
    const mine = localStorage.getItem(own + key) ?? (own && LOOKS.test(key) ? localStorage.getItem(key) : null);
    return JSON.parse(mine ?? 'null');
  } catch {
    return null;
  }
};

export const write = (key: string, value: unknown): void => {
  try {
    if (value === null && !(own && LOOKS.test(key))) localStorage.removeItem(own + key);
    else localStorage.setItem(own + key, JSON.stringify(value));
  } catch {
    // storage blocked: it holds until the window closes
  }
};

// All that is kept under names that begin so.
export function namesOf(prefix: string): string[] {
  try {
    const all = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i) ?? '');
    return all.filter((k) => k.startsWith(own + prefix)).map((k) => k.slice(own.length));
  } catch {
    return [];
  }
}

// The size the user chose, or null for the usual one.
export function usePanelSize(name: string): [unknown, (size: number | null) => void] {
  const key = `size:${name}`;
  const [size, setSize] = useState<unknown>(() => read(key));
  const set = useCallback(
    (next: number | null) => {
      setSize(next);
      write(key, next);
    },
    [key],
  );
  return [size, set];
}

// Whether something beside the map shows: `tree:open` the chats at the left, `log:open` the Messages list; in the new pages
// `tree:next` and `log:next`. Shut until the user opens it, and then as they left it, also after a restart.
export function useShown(key: string): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState<boolean>(() => read(key) === true);
  const set = useCallback(
    (next: boolean) => {
      setOn(next);
      write(key, next ? true : null);
    },
    [key],
  );
  return [on, set];
}
