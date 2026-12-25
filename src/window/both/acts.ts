// What the parts of Both ask of the App: it knows what is open and has the place for messages.
import { createContext } from 'react';
import type { FinishResult, Id } from '../../shared/protocol';

export interface Goes {
  chatId: Id;
  requestId: string;
  here: string; // the labels, as the chat wrote them
  there: string;
}
export interface Keeps {
  deleteIgnored?: { entries: string[]; listedAt: string };
  anyway?: true;
}
export interface BothDoes {
  // Whether a second task was made. inSight: whether he still sees the question, whose row says then why none was made.
  go(x: Goes, inSight: () => boolean): Promise<boolean>;
  // What Finish says of the other one. null: nobody knows, and a message says why.
  keep(taskId: Id, how?: Keeps): Promise<FinishResult | null>;
  see(taskId: Id): void; // on the page of Switches
}
export const BothDoing = createContext<BothDoes>({ go: async () => false, keep: async () => null, see: () => {} });
