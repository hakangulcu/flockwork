// Who is still at a task's work, or was asked about it, before what weighs (TaskSide.tsx): a row for each, with the way to the chat, where
// its Stop is.
import type { Id, MergeState } from '../../../shared/protocol';
import type { Model } from '../../model';
import { Named } from '../../side/parts';
import { comesBack, lookRows } from './words';

export function Lookers({ model, m, coderId, onChat }: { model: Model; m: MergeState; coderId: Id | null; onChat(id: Id): void }) {
  const { rows, more } = lookRows(model, m, coderId);
  const back = comesBack(model, m);
  return (
    <>
      {rows.map(({ id, chat, says, under, asks }) => (
        <div key={id} className="t-look">
          <div>
            {chat ? <Named model={model} c={chat} /> : <span className="c-who">A closed chat</span>}
            <span className={asks ? 't-word' : undefined}>{says}</span>
            {model.chat(id) && (
              <button className="s-link" onClick={() => onChat(id)}>
                Open the chat
              </button>
            )}
          </div>
          {under && (
            <p className="t-quiet" title={under}>
              {under}
            </p>
          )}
        </div>
      ))}
      {more > 0 && <p className="t-quiet">and {more} more</p>}
      {back && <p className="t-quiet">{back}</p>}
    </>
  );
}
