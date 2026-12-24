// The pull request of a task's pushed branch, as GitHub says it through the engine: which one is open, or what the app would open.
// Asked while the task's side is open, and again with the focus of the window and when GitHub said something new; the engine asks GitHub at most once a minute.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { MergeState, PullPlan, PullRequest, PullState, Task } from '../../../shared/protocol';
import type { Run } from '../../components/chat';
import type { FirstWords } from '../dialogs/OpenPull';

export type Pulling = ReturnType<typeof usePull>;
const NOTHING: PullState = { pull: null, sure: false, plan: null, why: null, said: null, late: null };

export function usePull(t: Task, m: MergeState | null, run: Run) {
  const [state, setState] = useState<PullState | null>(null);
  const [asking, setAsking] = useState<(PullPlan & FirstWords) | null>(null); // the open dialog, with what it showed first
  const [other, setOther] = useState(false); // one was open already when he pressed
  const asked = useRef(0); // only the newest answer counts
  const there = m?.way === 'push' && !!m.link;
  const look = useCallback(() => {
    const n = ++asked.current;
    const take = (s: PullState) => void (n === asked.current && setState(s));
    run({ type: 'get_pull', taskId: t.id }, false).then((s) => take(s as PullState), () => take(NOTHING));
  }, [run, t.id]);
  useEffect(() => {
    if (!there) return;
    look();
    window.addEventListener('focus', look);
    return () => window.removeEventListener('focus', look);
  }, [look, there, m?.at.head, m?.step, t.pullNews?.at]);

  const plan = state?.plan && state.plan.head === m?.at.head ? state.plan : null; // not one from before the last push
  const pull: PullRequest | null = t.pull ?? state?.pull ?? null;
  const { said = null, late = null } = (pull && !pull.merged && state) || {};
  const open = async (shown: PullPlan, title: string, text: string): Promise<boolean> => {
    const { repo, branch, base, head, account, public: isPublic } = shown;
    const { mine, ...now } = (await run({ type: 'open_pull', taskId: t.id, plan: { repo, branch, base, head, account, public: isPublic }, title, text }, 'GitHub has the pull request')) as PullState & { mine: boolean };
    asked.current++;
    setState(now);
    setOther(!mine);
    return mine;
  };
  return { pull, sure: !!state?.sure, plan, waits: there && (!state || (!!state.plan && !plan)), why: state?.why ?? null, said, late, other, asking, setAsking, open };
}
