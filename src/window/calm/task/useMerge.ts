// Where a task's branch stands on its way into its base, read from git again whenever the task or its coder changes, or the window
// gets the focus; and what moves it. For the task (Verdict.tsx) and for the earlier box (MergeBox.tsx).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Chat, MergeState, Task, WindowCommandBody } from '../../../shared/protocol';
import { mergeAsk } from '../../home';
import type { Model } from '../../model';
import { useMerges } from '../../state/merges';
import { useWork } from '../../verdict';

type Run = (body: WindowCommandBody, done?: string | false) => Promise<unknown>;
export type Merging = ReturnType<typeof useMerge>;

// Only such a task has a branch to ask about: for any other the engine refuses, and that would show as an error.
export const hasMerge = (t: Task): boolean => t.status === 'open' && !!t.worktreePath && !!t.branch;

// Said beside the push: the branch goes to the remote, but what it was cut from is not there to compare or merge it with.
export const baseGone = (t: Task, m: MergeState): string | null =>
  m.way === 'push' && m.at.head && !m.at.base ? `${t.baseBranch} is gone on ${m.base.slice(0, -t.baseBranch.length - 1)}; it may have been merged. If it was never there, push it first.` : null;

// may: false where git may not work before the user trusts the project (trust.ts), so that nothing is asked in vain.
export function useMerge(t: Task, coder: Chat | undefined, run: Run, may = true) {
  const [m, setM] = useState<MergeState | null>(null);
  const [error, setError] = useState('');
  const [doing, setDoing] = useState<'merge' | 'push' | 'look' | 'ask' | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [changed, setChanged] = useState(false); // the click was refused: not what stands there any more
  const asked = useRef(0); // only the newest answer counts
  const send = useCallback(
    (cmd: WindowCommandBody, ok?: string | false) => {
      const n = ++asked.current;
      return run(cmd, ok).then((r) => {
        if (n === asked.current && r) setM(r as MergeState);
        return r as MergeState | undefined;
      });
    },
    [run],
  );
  const ask = useCallback(
    (ok?: false) =>
      send({ type: 'get_merge', taskId: t.id }, ok).then(
        (r) => (setError(''), r),
        (e: unknown) => {
          setError(e instanceof Error ? e.message : String(e));
          throw e;
        },
      ),
    [send, t.id],
  );
  const look = useCallback(() => void ask().catch(() => {}), [ask]);
  const again = useCallback(() => ask(false), [ask]); // by itself: what went wrong stands on the page, not in a message each minute
  const has = may && hasMerge(t);
  const work = useWork(t);
  useEffect(() => {
    if (!has) return;
    look();
    window.addEventListener('focus', look);
    return () => window.removeEventListener('focus', look);
  }, [look, has, work, coder?.state, coder?.stopping]);

  const act = (what: 'merge' | 'push' | 'look' | 'ask', cmd: WindowCommandBody, ok?: string) => {
    setDoing(what);
    setChanged(false);
    send(cmd, ok)
      .then((r) => setChanged('at' in cmd && r?.step === 'ready' && (r.at.head !== cmd.at.head || r.at.base !== cmd.at.base)))
      .catch(() => {}) // said by run, and in the task log
      .finally(() => {
        setDoing(null);
        setCancelling(false);
      });
  };
  const cancel = () => {
    setCancelling(true);
    send({ type: 'cancel_merge', taskId: t.id })
      .catch(() => {})
      .finally(() => setCancelling(false));
  };
  return { m, error, doing, cancelling, changed, look, again, act, cancel };
}

// An open page asks again when Home does, by the same clock (state/merges.ts): each minute what git called ready, as its base can go
// on, and at once after a merge in the project. What useMerge has just been told is its first answer.
export function useMergeAgain({ m, doing, again }: Merging, model: Model, t: Task, may: boolean): void {
  const now = useRef(m);
  now.current = m;
  const conn = useMemo(() => {
    let first = true;
    return { send: () => (first ? ((first = false), Promise.resolve(now.current)) : again()) };
  }, [again]);
  const asks = useMemo(() => (t.pair ? [] : mergeAsk(model, t)), [model, t]);
  useMerges(conn, asks, !!m && !doing && may && !model.offline, '');
}
