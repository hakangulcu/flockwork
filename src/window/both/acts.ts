// What the parts of Both ask of the App: it knows what is open and has the place for messages.
import { createContext } from 'react';
import type { FinishResult, Id, Task } from '../../shared/protocol';
import type { Run } from '../components/chat';
import { literal } from '../literal';
import type { Model } from '../model';
import type { Thing } from '../side/thing';
import { called, keptWords, otherOf, pairOf, pairThing, refusedWords } from './words';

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
  // What Finish says of the other one. null: nobody knows, and a message says why. inSight: whether he still sees where he pressed,
  // which says then why nothing was closed.
  keep(taskId: Id, how: Keeps, inSight: () => boolean): Promise<FinishResult | null>;
  see(taskId: Id): void; // on the page of Switches
}
export const BothDoing = createContext<BothDoes>({ go: async () => false, keep: async () => null, see: () => {} });

export const inSight = (el: HTMLElement | null): boolean => !!el?.checkVisibility({ visibilityProperty: true }) && !el.closest('[inert]');

interface App {
  model(): Model | null; // as it is now
  run: Run;
  say(text: string, way?: { label: string; to: Thing }): void;
  see(projectId: Id, id: Id, other: Id): void;
  kept: Set<Id>; // of the two at which he pressed Keep: a message of its own says what became of them
}
const SIDE = 'Side by side';
export const bothDoes = ({ model, run, say, see, kept }: App): BothDoes => ({
  see: (id) => {
    const t = model()?.task(id);
    if (t?.pair) see(t.projectId, id, t.pair.other);
  },
  go: async (x, sees) => {
    try {
      const made = (await run({ type: 'go_both', ...x }, false)) as Task;
      say(`A second branch builds ${called(x.there)}.`, made.pair && { label: SIDE, to: pairThing({ ...made, pair: made.pair }) });
      return true;
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      await new Promise((r) => setTimeout(r, 250)); // the row says it too, once the state is here
      const c = model()?.chat(x.chatId);
      const now = c?.state === 'asked_you' ? c.both : undefined;
      if (now?.requestId !== x.requestId) say(literal(why)); // he answered it, or it is gone
      else if (!now.failed || !sees()) say(`Not made, and nothing was answered: ${literal(now.failed?.says ?? why.replace(/^Not made, and nothing was answered: /, ''))}`);
      return false;
    }
  },
  keep: async (taskId, how, sees) => {
    const m = model();
    const two = m && pairOf(m, m.task(taskId));
    if (!two) return null;
    const [mine, other] = two[0].id === taskId ? two : [two[1], two[0]];
    const mark = two.filter((t) => !kept.has(t.id)); // else another press is at it already, and this one is refused
    for (const t of mark) kept.add(t.id);
    const r = (await run({ type: 'keep_one', taskId, ...how }).catch(() => null)) as FinishResult | null;
    if (r && !r.blockers.length) say(keptWords(called(mine.pair.here), called(other.pair.here), other.branch));
    else for (const t of mark) kept.delete(t.id);
    if (r?.blockers.length && !sees()) say(refusedWords(called(mine.pair.here), otherOf(model() ?? m, other), r), { label: SIDE, to: pairThing(mine) });
    return r;
  },
});
