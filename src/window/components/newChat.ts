// What the New chat dialog sends. Kept apart from the dialog so it can be tested.
import type { Effort, Id, PermissionMode, WindowCommandBody } from '../../shared/protocol';

export interface NewChatForm {
  projectId: Id;
  where: string; // '' shared, '+' in a new task, or the id of the chat it goes under
  underTaskId: Id | null; // the task of that chat
  name: string;
  accountId: Id;
  model: string;
  effort: Effort | null;
  permissionMode: PermissionMode;
  firstMessage: string | null;
}

export const idOf = (data: unknown): Id | null =>
  data && typeof data === 'object' && typeof (data as { id?: unknown }).id === 'string' ? (data as { id: string }).id : null;

// Opens the chat and returns its id. `memo` lives as long as the dialog: a task made by a try
// that failed later is used again by the next try instead of making another one.
export async function openNewChat(run: (body: WindowCommandBody) => Promise<unknown>, form: NewChatForm, memo: { taskId: Id | null }): Promise<Id | null> {
  let taskId: Id | null = form.where === '+' || form.where === '' ? null : form.underTaskId;
  if (form.where === '+') {
    memo.taskId ??= idOf(await run({ type: 'create_task', projectId: form.projectId, name: form.name }));
    if (!memo.taskId) throw new Error('The engine did not return the new task.');
    taskId = memo.taskId;
  }
  const chat = await run({
    type: 'open_chat',
    projectId: form.projectId,
    taskId,
    parentId: form.where !== '' && form.where !== '+' ? form.where : null,
    name: form.name,
    accountId: form.accountId,
    model: form.model,
    effort: form.effort,
    permissionMode: form.permissionMode,
    firstMessage: form.firstMessage,
  });
  return idOf(chat);
}
