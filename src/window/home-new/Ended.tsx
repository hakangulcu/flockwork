// The chats that ended a turn with a question to him. None of them stands still for it, so nothing here is yellow: it stands
// below who waits for him, until he writes to the chat or presses Seen. What another chat writes to it does not answer it.
import { endedAsking, nameOf } from '../../shared/says';
import type { Id, IsoTime } from '../../shared/protocol';
import { Said, Time, lasted } from '../calm/parts';
import type { Model } from '../model';

export interface Ended {
  id: Id; // for close_need
  chatId: Id;
  small: string; // the chat, its task and its project
  text: string; // the question, whole
  at: IsoTime;
}

export function endedOf(model: Model): Ended[] {
  if (model.offline) return [];
  return model.chats
    .flatMap((c): Ended[] => {
      const ends = model.live(c) ? endedAsking(c, model.now) : null;
      return ends ? [{ ...ends, chatId: c.id, small: [nameOf(c), model.task(c.taskId)?.name, model.project(c.projectId)?.name].filter(Boolean).join(' · ') }] : [];
    })
    .sort((a, b) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id));
}

export function EndedList({ list, now, lit, onOpen, onSeen }: { list: readonly Ended[]; now: number; lit: Id | null; onOpen(chatId: Id): void; onSeen(x: Ended): void }) {
  if (!list.length) return null;
  return (
    <>
      <h2>Ended with a question</h2>
      <ul>
        {list.map((x) => (
          <li key={`${x.chatId}:${x.id}`} className="hn-row" data-item={`ended:${x.chatId}`} data-lit={lit === x.chatId || undefined}>
            <span aria-hidden="true">?</span>
            <div>
              <button className="hn-open" title="Open the chat to answer" onClick={() => onOpen(x.chatId)}>
                <Said lines={99}>{x.text}</Said>
              </button>
              <p className="hn-small">{x.small}</p>
              <button className="c-link hn-more" title="Takes this away. The chat gets no message." onClick={() => onSeen(x)}>
                Seen
              </button>
            </div>
            <Time at={x.at}>{lasted(now - Date.parse(x.at))}</Time>
          </li>
        ))}
      </ul>
    </>
  );
}
