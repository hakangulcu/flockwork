// What is open at the right, in the App: the way there and back, its width, and what had the keys before. Each page keeps its own
// (Home, All projects, each project's map), also over a restart. Hidden, all of it stays as it is, only out of sight.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AppState, Id } from '../../shared/protocol';
import { hasOwnScreen } from '../../shared/screen';
import { eightyColumns, useLook } from '../state/look';
import { always, useSession } from '../state/session';
import { PAGE, SIDE, SIDE_MIN, clampSize, usePanelSize, type Limits } from '../state/sizes';
import { canHave, focusBack, keysInto } from '../focus';
import { shutMenus } from '../escape';
import { NEXT } from '../state/pages';
import { openedByHim } from '../state/opened';
import { asked, back, begin, further, instead, nowIn, shownOf, still, unlit, type Path } from './path';
import { isThere, keyOf, nowOf, type Thing } from './thing';

export const HEARD = 420; // who heard a sentence: a list and a field, so that the map keeps its room

// terminal: what the 80 columns of the terminal in it need; 0: it has none. In a small window the usual width stays, and the page gives way.
export const sideRoom = (window: number, terminal = 0): Limits => {
  const most = Math.max(Math.min(SIDE, window), window - PAGE);
  return { min: Math.min(Math.max(SIDE_MIN, terminal), most), max: most };
};

// What he comes to by a press, not what stands there again after a restart.
const pressed = (t: Thing | null) => (t?.kind === 'chat' || t?.kind === 'task') && openedByHim(t.id);

const NONE: Path = [];
const NOWHERE: Record<string, Path> = {};

function stillIn(app: AppState, path: Path, hidden?: ReadonlySet<Id>): Path {
  const chats = new Map(app.chats.filter((c) => !hidden?.has(c.id)).map((c) => [c.id, c]));
  const named = new Map([...app.removedChats, ...app.chats].map((c) => [c.id, c]));
  const model = { app, chat: (id: Id | null | undefined) => chats.get(id!), named: (id: Id | null | undefined) => named.get(id!), task: (id: Id | null | undefined) => app.tasks.find((x) => x.id === id && x.status !== 'dismissed' && !hidden?.has(x.id)), look: (id: Id) => app.branchLooks?.find((x) => x.id === id) };
  return still(nowIn(path, (t) => nowOf(model, t)), (t) => isThere(model, t));
}

// Shown again, or on another page: the keys go to what had them, or stay where they came to by themselves. Not onto a button of what
// is asked, but to the frame around it: he may not have read it.
function keysTo(had: HTMLElement | null): void {
  const at = document.activeElement;
  if (!had?.isConnected) return at?.closest('.xterm') ? keysInto(at as HTMLElement) : undefined;
  const asks = had.closest('.k-ask,.permit');
  if (!asks && canHave(had)) return keysInto(had);
  const side = had.closest<HTMLElement>('.c-side,.side');
  const to = [...(side?.querySelectorAll<HTMLElement>('.k-ask,.permit,.s-term') ?? [])].find(canHave) ?? side?.querySelector<HTMLElement>('h2');
  if (!to) return;
  to.tabIndex = -1;
  to.focus({ preventScroll: true });
}

// wide: of the page. toCard: the keys go to that thing on the page, when he had opened it without them. window: of all of it; over the
// whole window the side covers the list too, and does not give way to it.
export function useSide(app: AppState | null, hidden: ReadonlySet<Id>, page: string, wide: number, toCard: (t: Thing) => void, window = wide) {
  const [paths, setPaths] = useSession('side:paths', NOWHERE, always);
  const [size, onWidth] = usePanelSize('side');
  const [whole, setWhole] = useSession('side:whole', false, always);
  const [away, setAway] = useSession('side:hidden', false, always);
  const off = NEXT && away;
  const kept = paths[page] ?? NONE;
  // Behind his back nothing takes the place of what was open: when that is gone, nothing is there to be shown.
  const path = useMemo(() => {
    const left = app ? stillIn(app, kept, hidden) : kept;
    return off && shownOf(left) !== shownOf(kept) ? NONE : left;
  }, [app, hidden, kept, off]);
  const thing = shownOf(path);
  // Without what the engine no longer has. What is only hidden can come back with Undo, and chats in terminals are found late.
  const there = useMemo(() => (app && !app.readsOpenChats ? stillIn(app, kept) : kept), [app, kept]);
  const gone = shownOf(there) !== shownOf(kept);
  const [lost, setLost] = useState<string | null>(null); // the page on which it went while it was hidden
  useEffect(() => {
    if (there === kept) return;
    const left = off && gone ? NONE : there;
    setPaths((all) => ({ ...all, [page]: left }));
    if (off && gone) setLost(page);
    if (!left.length) setWhole(false);
  }, [there, kept, gone, off, page, setPaths, setWhole]);
  // Who heard a sentence stands beside the map, which is the answer: so do the chats that he opens from there.
  const heard = path.findLast((t): t is Extract<Thing, { kind: 'heard' }> => t.kind === 'heard') ?? null;
  const all = whole && !!thing && !heard;
  const now = useRef({ path, page, whole: all, off });
  now.current = { path, page, whole: all, off };
  const card = useRef(toCard);
  card.current = toCard;
  const keys = useRef<Element | null>(null); // what he pressed on the page
  const had = useRef<HTMLElement | null>(null); // what had the keys in it when he hid it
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
      had.current = null; // he goes on with what he pressed
      pressed(t);
      if (!now.current.path.length) keys.current = document.activeElement;
      then.current = after ?? null;
      go(begin(now.current.path, t));
      setAway(false);
    },
    [go, setAway],
  );
  const onGo = useCallback(
    (t: Thing) => {
      pressed(t);
      go(t.kind === 'heard' ? asked(now.current.path, t) : further(now.current.path, t));
    },
    [go],
  );
  // Another face of the same place: the way back stays.
  const onTurn = useCallback((t: Thing) => go(instead(now.current.path, t)), [go]);
  // The same thing, on another page.
  const carry = useCallback(
    (t: Thing, to: string) => {
      pressed(t);
      go([t], to);
      setWhole(false);
      setAway(false);
    },
    [go, setWhole, setAway],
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
  // One step: out of the whole window, then to the one before, then out. Hidden, while the map is lit: out of that.
  const onBack = useCallback(() => {
    const next = now.current.off ? unlit(now.current.path) : back(now.current.path);
    const to = shownOf(next);
    if (now.current.whole) setWhole(false);
    else if (!to) onShut();
    else {
      go(next);
      if (now.current.off) focusBack(keys.current, () => card.current(to));
      else pressed(to);
    }
  }, [setWhole, go, onShut]);

  // The map could not be drawn: it comes back without the question, also the one that was kept over a restart.
  const onUnlit = useCallback(() => go(unlit(now.current.path)), [go]);

  // Out of sight and back, without a word to anything in it. What is drawn stays drawn: a field, a scrolled list, the screen of a CLI.
  const onHide = useCallback(() => {
    shutMenus();
    const at = document.activeElement as HTMLElement | null;
    had.current = at?.closest('.c-side,.side') ? at : null;
    setAway(true);
    if (!had.current) return;
    had.current.blur();
    const was = shownOf(now.current.path);
    focusBack(keys.current, () => was && card.current(was));
  }, [setAway]);
  const [shows, setShows] = useState(0); // how often he showed it again
  const onShow = useCallback(() => {
    setAway(false);
    setShows((n) => n + 1);
    pressed(shownOf(now.current.path));
  }, [setAway]);
  // After all that is in it took the keys as it came: a terminal that is only drawn now does, also as he comes back to this page,
  // or out of the lit map to the chat that he asked from.
  const known = !!app;
  useEffect(() => {
    if (off || (!shows && !known)) return;
    keysTo(had.current);
    had.current = null;
  }, [shows, page, known, !heard]); // eslint-disable-line react-hooks/exhaustive-deps
  // Only what he has seen is drawn while it is hidden: after a restart, or on another page, no CLI hears of it before he shows it.
  const met = useRef<string | null>(null);
  const key = thing && keyOf(thing);
  if (!off) met.current = key;
  else if (met.current !== key) met.current = null;
  const drawn = off && !met.current ? null : thing;
  const shown = off ? null : thing;

  const [heardSize, onHeardWidth] = usePanelSize('side:heard');
  const slim = thing?.kind === 'heard';
  const look = useLook();
  const chat = thing?.kind === 'chat' ? app?.chats.find((c) => c.id === thing.id) : undefined;
  const terminal = chat && app && hasOwnScreen(app, chat) ? eightyColumns(look) : 0;
  const room = slim ? { min: Math.min(380, wide), max: Math.max(Math.min(380, wide), wide - PAGE) } : sideRoom(all ? window : wide, terminal);
  const width = slim ? clampSize(heardSize, HEARD, room) : clampSize(size, SIDE, room);
  // What a page leaves for it, whatever is open: with a terminal it may be wider than with a task, and nothing of the page moves for that.
  const most = slim ? width : clampSize(size, SIDE, sideRoom(wide, eightyColumns(look)));
  // thing: also while it is hidden. shown: only what he sees. lost: it was hidden, and is gone.
  return { thing, shown, drawn, off, lost: off && !thing && (kept.length > 0 || lost === page), onHide, onShow, gone, far: (off && heard ? shownOf(unlit(path)) : path.at(-2)) ?? null, whole: all, width, most, covers: !shown ? 0 : all ? wide : width, room, open, carry, pin, clear, onGo, onTurn, onBack, onUnlit, onShut, onWhole: setWhole, onWidth: slim ? onHeardWidth : onWidth, lit: heard };
}
