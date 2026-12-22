// Which projects are a whole column, which only their head, and which are hidden. What he does by hand holds, also after a
// restart; by itself a project folds only for lack of room, and only when he comes in or the room changes.
import { useCallback, useState } from 'react';
import type { Id } from '../../shared/protocol';
import { read, write } from '../state/sizes';

export interface Kept {
  folded: readonly Id[]; // by hand
  opened: readonly Id[]; // by hand
  hidden: readonly Id[];
}
export type Act = 'fold' | 'open' | 'hide' | 'show';

const KEY = 'projects:kept';
const idsOf = (x: unknown): Id[] => (Array.isArray(x) ? [...new Set(x.filter((id): id is Id => typeof id === 'string'))] : []);
export function readKept(): Kept {
  const was = (read(KEY) ?? {}) as Partial<Record<keyof Kept, unknown>>;
  return { folded: idsOf(was.folded), opened: idsOf(was.opened), hidden: idsOf(was.hidden) };
}

export function after(was: Kept, act: Act, id: Id): Kept {
  const without = (list: readonly Id[]) => list.filter((x) => x !== id);
  switch (act) {
    case 'fold':
      return { ...was, folded: [...without(was.folded), id], opened: without(was.opened) };
    case 'open':
      return { ...was, folded: without(was.folded), opened: [id, ...without(was.opened)] };
    case 'hide':
      return { ...was, hidden: [...without(was.hidden), id] };
    case 'show':
      return { ...was, hidden: without(was.hidden) };
  }
}

export function useKept(): [Kept, (act: Act, id: Id) => void] {
  const [kept, setKept] = useState(readKept);
  const act = useCallback(
    (what: Act, id: Id) =>
      setKept((was) => {
        const next = after(was, what, id);
        write(KEY, next);
        return next;
      }),
    [],
  );
  return [kept, act];
}

export interface Standing {
  id: Id;
  asks: boolean;
  failed: boolean;
  works: boolean;
  at: string; // the last word in it
}

// Which ones are whole. All of them, where they fit. Else the folded ones stand in one stack that is always in sight, so nothing that
// goes on is outside the window, and beside it is room for `beside`: those that he opened by hand, all of them; then who waits for
// him, what failed, where something goes on, and the quiet ones, of each the latest first.
export function openOf(all: readonly Standing[], { folded, opened }: Kept, { cols, beside }: { cols: number; beside: number }): Set<Id> {
  const may = all.filter((p) => !folded.includes(p.id));
  if (may.length === all.length && all.length <= cols) return new Set(all.map((p) => p.id));
  const rank = (p: Standing) => [opened.includes(p.id), p.asks, p.failed, p.works, true].indexOf(true);
  const list = may.toSorted((a, b) => rank(a) - rank(b) || (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  return new Set(list.filter((p, i) => i < beside || rank(p) === 0).map((p) => p.id));
}
