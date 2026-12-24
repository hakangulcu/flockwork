// What is open at the right, in the App: the way there and back, its width, and what had the keys before. Each page keeps its own
// (Home, All projects, each project's map), also over a restart.
import { useCallback, useEffect, useMemo, useRef } from 'react';
import type { AppState, Id } from '../../shared/protocol';
import { always, useSession } from '../state/session';
import { clampSize, usePanelSize, type Limits } from '../state/sizes';
import { focusBack } from '../focus';
import { openedByHim } from '../state/opened';
import { asked, back, begin, further, shownOf, still, type Path } from './path';
import { isThere, type Thing } from './thing';

export const SIDE = 700; // 80 columns of a terminal, or a good line of text
export const HEARD = 420; // who heard a sentence: a list and a field, so that the map keeps its room
const PAGE = 320; // beside it, so much of the page stays in sight

export const sideRoom = (window: number): Limits => {
  const min = Math.min(SIDE, window);
  return { min, max: Math.max(min, window - PAGE) };
};

const NONE: Path = [];
const NOWHERE: Record<string, Path> = {};

function stillIn(app: AppState, path: Path, hidden?: ReadonlySet<Id>): Path {
  const chats = new Map(app.chats.filter((c) => !hidden?.has(c.id)).map((c) => [c.id, c]));
  const named = new Map([...app.removedChats, ...app.chats].map((c) => [c.id, c]));
  return still(path, (t) => isThere({ chat: (id) => chats.get(id!), named: (id) => named.get(id!), task: (id) => app.tasks.find((x) => x.id === id && x.status !== 'dismissed' && !hidden?.has(x.id)) }, t));
}

// toCard: the keys go to that thing on the page, when he had opened it without them.
export function useSide(app: AppState | null, hidden: ReadonlySet<Id>, page: string, window: number, toCard: (t: Thing) => void) {
  const [paths, setPaths] = useSession('side:paths', NOWHERE, always);
  const [size, onWidth] = usePanelSize('side');
  const [whole, setWhole] = useSession('side:whole', false, always);
  const kept = paths[page] ?? NONE;
  const path = useMemo(() => (app ? stillIn(app, kept, hidden) : kept), [app, hidden, kept]);
  const shown = shownOf(path);
  // Without what the engine no longer has. What is only hidden can come back with Undo, and chats in terminals are found late.
  const there = useMemo(() => (app && !app.readsOpenChats ? stillIn(app, kept) : kept), [app, kept]);
  const gone = shownOf(there) !== shownOf(kept);
  useEffect(() => {
    if (there === kept) return;
    setPaths((all) => ({ ...all, [page]: there }));
    if (!there.length) setWhole(false);
  }, [there, kept, page, setPaths, setWhole]);
  // Who heard a sentence stands beside the map, which is the answer: so do the chats that he opens from there.
  const heard = path.findLast((t): t is Extract<Thing, { kind: 'heard' }> => t.kind === 'heard') ?? null;
  const all = whole && !!shown && !heard;
  const now = useRef({ path, page, whole: all });
  now.current = { path, page, whole: all };
  const card = useRef(toCard);
  card.current = toCard;
  const keys = useRef<Element | null>(null); // what he pressed on the page
  const then = useRef<(() => void) | null>(null); // what shows again after it
  useEffect(() => void (then.current = null), [page]);

  const go = useCallback(
    (next: Path, on = now.current.page) => {
      if (on === now.current.page) now.current.path = next;
      setPaths((all) => ({ ...all, [on]: next }));
    },
    [setPaths],
  );
  const onShut = useCallback(() => {
    const was = shownOf(now.current.path);
    if (!was) return;
    go(NONE);
    setWhole(false);
    focusBack(keys.current, () => card.current(was));
    then.current?.();
    then.current = null;
  }, [go, setWhole]);
  // From the page. after: what shows again once it is shut, as a list of what was found.
  const open = useCallback(
    (t: Thing, after?: () => void) => {
      if (t.kind === 'chat') openedByHim(t.id);
      if (!now.current.path.length) keys.current = document.activeElement;
      then.current = after ?? null;
      go(begin(now.current.path, t));
    },
    [go],
  );
  const onGo = useCallback(
    (t: Thing) => {
      if (t.kind === 'chat') openedByHim(t.id);
      go(t.kind === 'heard' ? asked(now.current.path, t) : further(now.current.path, t));
    },
    [go],
  );
  // The same thing, on another page.
  const carry = useCallback(
    (t: Thing, to: string) => {
      go([t], to);
      setWhole(false);
    },
    [go, setWhole],
  );
  // He asks who heard a line of it, and the answer stands on another page: here the chat stays, at that line.
  const pin = useCallback((t: Extract<Thing, { kind: 'heard' }>) => go(back(asked(now.current.path, t))), [go]);
  // Nothing is open on that page.
  const clear = useCallback(
    (on: string) => {
      go(NONE, on);
      setWhole(false);
    },
    [go, setWhole],
  );
  // One step: out of the whole window, then to the one before, then out.
  const onBack = useCallback(() => {
    if (now.current.whole) setWhole(false);
    else if (now.current.path.length > 1) go(back(now.current.path));
    else onShut();
  }, [setWhole, go, onShut]);

  const [heardSize, onHeardWidth] = usePanelSize('side:heard');
  const slim = shown?.kind === 'heard';
  const room = slim ? { min: Math.min(380, window), max: Math.max(Math.min(380, window), window - PAGE) } : sideRoom(window);
  const width = slim ? clampSize(heardSize, HEARD, room) : clampSize(size, SIDE, room);
  return { shown, gone, far: path.at(-2) ?? null, whole: all, width, covers: !shown ? 0 : all ? window : width, room, open, carry, pin, clear, onGo, onBack, onShut, onWhole: setWhole, onWidth: slim ? onHeardWidth : onWidth, lit: heard };
}
