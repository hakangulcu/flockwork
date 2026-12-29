// The button that merges or pushes a task that is ready: in the task itself (Verdict.tsx) and on the card of its chat on the map. It
// says which commits it was pressed for, and the engine refuses it when they are not the newest any more. What an agent warned of and he
// may not have heard stands beside it, so a press that began before that came does not count.
import type { MergeState, Task } from '../../../shared/protocol';
import type { Verdict } from '../../../shared/verdict';
import { RequestButton } from '../../components/AllowButton';
import { openOf } from './unheardLines';
import { useComments } from './useComments';
import type { Merging } from './useMerge';

// It is the first thing to do only when nothing stands open (verdict.ts), and he has no comments that are not sent. What stands open is in the
// key too: a press that began before it was said does not count. anyway: something else comes first, and it says so.
export function MergeButton({ t, m, verdict, anyway, merging: { doing, act } }: { t: Task; m: MergeState; verdict: Verdict; anyway?: boolean; merging: Merging }) {
  const comments = useComments(t.id).all.length;
  if (t.waitsFor?.length) return null; // the engine said so since it was asked about the branch
  const push = m.way === 'push';
  const heard = openOf(t.unheard);
  return (
    <RequestButton requestKey={[t.id, m.way, m.at.head, m.at.base, ...heard.map((f) => f.id), verdict.kind, ...verdict.adds].join(':')} kind={anyway || verdict.sign !== 'tick' || heard.length || comments ? 'text' : 'filled'} disabled={!!doing} onPress={() => act(m.way, { type: push ? 'push_task' : 'merge_task', taskId: t.id, at: m.at })}>
      {anyway ? (push ? 'Push anyway' : 'Merge anyway') : push ? 'Push branch' : `Merge into ${m.base}`}
    </RequestButton>
  );
}
