// Which projects are a whole column, which only their head, and which are hidden. What he does by hand holds, also after a
// restart; by itself a project folds only for lack of room, and only when he comes in or the room changes.
import { useCallback, useState } from 'react';
import type { Id } from '../../shared/protocol';
import { read, write } from '../state/sizes';

export interface Kept {
  folded: readonly Id[]; // by hand
  opened: readonly Id[]; // by hand, the last one first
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
  works: boolean;
  at: string; // the last word in it
}

// Which ones are open, for so many columns. The folded share the last one. Open stay: what he opened by hand, who waits for
// him, where something goes on, then the latest.
export function openOf(all: readonly Standing[], { folded, opened }: Kept, cols: number): Set<Id> {
  const may = all.filter((p) => !folded.includes(p.id));
  if (may.length + Number(may.length < all.length) <= cols) return new Set(may.map((p) => p.id));
  const byHand = (id: Id) => (opened.includes(id) ? opened.indexOf(id) : opened.length);
  const first = may.toSorted((a, b) => byHand(a.id) - byHand(b.id) || Number(b.asks) - Number(a.asks) || Number(b.works) - Number(a.works) || (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  return new Set(first.slice(0, Math.max(1, cols - 1)).map((p) => p.id));
}
