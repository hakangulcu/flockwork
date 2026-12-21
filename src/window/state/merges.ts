// Which tasks are ready to merge, asked of git through the engine: only for a task whose coder rests, and once until its
// coder, its log or its branch changes, or the user comes back after a while. One at a time, and only while home shows.
import { useEffect, useState } from 'react';
import type { Id, MergeState } from '../../shared/protocol';
import type { Merges } from '../home';
import type { Connection } from './client';

export function useMerges(conn: Connection, asks: readonly { taskId: Id; key: string }[], on: boolean, since: string): Merges {
  const [known, setKnown] = useState<{ since: string; steps: Merges }>({ since, steps: new Map() });
  const steps = known.since === since ? known.steps : null;
  const next = on ? asks.find((a) => !steps?.has(a.key)) : undefined;
  useEffect(() => {
    if (!next) return;
    let off = false;
    const take = (m: Pick<MergeState, 'step' | 'way'>) => {
      if (off) return;
      setKnown((k) => {
        const kept = k.since === since ? [...k.steps].filter(([key]) => asks.some((a) => a.key === key)) : [];
        return { since, steps: new Map([...kept, [next.key, { step: m.step, way: m.way }]]) };
      });
    };
    conn.send({ type: 'get_merge', taskId: next.taskId }).then(
      (m) => take(m as MergeState),
      () => take({ step: 'blocked', way: 'merge' }), // git could not say: not ready
    );
    return () => void (off = true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conn, next?.key, since]);
  return known.steps;
}
