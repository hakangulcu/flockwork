// What the user removed or dismissed while Undo still shows. The command goes out once Undo is over, so it is kept here until
// the engine took it: a quit, a restart or a reload in between does not forget it.
import type { AppState, Chat, Id, WindowCommandBody } from '../../shared/protocol';
import { read, write } from './sizes';

export interface LeavingOne {
  type: 'remove_chat' | 'remove_project' | 'dismiss_task';
  id: Id;
  name: string;
}
// Several closed chats of History, with one Undo. ids: those whose command did not go out yet.
export interface LeavingChats {
  type: 'remove_chats';
  id: Id; // of the entry
  ids: Id[];
}
export type Leaving = LeavingOne | LeavingChats;

const KEY = 'leaving';

export const commandOf = ({ type, id }: LeavingOne): WindowCommandBody =>
  type === 'remove_chat' ? { type, chatId: id } : type === 'remove_project' ? { type, projectId: id } : { type, taskId: id };

export function leaving(): Leaving[] {
  const all = read(KEY);
  return Array.isArray(all) ? (all as (Leaving | null)[]).filter((l): l is Leaving => !!l && typeof l.id === 'string' && whole(l)) : [];
}
const whole = (l: Leaving): boolean =>
  l.type === 'remove_chats' ? Array.isArray(l.ids) && l.ids.every((id) => typeof id === 'string') : ['remove_chat', 'remove_project', 'dismiss_task'].includes(l.type) && typeof l.name === 'string';

const save = (all: Leaving[]): void => write(KEY, all.length ? all : null);
export const keepLeaving = (l: Leaving): void => save([...leaving().filter((x) => x.id !== l.id), l]);
export const forgetLeaving = (id: Id): void => save(leaving().filter((x) => x.id !== id));

// Whether History has it: a chat that is open again, or that goes on in the app, is not in it.
export function inHistory(app: AppState, id: Id): boolean {
  const is = (c: Chat) => c.id === id;
  const c = app.chats.find(is) ?? app.removedChats.find(is);
  return !!c?.found && !c.removedAt && !!(c.closedAt || c.leftAt);
}

// One command after the other, and none for a chat that History has no more when its turn comes. The entry gets shorter with
// each, so that whoever goes on with it sends none twice. Returns how many the engine refused; throws once it is not there (lost).
export async function removeEach(l: LeavingChats, now: () => AppState, send: (id: Id) => Promise<unknown>, lost: () => boolean = () => false): Promise<number> {
  let refused = 0;
  for (const id of l.ids) {
    if (inHistory(now(), id)) {
      try {
        await send(id);
      } catch (e) {
        if (lost()) throw e;
        refused++;
      }
    }
    save(leaving().flatMap((x) => (x.type !== 'remove_chats' || x.id !== l.id ? [x] : x.ids.length > 1 ? [{ ...x, ids: x.ids.filter((y) => y !== id) }] : [])));
  }
  return refused;
}

// Not so once the engine carried it out, or something else did.
export const stillThere = (app: AppState, { type, id }: LeavingOne): boolean =>
  type === 'remove_project'
    ? app.projects.some((p) => p.id === id)
    : type === 'dismiss_task'
      ? app.tasks.some((t) => t.id === id && t.status === 'suggested')
      : app.chats.some((c) => c.id === id) || app.removedChats.some((c) => c.id === id && !!c.found && !c.removedAt);
