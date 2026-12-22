// The order of the projects in the top bar, as the user dragged them: ⌘3–9, the palette and All projects have the same one.
import { useCallback, useState } from 'react';
import type { Chat, Id, IsoTime, Project } from '../../shared/protocol';
import { read, write } from './sizes';

const KEY = 'tabs:order';

// The user's own first, then those that are only there while a chat is open in their folder. A new one comes last.
export function inOrder<T extends Pick<Project, 'id' | 'found'>>(projects: readonly T[], order: readonly Id[]): T[] {
  const at = (p: T) => (order.includes(p.id) ? order.indexOf(p.id) : order.length);
  return [...projects].sort((a, b) => Number(!!a.found) - Number(!!b.found) || at(a) - at(b));
}

// `id` in the place of the one that has place `to` now.
export function moved(ids: readonly Id[], id: Id, to: number): Id[] {
  const rest = ids.filter((x) => x !== id);
  return [...rest.slice(0, to), id, ...rest.slice(to)];
}

export function useTabOrder(): [readonly Id[], (ids: readonly Id[]) => void] {
  const [order, setOrder] = useState<readonly Id[]>(() => {
    const was = read(KEY);
    return Array.isArray(was) ? was.filter((x) => typeof x === 'string') : [];
  });
  const set = useCallback(
    (ids: readonly Id[]) =>
      setOrder((was) => {
        const next = [...ids, ...was.filter((x) => !ids.includes(x))]; // one that is away finds its place again
        write(KEY, next);
        return next;
      }),
    [],
  );
  return [order, set];
}

// The project of the user's own that they worked in last: New chat and New task offer it first where no project shows.
const LAST = 'project:last';
export const lastProject = (): Id | null => {
  const was = read(LAST);
  return typeof was === 'string' ? was : null;
};
export const keepLastProject = (id: Id): void => write(LAST, id);

// Where a new chat or task goes: the project that shows. On Home and All projects the one in which the user wrote last, here or
// outside the app, else the one that they opened last or the only one. '': nothing says, so the dialog asks.
export function projectForNew(projects: readonly Pick<Project, 'id'>[], chats: readonly Pick<Chat, 'projectId' | 'words'>[], shown: Id, last: Id | null): Id {
  const own = (id: Id | null | undefined) => projects.find((p) => p.id === id)?.id;
  if (own(shown)) return shown;
  let wrote: { at: IsoTime; in: Id } | null = null;
  for (const { projectId, words } of chats) if (words?.userAt && words.userAt > (wrote?.at ?? '') && own(projectId)) wrote = { at: words.userAt, in: projectId };
  return wrote?.in ?? own(last) ?? (projects.length === 1 ? projects[0]!.id : '');
}
