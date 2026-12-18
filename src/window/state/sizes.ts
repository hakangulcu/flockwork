// The sizes of the panels the user can drag. The chosen size is kept as it was chosen, also across restarts; what
// shows is that size clamped to the window as it is now, so a small window never loses it.
import { useCallback, useState, useSyncExternalStore } from 'react';

export interface Limits {
  min: number;
  max: number;
}

export const LOG_HEIGHT = 196;
export const SIDE_WIDTH = 372;
export const NARROW = 1080; // up to this window width the side panel floats over the map (as in styles.css)
const NO_TREE = 860; // up to this width the chat tree is hidden (as in styles.css)
const TREE = 246;
const MAP_HEIGHT = 170; // the map always keeps at least this much
const MAP_WIDTH = 320; // beside the side panel
const MAP_STRIP = 160; // next to the floating side panel: enough to see and click the map

export const logLimits = (bodyHeight: number): Limits => ({ min: 96, max: Math.max(96, bodyHeight - MAP_HEIGHT) });

export const sideLimits = (windowWidth: number): Limits => {
  const min = Math.min(300, windowWidth);
  const beside = (windowWidth > NO_TREE ? TREE : 0) + (windowWidth > NARROW ? MAP_WIDTH : MAP_STRIP);
  return { min, max: Math.max(min, windowWidth - beside) };
};

// The room a window has for the map with the usual Messages panel and nothing else open. The cards are laid out for it,
// so a panel, a folded Messages list or a bar at the bottom moves none of them.
export const mapRoom = (windowWidth: number, windowHeight: number) => ({
  width: windowWidth - (windowWidth > NO_TREE ? TREE : 0),
  height: Math.max(MAP_HEIGHT, windowHeight - 60 - LOG_HEIGHT), // 60: the top bar and the status bar
});

// `wanted` can be anything a broken or old store holds.
export function clampSize(wanted: unknown, fallback: number, { min, max }: Limits): number {
  const n = typeof wanted === 'number' && Number.isFinite(wanted) ? wanted : fallback;
  return Math.round(Math.min(max, Math.max(min, n)));
}

const low = typeof matchMedia === 'function' ? matchMedia('(max-height: 799px)') : null;
// A window too low to show a chat's settings and a useful piece of its transcript.
export const useShort = (): boolean =>
  useSyncExternalStore(
    (changed) => {
      low?.addEventListener('change', changed);
      return () => low?.removeEventListener('change', changed);
    },
    () => !!low?.matches,
    () => false,
  );

const read = (key: string): unknown => {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null');
  } catch {
    return null;
  }
};

const write = (key: string, value: unknown): void => {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // storage blocked: it holds until the window closes
  }
};

// How chats show, all of them: as their terminal, or as messages. Kept across restarts.
export function useTerminal(): [boolean, (term: boolean) => void] {
  const [view, setView] = useState<unknown>(() => read('chat:view'));
  const set = useCallback((term: boolean) => {
    setView(term ? null : 'chat');
    write('chat:view', term ? null : 'chat');
  }, []);
  return [view !== 'chat', set];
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
