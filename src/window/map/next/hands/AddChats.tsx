// "Add chats…" of a task: he ticks some of Other chats, and all of them go into it at once.
import { useRef, useState } from 'react';
import type { Chat, Id } from '../../../../shared/protocol';
import { nameOf } from '../../../../shared/says';
import { Actions, Button, Check, Dialog } from '../../../components/parts';
import type { Model } from '../../../model';
import { ledBy } from './inNone';

export function AddChats({ model, task, chats, onAdd, onClose }: { model: Model; task: string; chats: readonly Chat[]; onAdd(ids: readonly Id[]): void; onClose(): void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [ticked, setTicked] = useState<readonly Id[]>([]);
  const some = chats.filter((c) => ticked.includes(c.id)); // who left meanwhile is not in it
  return (
    <Dialog ref={ref} className="hands-add" title={`Add chats to ${task}`} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!some.length) return;
          onAdd(some.map((c) => c.id));
          ref.current?.close();
        }}
      >
        <ul>
          {chats.map((c) => {
            const led = ledBy(model, c.id).length;
            return (
              <li key={c.id}>
                <Check checked={ticked.includes(c.id)} onChange={(e) => setTicked(e.target.checked ? [...ticked, c.id] : ticked.filter((x) => x !== c.id))}>
                  {nameOf(c)} {led > 0 && <small>with the {led === 1 ? 'chat' : `${led} chats`} it leads</small>}
                </Check>
              </li>
            );
          })}
        </ul>
        {!chats.length && <p>All chats are in a task.</p>}
        <Actions end>
          <Button type="button" onClick={() => ref.current?.close()}>
            Cancel
          </Button>
          <Button kind="filled" disabled={!some.length || model.offline}>
            {some.length ? `Add ${some.length} ${some.length === 1 ? 'chat' : 'chats'}` : 'Add chats'}
          </Button>
        </Actions>
      </form>
    </Dialog>
  );
}
