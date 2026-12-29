// Which projects have an area of their own on All projects, which only a line, and which are hidden. What he does by hand holds, also
// after a restart.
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

// Whether a project has an area of its own, and not only a line among the quiet ones: where something goes on, or came of it since
// yesterday. What he does by hand wins over that.
export const isWhole = (p: { id: Id; busy: boolean }, { folded, opened }: Kept): boolean => !folded.includes(p.id) && (opened.includes(p.id) || p.busy);
