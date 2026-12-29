// The button that merges or pushes a task that is ready: in the task itself (Verdict.tsx) and on the card of its chat on the map. It
// says which commits it was pressed for, and the engine refuses it when they are not the newest any more. What an agent warned of and he
// may not have heard stands beside it, so a press that began before that came does not count.
import type { MergeState, Task } from '../../../shared/protocol';
import { RequestButton } from '../../components/AllowButton';
import { openOf } from './unheardLines';
import { useComments } from './useComments';
import type { Merging } from './useMerge';

// quiet: its tests failed, so it is not the first thing to do. Nor is it while something stands open that he may not have heard, or while he
// has comments that are not sent. says: what stood beside it, so that a press that began before other words came does not count either.
// anyway: something else comes first, and this stands below it.
export function MergeButton({ t, m, quiet, says, anyway, merging: { doing, act } }: { t: Task; m: MergeState; quiet?: boolean; says?: string; anyway?: boolean; merging: Merging }) {
  const comments = useComments(t.id).all.length;
  if (t.waitsFor?.length) return null; // the engine said so since it was asked about the branch
  const push = m.way === 'push';
  const heard = openOf(t.unheard);
  return (
    <RequestButton requestKey={[t.id, m.way, m.at.head, m.at.base, ...heard.map((f) => f.id), says].join(':')} kind={quiet || heard.length || comments ? 'text' : 'filled'} disabled={!!doing} onPress={() => act(m.way, { type: push ? 'push_task' : 'merge_task', taskId: t.id, at: m.at })}>
      {anyway ? `${push ? 'Push' : 'Merge'} anyway` : push ? 'Push branch' : `Merge into ${m.base}`}
    </RequestButton>
  );
}
