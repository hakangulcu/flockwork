// What a right click offers on the new map: what the earlier map offers, from the same functions. A chat has its own entries and
// those of its task, an agent those of its chat, a talk those of both. Null: there is nothing to do with it.
import type { Chat, Id, Task, TrailOf } from '../../../../shared/protocol';
import type { MenuItem } from '../../../components/parts';
import type { Model } from '../../../model';
import type { Thing } from '../../../side/thing';
import { chatItems, type ChatActs } from '../../chatItems';
import { taskItems, type TaskActs } from '../../taskItems';

export interface MenuOf {
  label: string;
  items: MenuItem[];
}
export type MenuActs = ChatActs & TaskActs & {
  onOpen(what: Thing): void;
  openTrail(of: TrailOf): void;
  moves?(chat: Id, more: (m: MenuOf) => void): MenuItem[]; // where it stands, and in which group
};

// more: another menu in the same place.
export function menuOf(acts: MenuActs, what: Thing, more: (m: MenuOf) => void): MenuOf | null {
  const { model } = acts;
  const ofChat = (c: Chat): MenuOf => {
    const task = taskOf(model, c);
    const own = chatItems(acts, c, acts.openTrail);
    const line = own.lastIndexOf('line'); // what takes it away stays the last one
    const its: MenuItem[] = [...(task ? [{ label: 'Its branch…', title: task.name, onPick: () => more(ofTask(task)) }] : []), ...(acts.moves?.(c.id, more) ?? [])];
    return { label: `More of ${c.name}`, items: [...own.slice(0, line), ...its, ...own.slice(line)] };
  };
  const ofTask = (t: Task): MenuOf => ({ label: `More of ${t.name}`, items: taskItems(acts, t, model.chats.filter((c) => c.taskId === t.id)) });
  const link = (id: Id, label: string): MenuItem[] => {
    const c = model.chat(id);
    return c ? [{ label, title: c.name, onPick: () => more(ofChat(c)) }] : [];
  };
  const open: MenuItem = { label: 'Open', onPick: () => acts.onOpen(what) };
  if (what.kind === 'chat') {
    const c = model.chat(what.id);
    return c ? ofChat(c) : null;
  }
  if (what.kind === 'task') {
    const t = model.task(what.id);
    return t ? ofTask(t) : null;
  }
  if (what.kind === 'agent') return { label: 'More of this agent', items: [open, ...link(what.chatId, 'Its chat…')] };
  if (what.kind === 'team') return { label: `More of ${what.name}`, items: [open, ...link(what.chatId, 'Their chat…')] };
  if (what.kind === 'talk') return { label: 'More of this talk', items: [open, ...[what.a, what.b].flatMap((id) => link(id, `${model.chat(id)?.name}…`))] };
  return null;
}

const taskOf = (model: Model, c: Chat): Task | null => {
  const t = model.task(c.taskId);
  return t?.status === 'open' ? t : null;
};

// The chat that speaks for a task: the first one that nobody in the task started.
export const leadOf = (model: Model, taskId: Id): Chat | undefined => model.chats.find((c) => c.taskId === taskId && (!c.parentId || model.chat(c.parentId)?.taskId !== taskId));
