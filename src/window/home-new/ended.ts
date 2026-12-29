// The chats that ended a turn with a question to him, all of them, the newest first. They need him (needsUser in counts.ts), though
// nothing stands still for it: it stands until he answers it, writes to the chat or presses Seen. What another chat writes does not
// answer it.
import type { Id, IsoTime } from '../../shared/protocol';
import { questionOf } from '../counts';
import type { Model } from '../model';

export interface Ended {
  id: Id; // for close_need
  chatId: Id;
  text: string; // the question, whole
  at: IsoTime;
}

export function endedOf(model: Model): Ended[] {
  return model.chats
    .flatMap((c): Ended[] => {
      const ends = model.live(c) ? questionOf(model, c) : null;
      return ends ? [{ id: ends.id, text: ends.text, at: ends.at, chatId: c.id }] : [];
    })
    .sort((a, b) => b.at.localeCompare(a.at) || a.chatId.localeCompare(b.chatId));
}
