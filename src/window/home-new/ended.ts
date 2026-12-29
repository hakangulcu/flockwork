// The chats that ended a turn with a question to him. None of them stands still for it, so nothing here is yellow: it stands until he
// writes to the chat or presses Seen. What another chat writes to it does not answer it.
import { endedAsking } from '../../shared/says';
import type { Id, IsoTime } from '../../shared/protocol';
import type { Model } from '../model';

export interface Ended {
  id: Id; // for close_need
  chatId: Id;
  text: string; // the question, whole
  at: IsoTime;
}

export function endedOf(model: Model): Ended[] {
  if (model.offline) return [];
  return model.chats
    .flatMap((c): Ended[] => {
      const ends = model.live(c) ? endedAsking(c, model.now) : null;
      return ends ? [{ id: ends.id, text: ends.text, at: ends.at, chatId: c.id }] : [];
    })
    .sort((a, b) => b.at.localeCompare(a.at) || a.chatId.localeCompare(b.chatId));
}

const FRESH = 4 * 60 * 60_000;
// Fresh, it stands at the left with who needs him: for four hours, and until he has been on Home once since it came, so that one of the
// night stands there in the morning. came: when he came to Home now, so that none changes its place while he looks. been: when he was
// there last before that.
export const isFresh = (at: IsoTime, { came, been }: { came: number; been: number }): boolean => came - Date.parse(at) < FRESH || Date.parse(at) > been;
