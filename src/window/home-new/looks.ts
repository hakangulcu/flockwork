// What nobody told him about branches that chats pushed (told.ts), for the rows of Home. Not yellow and in no number: it asks him
// nothing. Each look stands in the row of its piece of work; one whose chat is closed has a row of its own (places.ts).
import type { BranchLook, Id, IsoTime } from '../../shared/protocol';
import { nameOf } from '../../shared/says';
import { isDone } from '../calm/task/unheardLines';
import type { Model } from '../model';
import type { Thing } from '../side/thing';
import { loudIn, newLooks, wordsIn } from '../told';
import { NEWS_FOR } from './noticed';

export interface LookRow {
  id: Id; // of the look
  chatId: Id;
  text: string; // the first of it: an agent's words in quote marks, the model's sentence without
  whole: string; // the same, and whose sentence it is
  more: number; // so many others are behind it
  name: string;
  project: { id: Id; name: string };
  at: IsoTime;
  merged: IsoTime | null; // when its branch came into the base, where that is known
}

// opened, open: as in newLooks.
export const looksOnHome = (model: Model, opened: ReadonlySet<Id>, open: readonly Id[]): LookRow[] =>
  newLooks(model, opened, open)
    .filter((l) => model.now - Date.parse(l.at) < NEWS_FOR)
    .map((l) => rowOf(model, l));

// The page of the first of them, with the others below it.
export const pageOf = ([first, ...others]: readonly LookRow[]): Thing => ({ kind: 'told', chatId: first!.chatId, look: first!.id, ...(others.length ? { with: others.map((l) => l.id) } : {}) });

function rowOf(model: Model, l: BranchLook): LookRow {
  const [f, ...rest] = loudIn(l);
  const c = model.named(l.chatId);
  const text = wordsIn(f!);
  return { id: l.id, chatId: l.chatId, text, whole: isDone(f!) ? `${l.model} read it so: ${text}` : text, more: rest.length, name: c ? nameOf(c) : l.chatName, project: { id: l.projectId, name: model.project(l.projectId)?.name ?? '' }, at: l.at, merged: l.merged ?? null };
}
