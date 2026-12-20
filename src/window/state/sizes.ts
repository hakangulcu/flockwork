// The sizes of the panels the user can drag. The chosen size is kept as it was chosen, also across restarts; what
// shows is that size clamped to the window as it is now, so a small window never loses it.
import { useCallback, useMemo, useState, useSyncExternalStore } from 'react';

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

// Whether the Messages drawer is shut. Kept across restarts.
export function useLogShut(): [boolean, (shut: boolean) => void] {
  const [shut, setShut] = useState<boolean>(() => read('log:shut') === true);
  const set = useCallback((next: boolean) => {
    setShut(next);
    write('log:shut', next ? true : null);
  }, []);
  return [shut, set];
}

// Parse and deduplicate stored folded task ids; ignore broken storage entries.
export function parseFolded(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.filter((x): x is string => typeof x === 'string' && x.length > 0))];
}

// Drop task ids that are no longer open tasks in a live project (finished, removed, suggested, or project removed).
export function pruneFolded(folded: readonly string[], openTaskIds: ReadonlySet<string>): string[] {
  const next = folded.filter((id) => openTaskIds.has(id));
  return next.length === folded.length ? (folded as string[]) : next;
}

const FOLDED_KEY = 'folded:tasks';

// Open tasks folded into summary cards on the map and in the tree. Kept across restarts.
export function useFoldedTasks(): {
  folded: ReadonlySet<string>;
  toggle(taskId: string): void;
  setMany(taskIds: readonly string[], fold: boolean): void;
  prune(openTaskIds: ReadonlySet<string>): void;
} {
  const [ids, setIds] = useState<string[]>(() => parseFolded(read(FOLDED_KEY)));
  const save = useCallback((next: string[]) => {
    write(FOLDED_KEY, next.length ? next : null);
    return next;
  }, []);
  const toggle = useCallback(
    (taskId: string) =>
      setIds((cur) => save(cur.includes(taskId) ? cur.filter((id) => id !== taskId) : [...cur, taskId])),
    [save],
  );
  const setMany = useCallback(
    (taskIds: readonly string[], fold: boolean) =>
      setIds((cur) => {
        const next = fold ? [...new Set([...cur, ...taskIds])] : cur.filter((id) => !taskIds.includes(id));
        return next.length === cur.length && next.every((id, i) => id === cur[i]) ? cur : save(next);
      }),
    [save],
  );
  const prune = useCallback(
    (openTaskIds: ReadonlySet<string>) =>
      setIds((cur) => {
        const next = pruneFolded(cur, openTaskIds);
        return next === cur ? cur : save(next);
      }),
    [save],
  );
  const folded = useMemo(() => new Set(ids), [ids]);
  return { folded, toggle, setMany, prune };
}
