// On the card of the chat that leads a task: its work is ready to merge or to push, with the button that the task has.
import { useMemo, useState } from 'react';
import type { Chat, Task } from '../../../../shared/protocol';
import { Said } from '../../../calm/parts';
import { Mark } from '../../../calm/task/Mark';
import { MergeButton } from '../../../calm/task/MergeButton';
import { baseGone, useMerge } from '../../../calm/task/useMerge';
import { useUnchecked } from '../../../calm/task/Unheard';
import { openOf } from '../../../calm/task/unheardLines';
import { testsOf } from '../../../calm/task/words';
import type { Run } from '../../../components/chat';
import { Button } from '../../../components/parts';
import { useTrail } from '../../../components/Trail';
import type { Model } from '../../../model';
import type { Connection } from '../../../state/client';
import { verdictIn } from '../../../verdict';

const HEARD = 'you may not have heard';

export function Ready({ model, t, coder, said, run, may, conn, onTask }: { model: Model; t: Task; coder: Chat | undefined; said: string; run: Run; may: boolean; conn: Connection; onTask(id: string): void }) {
  const merging = useMerge(t, coder, run, may);
  const { m, doing, changed } = merging;
  const { trail } = useTrail(conn, useMemo(() => ({ taskId: t.id }), [t.id]), { brief: true });
  const [held, setHeld] = useState(false); // he points at it
  const unchecked = useUnchecked(t.unheard, held); // the reason stands in the task
  const tests = trail && testsOf(trail.summary);
  const running = doing === 'merge' || doing === 'push' ? doing : m?.running;
  if (!m || (m.step !== 'ready' && !running)) return said ? <div className="ov"><Said old>{said}</Said></div> : null;
  const push = m.way === 'push';
  const gone = baseGone(t, m);
  const unheard = openOf(t.unheard).length; // the words stand in the task: to look there comes first then
  const verdict = verdictIn(model, t, { ...m, running: running || null });
  const { words: word } = verdict;
  return (
    <div className="ov" data-is="ready" role="group" aria-label={`${t.name}: ${word}`} onPointerEnter={() => setHeld(true)} onPointerLeave={() => setHeld(false)}>
      {said && <Said old>{said}</Said>}
      <p className="ov-word">{word}</p>
      <p className="ov-note">
        {t.name}, {m.commits} commit{m.commits === 1 ? '' : 's'}
      </p>
      {tests && (
        <p className="ov-tests" data-is={tests.is}>
          <Mark is={tests.is} /> {tests.text}
        </p>
      )}
      {unheard > 0 && !word.includes(HEARD) && <p className="ov-note">{unheard === 1 ? '1 thing' : `${unheard} things`} {HEARD}</p>}
      {unchecked && !word.endsWith('checked') && <p className="ov-note">{unchecked}</p>}
      {gone && <p className="ov-note">{gone}</p>}
      {push && m.conflicts.length > 0 && verdict.kind !== 'conflict' && <p className="ov-note">It conflicts with {m.base}.</p>}
      {changed && <p className="ov-note">Nothing was {push ? 'pushed' : 'merged'}: it changed after you looked. This is how it is now.</p>}
      {!running && (
        <div className="ov-acts">
          <MergeButton t={t} m={m} verdict={verdict} merging={merging} />
          <Button kind={verdict.sign === 'tick' ? 'text' : 'filled'} title="What it changes, and how it was tested" onClick={() => onTask(t.id)}>
            Look at it
          </Button>
        </div>
      )}
    </div>
  );
}
