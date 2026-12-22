// What the New chat dialog sends. Kept apart from the dialog so it can be tested.
import type { Effort, Id, PermissionMode, WindowCommandBody } from '../../shared/protocol';

export interface NewChatForm {
  projectId: Id;
  where: string; // '' shared, '+' in a new task, 't:<task id>' on its own in that task, or the id of the chat it goes under
  underTaskId: Id | null; // the task of that chat
  name: string;
  accountId: Id;
  model: string;
  effort: Effort | null;
  permissionMode: PermissionMode;
  firstMessage: string | null;
  coder: boolean; // answers for the code in its task
}

// The task a chat placed at `where` belongs to: null for shared, '+' for a new one.
export function taskOfPlace(where: string, underTaskId: Id | null): Id | '+' | null {
  if (where === '+') return '+';
  if (where === '') return null;
  if (where.startsWith('t:')) return where.slice(2);
  return underTaskId;
}

// What a chat is called when the user gives it no name: the start of the first line they wrote, cut between two words.
export function nameFrom(text: string, max = 40): string {
  const line = text.trim().split('\n')[0]!.replace(/\s+/g, ' ');
  const cut = line.length <= max ? line : line.slice(0, max + 1).replace(/\s+\S*$/, '').slice(0, max);
  return cut.replace(/[\s.,:;!?]+$/, '');
}

export const idOf = (data: unknown): Id | null =>
  data && typeof data === 'object' && typeof (data as { id?: unknown }).id === 'string' ? (data as { id: string }).id : null;

// Opens the chat and returns its id. `memo` lives as long as the dialog: a task made by a try
// that failed later is used again by the next try instead of making another one.
export async function openNewChat(run: (body: WindowCommandBody) => Promise<unknown>, form: NewChatForm, memo: { taskId: Id | null }): Promise<Id | null> {
  const place = taskOfPlace(form.where, form.underTaskId);
  let taskId: Id | null = place === '+' ? null : place;
  if (place === '+') {
    memo.taskId ??= idOf(await run({ type: 'create_task', projectId: form.projectId, name: form.name }));
    if (!memo.taskId) throw new Error('The engine did not return the new task.');
    taskId = memo.taskId;
  }
  const chat = await run({
    type: 'open_chat',
    projectId: form.projectId,
    taskId,
    parentId: form.where !== '' && form.where !== '+' && !form.where.startsWith('t:') ? form.where : null,
    name: form.name,
    accountId: form.accountId,
    model: form.model,
    effort: form.effort,
    permissionMode: form.permissionMode,
    firstMessage: form.firstMessage,
    ...(form.coder && taskId ? { coder: true } : {}),
  });
  return idOf(chat);
}
