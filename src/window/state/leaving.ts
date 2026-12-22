// What the user removed or dismissed while Undo still shows. The command goes out once Undo is over, so it is kept here until
// the engine took it: a quit, a restart or a reload in between does not forget it.
import type { AppState, Id, WindowCommandBody } from '../../shared/protocol';

export interface Leaving {
  type: 'remove_chat' | 'remove_project' | 'dismiss_task';
  id: Id;
  name: string;
}

const KEY = 'leaving';

export const commandOf = ({ type, id }: Leaving): WindowCommandBody =>
  type === 'remove_chat' ? { type, chatId: id } : type === 'remove_project' ? { type, projectId: id } : { type, taskId: id };

export function leaving(): Leaving[] {
  try {
    const all = JSON.parse(localStorage.getItem(KEY) ?? '[]') as Leaving[];
    return all.filter((l) => ['remove_chat', 'remove_project', 'dismiss_task'].includes(l.type) && typeof l.id === 'string' && typeof l.name === 'string');
  } catch {
    return [];
  }
}

function write(all: Leaving[]): void {
  try {
    if (all.length) localStorage.setItem(KEY, JSON.stringify(all));
    else localStorage.removeItem(KEY);
  } catch {
    // storage full or blocked: it is only carried out if the window stays
  }
}
export const keepLeaving = (l: Leaving): void => write([...leaving().filter((x) => x.id !== l.id), l]);
export const forgetLeaving = (id: Id): void => write(leaving().filter((x) => x.id !== id));

// Not so once the engine carried it out, or something else did.
export const stillThere = (app: AppState, { type, id }: Leaving): boolean =>
  type === 'remove_project'
    ? app.projects.some((p) => p.id === id)
    : type === 'dismiss_task'
      ? app.tasks.some((t) => t.id === id && t.status === 'suggested')
      : app.chats.some((c) => c.id === id) || app.removedChats.some((c) => c.id === id && !!c.found && !c.removedAt);
