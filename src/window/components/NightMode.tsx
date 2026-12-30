// The question before Night mode goes on, and the same words while it is on.
import { useRef } from 'react';
import { NIGHT_TASKS, type Id } from '../../shared/protocol';
import { nameOf } from '../../shared/says';
import type { Model } from '../model';
import { nightOn, notInAuto, stillWaits } from '../night';
import { Actions, Button, Dialog } from './parts';

export function NightDialog({ model, onTurn, onOpenChat, onClose }: { model: Model; onTurn(on: boolean): void; onOpenChat(id: Id): void; onClose(): void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const on = useRef(nightOn(model)).current; // the question that he sees stays the one that he answers
  const auto = notInAuto(model);
  const waits = stillWaits(model);
  const names = auto?.works ?? [];
  const press = (then: () => void) => {
    ref.current?.close();
    then();
  };
  return (
    <Dialog ref={ref} title={on ? 'Night mode is on' : 'Turn on Night mode?'} className="sure" onClose={onClose}>
      <p>Until you turn it off, the app does not ask when chats go in circles or a turn starts hundreds of agents. If that happens, an account&apos;s limit can be used up by the morning. When it resets, the work that waits goes on, on the same account.</p>
      <p>The first {NIGHT_TASKS} branches that chats suggest from now on start by themselves, the others wait for you. Merging stays with you.</p>
      <p>It presses no Allow. What a chat asks you, whether you trust a project and work from outside still wait for you.</p>
      {auto && (
        <p>
          {auto.says}
          {names.map((c, i) => (
            <span key={c.id}>
              {i > 0 && (i === names.length - 1 && !auto.more ? ' and ' : ', ')}
              <button type="button" className="c-link" onClick={() => press(() => onOpenChat(c.id))}>
                {nameOf(c)}
              </button>
            </span>
          ))}
          {names.length > 0 && (auto.more ? ` and ${auto.more} more.` : '.')}
        </p>
      )}
      {waits && <p>{waits}</p>}
      <p className="note">The Mac stays awake while a chat works. Keep the lid open and the charger in.</p>
      <Actions end className="w">
        <Button type="button" autoFocus onClick={() => ref.current?.close()}>
          {on ? 'Keep it on' : 'Cancel'}
        </Button>
        <Button kind="filled" type="button" onClick={() => press(() => onTurn(!on))}>
          {on ? 'Turn off' : 'Turn on'}
        </Button>
      </Actions>
    </Dialog>
  );
}
