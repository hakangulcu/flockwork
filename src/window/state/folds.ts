// The areas of the map that are one line: the ones the user folded, and the ones in which nothing went on for a while, unless
// the user opened them or is in them. What the user folds or opens stays so, also after a restart. By their keys: see scene.ts.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { areaOfChat, quietAreas } from '../map/scene';
import type { AppState, Id } from '../../shared/protocol';
import type { Model } from '../model';
import { read, write } from './sizes';

const RESTS = 60_000; // a pointer that has not moved for so long is on the map, but nobody looks there

export interface ByHand {
  folded: readonly string[];
  opened: readonly string[];
}

const listOf = (raw: unknown): string[] => (Array.isArray(raw) ? [...new Set(raw.filter((x): x is string => typeof x === 'string' && x.length > 0))] : []);
export const readFolds = (): ByHand => ({ folded: listOf(read('folded:tasks')), opened: listOf(read('opened:tasks')) });

const without = (list: readonly string[], keys: readonly string[]) => (list.some((k) => keys.includes(k)) ? list.filter((k) => !keys.includes(k)) : list);
export function foldByHand(was: ByHand, keys: readonly string[], fold: boolean): ByHand {
  const [to, from] = fold ? [was.folded, was.opened] : [was.opened, was.folded];
  const added = [...new Set([...to, ...keys])];
  return fold ? { folded: added, opened: without(from, keys) } : { opened: added, folded: without(from, keys) };
}
// Without the areas that are gone. The same object when none is.
export function prune(was: ByHand, open: (key: string) => boolean): ByHand {
  return [...was.folded, ...was.opened].every(open) ? was : { folded: was.folded.filter(open), opened: was.opened.filter(open) };
}

export const slimAreas = (hand: ByHand, quiet: ReadonlySet<string>): Set<string> => new Set([...hand.folded, ...[...quiet].filter((k) => !hand.opened.includes(k))]);

// Which quiet areas are one line now. While the user points at the map and looks, nothing changes its form under the mouse; as
// long as the pointer is there nothing folds; and an area that the user is in never does.
export function quietNow(was: ReadonlySet<string>, next: ReadonlySet<string>, { over, looks, inUse }: { over: boolean; looks: boolean; inUse: readonly (string | null | undefined)[] }): ReadonlySet<string> {
  if (over) return looks ? was : new Set([...was].filter((k) => next.has(k)));
  return new Set([...next].filter((k) => was.has(k) || !inUse.includes(k)));
}

export interface Folds {
  folded: ReadonlySet<string>;
  opened: ReadonlySet<string>; // by hand
  quiet: ReadonlySet<string>;
  fold(keys: readonly string[], fold: boolean): void;
  over(on: boolean): void; // whether the pointer is over the map: then no area folds or opens by itself
}

// `app`: with what the user may still bring back with Undo. `sel`: what is open beside the map. The area of a chosen chat is
// open: the chat has a card there.
export function useFolds(model: Model | null, app: AppState | null, sel: string | null): Folds {
  const [hand, setHand] = useState(readFolds);
  const [quiet, setQuiet] = useState<{ keys: ReadonlySet<string>; known: boolean }>({ keys: new Set(), known: false });
  const online = model && !model.offline ? model : null;
  if (online && !quiet.known) setQuiet({ keys: quietAreas(online), known: true }); // so already in the first map
  const [foldedAt, setFoldedAt] = useState<Id | null>(null); // the chosen chat whose area the user folded all the same
  if (foldedAt && foldedAt !== sel) setFoldedAt(null);
  const chosen = useMemo(() => (model ? areaOfChat(model, sel) : null), [model, sel]);
  const lifted = foldedAt ? null : chosen;
  if (lifted && quiet.keys.has(lifted)) setQuiet({ keys: new Set([...quiet.keys].filter((k) => k !== lifted)), known: true });
  const pointer = useRef({ over: false, at: 0 });
  useEffect(() => {
    const moved = () => (pointer.current.at = Date.now());
    addEventListener('pointermove', moved, { passive: true });
    return () => removeEventListener('pointermove', moved);
  }, []);
  // Asked again with every change of the model, and it has a new time twice a minute.
  useEffect(() => {
    if (!online) return;
    const { over, at } = pointer.current;
    const next = quietAreas(online);
    const focus = document.querySelector<HTMLElement>('[data-area]:has(:focus-visible)')?.dataset.area;
    setQuiet((was) => {
      const keys = quietNow(was.keys, next, { over, looks: Date.now() - at < RESTS, inUse: [chosen, sel?.replace(/^t:/, ''), focus] });
      return keys.size === was.keys.size && [...keys].every((k) => was.keys.has(k)) ? was : { keys, known: true };
    });
  }, [online]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!app) return;
    const projects = new Set(app.projects.map((p) => p.id));
    const open = new Set([...app.tasks.filter((t) => t.status === 'open' && projects.has(t.projectId)).map((t) => t.id), ...[...projects].flatMap((p) => [`lone:${p}`, `term:${p}`])]);
    setHand((was) => prune(was, (k) => open.has(k)));
  }, [app]);
  useEffect(() => {
    write('folded:tasks', hand.folded.length ? hand.folded : null);
    write('opened:tasks', hand.opened.length ? hand.opened : null);
  }, [hand]);
  const folded = useMemo(() => {
    const slim = slimAreas(hand, quiet.keys);
    if (lifted) slim.delete(lifted);
    return slim;
  }, [hand, quiet, lifted]);
  const opened = useMemo(() => new Set(hand.opened), [hand]);
  const fold = useCallback(
    (keys: readonly string[], on: boolean) => {
      if (on && chosen && keys.includes(chosen)) setFoldedAt(sel);
      setHand((was) => foldByHand(was, keys, on));
    },
    [chosen, sel],
  );
  const over = useCallback((on: boolean) => void (pointer.current = { over: on, at: Date.now() }), []);
  return { folded, opened, quiet: quiet.keys, fold, over };
}
