// His comments on a task's change that are not sent: kept as every other field of his (state/drafts.ts). Which one he writes now,
// and which files stand open, lives as long as the window, so that both are there again when the change went on or he comes back.
import { useMemo, useSyncExternalStore } from 'react';
import type { Id } from '../../../shared/protocol';
import { sendDraft, useDraft } from '../../state/drafts';
import { commentsIn, type Comment } from './comments';

interface Look {
  writing: Comment | null; // its field is open; without a word it is not kept
  files: ReadonlySet<string>;
}
const NOTHING: Look = { writing: null, files: new Set() };
const looks = new Map<Id, Look>();
const listeners = new Set<() => void>();
const subscribe = (f: () => void) => {
  listeners.add(f);
  return () => void listeners.delete(f);
};
const look = (taskId: Id, next: Partial<Look>) => {
  looks.set(taskId, { ...(looks.get(taskId) ?? NOTHING), ...next });
  for (const f of listeners) f();
};

let last = 0;
export const newId = (): string => `${Date.now().toString(36)}-${++last}`;

export type Comments = ReturnType<typeof useComments>;
export type Acts = Comments['acts'];

export function useComments(taskId: Id) {
  const key = `task:comments:${taskId}`;
  const [value, set] = useDraft<unknown>(key, null);
  const { writing, files } = useSyncExternalStore(subscribe, () => looks.get(taskId) ?? NOTHING, () => NOTHING);
  const all = useMemo(() => commentsIn(value), [value]);
  const acts = useMemo(
    () => ({
      // Opens the field of this one, and shuts the one that was open: what stands in that stays.
      write: (c: Comment | null) => look(taskId, { writing: c }),
      shut: (id: string) => looks.get(taskId)?.writing?.id === id && look(taskId, { writing: null }),
      put: (c: Comment) =>
        set((was: unknown) => {
          const now = commentsIn(was);
          if (!c.text.trim()) return now.filter((x) => x.id !== c.id);
          return now.some((x) => x.id === c.id) ? now.map((x) => (x.id === c.id ? c : x)) : [...now, c];
        }),
      drop: (id: string) => {
        set((was: unknown) => commentsIn(was).filter((x) => x.id !== id));
        if (looks.get(taskId)?.writing?.id === id) look(taskId, { writing: null });
      },
      show: (path: string, open: boolean) => {
        const next = new Set(looks.get(taskId)?.files);
        if (open) next.add(path);
        else next.delete(path);
        look(taskId, { files: next });
      },
      // They are on their way: gone from the diff at once. Refused, they are back, beside what he wrote since.
      send: (sent: readonly Comment[]) => {
        const { taken } = sendDraft(key);
        look(taskId, { writing: null });
        return { taken, refused: () => set((since: unknown) => [...sent, ...commentsIn(since)]) };
      },
    }),
    [key, set, taskId],
  );
  return { all, writing, files, acts };
}
