// Finish and Reopen of a task, for its side (Verdict.tsx, End.tsx) and for the earlier panel (TaskPanel.tsx).
import { useState } from 'react';
import type { FinishResult, Task } from '../../../shared/protocol';
import type { Run } from '../../components/chat';

export type Finishing = ReturnType<typeof useFinish>;

export function useFinish(t: Task, run: Run) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  // The last Finish's answer: what keeps the worktree. Files git ignores, when nothing else does, can be deleted here.
  const [outcome, setOutcome] = useState<FinishResult | null>(null);
  const kept = outcome && outcome.blockers.length > 0 && outcome.task.status === t.status && t.worktreePath ? outcome : null;
  const finish = (how: { deleteIgnored?: { entries: string[]; listedAt: string }; anyway?: boolean } = {}) => {
    setBusy(true);
    run({ type: 'finish_task', taskId: t.id, ...how })
      .then((r) => {
        const res = r as FinishResult | null;
        if (res?.task) {
          setAsking(false);
          setOutcome(res);
        }
      })
      .catch(() => {})
      .finally(() => setBusy(false));
  };
  const reopen = () => {
    setBusy(true);
    run({ type: 'reopen_task', taskId: t.id }, `${t.name} is open again`)
      .then(() => setOutcome(null))
      .catch(() => {})
      .finally(() => setBusy(false));
  };
  return { asking, setAsking, busy, kept, finish, reopen };
}
