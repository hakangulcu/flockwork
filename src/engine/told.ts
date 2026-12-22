// What a chat has replied on a job it was told, while it still waited for answers to asks of its own: its teller gets that
// with the reply that ends the job, as an asker does (AskRec.said).
import type { AskRec } from './engine.js';

export interface ToldJob {
  said: string[]; // replied since its teller last heard of it
  needs: AskRec[]; // the asks its turns made
  active: boolean; // the running turn reads news on one of those
  without: string | null; // its teller has a reply that lacks the answers to these asks, whose chats give no sign
}

// A turn that read the tell, or that went on with the job, is over. Not one for the user or for another chat in between:
// what that one replied is not for the teller.
export function toldTurnOver(job: ToldJob | undefined, reply: string | null, opened: AskRec[]): ToldJob {
  const j = job ?? { said: [], needs: [], active: true, without: null };
  if (j.active) {
    if (reply) j.said.push(reply);
    j.needs.push(...opened);
  }
  j.active = false;
  return j;
}

export const asksKey = (asks: AskRec[]): string | null => asks.map((a) => a.id).sort().join() || null;

// A reply, behind what the same chat replied before it had every answer.
export const inOrder = (said: ReadonlySet<string>, reply: string): string =>
  said.size ? `[Before it had every answer it waited for]\n${[...said].join('\n\n')}\n\n[Then, its final reply]\n${reply}` : reply;
