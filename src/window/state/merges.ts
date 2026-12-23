// Which tasks are ready to merge, asked of git through the engine: only for a task whose coder rests, and once until its
// coder, its log or its branch changes, or the user comes back after a while. One at a time, and only while home shows.
import { useEffect, useState } from 'react';
import type { Id, MergeState } from '../../shared/protocol';
import { nextMerge, type Merges } from '../home';
import type { Connection } from './client';

const AGAIN_MS = 60_000; // after a try that failed
const WAITS_MS = 1_000; // a chat is still at it, and the task did not say so yet: the end of that changes no key

export function useMerges(conn: Connection, asks: readonly { taskId: Id; key: string }[], on: boolean, since: string): Merges {
  const [known, setKnown] = useState<{ since: string; steps: Merges }>({ since, steps: new Map() });
  const [, look] = useState(0);
  const { ask, at } = nextMerge(asks, known.since === since ? known.steps : null, Date.now());
  const next = on ? ask : undefined;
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
