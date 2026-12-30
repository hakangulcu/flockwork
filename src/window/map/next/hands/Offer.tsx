// On the card of the chat that suggested a task: which one and why, with Start and Dismiss, as on Home and in the task's side.
import type { Id, Task } from '../../../../shared/protocol';
import { RequestButton } from '../../../components/AllowButton';
import { Button } from '../../../components/parts';
import { inOneRow } from '../../../markdown';
import { notStarted } from '../../../night';

export interface Offers {
  starting: ReadonlySet<Id>; // those that he started, until the engine answers
  onStart(taskId: Id): void;
  onDismiss(taskId: Id): void;
}

// The suggested tasks by the chat that suggested them, in the order they have. One that no chat stands for is named in the head alone.
export function offersBy(tasks: readonly Task[]): Map<Id, Task[]> {
  const by = new Map<Id, Task[]>();
  for (const t of tasks) if (t.suggestedBy) by.set(t.suggestedBy, [...(by.get(t.suggestedBy) ?? []), t]);
  return by;
}

export function Offer({ all, name, offers, onTask }: { all: readonly Task[]; name: string; offers: Offers; onTask(id: Id): void }) {
  const t = all[0]!;
  const starts = offers.starting.has(t.id);
  return (
    <div className="ov" data-is="offers" role="group" aria-label={`${name} suggests a branch`}>
      <Words t={t} of={all.length} />
      {all.length > 1 && (
        // The card keeps the room of the highest one, so that nothing moves when the next one comes (wings/index.tsx).
        <div className="ov-room" aria-hidden="true" inert>
          {all.map((x) => (
            <Words key={x.id} t={x} of={all.length} />
          ))}
        </div>
      )}
      <div className="ov-acts">
        <RequestButton requestKey={`${t.id}:start`} kind="filled" title={`It gets its own copy of the code, on a new branch from the newest ${t.baseBranch}.`} disabled={starts} onPress={() => offers.onStart(t.id)}>
          {starts ? 'Starting…' : 'Start'}
        </RequestButton>
        <RequestButton requestKey={`${t.id}:dismiss`} disabled={starts} onPress={() => offers.onDismiss(t.id)}>
          Dismiss
        </RequestButton>
        <Button title="Why, in full" onClick={() => onTask(t.id)}>
          Look at it
        </Button>
      </div>
    </div>
  );
}

function Words({ t, of }: { t: Task; of: number }) {
  const night = notStarted(t);
  return (
    <div className="ov-offer">
      <p className="ov-word ov-waits">{of > 1 ? `Suggests a branch, 1 of ${of}` : 'Suggests a branch'}</p>
      <p className="ov-text" title={t.name}>
        {t.name}
      </p>
      <p className="ov-note ov-why">{inOneRow(t.reason ?? '') || 'It gave no reason.'}</p>
      {night && <p className="ov-note">{night}</p>}
    </div>
  );
}
