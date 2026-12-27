// Which tasks are ready to merge, asked of git through the engine: only for a task whose coder rests, and once until its
// coder, its log or its branch changes, or the user comes back after a while. One at a time, and only while home shows.
import { useCallback, useContext, useEffect, useState } from 'react';
import type { Id, MergeState } from '../../shared/protocol';
import { nextMerge, type Merges } from '../home';
import { Behind } from '../small/now';
import type { Connection } from './client';

const AGAIN_MS = 60_000; // after a try that failed
const WAITS_MS = 1_000; // a chat is still at it, and the task did not say so yet: the end of that changes no key

type Known = { since: string; steps: Merges };
let last: Known | null = null; // what git said, to the small window or the whole one: the other goes on from there

// inSmall: of the small window. It begins with what the whole one knows, which asks nothing as long as it is behind.
export function useMerges(conn: Connection, asks: readonly { taskId: Id; key: string }[], shows: boolean, since: string, inSmall = false): Merges {
  const behind = useContext(Behind);
  const on = shows && !behind;
  const [known, setKnown] = useState<Known>(() => (inSmall && last?.since === since ? last : { since, steps: new Map() }));
  const [was, setWas] = useState(behind);
  if (was !== behind) {
    setWas(behind);
    if (!behind && last && last.since === since) setKnown({ since, steps: new Map([...(known.since === since ? known.steps : []), ...last.steps]) });
  }
  const [, look] = useState(0);
  const { ask, at } = nextMerge(asks, known.since === since ? known.steps : null, Date.now());
  const next = on ? ask : undefined;
  useEffect(() => {
    if (on && since && known.since === since && known.steps.size) last = known;
  }, [on, known, since]);
  useEffect(() => {
    if (!next) return;
    let off = false;
    const take = (m: Pick<MergeState, 'step' | 'way'> & { again?: number }) => {
      if (off) return;
      setKnown((k) => {
        const kept = k.since === since ? [...k.steps].filter(([key]) => asks.some((a) => a.key === key)) : [];
        return { since, steps: new Map([...kept, [next.key, m]]) };
      });
    };
    conn.send({ type: 'get_merge', taskId: next.taskId }).then(
      (m) => take({ step: (m as MergeState).step, way: (m as MergeState).way, ...((m as MergeState).step === 'waits' ? { again: Date.now() + WAITS_MS } : {}) }),
      () => take({ step: 'blocked', way: 'merge', again: Date.now() + AGAIN_MS }), // git could not say: not ready
    );
    return () => void (off = true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conn, next?.key, since]);
  useEffect(() => {
    if (!on || ask || at === null) return;
    const t = setTimeout(() => look((n) => n + 1), Math.max(0, at - Date.now()) + 50);
    return () => clearTimeout(t);
  }, [on, ask, at]);
  return known.steps;
}

// What git said last, to any of the pages, for what stands on all of them. A page that opens counts from zero, and one that was
// hidden meanwhile still has old answers: so of what a page hands over only the answers that are new here count.
export function useAllMerges(): [Merges, (said: Merges) => void] {
  const [all, setAll] = useState<Merges>(() => new Map());
  const [had] = useState(() => new WeakSet<object>());
  const onMerges = useCallback((said: Merges) => {
    const fresh = [...said].filter(([, m]) => !had.has(m));
    for (const [, m] of fresh) had.add(m);
    const tasks = new Set(fresh.map(([key]) => taskOf(key)));
    if (fresh.length) setAll((k) => new Map([...[...k].filter(([key]) => !tasks.has(taskOf(key))), ...fresh]));
  }, [had]);
  return [all, onMerges];
}
const taskOf = (key: string): string => key.split(' ', 1)[0]!; // see mergeAsk
